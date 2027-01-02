#!/usr/bin/env node
// 把猫窝安卓 App 装到 USB 连着的手机上，并带好配对（macOS / Windows / Linux 通用，不用安卓 SDK）：
//   node platform/bin/phone.mjs                  从 GitHub Release 下最新的 CatBox.apk，装上并配对
//   node platform/bin/phone.mjs --apk <路径>     用手上的 APK
//   node platform/bin/phone.mjs --device <序列号> 连着好几台时指定一台
// 要手机开了「USB 调试」、电脑装了 adb；卡在哪一步就打出那一步怎么办，退出码不是 0。
import { execFile } from 'node:child_process';
import { createWriteStream, existsSync, mkdirSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { onlyArgs } from '../lib/args.mjs';
import { IS_MAC, IS_WIN, findCommand } from '../lib/os.mjs';
import { homeDir } from '../lib/home.mjs';
import { withLock } from '../lib/lock-client.mjs';

const plat = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const root = path.dirname(plat);
const home = homeDir(plat);
const port = Number(process.env.CATBOX_PORT || (process.env.CATBOX_API && new URL(process.env.CATBOX_API).port) || 4500);
const RELEASE = process.env.CATBOX_APK_URL || 'https://github.com/guigulaoshi/catbox/releases/latest/download/CatBox.apk';
const APP = 'local.catbox.workbench';
const arg = k => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] || '' : ''; };
const fail = (msg, code = 1) => { console.error(msg); process.exit(code); };
if (process.argv.slice(2).some(a => a === '--help' || a === '-h')) {
  console.log('用法：node platform/bin/phone.mjs [--apk <路径>] [--device <序列号>]');
  process.exit(0);
}
onlyArgs('node platform/bin/phone.mjs [--apk <路径>] [--device <序列号>]', { values: ['--apk', '--device'] });   // 写错的停下：照默认走会把正式 App 装到手机上

function findAdb() {
  if (process.env.CATBOX_ADB) return process.env.CATBOX_ADB;
  const hit = findCommand('adb');
  if (hit) return hit;
  const local = process.env.LOCALAPPDATA || '';
  for (const p of IS_WIN ? [path.join(local, 'Microsoft/WinGet/Links/adb.exe'), path.join(local, 'Android/Sdk/platform-tools/adb.exe')] : [path.join(homedir(), 'Library/Android/sdk/platform-tools/adb'), '/opt/homebrew/bin/adb', '/usr/local/bin/adb']) if (existsSync(p)) return p;
  return '';
}
const run = (adb, args) => new Promise(r => execFile(adb, args, { timeout: 120000, windowsHide: true }, (err, out, errOut) => r({ ok: !err, out: String(out || ''), err: String(errOut || err?.message || '') })));

const adb = findAdb();
if (!adb) fail(`电脑上还没有 adb（安卓的连接工具）。先装：\n  ${IS_WIN ? 'winget install Google.PlatformTools' : IS_MAC ? 'brew install android-platform-tools' : 'sudo apt install adb'}\n装完新开一个终端再跑这条。`);

// 找手机
const list = (await run(adb, ['devices'])).out.split('\n').slice(1).map(l => l.trim().split(/\s+/)).filter(x => x[0]);
const want = arg('--device');
const pick = want ? list.filter(x => x[0] === want) : list.filter(x => !x[0].startsWith('emulator-'));
if (!pick.length) fail('没找到手机。手机用 USB 线连上电脑，并在手机上打开「USB 调试」：\n  设置 › 关于手机 › 连点「版本号」7 次打开开发者选项；再到 设置 › 系统 › 开发者选项 打开「USB 调试」。\n连上后手机会问「允许 USB 调试吗」，点「允许」，再跑这条。');
if (pick.length > 1) fail(`连着 ${pick.length} 台：${pick.map(x => x[0]).join('、')}。用 --device <序列号> 指定一台。`);
const [serial, state] = pick[0];
if (state === 'unauthorized') fail('手机还没允许这台电脑调试：看手机屏幕，在「允许 USB 调试吗」里点「允许」（可以勾上「一律允许」），再跑这条。');
if (state !== 'device') fail(`手机现在是「${state}」状态，拔了线重插，再跑这条。`);

