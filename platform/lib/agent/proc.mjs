// 起一个按行说 JSON 的子进程（Claude 的 stream-json、Codex 的 app-server、ACP 都是这样），再在上面搭 JSON-RPC。
// 驱动只管协议里的意思，进程、拆行、请求编号、对方发来的请求都在这里。
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { IS_WIN, commandOf, descendants, etimeMs, killTree, processRows, sideGroups, spawnCommand, startedAt, withPath } from '../os.mjs';
import { exitWhy } from './plain.mjs';
import { isolationEnv } from '../agent-isolate.mjs';
import { loginEnv, sessionVar } from '../login-env.mjs';
import { svcOffset } from '../portable.mjs';
import { toolsEnv } from '../places.mjs';

// 子进程的环境：别把起这个服务的那个 Agent 的会话变量，以及当前 CatBox 实例变量（CATBOX_HOME、CATBOX_PORT…）带进去，
// 免得 Agent 另起干净试装实例或跑脚本时误覆盖正式版运行目录；PATH 补上常见位置（从图形程序里起来时没有 Homebrew）
const INSTANCE_ENV = /^CATBOX_(HOME|DATA|CHATS|SKILLS|TEMPLATES|TOOLS|PORT|CHAT_PORT|SITE_PORT|STAGING|PROCS|SITE|START_OUT|API|LOCK_API|FAKE_BIN|BUNDLED|SVC_OFFSET|SET)$/;
// 对话里敲 adb 先走平台自己的那个，自动替这段对话占住手机（bin/adb-lock.mjs）；手机整台电脑共用，试用版里的也去正式版拿锁
export const lockEnv = base => (base.CATBOX_STAGING ? { CATBOX_LOCK_API: base.CATBOX_LOCK_API || 'http://127.0.0.1:4500' } : {});
// 试用版给了假 Agent 的（bin/staging.mjs）排最前
export const agentPath = base => [...(base.CATBOX_STAGING && base.CATBOX_FAKE_BIN ? [base.CATBOX_FAKE_BIN] : []), AGENT_PATH];
export const AGENT_PATH = fileURLToPath(new URL('../../bin/agent-path', import.meta.url));
// 这一套主服务的地址：实例的端口变量不往下传，Agent 跑的脚本（catbox-run、装模板、加待办）靠它找回自己这一套，不打到正式版
export const apiOf = base => `http://127.0.0.1:${base.CATBOX_PORT || 4500}`;
// 换了端口的一套：Agent 跑的模板脚本按同一个偏移找模板服务
export function offsetEnv(base) {
  try { const off = svcOffset(base); return off ? { CATBOX_SVC_OFFSET: String(off) } : {}; } catch { return {}; }
}
export function agentEnv(base = process.env, extra = {}) {
  const env = {};
  for (const [k, v] of Object.entries(base)) {
    if (sessionVar(k) || ['CLAUDECODE', 'AI_AGENT', 'BAGGAGE', 'CLAUDE_PID', 'ELECTRON_RUN_AS_NODE'].includes(k) || INSTANCE_ENV.test(k)) continue;
    env[k] = v;
  }
  return { ...loginEnv(withPath(env, { first: agentPath(base) })), CATBOX_API: apiOf(base), ...toolsEnv(base), ...offsetEnv(base), ...lockEnv(base), ...isolationEnv(base), LANG: env.LANG || 'zh_CN.UTF-8', ...extra };
}

const MAX_LINE = 32 << 20;

