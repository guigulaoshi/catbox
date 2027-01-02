#!/usr/bin/env node
// 起 CatBox 的两个进程（已经在的不重起）：主服务（4500）和对话服务（4501），macOS / Linux / Windows 通用。日志在数据目录的 logs/ 下面。
// 用法：node platform/bin/start.mjs                 起没在跑的
//       node platform/bin/start.mjs restart         这一套的两个服务连同按需服务、临时进程收掉再起（会打断正在进行的对话）
//       node platform/bin/start.mjs stop            这一套全停
//       node platform/bin/start.mjs main            只重启主服务（对话不断）
//       node platform/bin/start.mjs all [--wait|--force]  两个都重启：有对话在干活或在后台等着时不动，--wait 等它们空下来（最多 10 分钟；在对话里调的不等调它的那段自己），--force 不等
//       node platform/bin/start.mjs fresh           代码比在跑的服务新才重启两个（等对话空下来）
//       node platform/bin/start.mjs down            收工：连试用版和没人认领的残留全部收掉（bin/down.mjs；桌面外壳退出时调）
//       node platform/bin/start.mjs boot            先收工再全新起两个（桌面外壳打开时调）
// 起停只有这一份做法：桌面外壳（Mac、Windows）直接调它，macOS 命令行的 scripts/start.sh 补好 PATH 转给它（start.sh restart = boot）。
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { alive, IS_MAC, IS_WIN, killTree, portPids, processRows, spawnAway, withPath, withSystemProxy } from '../lib/os.mjs';
import { homeTag } from '../lib/home-tag.mjs';
import { foreign, ownPids } from '../lib/own-port.mjs';
import { busySessions, keepWaits, otherInstance, downRunning, markRestartBy, mustLeaveTree, serviceEnv, stale, staleHolders, underAny } from '../lib/start-plan.mjs';
import { homeDir, homeProblem } from '../lib/home.mjs';
import { noteRestartWait } from '../core/restart-waits.mjs';
import { onlyArgs } from '../lib/args.mjs';
import { askDesk } from '../lib/start-desk.mjs';
import { askChatQuit } from '../core/down-plan.mjs';
import { readInstanceEnv, writeInstanceEnv } from '../lib/instance-env.mjs';
import { cliSay } from '../core/cli-lang.mjs';
import { personalDir } from '../lib/places.mjs';

const plat = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const root = path.dirname(plat);
const home = homeDir(plat);
// 应用包里的那套：数据目录是外壳给的，对话里的 Agent 环境里没有，从外壳记下的补回来，不然新服务会把对话目录认到应用包里
if (process.env.CATBOX_FROM_SHELL === '1' && process.env.CATBOX_CHATS) try { writeInstanceEnv({ home, plat, env: process.env }); } catch { /* 记不下：照旧起 */ }
for (const [k, v] of Object.entries(readInstanceEnv({ home, plat }))) process.env[k] ||= v;
const T = cliSay({ home, data: personalDir() });
const port = Number(process.env.CATBOX_PORT || 4500), cport = Number(process.env.CATBOX_CHAT_PORT || 4501);
const up = p => new Promise(r => { const s = net.connect({ host: '127.0.0.1', port: p }); const done = ok => { s.destroy(); r(ok); }; s.setTimeout(800, () => done(false)); s.once('connect', () => done(true)); s.once('error', () => done(false)); });
const sleep = ms => new Promise(r => setTimeout(r, ms));

// 这次起的服务写进日志的起点：没起来时只从这往后找原因
const logFrom = new Map();
const logFile = log => path.join(home, 'logs', `${log}.log`);
const errLogFile = log => path.join(home, 'logs', `${log}.err.log`);
// 日志里这次新写的、给人看的最后几句（堆栈和版本行去掉）
function whyNot() {
  const out = [];
  for (const [file, from] of logFrom) {
    let buf; try { buf = readFileSync(file); } catch { continue; }
    const text = buf.subarray(buf.length < from ? 0 : from).toString('utf8');
    const lines = text.split(/\r?\n/).filter(l => l.trim() && !/^(\s|Node\.js |node:|file:|[{}^])/.test(l)).map(l => l.replace(/^\d{4}-\d\d-\d\dT[\d:.]+Z /, ''));
    const hit = lines.filter(l => /Error|没起|不能|失败|占/.test(l)).at(-1) || lines.at(-1);
    if (hit && !out.includes(hit)) out.push(hit);
  }
  return out;
}

