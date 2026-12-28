// Windows 实机自测（bin/win-check.mjs）：没配就跳过；搬过去的是工作区现在的样子（含没提交的），不动仓库自己的暂存区和引用；远端脚本按 UTF-8 带 BOM 写（ps1File）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { RUNNER, readConfig, snapshotBundle, winCheck, windowsTestResult } from '../bin/win-check.mjs';

const git = (dir, ...a) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { encoding: 'utf8' }).trim();

test('Windows 实机隔离测试文件，不替换 Git Bash 用到的系统临时目录', () => {
  assert.match(RUNNER, /\$env:CATBOX_TEST_TMP = \$tmp/);
  assert.doesNotMatch(RUNNER, /\$env:(?:TEMP|TMP)\s*=/);
});

test('Windows 实机摘要显示失败的测试、不允许的跳过，并区分残留进程和无测试结果的退出', () => {
  const failure = '    跳过：某项检查\r\n    挂了：后台任务回报结果\r\n';
  assert.deepEqual(windowsTestResult({ code: 1, text: failure }), { ok: false, note: '测试失败：后台任务回报结果' });
  assert.deepEqual(windowsTestResult({ code: 1, text: '    ✖ 不允许的跳过：降噪（缺工具）\r\n' }), { ok: false, note: '不允许的跳过：降噪（缺工具）' });
  assert.deepEqual(windowsTestResult({ code: 1, text: failure + 'LEFTOVER PROCESS\r\n' }), { ok: false, note: '测试漏下 1 个进程没收（已收掉，算没过）' });
  assert.deepEqual(windowsTestResult({ code: 255, text: '' }), { ok: false, note: '退出码 255' });
  assert.deepEqual(windowsTestResult({ code: 0, text: '' }), { ok: true, note: '全过' });
  assert.match(RUNNER, /test-export\.mjs'\) --strict-skips/);
  assert.match(RUNNER, /win-e2e-edit\.mjs/);
});

test('没配 Windows 电脑就跳过，配置缺 ssh 也算没配', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'wincheck-cfg-'));
  try {
    assert.equal(readConfig(path.join(dir, 'none.json')), null);
    writeFileSync(path.join(dir, 'a.json'), '{ "key": "~/.ssh/x" }');
    assert.equal(readConfig(path.join(dir, 'a.json')), null);
    writeFileSync(path.join(dir, 'b.json'), '{ "ssh": "u@h", "key": "~/.ssh/x" }');
    const c = readConfig(path.join(dir, 'b.json'));
    assert.equal(c.ssh, 'u@h');
    assert.equal(c.key, path.join(homedir(), '.ssh', 'x'));
    const r = await winCheck([dir], { config: null });
    assert.match(r.skipped, /没配/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('搬过去的快照含没提交和没跟踪的改动、不含忽略的，仓库自己的暂存区和引用不变', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'wincheck-snap-'));
  try {
    const repo = path.join(dir, 'repo');
    git(dir, 'init', '-q', '-b', 'main', repo);
    writeFileSync(path.join(repo, 'a.txt'), 'one\n');
    writeFileSync(path.join(repo, '.gitignore'), 'secret.txt\n');
    git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'init');
    writeFileSync(path.join(repo, 'a.txt'), 'two\n');
    writeFileSync(path.join(repo, 'new.txt'), 'fresh\n');
    writeFileSync(path.join(repo, 'secret.txt'), 'nope\n');
    const before = { status: git(repo, 'status', '--porcelain'), refs: git(repo, 'for-each-ref') };
    snapshotBundle(repo, path.join(dir, 'x.bundle'));
    assert.deepEqual({ status: git(repo, 'status', '--porcelain'), refs: git(repo, 'for-each-ref') }, before);
    const out = path.join(dir, 'out');
    git(dir, 'init', '-q', out);
    git(out, 'config', 'core.autocrlf', 'false'); // 比的是内容，不让 Windows 签出时换成 CRLF
    git(out, 'fetch', '-q', path.join(dir, 'x.bundle'), 'refs/wincheck/snap');
    git(out, 'checkout', '-q', 'FETCH_HEAD');
    assert.equal(readFileSync(path.join(out, 'a.txt'), 'utf8'), 'two\n');
    assert.equal(readFileSync(path.join(out, 'new.txt'), 'utf8'), 'fresh\n');
    assert.throws(() => readFileSync(path.join(out, 'secret.txt')));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('远端 PowerShell 脚本落成文件时按 UTF-8 带 BOM 写（Windows PowerShell 5 读没 BOM 的按代码页）', async () => {
  const src = readFileSync(path.resolve(import.meta.dirname, '..', 'bin', 'win-check.mjs'), 'utf8') + readFileSync(path.resolve(import.meta.dirname, '..', 'bin', 'win-deploy.mjs'), 'utf8');
  const writes = [...src.matchAll(/writeFileSync\([^\n]*\.ps1'\)[^\n]*/g)].map(m => m[0]);
  assert.ok(writes.length >= 3, '写了 run.ps1、update.ps1、restart.ps1');
  for (const w of writes) assert.match(w, /ps1File\(/, w);
  assert.match(RUNNER, /test-export\.mjs/);
});
