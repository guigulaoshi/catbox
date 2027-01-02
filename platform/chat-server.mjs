// CatBox 的对话服务进程：平台的对话服务（platform/term/service.mjs）配上 CatBox 的规矩——
// 编号是项目编号（core/tree.mjs），一段在哪个目录、用哪个 Agent、接哪段去问主服务（/api/talk/resolve），底下新开了一段报给主服务记下。
// 单独一个进程（4501，只听本机）：重启主服务不打断对话。Agent 操作电脑的权限按“谁带起来的”算，所以它要由平常用的那个程序带起来（scripts/start.sh）。
import { isolationEnv } from './lib/agent-isolate.mjs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readFileSync, realpathSync } from 'node:fs';
import { createTerm as createService } from './lib/term/service.mjs';
import { idOk } from './core/tree.mjs';
import { holdsBack } from './lib/start-plan.mjs';
import { defaultChats, homeDir, personalDir } from './lib/places.mjs';
import { assertIsolated, prodDirs, quitWhenGone, quitWithMain } from './lib/isolate.mjs';
import { HISTORY, THEME } from './core/personal.mjs';

// 收闲着的对话之前问主服务：后台还等着东西（后台命令、Monitor、回来时间）的不收，只等别的对话回话的照收；问不到当它在等
export const waitingProbe = main => async id => { try { const r = await fetch(`${main}/api/chat/waiting?id=${encodeURIComponent(id)}`, { signal: AbortSignal.timeout(10000) }); if (!r.ok) return true; return holdsBack((await r.json()).items); } catch { return true; } };

// 界面语言：重启后替用户说的「接着做」照它写
export const uiLang = () => { try { return JSON.parse(readFileSync(path.join(personalDir(), THEME), 'utf8')).lang === 'en' ? 'en' : 'zh'; } catch { return 'zh'; } };

