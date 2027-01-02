// 外壳里各系统不一样的地方只在这里（macOS / Windows / Linux），main.mjs 不分系统写：
//   起停服务用哪个 node、窗口样式、页面看到的浏览器身份、菜单最前面那一栏、外面的网址怎么开、托盘（没有程序坞的系统关了窗口从这里找回来）
// 服务的起停只有一份做法：bin/start.mjs（Mac 命令行的 scripts/start.sh 也只是转给它）。
import { spawn } from 'node:child_process';
import { closeSync, existsSync, openSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

export const IS_MAC = process.platform === 'darwin';
const IS_WIN = process.platform === 'win32';

// 打包时记下的（Resources/repo.json）：程序在哪、用哪个 node 跑服务
export function packed(resourcesPath) {
  try { return JSON.parse(readFileSync(path.join(resourcesPath, 'repo.json'), 'utf8')); } catch { return {}; }
}
// 定位内置或本机的 platform 目录：相对路径按 Resources/ 解析（自包含发行版），绝对路径原样使用（开发薄壳）
export function resolveRepoDir(resourcesPath, packedCfg = {}, fallback = '') {
  for (const d of packedCfg.dir || []) {
    const full = path.isAbsolute(d) ? d : (resourcesPath ? path.join(resourcesPath, d) : '');
    if (full && existsSync(path.join(full, 'bin', 'start.mjs'))) return full;
  }
  return fallback;
}
// 跑服务的 node：自包含发行版直接复用 Electron 内置 Node（recorded === 'electron'）；否则找打包时记下的或常见系统路径，找不到且在 Electron 里时兜底复用内置 Node
export function nodeBin(recorded, { execPath = process.execPath, hasElectron = !!process.versions?.electron } = {}) {
  if (recorded === 'electron') return execPath;
  const home = process.env.HOME || process.env.USERPROFILE || '';
  const spots = [recorded,
    ...(IS_WIN ? [path.join(process.env.ProgramFiles || 'C:\\Program Files', 'nodejs', 'node.exe')] : ['/opt/homebrew/bin/node', '/usr/local/bin/node', path.join(home, '.local', 'bin', 'node')])];
  const found = spots.find(p => p && existsSync(p));
  if (found) return found;
  return hasElectron ? execPath : 'node';
}
// 启动内置服务或守护进程时的环境：复用 Electron 内置 Node 时加 ELECTRON_RUN_AS_NODE=1；自包含发行版把数据目录定到用户可写目录，不往只读应用包里写
export function nodeEnv({ node, bundled = false, base = process.env, execPath = process.execPath, hasElectron = !!process.versions?.electron, home = homedir() } = {}) {
  const env = { ...base };
  if (hasElectron && node === execPath) env.ELECTRON_RUN_AS_NODE = '1';
  if (bundled) {
    if (!env.CATBOX_HOME) env.CATBOX_HOME = path.join(home, '.catbox');
    if (!env.CATBOX_DATA) env.CATBOX_DATA = env.CATBOX_HOME;
    if (!env.CATBOX_CHATS) env.CATBOX_CHATS = path.join(home, 'CatBox', 'chats');
    // 模板和技能放在应用外面，升级换掉应用也不丢；应用自带的由主服务链进去（lib/builtins.mjs）。那里本来就是一套源码安装的不去动它
    if (!env.CATBOX_TEMPLATES && !env.CATBOX_SKILLS && !existsSync(path.join(home, 'CatBox', 'platform', 'server.mjs'))) {
      env.CATBOX_TEMPLATES = path.join(home, 'CatBox', 'templates');
      env.CATBOX_SKILLS = path.join(home, 'CatBox', 'skills');
      env.CATBOX_BUNDLED = '1';
    }
  }
  if (!IS_WIN) env.PATH = [path.isAbsolute(node) ? path.dirname(node) : '', '/opt/homebrew/bin', '/usr/local/bin', env.PATH || ''].filter(Boolean).join(':');
  return env;
}
// 起停服务：node bin/start.mjs <命令>，输出接在 log 后面；返回子进程（等它退出就知道收完、起好了）
export function runStart({ repo, node, args = [], log, bundled = false }) {
  const fd = openSync(log, 'a');
  try {
    const env = { ...nodeEnv({ node, bundled }), CATBOX_FROM_SHELL: '1' };
    const child = spawn(node, [path.join(repo, 'bin', 'start.mjs'), ...args.filter(Boolean)], { detached: true, stdio: ['ignore', fd, fd], windowsHide: true, env });
    child.on('error', () => {});
    child.unref();
    return child;
  } finally {
    try { closeSync(fd); } catch { /* ignore */ }
  }
}

// 页面看到的浏览器身份：跟这台电脑上正常的 Chrome 一样（平台网页登录认这个）；末尾的 CatboxApp 让页面知道自己在外壳里，
// CatboxOverlay 是 Windows：没有系统标题栏，最小化、最大化、关闭浮在右上角，页面顶上自己画一条拖动条（染顶栏的颜色、铺那串爪印）给它们垫底；
// CatboxFramed 是别的系统：有系统标题栏，页面不用让位置
export function userAgent(chromeMajor) {
  const sys = IS_MAC ? 'Macintosh; Intel Mac OS X 10_15_7' : IS_WIN ? 'Windows NT 10.0; Win64; x64' : 'X11; Linux x86_64';
  return `Mozilla/5.0 (${sys}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chromeMajor}.0.0.0 Safari/537.36`;
}
export const appToken = IS_MAC ? 'CatboxApp' : IS_WIN ? 'CatboxApp CatboxOverlay' : 'CatboxApp CatboxFramed';

// Windows 右上角那三个按钮的底色和图标色：跟页面顶栏（web/shell.css 的 --bar、--ink）同色，深浅跟着主题；高度跟页面顶上那条一样（TITLE_H）
export const TITLE_H = 36;
export function titleOverlay(dark) {
  return dark ? { color: '#26221d', symbolColor: '#eceef3', height: TITLE_H } : { color: '#fae8be', symbolColor: '#14151a', height: TITLE_H };
}
// 主题深浅变了：Windows 那三个按钮的底色跟着换（别的系统没有这层，什么都不做）
export function retitle(win, dark) { if (IS_WIN) win.setTitleBarOverlay(titleOverlay(dark)); }
// 窗口样式：Mac 把红绿灯嵌进页面；Windows 去掉系统标题栏、三个按钮浮在页面右上角；别的系统用系统标题栏，菜单栏平时藏着（按 Alt 出来）
export function windowStyle(icon, dark = false) {
  if (IS_MAC) return { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 16, y: 15 } };
  const ico = icon && existsSync(icon) ? { icon } : {};
  if (IS_WIN) return { titleBarStyle: 'hidden', titleBarOverlay: titleOverlay(dark), autoHideMenuBar: true, ...ico };
  return { autoHideMenuBar: true, ...ico };
}
// 菜单最前面那一栏：Mac 是应用菜单；别的系统是「文件 › 退出」
export function menuHead(quit, t = zh => zh) {
  if (IS_MAC) return [{ role: 'appMenu' }];
  return [{ label: t('文件', 'File'), submenu: [{ label: t('退出 CatBox', 'Quit CatBox'), accelerator: 'Ctrl+Q', click: quit }] }];
}

