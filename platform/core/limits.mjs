// 额度用完时怎么办（设置 › Agent「额度用完时」，存在 agents.json 的 onLimit）：
//   stop   停下不动，等你自己来
//   wait   停下，等额度恢复了自动说一句「接着做」（默认；恢复时间过了一分钟后就做；不知道几点恢复的先等半小时试一次，
//          试了还是没额度就把间隔翻倍（一小时、两小时……最长 8 小时），同一段对话前面报过的恢复时间还没到就照它等）
//   switch 照备用模型列表的先后，交给头一个还有额度的接着做；都没额度就等着，列表里（和现在这个）哪个先恢复就用哪个。没列的模型绝不自动用
// 对话服务在一段对话因为额度用完停下时记下 limit（/sessions 里带 { at, resetAt }，落盘在它的 runtime/limits.json），并马上 POST /api/limits/hit 告诉这里；
// 这里每次停下只处理一回，处理过哪次、几点接着做落盘在数据目录 limit-waits.json：主服务或对话服务重启了，到点照样接着做。
// 万一通知丢了，每 10 分钟再对一遍。
import { readFile } from 'node:fs/promises';
import { writeText } from '../lib/agent/jsonfile.mjs';
import { goOnText, LIMIT_BACK, LIMIT_TRY, limitMoved } from '../lib/agent/go-on.mjs';
const MISS_MS = 60e3, MISS_MAX = 30 * 60e3;
const RETRY_MS = 30 * 60e3;   // 不知道几点恢复：先等半小时试一次
const RETRY_MAX = 8 * 3600e3; // 一直没恢复：间隔翻倍，最长这么久
const TRIED_MS = 10 * 60e3;   // 试了以后这么久之内又撞上额度，算「试了还没恢复」
const LOOK_MS = 10 * 60e3;    // 换备用模型、都没额度时，隔这么久重看一遍列表
const AFTER_MS = 60e3;        // 恢复时间过后再等一分钟，免得卡点
// 备用模型写成 'Agent:模型|强度'（没强度不带 |）
const split = k => { const i = k.lastIndexOf('|'); return i > 0 ? [k.slice(0, i), k.slice(i + 1)] : [k, '']; };
const sleep = ms => new Promise(r => setTimeout(r, ms).unref?.());
const MAX_WAIT = 24 * 3600e3;  // 定时器一次最多定这么久（超过 2^31-1 毫秒的会立刻触发），没到点再接着定
const KEEP_MS = 7 * 86400e3;  // 处理过的记号留一周，免得重启后同一次停下又处理一回

