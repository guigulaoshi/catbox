// Windows 上经 shell 跑的命令先把控制台换成 UTF-8：PowerShell、cmd 写进日志的中文不变成问号；别的系统原样
import test from 'node:test';
import assert from 'node:assert/strict';
import { execShell, utf8Shell, withExitCode } from '../lib/os.mjs';

test('认得出 Git Bash、cmd 才加；Mac、Linux 的 shell 不动', () => {
  assert.match(utf8Shell(['C:\\Program Files\\Git\\bin\\bash.exe', '-c'], 'x'), /^chcp\.com 65001 .*; x$/);
  assert.match(utf8Shell(['C:\\Windows\\System32\\cmd.exe'], 'x'), /^chcp 65001>nul & x$/);
  for (const sh of ['/bin/zsh', '/bin/bash', '/usr/bin/sh']) assert.equal(utf8Shell([sh], 'x'), 'x');
  assert.match(withExitCode(['cmd.exe', '/d', '/s', '/c'], 'x').at(-1), /^chcp 65001>nul & \(x\) & set CATBOX_RC/);
  assert.match(withExitCode(['cmd.exe', '/d', '/s', '/c'], 'x').at(-1), /ERRORLEVEL/, 'cmd 也记得下退出码');
  assert.doesNotMatch(withExitCode(['/bin/zsh', '-c'], 'x').at(-1), /chcp/);
});

test('真在 Windows 上跑 PowerShell：中文原样出来', { skip: process.platform !== 'win32' && '只在 Windows 上有意义' }, async () => {
  const out = await new Promise((ok, no) => execShell('powershell -NoProfile -Command "Write-Output (-join [char[]](0x4e2d,0x6587))"', { encoding: 'utf8' }, (e, o) => (e ? no(e) : ok(o))));
  assert.match(out, /中文/);
});