// 窗口排布目标区域（相对当前显示器 workArea，支持多屏非零原点）
export function tileBounds(workArea, kind) {
  const { x = 0, y = 0, width: w = 1440, height: h = 900 } = workArea || {};
  const hw = Math.floor(w / 2), hh = Math.floor(h / 2);
  if (kind === 'left') return { x, y, width: hw, height: h };
  if (kind === 'right') return { x: x + hw, y, width: w - hw, height: h };
  if (kind === 'top') return { x, y, width: w, height: hh };
  if (kind === 'bottom') return { x, y: y + hh, width: w, height: h - hh };
  if (kind === 'fill') return { x, y, width: w, height: h };
  if (kind === 'center') {
    const cw = Math.min(w, Math.max(640, Math.min(1280, Math.round(w * 0.82))));
    const ch = Math.min(h, Math.max(480, Math.min(860, Math.round(h * 0.86))));
    return { x: x + Math.round((w - cw) / 2), y: y + Math.round((h - ch) / 2), width: cw, height: ch };
  }
  return null;
}

// 「窗口」菜单：保留标准 windowMenu 角色，同时内置「移动与调整大小」子菜单，解决隐藏标题栏窗口缺平铺/挪动入口的问题
// 排布前在哪（before）、排到了哪（at），记在窗口上：菜单会重建（换语言、增删电脑），记在菜单里就丢了
const placed = new WeakMap();
const near = (a, b) => ['x', 'y', 'width', 'height'].every(k => Math.abs(a[k] - b[k]) <= 8);
export function windowMenu({ getWin, screen, t = zh => zh, isMac = IS_MAC }) {
  const mod = isMac ? 'Control+Option' : 'Ctrl+Alt';
  const arrange = kind => function place() {
    const w = getWin?.();
    if (!w || w.isDestroyed?.()) return;
    // Mac 退出全屏要一会儿：退完了再排，不然量到的是全屏的大小、排好的又被系统盖掉
    if (w.isFullScreen?.()) { w.once('leave-full-screen', place); w.setFullScreen(false); return; }
    if (w.isMaximized?.()) w.unmaximize();
    const cur = w.getBounds();
    if (kind === 'restore') {
      const was = placed.get(w);
      if (was) { w.setBounds(was.before, true); placed.delete(w); }
      return;
    }
    const disp = screen.getDisplayMatching(cur) || screen.getPrimaryDisplay();
    const next = tileBounds(disp.workArea, kind);
    if (!next) return;
    // 排过之后自己又挪过：还原到挪过的地方，不是最早那处
    const was = placed.get(w);
    placed.set(w, { before: was && near(was.at, cur) ? was.before : cur, at: next });
    w.setBounds(next, true);
  };
  const moveSub = {
    label: t('移动与调整大小', 'Move & Resize'),
    submenu: [
      { label: t('左半屏', 'Left'), accelerator: `${mod}+Left`, click: arrange('left') },
      { label: t('右半屏', 'Right'), accelerator: `${mod}+Right`, click: arrange('right') },
      { label: t('上半屏', 'Top'), accelerator: `${mod}+Up`, click: arrange('top') },
      { label: t('下半屏', 'Bottom'), accelerator: `${mod}+Down`, click: arrange('bottom') },
      { type: 'separator' },
      { label: t('居中', 'Center'), accelerator: `${mod}+C`, click: arrange('center') },
      { label: t('铺满屏幕', 'Fill'), accelerator: `${mod}+Return`, click: arrange('fill') },
      { label: t('还原大小', 'Restore'), click: arrange('restore') },
    ],
  };
  return {
    label: t('窗口', 'Window'),
    role: 'windowMenu',
    submenu: [
      { role: 'minimize', label: t('最小化', 'Minimize') },
      ...(isMac ? [{ role: 'zoom', label: t('缩放', 'Zoom') }] : []),
      { type: 'separator' },
      moveSub,
      { type: 'separator' },
      ...(isMac ? [{ role: 'front', label: t('前置全部窗口', 'Bring All to Front') }] : [{ role: 'close', label: t('关闭窗口', 'Close Window') }]),
    ],
  };
}