function run(script, log) {
  for (const file of [logFile(log), errLogFile(log)]) {
    if (IS_WIN) logFrom.set(file, 0);
    else try { logFrom.set(file, statSync(file).size); } catch { logFrom.set(file, 0); }
  }
  mkdirSync(path.join(home, 'logs'), { recursive: true });
  mkdirSync(path.join(home, 'run'), { recursive: true });
  writeFileSync(path.join(home, 'run', `${log}.started`), '');
  const env = withSystemProxy(withPath({ ...serviceEnv(process.env), CATBOX_HOME: home }));
  spawnAway([path.join(plat, script)], { cwd: plat, env, log: logFile(log) });
}
async function stop(p) {
  // 端口后来给了另一套猫窝或别的程序：不是自己的不收。收的只是这一刻认过的这几个进程：它们退了端口又被别人占上的，不归这次收
  const own = await ownPids(p, { home, plat, kind: p === port ? 'main' : 'chat' });
  if (!own) { console.error(T(`端口 ${p} 上的不是这一套，没动它`, `Port ${p} belongs to something else; left it alone`)); return; }
  // 不肯退的硬杀；还占着端口就照实说，不当停了（新代码起不来，跑着的还是旧的）
  // 认过的还有活着的、还是它们占着、或查不出谁占着，才算没停掉
  const left = async () => {
    if (!await up(p)) return false;
    const now = await portPids(p);
    return !now.length || now.some(pid => own.includes(pid)) || own.some(alive);
  };
  for (const sig of ['SIGTERM', 'SIGKILL']) {
    for (const pid of own) if (alive(pid)) killTree(pid, sig);
    for (let i = 0; i < 30 && await left(); i++) await sleep(200);
    if (!await left()) return;
  }
  console.error(T(`端口 ${p} 上的服务停不掉`, `Could not stop the service on port ${p}`));
  process.exit(1);
}

// 在对话里调、又要收对话服务：先把自己挪到进程树外面接着做（同 run），这一份说一声就退出。结果记在 logs/start.log
async function leaveTree() {
  if (!mustLeaveTree({ env: process.env, cmd: process.argv[2] || '' })) return;
  // 停的那套对话服务不是调用方的上级（停试用版、测试起的另一套）：不会把自己收掉，就地做完
  const hosting = await portPids(cport).catch(() => []);
  if (!hosting.length || !underAny(await processRows().catch(() => []), process.pid, hosting)) return;
  mkdirSync(path.join(home, 'logs'), { recursive: true });
  const out = path.join(home, 'logs', 'start.log');
  spawnAway([path.join(plat, 'bin', 'start.mjs'), ...process.argv.slice(2)], { cwd: plat, env: withPath({ ...process.env, CATBOX_HOME: home, CATBOX_START_OUT: '1' }), log: out });
  console.log(`对话服务要停，这条命令会跟着被收掉：已挪到后台接着做，结果看 ${out}`);
  process.exit(0);
}

const wantsHelp = process.argv.slice(2).some(a => a === '--help' || a === '-h');
const downAll = own => { try { execFileSync(process.execPath, [path.join(plat, 'bin', 'down.mjs'), ...(own ? ['--own'] : [])], { stdio: 'inherit', env: { ...process.env, CATBOX_HOME: home }, windowsHide: true }); } catch { /* 收不干净的下面再按端口收一遍 */ } };

