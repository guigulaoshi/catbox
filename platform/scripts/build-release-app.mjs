#!/usr/bin/env node
// 打面向新用户的自包含零依赖桌面发行版：把导出的干净公开平台代码内置进 Resources/catbox/，并复用 Electron 内置 Node 运行时（ELECTRON_RUN_AS_NODE=1）
// 用法：node platform/scripts/build-release-app.mjs --source <导出的catbox目录> --out <输出目录> [--platform darwin|win32|all] [--version 0.0.10]
// 产物：
//   - darwin：CatBox-macOS-arm64.dmg（内含 CatBox.app 与 Applications 软链，临时签名）
//   - win32 ：CatBox-Windows-x64.zip（解压即用的便携版 CatBox/CatBox.exe，免管理员权限）
import '../lib/help.mjs';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { IS_WIN, command, psArgs } from '../lib/os.mjs';

const plat = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const appDir = path.join(plat, 'app');
const argv = process.argv.slice(2);
const opt = k => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : ''; };

const source = opt('--source');
const outDir = path.resolve(opt('--out') || path.join(plat, '..', 'runtime', 'release', 'desktop'));
const want = opt('--platform') || 'all';
const version = (opt('--version') || '0.0.10').replace(/^v/i, '');

if (!source || !existsSync(path.join(source, 'platform', 'bin', 'start.mjs'))) {
  console.error('用法：node platform/scripts/build-release-app.mjs --source <导出的catbox目录> --out <输出目录> [--platform darwin|win32|all] [--version 0.0.10]');
  process.exit(2);
}
if (!['darwin', 'win32', 'all'].includes(want)) {
  console.error(`不支持的目标平台：${want}（可选 darwin / win32 / all）`);
  process.exit(2);
}

const say = m => console.error(m);
const electronBin = IS_WIN
  ? path.join(appDir, 'node_modules', 'electron', 'dist', 'electron.exe')
  : process.platform === 'darwin'
    ? path.join(appDir, 'node_modules', 'electron', 'dist', 'Electron.app', 'Contents', 'MacOS', 'Electron')
    : path.join(appDir, 'node_modules', 'electron', 'dist', 'electron');

if (!existsSync(path.join(appDir, 'node_modules', '@electron', 'packager'))) {
  say('安装桌面打包依赖（Electron 与 @electron/packager）…');
  execFileSync(...command('npm', ['install', '--no-audit', '--no-fund', '--no-package-lock']), { cwd: appDir, stdio: ['ignore', 2, 2] });
}
if (!existsSync(electronBin)) {
  say('下载 Electron 运行时…');
  execFileSync(process.execPath, [path.join(appDir, 'node_modules', 'electron', 'install.js')], { cwd: appDir, stdio: ['ignore', 2, 2] });
}

const { packager } = await import(pathToFileURL(path.join(appDir, 'node_modules', '@electron', 'packager', 'dist', 'index.js')).href);
mkdirSync(outDir, { recursive: true });

const tmp = mkdtempSync(path.join(tmpdir(), 'catbox-release-app-'));
const produced = [];

