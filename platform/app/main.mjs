// CatBox 的桌面外壳（macOS、Windows 共用这一份，系统差别只在 os-shell.mjs）：一个窗口装着主服务的页面（http://127.0.0.1:4500/）。
// 服务由这个应用带起来、归它管：Agent 操作电脑的权限（辅助功能、屏幕录制）按“谁带起来的”算，算在 CatBox 头上。
// 关窗口只是收起来（Mac 在程序坞，Windows 在托盘）；退出应用就收工（bin/start.mjs down）：对话、Agent、项目服务、临时进程、试用版全部停掉，手机也连不上了。
// 打开应用时先收一遍再全新起（bin/start.mjs boot），所以出了问题退出重开就好。
// 项目可以在这个进程里挂自己的外壳程序（catbox.json 的 app，见下面 makeCtx），开页面做不了的网页（直播间、平台后台）、听麦克风。
// 试用版：CATBOX_PORT 指到试用版的服务，CATBOX_APP_DATA 换一个应用数据目录（和正式版的应用同时开着互不干扰）。
// 程序在哪：打包好的应用读 Resources/repo.json（打包时记下的），直接 electron . 跑的就是上一级目录。
import { app, BaseWindow, BrowserWindow, clipboard, desktopCapturer, dialog, ipcMain, Menu, nativeImage, nativeTheme, Notification, powerMonitor, screen, session, shell, systemPreferences, Tray, WebContentsView, webFrameMain } from 'electron';
import { appendFileSync, existsSync, mkdirSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { hostname } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import net from 'node:net';
import { migrateWebPartition, startWebLogins, WEB_PARTITION } from './web-logins.mjs';
import { startScreenOverlay } from './screen-overlay.mjs';
import { createAutoRetry, failKind } from './retry.mjs';
import { certFingerprint, createHostStore, LOCAL_ID, parsePairInput } from './hosts.mjs';
import { quitLines } from './quit.mjs';
import { frameNav } from './nav-guard.mjs';
import { createLang } from './lang.mjs';
import { attachContextMenu } from './context-menu.mjs';
import { checkAndMarkRunning, createWindowBreaker, isPlannedRestart, markCleanExit, startLogs, tailFile } from './crash-watch.mjs';
import { appToken, makeTray, menuHead, nodeBin, nodeEnv, openExternal as openOut, packed, permissionMenu, resolveRepoDir, retitle, runStart, shellStartsServices, userAgent, windowStyle } from './os-shell.mjs';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
if (process.env.CATBOX_APP_DATA) app.setPath('userData', process.env.CATBOX_APP_DATA);
// 网页里报的浏览器身份和正常的 Chrome 一样：Electron 默认带着应用名和 Electron 两段，平台一看不是正常浏览器（扫码登录完又跳回登录页、说访问太频繁）
app.userAgentFallback = userAgent(process.versions.chrome.split('.')[0]);
const PORT = Number(process.env.CATBOX_PORT || 4500), HOME = `http://127.0.0.1:${PORT}/`, STAGING = PORT !== 4500, HEADLESS = process.env.CATBOX_HEADLESS === '1';
if (HEADLESS) app.dock?.hide();
const lang = createLang({ file: path.join(app.getPath('userData'), 'lang'), locale: () => app.getLocale() }), { t } = lang;
const hostStore = createHostStore({
  file: path.join(app.getPath('userData'), 'hosts.json'),
  localOrigin: HOME.replace(/\/$/, ''),
  localName: hostname().replace(/\.local$/, '') || t('本机', 'This computer'),
});
// 试用版与无头测试固定连本机，不碰用户的远端主机清单
const activeHost = () => ((STAGING || HEADLESS) ? hostStore.list().list[0] : hostStore.active());
const isRemoteMode = () => !activeHost().local;
const FAIL_URL = pathToFileURL(path.join(here, 'remote-fail.html')).href, START_FAIL_URL = pathToFileURL(path.join(here, 'start-fail.html')).href;
const isPage = (page, url) => { const s = String(url || ''); return s === page || s.startsWith(`${page}?`) || s.startsWith(`${page}#`); };
const isStartFail = url => isPage(START_FAIL_URL, url), isFailPage = url => isPage(FAIL_URL, url) || isStartFail(url);
const isActiveOrigin = url => {
  if (!isRemoteMode()) return local(url);
  try { return new URL(url).origin === activeHost().origin; } catch { return false; }
};
const windowTitle = () => {
  const cur = activeHost();
  if (STAGING) return t('CatBox 试用版', 'CatBox (staging)');
  return cur.local ? 'CatBox' : `CatBox · ${cur.name}`;
};
let webLoginsStarted = false;
let screenOverlay = null;
function ensureWebLogins() {
  if (webLoginsStarted) return;
  webLoginsStarted = true;
  startWebLogins({ home: HOME, headless: HEADLESS, log: (what, err) => logTo(app.getPath('userData'), what, err) });
}
function ensureScreenOverlay() {
  if (screenOverlay || HEADLESS) return;
  screenOverlay = startScreenOverlay({ home: HOME, BrowserWindow, screen, headless: HEADLESS, isRemote: isRemoteMode, log: (what, err) => logTo(app.getPath('userData'), what, err) });
}
let pendingTrustOrigin = '', pendingPin = null;
const certPrompts = new Map();
const PACKED = packed(process.resourcesPath);
function repoDir() {
  return resolveRepoDir(process.resourcesPath, PACKED, path.dirname(here));
}
// 起停服务：node bin/start.mjs <命令>，输出记在外壳数据目录的 restart.log
const services = (...args) => runStart({ repo: repoDir(), node: nodeBin(PACKED.node), bundled: !!PACKED.bundled, args, log: path.join(app.getPath('userData'), 'restart.log') });
// 图标（托盘、Windows 窗口）：打包时放进 Resources 的 icon.png；直接 electron . 跑的没有
const ICON = path.join(process.resourcesPath || '', 'icon.png');
const upPort = p => new Promise(resolve => { const s = net.connect({ host: '127.0.0.1', port: p }); const done = ok => { s.destroy(); resolve(ok); }; s.setTimeout(500, () => done(false)); s.once('connect', () => done(true)); s.once('error', () => done(false)); });
const up = () => upPort(PORT);
const CHAT_PORT = Number(process.env.CATBOX_CHAT_PORT || 4501);
const breaker = createWindowBreaker();
// 本机服务起了几次都没起来：停手、窗口里写明报错和日志在哪，等用户点重试；不自己接着起
let startStuck = false;
let restartingUntil = 0, watchTimer = null, watching = false, closeDesk = () => {};
function notifyShell(title, body) {
  try { if (Notification.isSupported()) new Notification({ title, body }).show(); } catch { /* ignore */ }
}
async function reportCrash(payload, waitReadyMs = 20000) {
  if (STAGING || HEADLESS || isRemoteMode()) return;
  const end = Date.now() + waitReadyMs;
  while (!(await up()) && Date.now() < end) await new Promise(r => setTimeout(r, 500));
  if (!(await up())) return;
  await fetch(`${HOME}api/system/crash`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(5000),
  }).catch(() => {});
}
async function startWatchdog() {
  if (STAGING || HEADLESS || watchTimer) return;
  const repo = repoDir();
  const { homeDir } = await import(pathToFileURL(path.join(repo, 'lib', 'home.mjs')).href);
  const runtimeDir = homeDir(repo);
  // 命令行、对话里的重启停掉旧服务后，由外壳来起：权限（辅助功能、屏幕录制）才归 CatBox
  if (shellStartsServices) {
    const { openDesk } = await import(pathToFileURL(path.join(repo, 'lib', 'start-desk.mjs')).href);
    closeDesk = openDesk({ home: runtimeDir, start: () => { if (!quitting) { restartingUntil = Date.now() + 30000; services(''); } } });
  }
  watchTimer = setInterval(async () => {
    if (watching || quitting || isRemoteMode() || Date.now() < restartingUntil || isPlannedRestart(runtimeDir)) return;
    if (booting) return;
    watching = true;
    try {
      if (startStuck) { if (await up()) { startStuck = false; void loadActiveHost(); } return; }
      for (const [p, kind, label, logName] of [
        [PORT, 'main-server', t(`CatBox 主服务 (${PORT})`, `CatBox main server (${PORT})`), 'main.log'],
        [CHAT_PORT, 'chat-server', t(`CatBox 对话服务 (${CHAT_PORT})`, `CatBox chat server (${CHAT_PORT})`), 'chat.log'],
      ]) {
        if (quitting || isRemoteMode() || Date.now() < restartingUntil || isPlannedRestart(runtimeDir)) break;
        if (await upPort(p)) { breaker.revive(kind); continue; }
        // 复查一次，避开瞬间抖动或刚发起的计划内重启
        await new Promise(r => setTimeout(r, 1500));
        if (quitting || isRemoteMode() || Date.now() < restartingUntil || isPlannedRestart(runtimeDir) || await upPort(p)) continue;
        const hit = breaker.hit(kind);
        if (hit.repeated) continue;
        const logFile = path.join(runtimeDir, 'logs', logName);
        const tail = tailFile(logFile, 1500);
        if (hit.shouldRestart) {
          logTo(app.getPath('userData'), `${label} 异常中断（10 分钟内第 ${hit.count} 次），自动拉起`);
          try { services(''); } catch { /* ignore */ }
          void reportCrash({ kind, label, detail: t(`端口 ${p} 意外中断`, `Port ${p} stopped unexpectedly`), restarted: true, logTail: tail, logFile });
          break; // 起停脚本会检查两项服务，一轮只叫一次
        } else {
          logTo(app.getPath('userData'), `${label} 连续异常中断 ${hit.count} 次，已熔断停止自动拉起`);
          notifyShell(t(`${label} 已熔断`, `CatBox service on port ${p} keeps crashing`), t(`10 分钟内连续异常退出 ${hit.count} 次，已停止自动拉起`, `It crashed ${hit.count} times in 10 minutes. Automatic restarts are off.`));
          void reportCrash({ kind, label, detail: t(`端口 ${p} 连续意外中断，已停止自动拉起`, `Port ${p} kept stopping unexpectedly. Automatic restarts are off`), restarted: false, logTail: tail, logFile }, 3000);
        }
      }
    } finally { watching = false; }
  }, 15000);
  watchTimer.unref?.();
}
function startAppWatchdog() {
  if (STAGING || HEADLESS) return;
  try {
    const script = path.join(repoDir(), 'bin', 'app-watchdog.mjs');
    if (!existsSync(script)) return;
    const m = /^(.+?\.app)\/Contents\/MacOS\//.exec(process.execPath);
    const launchPath = m ? m[1] : process.execPath;
    const node = nodeBin(PACKED.node);
    spawn(node, [script, '--pid', String(process.pid), '--user-data', app.getPath('userData'), '--launch', launchPath], {
      detached: true, stdio: 'ignore', windowsHide: true, env: nodeEnv({ node, bundled: !!PACKED.bundled }),
    }).unref();
  } catch { /* 守护起不来不影响主外壳运行 */ }
}
function stopWatchdog() {
  if (watchTimer) { clearInterval(watchTimer); watchTimer = null; }
  closeDesk();
  if (!STAGING && !HEADLESS) markCleanExit(app.getPath('userData'));
}
let startedAt = 0;
// fresh：打开应用时的那一次，先收掉上回留下的全部再起；之后页面连不上再叫的只补起没在跑的。输出记在外壳数据目录的 restart.log
// booting：打开时那一次收完、起好之前，窗口停在「正在启动」，不去连上回留下、马上要收掉的旧服务
let opened = false, booting = null;
function startServices() {
  if (Date.now() - startedAt < 10000) return;
  startedAt = Date.now();
  const mode = !opened && !STAGING && !HEADLESS ? 'boot' : '';
  opened = true;
  try {
    const child = services(mode);
    if (mode) booting = new Promise(resolve => { child.once('exit', resolve); child.once('error', resolve); setTimeout(resolve, 60000).unref?.(); }).finally(() => { booting = null; });
  } catch { /* 页面会停在“正在启动” */ }
}
// 退出前问主服务还有什么在进行；问不到（服务已经没了）就直接退
let asking = false;
async function quitAsk() {
  if (asking) return false;
  asking = true;
  try {
    const j = await fetch(`${HOME}api/procs/quit`, { signal: AbortSignal.timeout(3000) }).then(r => (r.ok ? r.json() : null)).catch(() => null);
    const lines = quitLines(j, t);
    if (!lines.length) return true;
    const { response } = await dialog.showMessageBox(win || undefined, { type: 'warning', buttons: [t('退出', 'Quit'), t('取消', 'Cancel')], defaultId: 1, cancelId: 1, message: t('还有事在进行，退出 CatBox 会全部停掉', 'Things are still running. Quitting CatBox stops all of them.'), detail: lines.join('\n') });
    return response === 0;
  } finally { asking = false; }
}
// 退出：收工，全部停掉
function stopServices() {
  if (STAGING || HEADLESS) return;
  try { services('down'); } catch { /* 下次打开时 boot 会补收 */ }
}
// 让服务换上新代码（start.mjs fresh：代码比在跑的新才重启，等对话都空下来）；all --wait 是不管新旧都重启
function restartServices(mode = 'fresh') {
  if (STAGING || HEADLESS) return;
  restartingUntil = Date.now() + 120000;
  try { services(mode, '--wait'); } catch { /* 下次打开再试 */ }
}
const local = url => { try { const u = new URL(url); return u.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(u.hostname); } catch { return false; } };
const openExternal = url => openOut(url, shell);
const waiting = () => `data:text/html;charset=utf-8,${encodeURIComponent('<!doctype html><meta charset="utf-8"><body style="margin:0;height:100vh;display:grid;place-items:center;font:15px -apple-system;color:#7b7f8c;background:Canvas;color-scheme:light dark;-webkit-app-region:drag">' + t('正在启动', 'Starting…') + '</body>')}`;