export function createLimits({ chat, agents, switcher, store, file = '', every = 10 * 60e3, after = AFTER_MS, now = Date.now, log = line => console.error(line), alerts = null, lang = async () => 'zh', gap = 3000, uidOf = async id => id, idOf = async uid => uid }) {
  const isEn = async () => (await Promise.resolve().then(lang).catch(() => 'zh')) === 'en';
  // 按对话的 uid 记（移动不变，新建同名的不沾旧的）。uidOf(编号)、idOf(uid, 上回的编号)：没有这段对话回空
  // uid → { id: 上回的编号, parked: 到点时对话不在（归档了），不再自动发, at: 处理过的那次 limit.at, due: 几点接着做（0 = 不用等）, resetAt: 已知的恢复时间, tries: 不知道几点恢复时连着试了几回, poked: 上回去试的时间, pick: 在等列表里哪个先恢复, out: { 模型: { at 哪次撞上的, resetAt, tries } }, own: 用户自己选的那个模型, went: 上回替他换成的 }
  const handled = new Map();
  const timers = new Map();    // uid → 等恢复的定时器
  let loop = null, loaded = null, saving = Promise.resolve();

  const load = () => (loaded ||= (async () => {
    if (!file) return;
    let j = {};
    try { j = JSON.parse(await readFile(file, 'utf8').catch(() => '{}') || '{}'); } catch { j = {}; }
    let old = false;
    for (const [k, v] of Object.entries(j && typeof j === 'object' ? j : {})) {
      if (!v || !Number(v.at) || !(now() - v.at < KEEP_MS || Number(v.due) || v.parked)) continue;
      // 老记录是按编号存的：找到那段补上 uid；对话已经没了的认不出是谁，拿掉
      const uid = v.id ? k : await Promise.resolve(uidOf(k)).catch(() => k);
      if (!v.id) old = true;
      if (uid) handled.set(uid, { id: String(v.id || k), ...(v.parked ? { parked: true } : {}), at: Number(v.at), due: Number(v.due) || 0, resetAt: Number(v.resetAt) || 0, tries: Number(v.tries) || 0, poked: Number(v.poked) || 0, miss: Number(v.miss) || 0, text: String(v.text || ''), ...(v.pick ? { pick: true } : {}), ...(v.out && typeof v.out === 'object' ? { out: v.out } : {}), own: String(v.own || ''), went: String(v.went || '') });
    }
    if (old) await save();
  })().catch(() => { loaded = null; }));
  const save = () => {
    if (!file) return saving;
    saving = saving.then(() => writeText(file, JSON.stringify(Object.fromEntries(handled)), { mode: 0o644 })).catch(e => log(`额度：记号写不进去：${e.message || e}`));
    return saving;
  };
  const mark = (uid, at, due = 0, more = {}) => { const prev = handled.get(uid); handled.set(uid, { id: prev?.id || uid, resetAt: 0, tries: 0, poked: 0, miss: 0, text: '', ...(prev?.at === at ? prev : {}), ...more, at, due }); return save(); };
  // 这次停下还归这里管：等的工夫里对话可能删了，或又停了一次
  const still = (uid, at) => handled.get(uid)?.at === at;

  async function sessions() {
    const r = await chat.term('sessions').catch(() => null);
    const j = r?.ok ? await r.json().catch(() => null) : null;
    return j?.sessions || [];
  }
  // 对话开着就直接说；没开着先开起来；换 Agent 刚重开的，起好之前会被拒，多试几次
  // 每回都重新按 uid 找：试的这会儿对话移走、归档了不会发到别的对话里
  async function say(uid, text) {
    let id = '';
    for (let i = 0; i < 10; i++) {
      id = await idOf(uid, handled.get(uid)?.id);
      if (!id) return false;
      await chat.ensure(id).catch(() => null);
      const r = await chat.term('agent/send', { method: 'POST', id, body: { text } }).catch(() => null);
      if (r?.ok) return true;
      await sleep(gap);
    }
    log(`额度：${id} 发不出去`);
    return false;
  }
  // 到点 due 接着做；重启后照落盘的 due 重新定上（已经过了的马上做）
  function arm(uid, at, due) {
    clearTimeout(timers.get(uid));
    const left = due - now();
    const t = setTimeout(left > MAX_WAIT ? () => arm(uid, at, due) : async () => {
      timers.delete(uid);
      // 排上以后你改成了「停下不动」：不发
      const { mode = 'wait', fallbacks = [] } = await agents.onLimit().catch(() => null) || {};
      if (mode === 'stop') { await mark(uid, at, 0); return; }
      if (!still(uid, at)) return;
      // 对话不在了（归档、删了）：不发也不再试，记号留着；恢复回来由用户自己接着说
      const id = await idOf(uid, handled.get(uid).id);
      if (!still(uid, at)) return;
      if (!id) { await mark(uid, at, 0, { parked: true }); return; }
      // 对话服务重启过、这一条还没开：先开起来，它会带回落盘的额度记号
      await chat.ensure(id).catch(() => null);
      const s = (await sessions()).find(x => x.id === id);
      if (!still(uid, at)) return;
      const had = handled.get(uid), known = (had.resetAt || 0) > 0;
      // 期间你自己说过话、或者已经接着在干：不用再催
      if (s && (!s.limit || s.limit.at !== at || s.phase === 'run')) { await mark(uid, at, 0, { id, poked: now() }); return; }
      // 在等列表里哪个先恢复的：再看一遍；等的工夫里改成了「等恢复后接着做」的，照那样重新等
      if (!had.text && mode === 'switch' && fallbacks.length) { await pick(uid, id, at, fallbacks); return; }
      if (!had.text && had.pick) { await mark(uid, at, 0, { pick: false }); await waitFor(uid, at, s?.limit?.resetAt || 0); return; }
      log(`额度：${id} 到点了，接着做`);
      // 不知道几点恢复的只是去试一下，不说「恢复了」；发出去了才算完，没发出去的隔一阵再来
      await resumeWith(uid, id, at, had.text || goOnText(known ? LIMIT_BACK : LIMIT_TRY, await isEn()));
    }, Math.max(0, Math.min(left, MAX_WAIT)));
    t.unref?.();
    timers.set(uid, t);
  }
  // 没发出去：1 分钟后再来，每次翻倍，最多隔半小时；连着几次都不行就报给用户，照样接着试
  async function again(uid, id, at, text = handled.get(uid)?.text || '') {
    const miss = (handled.get(uid)?.miss || 0) + 1, due = now() + Math.min(MISS_MAX, MISS_MS * 2 ** (miss - 1));
    await mark(uid, at, due, { id, miss, text });
    if (miss === 3) await alerts?.report({ key: `limit:${id}:${at}`, to: id, title: '额度恢复了但没接上', text: `⚠️ 额度到点了，但「${id}」一直打不开或发不进去（可能正开在 Claude 应用里），刚才没做完的事还停着。平台会接着试；也可以自己打开那段对话说一声「接着做」。`,
      en: { title: 'Usage is back, but the work did not resume', text: `⚠️ The usage limit has reset, but "${id}" could not be opened or messaged (it may be open in the Claude app), so its unfinished work is still paused. CatBox will keep trying; you can also open that chat and say "continue".` } }).catch(() => {});
    arm(uid, at, due);
  }
  // prev：这段对话上一次停下的记号（处理新的一次之前取）
  async function waitFor(uid, at, resetAt, prev = null) {
    // 这次没说几点恢复，但前面报过、还没到：照前面的等
    if (!resetAt && prev?.resetAt > now()) resetAt = prev.resetAt;
    // 不知道几点恢复：上回去试了、没多久又撞上，间隔翻倍
    const tries = !resetAt && prev?.poked && at - prev.poked < TRIED_MS ? (prev.tries || 0) + 1 : 0;
    const due = now() + (resetAt ? Math.max(0, resetAt - now()) + after : Math.min(RETRY_MS * 2 ** tries, RETRY_MAX));
    await mark(uid, at, due, { resetAt, tries, poked: 0 });
    arm(uid, at, due);
  }
  // 这个模型这会儿用不用得上：{ ok, at 不行的话大概几点能行, sure 是看着额度说的，不是去试 }。
  // 先看额度窗口；查不到的、刚撞上（窗口还没跟上）的照这段对话撞上的记录 out[模型] = { at, resetAt, tries } 算
  async function usable(key, out) {
    const [agent, model] = [key.slice(0, key.indexOf(':')), key.slice(key.indexOf(':') + 1)], hit = out[key];
    let ws = [];
    try { ws = await Promise.race([switcher.usage.forModel(agent, model), sleep(20e3).then(() => [])]); } catch { /* 查不到 */ }
    const seen = ws.filter(w => w.left != null), empty = seen.filter(w => Number(w.left) <= 0);
    if (empty.length) return { ok: false, at: empty.every(w => w.resetAt > now()) ? Math.max(...empty.map(w => w.resetAt)) + after : now() + RETRY_MS };
    if (!hit || (seen.length && !hit.tries && now() - hit.at >= TRIED_MS)) return { ok: true, sure: true };
    const at = hit.resetAt ? hit.resetAt + after : hit.at + Math.min(RETRY_MS * 2 ** (hit.tries || 0), RETRY_MAX);
    return { ok: now() >= at, at, sure: !!hit.resetAt };
  }
  // 换备用模型：从头看一遍列表（用户自己选的那个不在列表里的排最前，能接着用就不换），头一个用得上的接着做；都用不上就等，哪个先恢复用哪个
  async function pick(uid, id, at, fallbacks) {
    const cur = await switcher.current(id).catch(() => null), list = await switcher.catalog({ includeHidden: true }).catch(() => []);
    const curKey = cur ? `${cur.agent}:${cur.model}` : '', rows = fallbacks.map(split), { out = {}, own = '' } = handled.get(uid) || {};
    for (const k of [curKey, own]) if (k && !rows.some(([key]) => key === k)) rows.unshift([k, '']);
    let next = now() + LOOK_MS;   // 说早恢复就早恢复、列表也可能改了：等着的时候隔一阵就再看一遍，只看额度，不往对话里发
    for (const [key, want] of rows) {
      const entry = list.find(m => `${m.agent}:${m.model}` === key);
      if (!entry && key !== curKey) continue;
      const q = await usable(key, out);
      if (!still(uid, at)) return;
      if (!q.ok) { next = Math.min(next, Math.max(q.at, now() + 1000)); continue; }
      if (key === curKey) {
        log(`额度：${id} ${key} 恢复了，接着做`);
        await resumeWith(uid, id, at, goOnText(q.sure ? LIMIT_BACK : LIMIT_TRY, await isEn()));
        return;
      }
      if (await change(uid, id, at, cur, list.find(m => `${m.agent}:${m.model}` === curKey), entry, want)) return;
    }
    log(`额度：${id} 列表里的模型都没额度，哪个先恢复用哪个`);
    if (!still(uid, at)) return;
    await mark(uid, at, next, { pick: true });
    arm(uid, at, next);
  }
  async function resumeWith(uid, id, at, text) {
    const sent = await say(uid, text);
    if (!still(uid, at)) return;
    if (sent) await mark(uid, at, 0, { id, poked: now(), miss: 0, text: '', pick: false });
    else await again(uid, id, at, text);
  }
  // 换给 entry 接着做；没换成回 false，接着看列表里下一个
  async function change(uid, id, at, cur, from, entry, want) {
    const key = `${entry.agent}:${entry.model}`, label = `${entry.group} ${entry.name}`, text = limitMoved(from ? `${from.group} ${from.name}` : '', label, await isEn());
    log(`额度：${id} 换给 ${key}`);
    await mark(uid, at, 0, { went: key, pick: false });
    try {
      const effort = entry.efforts?.includes(want) ? want : '', tune = { model: entry.model, effort };
      if (cur?.agent === entry.agent) {
        const r = await chat.term('agent/retune', { method: 'POST', id, body: { ...tune, label } }).catch(() => null);
        // 当场换不了、收掉重开的：这句由那边换好了再说
        if (r?.ok) await store.setTune(id, entry.agent, tune);
        else { const re = await switcher.retune(id, tune, { say: text }); if (re?.held || re?.said || re?.dropped) return true; }
      } else {
        await store.setTune(id, entry.agent, tune);
        // 后台还有任务在跑：等它跑完才换得过去，这句也等换好了由那边说；这会儿发只会又撞上旧 Agent 的额度
        const r = await switcher.move(id, entry.agent, { model: entry.model, effort, label, say: text });
        if (r?.held || r?.said) return true;
      }
    } catch (e) { log(`额度：${id} 换 ${key} 没换成：${e.message || e}`); return false; }
    await resumeWith(uid, id, at, text);
    return true;
  }
  let checking = null, checkAgain = false;
  async function checkOnce() {
    await load();
    const list = await sessions();
    const { mode, fallbacks } = await agents.onLimit();
    for (const s of list) {
      if (!s.limit || s.phase === 'run') continue;
      const uid = await Promise.resolve(uidOf(s.id)).catch(e => { log(`额度：${s.id} 认不出是哪段对话：${e.message || e}`); return ''; });
      if (!uid) continue;
      const prev = handled.get(uid) || null, swap = mode === 'switch' && fallbacks.length > 0;
      if (prev?.at === s.limit.at) {
        // 本来在干等恢复、刚改成「换备用模型」的：现在就看列表
        if (swap && prev.due && !prev.pick && !prev.text) await pick(uid, s.id, s.limit.at, fallbacks);
        continue;
      }
      // 这段对话各个模型最近一次撞上额度是什么时候：查不到额度的靠它认，不会两个都用完了还来回换
      const cur = await Promise.resolve(switcher.current?.(s.id)).catch(() => null), key = cur ? `${cur.agent}:${cur.model}` : '', was = prev?.out?.[key];
      const out = Object.fromEntries(Object.entries(prev?.out || {}).filter(([, v]) => now() - v.at < KEEP_MS));
      if (key) out[key] = { at: s.limit.at, resetAt: s.limit.resetAt || (was?.resetAt > now() ? was.resetAt : 0), tries: was && prev.poked && s.limit.at - prev.poked < TRIED_MS ? (was.tries || 0) + 1 : 0 };
      // 这会儿用的是上回替他换成的：用户自己选的还是原来那个；别的就是他自己选的
      const own = key && key === prev?.went ? prev.own : key;
      await mark(uid, s.limit.at, 0, { id: s.id, pick: false, out, own, went: own === key ? '' : key });
      if (mode === 'stop') continue;
      if (swap) await pick(uid, s.id, s.limit.at, fallbacks);
      else await waitFor(uid, s.limit.at, s.limit.resetAt || 0, prev);
    }
  }
  function check() {
    if (checking) { checkAgain = true; return checking; }
    checking = (async () => { try { do { checkAgain = false; await checkOnce(); } while (checkAgain); } finally { checking = null; } })();
    return checking;
  }
  const run = () => check().catch(e => log(`额度：${e.message || e}`));
  // 起来时：落盘里还没到点的接着定上，再对一遍
  async function resume() {
    await load();
    const cut = now() - KEEP_MS;
    for (const [uid, v] of handled) if (v.at < cut && !v.due && !v.parked) handled.delete(uid); else if (v.due && !timers.has(uid)) arm(uid, v.at, v.due);
    await run();
  }
  // POST /api/limits/hit（对话服务在一段对话因为额度用完停下时发）：马上处理
  async function handle({ req, url, send }) {
    if (url.pathname !== '/api/limits/hit' || req.method !== 'POST') return false;
    // 对话服务先回了这里，sessions 里也要能看到这次停下，稍等一下再对
    setTimeout(() => void run(), 500).unref?.();
    send(200, { ok: true });
    return true;
  }
  async function isLimited(id) {
    await load();
    if (handled.get(await uidOf(id))?.due) return true;
    const s = (await sessions()).find(x => x.id === id);
    return !!(s?.limit && s.phase !== 'run');
  }
  async function clear(id) {
    await load();
    const uid = await uidOf(id);
    clearTimeout(timers.get(uid));
    timers.delete(uid);
    const prev = handled.get(uid);
    if (prev?.due) { handled.set(uid, { ...prev, due: 0 }); await save(); }
  }
  async function forget(uids) {
    await load();
    let hit = false;
    for (const uid of uids || []) {
      clearTimeout(timers.get(uid));
      timers.delete(uid);
      if (handled.delete(uid)) hit = true;
    }
    if (hit) await save();
  }
  // 对话换了编号：记着的「上回的编号」跟着改（目录被拷过、几段 uid 一样时靠它认）
  async function remap(map) {
    await load();
    const uids = new Set(await Promise.all(Object.values(map).map(id => uidOf(id))));
    const hit = [...handled].filter(([uid, v]) => map[v.id] && uids.has(uid));
    for (const [, v] of hit) v.id = map[v.id];
    if (hit.length) await save();
  }
  return {
    check, handle, resume, isLimited, clear, forget, remap,
    start() { if (!loop) { void resume(); loop = setInterval(() => void run(), every); loop.unref?.(); } },
    stop() { clearInterval(loop); loop = null; for (const t of timers.values()) clearTimeout(t); timers.clear(); },
  };
}