// 命令行、对话里重启停掉旧服务后由外壳来起：只有 Mac 需要（辅助功能、屏幕录制权限才归 CatBox）
export const shellStartsServices = IS_MAC;
// 「显示 › 系统权限」：只有 Mac 要用户在系统设置里开。主动登记一下（把 CatBox 写进系统设置的列表），再打开对应那一页，用户只需拨开关
export function permissionMenu({ t = zh => zh, shell, systemPreferences, desktopCapturer, isMac = IS_MAC }) {
  if (!isMac) return [];
  const pane = name => void shell.openExternal(`x-apple.systempreferences:com.apple.preference.security?Privacy_${name}`);
  return [{
    label: t('系统权限', 'Permissions'),
    submenu: [
      { label: t('辅助功能…', 'Accessibility…'), click: () => { try { systemPreferences.isTrustedAccessibilityClient(true); } catch { /* 忽略 */ } pane('Accessibility'); } },
      { label: t('录屏与系统录音…', 'Screen & System Audio Recording…'), click: async () => { try { await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 1, height: 1 } }); } catch { /* 忽略 */ } pane('ScreenCapture'); } },
    ],
  }];
}
// 屏幕占用提示浮窗（screen-overlay.mjs）：盖在所有东西上面、不抢焦点
export function overlayOptions(isMac = IS_MAC) { return isMac ? { type: 'panel' } : {}; }
export function raiseOverlay(win, isMac = IS_MAC) {
  try { win.setAlwaysOnTop(true, isMac ? 'screen-saver' : 'floating'); } catch { /* ignore */ }
  if (!isMac) return;
  // 必须带 skipTransformProcessType: true，否则 Electron 会调用 TransformProcessType 把整个 CatBox.app 永久降级为 UIElementApplication（Accessory），
  // 导致主窗口失去顶部菜单栏、Dock 浮在全屏上方退不回去且无法退出全屏
  try { win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true }); } catch { /* ignore */ }
}