// 起的 Agent 进程都记一笔（进程编号 → 命令），各自单独一个进程组：收的时候连它开的子进程一起收；
// 记在运行目录的文件里，终端服务意外退出留下的，下次启动时清掉（reapStale）
const live = new Map();
let hooked = false;
let book = '';
const saveBook = () => { if (book) try { writeFileSync(book, JSON.stringify(Object.fromEntries(live))); } catch { /* 写不进去下次再写 */ } };
const killGroup = (pid, sig) => killTree(pid, sig);
const killSides = (groups, sig) => { for (const g of groups || []) killTree(g, sig); };
// 正在收、还没收干净的那些命令的进程组：这边先退了也要带走
const doomed = new Set();
export function usePidBook(file) { book = file; saveBook(); }
// 有对话在干活时隔几秒记一次：各 Agent 起的命令是哪几组、什么时候起的。对话服务被强杀时来不及收，下次起来照这份收，不然续跑时同一条命令有两份在跑
export async function noteSides({ rows = processRows } = {}) {
  if (IS_WIN || !book || !live.size) return;
  const table = await rows(), by = new Map(table.map(r => [r.pid, r]));
  if (!table.length) return;
  let hit = false;
  for (const [pid, rec] of live) {
    const kids = new Set(descendants(table, Number(pid)));
    const sides = [...kids].filter(k => by.get(k).pgid === k && k !== Number(pid)).map(k => [k, Date.now() - Math.max(0, etimeMs(by.get(k).etime))]);
    if (JSON.stringify(sides.map(x => x[0])) === JSON.stringify((rec.sides || []).map(x => x[0]))) continue;
    rec.sides = sides; hit = true;
  }
  if (hit) saveBook();
}
// 上次留下、还活着、命令也对得上、而且是登记前后一分钟内起的（不是后来拿到同一个号的别的程序）进程组收掉；回收了几个
export function reapStale(file) {
  let old = {};
  try { old = JSON.parse(readFileSync(file, 'utf8')); } catch { return 0; }
  let n = 0;
  for (const [pid, { cmd, at, sides } = {}] of Object.entries(old)) {
    // 它起的命令：Agent 自己退了，命令可能还在跑（号被别人用了的，起的时间对不上，不动）
    for (const [g, since] of Array.isArray(sides) ? sides : []) { const born = startedAt(Number(g)); if (born && Math.abs(born - since) < 3000) killTree(g, 'SIGKILL'); }
    const now = commandOf(pid);
    if (!now) continue;
    const born = at ? startedAt(Number(pid)) : 0;
    if (at && (!born || born > at + 60e3)) continue;
    if (cmd && now.includes(path.basename(cmd)) && killGroup(Number(pid), 'SIGKILL')) n++;
  }
  try { writeFileSync(file, '{}'); } catch { /* 下次再清 */ }
  return n;
}
// 马上收掉所有 Agent 进程组（终端服务退出时）
export function killAll() {
  const sides = sideGroups([...live.keys()]);
  for (const pid of live.keys()) { killGroup(Number(pid), 'SIGKILL'); killSides(sides.get(Number(pid)), 'SIGKILL'); }
  killSides(doomed, 'SIGKILL'); doomed.clear();
  live.clear(); saveBook();
}

// 退出时记进日志的一行：退出码、信号、它最后说的几行错误
export function exitLine(info = {}) {
  const tail = String(info.stderr || '').trim().split('\n').slice(-8).join(' ⏎ ');
  return `退出：${info.error || `退出码 ${info.code ?? '无'}${info.signal ? `，信号 ${info.signal}` : ''}`}${tail ? `；最后的错误输出：${tail.slice(-1200)}` : ''}`;
}