// —— 窗口：最上面是 CatBox 的页面（外壳），项目的外壳程序开的网页（直播间、平台后台）要露出来时盖在页面上，不露时垫在页面底下照常运行 ——
// 不用 setVisible 藏：藏了的网页当自己没人看，直播间会停读评论、后台截不了图。所以是 BaseWindow 加一个装页面的视图，别的视图可以垫在它下面
let win = null, page = null, quitting = false, tray = null;
// 垫在 CatBox 页面底下的子视图（位置在 page 前面）不能抢走键盘焦点；记下用户最后一次自己点过、敲过的可见视图
const USER_INPUT = new Set(['mouseDown', 'keyDown', 'rawKeyDown', 'gestureTap', 'touchStart']);
let lastUserWc = null;
function behindPage(wc) {
  if (!win || !page || !wc || wc === page.webContents) return false;
  const kids = win.contentView.children, p = kids.indexOf(page), i = kids.findIndex(v => v.webContents === wc);
  return i >= 0 && p >= 0 && i < p;
}
function focusTarget() {
  if (lastUserWc && !lastUserWc.isDestroyed() && !behindPage(lastUserWc)) return lastUserWc;
  return page && !page.webContents.isDestroyed() ? page.webContents : null;
}
function reclaimFocus() {
  if (HEADLESS || !win || !page || page.webContents.isDestroyed()) return;
  const kids = win.contentView.children, p = kids.indexOf(page);
  if (p < 0) return;
  if (kids.slice(0, p).some(v => v.webContents && !v.webContents.isDestroyed() && v.webContents.isFocused())) focusTarget()?.focus();
}
const bg = () => (nativeTheme.shouldUseDarkColors ? '#16171c' : '#f6f4ef');
const hideLocalFrames = () => {
  if (!frameInfo.size) return;
  frameInfo.clear();
  for (const fn of frameFns) { try { fn(frameInfo); } catch { /* 忽略 */ } }
};
const failUrlFor = (h, why = '') => `${FAIL_URL}?${new URLSearchParams({ name: h?.name || '', url: h?.origin || '', why: String(why || ''), lang: lang.cur })}`;
// 连不上远端那一页的自动重试（retry.mjs）：载出来了、切回本机就停
const autoRetry = createAutoRetry({ reload: () => loadActiveHost() });
let navSeq = 0;
async function loadActiveHost({ pairPath = '', digits = '' } = {}) {
  const seq = ++navSeq;
  const cur = activeHost();
  if (win && !win.isDestroyed()) win.setTitle(windowTitle());
  setMenu();
  const wc = page?.webContents;
  if (!wc || wc.isDestroyed()) return;
  autoRetry.pause();
  if (cur.local) {
    autoRetry.stop();
    pendingTrustOrigin = '';
    pendingPin = null;
    ensureWebLogins();
    if (booting || !(await up())) {
      await wc.loadURL(waiting()).catch(() => {});
      if (booting) await booting;
      // 每 10 秒叫一次，30 秒里最多三次
      for (let i = 0; i < 150 && win && seq === navSeq && !(await up()); i++) {
        startServices();
        await new Promise(r => setTimeout(r, 200));
      }
      if (win && seq === navSeq && !(await up())) { await showStartFail(wc); return; }
    }
    startStuck = false;
    if (win && !wc.isDestroyed() && seq === navSeq) await wc.loadURL(HOME).catch(() => {});
    return;
  }
  hideLocalFrames();
  pendingTrustOrigin = cur.origin;
  pendingPin = digits ? { origin: cur.origin, digits } : null;
  await wc.loadURL(`${cur.origin}${pairPath || '/'}`).catch(() => {});
}
// 起不来的报错：主服务日志和起停输出的最后一段，哪份新用哪份在前
async function startFailInfo() {
  const files = [path.join(app.getPath('userData'), 'restart.log')];
  try {
    const repo = repoDir(), { homeDir } = await import(pathToFileURL(path.join(repo, 'lib', 'home.mjs')).href), logs = path.join(homeDir(repo), 'logs');
    files.push(path.join(logs, 'main.log'), path.join(logs, 'main.err.log'));
  } catch { /* 程序目录都读不到：只给起停输出 */ }
  return startLogs(files);
}
// 能直接发给命令行 Agent 的求助话（lib/rescue.mjs）；程序目录读不到就不给
async function startHelp(detail) {
  try {
    const repo = repoDir(), load = f => import(pathToFileURL(path.join(repo, 'lib', f)).href), [{ rescueText }, { homeDir }] = await Promise.all([load('rescue.mjs'), load('home.mjs')]);
    return rescueText({ problem: lang.cur === 'en' ? 'the services do not start' : '服务没起来', detail, root: path.dirname(repo), home: homeDir(repo) }, lang.cur === 'en' ? 'en' : 'zh');
  } catch { return ''; }
}
async function showStartFail(wc) {
  startStuck = true;
  const { log, text } = await startFailInfo(), help = await startHelp(text);
  logTo(app.getPath('userData'), '本机服务起了几次都没起来，停止自动重试');
  if (!wc.isDestroyed()) await wc.loadURL(`${START_FAIL_URL}?${new URLSearchParams({ log, err: text, help, lang: lang.cur })}`).catch(() => {});
}
// 本机服务停着时页面载不出来：回到「正在启动」等服务回来再载；一次只跑一份，这期间又没载成就再来一轮
let healing = false, failed = false;
async function healLocal() {
  failed = true;
  if (healing) return;
  healing = true;
  try {
    while (failed && !startStuck && !quitting && win && !isRemoteMode()) {
      failed = false;
      await new Promise(r => setTimeout(r, 300));
      await loadActiveHost();
    }
  } finally { healing = false; }
}
async function open() {
  if (win) { if (!HEADLESS) { win.show(); win.focus(); } return; }
  win = new BaseWindow({ width: 1440, height: 920, minWidth: 380, minHeight: 480, show: !HEADLESS, title: windowTitle(), ...windowStyle(ICON, nativeTheme.shouldUseDarkColors), backgroundColor: bg() });
  // 页面和它里面每一层框都跑预加载（nodeIntegrationInSubFrames）：右栏的项目页面经它跟项目的外壳程序说话
  page = new WebContentsView({ webPreferences: { contextIsolation: true, sandbox: true, backgroundThrottling: false, nodeIntegrationInSubFrames: true, preload: path.join(here, 'preload.cjs') } });
  page.setBackgroundColor(bg());
  win.contentView.addChildView(page);
  const fit = () => { const { width, height } = win.getContentBounds(); page.setBounds({ x: 0, y: 0, width, height }); };
  fit();
  win.on('resize', fit);
  win.on('focus', reclaimFocus);
  // 关窗口只是收起来（项目的外壳程序开的网页都还在，直播间照常读评论）；退出应用才真关
  win.on('close', e => {
    if (quitting) return;
    e.preventDefault();
    if (win.isFullScreen()) { win.once('leave-full-screen', () => win?.hide()); win.setFullScreen(false); } else win.hide();
    tray?.hidden();
  });
  win.on('closed', () => { win = null; page = null; });
  const wc = page.webContents;
  // 页面认得自己在应用里（Mac 给红绿灯让位置、顶上能拖窗口；有系统标题栏的不用）
  wc.setUserAgent(`${wc.getUserAgent()} ${appToken}`);
  // 右键：图片能复制、存到本地，选中的字能复制，输入框能剪切粘贴（右栏各页的 iframe 也算）
  attachContextMenu(wc, { Menu, clipboard });
  // 外面的网址交给外部 Google Chrome 打开；窗口里只留当前主机（本机或已配对远端）的页面与断线兜底页
  wc.setWindowOpenHandler(({ url }) => { openExternal(url); return { action: 'deny' }; });
  wc.on('will-navigate', (e, url) => {
    if (!isActiveOrigin(url) && !isFailPage(url) && url !== waiting()) {
      e.preventDefault();
      openExternal(url);
    }
  });
  // 哪个框里要去别的地址：点开的外站交给系统浏览器，页面自己嵌的照常载入（nav-guard.mjs）
  const guard = redirect => e => {
    const url = e.url || '', act = frameNav({ url, from: e.frame?.url || '', main: e.isMainFrame, origin: activeHost().origin, inside: isActiveOrigin, redirect });
    if (act === 'allow') return;
    e.preventDefault();
    if (act === 'external') openExternal(url);
  };
  wc.on('will-frame-navigate', guard(false));
  wc.on('will-redirect', guard(true));
  wc.on('did-fail-load', (_, errorCode, errorDescription, validatedURL, isMainFrame) => {
    if (!isMainFrame || errorCode === -3 || isFailPage(validatedURL)) return;
    if (!isRemoteMode()) { if (validatedURL.startsWith(HOME)) void healLocal(); return; }
    const h = activeHost(), why = failKind(errorDescription);
    logTo(app.getPath('userData'), `连不上远端 ${h.origin}：${errorDescription || ''}（${errorCode}）`);
    if (why === 'cert') autoRetry.stop(); else autoRetry.fail(h.origin);
    void wc.loadURL(failUrlFor(h, why)).catch(() => {});
  });
  // 页面真载出来了（错误页不算）：停掉自动重试
  wc.on('did-navigate', (_, url) => { if (!isFailPage(url) && url !== waiting()) autoRetry.stop(); });
  win.on('focus', () => void autoRetry.wake());
  wc.on('render-process-gone', (_, d) => {
    const hit = breaker.hit('renderer');
    if (hit.repeated) return;
    const detail = t(`${d?.reason || 'unknown'}，code=${d?.exitCode ?? ''}`, `${d?.reason || 'unknown'}, code=${d?.exitCode ?? ''}`);
    const logFile = path.join(app.getPath('userData'), 'app.log');
    logTo(app.getPath('userData'), `渲染进程异常退出（${detail}；10 分钟内第 ${hit.count} 次）`);
    if (hit.shouldRestart) {
      setTimeout(() => { if (!wc.isDestroyed()) wc.reload(); }, 300);
    } else {
      logTo(app.getPath('userData'), `渲染进程连续异常退出 ${hit.count} 次，已熔断停止自动重载`);
      notifyShell(t('CatBox 页面已熔断', 'The CatBox page keeps crashing'), t(`10 分钟内渲染进程连续崩溃 ${hit.count} 次，已停止自动刷新`, `It crashed ${hit.count} times in 10 minutes. Automatic reloads are off.`));
    }
    void reportCrash({ kind: 'renderer', label: t('CatBox 渲染进程', 'CatBox renderer'), detail, code: d?.exitCode ?? null, restarted: hit.shouldRestart, logTail: tailFile(logFile, 1500), logFile });
  });
  // 嵌在右栏的本机页面，有的不看 prefers-color-scheme，认的是 <html data-mode="dark"> 和 window.catboxTone（Cupcat那些页面）：载完和换皮肤时照平台的深浅告诉它们
  const toneJs = () => { const m = nativeTheme.shouldUseDarkColors ? 'dark' : 'light'; return `(m => { try { const r = document.documentElement; if (m === 'dark') r.dataset.mode = 'dark'; else delete r.dataset.mode; window.__catboxTone = m; window.catboxTone?.(m); } catch {} })(${JSON.stringify(m)})`; };
  const tone = f => { if (f && !f.isDestroyed?.() && f !== wc.mainFrame && !isRemoteMode() && local(f.url) && !f.url.startsWith(HOME)) f.executeJavaScript(toneJs()).catch(() => {}); };
  wc.on('did-frame-finish-load', (e, isMain, pid, rid) => { if (!isMain) tone(webFrameMain.fromId(pid, rid)); });
  const retone = () => { if (win) { win.setBackgroundColor(bg()); page.setBackgroundColor(bg()); retitle(win, nativeTheme.shouldUseDarkColors); } if (page && !wc.isDestroyed()) for (const f of wc.mainFrame.framesInSubtree) tone(f); };
  nativeTheme.on('updated', retone);
  win.on('closed', () => nativeTheme.off('updated', retone));
  // 全屏时没有红绿灯，页面顶上不用让位置：进出全屏、页面载完时告诉它
  const full = () => { if (win && !wc.isDestroyed()) wc.executeJavaScript(`window.catboxFull?.(${win.isFullScreen()})`).catch(() => {}); };
  win.on('enter-full-screen', full);
  win.on('leave-full-screen', full);
  // 页面（重新）载入完：本机时看看有没有新挂上外壳程序的项目；远端配对带了 6 位码时自动提交一次
  wc.on('did-finish-load', () => {
    full();
    const curUrl = wc.getURL();
    if (!isFailPage(curUrl)) breaker.revive('renderer');
    if (isActiveOrigin(curUrl)) void wc.executeJavaScript('document.documentElement.lang').then(tag => { if (lang.set(String(tag || ''))) relabel(); }).catch(() => {});
    if (!isRemoteMode() && curUrl.startsWith(HOME)) void loadApps();
    if (pendingPin && curUrl.startsWith(pendingPin.origin)) {
      const digits = pendingPin.digits;
      pendingPin = null;
      void wc.executeJavaScript(`(async d => {
        if (!document.getElementById('pin')) return;
        const r = await fetch('/api/devices/pin', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' }, body: JSON.stringify({ pin: d }) }).catch(() => null);
        const j = r ? await r.json().catch(() => ({})) : {};
        if (r?.ok && j.ok) location.replace(j.to || '/');
        else { const err = document.getElementById('err'); const msg = j.error || '配对码不对或过期了'; if (err) err.textContent = typeof window.t === 'function' ? window.t(msg) : msg; }
      })(${JSON.stringify(digits)})`).catch(() => {});
    }
  });
  await loadActiveHost();
}