// APK：给了就用，不然下 Release 里最新的
let apk = arg('--apk');
if (apk && !existsSync(apk)) fail(`没有这个文件：${apk}`);
if (!apk) {
  mkdirSync(path.join(home, 'android'), { recursive: true });
  apk = path.join(home, 'android', 'CatBox.apk');
  console.log(`下载安卓 App：${RELEASE}`);
  const res = await fetch(RELEASE, { redirect: 'follow' }).catch(e => ({ ok: false, statusText: e.message }));
  if (!res.ok) fail(`下载没成（${res.status || ''} ${res.statusText || ''}）。可以从 GitHub 仓库的 Releases 页手动下 CatBox.apk，再用 --apk <路径> 跑这条。`);
  try {
    await pipeline(Readable.fromWeb(res.body), createWriteStream(apk));
  } catch (e) {
    rmSync(apk, { force: true });
    fail(`下载没成（${e.message || e}）。可以从 GitHub 仓库的 Releases 页手动下 CatBox.apk，再用 --apk <路径> 跑这条。`);
  }
}

// 装（同一把钥匙签的直接覆盖升级，配对还在）
const inst = await withLock(`adb:${serial}`, '装安卓 App', () => run(adb, ['-s', serial, 'install', '-r', apk])).catch(e => fail(e.message, 75));
if (!inst.ok || !/Success/.test(inst.out + inst.err)) {
  const why = inst.out + inst.err;
  if (/INSTALL_FAILED_UPDATE_INCOMPATIBLE|signatures do not match/i.test(why)) fail(`手机上已经有一个签名不同的猫窝 App。先卸掉它再装（配对要重新来）：\n  adb -s ${serial} uninstall ${APP}`);
  if (/USER_RESTRICTED|INSTALL_FAILED_ABORTED/i.test(why)) fail('手机拦下了安装：看手机屏幕，点「继续安装」或「允许」（有的手机要在开发者选项里打开「通过 USB 安装」），再跑这条。');
  fail(`没装上：${why.trim().split('\n').pop()}`);
}
console.log(`装到手机 ${serial} 上了`);

// 向这一套猫窝要配对地址和证书指纹，带进 App
const info = await fetch(`http://127.0.0.1:${port}/api/devices/pair`, { method: 'POST', headers: { 'X-Catbox': '1', 'Content-Type': 'application/json' }, body: '{}' }).then(r => r.json()).catch(() => null);
if (!info) fail(`App 装好了，但猫窝没在跑，配不了对。先起猫窝（node "${path.join(plat, 'bin', 'start.mjs')}"），再跑这条。`);
if (!info.links?.length || !info.pin) fail('App 装好了，但猫窝没拿到能给手机用的地址（证书没生成）。重启一次猫窝再跑这条。');
// 新版只从 .Pair 收配对（别的 App 塞不进来）；--apk 给的旧安装包没有它，退回老入口
const open = entry => run(adb, ['-s', serial, 'shell', 'am', 'start', '-n', `${APP}/${entry}`, '--es', 'links', info.links.join(','), '--es', 'pin', info.pin, '--es', 'name', `'${String(info.name || '').replace(/[^\p{L}\p{N} ._’-]/gu, '').trim().slice(0, 60) || 'CatBox'}'`]);  // adb shell 把参数拼成一行交给手机上的 shell：名字只留字母数字和空格这类，套单引号
let go = await open('.Pair');
if (!go.ok || /does not exist|Error/i.test(go.out + go.err)) go = await open('.MainActivity');
if (!go.ok) fail(`App 装好了，但没能打开它带入配对：${go.err.trim()}`);
// 有 Tailscale 的名字，或它给的地址（100.64.0.0/10）
const ts = info.links.some(l => /\.ts\.net:/.test(l) || /\/\/100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d+\.\d+:/.test(l));
console.log(`配好了：手机上的猫窝 App 已经打开并连上这台电脑（手机上原来配过的电脑还留着，顶栏左边点电脑名能换）。\n${ts ? '连着 Tailscale，人在外面也能用。' : '现在只能在同一个 Wi‑Fi 里用；想在外面也能用，照 docs/phone.md 装 Tailscale，装好后重启猫窝、再跑一次这条。'}`);
