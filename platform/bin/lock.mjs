#!/usr/bin/env node
// 独占一个或多个资源跑一条命令：多资源一次性原子申请（申请不到全不锁防死锁），有人占着就排队等，轮到了跑，跑完（或中途停掉）放锁。
// 平台「开发 › 资源」里看得到谁占着、谁在等。
//
//   lock <资源名…> [--what 在干什么] -- <命令…>
//   lock --release adb:<序列号>      这段对话用完手机了，早点放（对话里敲 adb 自动占，见 bin/adb-lock.mjs）
//
// 资源名：screen（电脑屏幕）、chrome（主浏览器）、windows（Windows 实机）、adb:<序列号>（USB 手机、模拟器），多个用空格或逗号隔开。
// 这段对话已经拿着别的独占资源时不许再申另一样（退出码 75，写明占着什么）：要用的几样写在同一条里一次申完；里面的命令再用到外层拿着的，不用再拿。
// 哪段对话：环境变量 CATBOX_EDIT_ID（CatBox 里的对话自带）；连不上 CatBox 就不排队直接跑。
import { spawnCommand } from '../lib/os.mjs';
import { holdLock, withLock } from '../lib/lock-client.mjs';

if (process.argv[2] === '--release') {
  if (!process.argv[3]) { console.error('用法：lock --release adb:<序列号>'); process.exit(2); }
  const r = await holdLock(process.argv[3], '', { release: true });
  console.log(r ? '放了' : '连不上 CatBox，没有锁可放');
  process.exit(0);
}
const argv = process.argv.slice(2), cut = argv.indexOf('--');
const head = cut < 0 ? argv : argv.slice(0, cut), cmd = cut < 0 ? [] : argv.slice(cut + 1);
const names = [];
let what = '';
for (let i = 0; i < head.length; i++) {
  if (head[i] === '--what') { what = head[++i] || ''; continue; }
  if (head[i].startsWith('--')) { names.length = 0; break; }
  for (const n of head[i].split(',')) if (n.trim()) names.push(n.trim());
}
if (!names.length || !cmd.length) { console.error('用法：lock <资源名…> [--what 在干什么] -- <命令…>'); process.exit(2); }

const code = await withLock(names, what || cmd.join(' ').slice(0, 60), () => new Promise(resolve => {
  const held = [...new Set([...String(process.env.CATBOX_LOCK_HELD || '').split(','), ...names].filter(Boolean))].join(',');
  const child = spawnCommand(cmd[0], cmd.slice(1), { stdio: 'inherit', env: { ...process.env, CATBOX_LOCK_HELD: held } });
  const pass = sig => () => child.kill(sig);
  for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, pass(sig));
  child.on('error', e => { console.error(e.message); resolve(127); });
  child.on('exit', (c, sig) => resolve(c ?? (sig ? 1 : 0)));
})).catch(e => { console.error(e.message); return 75; });
process.exit(code);
