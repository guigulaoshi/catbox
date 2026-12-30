// 项目背后的服务：catbox.json 里 services 写的每一条（{ name, command, cwd, port }），平台管起停、看在不在、看日志。
// 有 command 的由平台起：单独一组进程，平台自己重启不带走它；进程号记在数据目录 procs.json，日志在 logs/。
// ensure 的（要有 command 和 port）由平台按需起停：用时才起，闲了就睡（command 自己把服务放到后台、马上退出的也行）。
//   起：打开用它的页（wake）、用它的对话在跑、定时任务到点、手机经 /svc/ 反代来请求。
//   算在用：当前看着的页报上来的心跳（touch）、有别的程序连着它（外壳主进程、平台自己、别的服务之间的连接不算；外面设备直接连进来算）、
//   用它的对话在跑、项目的 busy 地址说在忙。都没有满 idle 分钟（默认 15，0 = 不睡）就收掉；手动停的直到手动起或打开页面才再起。
// 只有 port、没有 command 的不归平台起，只看它在不在（别的程序带起来的）。
// 一个项目的「服务」页列它自己的、一路上级的（它靠着它们）和下面所有子项目的。
import { createHash } from 'node:crypto';
import { closeSync } from 'node:fs';
import { mkdir, open, readFile, rm, stat } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { readJson, writeJson } from '../lib/agent/jsonfile.mjs';
import { IS_WIN, alive, badExit, cwdMap, endTreeWin, killTree, listeners as listenersDefault, portPids, processRows, shellArgv, spawnCommand, startedAt, tcpLinks, treeAlive, withExitCode, withPath, openLog } from '../lib/os.mjs';
import { sameProc as isSameProc } from './proc-id.mjs';
import { findChat } from './same-chat.mjs';

const listening = port => new Promise(resolve => { const s = net.connect({ host: '127.0.0.1', port }); const done = ok => { s.destroy(); resolve(ok); }; s.setTimeout(800, () => done(false)); s.once('connect', () => done(true)); s.once('error', () => done(false)); });
const sleep = ms => new Promise(r => setTimeout(r, ms));

const IDLE_MIN = 15;
const LOOP = /^(127\.|::1$|localhost$)/;
// 平台外壳的主进程（Mac 外壳挂的扩展会一直连着项目服务问状态，不算有人在用）
const SHELL_MAIN = /\/Contents\/MacOS\/(?:CatBox|Electron)(?:\s|$)/;
const portOf = url => Number((/^https?:\/\/(?:127\.0\.0\.1|localhost):(\d+)/.exec(url || '') || /^\/svc\/(\d+)/.exec(url || '') || [])[1]) || 0;

// 对话的 busy 地址说不说在忙：回 live 或 busy 是 true 的算忙；问超时也算忙（导出、直播把服务占满时就是答不上来），连不上、出错不算
export async function busyAtUrl(url, get = fetch) {
  if (!/^http:\/\/(127\.0\.0\.1|localhost)[:/]/.test(url || '')) return false;
  const j = await get(url, { signal: AbortSignal.timeout(3000) }).then(r => (r.ok ? r.json() : null)).catch(e => (e?.name === 'TimeoutError' ? { busy: true } : null));
  return !!(j && (j.live === true || j.busy === true));
}

