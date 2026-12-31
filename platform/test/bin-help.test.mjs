// 命令带 --help 只打用法、什么都不做：会真干活的（收掉整套、导出、发布、升级）最怕被人一问用法就跑起来
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { usageOf } from '../lib/help.mjs';

const plat = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// 只给平台自己起、或把参数原样交给别的命令的
const INNER = new Set(['adb-lock.mjs', 'app-watchdog.mjs', 'run-exit.mjs', 'setup.mjs']);
// 自己处理 --help 的：下面逐个真跑一遍
const OWN = new Set(['bin/catbox-run.mjs', 'bin/chat-migrate.mjs', 'bin/lock.mjs', 'bin/phone.mjs', 'bin/setup-main.mjs', 'bin/snapshot.mjs', 'bin/staging.mjs', 'bin/start.mjs']);
const files = ['bin', 'scripts'].flatMap(d => readdirSync(path.join(plat, d)).filter(f => f.endsWith('.mjs') && !INNER.has(f)).map(f => `${d}/${f}`));

test('每个命令都认 --help：要么用公用的 lib/help.mjs（写在最前面），要么自己处理', () => {
  for (const f of files) {
    const s = readFileSync(path.join(plat, f), 'utf8');
    const first = (s.match(/^import .*$/m) || [''])[0];
    if (s.includes('lib/help.mjs')) assert.equal(first, "import '../lib/help.mjs';", `${f} 里它要是第一个 import`);
    else assert.ok(OWN.has(f), `${f} 没认 --help：第一行 import '../lib/help.mjs'；自己处理的先在下面真跑过，再记进 OWN`);
  }
});

test('start.mjs 的 --help 写在哪都只打用法：stop --help 不真停', async () => {
  for (const a of [['--help'], ['stop', '--help'], ['all', '-h'], ['restart', '--force', '--help']]) {
    // 给一个不会有人听的端口和不存在的目录：万一真做了也碰不到谁
    const out = await new Promise((ok, no) => execFile(process.execPath, [path.join(plat, 'bin/start.mjs'), ...a], { timeout: 20000, windowsHide: true, env: { ...process.env, CATBOX_HOME: path.join(plat, 'nope'), CATBOX_PORT: '1', CATBOX_CHAT_PORT: '2' } }, (e, o) => (e ? no(e) : ok(o))));
    assert.match(out, /^用法：/, a.join(' '));
  }
});

test('带 --help 真跑一遍：打出用法就退出，跟着的参数不管用', async () => {
  const common = files.filter(f => readFileSync(path.join(plat, f), 'utf8').includes('lib/help.mjs'));
  assert.ok(common.length > 15);
  // 先只查代码再真跑：上一条没过说明它可能真干活，不在这里碰
  for (const f of common) assert.ok(readFileSync(path.join(plat, f), 'utf8').includes("\nimport '../lib/help.mjs';\n"), f);
  await Promise.all(common.map(f => new Promise((ok, no) => execFile(process.execPath, [path.join(plat, f), '--no-such', '--help'], { timeout: 20000, windowsHide: true }, (e, out) => {
    try { assert.ifError(e); assert.equal(out.trim(), `用法：\n${usageOf(readFileSync(path.join(plat, f), 'utf8'))}`.trim(), f); assert.ok(out.trim().length > 10, f); ok(); } catch (x) { no(x); }
  }))));
});

// lock、staging 把不认识的开关当写错：打用法、退出码 2，一样什么都不做
const AS_ERROR = new Set(['bin/lock.mjs', 'bin/staging.mjs']);
test('自己处理 --help 的也都真跑一遍：打出用法就退出', async () => {
  // 给一个不会有人听的端口和不存在的目录：万一真做了也碰不到谁
  const env = { ...process.env, CATBOX_HOME: path.join(plat, 'nope'), CATBOX_STAGING_DIR: path.join(plat, 'nope'), CATBOX_PORT: '1', CATBOX_CHAT_PORT: '2' };
  await Promise.all([...OWN].map(f => new Promise((ok, no) => execFile(process.execPath, [path.join(plat, f), '--help'], { timeout: 20000, windowsHide: true, env }, (e, out, err) => {
    try { assert.equal(e?.code || 0, AS_ERROR.has(f) ? 2 : 0, f); assert.match(out + err, /用法/, f); ok(); } catch (x) { no(x); }
  }))));
});

test('脚本带 --help 只打开头那段用法', { skip: process.platform !== 'darwin' && '只在 Mac 上用的 zsh 脚本' }, async () => {
  for (const f of ['reopen-app', 'build-app', 'build-android', 'staging']) {
    const file = path.join(plat, 'scripts', `${f}.sh`), src = readFileSync(file, 'utf8');
    // 先看拦的那行在干活的前面，再真跑
    assert.ok(src.split('\n').find(l => l && !l.startsWith('#')).includes('--help'), f);
    const out = await new Promise((ok, no) => execFile('/bin/zsh', [file, 'x', '--help'], { timeout: 20000 }, (e, o) => (e ? no(e) : ok(o))));
    assert.ok(out.length > 40 && src.includes(out.split('\n')[0]), f);
  }
});
