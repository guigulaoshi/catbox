// 独享资源的锁：一次只能一段对话用的东西（本机主浏览器 chrome、Windows 实机 windows、USB 手机、模拟器……）。
// 要用先拿锁、用完放，有人占着就排队、先来先轮；同时需要多个资源时必须一次性全部申请（原子全拿或全不拿，申请不到一个都不锁）。
// 同一段对话（不管哪个进程）拿着一把时再申另一把直接拒绝，不然两段对话各拿一把会互相等死；它在用的那几样再申照常（同一票的子进程不用再拿，见 lib/lock-client.mjs 的 CATBOX_LOCK_HELD；另一条命令排队等）。
// 按对话占的（hold）不算在内：等的时候有时限、久不用会自己放，等不死。
// 拿锁的进程没了平台自动放，排队的那头不再来问了（进程没了、或隔 staleMs 没再问）就从队里去掉。
// 手机、模拟器按对话占（take 带 hold）：一段对话用手机是一连串命令，占住后它接着用不用再拿，它自己的脚本照常能拿；说完话一分钟没用、或忙着但 10 分钟没用就放。
// 对话里敲的 adb 都自动这样占（bin/adb-lock.mjs）。
// 改动装机、重启这类动作由脚本自己拿锁（bin/lock.mjs、lib/lock-client.mjs），不靠 Agent 记。
// 谁占着另记进 file：主服务重启后接着认（进程没了的照旧放），排队的不记、自己再来问；电脑重启过的记录不认。
//   GET  /api/locks                                          → { locks: [{ name, holder, queue }], resources: [...] }（resources 由 server 给的 resources() 列）
//   POST /api/locks/take { name|names, chat, what, pid, ticket?, wait? } → 全拿到 { ok: true, ticket, names }；没拿到等最多 wait 毫秒（≤ 25 秒），回 { ok: false, ticket, names, holder, holders, ahead }
//   POST /api/locks/take { name, chat, what, hold: true, … } 按对话占住（再来一次就是「还在用」）
//   POST /api/locks/give { name|names, ticket } 放锁；{ name, chat, hold: true } 放掉这段对话占的；{ name, force: true } 是用户在「资源」页强制放开占着的
import { randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { uptime } from 'node:os';
import { renameRetrySync } from '../lib/portable.mjs';

const NAME = /^[\w.:@-]{1,80}$/;
const aliveDefault = pid => { try { process.kill(pid, 0); return true; } catch (e) { return e?.code === 'EPERM'; } };

// 拒绝时说清楚：占着什么、在干什么、该怎么申
function refusal(held, extra) {
  const cut = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
  const has = [...new Set(held.flatMap(h => h.names))], what = held.map(h => h.what).find(Boolean);
  const lead = `${held[0].chat ? '这段对话' : '这个进程'}已持有其他资源锁「${cut(has.join(', '), 50)}」${what ? `（${cut(what, 30)}）` : ''}`;
  return extra.length ? `${lead}，不能再单独申「${cut(extra.join(', '), 50)}」：要用的几样一次申完，或等它用完再申` : `${lead}，不用再申一次`;
}

function parseNames({ name, names } = {}) {
  const raw = Array.isArray(names) ? names : String(name || '').split(',');
  const out = [...new Set(raw.map(x => String(x || '').trim()).filter(Boolean))].sort();
  if (!out.length || out.some(n => !NAME.test(n))) throw new Error('资源名不对');
  return out;
}

export function createLocks({ alive = aliveDefault, now = Date.now, onChange = null, staleMs = 60e3, tickMs = 2000, every = (fn, ms) => setInterval(fn, ms), stop = clearInterval, later = setTimeout, cancel = clearTimeout, holdMs = 10 * 60e3, idleMs = 60e3, reserveMs = 60e3, chatBusy = async () => false, resources = async () => [], file = '' } = {}) {
  const holders = new Map();    // name → entry（一次锁多个资源时，这些资源指向同一 entry）
  let queue = [];               // 全局 FIFO 等待队列：[{ ticket, names, chat, what, pid, at, seen }]
  const wakers = new Set();     // 等着的 take 请求：有变化就叫醒它们再看一眼
  const asking = new Set();     // 正在查 chatBusy 的 hold ticket（仅内存态，不落盘）
  let ticker = null;
  const changed = () => { save(); for (const w of [...wakers]) w(); onChange?.(); };
  let saved = '';
  function save() {
    if (!file) return;
    const entries = [...new Set(holders.values())];
    const text = JSON.stringify({ entries, names: Object.fromEntries([...holders].map(([n, e]) => [n, entries.indexOf(e)])) });
    if (text === saved) return;
    try { writeFileSync(`${file}.tmp`, JSON.stringify({ at: Date.now(), ...JSON.parse(text) })); renameRetrySync(`${file}.tmp`, file); saved = text; } catch { /* 记不下来只是重启后要重新占 */ }
  }
  const live = e => !!e && ((e.hold && e.since) || !e.pid || alive(e.pid));   // 按对话占的不看进程：每条命令一个进程，跑完就没了
  const ownHold = (n, chat) => { const h = holders.get(n); return !!(h?.hold && chat && h.chat === chat); };
  const releaseTicket = ticket => {
    asking.delete(ticket);
    let hit = false;
    for (const [n, h] of [...holders]) if (h.ticket === ticket) {
      // 这段对话自己的脚本用完了：还给它原来占着的，不让别人插进来
      if (h.under?.[n]) { h.under[n].seen = now(); holders.set(n, h.under[n]); } else holders.delete(n);
      hit = true;
    }
    return hit;
  };
  const view = e => ({ chat: e.chat, what: e.what, pid: e.pid, since: e.since || e.at, ...(e.names.length > 1 ? { names: [...e.names] } : {}) });

  // 理一遍：占着的人没了就整票放、排队里不来问的去掉、按 FIFO 扫描能一次性全拿的原子授予（拿不全一个都不锁）
  function settle() {
    let moved = false;
    const deadTickets = new Set();
    for (const h of holders.values()) if (!live(h)) deadTickets.add(h.ticket);
    for (const t of deadTickets) moved = releaseTicket(t) || moved;
    const before = queue.length;
    queue = queue.filter(e => live(e) && now() - e.seen <= staleMs);
    if (queue.length !== before) moved = true;
    const rest = [];
    // 排在前面、等了超过 reserveMs 还没轮到的，它要的资源后来的不能再插进去拿（不然一次要好几样的永远凑不齐）；刚排上的先让闲着的资源给别人用。
    // 后来那段对话正占着它（直接或隔着别的排队的）在等的东西时照常放行：它等着对方做完，对方再排在它后面就互相等死了
    const waitingOn = new Map();   // 排队的 → 它在等哪些对话
    const reserved = (n, e) => rest.some(w => now() - w.at >= reserveMs && w.names.includes(n) && !(e.chat && waitingOn.get(w).has(e.chat)));
    for (const e of queue) {
      if (e.hold && e.names.every(n => holders.get(n)?.chat === e.chat)) { moved = true; continue; }   // 同一段对话已经占着：不用再排
      if (e.names.every(n => (!e.hold && ownHold(n, e.chat)) || (!holders.has(n) && !reserved(n, e)))) {
        const under = Object.fromEntries(e.names.filter(n => holders.has(n)).map(n => [n, holders.get(n)]));
        const entry = { ...e, since: now(), ...(Object.keys(under).length ? { under } : {}) };
        for (const n of e.names) holders.set(n, entry);
        moved = true;
      } else {
        const on = new Set(e.names.map(n => holders.get(n)?.chat).filter(Boolean));
        for (const w of rest) if (w.names.some(n => e.names.includes(n))) for (const c of waitingOn.get(w)) on.add(c);
        waitingOn.set(e, on);
        rest.push(e);
      }
    }
    queue = rest;
    if (!holders.size && !queue.length && ticker) { stop(ticker); ticker = null; }
    return moved;
  }
  // 按对话占的：放久了没用就放
  function expire() {
    for (const h of new Set(holders.values())) {
      if (!h.hold) continue;
      const quiet = now() - h.seen;
      if (quiet > holdMs) { if (releaseTicket(h.ticket)) { settle(); changed(); } continue; }
      if (quiet <= idleMs || asking.has(h.ticket)) continue;
      asking.add(h.ticket);
      void Promise.resolve(chatBusy(h.chat)).catch(() => true).then(busy => {
        asking.delete(h.ticket);
        if (!busy && now() - h.seen > idleMs && releaseTicket(h.ticket)) { settle(); changed(); }
      });
    }
  }
  function tick() { if (settle()) changed(); expire(); }
  const arm = () => { if (!ticker && (holders.size || queue.length)) { ticker = every(tick, tickMs); ticker?.unref?.(); } };

  function ask(req = {}) {
    const names = parseNames(req);
    const chat = String(req.chat || '').slice(0, 120);
    const what = String(req.what || '').slice(0, 120);
    const pid = Number(req.pid) || 0, hold = !!req.hold && !!chat;
    let ticket = String(req.ticket || '');
    let moved = settle();
    if (hold && names.every(n => holders.get(n)?.chat === chat)) {
      for (const n of names) { const h = holders.get(n); h.seen = now(); if (h.hold && what) h.what = what; }
      if (moved) changed();
      return state(names, ticket, chat);
    }
    if (ticket && names.every(n => holders.get(n)?.ticket === ticket)) {
      if (moved) changed();
      return state(names, ticket);
    }
    const mine = ticket && queue.find(e => e.ticket === ticket);
    if (mine) {
      mine.seen = now();
    } else {
      // 防死锁：拿着一把再申另一把，拒绝。认对话，没报对话的认进程；同一个进程连同一样东西也不许再申（自己等自己）
      const mineHeld = [...new Set(holders.values())].filter(h => !h.hold && (chat ? h.chat === chat : pid > 0 && !h.chat && h.pid === pid));
      const other = mineHeld.flatMap(h => h.names), extra = names.filter(n => !other.includes(n));
      // 同进程已持锁（无论是否带 ticket）或同对话已持其他锁再申新资源（!hold && extra.length）一律拒绝；只放行同对话另一进程续排同一资源（extra.length === 0）
      if (mineHeld.length && ((!hold && extra.length) || (pid > 0 && mineHeld.some(h => h.pid === pid)))) {
        if (moved) changed();
        throw new Error(refusal(mineHeld, extra));
      }
      ticket = randomBytes(8).toString('hex');
      queue.push({ ticket, names, chat, what, pid, ...(hold ? { hold } : {}), at: now(), seen: now() });
      moved = true;
    }
    if (settle() || moved) changed();
    arm();
    return state(names, ticket, hold ? chat : '');
  }
  // chat：按对话占的，这段对话占着就算拿到
  function state(names, ticket, chat = '') {
    if (names.every(n => holders.get(n)?.ticket === ticket || (chat && holders.get(n)?.chat === chat))) return { ok: true, ticket, names: [...names] };
    const busy = {};
    for (const n of names) { const h = holders.get(n); if (h) busy[n] = view(h); }
    const holder = Object.values(busy)[0] || null;
    const idx = queue.findIndex(e => e.ticket === ticket);
    let before = 0;
    if (idx > 0) {
      for (let i = 0; i < idx; i++) if (queue[i].names.some(n => names.includes(n))) before++;
    }
    return { ok: false, ticket, names: [...names], holder, holders: busy, ahead: idx < 0 ? 0 : before + (holder ? 1 : 0) };
  }

  // 拿锁：没轮到就等着，有变化或到 wait 毫秒回一次
  async function take(req) {
    let st = ask(req);
    const wait = Math.max(0, Math.min(25000, Number(req.wait) || 0));
    if (st.ok || !wait) return st;
    await new Promise(resolve => {
      let timer = null;
      const done = () => { wakers.delete(check); cancel(timer); resolve(); };
      const check = () => { st = state(st.names, st.ticket, req.hold ? String(req.chat || '') : ''); if (st.ok) done(); };
      wakers.add(check);
      timer = later(done, wait);
    });
    return st.ok ? st : ask({ ...req, names: st.names, ticket: st.ticket });
  }
  function give({ name, names, ticket = '', force = false, hold = false, chat = '' } = {}) {
    let touched = false;
    if (hold && chat) for (const n of parseNames({ name, names })) if (ownHold(n, chat)) touched = releaseTicket(holders.get(n).ticket) || touched;
    if (ticket) {
      touched = releaseTicket(ticket) || touched;
      const before = queue.length;
      queue = queue.filter(e => e.ticket !== ticket);
      if (queue.length !== before) touched = true;
    }
    if (force) {
      const target = Array.isArray(names) ? names : name ? String(name).split(',').map(s => s.trim()).filter(Boolean) : [];
      const toDrop = new Set();
      for (const n of target) { const h = holders.get(n); if (h) { delete h.under; toDrop.add(h.ticket); } }
      for (const t of toDrop) touched = releaseTicket(t) || touched;
    }
    if (settle() || touched) changed();
    return { ok: true };
  }
  // 对话换了编号：占着的、排队的跟着改
  function remap(map) {
    const all = new Set([...holders.values(), ...queue].flatMap(e => [e, ...Object.values(e.under || {})]));
    let hit = false;
    for (const e of all) if (map[e.chat]) { e.chat = map[e.chat]; hit = true; }
    if (hit) changed();
  }
  // 彻底删掉的对话：释放它占着的锁和排队项
  function forget(ids) {
    const drop = new Set(ids || []);
    if (!drop.size) return;
    let touched = false;
    const toDrop = new Set();
    for (const h of holders.values()) if (drop.has(h.chat)) { delete h.under; toDrop.add(h.ticket); }
    for (const t of toDrop) touched = releaseTicket(t) || touched;
    const before = queue.length;
    queue = queue.filter(e => !drop.has(e.chat));
    if (queue.length !== before) touched = true;
    if (settle() || touched) changed();
  }
  function list() {
    const all = new Set(holders.keys());
    for (const e of queue) for (const n of e.names) all.add(n);
    return [...all].map(name => ({
      name,
      holder: holders.get(name) ? view(holders.get(name)) : null,
      queue: queue.filter(e => e.names.includes(name)).map(view),
    }));
  }
  // 在排队等资源的对话（左栏算后台忙、任务里列「在等资源」）：[{ chat, name, holder }]
  function waits() {
    return queue.filter(e => e.chat).map(e => {
      const h = e.names.map(n => holders.get(n)).find(Boolean);
      return { chat: e.chat, name: e.names.join(', '), holder: h ? view(h) : null };
    });
  }
  if (file) try {
    const was = JSON.parse(readFileSync(file, 'utf8'));
    if (was.at > Date.now() - uptime() * 1000) {
      let cleaned = false;
      for (const e of was.entries || []) if (e && 'asking' in e) { delete e.asking; cleaned = true; }
      for (const [n, i] of Object.entries(was.names || {})) if (was.entries[i]) holders.set(n, was.entries[i]);
      if (settle() || cleaned) save();
      arm();
    }
  } catch { /* 没记过，或记坏了 */ }
  function close() { if (ticker) { stop(ticker); ticker = null; } for (const w of [...wakers]) w(); }

  async function handle({ req, url, send, body }) {
    if (!url.pathname.startsWith('/api/locks')) return false;
    const answer = async job => { try { send(200, (await job()) || {}); } catch (e) { send(400, { error: String(e.message || e).slice(0, 200) }); } return true; };
    if (req.method === 'GET' && url.pathname === '/api/locks') return answer(async () => ({ locks: list(), resources: await resources().catch(() => []) }));
    if (req.method === 'POST' && url.pathname === '/api/locks/take') return answer(async () => take(await body()));
    if (req.method === 'POST' && url.pathname === '/api/locks/give') return answer(async () => give(await body()));
    return false;
  }
  return { take, give, list, waits, remap, forget, tick, close, handle };
}
