#!/usr/bin/env node
// 打 CatBox 的桌面外壳（app/，Mac 和 Windows 共用一份代码）：node platform/scripts/build-app.mjs [--platform win32|darwin] [--out <目录>] [--no-shortcut]
// - macOS：交给 scripts/build-app.sh（签名、程序坞图标那些 Mac 专门的事在那里），装到 ~/Applications/CatBox.app
// - Windows：打成 CatBox.exe，装到 %LOCALAPPDATA%\Programs\CatBox，开始菜单和桌面各放一个快捷方式；不要管理员权限
// app/ 的依赖（Electron 和打包器）没装就先 npm install（要下载一百多兆）。应用里记着这份程序在哪、用哪个 node 起服务（Resources/repo.json），程序挪了地方要重新打。
// --platform 只用来在别的系统上试打（不装、不放快捷方式），打出来的放在 --out。
import '../lib/help.mjs';
import { onlyArgs } from '../lib/args.mjs';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { IS_WIN, command, psArgs } from '../lib/os.mjs';
import { PACK_IGNORE, packResources } from '../lib/pack-opts.mjs';

const plat = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const appDir = path.join(plat, 'app');
onlyArgs('node platform/scripts/build-app.mjs [--platform win32|darwin] [--out <目录>] [--no-shortcut]', { flags: ['--no-shortcut'], values: ['--platform', '--out'] });
const argv = process.argv.slice(2), opt = k => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : ''; };
const target = opt('--platform') || process.platform;
const cross = target !== process.platform;
const IS_WIN_HOST = IS_WIN;

if (!['win32', 'darwin'].includes(target)) { console.error(`这个系统（${target}）还没有桌面外壳，用浏览器打开 CatBox 的网址`); process.exit(2); }
// 标准输出只留最后打出来的应用路径（setup.mjs 拿它去打开）；进度、npm 的输出都写到标准错误，跑的人看得到在干什么
const say = m => console.error(m);
const npm = (args, cwd) => execFileSync(...command('npm', args), { cwd, stdio: ['ignore', 2, 2] });
const electronBin = IS_WIN_HOST ? path.join(appDir, 'node_modules', 'electron', 'dist', 'electron.exe')
  : process.platform === 'darwin' ? path.join(appDir, 'node_modules', 'electron', 'dist', 'Electron.app', 'Contents', 'MacOS', 'Electron')
    : path.join(appDir, 'node_modules', 'electron', 'dist', 'electron');
// 出错只说一句怎么回事，不露堆栈（setup.mjs 接着给浏览器网址）
const fail = (msg, code = 1) => { say(`桌面外壳没打成：${msg}`); process.exit(code); };

try {
  if (!existsSync(path.join(appDir, 'node_modules', '@electron', 'packager'))) {
    say('先装外壳要的 Electron 和打包器（一百多兆，要等一会儿）…');
    npm(['install', '--no-audit', '--no-fund', '--no-package-lock'], appDir);
  }
  // Electron 本体是装包时另外下载的（electron/install.js）；那一步没跑成（被跳过、断网）就单独再下一次
  if (!existsSync(electronBin)) {
    say('下载 Electron…');
    execFileSync(process.execPath, [path.join(appDir, 'node_modules', 'electron', 'install.js')], { cwd: appDir, stdio: ['ignore', 2, 2] });
  }
} catch { fail('Electron 和打包器没装上（看看网络），装好再跑 node platform/scripts/build-app.mjs'); }
if (!existsSync(electronBin)) fail('Electron 没下载下来（看看网络），再跑 node platform/scripts/build-app.mjs');
if (target === 'darwin' && !cross) {
  // Mac：原来那份脚本（Swift 画程序坞图标、签名、写 Info.plist）
  try { execFileSync('/bin/zsh', [path.join(plat, 'scripts', 'build-app.sh'), ...(opt('--out') ? [opt('--out')] : [])], { stdio: 'inherit' }); } catch { fail('build-app.sh 出错了，看上面的输出'); }
  process.exit(0);
}

