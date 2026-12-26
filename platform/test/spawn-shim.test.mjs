// Windows 上 npm 装的命令是个 .cmd，经 cmd.exe 起时命令行到第一个换行就断：多行的系统说明后面跟着的 --resume 会悄悄丢掉，
// 对话每次重起都成了新会话。所以直接起它转手的那个程序；认不出的带了换行就报错，不丢参数
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createClaudeDriver } from '../lib/agent/drivers/claude.mjs';
import { IS_WIN, spawnCommand } from '../lib/os.mjs';
import { fakeCommand } from './_fake.mjs';

const ONLY_WIN = { skip: !IS_WIN && '只有 Windows 有 .cmd' };
const ARGS = ['--notes', '第一行 "引号" & 100%\n第二行 <x> 反斜杠结尾\\', '--resume', 'abc-123'];
const stdio = ['ignore', 'pipe', 'inherit'];
const output = child => new Promise((resolve, reject) => {
  let s = '';
  child.stdout.setEncoding('utf8').on('data', d => { s += d; });
  child.on('error', reject).on('close', () => resolve(s));
});
const tempDir = t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'shim 空格-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
  return dir;
};

// npm 给 node 脚本生成的那种
const JS_SHIM = String.raw`@ECHO off
GOTO start
:find_dp0
SET dp0=%~dp0
EXIT /b
:start
SETLOCAL
CALL :find_dp0

IF EXIST "%dp0%\node.exe" (
  SET "_prog=%dp0%\node.exe"
) ELSE (
  SET "_prog=node"
)

endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\node_modules\x\cli.js" %*
`.replace(/\n/g, '\r\n');

// 老版 npm / yarn v1 生成的双分支 IF EXIST ... ELSE ... .cmd
const LEGACY_SHIM = String.raw`@IF EXIST "%~dp0\node.exe" (
  "%~dp0\node.exe"  "%~dp0\node_modules\x\cli.js" %*
) ELSE (
  @SETLOCAL
  @SET PATHEXT=%PATHEXT:;.JS;=;%
  node  "%~dp0\node_modules\x\cli.js" %*
)
`.replace(/\n/g, '\r\n');

test('npm 的 .cmd：node 加 js 的、转给 exe 的和老版双分支都直接起，多行参数和它后面的一个不少', ONLY_WIN, async t => {
  const dir = tempDir(t), cli = path.join(dir, 'node_modules', 'x', 'cli.js');
  mkdirSync(path.dirname(cli), { recursive: true });
  writeFileSync(cli, 'process.stdout.write(JSON.stringify(process.argv.slice(2)))');
  writeFileSync(path.join(dir, 'viajs.cmd'), JS_SHIM);
  writeFileSync(path.join(dir, 'legacy.cmd'), LEGACY_SHIM);
  writeFileSync(path.join(dir, 'viaexe.cmd'), `@ECHO off\r\n"${process.execPath}"   %*\r\n`);
  writeFileSync(path.join(dir, 'bare.cmd'), '@node "%~dp0node_modules\\x\\cli.js" %*\r\n');
  for (const name of ['viajs.cmd', 'legacy.cmd', 'bare.cmd']) assert.deepEqual(JSON.parse(await output(spawnCommand(path.join(dir, name), ARGS, { stdio }))), ARGS, name);
  assert.deepEqual(JSON.parse(await output(spawnCommand(path.join(dir, 'viaexe.cmd'), [cli, ...ARGS], { stdio }))), ARGS);
});

test('认不出转手给谁的 .cmd：照旧经 cmd 起，带换行的参数报错而不是截断', ONLY_WIN, async t => {
  const file = path.join(tempDir(t), 'odd.cmd');
  writeFileSync(file, '@echo got %1\r\n');
  assert.match(await output(spawnCommand(file, ['one'], { stdio })), /got one/);
  assert.throws(() => spawnCommand(file, ['a\nb']), /不能带换行/);
});

const FAKE = String.raw`const out = m => process.stdout.write(JSON.stringify(m) + '\n');
const arg = k => (process.argv.includes(k) ? process.argv[process.argv.indexOf(k) + 1] : '');
require('readline').createInterface({ input: process.stdin }).on('line', l => {
  const m = JSON.parse(l);
  if (m.type === 'control_request') return out({ type: 'control_response', response: { request_id: m.request_id, subtype: 'success' } });
  out({ type: 'system', subtype: 'init', session_id: arg('--resume') || 'brand-new-session' });
  out({ type: 'assistant', message: { content: [{ type: 'text', text: arg('--append-system-prompt') }] } });
  out({ type: 'result', subtype: 'success', is_error: false });
});`;

test('Claude 接回原来那段：多行说明和 --resume 都到得了它手里', async t => {
  const dir = tempDir(t), bin = await fakeCommand(dir, 'claude', FAKE);
  const evs = [], notes = '第一行\n第二行「引号」\n第三行', done = Promise.withResolvers();
  const d = createClaudeDriver({ cwd: dir, bin, resume: 'old-session-1', notes, logRoot: dir }, e => {
    evs.push(e);
    if (e.t === 'turn' && e.phase === 'done') done.resolve();
    if (e.t === 'exit') done.reject(new Error(e.error || '退出了'));
  });
  try {
    await d.start();
    d.send('还记得吗');
    await done.promise;
    assert.equal(d.id(), 'old-session-1', '还是原来那段');
    assert.equal(evs.find(e => e.t === 'ai').text, notes, '说明一行不少');
  } finally { d.close(); }
});