export function createProcs({ home, tree, shell = shellArgv(), onChange = null, onCrash = null, now = Date.now, busy = async () => new Set(), fetchImpl = fetch,
  listeners = listenersDefault, links = tcpLinks, rows = processRows, isUp = listening, born = startedAt, cwds = cwdMap, pins = IS_WIN, canStart = true, env = {}, foreign = async () => false }) {
  const book = path.join(home, 'procs.json'), logs = path.join(home, 'logs');
  const keyOf = (owner, name) => `${owner}/${name}`;
  const logOf = key => path.join(logs, `${key.replace(/[^\p{L}\p{N}_.-]+/gu, '_')}.log`);
  // 退出码文件名用纯 ASCII（服务名常带中文，Windows shell 经环境变量重定向中文路径在非 UTF-8 代码页下会写歪）
  const codeOf = key => path.join(logs, `svc-${createHash('sha1').update(String(key)).digest('hex').slice(0, 16)}.code`);
  // 这个主服务自己起的：退出当场就知道；别的（上一个主服务起的）没了，靠退出码文件补报（tick）
  const mine = new Set();
  // 主动停掉（手动停、闲置休眠、重启）时放进集合，退出回调里不当作异常崩溃
  const expectStop = new Set();
  // 平台自己停掉的进程编号：退出的消息常常比 stop 做完晚到，按编号认，不当成异常退出
  const stopped = new Set();
  // 平台起的进程现在归哪个服务（对话换编号、归档后交给别的对话时会变）：退出时按它报
  const ownerOf = new Map();
  // 连着崩、已经熔断的服务：到这个时间以前平台不自己叫醒（用户手动起、打开它的页面照起）
  const halted = new Map();
  const halt = (owner, name, ms) => halted.set(keyOf(owner, name), now() + ms);
  // 日志和退出码文件按起的时候的名字写，换了归属也还在原处
  const fileKey = (key, entry) => entry?.from || key;
  const cutKey = key => { const i = key.indexOf('/'); return { owner: key.slice(0, i), name: key.slice(i + 1) }; };
  // 登记的这一条是左栏里的哪段对话起的（按 uid 认，见 same-chat.mjs）
  const chatOf = (nodes, key, entry) => findChat(nodes, { uid: entry?.uid || '', id: cutKey(key).owner });
  // 串行读写 procs.json，防止并发 start/stop 互相覆盖
  let bookLock = Promise.resolve();
  const withBook = fn => {
    const next = bookLock.then(async () => {
      const pids = await readJson(book, {});
      const out = await fn(pids);
      await writeJson(book, pids);
      return out;
    });
    bookLock = next.catch(() => {});
    return next;
  };
  // 核对旧 PID 是否还是当初启动的进程（防止 PID 被操作系统复用到别的程序）
  const sameProc = entry => isSameProc(entry, { alive, startedAt: born });
  // 端口上在听的进程是不是这个服务：登记的那一次起来以后才起的（命令把服务甩到后台、自己先退了），或工作目录、命令指着服务自己的目录。
  // 都对不上的是碰巧占着同一个端口的别的程序，不算它在跑，更不去停
  async function listenersOf(s, entry, pids, table) {
    const at = Number(entry?.at) || 0, norm = p => String(p || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase(), dir = norm(s.cwd);
    const where = await cwds(pids).catch(() => new Map()), cmd = new Map((table || await rows()).map(r => [r.pid, norm(r.cmd)]));
    return pids.filter(p => {
      const b = born(p);
      if (at && b && b >= at - 60e3) return true;
      const w = norm(where.get(p));
      return !!dir && dir !== '/' && (w === dir || w.startsWith(`${dir}/`) || (cmd.get(p) || '').includes(`${dir}/`));
    });
  }
  // 这个项目看得到的服务：自己的、一路上级的、下面各个子项目的
  async function list(id) {
    const pids = await readJson(book, {}), out = [];
    // 这个项目的、上级的（它也靠着它们），再加下面各个子项目的
    const all = await tree.nodes(), under = [], walk = p => { for (const k of all.filter(n => n.parent === p)) { under.push(k); walk(k.id); } };
    // 猫窝看全部项目的服务
    if (id === 'catbox') under.push(...all.filter(n => n.id !== 'catbox')); else walk(id);
    const seen = new Set();
    for (const n of [...await tree.trail(id), ...under]) {
      if (seen.has(n.id)) continue;
      seen.add(n.id);
      for (const s of n.services) {
        const key = keyOf(n.id, s.name), pid = Number(pids[key]?.pid) || 0, running = sameProc(pids[key]);
        const heard = s.port ? await listening(s.port) : running, other = !!(s.port && heard && await foreign(s.port)), up = heard && !other;
        out.push({ owner: n.id, ownerName: n.name, name: s.name, port: s.port, url: s.port ? `http://127.0.0.1:${s.port}/` : '', managed: !!s.command, running, up, ...(other ? { foreign: true } : {}), asleep: !heard && auto(s) && !held.has(key), pid: running ? pid : 0, startedAt: running ? pids[key].at : 0 });
      }
    }
    return out;
  }
  async function spec(owner, name) { const n = await tree.find(owner), s = n?.services.find(x => x.name === name); return s?.command ? s : null; }
  async function start(owner, name) {
    // 试用版和测试另起的一套不起模板服务：端口跟正在用的那份是同一个，起了正式版会连上测试数据、写进临时目录
    if (!canStart) throw new Error('试用版不起模板服务');
    const s = await spec(owner, name);
    if (!s) throw new Error('这个服务不归平台起');
    const key = keyOf(owner, name);
    held.delete(key); halted.delete(key);
    const uid = await Promise.resolve(tree.uidFor?.(owner)).catch(() => '');
    const started = await withBook(async pids => {
      if (sameProc(pids[key])) return false;
      await mkdir(logs, { recursive: true });
      await rm(codeOf(key), { force: true });
      const fd = openLog(logOf(key));
      let child;
      try {
        child = spawnCommand(shell[0], withExitCode(shell, s.command), { cwd: s.cwd, detached: true, stdio: ['ignore', fd, fd], env: { ...withPath(process.env), ...env, CATBOX_CODE: codeOf(key), ...(s.port ? { PORT: String(s.port) } : {}) } });
      } finally {
        try { closeSync(fd); } catch { /* ignore */ }
      }
      child.on('error', () => onChange?.({ owner, name }));
      child.unref();
      stopped.delete(child.pid);
      mine.add(child.pid);
      ownerOf.set(child.pid, { owner, name });
      child.once('exit', (code, signal) => {
        const at = ownerOf.get(child.pid), cur = keyOf(at.owner, at.name);
        ownerOf.delete(child.pid);
        onChange?.({ ...at });
        if (onCrash && !stopped.delete(child.pid) && !expectStop.has(cur) && !held.has(cur) && (code !== 0 || signal)) {
          Promise.resolve(onCrash({ ...at, port: Number(s.port) || 0, code, signal, logFile: logOf(key) })).catch(() => {});
        }
      });
      // 端口也记下：收工时连端口上在听的一起收（脚本自己脱离了也逃不掉）
      pids[key] = { pid: child.pid, at: Date.now(), ...(uid ? { uid } : {}), command: s.command, cwd: s.cwd, ...(s.port ? { port: Number(s.port) } : {}) };
      return true;
    });
    if (started) onChange?.({ owner, name });
  }
  // 按需起停的：有 command 和 port，默认自动按需起停（除非显式写 auto: false）
  const auto = s => !!(s.command && s.port && s.auto !== false);
  const held = new Set(), seen = new Map(), lastUsed = new Map(), tried = new Map();
  // 有人在看用这个端口的页、或经反代来了请求：记一下
  const touch = port => { port = Number(port) || 0; if (port) seen.set(port, now()); };
  // 全部按需起停的服务（同一个端口只算第一个登记的），带上「谁在用它」：登记它的对话和下面各级、页签里用到这个端口的对话
  async function managed() {
    const all = await tree.nodes(), out = new Map();
    const under = id => all.filter(n => n.id === id || n.id.startsWith(`${id}.`)).map(n => n.id);
    for (const n of all) for (const s of n.services) if (auto(s) && !out.has(s.port)) out.set(s.port, { owner: n.id, node: n, s, key: keyOf(n.id, s.name), users: new Set(under(n.id)) });
    for (const n of all) for (const u of n.tabs || n.ui || []) { const p = portOf(u.url); if (out.has(p)) out.get(p).users.add(n.id); }
    return out;
  }
  // 起一个（不等它听上）；auto：平台自己叫醒的，手动停过的不叫
  async function wakeOne(m, { byHand = false } = {}) {
    if (!canStart) return false;
    if (byHand) held.delete(m.key);
    if (held.has(m.key) || (!byHand && now() < (halted.get(m.key) || 0)) || (!byHand && Date.now() - (tried.get(m.key) || 0) < 20000) || await isUp(m.s.port)) return false;
    tried.set(m.key, Date.now());
    const pids = await readJson(book, {});
    if (sameProc(pids[m.key])) return false;
    lastUsed.set(m.key, now());
    await start(m.owner, m.s.name);
    console.log(`叫醒服务「${m.s.name}」（${m.node.name}）`);
    return true;
  }
  // 打开用它的页：按端口找到服务叫醒，最多等 wait 毫秒听上
  async function wake({ port = 0, url = '', wait = 0, byHand = true } = {}) {
    port = Number(port) || portOf(url);
    const m = (await managed()).get(port);
    // 端口上是别套猫窝的服务：不连
    const other = async () => !!(port && await isUp(port) && await foreign(port));
    if (!m) {
      if (await other() && (await tree.nodes()).some(n => n.services.some(s => s.port === port))) return { managed: false, up: false, foreign: true };
      return { managed: false, up: port ? await isUp(port) : false };
    }
    if (await other()) return { managed: true, up: false, foreign: true };
    touch(port);
    const woke = await wakeOne(m, { byHand });
    let up = await isUp(port);
    if (canStart) for (const end = Date.now() + Math.min(Number(wait) || 0, 30000); !up && Date.now() < end; up = await isUp(port)) {
      if (woke) {
        const pids = await readJson(book, {});
        if (!sameProc(pids[m.key])) break;
      }
      await sleep(300);
    }
    // 叫醒后真听上了再报一次（起的那一刻端口还没开，左栏的醒着 / 睡着靠这一下更新）
    if (woke && up) onChange?.({});
    if (up && await foreign(port)) return { managed: true, up: false, foreign: true };
    return { managed: true, up, woke };
  }
  // 定时任务到点：这个项目和一路上级登记的、它界面里用到的服务都叫醒
  async function wakeFor(id) {
    const ms = [...(await managed()).values()].filter(m => m.users.has(id) || id === m.owner || id.startsWith(`${m.owner}.`));
    for (const m of ms) { touch(m.s.port); await wakeOne(m); }
  }
  // 有没有别的程序连着它：连它的端口（这个进程听的全部端口都算）的本机程序，或者外面直接连进来的设备
  function connected(m, listen, linkList, ignore) {
    const pids = new Set(listen.get(m.s.port) || []);
    const ports = new Set([m.s.port]);
    for (const [p, ps] of listen) if (ps.some(x => pids.has(x))) ports.add(p);
    return linkList.some(l => (ports.has(l.remote.port) && LOOP.test(l.remote.host) && !ignore.has(l.pid) && !pids.has(l.pid))
      || (pids.has(l.pid) && ports.has(l.local.port) && !LOOP.test(l.remote.host)));
  }
  const busyAt = url => busyAtUrl(url, fetchImpl);
  // 退出 CatBox 前问一声：哪些对话在干活、哪些对话的 busy 地址说在忙（直播、导出……），外壳据此先拦一下
  async function quitCheck() {
    const nodes = await tree.nodes(), busyTalks = await busy();
    const chats = nodes.filter(n => busyTalks.has(n.id)).map(n => ({ id: n.id, name: n.name }));
    const work = [];
    for (const n of nodes) if (n.busy && !await foreign(portOf(n.busy)) && await busyAt(n.busy)) work.push({ id: n.id, name: n.name });
    return { chats, work };
  }
  // 上一个主服务起的、这会儿没了的：照退出码补报出错退出（自己起的当场就报过）
  async function missed() {
    if (!onCrash) return;
    const gone = await withBook(async pids => {
      const out = [];
      for (const [key, e] of Object.entries(pids)) {
        if (mine.has(e?.pid) || e?.seen || expectStop.has(key) || sameProc(e)) continue;
        e.seen = true;
        const code = Number((await readFile(codeOf(fileKey(key, e)), 'utf8').catch(() => '')).trim() || NaN);
        if (badExit(code) && !held.has(key)) out.push({ key, code, port: Number(e.port) || 0, logFile: logOf(fileKey(key, e)) });
      }
      return out;
    });
    for (const g of gone) { const i = g.key.indexOf('/'); await Promise.resolve(onCrash({ owner: g.key.slice(0, i), name: g.key.slice(i + 1), port: g.port, code: g.code, signal: null, logFile: g.logFile })).catch(() => {}); }
  }
  // 每半分钟一次：用它的对话在跑就叫醒；醒着的看有没有人在用，闲够了就收
  let lastUp = '';
  async function tick() {
    if (canStart) await missed();
    const left = canStart ? await leftBehind() : [], ms = await managed();
    if (!ms.size && !left.length) return;
    const busyTalks = await busy(), listen = await listeners(), linkList = await links(), table = await rows();
    // 不算「在用」的连接方：平台自己、外壳主进程、别的项目服务（服务之间互相连着不算）
    const ignore = new Set([process.pid, ...table.filter(r => SHELL_MAIN.test(r.cmd)).map(r => r.pid)]);
    for (const m of ms.values()) for (const p of listen.get(m.s.port) || []) ignore.add(p);
    // 哪些在听和上一轮不一样（自己起来了、自己退了）也报一次，左栏的醒着 / 睡着跟着变
    const upNow = [...ms.values()].filter(m => listen.has(m.s.port)).map(m => m.key).sort().join('|');
    let dirty = upNow !== lastUp;
    lastUp = upNow;
    for (const m of ms.values()) {
      const talkBusy = [...m.users].some(id => busyTalks.has(id));
      if (!listen.has(m.s.port)) { lastUsed.delete(m.key); if (talkBusy && await wakeOne(m)) dirty = true; continue; }
      if (!canStart || await foreign(m.s.port)) continue;
      if (!lastUsed.has(m.key)) lastUsed.set(m.key, now());
      const idle = Number(m.s.idle ?? IDLE_MIN);
      if (!(idle > 0)) continue;
      const inUse = talkBusy || now() - (seen.get(m.s.port) || 0) < 90e3 || connected(m, listen, linkList, ignore) || await busyAt(m.node.busy);
      if (inUse) { lastUsed.set(m.key, now()); continue; }
      if (now() - lastUsed.get(m.key) < idle * 60e3) continue;
      // 端口上的不是这个服务（用户别的程序）：不归平台收
      const entry = (await readJson(book, {}))[m.key];
      if (!sameProc(entry) && !(await listenersOf(m.s, entry, listen.get(m.s.port) || [], table)).length) continue;
      console.log(`服务「${m.s.name}」（${m.node.name}）闲了 ${idle} 分钟，先睡了`);
      await stop(m.owner, m.s.name, { hold: false });
      lastUsed.delete(m.key);
      dirty = true;
    }
    // 对话没了、服务还开着的（归档时没停成，或停的那会儿又被页面叫醒）：没人用满一阵就收
    for (const { key, port } of left) {
      if (!lastUsed.has(key) || now() - (seen.get(port) || 0) < 90e3 || connected({ s: { port } }, listen, linkList, ignore)) { lastUsed.set(key, now()); continue; }
      if (now() - lastUsed.get(key) < IDLE_MIN * 60e3) continue;
      console.log(`端口 ${port} 上的服务，对话已经不在了，收掉`);
      await stopLeft(key);
      dirty = true;
    }
    if (dirty) onChange?.({});
  }
  // 一个登记换到 node 名下（对话换了编号，或交给还在用同一个服务的对话）
  function rekey(pids, from, node, name) {
    const to = keyOf(node.id, name), entry = pids[from], { uid: _was, ...rest } = entry;
    delete pids[from];
    pids[to] = { ...rest, ...(node.uid ? { uid: node.uid } : {}), ...(to === from && !entry.from ? {} : { from: fileKey(from, entry) }) };
    if (ownerOf.has(entry.pid)) ownerOf.set(entry.pid, { owner: node.id, name });
    if (to === from) return;
    for (const m of [lastUsed, tried, halted]) if (m.has(from)) { m.set(to, m.get(from)); m.delete(from); }
    if (held.delete(from)) held.add(to);
  }
  // 这几段对话里谁也有这个服务（同一个端口）：{ node, name }；没有回空
  const heirOf = (nodes, port) => { for (const node of port ? nodes : []) for (const s of node.services || []) if (s.command && Number(s.port) === Number(port)) return { node, name: s.name }; return null; };
  const usesPort = (nodes, port) => !!port && nodes.some(n => (n.services || []).some(s => Number(s.port) === Number(port)) || (n.tabs || n.ui || []).some(u => portOf(u.url) === Number(port)));
  // 把登记对到现在的对话上：换了编号的跟着改；对话不在了的，进程没了就划掉，别的对话也有这个服务就交过去；剩下的回 [{ key, port }]
  async function leftBehind() {
    const nodes = await tree.nodes(), off = pids => Object.keys(pids).filter(key => chatOf(nodes, key, pids[key])?.id !== cutKey(key).owner);
    if (!off(await readJson(book, {})).length) return [];
    return withBook(pids => {
      const out = [];
      for (const key of off(pids)) {
        const entry = pids[key];
        if (!sameProc(entry)) { delete pids[key]; continue; }
        const now_ = chatOf(nodes, key, entry), heir = now_ ? { node: now_, name: cutKey(key).name } : heirOf(nodes, entry.port);
        const to = heir && keyOf(heir.node.id, heir.name);
        if (heir && (to === key || !sameProc(pids[to]))) { rekey(pids, key, heir.node, heir.name); continue; }
        if (entry.port) out.push({ key, port: Number(entry.port) });
      }
      return out;
    });
  }
  // 收掉一个对话已经不在的：只收登记的那个进程，号给了别的程序的不碰
  const stopLeft = key => withBook(async pids => {
    const entry = pids[key];
    if (sameProc(entry)) await kill(Number(entry.pid));
    delete pids[key]; lastUsed.delete(key);
    await rm(codeOf(fileKey(key, entry)), { force: true });
  });
  // 这几段对话（编号）要归档或删掉了：它们起的服务停掉；别的对话也在用同一个服务的不停，交给那段管
  const logsLeft = new Map();   // uid（没有的用编号）→ 它的服务日志
  async function release(ids) {
    if (!canStart) return;
    const all = await tree.nodes(), going = all.filter(n => ids.includes(n.id)), rest = all.filter(n => !ids.includes(n.id));
    const was = await readJson(book, {}), mineKeys = n => Object.keys(was).filter(key => chatOf(all, key, was[key]) === n);
    const keys = going.flatMap(mineKeys), logName = key => logOf(fileKey(key, was[key]));
    const others = new Set([...rest.flatMap(n => (n.services || []).map(s => keyOf(n.id, s.name))), ...Object.keys(was).filter(k => !keys.includes(k))].map(logName));
    for (const n of going) logsLeft.set(n.uid || n.id, [...(n.services || []).map(s => keyOf(n.id, s.name)), ...mineKeys(n)].map(logName).filter(f => !others.has(f)));
    for (const key of keys) {
      const kept = await withBook(pids => {
        const entry = pids[key];
        if (!entry || !usesPort(rest, entry.port)) return !entry;
        const heir = heirOf(rest, entry.port);
        if (!heir) return true;
        if (!sameProc(pids[keyOf(heir.node.id, heir.name)])) { rekey(pids, key, heir.node, heir.name); return true; }
        if (sameProc(entry)) return false;
        delete pids[key];
        return true;
      });
      if (kept) continue;
      const { owner, name } = cutKey(key);
      await stop(owner, name, { hold: false }).catch(e => console.error(`归档时服务没停成：${e.message}`));
    }
  }
  // 这些目录要挪走了：Windows 上有进程停在里面的目录挪不动，工作目录在里面的服务先停掉。
  // 回一个函数，挪完（没挪成也一样）调它：还登记着这个服务的对话按现在的目录起回来
  async function unpin(dirs) {
    if (!canStart || !pins) return async () => {};
    const tops = dirs.filter(Boolean).map(d => path.resolve(d)), inside = d => !!d && tops.some(x => { const r = path.relative(x, path.resolve(d)); return !r || (!path.isAbsolute(r) && r.split(path.sep)[0] !== '..'); });
    const nodes = await tree.nodes(), was = await readJson(book, {}), back = [];
    for (const [key, entry] of Object.entries(was)) {
      const { owner, name } = cutKey(key), node = chatOf(nodes, key, entry);
      if (!sameProc(entry) || !inside(entry.cwd || node?.services?.find(s => s.name === name)?.cwd)) continue;
      await stop(owner, name, { hold: false });
      if (node) back.push({ key, uid: entry.uid, name });
    }
    return async () => {
      const all = await tree.nodes();
      for (const { key, uid, name } of back) {
        const node = chatOf(all, key, { uid });
        if (node?.services?.some(s => s.name === name && s.command)) await start(node.id, name).catch(e => console.error(`目录挪完，服务没起回来：${e.message}`));
      }
    };
  }
  // 彻底删掉的对话（uid，没有的用编号）：服务日志一起删
  async function forget(who) {
    for (const k of who) { for (const f of logsLeft.get(k) || []) await rm(f, { force: true }); logsLeft.delete(k); }
  }
  async function kill(p) {
    stopped.add(p);
    if (IS_WIN) return void await endTreeWin(p);
    killTree(p, 'SIGTERM');
    for (let i = 0; i < 20 && treeAlive(p); i++) await sleep(150);
    if (!treeAlive(p)) return;
    killTree(p, 'SIGKILL');
    // 等它真没了、端口放开再往下走（重启紧接着就要起新的）
    for (let i = 0; i < 20 && treeAlive(p); i++) await sleep(50);
  }
  // 停：整组进程一起收（命令是经 shell 起的，底下可能还有子进程）；命令早退了、服务自己在后台跑的，收在端口上听的那个
  // hold：手动停的记着，平台不再自己叫醒它（直到手动起或打开它的页）；闲了睡的不记
  async function stop(owner, name, { hold = true } = {}) {
    // 试用版和测试另起的一套不停模板服务：端口跟正式版是同一个，停了会误杀正式版正在跑的模板服务
    if (!canStart) throw new Error('试用版不停模板服务');
    const key = keyOf(owner, name);
    if (hold) held.add(key);
    expectStop.add(key);
    try {
      await withBook(async pids => {
        const entry = pids[key], pid = Number(entry?.pid) || 0;
        if (sameProc(entry)) await kill(pid);
        else {
          const s = await spec(owner, name), on = s?.port ? await portPids(s.port) : [];
          // 偏移撞了时，别套后起的服务也会「像是刚起的」：先认是不是别套的
          if (on.length && await foreign(s.port)) throw new Error(`端口 ${s.port} 上是另一套猫窝的服务，没动它`);
          const ours = on.length ? await listenersOf(s, entry, on) : [];
          if (on.length && !ours.length) throw new Error(`端口 ${s.port} 上是别的程序，不是这个服务，没动它`);
          for (const p of ours) await kill(p);
        }
        delete pids[key];
        await rm(codeOf(fileKey(key, entry)), { force: true });
      });
    } finally {
      expectStop.delete(key);
    }
    onChange?.({ owner, name });
  }
  // 重启某个受管服务：可传 { port } 或 { owner, name }；先按 procs.json 与监听端口精确停掉再起，绝不误杀连着它的客户端进程。
  // 所属对话的 busy 地址说在忙（如直播、导出）时默认拒绝，传 force: true 才强行重启
  async function restart({ owner = '', name = '', port = 0, wait = 15000, force = false } = {}) {
    if (!canStart) throw new Error('试用版不重启模板服务');
    const all = await tree.nodes();
    const p = Number(port) || 0;
    let target = null;
    for (const n of all) {
      if (owner && n.id !== owner) continue;
      for (const s of n.services) {
        if (!s.command) continue;
        if ((p && Number(s.port) === p) || (name && s.name === name)) { target = { node: n, s }; break; }
      }
      if (target) break;
    }
    if (!target) throw new Error('找不到对应的平台托管服务');
    if (!force && target.node.busy && !await foreign(portOf(target.node.busy)) && await busyAtUrl(target.node.busy, fetchImpl)) {
      throw new Error(`「${target.node.name}」正在忙（如直播或导出），已拒绝重启；确认要强行重启请加 force`);
    }
    const { node, s } = target;
    await stop(node.id, s.name, { hold: false });
    await start(node.id, s.name);
    let up = s.port ? await isUp(s.port) : true;
    if (s.port && wait > 0) {
      for (const end = Date.now() + Math.min(Number(wait) || 0, 30000); !up && Date.now() < end; up = await isUp(s.port)) await sleep(200);
    }
    if (s.port) touch(s.port);
    onChange?.({ owner: node.id, name: s.name });
    return { ok: true, owner: node.id, name: s.name, port: Number(s.port) || 0, up };
  }
  // 日志最后一段
  async function tail(owner, name, max = 20000) {
    const key = keyOf(owner, name), file = logOf(fileKey(key, (await readJson(book, {}))[key])), info = await stat(file).catch(() => null);
    if (!info) return '';
    const fh = await open(file, 'r');
    try { const size = Math.min(max, info.size), buf = Buffer.alloc(size); await fh.read(buf, 0, size, info.size - size); return buf.toString('utf8'); } finally { await fh.close(); }
  }
  async function handle({ req, url, send, body, remote = false }) {
    if (url.pathname === '/api/procs' && req.method === 'GET') { send(200, { services: await list(url.searchParams.get('id') || '') }); return true; }
    if (url.pathname === '/api/procs/owner' && req.method === 'GET') { const port = Number(url.searchParams.get('port')) || 0; send(200, { foreign: (await tree.nodes()).some(n => n.services.some(s => s.port === port)) && await foreign(port) }); return true; }
    if (url.pathname === '/api/procs/quit' && req.method === 'GET') { send(200, await quitCheck()); return true; }
    if (url.pathname === '/api/procs/log' && req.method === 'GET') { send(200, { text: await tail(url.searchParams.get('owner') || '', url.searchParams.get('name') || '') }); return true; }
    // 打开页时叫醒它要的服务（等它听上再回）；当前看着的页每分钟报一次端口，算在用
    if (req.method === 'POST' && url.pathname === '/api/procs/wake') { const j = await body(); send(200, await wake({ port: j.port, url: String(j.url || ''), wait: j.wait })); return true; }
    if (req.method === 'POST' && url.pathname === '/api/procs/seen') { const j = await body(); for (const p of Array.isArray(j.ports) ? j.ports.slice(0, 20) : []) touch(p); send(200, {}); return true; }
    if (req.method === 'POST' && (url.pathname === '/api/procs/start' || url.pathname === '/api/procs/stop')) {
      const j = await body();
      try { await (url.pathname.endsWith('start') ? start : stop)(String(j.owner || ''), String(j.name || '')); send(200, {}); } catch (e) { send(400, { error: String(e.message || e).slice(0, 200) }); }
      return true;
    }
    if (req.method === 'POST' && url.pathname === '/api/procs/restart') {
      const j = await body();
      try { send(200, await restart({ owner: String(j.owner || ''), name: String(j.name || ''), port: j.port, wait: j.wait ?? 15000, force: !!j.force })); } catch (e) { send(400, { error: String(e.message || e).slice(0, 200) }); }
      return true;
    }
    return false;
  }
  return { list, start, stop, halt, release, unpin, forget, align: leftBehind, restart, wake, wakeFor, touch, tick, tail, quitCheck, handle };
}