const tmp = mkdtempSync(path.join(tmpdir(), 'catbox-app-'));
try {
  // 图标：Electron 自己把 web/logo.svg 画成 icon.png（托盘、窗口）和 icon.ico（程序、快捷方式）
  try { execFileSync(electronBin, [path.join(appDir, 'icon-render.mjs'), path.join(plat, 'web', 'logo.svg'), tmp], { stdio: 'pipe', windowsHide: true }); } catch (e) { throw new Error(String(e.stderr || '').split('\n').filter(l => /图标/.test(l)).join('；') || '图标没画出来'); }
  // 程序在哪、用哪个 node 起服务（外壳从开始菜单打开时不一定有终端里的 PATH）；交叉打包不写宿主机路径，免得泄露构建机目录
  if (!cross) writeFileSync(path.join(tmp, 'repo.json'), JSON.stringify({ dir: [plat], node: process.execPath, quitForUpdate: true }));
  const { packager } = await import(pathToFileURL(path.join(appDir, 'node_modules', '@electron', 'packager', 'dist', 'index.js')).href);
  const [built] = await packager({
    dir: appDir, name: 'CatBox', executableName: 'CatBox', platform: 'win32', arch: 'x64', out: path.join(tmp, 'out'), overwrite: true, prune: true, quiet: true,
    icon: path.join(tmp, 'icon.ico'), appVersion: '0.2.1', appCopyright: 'CatBox contributors',
    win32metadata: { CompanyName: 'CatBox', FileDescription: 'CatBox', ProductName: 'CatBox', InternalName: 'CatBox', OriginalFilename: 'CatBox.exe' },
    extraResource: packResources(tmp, cross),
    ignore: PACK_IGNORE,
  });
  if (cross) {
    const out = path.resolve(opt('--out') || path.join(plat, '..', 'runtime', 'app-build'));
    const target = path.join(out, 'CatBox');
    if (existsSync(target) && readdirSync(target).length && !existsSync(path.join(target, 'CatBox.exe'))) {
      throw new Error(`目标目录 ${target} 已有其他文件（不是旧版 CatBox），为防误删已停止；请换一个 --out 目录`);
    }
    rmSync(target, { recursive: true, force: true });
    cpSync(built, target, { recursive: true });
    console.log(path.join(target, 'CatBox.exe'));
  } else install(built);
} catch (e) { say(`桌面外壳没打成：${String(e?.message || e).split('\n')[0]}`); process.exitCode = 1; } finally { rmSync(tmp, { recursive: true, force: true }); }

function install(built) {
  // 装：先把旧的挪开再换上新的；旧的正开着（文件被占）就停下让用户先退出
  const dest = opt('--out') || path.join(process.env.LOCALAPPDATA || path.join(homedir(), 'AppData', 'Local'), 'Programs', 'CatBox');
  if (existsSync(dest) && readdirSync(dest).length && !existsSync(path.join(dest, 'CatBox.exe'))) {
    throw new Error(`目标目录 ${dest} 已有其他文件（不是旧版 CatBox），为防误删已停止；请换一个空目录或 CatBox 目录`);
  }
  const old = `${dest}.old`;
  rmSync(old, { recursive: true, force: true });
  let moved = false;
  if (existsSync(dest)) {
    try { renameSync(dest, old); moved = true; } catch { console.error(`${dest} 里的 CatBox 正开着：先在托盘右键「退出 CatBox」，再跑一遍这条命令`); process.exitCode = 3; return; }
  }
  try {
    cpSync(built, dest, { recursive: true });
  } catch (e) {
    rmSync(dest, { recursive: true, force: true });
    if (moved && existsSync(old)) try { renameSync(old, dest); } catch { /* 尽量恢复旧版 */ }
    throw e;
  }
  rmSync(old, { recursive: true, force: true });
  const exe = path.join(dest, 'CatBox.exe');
  // 快捷方式：开始菜单和桌面（用户自己的，不要管理员）
  if (!argv.includes('--no-shortcut')) {
    const q = v => `'${String(v).replace(/'/g, "''")}'`;
    const ps = `$w = New-Object -ComObject WScript.Shell; foreach ($d in @([Environment]::GetFolderPath('Programs'), [Environment]::GetFolderPath('Desktop'))) { $s = $w.CreateShortcut((Join-Path $d 'CatBox.lnk')); $s.TargetPath = ${q(exe)}; $s.WorkingDirectory = ${q(dest)}; $s.IconLocation = ${q(`${exe},0`)}; $s.Description = 'CatBox'; $s.Save() }`;
    try { execFileSync('powershell.exe', psArgs(ps), { stdio: 'ignore', windowsHide: true }); } catch { console.error('快捷方式没放上，可以直接开：' + exe); }
  }
  console.log(exe);
}