export function createChat({ mainPort = Number(process.env.CATBOX_PORT || 4500), ...opts } = {}) {
  const main = `http://127.0.0.1:${mainPort}`;
  // 主服务说没有（404）才回 null。没答上来、出错的抛出去：对话还在，不能说成「没有这一条」
  const resolve = async id => {
    let r;
    try { r = await fetch(`${main}/api/chat/resolve?id=${encodeURIComponent(id)}`, { signal: AbortSignal.timeout(30000) }); }
    catch (e) { throw Object.assign(new Error(e?.name === 'TimeoutError' ? '主服务一直没答上来' : '主服务没连上'), { status: 503, main: true }); }
    if (r.ok) return r.json();
    if (r.status === 404) return null;
    const j = await r.json().catch(() => null);
    throw Object.assign(new Error(j?.error || `主服务出错了（${r.status}）`), { status: 503, main: true, ...(j?.noAgent ? { noAgent: true, win: !!j.win } : {}) });
  };
  const onNative = (id, agent, native, cwd) => fetch(`${main}/api/chat/native`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' }, body: JSON.stringify({ id, agent, native, cwd }), signal: AbortSignal.timeout(10000) }).catch(() => {});
  const onHandoffDone = (id, agent, native, cwd) => fetch(`${main}/api/chat/native`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' }, body: JSON.stringify({ id, agent, native, cwd, handoffDone: true }), signal: AbortSignal.timeout(10000) }).catch(() => {});
  // 贴进来的图和文件统一存进平台运行目录的 uploads/<项目>/（定期自动清理），不污染项目目录
  // 平台自己的对话档案：记在对话自己目录的 .catbox/history/<YYYY-MM>/；对话已经没了的放个人数据目录的 history/<编号>/（见 lib/agent/archive.mjs）
  // 一段对话因为额度用完停下：马上告诉主服务（core/limits.mjs），不用等它下一回来看
  const onLimit = (id, limit) => fetch(`${main}/api/limits/hit`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' }, body: JSON.stringify({ id, ...limit }), signal: AbortSignal.timeout(10000) }).catch(() => {});
  const stillWaiting = waitingProbe(main);
  // 对话的 uid：没有这段对话是空，问不到抛错
  const uidOf = async id => { const r = await fetch(`${main}/api/chat/uid?id=${encodeURIComponent(id)}`, { signal: AbortSignal.timeout(10000) }); if (!r.ok) throw new Error(`主服务回 ${r.status}`); return String((await r.json()).uid || ''); };
  const locationFor = async id => { try { const r = await fetch(`${main}/api/chat/location?id=${encodeURIComponent(id)}`, { signal: AbortSignal.timeout(1500) }); return r.ok ? await r.json() : null; } catch { return null; } };
  // 按对话的 uid 分文件夹：改名、移动不变，新建同名的不混；问不到的按编号
  const uploadDir = async (_cwd, id) => path.join(homeDir(), 'uploads', String((id && await uidOf(id).catch(() => '')) || id || 'misc').replace(/[^\p{L}\p{N}_.-]+/gu, '_'));
  return createService({ idOk, lang: uiLang, resolve, onNative, onHandoffDone, onLimit, uidOf, uploadDir, uploadsDir: path.join(homeDir(), 'uploads'), stillWaiting, locationFor, archiveDir: path.join(personalDir(), HISTORY), ...opts });
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  // 从图形程序、计划任务里起来时 PATH 不全：补上常见位置（Homebrew、npm 全局、Git 自带的工具……）
  { const { pathKey, withPath } = await import('./lib/os.mjs'); process.env[pathKey()] = withPath(process.env)[pathKey()]; }
  const { killAll, noteSides, reapStale, usePidBook } = await import('./lib/agent/proc.mjs');
  (await import('./lib/stamp.mjs')).stampConsole();
  Object.assign(process.env, isolationEnv(process.env));
  if (process.env.CATBOX_STAGING) assertIsolated({ prod: prodDirs(path.dirname(fileURLToPath(import.meta.url))), home: homeDir(), dataDir: personalDir(), chatsDir: defaultChats() });
  if (process.env.CATBOX_STAGING) quitWhenGone(homeDir());
  const run = path.join(homeDir(), 'run');
  // 已经有一份在跑（两边同时起了）：自己退，不然下面会把它的 Agent 当成上次留下的收掉
  const port = Number(process.env.CATBOX_CHAT_PORT || 4501);
  const taken = await new Promise(r => { const s = net.connect({ host: '127.0.0.1', port }); s.once('connect', () => { s.destroy(); r(true); }); s.once('error', () => r(false)); });
  if (taken) { console.error(`端口 ${port} 已经有对话服务在跑，这一份不起了`); process.exit(1); }
  // 上次意外退出留下的 Agent 进程先收掉；这次起的都记一笔，退出时连子进程一起收
  const pids = path.join(run, 'agent-pids.json');
  const reaped = reapStale(pids);
  if (reaped) console.log(`收掉上次留下的 Agent 进程 ${reaped} 个`);
  usePidBook(pids);
  let chat = null, shuttingDown = false;
  process.on('exit', killAll);
  const bye = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    // 收掉各段时存的最后几句写完再退（最多等 2 秒）
    try { chat?.agents?.shutdown(); await chat?.agents?.flush(); } catch {}
    killAll();
    process.exit(0);
  };
  for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(sig, bye);
  chat = await createChat({ port: Number(process.env.CATBOX_CHAT_PORT || 4501), runtimeDir: run, onQuit: bye });
  console.log(`对话服务：127.0.0.1:${chat.port}`);
  if (process.env.CATBOX_STAGING) quitWithMain(`http://127.0.0.1:${Number(process.env.CATBOX_PORT || 4500)}`, { quit: bye });
  // 上回停的时候正在干活的那几段：告诉主服务挨个打开，打开时自动接着做（主服务可能还没起来，多试一会儿）
  chat.agents?.recoverCrash?.();
  setInterval(() => { if (chat.agents?.busy?.()) void noteSides().catch(() => {}); }, 5000).unref();
  const cut = chat.agents?.pendingInterrupted?.() || [];
  if (cut.length) void (async () => {
    const main = `http://127.0.0.1:${Number(process.env.CATBOX_PORT || 4500)}`;
    for (let i = 0; i < 60; i++) {
      const r = await fetch(`${main}/api/chat/resume`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' }, body: JSON.stringify({ ids: cut }), signal: AbortSignal.timeout(10000) }).catch(() => null);
      if (r?.ok) return;
      await new Promise(res => setTimeout(res, 2000));
    }
  })();
}