{
  const mine = otherInstance(process.env, port);
  if (mine && !wantsHelp) {
    console.error(`这段对话属于端口 ${mine} 上的那套猫窝，这条命令会动到端口 ${port} 上的另一套，没有执行。要重启它自己那套，带上它的 CATBOX_HOME、CATBOX_PORT=${mine}、CATBOX_CHAT_PORT 再跑`);
    process.exit(2);
  }
}
// 写在哪个位置都算：「stop --help」问的是用法，不是真要停
let cmd = process.argv[2] || '';
const flag = process.argv[3] || '';
const VALID_CMDS = new Set(['', 'stop', 'restart', 'down', 'boot', 'fresh', 'main', 'all']);
if (wantsHelp) {
  console.log('用法：node platform/bin/start.mjs [main | all [--wait|--force] | restart | boot | fresh | stop | down]');
  process.exit(0);
}
if (!VALID_CMDS.has(cmd)) {
  console.error(`不认识的命令「${cmd}」\n用法：node platform/bin/start.mjs [main | all [--wait|--force] | restart | boot | fresh | stop | down]`);
  process.exit(2);
}
onlyArgs('node platform/bin/start.mjs [main | all [--wait|--force] | restart | boot | fresh | stop | down]', { flags: ['--wait', '--force'], words: 1 });   // all 的 --wait 写错就不等对话空下来了
const markCaller = () => markRestartBy({ runDir: path.join(home, 'run'), env: process.env, cmd });
// 通知桌面外壳看门狗这是计划内停起，避免把 start.sh main / all --wait 误判成服务异常崩溃
const markRestarting = (ms = 60000, stopped = false) => {
  try {
    const dir = path.join(home, 'run');
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, 'restarting.json'), JSON.stringify({ at: Date.now(), until: Date.now() + ms, cmd, stopped }));
  } catch { /* ignore */ }
};
if (cmd !== 'stop' && cmd !== 'down') { const bad = homeProblem(home, T); if (bad) { console.error(bad); process.exit(1); } }
// 上一次退出的收工还没做完：等它做完再动，免得它把刚起的收掉
for (let i = 0; i < 100 && await downRunning(plat); i++) await sleep(200);
// 停、重启、收工：连模板起的按需服务、对话起的临时进程一起收（bin/down.mjs），不留在后台
if (cmd === 'stop' || cmd === 'restart' || cmd === 'down' || cmd === 'boot') {
  await leaveTree();
  markRestarting(60000, cmd === 'stop' || cmd === 'down');
  markCaller();
  if (cmd === 'restart') await keepWaits({ port });
  downAll(cmd === 'stop' || cmd === 'restart');
  await stop(port); await stop(cport);
}
if (cmd === 'stop' || cmd === 'down') { console.log(T('CatBox 已停', 'CatBox stopped')); process.exit(0); }
if (cmd === 'fresh') {
  if (await up(port) && await up(cport) && stale({ plat, home })) { console.error(T('代码比在跑的服务新，等对话空下来重启', 'The code is newer than the running services; restarting once chats are idle')); cmd = 'all'; } else cmd = '';
}
if (cmd === 'main') { markRestarting(); await stop(port); }
if (cmd === 'all') {
  if (flag !== '--force' && process.env.CATBOX_FORCE !== '1') {
    const self = process.env.CATBOX_EDIT_ID || '';
    // 主服务没在跑（崩了、被杀了）：先把它起来，不然问不到谁的后台还在等；起不来就只看对话服务自己报的
    let mainDead = false;
    if (await up(cport) && !await up(port)) {
      run('server.mjs', 'main');
      for (let i = 0; i < 75 && !await up(port); i++) await sleep(200);
      mainDead = !await up(port);
    }
    let busy = await busySessions({ home, port, self, mainDead });
    if (busy.length && (flag === '--wait' || process.argv[2] === 'fresh')) {
      await leaveTree();   // 等的就是调这条命令的这一轮干完：在树里等会互相等死
      console.error(T(`等待运行中的对话结束：${busy.join('、')}`, `Waiting for running chats to finish: ${busy.join(', ')}`));
      const note = noteRestartWait({ home, chat: self });
      // 界面上写在等谁；认不出名字的（无痕、问不到）写「别的对话」
      const list = await fetch(`http://127.0.0.1:${port}/api/chat/list`, { signal: AbortSignal.timeout(3000) }).then(r => r.json()).catch(() => null);
      const names = new Map((list?.chats || []).map(c => [c.id, c.name]));
      for (const until = Date.now() + 600e3; busy.length && Date.now() < until;) { note.set([...new Set(busy.map(id => names.get(id) || '别的对话'))]); await sleep(2000); busy = await busySessions({ home, port, self, mainDead }); }
      note.end();
    }
    if (busy.length) { console.error(T(`以下对话正在运行或在后台等着，暂不重启对话服务（加 --wait 等待空闲再重启，或 --force 强制重启）：${busy.join('、')}`, `These chats are running or waiting in the background, so the chat service was not restarted (add --wait to restart once they are idle, or --force to restart now): ${busy.join(', ')}`)); process.exit(1); }
  }
  await leaveTree();
  markRestarting();
  markCaller();
  // 先请对话服务自己退：Windows 上从外面只能硬杀，记不下正在干活的是哪几段，重启后就接不上
  await keepWaits({ port });
  await stop(port); await askChatQuit({ home, port: cport, isUp: up }); await stop(cport);
}
// 端口上还是目录挪走前（或删掉的工作树里）的旧进程：收掉，换成这一份
for (const [p, name] of [[cport, 'chat-server.mjs'], [port, 'server.mjs']]) {
  const old = await staleHolders(p, name);
  if (old.length) { for (const pid of old) killTree(pid, 'SIGTERM'); for (let i = 0; i < 30 && (await staleHolders(p, name)).length; i++) await sleep(200); }
}
// 先确认主端口没被别的程序或另一套猫窝占着，免得白拉起一个对话服务孤儿进程
const portTaken = async () => {
  if (!await up(port)) return null;
  const who = await fetch(`http://127.0.0.1:${port}/api/ping`, { signal: AbortSignal.timeout(3000) }).then(r => r.json()).catch(() => null);
  return (!who?.ok || (who.tag && who.tag !== homeTag(home))) ? { otherCatbox: !!who?.ok } : null;
};
// 对话口也一样：只换了 CATBOX_PORT 时它还是默认的 4501，上面可能是另一套的对话服务
const chatTaken = async () => await up(cport) && await foreign(cport, { home, plat, kind: 'chat' });
const chatMsg = T(`端口 ${cport}（对话服务）被另一套猫窝或别的程序占着，这一套没起来。另装一套要三个端口一起换：CATBOX_PORT、CATBOX_CHAT_PORT、CATBOX_SITE_PORT。`, `Port ${cport} (chat service) is taken by another CatBox or another program, so this one did not start. A second install needs all three ports changed: CATBOX_PORT, CATBOX_CHAT_PORT, CATBOX_SITE_PORT.`);
const takenMsg = other => T(`端口 ${port} 被${other ? '另一套猫窝' : '别的程序'}占着，这一套没起来。先停掉它，或设环境变量 CATBOX_PORT（还有 CATBOX_CHAT_PORT、CATBOX_SITE_PORT）换几个没人用的端口再跑。`, `Port ${port} is taken by ${other ? 'another CatBox' : 'another program'}, so this one did not start. Stop it first, or set CATBOX_PORT (plus CATBOX_CHAT_PORT and CATBOX_SITE_PORT) to free ports and run again.`);
const takenBefore = await portTaken();
if (takenBefore) {
  console.error(takenMsg(takenBefore.otherCatbox));
  process.exit(1);
}
if (await chatTaken()) { console.error(chatMsg); process.exit(1); }
let startedChat = !await up(cport);
const bothUp = async () => await up(port) && await up(cport);
const startOwn = async () => { if (!await up(cport)) run('chat-server.mjs', 'chat'); if (!await up(port)) run('server.mjs', 'main'); };
const waitUp = async () => { for (let i = 0; i < 75 && !(await bothUp()); i++) await sleep(200); };
// Mac 上外壳开着就由它来起，权限才归 CatBox（lib/start-desk.mjs）；外壳自己调的（CATBOX_FROM_SHELL）直接起
const byShell = IS_MAC && process.env.CATBOX_FROM_SHELL !== '1' && !await bothUp() && await askDesk({ home, alive });
if (!byShell) await startOwn();
await waitUp();
if (byShell && !await bothUp()) { await startOwn(); await waitUp(); }   // 外壳接了却没起来：自己补上，服务不能没有
// 端口通了还要看是不是自己这一套：被别的程序或另一套猫窝占着时说清楚，别把别人的网址当成装好了
const takenAfter = await portTaken();
if (takenAfter) {
  if (startedChat) { await leaveTree(); await stop(cport); }
  console.error(takenMsg(takenAfter.otherCatbox));
  process.exit(1);
}
if (await chatTaken()) { console.error(chatMsg); await stop(port); process.exit(1); }
if (await up(port) && await up(cport)) { markRestarting(5000); console.log(`CatBox${T('：', ': ')}http://127.0.0.1:${port}/`); }
else { console.error([T(`没起来，看 ${path.join(home, 'logs')}`, `Did not start; see ${path.join(home, 'logs')}`), ...whyNot()].join('\n')); process.exit(1); }
