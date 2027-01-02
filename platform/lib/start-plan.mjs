// 起停服务时要先判断的几件事（bin/start.mjs 用，macOS / Windows / Linux 通用）：
//   busySessions：哪些对话在干活、等确认，或这一轮说完了还在后台等着（后台命令、Monitor……；只等别的对话回话的不算）——重启对话服务会收掉 Agent，这些不能打断
//   stale：代码（.mjs / .cjs，不算测试、外壳和安卓）有没有比在跑的服务新（每次起服务在 run/<名>.started 留个时间）
//   staleHolders：端口上在听的旧进程，脚本路径已经不在了（目录挪过、工作树删了）——该收掉换成这一份
//   downRunning：上一次收工（bin/down.mjs）还没做完
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { commandOf, portPids, processRows } from './os.mjs';
import { IS_WIN } from './portable.mjs';
import { serverFiles } from './restart-scope.mjs';

// 这段在后台等的东西里有没有收掉 Agent 会断的（只等别的对话回话的不算：回话来了平台照样发进去；等着重启的也不算：那条命令不在它底下，两段都在等重启时会互相等）
export const holdsBack = items => (Array.isArray(items) ? items : []).some(x => !['relay', 'restart'].includes(x?.kind));

// self：发起重启的那段对话（命令带的 CATBOX_EDIT_ID）不算：它忙就是因为在等这条命令，等它空下来就互相等死；
// 它记在 restart-by.json 里，对话服务起来后会被告知已经重启好了
// 服务真没在跑（没登记、连接被拒）才算没人忙；在跑却没答上来（卡住、出错）多问几次，还问不到就当在忙，不冒险打断
export const NO_ANSWER = '对话服务没回应';
const refused = e => /ECONNREFUSED|ECONNRESET/.test(e?.cause?.code || e?.cause?.errors?.[0]?.code || e?.code || '');
// mainDead：主服务已经确认起不来（bin/start.mjs 试过了）：没人答得出后台在不在等，只看对话服务自己报的在不在干，不然闲着的全算在忙，永远重启不了
export async function busySessions({ home, port, self = '', tries = 3, waitMs = 3000, mainDead = false }) {
  let info = null;
  try { info = JSON.parse(readFileSync(path.join(home, 'run', 'term.json'), 'utf8')); } catch { return []; }
  if (!info?.port || !info?.token) return [];
  const ask = async (url, init = {}, again = false) => {
    for (let i = 0; i < tries; i++) {
      try { const r = await fetch(url, { ...init, signal: AbortSignal.timeout(waitMs) }); if (r.ok) return await r.json(); }
      catch (e) { if (refused(e)) { if (!again || i === tries - 1) return 'down'; await new Promise(r => setTimeout(r, waitMs / 3)); } }
    }
    return null;
  };
  const got = await ask(`http://127.0.0.1:${info.port}/api/sessions`, { headers: { Authorization: `Bearer ${info.token}` } });
  if (got === 'down') return [];
  if (!got) return [NO_ANSWER];
  const list = (got.sessions || []).filter(s => s.kind !== 'term' && (!self || s.id !== self));
  const busy = list.filter(s => s.phase === 'run' || s.phase === 'ask').map(s => s.id);
  await Promise.all(list.filter(s => !busy.includes(s.id)).map(async s => {
    const w = await ask(`http://127.0.0.1:${port}/api/chat/waiting?id=${encodeURIComponent(s.id)}`, {}, true);   // 主服务可能正在单独重启：隔一会儿再问
    if (w === 'down' ? !mainDead : !w || holdsBack(w.items)) busy.push(s.id);   // 主服务没在跑也问不到它在不在等：当在等
  }));
  return busy;
}