// —— 项目的外壳程序：catbox.json 写了 app 的项目，它那个 .mjs 在这个进程里跑，导出 setup(ctx)，一次运行只装一次 ——
// ctx 给它：
//   win、root（窗口的内容视图，它开的视图往这里放：addChildView(v) 盖在最上面，addChildView(v, 0) 垫在页面底下照常运行）、page（装 CatBox 页面的视图）
//   bridge(名字, match(地址), on(消息, 框))：右栏里地址合 match 的页面多一个 window.webkit.messageHandlers.<名字>.postMessage，发来的交给 on
//   hostOf(框)：这个框在右栏哪个页签的框里（cb:<项目>|<页签>）；frame(名字)：那个框在窗口里的位置 { x, y, w, h, clip, on }；onFrames(fn)：框挪了、藏了、露了
//   subframes()：右栏里所有的框（executeJavaScript 用）；go(项目, 页签)：把人带到那个项目的那个页签；tree()：项目树
//   menu(子菜单)：在菜单栏加一个；dataDir：它自己的数据目录（应用数据目录 chats/<对话编号>）；log(什么, 错)：写进 dataDir/app.log
//   webPartition：平台共享的网页登录空间（B站、抖音…都登在这里，平台「设置 › 连接」统一管），开平台后台的视图用它
const frameInfo = new Map(), frameFns = [], bridges = [], menus = [], loaded = new Set();
const hostOf = f => { let x = f; while (x?.parent && x.parent.parent) x = x.parent; return x?.parent && x.name?.startsWith('cb:') ? x.name : ''; };
const fromPage = e => page && e.sender === page.webContents;
function logTo(dir, what, err) {
  const why = err == null ? '' : (err.stack || err.message || String(err));
  console.error(`[CatBox] ${what}${why ? `：${why}` : ''}`);
  try { mkdirSync(dir, { recursive: true }); appendFileSync(path.join(dir, 'app.log'), `${new Date().toISOString()} ${what}${why ? `：${why}` : ''}\n`); } catch { /* 只剩 stderr */ }
}
// 菜单里的刷新、缩放、开发者工具对着 CatBox 的页面（窗口是 BaseWindow，自己没有网页，系统自带的那几项找不到对象）
const onPage = fn => { const w = page?.webContents; if (w && !w.isDestroyed()) fn(w); };
// 界面语言换了：菜单、托盘、窗口标题跟着换字
function relabel() { setMenu(); tray?.relabel?.(); if (win && !win.isDestroyed()) win.setTitle(windowTitle()); }
function setMenu() {
  const permMenu = permissionMenu({ t, shell, systemPreferences, desktopCapturer });
  const { current, list } = hostStore.list();
  const hostMenu = (STAGING || HEADLESS) ? [] : [{
    label: t('电脑', 'Computers'),
    submenu: [
      ...list.map(h => ({
        label: h.local ? t(`${h.name}（本机）`, `${h.name} (this computer)`) : h.name,
        type: 'radio',
        checked: h.id === current,
        click: () => { if (h.id !== activeHost().id) { hostStore.use(h.id); void loadActiveHost(); } },
      })),
      { type: 'separator' },
      { label: t('管理与连接远端电脑…', 'Manage and Connect Computers…'), click: () => onPage(w => { void w.executeJavaScript('window.catboxOpenConn?.()').catch(() => {}); }) },
    ],
  }];
  Menu.setApplicationMenu(Menu.buildFromTemplate([...menuHead(() => app.quit(), t), { role: 'editMenu' }, { label: t('显示', 'View'), submenu: [{ label: t('刷新', 'Reload'), accelerator: 'CmdOrCtrl+R', click: () => onPage(w => w.reload()) }, { role: 'togglefullscreen', label: t('全屏', 'Toggle Full Screen') }, { type: 'separator' }, { label: t('实际大小', 'Actual Size'), accelerator: 'CmdOrCtrl+0', click: () => onPage(w => w.setZoomLevel(0)) }, { label: t('放大', 'Zoom In'), accelerator: 'CmdOrCtrl+Plus', click: () => onPage(w => w.setZoomLevel(w.getZoomLevel() + 0.5)) }, { label: t('缩小', 'Zoom Out'), accelerator: 'CmdOrCtrl+-', click: () => onPage(w => w.setZoomLevel(w.getZoomLevel() - 0.5)) }, { type: 'separator' }, ...permMenu, ...(!isRemoteMode() ? [{ label: t('重启服务（等对话空下来）', 'Restart Services (when chats are idle)'), click: () => restartServices('all') }] : []), { label: t('开发者工具', 'Developer Tools'), accelerator: 'Alt+CmdOrCtrl+I', click: () => onPage(w => w.toggleDevTools()) }] }, ...hostMenu, ...menus, { role: 'windowMenu' }]));
}
function makeCtx(node) {
  const dataDir = path.join(app.getPath('userData'), 'chats', node.id);
  return {
    id: node.id, dir: node.dir, home: HOME, dataDir, webPartition: WEB_PARTITION,
    get win() { return win; }, get root() { return win?.contentView; }, get page() { return page; },
    bridge: (name, match, on) => { bridges.push({ name, match, on }); },
    hostOf, frame: name => frameInfo.get(name) || null, onFrames: fn => { frameFns.push(fn); },
    subframes: () => (page && !page.webContents.isDestroyed() ? page.webContents.mainFrame.framesInSubtree.filter(f => f.parent) : []),
    go: (id, tab) => page?.webContents.executeJavaScript(`window.catboxGo?.(${JSON.stringify(String(id))}, ${JSON.stringify(String(tab || ''))})`).catch(() => false),
    tree: () => fetch(`${HOME}api/tree`, { signal: AbortSignal.timeout(5000) }).then(r => r.json()).then(j => j.nodes || []).catch(() => []),
    menu: m => { menus.push(m); setMenu(); },
    log: (what, err) => logTo(dataDir, what, err),
  };
}
async function loadApps() {
  const nodes = await fetch(`${HOME}api/tree`, { signal: AbortSignal.timeout(5000) }).then(r => r.json()).then(j => j.nodes || []).catch(() => []);
  for (const n of nodes) {
    if (!n.app || loaded.has(n.app) || !existsSync(n.app)) continue;
    loaded.add(n.app);
    try { await (await import(pathToFileURL(n.app).href)).setup?.(makeCtx(n)); } catch (e) { logTo(path.join(app.getPath('userData'), 'chats', n.id), `外壳程序 ${n.app} 装不上`, e); }
  }
}