// 起进程，一行一个 JSON 交给 onMessage；不是 JSON 的行交给 onText。write(对象) 写一行。
export function spawnLines(command, args, { cwd, env = agentEnv(), onMessage, onText = () => {}, onExit = () => {}, onError = () => {} }) {
  const child = spawnCommand(command, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'], group: true });
  // 进程自成一组，起它的这边退了它不会跟着退：哪个进程起的，哪个进程退出时收
  if (!hooked) { hooked = true; process.once('exit', killAll); }
  if (child.pid) { live.set(String(child.pid), { cmd: command, at: Date.now() }); saveBook(); }
  const forget = () => { if (live.delete(String(child.pid))) saveBook(); };
  let buf = '', err = '', gone = false, killed = false, sides = [];
  const take = line => {
    line = line.trim();
    if (!line) return;
    let m;
    try { m = JSON.parse(line); } catch { onText(line); return; }
    try { onMessage(m); } catch (e) { onError(e); }
  };
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', d => {
    buf += d;
    for (let i = buf.indexOf('\n'); i >= 0; i = buf.indexOf('\n')) { take(buf.slice(0, i)); buf = buf.slice(i + 1); }
    // 一行长得离谱（没有换行一直来）：丢掉，别把内存撑爆
    if (buf.length > MAX_LINE) { onText(`（丢掉一行 ${buf.length} 字的输出）`); buf = ''; }
  });
  // 退出前最后半行（没换行就退了）也要读
  child.stdout.on('end', () => { if (buf) { take(buf); buf = ''; } });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', d => { err = (err + d).slice(-4000); });
  child.stdin.on('error', () => {});
  child.on('error', e => { forget(); if (gone) return; gone = true; onExit({ code: null, error: e.code === 'ENOENT' ? `找不到命令 ${command}` : e.message, stderr: err }); });
  // 它自己退了：它开的子进程（还在同一组里的）也收掉
  child.on('exit', (code, signal) => {
    killGroup(child.pid, 'SIGKILL'); killSides(sides, 'SIGKILL'); for (const g of sides) doomed.delete(g);
    forget(); if (gone) return; gone = true;
    // 我们收掉的：Windows 上只能强停，报的是退出码 1、没有信号。照平台收掉记（SIGTERM），不当成出错进日志页
    onExit(killed && !signal ? { code: null, signal: 'SIGTERM', stderr: err } : { code, signal, stderr: err });
  });
  return {
    child,
    pid: () => child.pid || 0,
    write: obj => { if (!gone && child.stdin.writable) child.stdin.write(`${JSON.stringify(obj)}\n`); },
    alive: () => !gone,
    stderr: () => err,
    kill: () => {
      if (gone) return;
      killed = true;
      // 先关它的输入、请它退（整组，连它正在跑的命令），三秒还不退就硬收
      sides = sideGroups([child.pid]).get(Number(child.pid)) || [];
      for (const g of sides) doomed.add(g);
      child.stdin.end();
      const hard = setTimeout(() => { if (!gone) { killGroup(child.pid, 'SIGKILL'); killSides(sides, 'SIGKILL'); } }, 3000);
      hard.unref();
      killGroup(child.pid, 'SIGTERM'); killSides(sides, 'SIGTERM');
    },
  };
}

// JSON-RPC：call 发请求等回答；notify 发通知；对方发来的请求交给 onRequest（回的值就是 result，抛错就回 error）；对方的通知交给 onNotify。
// jsonrpc：ACP 要带 "jsonrpc": "2.0"，Codex 不带也认。
export function createRpc({ command, args, cwd, env, jsonrpc = true, onNotify = () => {}, onRequest = async () => null, onExit = () => {}, onText }) {
  let next = 0;
  const pending = new Map();
  const tag = jsonrpc ? { jsonrpc: '2.0' } : {};
  const proc = spawnLines(command, args, {
    cwd, env, onText,
    onMessage: m => {
      if (m.id != null && !m.method) {
        const p = pending.get(m.id);
        if (!p) return;
        pending.delete(m.id);
        if (m.error) p.reject(Object.assign(new Error(String(m.error.message || '出错了')), { code: m.error.code, data: m.error.data }));
        else p.resolve(m.result);
        return;
      }
      // 请求当场交给驱动（不挪到下一拍）：它跟后面紧跟着的通知（这一轮完了）先后不能乱
      if (m.method && m.id != null) {
        let got;
        try { got = onRequest(m.method, m.params || {}, m.id); } catch (e) { got = Promise.reject(e); }
        Promise.resolve(got).then(
          result => proc.write({ ...tag, id: m.id, result: result ?? null }),
          e => proc.write({ ...tag, id: m.id, error: { code: -32603, message: String(e?.message || e) } }));
        return;
      }
      if (m.method) onNotify(m.method, m.params || {});
    },
    onExit: info => {
      // 起到一半就退出的：把它最后那句错误带上，不然页面只剩一句「退出了」，看不出是没登录还是别的
      const why = info.error || (info.code && exitWhy({ stderr: info.stderr })) || 'Agent 退出了';
      for (const p of pending.values()) p.reject(new Error(why));
      pending.clear();
      onExit(info);
    },
  });
  return {
    pid: proc.pid,
    proc,
    call: (method, params) => new Promise((resolve, reject) => {
      if (!proc.alive()) return reject(new Error('Agent 已经退出'));
      const id = ++next;
      pending.set(id, { resolve, reject });
      proc.write({ ...tag, id, method, params });
    }),
    notify: (method, params) => proc.write({ ...tag, method, params }),
    kill: () => proc.kill(),
    alive: () => proc.alive(),
  };
}
