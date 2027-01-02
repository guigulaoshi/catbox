// 跨 Session 原生通信：让任意项目的对话（Claude / Codex / Antigravity 互不限制）都能唤醒并给另一个项目对话发消息、查记录、等回复或异步回传。
// 接口（均走主服务 4500，POST 须带 X-Catbox: 1）：
//   GET  /api/talk/list                        列出全部项目对话（id、名字、父级、Agent、当前状态）
//   GET  /api/talk/read?id=<编号或名字>&limit=8 只读查看目标最近记录（在线读实时快照，休眠读本地缓存，不叫醒目标）
//   POST /api/talk/send                        { from, to, text, wait?, callback?, timeoutSec?, force?, hops?, page? }
//     page：用户在模板页面上自己点了提交（剪辑页的批注这类），写页名；照用户自己的话显示，不当成别的对话派的活，不回传。只能发给 from 自己或它下面的对话。
//     text 里「【给 Agent 的说明】」单独一行，它下面的是给 Agent 的细节，对话页收起来，点开才看（不认 page 的旧平台照样整段送到，细节不丢）
// 转发跳数由平台自己算：发起方正在处理一条别的对话发来的消息（消息头上写着第几跳），它再发就接着数，超过 MAX_HOPS 拒掉。
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { readJson, writeJson } from '../lib/agent/jsonfile.mjs';
import { createArchive } from '../lib/agent/archive.mjs';
import { turnReply } from '../lib/agent/turn-reply.mjs';
import { isGoOn } from '../lib/agent/go-on.mjs';
import { clearedOf } from './chats.mjs';
import { notify as osNotify } from '../lib/os.mjs';
import { createUidBook } from './uid-book.mjs';