const quitForUpdate = process.argv.includes('--quit-for-update');
if (!app.requestSingleInstanceLock({ quitForUpdate }) || quitForUpdate) app.quit();
else {
  migrateWebPartition(app.getPath('userData'));
  let quitOk = false, stopLocalOnQuit = false;
  process.on('uncaughtException', err => logTo(app.getPath('userData'), '主进程未捕获异常', err));
  process.on('unhandledRejection', err => logTo(app.getPath('userData'), '主进程未处理 Promise 拒绝', err));
  app.on('child-process-gone', (_, d) => {
    const detail = t(`${d?.type || ''} ${d?.name || ''}：${d?.reason || 'unknown'}，code=${d?.exitCode ?? ''}`, `${d?.type || ''} ${d?.name || ''}: ${d?.reason || 'unknown'}, code=${d?.exitCode ?? ''}`);
    const logFile = path.join(app.getPath('userData'), 'app.log');
    logTo(app.getPath('userData'), `子进程异常退出（${detail}）`);
    if (d?.reason !== 'clean-exit' && !quitting) {
      void reportCrash({ kind: `child:${d?.type || 'utility'}`, label: t(`CatBox 子进程（${d?.name || d?.type || 'utility'}）`, `CatBox child process (${d?.name || d?.type || 'utility'})`), detail, code: d?.exitCode ?? null, restarted: true, logTail: tailFile(logFile, 1500), logFile });
    }
  });
  app.on('second-instance', (_event, _argv, _cwd, data) => {
    if (data?.quitForUpdate !== true) { void open(); return; }
    quitOk = true;
    stopLocalOnQuit = false;
    app.quit();
  });
  app.on('web-contents-created', (_, wc) => {
    wc.on('input-event', (__, e) => { if (USER_INPUT.has(e.type) && !behindPage(wc)) lastUserWc = wc; });
    wc.on('focus', () => {
      if (!behindPage(wc)) return;
      const target = focusTarget();
      if (target && target !== wc) target.focus();
    });
  });
  // 局域网远端直连的自签证书（TOFU）：已记指纹直接放行；首次连接弹窗核对 SHA-256 指纹，用户信任后持久化
  app.on('certificate-error', (e, wc, url, _err, cert, cb) => {
    let origin = '', host = '';
    try { const u = new URL(url); origin = u.origin; host = u.host; } catch { return cb(false); }
    const fp = certFingerprint(cert?.data || '');
    if (!fp) return cb(false);
    if (hostStore.trusts(origin, fp)) { e.preventDefault(); cb(true); return; }
    if (origin !== pendingTrustOrigin && origin !== activeHost().origin) return cb(false);
    e.preventDefault();
    const key = `${origin}|${fp}`;
    let p = certPrompts.get(key);
    if (!p) {
      const savedPin = hostStore.byOrigin(origin)?.pin || '';
      const changed = !!(savedPin && savedPin !== fp);
      p = dialog.showMessageBox(win || undefined, {
        type: changed ? 'warning' : 'question',
        buttons: [changed ? t('仍要信任新证书', 'Trust New Certificate Anyway') : t('信任并继续', 'Trust and Continue'), t('取消', 'Cancel')],
        defaultId: changed ? 1 : 0,
        cancelId: 1,
        message: changed ? t(`「${host}」的证书指纹变了！`, `The certificate fingerprint for “${host}” has changed!`) : t(`信任「${host}」的自签证书？`, `Trust the self-signed certificate for “${host}”?`),
        detail: changed
          ? t(`与之前保存的指纹不一致，可能是网络异常或对方重装了证书，请核实后再继续：\n之前：${savedPin}\n现在：${fp}`, `It doesn't match the saved fingerprint. The network may be compromised, or that computer reinstalled its certificate. Check before you continue:\nBefore: ${savedPin}\nNow: ${fp}`)
          : t(`局域网直连使用自签证书，确认是自己的电脑后再信任：\nSHA-256: ${fp}`, `Direct connections on your network use a self-signed certificate. Trust it only if this is your own computer:\nSHA-256: ${fp}`),
      }).then(({ response }) => {
        if (response === 0) { hostStore.setPin(origin, fp); return true; }
        return false;
      }).finally(() => certPrompts.delete(key));
      certPrompts.set(key, p);
    }
    void p.then(ok => cb(ok));
  });
  app.whenReady().then(() => {
    if (HEADLESS) app.dock?.hide();
    // 试用版：程序坞图标上挂「试用」，和正式版分得开
    if (STAGING && !HEADLESS) app.dock?.setBadge(t('试用', 'Test'));
    const trustedHostPage = e => fromPage(e) && (isActiveOrigin(e.senderFrame?.url || '') || isFailPage(e.senderFrame?.url || ''));
    // 多主机管理 IPC（仅主窗口受信任的当前主机页或断线兜底页可调）
    ipcMain.handle('catbox:hosts-list', e => (trustedHostPage(e) ? hostStore.list() : null));
    ipcMain.handle('catbox:hosts-use', (e, id) => {
      if (!trustedHostPage(e) || STAGING || HEADLESS) return { ok: false };
      const next = hostStore.use(String(id || LOCAL_ID));
      void loadActiveHost();
      return { ok: true, host: next };
    });
    ipcMain.handle('catbox:hosts-add', (e, payload) => {
      if (!trustedHostPage(e) || STAGING || HEADLESS) return { error: '当前模式不支持添加远端电脑' };
      const parsed = parsePairInput(payload?.url || '', payload?.pin || '');
      if (parsed.error) return { error: parsed.error };
      if (parsed.origin === HOME.replace(/\/$/, '')) return { error: '这是本机地址，无需重复添加' };
      const rec = hostStore.add({ origin: parsed.origin, name: String(payload?.name || '').trim() });
      void loadActiveHost({ pairPath: parsed.pairPath, digits: parsed.digits });
      return { ok: true, host: rec };
    });
    ipcMain.handle('catbox:hosts-remove', (e, id) => {
      if (!trustedHostPage(e) || STAGING || HEADLESS) return { ok: false };
      const wasActive = activeHost().id === id;
      const res = hostStore.remove(String(id || ''));
      setMenu();
      if (res.removed && wasActive) void loadActiveHost();
      return { ok: res.removed, ...hostStore.list() };
    });
    ipcMain.on('catbox:hosts-name', (e, name) => {
      if (!trustedHostPage(e)) return;
      if (hostStore.rename(activeHost().id, String(name || ''))) {
        if (win && !win.isDestroyed()) win.setTitle(windowTitle());
        setMenu();
      }
    });
    ipcMain.handle('catbox:hosts-retry', async e => {
      if (!trustedHostPage(e)) return { ok: false };
      autoRetry.stop();
      await loadActiveHost();
      return { ok: true };
    });
    // 连不上页说网络回来了、电脑睡醒：马上探一次
    ipcMain.on('catbox:hosts-wake', e => { if (trustedHostPage(e)) void autoRetry.wake(); });
    powerMonitor.on('resume', () => void autoRetry.wake());
    // 起不来那一页：在访达、资源管理器里找到日志。只开平台自己那几份，不收页面给的路径
    ipcMain.handle('catbox:start-log', async e => { if (!fromPage(e) || !isStartFail(e.senderFrame?.url || '')) return { ok: false }; const { log } = await startFailInfo(); if (log) shell.showItemInFolder(log); return { ok: !!log }; });
    // 页面要选目录：系统的选文件夹对话框，能新建文件夹；只答本机模式下的本机页面
    // 设置里的「重启猫窝」（页面上已经问过了）：本机服务在跑就停掉（绝不碰远端），退出后自己再打开，打开时照常全新起一套
    ipcMain.handle('catbox:relaunch', async e => {
      if (!trustedHostPage(e) || STAGING || HEADLESS) return { ok: false };
      stopLocalOnQuit = await up();
      quitOk = true;
      app.relaunch();
      app.quit();
      return { ok: true };
    });
    ipcMain.handle('catbox:pick-dir', async (e, start) => {
      if (isRemoteMode() || !local(e.senderFrame?.url || '')) return '';
      const r = await dialog.showOpenDialog(win, { defaultPath: start || app.getPath('home'), properties: ['openDirectory', 'createDirectory'], buttonLabel: t('选这个', 'Choose') });
      return r.canceled ? '' : r.filePaths[0] || '';
    });
    // 页面切皮肤：整个窗口跟着切，嵌在里面的项目界面看到的 prefers-color-scheme 也一样
    ipcMain.handle('catbox:theme', (e, mode) => {
      if (!isActiveOrigin(e.senderFrame?.url || '')) return;
      nativeTheme.themeSource = ['light', 'dark'].includes(mode) ? mode : 'system';
    });
    // 麦克风、剪贴板这些给当前受信任的主机（本机或已配对远端）
    // 项目界面是本机各个服务的页面，有的说了不许被别的页面嵌（frame-ancestors、X-Frame-Options）：只对本机地址拿掉这两样，好嵌进右栏
    session.defaultSession.webRequest.onHeadersReceived({ urls: ['http://*/*'] }, (d, done) => {
      if (isRemoteMode() || !local(d.url) || d.resourceType !== 'subFrame') return done({});
      const h = {};
      for (const [k, v] of Object.entries(d.responseHeaders || {})) {
        if (/^x-frame-options$/i.test(k)) continue;
        h[k] = /^content-security-policy$/i.test(k) ? v.map(x => x.split(';').filter(p => !/^\s*frame-ancestors\b/i.test(p)).join(';')) : v;
      }
      done({ responseHeaders: h });
    });
    session.defaultSession.setPermissionRequestHandler((wc, permission, done, details) => {
      const u = details.requestingUrl || wc.getURL();
      done(isActiveOrigin(u) || (permission === 'clipboard-sanitized-write' && isStartFail(u)));
    });
    // 右栏的框挪了、藏了、露了（外壳页面报的）：交给各个外壳程序（仅本机模式）
    ipcMain.on('catbox:frames', (e, list) => {
      if (isRemoteMode() || !fromPage(e) || e.senderFrame?.parent || !Array.isArray(list)) return;
      frameInfo.clear();
      for (const f of list) if (typeof f?.name === 'string') frameInfo.set(f.name, f);
      for (const fn of frameFns) { try { fn(frameInfo); } catch (err) { logTo(app.getPath('userData'), '外壳程序处理框的位置出错', err); } }
      reclaimFocus();
    });
    // 右栏里的页面一开就来问：它能用哪几个通道（外壳程序登记的、地址对得上的）、现在深色还是浅色
    ipcMain.on('catbox:bridge-names', e => {
      const f = e.senderFrame, url = f?.url || '';
      const ok = !isRemoteMode() && fromPage(e) && f?.parent && local(url) && !url.startsWith(HOME) && hostOf(f);
      e.returnValue = { names: ok ? [...new Set(bridges.filter(b => { try { return b.match(url); } catch { return false; } }).map(b => b.name))] : [], tone: nativeTheme.shouldUseDarkColors ? 'dark' : 'light' };
    });
    ipcMain.on('catbox:bridge', (e, name, message) => {
      const f = e.senderFrame, url = f?.url || '';
      if (isRemoteMode() || !fromPage(e) || !f?.parent || !local(url) || !message || typeof message !== 'object') return;
      for (const b of bridges) {
        if (b.name !== name) continue;
        try { if (b.match(url)) b.on(message, f); } catch (err) { logTo(app.getPath('userData'), `外壳程序处理 ${name} 出错`, err); }
      }
    });
    // 跨端口本机子框（OOPIF）点击 mailto:/tel: 经此 IPC 复用同一白名单转交系统（严格限定 tel:/mailto:，不放宽白名单）
    ipcMain.on('catbox:open-external', (e, url) => {
      const u = String(url || '');
      const from = e.senderFrame?.url || '';
      if (!fromPage(e) || !e.senderFrame?.parent || !/^(?:tel|mailto):/i.test(u)) return;
      if (frameNav({ url: u, from, main: false, origin: activeHost().origin, inside: isActiveOrigin }) === 'external') openExternal(u);
    });
    setMenu();
    // 没有程序坞的系统：托盘里能把窗口找回来、能退出
    if (!HEADLESS) tray = makeTray({ Tray, Menu, nativeImage, icon: ICON, open: () => void open(), quit: () => app.quit(), t });
    // 上次停在本机：打开就全新起一套（上回没收干净的一并收掉）；上次停在远端：直接连远端、不起本机服务（切回本机时再起）
    const bootCheck = (!STAGING && !HEADLESS) ? checkAndMarkRunning(app.getPath('userData')) : { unclean: false };
    startAppWatchdog();
    if (!isRemoteMode()) startServices();
    ensureScreenOverlay();
    void startWatchdog().catch(error => logTo(app.getPath('userData'), '服务看门狗没起来', error));
    if (bootCheck.unclean && !isRemoteMode()) {
      const logFile = path.join(app.getPath('userData'), 'app.log');
      void reportCrash({
        kind: 'app-unclean-exit',
        label: t('CatBox 桌面外壳', 'CatBox desktop app'),
        detail: t('上次未正常退出（可能崩溃或被强杀），本次重新启动', 'The app did not exit cleanly last time (it may have crashed or been killed) and has been restarted'),
        restarted: false,
        logTail: tailFile(logFile, 1500),
        logFile,
      }, 30000);
    }
    void open();
  });
  app.on('activate', () => void open());
  // 退出猫窝：如果本机服务在跑，收工停掉本机（绝不碰远端服务）
  // 有对话在干活、或在直播导出（对话的 busy 地址说忙）：先拦一下问要不要退；确认了照样全部收掉
  // Windows 关机、注销时不发 before-quit：在这里记下是正常走的，下次打开不当成崩溃
  app.on('browser-window-created', (_e, w) => w.on('session-end', () => { if (!STAGING && !HEADLESS) markCleanExit(app.getPath('userData')); }));
  app.on('before-quit', e => {
    if (quitting) return;
    if (!quitOk && !STAGING && !HEADLESS) {
      e.preventDefault();
      void (async () => {
        const localRunning = await up();
        stopLocalOnQuit = localRunning;
        if (!localRunning || (await quitAsk())) { quitOk = true; app.quit(); }
      })();
      return;
    }
    screenOverlay?.stop();
    screenOverlay = null;
    stopWatchdog();
    if (stopLocalOnQuit) stopServices();
    quitting = true;
  });
  // 窗口只会收起来、不会真关；万一关了（退出时）也不自己退
  app.on('window-all-closed', () => {});
}
