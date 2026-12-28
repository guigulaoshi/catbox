// 跨 Session 原生通信：让任意项目的对话（Claude / Codex / Antigravity 互不限制）都能唤醒并给另一个项目对话发消息、查记录、等回复或异步回传。
// 接口（均走主服务 4500，POST 须带 X-Catbox: 1）：
//   GET  /api/talk/list                        列出全部项目对话（id、名字、父级、Agent、当前状态）
//   GET  /api/talk/read?id=<编号或名字>&limit=8 只读查看目标最近记录（在线读实时快照，休眠读本地缓存，不叫醒目标）
//   POST /api/talk/send                        { from, to, text, wait?, callback?, timeoutSec?, force?, hops? }
// 转发跳数由平台自己算：发起方正在处理一条别的对话发来的消息（消息头上写着第几跳），它再发就接着数，超过 MAX_HOPS 拒掉。
//   GET  /api/talk/relays                      查看最近跨对话派发记录与状态
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { readJson, writeJson } from '../lib/agent/jsonfile.mjs';
import { createArchive } from '../lib/agent/archive.mjs';
import { clearedOf } from './chats.mjs';
import { notify as osNotify } from '../lib/os.mjs';

const MAX_HOPS = 3;
const MAX_TEXT = 20000;
const KEEP_HISTORY = 30;
// 结果没送成的隔一会儿再送：间隔翻倍，最长半小时，一天还送不进就作罢
const RETRY_MAX = 30 * 60e3, GIVE_UP_MS = 24 * 3600e3;
const safeId = id => String(id || 'misc').replace(/[^\p{L}\p{N}_.-]+/gu, '_');
const firstLine = s => String(s || '').replace(/\r/g, '').split('\n').map(l => l.trim()).find(Boolean)?.slice(0, 160) || '';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const HOP_HEAD = /^【跨对话(?:消息|回复) #\w+ 来自[^\n]*】（第 (\d+) 跳）(?:\n|$)/;
const hopNote = n => (n > 0 ? `（第 ${n} 跳）` : '');

const macNotify = (title, text) => {
  if (process.env.CATBOX_STAGING || process.env.CATBOX_TEST === '1') return;
  osNotify(String(title || '').slice(0, 180), String(text || '').slice(0, 180));
};