// 外面的网址：Mac 上装了 Google Chrome 就交给它（平台后台在那边登着）；别的交给系统默认浏览器
const CHROME_APP = '/Applications/Google Chrome.app';
export function openExternal(url, shell) {
  if (/^(?:tel|mailto):/i.test(url)) { void Promise.resolve(shell.openExternal(url)).catch(() => {}); return; }   // 电话、邮件：系统默认的应用
  if (!/^https?:\/\//i.test(url)) return;
  if (IS_MAC && existsSync(CHROME_APP)) {
    try {
      const p = spawn('/usr/bin/open', ['-a', 'Google Chrome', url], { detached: true, stdio: 'ignore' });
      p.on('error', () => { void shell.openExternal(url); });
      p.unref();
      return;
    } catch { /* 回退系统默认浏览器 */ }
  }
  void shell.openExternal(url);
}

// 托盘与 Windows 通知弹窗图标：
// - Windows 托盘优先用同目录多分辨率 icon.ico（含 16–256 七档 PNG，系统按 DPI 原生选最清晰尺寸，高分屏不糊）；
// - Windows 通知弹窗（displayBalloon）显式传 128×128 高清图并设 largeIcon: true，避免拿 16×16 托盘小图硬放大成马赛克。
export function trayIconFor({ icon, nativeImage, isWin = IS_WIN }) {
  let trayImg = nativeImage.createEmpty();
  let balloonImg = null;
  try {
    const ico = isWin && icon ? path.join(path.dirname(icon), 'icon.ico') : '';
    if (ico && existsSync(ico)) {
      trayImg = ico;
    } else if (icon && existsSync(icon)) {
      trayImg = nativeImage.createFromPath(icon).resize({ width: 32, height: 32, quality: 'best' });
    }
    if (isWin && icon && existsSync(icon)) {
      balloonImg = nativeImage.createFromPath(icon).resize({ width: 128, height: 128, quality: 'best' });
    }
  } catch { /* 没图标也能用 */ }
  return { trayImg, balloonImg };
}

// 托盘：没有程序坞的系统，关窗口只是收进托盘（服务和项目的网页照常跑），点托盘图标或再开一次 CatBox 就回来；退出也在这里
// 第一次收进去时弹一句提示，免得以为关掉了
export function makeTray({ Tray, Menu, nativeImage, icon, open, quit, isMac = IS_MAC, isWin = IS_WIN, t = zh => zh }) {
  if (isMac) return { hidden() {}, relabel() {} };
  const { trayImg, balloonImg } = trayIconFor({ icon, nativeImage, isWin });
  const tray = new Tray(trayImg);
  tray.setToolTip('CatBox');
  const relabel = () => tray.setContextMenu(Menu.buildFromTemplate([{ label: t('打开 CatBox', 'Open CatBox'), click: open }, { type: 'separator' }, { label: t('退出 CatBox', 'Quit CatBox'), click: quit }]));
  relabel();
  tray.on('click', open);
  let told = false;
  return {
    relabel,
    hidden() {
      if (told || !isWin) return;
      told = true;
      try {
        tray.displayBalloon({
          ...(balloonImg ? { iconType: 'custom', icon: balloonImg, largeIcon: true } : {}),
          title: t('CatBox 还在运行', 'CatBox is still running'),
          content: t('在托盘里，点图标打开；退出在右键菜单里', 'Click its tray icon to open it. Right-click to quit.'),
        });
      } catch { /* 系统不支持就算了 */ }
    },
  };
}
