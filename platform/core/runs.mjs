// 临时进程：对话为了干活在后台起的东西（开发服务、试用版和它的外壳、模拟器、验收用的整套）。
// 一律经这里起（POST /api/runs，命令行 bin/catbox-run.mjs）或认领已经起好的（/api/runs/adopt），记着是哪段对话起的；不许 nohup / & 甩到后台。
// 什么时候收：起它的对话闲了 idle 分钟（默认 15，0 = 不按闲收）、那段对话或项目没了、工作目录没了；进程自己退了就划掉。
// 兜底清扫（主服务每分钟一次）：没登记、父进程已是 1（被甩到后台的）、工作目录或脚本落在 CatBox 根目录或临时目录下的，算「没人认领」：
//   脚本已经不在了、工作目录或命令里指着的目录在工作树 / 临时目录下且已经不在了、起它的 Agent 已经没了（Agent 包在命令外面的那层 shell 成了孤儿，连同一进程组）→ 直接收；无头模拟器（-no-window，不管父进程）没人认领、又没有对话在忙满 3 分钟 → 收；
//   其余列在猫窝「开发 › 进行中」，用户点了才停。平台自己管的服务（procs.json 里的、项目声明的端口上在听的）、主服务、对话服务，
//   以及大家共用的常驻工具（adb 服务、ollama）不算。
import { closeSync, existsSync, realpathSync } from 'node:fs';
import { mkdir, open, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { readJson, writeJson } from '../lib/agent/jsonfile.mjs';
import { alive as aliveDefault, ancestors, badExit, cwdMap, descendants, etimeMs as etimeOs, listeners as listenersDefault, processRows, shellArgv, spawnCommand, startedAt, systemProgram, utf8Shell, withExitCode, withPath, openLog } from '../lib/os.mjs';
import { strayNetPath } from '../lib/portable.mjs';
import { sameProc } from './proc-id.mjs';
import { findChat, sameChat } from './same-chat.mjs';

const sleep = ms => new Promise(r => setTimeout(r, ms));
// 只认程序本身是模拟器的：命令里提到模拟器的 shell、脚本不是（用户目录名可以带空格）
export const EMULATOR = /^"?(?:\/(?:Users|home)\/[^/]+)?(?:\/[^\s/]+)*\/?(?:qemu-system-\S+|emulator)"?\s.*-no-window\b/;
const RUN_EXIT = fileURLToPath(new URL('../bin/run-exit.mjs', import.meta.url));
const SCRIPT = /\.(?:mjs|cjs|js|ts|py|sh)$/;
// 共用的常驻工具：谁起的都不算没人认领（收了会断掉手机连接、本地模型）
const SHARED = /(?:^|\/)adb\b.*\bfork-server\b|(?:^|\/)ollama\s+serve\b/;
// Agent 命令行跑后台命令时套在外面的那层 shell：Claude 的命令都先 source 它自己存的 shell 快照
const AGENT_WRAP = /[\\/]\.claude[\\/]shell-snapshots[\\/]snapshot-/;
const GONE = '起它的对话没了';
const IDLE_MIN = 15, EMU_GRACE_MS = 3 * 60e3, QUICK_EXIT_MS = 1500;
// 临时目录的真实路径（Mac 上 /var 是 /private/var 的软链，命令行里常写的是真实路径）
const realTmp = () => { try { return realpathSync.native(tmpdir()); } catch { return tmpdir(); } };

// 已跑时长（ps 的 [[dd-]hh:]mm:ss）→ 毫秒
export const etimeMs = s => Math.max(0, etimeOs(s));

// 没人认领的：rows 是全部进程，claimed 是登记过的或平台自己的进程号，cwd 是 Map<进程号, 工作目录>；roots 是算「我们的」的目录
// 给 [{ pid, cmd, cwd, mb, since, kind: 'gone' | 'emulator' | 'stray', family: [进程号…] }]
// soft 是「目录没了就能直接收」的那几处（工作树、临时目录），默认就是 roots
// servers：别的 CatBox（正式版、试用版、测试另起的一套）的主服务和对话服务算不算。退出收工（bin/down.mjs）要全收，算；
// 「进行中」页和每分钟的清扫不算：列出来一点就把那一套停了
export function findOrphans({ rows, claimed, cwd, roots, soft = roots, exists = existsSync, uid = process.getuid?.() ?? -1, servers = true }) {
  const byPid = new Map(rows.map(r => [r.pid, r]));
  const family = pid => descendants(rows, pid);
  // 认领过的：它自己、它的上级链、它下面的，以及和它同一进程组的都算认领
  const owned = new Set(), groups = new Set();
  for (const pid of claimed) {
    const r = byPid.get(pid);
    if (!r) { groups.add(pid); continue; }
    groups.add(r.pgid); groups.add(pid);
    owned.add(pid); for (const k of family(pid)) owned.add(k);
    for (const p of ancestors(rows, pid)) owned.add(p);
  }
  const isOwned = r => owned.has(r.pid) || groups.has(r.pgid);
  // 路径两种斜杠都认（Windows 是 C:\…），比较前统一成 /，Windows 上不分大小写
  const norm = p => { const v = String(p || '').replace(/\\/g, '/'); return /^[A-Za-z]:\//.test(v) ? v.toLowerCase() : v; };
  const inside = (p, list) => { const v = norm(p); return !!v && list.map(norm).some(root => v === root || v.startsWith(root.endsWith('/') ? root : `${root}/`)); };
  const under = p => inside(p, roots);
  const absolute = t => /^(?:\/|[A-Za-z]:[\\/])/.test(t);
  // 跑的是哪个脚本：前三段里先找脚本文件（node 本身常是绝对路径，不能当成脚本），没有再看第一段是不是绝对路径的程序
  const script = r => { const t = r.cmd.split(/\s+/).slice(0, 3).map(x => x.replace(/^"|"$/g, '')).filter(absolute); return t.find(x => SCRIPT.test(x)) || (t[0] === r.cmd.split(/\s+/)[0].replace(/^"|"$/g, '') ? t[0] : '') || ''; };
  // Agent 命令行包在外面的那层 shell（Claude 的后台命令都套着它）成了孤儿：起它的 Agent 已经没了，这一层和同一进程组里的都是没主的
  const orphanOf = r => r.ppid === 1 || !byPid.has(r.ppid);
  const deadAgent = new Set(rows.filter(r => AGENT_WRAP.test(r.cmd) && orphanOf(r) && !isOwned(r)).map(r => r.pgid).filter(g => g > 1));
  // 命令里指着工作树或临时目录下的某个目录（服务一个临时目录的页面、处理一个临时工程），那一层目录已经没了：手里的活早没了
  const goneArg = r => r.cmd.split(/\s+/).map(x => x.replace(/^["']|["']$/g, '')).filter(absolute).some(t => {
    const v = norm(t), root = soft.map(norm).filter(x => v.startsWith(x.endsWith('/') ? x : `${x}/`)).sort((a, b) => b.length - a.length)[0];   // 最贴近的那个根：临时目录在 /private/var/folders/…/T 下
    if (!root) return false;
    const rest = v.slice(root.replace(/\/$/, '').length + 1);
    const slash = rest.indexOf('/');
    if (slash <= 0) return false;
    const first = rest.slice(0, slash);
    return !exists(`${root.replace(/\/$/, '')}/${first}`);
  });
  const out = [], inFamily = new Set();
  for (const r of rows) {
    if (r.pid <= 1 || (uid >= 0 && r.uid !== undefined && r.uid !== uid) || isOwned(r) || inFamily.has(r.pid) || SHARED.test(r.cmd) || systemProgram(r.cmd.split(/\s+/)[0])) continue;
    const emu = EMULATOR.test(r.cmd);
    // 孤儿：Mac / Linux 上父进程号变成 1；Windows 不改父进程号，看父进程还在不在
    if (!emu && r.ppid !== 1 && byPid.has(r.ppid)) continue;
    const dir = cwd.get(r.pid) || '', bin = script(r);
    const ours = emu || under(dir) || under(bin);
    if (!ours) continue;
    if (!servers && /[\\/](server|chat-server)\.mjs$/.test(bin) && exists(bin.replace(/[^\\/]+$/, `core${bin.includes('\\') ? '\\' : '/'}runs.mjs`))) continue;
    const gone = (under(bin) && !exists(bin)) || (inside(dir, soft) && !exists(dir)) || deadAgent.has(r.pgid) || goneArg(r);
    const fam = family(r.pid);
    for (const k of fam) inFamily.add(k);
    const mb = [r.pid, ...fam].reduce((s, p) => s + (byPid.get(p)?.mb || 0), 0);
    out.push({ pid: r.pid, cmd: r.cmd, cwd: dir, mb, since: r.etime, kind: gone ? 'gone' : emu ? 'emulator' : 'stray', family: fam });
  }
  return out;
}

async function killDefault(pids, alive) {
  for (const p of pids) { try { process.kill(p, 'SIGTERM'); } catch { /* 已经没了 */ } }
  for (let i = 0; i < 30 && pids.some(alive); i++) await sleep(150);
  for (const p of pids.filter(alive)) { try { process.kill(p, 'SIGKILL'); } catch { /* 已经没了 */ } }
}

export function createRuns({
  home, tree, rootDir, busy = async () => new Set(), ownPorts = [], shell = shellArgv(), now = Date.now, onChange = null,
  rows = processRows, cwds = cwdMap, listeners = listenersDefault, alive = aliveDefault, kill = pids => killDefault(pids, alive), exists = existsSync, born = startedAt,
  alerts = null, quickExitMs = QUICK_EXIT_MS, sweepEmulators = true,   // sweepEmulators：另起的实例不收模拟器，它不知道别的那本账上谁登记过
}) {
  const book = path.join(home, 'runs.json'), logs = path.join(home, 'logs');
  const temps = [tmpdir(), realTmp(), '/tmp', '/private/tmp', '/private/var/folders'].map(p => path.resolve(p));
  const roots = [...new Set([rootDir, ...temps].filter(Boolean).map(p => path.resolve(p)))];
  const soft = [...new Set([rootDir && path.join(path.resolve(rootDir), '.worktrees'), ...temps].filter(Boolean))];
  const idleSince = new Map(), emuSeen = new Map(), stopping = new Set();
  const changed = () => onChange?.();
  const uidOf = async id => (id && await Promise.resolve(tree.uidFor?.(id)).catch(() => '')) || '';
  // 每份日志是哪段对话的（{ from, uid }）：进程退了登记就划掉，日志还留几天，删对话时靠它找得到
  const logBook = path.join(home, 'run-logs.json');
  const noteLog = async (id, who) => {
    const was = await readJson(logBook, {});
    await writeJson(logBook, { ...Object.fromEntries(Object.entries(was).filter(([k]) => exists(logOf(k)))), [id]: who });
  };
  const logOf = id => path.join(logs, `run-${id}.log`), exitOf = id => path.join(logs, `run-${id}.exit`);
  // 这个主服务自己起的：退出当场就知道；上一个主服务起的没了，sweep 照退出码补报
  const mine = new Set();
  const crashed = (r, code) => alerts?.report({ to: r.from || 'catbox', title: `后台进程「${r.name}」出错退出`, text: [
    `⚠️【后台进程「${r.name}」自己出错退出了（退出码 ${code}）】`, `日志：${logOf(r.id)}`, `命令（在 ${r.cwd} 里跑）：${r.command}`].join('\n'),
    ask: '平台发来的：这是这段对话用 catbox-run 起的后台进程。看日志查清为什么退出；还需要它就修好再起，不需要了就回一句说明，第一行以 ⚠️ 开头。',
    en: { title: `Background process "${r.name}" exited with an error`, text: [`⚠️ [Background process "${r.name}" exited on its own with an error (exit code ${code})]`, `Log: ${logOf(r.id)}`, `Command (in ${r.cwd}): ${r.command}`].join('\n'),
      ask: 'Sent by CatBox: this is a background process this chat started with catbox-run. Check the log to find out why it exited; if you still need it, fix it and start it again, otherwise reply with one line saying so. Start the first line with ⚠️.' } }).catch(() => {});
  // 登记的进程号还是不是当初那个（进程号会被系统复用）：不是的不收、只划掉；登记时间用真钟（reg），以前的登记看 at
  const same = r => sameProc({ pid: r.pid, at: r.reg || r.at }, { alive, startedAt: born });
  // 登记的端口上在听的，哪些还是这一条起的：登记的进程活着就都算；它没了，只认之前见过的，或跟它前后脚（一分钟内）起来的。
  // 不这样分，端口后来给了别的程序，会把别人的当成它的收掉
  const PORT_NEAR_MS = 60e3;
  const portOwn = (r, listen, isSame = same(r)) => {
    const pids = (r.port && listen.get(r.port)) || [];
    return isSame ? pids : pids.filter(p => (r.portPids || []).includes(p) || Math.abs(born(p) - (r.reg || r.at)) < PORT_NEAR_MS);
  };
  // 读改写 runs.json 排队：起、认领、停、清扫一次只走一个，免得互相覆盖
  let lock = Promise.resolve();
  const serial = fn => (...a) => { const next = lock.then(() => fn(...a)); lock = next.catch(() => {}); return next; };

  async function owners() { const all = await tree.nodes(); return new Map(all.map(n => [n.id, n])); }
  async function list(scope = '') {
    const runs = Object.values(await readJson(book, {})), nodes = await owners();
    const inScope = r => !scope || scope === 'catbox' || r.from === scope || r.from.startsWith(`${scope}.`);
    return runs.filter(inScope).map(r => ({ ...r, fromName: nodes.get(r.from)?.name || r.from || '', up: same(r), logFile: logOf(r.id) }));
  }

  async function start({ from = '', name = '', command, argv, cwd = '', port = 0, idle = IDLE_MIN, env = {}, onExit, keepExit = false }) {
    command = String(command || '').trim();
    if (!command) throw new Error('缺命令');
    if (from && tree?.find && !(await tree.find(String(from)))) throw new Error(`没有这段对话：${from}`);
    const rawCwd = String(cwd || '').trim();
    const allowRoots = rawCwd ? [...(tree?.nodes ? (await tree.nodes().catch(() => [])).map(n => n.dir) : []), rootDir].filter(Boolean) : [];
    if (rawCwd && strayNetPath(rawCwd, allowRoots)) throw new Error('不能在网络路径里跑');
    cwd = rawCwd ? path.resolve(rawCwd) : '';
    if (cwd && !exists(cwd)) throw new Error(`目录不存在：${cwd}`);
    port = Number(port) || 0;
    if (port && (await listeners()).has(port)) throw new Error(`端口 ${port} 已经有进程在听`);
    const id = `r${now().toString(36)}${randomBytes(2).toString('hex')}`;
    await mkdir(logs, { recursive: true });
    const fd = openLog(logOf(id));
    const observed = typeof onExit === 'function';
    // keepExit：退出码另写进文件，主服务重启后照样问得到（result）
    const line = observed && Array.isArray(argv) ? argv : keepExit || observed ? [...shell, utf8Shell(shell, command)] : [shell[0], ...withExitCode(shell, command)];
    const [bin, ...args] = keepExit ? [process.execPath, RUN_EXIT, exitOf(id), ...line] : line;
    let child;
    try {
      child = spawnCommand(bin, args, { cwd: cwd || undefined, detached: true, stdio: ['ignore', fd, fd], env: { ...withPath(process.env), ...(keepExit || observed ? {} : { CATBOX_CODE: exitOf(id) }), ...(port ? { PORT: String(port) } : {}), ...env } });
    } finally {
      try { closeSync(fd); } catch { /* ignore */ }
    }
    let startError;
    child.on('error', error => { startError = error.message; changed(); });
    // 等待退出结果的调用依赖子进程维持事件循环。
    if (observed) {
      child.once('close', code => { mine.delete(id); onExit({ code, error: startError, cancelled: stopping.delete(id) }); });
    } else {
      child.unref();
    }
    // 自己出错退出的（不是我们收的、不是被信号杀的）：报给起它的对话；起完 1.5 秒内就退的 catbox-run 当场已经说了，不再重复报
    const bornAt = now();
    mine.add(id);
    child.once('exit', code => {
      if (!observed) mine.delete(id);
      changed();
      if (!observed && !keepExit) void rm(exitOf(id), { force: true }).catch(() => {});
      if (observed || stopping.delete(id) || !badExit(code) || !alerts || now() - bornAt < quickExitMs) return;   // 起它的人自己按进程号收的（143 这类）不算出错
      void crashed({ id, name: String(name || command.slice(0, 40)), from: String(from), command, cwd: cwd || process.cwd() }, code);
    });
    const runs = await readJson(book, {}), uid = await uidOf(String(from));
    runs[id] = { id, from: String(from), ...(uid ? { uid } : {}), name: String(name || command.slice(0, 40)), command, cwd: cwd || process.cwd(), port, pid: child.pid, idle: Math.max(0, Number(idle ?? IDLE_MIN)), at: now(), reg: Date.now(), ...(keepExit ? { keepExit: true } : {}) };
    await writeJson(book, runs);
    if (from) await noteLog(id, { from: String(from), uid });
    changed();
    return { ...runs[id], log: logOf(id) };
  }

  // 认领已经在跑的（比如试用版脚本自己起的）：以后跟起它的对话一起收
  async function adopt({ from = '', name = '', pid, idle = IDLE_MIN }) {
    pid = Number(pid);
    if (!(pid > 1) || !alive(pid)) throw new Error(`进程 ${pid} 不在`);
    if (from && tree?.find && !(await tree.find(String(from)))) throw new Error(`没有这段对话：${from}`);
    const runs = await readJson(book, {});
    const had = Object.values(runs).find(r => r.pid === pid);
    if (had) return had;
    const row = (await rows()).find(r => r.pid === pid);
    // 系统自带的程序不认领：认了就会跟着对话一起收掉（端口上查到的进程号可能是系统服务）
    if (row && systemProgram(row.cmd.split(/\s+/)[0])) throw new Error(`进程 ${pid} 是系统自带的程序，不认领`);
    const id = `r${now().toString(36)}${randomBytes(2).toString('hex')}`;
    const uid = await uidOf(String(from));
    runs[id] = { id, from: String(from), ...(uid ? { uid } : {}), name: String(name || row?.cmd.slice(0, 40) || pid), command: row?.cmd || '', cwd: (await cwds([pid])).get(pid) || '', port: 0, pid, idle: Math.max(0, Number(idle ?? IDLE_MIN)), at: now(), reg: Date.now(), adopted: true };
    await writeJson(book, runs);
    changed();
    return runs[id];
  }

  // 收：连同它下面的子进程；按编号，或按「哪段对话 + 名字」
  async function stopNow({ id = '', from = '', name = '' }, why = '') {
    const runs = await readJson(book, {});
    const hit = Object.values(runs).filter(r => (id && r.id === id) || (!id && name && r.name === name && (!from || r.from === from)));
    if (!hit.length) return [];
    const all = await rows();
    for (const r of hit) {
      // 进程号已经给了别的程序：只按端口收，不碰那个号；只核对一次并立刻登记 stopping（按 id 且仅对当前进程起的登记，防重启续接泄漏与 PID 复用串味）
      const isSame = same(r);
      if (isSame && !r.adopted && mine.has(r.id)) stopping.add(r.id);
      const fam = isSame ? [r.pid] : [], walk = p => { for (const k of all.filter(x => x.ppid === p)) { fam.push(k.pid); walk(k.pid); } };
      if (fam.length) {
        walk(r.pid);
        // 自己是进程组头的，同组的也一起收（命令经 shell 起，底下的可能已经挂到别处）
        for (const x of all) if (x.pgid === r.pid && !fam.includes(x.pid)) fam.push(x.pid);
      }
      if (r.port) for (const p of portOwn(r, await listeners(), isSame)) if (!fam.includes(p)) fam.push(p);
      if (r.keepExit) await writeFile(exitOf(r.id), 'cancelled').catch(() => {});
      await kill(fam.filter(p => p > 1 && p !== process.pid));
      delete runs[r.id];
      idleSince.delete(r.id);
      // 对话没了的不写名字：可能是删掉的无痕对话
      if (why) console.log(why === GONE ? `收了临时进程 ${r.id}：${why}` : `收了临时进程「${r.name}」（${r.from || '没有对话'}）：${why}`);
    }
    await writeJson(book, runs);
    changed();
    return hit.map(r => r.id);
  }

  // 平台自己的进程号：procs.json 里登记的、项目声明的端口和主服务/对话服务端口上在听的
  async function platformPids() {
    const pids = new Set([process.pid]);
    for (const v of Object.values(await readJson(path.join(home, 'procs.json'), {}))) if (v?.pid) pids.add(Number(v.pid));
    const ports = new Set((typeof ownPorts === 'function' ? await ownPorts() : ownPorts).map(Number).filter(Boolean));
    for (const n of await tree.nodes()) for (const s of n.services || []) if (s.port) ports.add(Number(s.port));
    const listen = await listeners();
    for (const p of ports) for (const pid of listen.get(p) || []) pids.add(pid);
    return pids;
  }

  async function orphans() {
    const all = await rows(), runs = await readJson(book, {});
    const claimed = new Set([...await platformPids(), ...Object.values(runs).map(r => r.pid)]);
    const cand = all.filter(r => r.ppid === 1 || EMULATOR.test(r.cmd)).map(r => r.pid);
    const cwd = await cwds(cand);
    return findOrphans({ rows: all, claimed, cwd, roots, soft, exists, servers: false });
  }

  // 收一个没人认领的（只认上一轮扫出来、现在还对得上的，免得进程号被别人复用）
  async function killOrphan(pid) {
    pid = Number(pid);
    const o = (await orphans()).find(x => x.pid === pid);
    if (!o) throw new Error('这个进程已经不在没人认领的列表里了');
    await kill([o.pid, ...o.family]);
    changed();
  }

  async function sweep() {
    const runs = await readJson(book, {}), nodes = await owners(), busyNow = await busy();
    let dirty = false, listen = null;
    for (const r of Object.values(runs)) {
      const isSame = same(r);
      const onPort = r.port ? portOwn(r, listen ||= await listeners(), isSame) : [];
      if (onPort.some(p => !(r.portPids || []).includes(p))) { r.portPids = onPort; dirty = true; }
      if (!isSame && !onPort.length) {
        if (!mine.has(r.id) && !r.adopted && !r.keepExit) {
          const code = Number((await readFile(exitOf(r.id), 'utf8').catch(() => '')).trim() || NaN);
          if (badExit(code)) void crashed(r, code);
        }
        if (!r.keepExit) await rm(exitOf(r.id), { force: true }).catch(() => {});
        delete runs[r.id]; idleSince.delete(r.id); dirty = true; continue; }
      let why = '';
      const chat = r.from ? findChat([...nodes.values()], { uid: r.uid, id: r.from }) : null;
      if (chat && (chat.id !== r.from || (chat.uid && !r.uid))) { r.from = chat.id; if (chat.uid) r.uid = chat.uid; dirty = true; }
      if (r.from && !chat) why = GONE;
      else if (r.cwd && !exists(r.cwd)) why = '工作目录没了';
      else if (r.idle > 0) {
        if (r.from && busyNow.has(r.from)) idleSince.delete(r.id);
        else {
          if (!idleSince.has(r.id)) idleSince.set(r.id, now());
          if (now() - idleSince.get(r.id) >= r.idle * 60e3) why = r.from ? `对话闲了 ${r.idle} 分钟` : `没有对话认领，过了 ${r.idle} 分钟`;
        }
      }
      if (why) { await writeJson(book, runs); await stopNow({ id: r.id }, why); delete runs[r.id]; }
    }
    if (dirty) { await writeJson(book, runs); changed(); }
    const found = await orphans(), seenNow = new Set();
    for (const o of found) {
      if (o.kind === 'gone') { console.log(`收了没人认领的进程 ${o.pid}（目录或脚本已经没了）：${o.cmd.slice(0, 120)}`); await kill([o.pid, ...o.family]); dirty = true; continue; }
      if (o.kind !== 'emulator' || !sweepEmulators) continue;
      seenNow.add(o.pid);
      if (busyNow.size) { emuSeen.set(o.pid, now()); continue; }
      if (!emuSeen.has(o.pid)) emuSeen.set(o.pid, now());
      if (now() - emuSeen.get(o.pid) >= EMU_GRACE_MS) { console.log(`收了没人认领的模拟器 ${o.pid}：${o.cmd.slice(0, 120)}`); await kill([o.pid, ...o.family]); emuSeen.delete(o.pid); dirty = true; }
    }
    for (const p of emuSeen.keys()) if (!seenNow.has(p)) emuSeen.delete(p);
    if (dirty) changed();
  }

  // keepExit 的那种跑得怎样了：{ running } 还在跑；{ code } 跑完了；{ cancelled } 被停了；{ lost } 没了、不知道结果（电脑重启过）
  async function result(id) {
    const read = () => readFile(exitOf(id), 'utf8').then(s => s.trim(), () => '');
    const say = s => (s === 'cancelled' ? { cancelled: true } : { code: Number(s) });
    const had = await read();
    if (had) return say(had);
    const r = (await readJson(book, {}))[id];
    if (r && same(r)) return { running: true, log: logOf(id) };
    const late = await read();   // 刚好这会儿跑完的
    return late ? say(late) : { lost: true };
  }
  const forgetResult = id => rm(exitOf(id), { force: true }).catch(() => {});

  // 日志最后一段
  async function tail(id, max = 20000) {
    if (!/^r[0-9a-z]+$/.test(id)) return '';
    const file = logOf(id), info = await stat(file).catch(() => null);
    if (!info) return '';
    const fh = await open(file, 'r');
    try { const size = Math.min(max, info.size), buf = Buffer.alloc(size); await fh.read(buf, 0, size, info.size - size); return buf.toString('utf8'); } finally { await fh.close(); }
  }

  async function handle({ req, url, send, body, remote }) {
    const p = url.pathname;
    if (!p.startsWith('/api/runs')) return false;
    const answer = async job => { try { send(200, (await job()) || {}); } catch (e) { send(400, { error: String(e.message || e).slice(0, 300) }); } return true; };
    if (req.method === 'GET' && p === '/api/runs') {
      const scope = url.searchParams.get('id') || '';
      return answer(async () => ({ runs: await list(scope), orphans: !scope || scope === 'catbox' ? (await orphans()).map(({ family: _f, ...o }) => o) : [] }));
    }
    if (req.method === 'GET' && p === '/api/runs/log') return answer(async () => ({ text: await tail(url.searchParams.get('id') || '') }));
    if (req.method !== 'POST') return false;
    if (p === '/api/runs/kill' && process.env.CATBOX_STAGING) { send(403, { error: '试用版不停本机残留进程' }); return true; }
    const j = await body();
    if (p === '/api/runs') return answer(() => startQ(j));
    if (p === '/api/runs/adopt') return answer(() => adoptQ(j));
    if (p === '/api/runs/stop') return answer(async () => ({ stopped: await stop(j, '手动停') }));
    if (p === '/api/runs/kill') return answer(() => killOrphan(j.pid));
    return false;
  }

  // 对话换了编号（移到别的上级下面）：它起的进程跟着走，不当成「对话没了」收掉
  const remap = serial(async map => {
    const runs = await readJson(book, {}), hit = Object.values(runs).filter(r => map[r.from]);
    if (!hit.length) return;
    for (const r of hit) r.from = map[r.from];
    await writeJson(book, runs);
    changed();
  });

  // 彻底删掉的对话：它起的进程收掉，日志、退出码一起删；别的对话的（按 uid 认）不动
  const forget = serial(async (ids, uids = []) => {
    const theirs = who => ids.some((id, i) => sameChat({ id, uid: uids[i] || '' }, { id: who?.from, uid: who?.uid }));
    const live = Object.values(await readJson(book, {})).filter(theirs), owned = await readJson(logBook, {});
    for (const r of live) await stopNow({ id: r.id });
    const logIds = [...new Set([...live.map(r => r.id), ...Object.keys(owned).filter(id => theirs(owned[id]))])];
    for (const id of logIds) { await rm(logOf(id), { force: true }); await rm(exitOf(id), { force: true }); delete owned[id]; }
    if (logIds.length) await writeJson(logBook, owned);
  });

  const startQ = serial(start), adoptQ = serial(adopt), stop = serial(stopNow), sweepQ = serial(sweep);
  return { list, start: startQ, adopt: adoptQ, stop, orphans, killOrphan, sweep: sweepQ, remap, forget, tail, result, forgetResult, handle };
}