export function createRelay({ home, tree, talks, chat, pollMs = 1000, waitMaxMs = 600000, bgMaxMs = 90 * 60e3, retryMs = 60e3, giveUpMs = GIVE_UP_MS, now = Date.now, notify = macNotify }) {
  const talkArchive = createArchive({ dir: path.join(home, 'relay-history-unused') });   // 只按对话目录读（recent 带 home），不往这里写
  const history = [];
  // 持久化待回传的任务。发起方可休眠，主服务换进程后继续处理回传；带 result 的是对方已经做完（或不再等）、还没送到发起方的。
  const openFile = path.join(home, 'relays-open.json'), openJobs = new Map();
  let saving = Promise.resolve();
  const saveOpen = () => (saving = saving.then(() => writeJson(openFile, [...openJobs.values()])).catch(e => console.error(`等回传的没记上：${e.message}`)));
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
    const last = snap.items.filter(x => x?.k === 'me').pop();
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
      .map(it => ({ k: it.k, text: String(it.text || it.title || '').slice(0, 4000), ...(it.at ? { at: it.at } : {}) }));
    return {
      id: node.id,
      name: node.name,
      agent: sess?.agent || snap.agent || book[node.id]?.agent || '',
      phase: sess?.phase || '',
      live: snap.live,
      items,
    };
  }

  function extractReply(items, mark) {
    const idx = items.map(x => x?.k === 'me' && String(x.text || '').startsWith(mark)).lastIndexOf(true);
    if (idx < 0) return { found: false, closed: false, reply: '', lastNote: '' };
    const nextMe = items.findIndex((x, i) => i > idx && x?.k === 'me');
    const after = nextMe >= 0 ? items.slice(idx + 1, nextMe) : items.slice(idx + 1);
    // 取本轮最后一条非空 ai 回复（截断到下一条用户消息之前，避免串取后续无关轮次的回复）
    const reply = after.filter(x => x?.k === 'ai' && x.text).map(x => String(x.text).trim()).filter(Boolean).pop() || '';
    const lastNote = after.filter(x => x?.k === 'note' && x.text).map(x => String(x.text).trim()).pop() || '';
    return { found: true, closed: nextMe >= 0, reply, lastNote };
  }

  async function waitDone(targetId, mark, startedAt, maxMs) {
    let lastPhase = 'run', lastReply = '';
    const graceMs = Math.min(10000, Math.max(pollMs * 4, 200));
    while (!stopped) {   // 重启后接着等的可能早就超时了，也至少看一眼做完没有
      const [live, r] = await Promise.all([liveSessions(), chat.term('agent/snapshot', { id: targetId }).catch(() => null)]);
      const phase = live.get(targetId)?.phase || '';
      if (phase) lastPhase = phase;
      // 对方的会话收掉了：对话本身被归档、删掉的照实说没做完；对话还在的从记录里取最后那句
      if (r?.status === 404 || phase === 'gone') {
        const nodes = await tree.nodes().catch(() => null);
        if (nodes && !nodes.some(n => n.id === targetId && !n.missing)) return { done: true, ok: false, phase: 'gone', reply: '', error: `对方对话已经归档或删掉了，这件事可能没做完${lastReply ? `；对方最后说到：${lastReply}` : ''}` };
        const kept = extractReply((await snapshotOf(targetId)).items, mark).reply || lastReply;
        return { done: true, ok: !!kept, phase: 'gone', reply: kept, error: kept ? '' : '目标对话已关闭，结果在对话记录里' };
      }
      const j = r?.ok ? await r.json().catch(() => null) : null;
      const got = j && Array.isArray(j.items) ? extractReply(j.items, mark) : { found: false, closed: false, reply: '', lastNote: '' };
      if (got.reply) lastReply = got.reply;
      if (got.closed) return { done: true, ok: !!lastReply, phase: 'done', reply: lastReply, ...(lastReply ? {} : { error: got.lastNote || '目标对话已进入下一轮且未产出回复' }) };
      if (phase === 'ask') return { done: true, ok: false, phase: 'ask', reply: lastReply, error: '目标对话正在等待用户确认' };
      if (phase === 'error') return { done: true, ok: !!lastReply, phase, reply: lastReply, error: lastReply ? '' : (got.lastNote || '目标对话异常结束') };
      if ((phase === 'done' || phase === 'idle') && (lastReply || now() - startedAt >= graceMs)) return { done: true, ok: true, phase, reply: lastReply };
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

  function watchBackground({ rec, fromNode, targetNode, tag, mark, startedAt, maxMs = bgMaxMs }) {
    rec.callback = true;
    const job = fromNode ? { tag, from: fromNode.id, to: targetNode.id, toName: targetNode.name, mark, startedAt, hops: rec.hops, agent: rec.agent } : null;
    if (job) { openJobs.set(tag, job); void saveOpen(); }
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
    for (const x of (await readJson(openFile, [])) || []) {
      if (!x?.tag || !x.from || openJobs.has(x.tag)) continue;
      const target = nodes?.find(n => n.id === x.to), toName = target?.name || x.toName || x.to;
      const rec = { tag: x.tag, from: x.from, to: x.to, toName, agent: x.agent || '', hops: x.hops || 1, status: 'run', at: x.startedAt, doneAt: 0, firstLine: '', callback: true };
      remember(rec);
      // 停着的时候对方被归档、删掉了：等不到了，照实说一声
      if (!x.result && nodes && !target) Object.assign(x, { toName, result: { reply: '', error: '对方对话已经不在了' }, doneAt: now() });
      if (x.result) {
        Object.assign(rec, { status: x.result.timeout ? 'timeout' : x.result.error ? 'error' : 'done', doneAt: x.doneAt || now(), firstLine: firstLine(x.result.reply || x.result.error) });
        const job = { ...x, doneAt: x.doneAt || now() };
        openJobs.set(x.tag, job);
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
  // 彻底删掉的对话：它的结果不留在本机
  async function forget(ids) {
    let hit = false;
    for (const [tag, j] of openJobs) if (ids.includes(j.from) || ids.includes(j.to)) { clearTimeout(resend.get(tag)); resend.delete(tag); openJobs.delete(tag); hit = true; }
    if (hit) await saveOpen();
  }

  async function send({ from = '', to = '', text = '', wait = false, callback, timeoutSec = 180, force = false, hops = 0 } = {}) {
    const clean = String(text || '').trim().slice(0, MAX_TEXT);
    if (!clean) throw Object.assign(new Error('消息内容不能为空'), { status: 400 });
    const target = await resolveNode(to);
    if (target.missing) throw Object.assign(new Error(`「${target.name}」目录不存在`), { status: 400 });
    const fromStr = String(from || '').trim();
    const fromNode = fromStr ? await resolveNode(fromStr).catch(() => null) : null;
    if (fromNode && fromNode.id === target.id) throw Object.assign(new Error('不能给自己发跨对话消息'), { status: 400 });
    // 发起方写错了编号还要回话：回话没处送，对方干完了这边一直等；不要回话的（callback: false）from 可以只是个落款
    if (fromStr && !fromNode && callback !== false && !wait) throw Object.assign(new Error(`没有找到发消息的对话「${fromStr}」：from 写这段对话自己的编号；不用回话就传 callback: false`), { status: 400 });

    const hopCount = Math.max(Number(hops) || 0, fromNode ? await depthOf(fromNode.id) : 0);
    if (hopCount >= MAX_HOPS) throw Object.assign(new Error(`跨对话转发超过最大跳数（${MAX_HOPS}）`), { status: 400 });

    // 先检查目标是否正停在等用户确认或正在忙
    const liveBefore = await liveSessions();
    const phaseBefore = liveBefore.get(target.id)?.phase || '';
    if (phaseBefore === 'ask') throw Object.assign(new Error(`「${target.name}」正在等用户确认，请稍后再发`), { status: 409 });
    if (phaseBefore === 'run' && !force) throw Object.assign(new Error(`「${target.name}」正在忙，请稍后再发（或传 force: true 排队送入）`), { status: 409 });

    // 叫醒目标对话（自动续接它的原会话，跨 Claude / Codex / Antigravity 通用）；唤醒期间立即标忙，消除冷启动空窗
    waking.add(target.id);
    let ens, sent;
    const tag = randomBytes(2).toString('hex');
    const fromLabel = fromNode ? fromNode.name : (fromStr || '猫窝');
    const fromTag = fromNode ? `（id: ${fromNode.id}）` : '';
    const mark = `【跨对话消息 #${tag} 来自「${fromLabel}」`;
    const prompt = [
      `${mark}${fromTag}】${hopNote(hopCount + 1)}`,
      '对方通过 CatBox 跨对话接口发来协作请求：请直接按要求处理并给出清晰答复，不要反复追问确认；完成后第一行写一句话结论。',
      '',
      clean,
    ].join('\n');
    const startedAt = now();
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
    const rec = { tag, from: fromNode?.id || fromStr, to: target.id, toName: target.name, agent, hops: hopCount + 1, status: 'run', at: startedAt, doneAt: 0, firstLine: '', callback: false };
    remember(rec);

    if (!wait) {
      if (wantCallback) watchBackground({ rec, fromNode, targetNode: target, tag, mark, startedAt });
      return { ok: true, tag, id: target.id, name: target.name, agent, started: true, callback: wantCallback };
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