// 停对话服务之前，请主服务把各对话在后台等什么当场记一次：平时隔 30 秒才记，刚做完的会被当成没做完、重启后又叫对话去查。没在跑、旧版没有这个接口都不拦
export const keepWaits = ({ port, waitMs = 5000 }) => fetch(`http://127.0.0.1:${port}/api/chat/waiting/keep`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' }, body: '{}', signal: AbortSignal.timeout(waitMs) }).then(r => r.ok, () => false);

// 代码比在跑的服务新没有：只看服务会加载的文件（restart-scope.mjs）
export function stale({ plat, home }) {
  const newest = Math.max(0, ...serverFiles(plat).map(f => { try { return statSync(f).mtimeMs; } catch { return 0; } }));
  for (const s of ['main', 'chat']) {
    const f = path.join(home, 'run', `${s}.started`);
    if (!existsSync(f) || newest > statSync(f).mtimeMs) return true;
  }
  return false;
}

// 命令行里 node 后面那个以 name 结尾的脚本路径：绝对路径且已经不在了才算旧的
export function goneScript(command, name) {
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = new RegExp(`(?:^|\\s)("[^"]*[\\\\/]${esc}"|[^\\s"]*[\\\\/]${esc})(?=\\s|$)`).exec(String(command || ''));
  if (!m) return false;
  const script = m[1].replace(/^"|"$/g, '');
  return path.isAbsolute(script) && !existsSync(script);
}
export async function staleHolders(port, name) {
  const out = [];
  for (const pid of await portPids(port)) if (goneScript(await commandOf(pid), name)) out.push(pid);
  return out;
}

export async function downRunning(plat) {
  const me = process.pid;
  const norm = s => (IS_WIN ? String(s || '').replace(/\\/g, '/').toLowerCase() : String(s || ''));
  const script = norm(path.join(plat, 'bin', 'down.mjs'));
  return (await processRows()).some(r => r.pid !== me && norm(r.cmd).includes(script));
}

// 这条起停命令要不要先挪到对话服务的进程树外面再做：收对话服务会连它底下的 Agent 和 Agent 起的命令一起收
// （Windows 用 taskkill /T 按父子关系整棵收；mac / Linux 按进程组收，有的 Agent 跑命令不另开进程组），
// 在对话里（Agent 跑的命令带 CATBOX_EDIT_ID）调的起停脚本会把自己收掉、死在半路，两个服务都停了没人再起。已经挪出来的（CATBOX_START_OUT）不再挪
export const STOPS_CHAT = new Set(['restart', 'all', 'boot', 'fresh', 'stop', 'down']);
// hosts：要停的那套对话服务是不是本进程的上级（null = 没查，照旧按在对话里算）。停的是别的一套（试用版、测试起的）就不用挪
export function mustLeaveTree({ env = {}, cmd = '', hosts = null }) {
  return !!env.CATBOX_EDIT_ID && !env.CATBOX_START_OUT && STOPS_CHAT.has(cmd) && hosts !== false;
}
// 收这些进程会不会连本进程一起收：本进程的上级链里有它们，或本进程所在进程组的组长在它们底下（中间那层先退了，上级链断了，进程组还在）
export function underAny(rows, pid, targets) {
  const byPid = new Map(rows.map(r => [r.pid, r])), want = new Set(targets);
  for (const from of [pid, byPid.get(pid)?.pgid]) for (let r = byPid.get(from), n = 0; r && n < 64; r = byPid.get(r.ppid), n++) if (want.has(r.ppid)) return true;
  return false;
}

// 起停脚本起的服务不带调用它的那段对话的变量：带着 CATBOX_START_OUT，新服务起的 Agent 再在对话里重启时就不挪出进程树，把自己连同对话服务收掉、谁也不起
// 在 bin/lock.mjs 里面起服务时也不带它拿着的锁（CATBOX_LOCK_HELD）：服务长期在跑，带着的话它下面的脚本以后都不排队
const CALLER_ENV = ['CATBOX_FROM_SHELL', 'CATBOX_START_OUT', 'CATBOX_EDIT_ID', 'CATBOX_EDIT_DIR', 'CATBOX_AGENT', 'CATBOX_LOCK_HELD'];
export function serviceEnv(env = {}) {
  const out = { ...env };
  for (const k of CALLER_ENV) delete out[k];
  return out;
}

// 在对话里调的会停对话服务的命令：记下是哪段对话发起的（运行目录 run/restart-by.json）。对话服务停的时候这一段照样记成被打断，
// 但重新打开时不发「接着做。」，改说已经重启好了：不然它接着跑同一条重启命令，一重启就再被打断，来回不停
export const RESTART_BY = 'restart-by.json';
export const RESTARTED = '对话服务已经按你刚才的命令重启好了，不要再重启。接着做重启前还没做完的事；全部做完了再说一声。';
export function markRestartBy({ runDir, env = {}, cmd = '', now = Date.now() }) {
  if (!env.CATBOX_EDIT_ID || !STOPS_CHAT.has(cmd)) return false;
  try { mkdirSync(runDir, { recursive: true }); writeFileSync(path.join(runDir, RESTART_BY), JSON.stringify({ id: env.CATBOX_EDIT_ID, cmd, at: now })); return true; } catch { return false; }
}
// 对话服务停的时候取走记号：十分钟内记的才算，取了就删
export function takeRestartBy(runDir, now = Date.now()) {
  const f = path.join(runDir, RESTART_BY);
  try {
    const rec = JSON.parse(readFileSync(f, 'utf8'));
    rmSync(f, { force: true });
    return rec?.id && now - Number(rec.at || 0) < 10 * 60e3 ? String(rec.id) : '';
  } catch { return ''; }
}

// 在另一套猫窝（换了端口的）的对话里跑起停命令：Agent 的环境里只有它那一套的地址（CATBOX_API），没指明端口就会按默认端口做，停掉别的那套。
// 是这种情形就回它自己那套的端口；指明了端口的（试用版、测试）、外壳调的不算
export function otherInstance(env, port) {
  if (env.CATBOX_PORT || env.CATBOX_FROM_SHELL === '1') return 0;
  const mine = Number(/:(\d+)\/?$/.exec(env.CATBOX_API || '')?.[1]) || 0;
  return mine && mine !== port ? mine : 0;
}