try {
  // 1. 准备干净的内置 catbox 目录（跳过 .git / node_modules / runtime / .DS_Store）
  const embedded = path.join(tmp, 'catbox');
  // 发出去的是公开包：指到个人那套上就停下；来源是 Git 仓库的只带会提交的文件（忽略掉的日志、.env、测试生成的不带）
  let listed = null;
  if (existsSync(path.join(source, '.git'))) {
    listed = new Set(['']);
    for (const f of execFileSync('git', ['-C', source, 'ls-files', '-z', '-co', '--exclude-standard'], { encoding: 'utf8', maxBuffer: 64 << 20, windowsHide: true }).split('\0').filter(Boolean)) {
      for (let at = f; at !== '.'; at = path.posix.dirname(at)) listed.add(at);
    }
  }
  // 公开仓库自己带着占位的空文件 chats/.gitkeep；自测在里面建的对话已被忽略、不会带上。signing/ 不许有任何条目，chats/ 除普通空文件 .gitkeep 外不许有其它内容
  const entries = d => (listed ? [...listed].filter(f => f.startsWith(`${d}/`)) : existsSync(path.join(source, d)) ? readdirSync(path.join(source, d)).map(f => `${d}/${f}`) : []);
  if (entries('signing').length) throw new Error(`${source} 里有 signing/ 的内容：这不是导出的公开目录`);
  const chatsEntries = entries('chats');
  if (chatsEntries.some(f => f !== 'chats/.gitkeep')) throw new Error(`${source} 里有 chats/ 的内容：这不是导出的公开目录`);
  if (chatsEntries.length) {
    const st = lstatSync(path.join(source, 'chats', '.gitkeep'));
    if (st.isSymbolicLink() || !st.isFile() || st.size !== 0) throw new Error(`${source} 里有 chats/ 的内容：这不是导出的公开目录`);
  }
  cpSync(source, embedded, {
    recursive: true,
    filter: p => {
      const base = path.basename(p);
      return !['.git', 'node_modules', 'runtime', '.DS_Store', '.worktrees'].includes(base) && (!listed || listed.has(path.relative(source, p).split(path.sep).join('/')));
    },
  });

  // 打包版没有 Git 标签：版本号写进代码目录，「反馈问题」附带它
  writeFileSync(path.join(embedded, 'platform', 'version.txt'), `${version}\n`);

  // 外壳程序也取自 --source：发出去的就是锁定、审过的那份；本机的 app/ 只借 Electron 和打包器
  const shellDir = path.join(embedded, 'platform', 'app');
  const shellPkg = JSON.parse(readFileSync(path.join(shellDir, 'package.json'), 'utf8'));
  if (Object.keys(shellPkg.dependencies || {}).length) throw new Error('外壳有运行时依赖，这里没有装它们：先补上安装这一步');
  const shell = { dir: shellDir, electronVersion: String(shellPkg.devDependencies.electron).replace(/^[~^]/, ''), prune: false };

  // 2. 写入自包含版 repo.json：相对 Resources 路径，复用 Electron 内置 Node，不带任何宿主机路径
  const repoJson = path.join(tmp, 'repo.json');
  writeFileSync(repoJson, `${JSON.stringify({ bundled: true, dir: ['catbox/platform'], node: 'electron', quitForUpdate: true }, null, 2)}\n`);

  // 3. 通用图标（icon.png / icon.ico）
  execFileSync(electronBin, [path.join(shellDir, 'icon-render.mjs'), path.join(source, 'platform', 'web', 'logo.svg'), tmp], { stdio: 'pipe', windowsHide: true });

  const targets = want === 'all' ? (process.platform === 'darwin' ? ['darwin', 'win32'] : ['win32']) : [want];

  for (const target of targets) {
    if (target === 'darwin') {
      if (process.platform !== 'darwin') { say('跳过 darwin：需要在 macOS 上构建 .dmg'); continue; }
      say(`构建 macOS arm64 自包含版（v${version}）…`);
      const iconPng = path.join(tmp, 'mac-icon.png');
      const iconSet = path.join(tmp, 'icon.iconset');
      const iconIcns = path.join(tmp, 'icon.icns');
      mkdirSync(iconSet, { recursive: true });
      execFileSync('swift', [path.join(embedded, 'platform', 'scripts', 'icon.swift'), path.join(source, 'platform', 'web', 'logo.svg'), iconPng, '1024', 'tile'], { stdio: 'pipe' });
      for (const s of [16, 32, 128, 256, 512]) {
        execFileSync('sips', ['-z', String(s), String(s), iconPng, '--out', path.join(iconSet, `icon_${s}x${s}.png`)], { stdio: 'ignore' });
        execFileSync('sips', ['-z', String(s * 2), String(s * 2), iconPng, '--out', path.join(iconSet, `icon_${s}x${s}@2x.png`)], { stdio: 'ignore' });
      }
      execFileSync('iconutil', ['-c', 'icns', iconSet, '-o', iconIcns], { stdio: 'pipe' });

      const macOut = path.join(tmp, 'mac-out');
      const [builtDir] = await packager({
        ...shell,
        name: 'CatBox',
        executableName: 'CatBox',
        platform: 'darwin',
        arch: 'arm64',
        out: macOut,
        overwrite: true,
        quiet: true,
        appBundleId: 'local.catbox.workbench',
        appVersion: version,
        appCopyright: 'CatBox contributors',
        icon: iconIcns,
        extendInfo: path.join(embedded, 'platform', 'scripts', 'app-info.plist'),
        extraResource: [embedded, repoJson, path.join(tmp, 'icon.png')],
        ignore: [/^\/node_modules\/\.cache/, /^\/node_modules\/\.package-lock\.json$/, /^\/\.gitignore$/, /^\/icon-render\.mjs$/],
      });
      const appPath = path.join(builtDir, 'CatBox.app');
      // 公开分发的未公证包统一用临时签名（不使用构建机私人钥匙串证书）
      execFileSync('codesign', ['--force', '--deep', '-s', '-', appPath], { stdio: 'pipe' });

      const dmgStage = path.join(tmp, 'dmg-stage');
      mkdirSync(dmgStage, { recursive: true });
      cpSync(appPath, path.join(dmgStage, 'CatBox.app'), { recursive: true, verbatimSymlinks: true });
      symlinkSync('/Applications', path.join(dmgStage, 'Applications'));
      const dmg = path.join(outDir, 'CatBox-macOS-arm64.dmg');
      rmSync(dmg, { force: true });
      execFileSync('hdiutil', ['create', '-volname', 'CatBox', '-srcfolder', dmgStage, '-ov', '-format', 'UDZO', dmg], { stdio: 'pipe' });
      produced.push(dmg);
      say(`已生成 ${dmg}`);
    }

    if (target === 'win32') {
      say(`构建 Windows x64 便携自包含版（v${version}）…`);
      const winOut = path.join(tmp, 'win-out');
      const [builtDir] = await packager({
        ...shell,
        name: 'CatBox',
        executableName: 'CatBox',
        platform: 'win32',
        arch: 'x64',
        out: winOut,
        overwrite: true,
        quiet: true,
        icon: path.join(tmp, 'icon.ico'),
        appVersion: version,
        appCopyright: 'CatBox contributors',
        win32metadata: {
          CompanyName: 'CatBox',
          FileDescription: 'CatBox',
          ProductName: 'CatBox',
          InternalName: 'CatBox',
          OriginalFilename: 'CatBox.exe',
        },
        extraResource: [embedded, repoJson, path.join(tmp, 'icon.png'), path.join(tmp, 'icon.ico')],
        ignore: [/^\/node_modules\/\.cache/, /^\/node_modules\/\.package-lock\.json$/, /^\/\.gitignore$/, /^\/icon-render\.mjs$/],
      });
      const zipRoot = path.join(tmp, 'win-zip-stage');
      const portableDir = path.join(zipRoot, 'CatBox');
      mkdirSync(zipRoot, { recursive: true });
      cpSync(builtDir, portableDir, { recursive: true });
      const zipFile = path.join(outDir, 'CatBox-Windows-x64.zip');
      rmSync(zipFile, { force: true });
      if (IS_WIN) {
        execFileSync('powershell.exe', psArgs(`Compress-Archive -Path '${portableDir.replace(/'/g, "''")}' -DestinationPath '${zipFile.replace(/'/g, "''")}' -Force`), { stdio: 'pipe' });
      } else {
        execFileSync('zip', ['-r', '-q', zipFile, 'CatBox'], { cwd: zipRoot, stdio: 'pipe' });
      }
      produced.push(zipFile);
      say(`已生成 ${zipFile}`);
    }
  }

  for (const p of produced) console.log(p);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