const MAX_HOPS = 3;
const MAX_TEXT = 20000;
const KEEP_HISTORY = 30;
// 结果没送成的隔一会儿再送：间隔翻倍，最长半小时，一天还送不进就作罢
const RETRY_MAX = 30 * 60e3, GIVE_UP_MS = 24 * 3600e3;
const safeId = id => String(id || 'misc').replace(/[^\p{L}\p{N}_.-]+/gu, '_');
const firstLine = s => String(s || '').replace(/\r/g, '').split('\n').map(l => l.trim()).find(Boolean)?.slice(0, 160) || '';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const HOP_HEAD = /^【(?:跨对话(?:消息|回复) #\w+ 来自|用户在)[^\n]*】（第 (\d+) 跳）(?:\n|$)/;
const hopNote = n => (n > 0 ? `（第 ${n} 跳）` : '');

const macNotify = (title, text) => {
  if (process.env.CATBOX_STAGING || process.env.CATBOX_TEST === '1') return;
  osNotify(String(title || '').slice(0, 180), String(text || '').slice(0, 180));
};

export function createRelay({ home, tree, talks, chat, pollMs = 1000, waitMaxMs = 600000, bgMaxMs = 90 * 60e3, goneMs = 180e3, retryMs = 60e3, giveUpMs = GIVE_UP_MS, now = Date.now, notify = macNotify, uids = createUidBook() }) {
  const talkArchive = createArchive({ dir: path.join(home, 'relay-history-unused') });   // 只按对话目录读（recent 带 home），不往这里写
  const history = [];
  // 持久化待回传的任务。发起方可休眠，主服务换进程后继续处理回传；带 result 的是对方已经做完（或不再等）、还没送到发起方的。
  const openFile = path.join(home, 'relays-open.json'), openJobs = new Map(), spawned = new Map(), io = uids.io({ fields: ['from', 'to'] });   // 盘上写 uid
  let saving = Promise.resolve();
  const saveOpen = () => (saving = saving.then(() => io.write(openFile, [...openJobs.values()])).catch(e => console.error(`等回传的没记上：${e.message}`)));
  const resend = new Map();   // tag → 隔一会儿再送的定时器
  const waking = new Set();
  let stopped = false;

  const remember = rec => {
    history.unshift(rec);
    if (history.length > KEEP_HISTORY) history.length = KEEP_HISTORY;
  };

  async function liveSessions() {
    const r = await chat.term('sessions').catch(() => null);
    const j = r?.ok ? await r.json().catch(() => null) : null;
    return new Map((j?.sessions || []).map(s => [s.id, s]));
  }

  async function resolveNode(want) {
    const q = String(want || '').trim();
    if (!q) throw Object.assign(new Error('目标对话不能为空'), { status: 400 });
    const nodes = await tree.nodes();
    const byId = nodes.find(n => n.id === q);
    if (byId) return byId;
    // 按名字、路径找时当无痕对话不存在（只认准确编号）
    const open = nodes.filter(n => !n.hidden), byName = open.filter(n => n.name === q);
    if (byName.length === 1) return byName[0];
    if (byName.length > 1) throw Object.assign(new Error(`有多个叫「${q}」的对话，请改用编号：${byName.map(x => x.id).join('、')}`), { status: 400 });
    const byMap = new Map(nodes.map(n => [n.id, n]));
    const byPath = open.filter(n => {
      const p = byMap.get(n.parent);
      return p && (`${p.name}/${n.name}` === q || `${p.name} › ${n.name}` === q);
    });
    if (byPath.length === 1) return byPath[0];
    throw Object.assign(new Error(`没有找到对话「${q}」`), { status: 404 });
  }

  async function list() {
    const [nodes, live, book] = await Promise.all([tree.nodes(), liveSessions(), talks.all()]);
    // 无痕对话不列：别的对话的 Agent 不该顺手看到它；知道准确编号的照样能读、能发
    return nodes.filter(n => !n.missing && !n.hidden).map(n => {
      const agent = live.get(n.id)?.agent || book[n.id]?.agent || '';
      // model、effort：这段给这个 Agent 选的模型和强度（没选是空的）；模板服务替这段对话叫 Agent 时照它
      const { model = '', effort = '' } = book[n.id]?.tunes?.[agent] || {};
      return { id: n.id, name: n.name, parent: n.parent, dir: n.dir, agent, model, effort, phase: live.get(n.id)?.phase || '', ...(n.welcome ? { welcome: n.welcome } : {}) };
    });
  }

  async function snapshotOf(id) {
    const r = await chat.term('agent/snapshot', { id }).catch(() => null);
    if (r?.ok) {
      const j = await r.json().catch(() => null);
      if (j && Array.isArray(j.items)) return { live: true, agent: j.agent || '', items: j.items };
    }
    if (r?.status === 404 || !r) {
      const cached = await readJson(path.join(home, 'run', 'chat-cache', `${safeId(id)}.json`), null);
      if (cached && Array.isArray(cached.items)) return { live: false, agent: cached.agent || '', items: cached.items };
      // 没开着、运行目录里也没缓存（刚从归档恢复、缓存被清了）：从对话自己目录里的档案取最近的
      const n = (await tree.nodes()).find(x => x.id === id);
      if (n?.dir && !n.missing) {
        const items = await talkArchive.recent(id, { home: n.dir, limit: 200 }).catch(() => []);
        if (items.length) return { live: false, agent: '', items };
      }
    }
    return { live: false, agent: '', items: [] };
  }

  // 这段对话手头这一轮是第几跳：正在干活时看它最后收到的那条消息；用户自己发的、没在干活的（定时任务、脚本代发）从头数。
  // 只看在线记录：缓存和档案里的旧消息说明不了现在这次发送。
  async function depthOf(id) {
    if ((await liveSessions()).get(id)?.phase !== 'run') return 0;
    const snap = await snapshotOf(id);
    if (!snap.live) return 0;
    // 还排着没轮到的不算手头这件；平台替它说的「接着做」（重启、额度恢复、换了模型、后台的活）不是新的一件，照原来那条算，不然跳数就归零、能一直转派下去
    const last = snap.items.filter(x => x?.k === 'me' && !x.queued && !(x.by === 'platform' && isGoOn(x.text))).pop();
    return Number(HOP_HEAD.exec(String(last?.text || ''))?.[1]) || 0;
  }

  async function read(want, limit = 8) {
    const node = await resolveNode(want);
    const n = Math.max(1, Math.min(50, Number(limit) || 8));
    const [snap, live, book] = await Promise.all([snapshotOf(node.id), liveSessions(), talks.all()]);
    const sess = live.get(node.id);
    const items = snap.items
      .filter(it => it && ['me', 'ai', 'note', 'ask'].includes(it.k))
      .slice(-n)
      .map(it => ({ k: it.k, text: String(it.text || it.title || '').slice(0, 4000), ...(it.at ? { at: it.at } : {}), ...(it.k === 'me' && it.mid ? { mid: it.mid } : {}) }));
    return {
      id: node.id,
      name: node.name,
      agent: sess?.agent || snap.agent || book[node.id]?.agent || '',
      phase: sess?.phase || '',
      live: snap.live,
      items,
    };
  }

  // 没做完就断了的：说清是被停下还是出错，对方最后说到哪附在后面
  const unfinished = (got, said = '') => {
    const last = got.reply || said;
    const why = got.broke === 'stop' ? '对方这一轮被停下了，没做完' : got.note || '目标对话异常结束';
    return { done: true, ok: false, phase: got.broke === 'stop' ? 'stopped' : 'error', reply: '', error: `${why}${last ? `；对方最后说到：${last}` : ''}` };
  };
  async function waitDone(targetId, mark, startedAt, maxMs) {
    let lastPhase = 'run', lastReply = '', idleSince = 0, goneSince = 0;
    const down = new Set();   // 它为了办这件事又派给别的对话的
    const graceMs = Math.min(10000, Math.max(pollMs * 4, 200));
    while (!stopped) {   // 重启后接着等的可能早就超时了，也至少看一眼做完没有
      const [live, r] = await Promise.all([liveSessions(), chat.term('agent/snapshot', { id: targetId }).catch(() => null)]);
      const phase = live.get(targetId)?.phase || '';
      if (phase) lastPhase = phase;
      // 对方的会话收掉了：对话本身被归档、删掉的照实说没做完；对话还在的从记录里取最后那句
      if (r?.status === 404 || phase === 'gone') {
        const nodes = await tree.nodes().catch(() => null);
        if (nodes && !nodes.some(n => n.id === targetId && !n.missing)) return { done: true, ok: false, phase: 'gone', reply: '', error: `对方对话已经归档或删掉了，这件事可能没做完${lastReply ? `；对方最后说到：${lastReply}` : ''}` };
        const was = turnReply((await snapshotOf(targetId)).items, mark);
        if (was.ended && was.broke) return unfinished(was, lastReply);
        // 这一轮没完就没了（对话服务重启、Agent 退出）：重新打开后会接着做，等它一会儿，不当场说没做成
        goneSince ||= now();
        if (!was.ended && now() - goneSince < goneMs) { await sleep(pollMs); continue; }
        const kept = was.reply || lastReply;
        return { done: true, ok: !!kept, phase: 'gone', reply: kept, error: kept ? '' : '目标对话已关闭，结果在对话记录里' };
      }
      goneSince = 0;
      const j = r?.ok ? await r.json().catch(() => null) : null;
      const got = turnReply(j?.items, mark);
      idleSince = phase === 'done' || phase === 'idle' ? idleSince || now() : 0;
      // 还排在它手头那一轮后面：它这会儿说的话、问的问题、出的错都不是这件事的
      if (got.queued && !idleSince) { if (now() - startedAt >= maxMs) break; await sleep(pollMs); continue; }
      if (got.reply) lastReply = got.reply;
      // 被停下、出了错：断之前说的半截话不当结论
      if (got.ended && got.broke) return unfinished(got, lastReply);
      if (got.ended) for (const [t, x] of spawned) if (x.from === targetId && x.startedAt >= startedAt) down.add(t);
      // 它又派给别的对话去做：等下级的结果送回来、它处理完了，再把最后的结论送回去，不拿「已经派出去了」当结果
      if (got.ended && down.size) {
        const parts = [...down].map(t => ({ open: openJobs.has(t), ...turnReply(j?.items, `【跨对话回复 #${t} `) }));
        if (parts.every(x => !x.open && (x.ended || (!x.found && idleSince && now() - idleSince >= graceMs))) && [...down].every(t => !openJobs.has(t))) {
          const bad = parts.findLast(x => x.broke);
          if (bad) return unfinished(bad, bad.reply);
          const final = parts.map(x => x.reply).filter(Boolean).pop() || lastReply;
          return { done: true, ok: !!final, phase: 'done', reply: final, ...(final ? {} : { error: got.note || '目标对话没有给出结果' }) };
        }
        if (now() - startedAt >= maxMs) break;
        await sleep(pollMs); continue;
      }
      if (got.ended && (lastReply || got.next)) return { done: true, ok: !!lastReply, phase: 'done', reply: lastReply, ...(lastReply ? {} : { error: got.note || '目标对话已进入下一轮且未产出回复' }) };
      if (phase === 'ask') return { done: true, ok: false, phase: 'ask', reply: lastReply, error: '目标对话正在等待用户确认' };
      if (phase === 'error') return unfinished({ broke: 'error', note: got.note }, lastReply);
      // 排着却一直没轮到（对话服务重启过，那句并进别的话里补送了）：闲够一分钟就不等了
      if (idleSince && (got.queued ? now() - idleSince >= Math.max(graceMs, 60e3) : lastReply || now() - idleSince >= graceMs)) return lastReply || got.ended ? { done: true, ok: true, phase, reply: lastReply } : { done: true, ok: false, phase, reply: '', error: got.queued ? '这件事一直没轮到，对方没做' : '目标对话没有给出结果' };
      if (now() - startedAt >= maxMs) break;
      await sleep(pollMs);
    }
    return { done: false, ok: true, pending: true, phase: lastPhase, reply: lastReply };
  }

  // 把结果送回发起方；送到了回 true
  async function deliverReply({ tag, from, to, toName, startedAt, result, hops = 1 }) {
    const head = `【跨对话回复 #${tag} 来自「${toName}」（id: ${to}）】`;
    const body = result.reply || (result.error ? `（未能顺利完成：${result.error}）` : '（对方已完成，详细内容可在对方对话中查看）');
    const msg = [
      // 回话回到发起方：它还在派这件事时的那一层，不因为收了回话就从头数
      `${head}${hopNote(hops - 1)}`,
      '（这是此前跨对话派发任务的回传结果；除非用户另行要求，无需再反向回复对方）',
      '',
      result.timeout ? ['（还没做完，不再等了，结果看对方对话）', ...(result.reply ? ['对方目前说到：', result.reply] : [])].join('\n') : body,
    ].join('\n');
    // 发起方不在了（归档了还能恢复）：先不送
    if (!(await tree.nodes()).some(n => n.id === from && !n.missing)) return false;
    // 若发起方正在忙，稍微等它空闲再送入，不打断当前对话
    const deadline = now() + 60000;
    while (!stopped && now() < deadline) {
      const live = await liveSessions();
      const ph = live.get(from)?.phase || '';
      if (ph !== 'run' && ph !== 'ask') break;
      await sleep(Math.min(2000, pollMs * 2));
    }
    if (stopped) return false;
    const ens = await chat.ensure(from).catch(() => ({ ok: false }));
    if (!ens?.ok || ens.kind !== 'chat') return false;
    // 上回其实送进去了、只是没来得及记（主服务正好停了、回话丢了）：不再送一遍
    if ((await snapshotOf(from)).items.some(x => x?.k === 'me' && String(x.text || '').startsWith(head) && !(x.at < startedAt))) return true;
    const sent = await chat.term('agent/send', { method: 'POST', id: from, body: { text: msg } }).catch(() => null);
    return !!sent?.ok;
  }

  // 送一次；没送成的留着，隔一会儿再送，太久了才作罢
  async function handBack(job, rec) {
    resend.delete(job.tag);
    if (!openJobs.has(job.tag)) return;
    const ok = await deliverReply(job).catch(() => false);
    if (!openJobs.has(job.tag) || (stopped && !ok)) return;
    if (ok || now() - job.doneAt >= giveUpMs) {
      rec.delivered = ok;
      openJobs.delete(job.tag);
      await saveOpen();
      if (!ok) notify(`${job.toName} → ${job.from}`, '跨对话任务的结果一直没送回去，结果看对方对话');
      return;
    }
    const wait = Math.min(RETRY_MAX, retryMs * 2 ** (job.tries || 0));
    job.tries = (job.tries || 0) + 1;
    const t = setTimeout(() => void handBack(job, rec), wait);
    t.unref?.();
    resend.set(job.tag, t);
    await saveOpen();
  }

  // 谁派出去过哪些、什么时候：下级的结果可能先送回来（那时 openJobs 里已经没有了），等的人照样认得出它是派出去过的
  function noteSpawn({ tag, from, startedAt }) { spawned.set(tag, { from, startedAt }); for (const t of [...spawned.keys()].slice(0, -500)) if (!openJobs.has(t)) spawned.delete(t); }
  function watchBackground({ rec, fromNode, targetNode, tag, mark, startedAt, maxMs = bgMaxMs }) {
    rec.callback = true;
    const job = fromNode ? { tag, from: fromNode.id, to: targetNode.id, toName: targetNode.name, mark, startedAt, hops: rec.hops, agent: rec.agent } : null;
    if (job) { openJobs.set(tag, job); noteSpawn(job); void saveOpen(); }
    void (async () => {
      const res = await waitDone(targetNode.id, mark, startedAt, maxMs).catch(e => ({ done: true, ok: false, reply: '', error: String(e?.message || e) }));
      // 主服务正在退出：没等到结果的留着，起来接着等
      if (stopped && !res.done) return;
      rec.doneAt = now();
      rec.status = res.done ? (res.ok ? 'done' : 'error') : 'timeout';
      rec.firstLine = firstLine(res.reply || res.error || '');
      // 结果先记下再送：送到一半主服务停了，起来接着送
      if (job) {
        if (!openJobs.has(tag)) return;
        job.result = { reply: res.reply || '', error: res.error || '', ...(res.done ? {} : { timeout: true }) };
        job.doneAt = rec.doneAt;
        await saveOpen();
        if (!openJobs.has(tag)) return;
        await handBack(job, rec);
        if (!openJobs.has(tag) && rec.delivered === undefined) return;
      }
      if (res.done && !stopped) notify(`${targetNode.name} → ${fromNode ? fromNode.name : '完成'}`, rec.firstLine || '跨对话任务已完成');
    })();
  }

  // 主服务起来时：上次派出去、还没回传的接着等，做完了没送到的接着送
  async function resume() {
    const nodes = await tree.nodes().catch(() => null);
    for (const x of (await io.read(openFile, [])) || []) {
      if (!x?.tag || !x.from || openJobs.has(x.tag)) continue;
      const target = nodes?.find(n => n.id === x.to), toName = target?.name || x.toName || x.to;
      const rec = { tag: x.tag, from: x.from, to: x.to, toName, agent: x.agent || '', hops: x.hops || 1, status: 'run', at: x.startedAt, doneAt: 0, firstLine: '', callback: true };
      remember(rec);
      // 停着的时候对方被归档、删掉了：等不到了，照实说一声
      if (!x.result && nodes && !target) Object.assign(x, { toName, result: { reply: '', error: '对方对话已经不在了' }, doneAt: now() });
      if (x.result) {
        Object.assign(rec, { status: x.result.timeout ? 'timeout' : x.result.error ? 'error' : 'done', doneAt: x.doneAt || now(), firstLine: firstLine(x.result.reply || x.result.error) });
        const job = { ...x, doneAt: x.doneAt || now() };
        openJobs.set(x.tag, job); noteSpawn(job);
        void handBack(job, rec);
        continue;
      }
      // 停着的这段也算进了等的时间：至少再等两分钟，对话服务可能还在起
      watchBackground({ rec, fromNode: { id: x.from, name: nodes?.find(n => n.id === x.from)?.name || x.from }, targetNode: { id: x.to, name: toName }, tag: x.tag, mark: x.mark, startedAt: x.startedAt, maxMs: Math.max(bgMaxMs, now() - x.startedAt + Math.min(bgMaxMs, 120e3)) });
    }
    await saveOpen();
  }
  // 对话换了编号：还没送到的跟着走（还在等结果的不让移动，见 isOpen）
  async function remap(map) {
    let hit = false;
    for (const j of openJobs.values()) for (const k of ['from', 'to']) if (map[j[k]]) { j[k] = map[j[k]]; hit = true; }
    if (hit) await saveOpen();
  }
  // 彻底删掉的对话：它的结果不留在本机（含内存 history、spawned 与进行中唤醒防回写）
  const forgotten = new Set();
  async function forget(ids) {
    const drop = new Set(ids || []);
    if (!drop.size) return;
    for (const id of drop) forgotten.add(id);
    for (let i = history.length - 1; i >= 0; i--) {
      if (drop.has(history[i].from) || drop.has(history[i].to)) history.splice(i, 1);
    }
    let hit = false;
    for (const [tag, j] of openJobs) {
      if (drop.has(j.from) || drop.has(j.to)) { clearTimeout(resend.get(tag)); resend.delete(tag); openJobs.delete(tag); spawned.delete(tag); hit = true; }
    }
    if (hit) await saveOpen();
  }

  async function send({ from = '', to = '', text = '', wait = false, callback, timeoutSec = 180, force = false, hops = 0, page = '' } = {}) {
    const pageName = String(page || '').replace(/[\s「」【】]+/g, ' ').trim().slice(0, 40);
    if (pageName) { wait = false; callback = false; }
    const clean = String(text || '').trim().slice(0, MAX_TEXT);
    if (!clean) throw Object.assign(new Error('消息内容不能为空'), { status: 400 });
    const target = await resolveNode(to);
    if (target.missing) throw Object.assign(new Error(`「${target.name}」目录不存在`), { status: 400 });
    const fromStr = String(from || '').trim();
    const fromNode = fromStr ? await resolveNode(fromStr).catch(() => null) : null;
    if (fromNode && fromNode.id === target.id) throw Object.assign(new Error('不能给自己发跨对话消息'), { status: 400 });
    if (pageName) {
      const nodes = await tree.nodes(), up = new Map(nodes.map(n => [n.id, n.parent]));
      let at = up.get(target.id);
      for (let i = 0; at && at !== fromNode?.id && i < 50; i++) at = up.get(at);
      if (!fromNode || at !== fromNode.id) throw Object.assign(new Error('页面上提交的只能发给这段对话下面的对话'), { status: 403 });
    }
    // 发起方写错了编号还要回话：回话没处送，对方干完了这边一直等；不要回话的（callback: false）from 可以只是个落款
    if (fromStr && !fromNode && callback !== false && !wait) throw Object.assign(new Error(`没有找到发消息的对话「${fromStr}」：from 写这段对话自己的编号；不用回话就传 callback: false`), { status: 400 });

    const hopCount = Math.max(Number(hops) || 0, fromNode ? await depthOf(fromNode.id) : 0);
    if (hopCount >= MAX_HOPS) throw Object.assign(new Error(`跨对话转发超过最大跳数（${MAX_HOPS}）`), { status: 400 });

    // 先检查目标是否正停在等用户确认或正在忙
    const liveBefore = await liveSessions();
    const phaseBefore = liveBefore.get(target.id)?.phase || '';
    if (phaseBefore === 'ask') throw Object.assign(new Error(`「${target.name}」正在等用户确认，请稍后再发`), { status: 409 });
    // 正忙的：派活排到它这一轮后面、单独一轮（session.mjs），不打断它；要当场等结果的才说忙
    if (phaseBefore === 'run' && wait && !force) throw Object.assign(new Error(`「${target.name}」正在忙，请稍后再发（或传 force: true 排队送入）`), { status: 409 });

    // 叫醒目标对话（自动续接它的原会话，跨 Claude / Codex / Antigravity 通用）；唤醒期间立即标忙，消除冷启动空窗
    waking.add(target.id);
    let ens, sent;
    const tag = randomBytes(2).toString('hex');
    const fromLabel = fromNode ? fromNode.name : (fromStr || '猫窝');
    const fromTag = fromNode ? `（id: ${fromNode.id}）` : '';
    const mark = `【跨对话消息 #${tag} 来自「${fromLabel}」`;
    const prompt = pageName ? [
      `【用户在「${pageName}」页提交】${hopNote(hopCount)}`,
      clean,
    ].join('\n') : [
      `${mark}${fromTag}】${hopNote(hopCount + 1)}`,
      '对方通过 CatBox 跨对话接口发来协作请求：请直接按要求处理并给出清晰答复，不要反复追问确认；完成后第一行写一句话结论。',
      '',
      clean,
    ].join('\n');
    const startedAt = now();
    forgotten.delete(target.id);
    if (fromNode) forgotten.delete(fromNode.id);
    try {
      ens = await chat.ensure(target.id).catch(e => ({ ok: false, error: e.message }));
      if (!ens?.ok || ens.kind !== 'chat') {
        const msg = ens?.busy ? `「${target.name}」正开在外部 Claude 应用里，无法发入` : `无法唤醒「${target.name}」：${ens?.error || ens?.kind || ens?.status || ''}`.replace(/：$/, '');
        throw Object.assign(new Error(msg), { status: ens?.busy ? 409 : 502 });
      }
      sent = await chat.term('agent/send', { method: 'POST', id: target.id, body: { text: prompt } }).catch(() => null);
      if (!sent?.ok) throw Object.assign(new Error(`向「${target.name}」发送消息失败`), { status: 502 });
    } finally {
      waking.delete(target.id);
    }

    const liveAfter = await liveSessions();
    const agent = liveAfter.get(target.id)?.agent || '';
    const wantCallback = callback === undefined ? (!wait && !!fromNode) : (!!callback && !!fromNode);
    const goneMid = forgotten.has(target.id) || (fromNode && forgotten.has(fromNode.id));
    const rec = { tag, from: fromNode?.id || fromStr, to: target.id, toName: target.name, agent, hops: hopCount + 1, status: 'run', at: startedAt, doneAt: 0, firstLine: '', callback: false };
    if (!goneMid) remember(rec);

    if (!wait) {
      if (wantCallback && !goneMid) watchBackground({ rec, fromNode, targetNode: target, tag, mark, startedAt });
      return { ok: true, tag, id: target.id, name: target.name, agent, started: true, callback: wantCallback && !goneMid };
    }

    const maxMs = Math.max(1000, Math.min(waitMaxMs, (Number(timeoutSec) || 180) * 1000));
    const res = await waitDone(target.id, mark, startedAt, maxMs);
    rec.firstLine = firstLine(res.reply || res.error || '');
    if (res.done) {
      rec.doneAt = now();
      rec.status = res.ok ? 'done' : 'error';
      return { ok: res.ok, tag, id: target.id, name: target.name, agent, done: true, phase: res.phase, reply: res.reply, firstLine: rec.firstLine, ...(res.error ? { error: res.error } : {}) };
    }
    // 同步等待超时但目标仍在执行：若允许回传且有发起方，转入后台继续等并在完成后自动回传
    if (callback !== false && fromNode) watchBackground({ rec, fromNode, targetNode: target, tag, mark, startedAt });
    return { ok: true, tag, id: target.id, name: target.name, agent, done: false, pending: true, phase: res.phase, reply: res.reply, callback: callback !== false && !!fromNode };
  }

  async function handle({ req, url, send: reply, body }) {
    const p = url.pathname.replace(/^\/api\/talk(\/|$)/, '/api/chat$1');
    try {
      if (req.method === 'GET' && p === '/api/chat/list') { const chats = await list(); reply(200, { chats, talks: chats }); return true; }
      if (req.method === 'GET' && p === '/api/chat/read') {
        const got = await read(url.searchParams.get('id') || '', url.searchParams.get('limit') || 8);
        reply(200, got);
        return true;
      }
      // 对话页往上滑到顶：从对话自己目录的档案取 before 之前的一页（清空之前的不给）；more 说再往前还有没有
      if (req.method === 'GET' && p === '/api/chat/older') {
        const id = url.searchParams.get('id') || '';
        const before = Number(url.searchParams.get('before')) || 0;
        const limit = Math.max(1, Math.min(200, Number(url.searchParams.get('limit')) || 50));
        const n = (await tree.nodes()).find(x => x.id === id);
        if (!n?.dir || n.missing || !before) { reply(200, { items: [], more: false }); return true; }
        const since = clearedOf((await talks.all())[id]);
        const got = await talkArchive.recent(id, { home: n.dir, since, before, limit: limit + 1 }).catch(() => []);
        const items = got.slice(-limit).map(x => (x?.k === 'ask' && !x.done ? { ...x, done: true } : x));
        reply(200, { items, more: got.length > limit });
        return true;
      }
      // 左栏搜聊过的话：各段对话自己的档案里现找（清空之前的、无痕和隐藏的不找），新的在前
      if (req.method === 'GET' && p === '/api/chat/search') {
        const q = (url.searchParams.get('q') || '').trim().slice(0, 100);
        if (q.length < 2) { reply(200, { hits: [] }); return true; }
        const [nodes, book] = await Promise.all([tree.nodes(), talks.all()]), hits = [];
        for (const n of nodes) {
          if (!n.dir || n.missing || n.hidden) continue;
          for (const h of await talkArchive.search(n.id, q, { home: n.dir, since: clearedOf(book[n.id]) }).catch(() => [])) hits.push({ id: n.id, name: n.name, ...h });
        }
        hits.sort((a, b) => b.at - a.at);
        reply(200, { hits: hits.slice(0, 40), more: hits.length > 40 });
        return true;
      }
      if (req.method === 'POST' && p === '/api/chat/send') {
        const j = await body();
        const out = await send({
          from: j.from,
          to: j.to,
          text: j.text,
          wait: !!j.wait,
          callback: 'callback' in j ? !!j.callback : undefined,
          timeoutSec: j.timeoutSec,
          force: !!j.force,
          hops: j.hops,
          page: j.page,
        });
        reply(200, out);
        return true;
      }
    } catch (e) {
      reply(e?.status || 400, { error: String(e?.message || e).slice(0, 240) });
      return true;
    }
    return false;
  }

  return { list, read, send, resume, remap, forget, handle, relays: () => history.slice(), isBusy: id => waking.has(id), isOpen: id => [...openJobs.values()].some(j => !j.result && (j.from === id || j.to === id)), stopAll: () => { stopped = true; for (const t of resend.values()) clearTimeout(t); resend.clear(); } };
}
