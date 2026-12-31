// 环境不齐时装猫窝：提示要能照着做，不露堆栈
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import net from 'node:net';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const plat = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const setup = path.join(plat, 'bin', 'setup.mjs');
const noStack = out => assert.doesNotMatch(out, /\n\s+at |Node\.js v\d/);
const freePort = () => new Promise(r => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => r(String(port))); }); });
const temp = t => { const d = mkdtempSync(path.join(tmpdir(), 'catbox-setup-')); t.after(() => rmSync(d, { recursive: true, force: true })); return d; };

test('入口没有静态 import；太老的 Node 只说要升级', () => {
  assert.doesNotMatch(readFileSync(setup, 'utf8'), /^import\s/m);
  const fake = "data:text/javascript,Object.defineProperty(process,'versions',{value:{...process.versions,node:'12.22.12'}})";
  const r = spawnSync(process.execPath, ['--import', fake, setup, '--check', '--json'], { encoding: 'utf8' });
  assert.equal(r.status, 1, r.stderr);
  const out = JSON.parse(r.stdout);
  assert.equal(out.ok, false);
  assert.match(out.items[0].fix, /22\.16/);
});

const unix = process.platform !== 'win32';

test('数据目录写不进去：装和起服务都说清楚', { skip: (!unix || process.getuid?.() === 0) && 'Windows 上改权限拦不住写或当前是 root' }, async t => {
  const home = path.join(temp(t), '只读 数据');
  mkdirSync(home);
  const [port, chat] = [await freePort(), await freePort()];
  chmodSync(home, 0o500);
  try { for (const [script, args] of [['setup.mjs', ['--check', '--lang', 'zh']], ['start.mjs', []]]) {
    const r = spawnSync(process.execPath, [path.join(plat, 'bin', script), ...args], { env: { ...process.env, CATBOX_HOME: home, CATBOX_EDIT_ID: '', CATBOX_PORT: port, CATBOX_CHAT_PORT: chat }, encoding: 'utf8' });
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout + r.stderr, /写不进去/);
    noStack(r.stdout + r.stderr);
  } } finally { chmodSync(home, 0o700); }   // 放回写权限，临时目录才删得掉
});

test('git 找得到但跑不起来（没装命令行工具的占位）算没装', { skip: !unix && '假 git 是 shell 脚本，Windows 上不适用' }, t => {
  const home = temp(t), bin = path.join(home, '.local', 'bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(path.join(bin, 'git'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  const r = spawnSync(process.execPath, [setup, '--check', '--json'], { env: { ...process.env, HOME: home, CATBOX_HOME: path.join(home, 'data') }, encoding: 'utf8' });
  assert.equal(JSON.parse(r.stdout).items.find(i => i.id === 'git').ok, false);
});

// 沙盒里起不了 ps（setuid 程序）：查进程表按没拿到算，不抛错
test('不许起 ps 时进程表给空', { skip: process.platform !== 'darwin' && '只在 macOS 上用 ps 查进程' }, t => {
  const code = `import(${JSON.stringify(pathToFileURL(path.join(plat, 'lib', 'os.mjs')).href)}).then(m => m.processRows()).then(r => console.log('rows', r.length))`;
  const r = spawnSync('/usr/bin/sandbox-exec', ['-p', '(version 1)(allow default)', process.execPath, '-e', code], { encoding: 'utf8' });
  if (/sandbox_apply/.test(r.stderr || '')) return t.skip('这里不能再套一层沙盒');
  assert.equal(r.stdout.trim(), 'rows 0', r.stderr);
});

test('--lang en 装的：检查结果、出错的话都是英文，之后不带 --lang 也照存下的语言', async t => {
  const home = temp(t), env = { ...process.env, CATBOX_HOME: home, CATBOX_DATA: home, CATBOX_EDIT_ID: '', CATBOX_PORT: await freePort(), CATBOX_CHAT_PORT: await freePort(), PATH: path.dirname(process.execPath) };
  const run = (...a) => { const r = spawnSync(process.execPath, [setup, '--check', ...a], { env, encoding: 'utf8' }); return r.stdout + r.stderr; };
  for (const out of [run('--lang', 'en'), run()]) { assert.match(out, /CatBox setup check/); assert.doesNotMatch(out, /[一-鿿]/); }
  assert.match(run('--lang', 'zh'), /猫窝安装检查/);
});
