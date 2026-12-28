// Windows 启动脚本找引擎时不搜当前目录（不受信仓库里放的同名程序不能被执行），探测和转调批处理都带 call
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

const file = path.join(import.meta.dirname, '../../skills/impeccable/scripts/impeccable.cmd');

test('impeccable.cmd 不执行当前目录里的同名程序', { skip: !existsSync(file) && '独立导出的 platform 仓库不含该技能' }, () => {
  const text = readFileSync(file, 'utf8');
  assert.match(text, /set "NoDefaultCurrentDirectoryInExePath=1"/);
  assert.match(text, /where\.exe "\$PATH:impeccable"/);
  assert.doesNotMatch(text, /^(where impeccable|impeccable |"%~1" engine-probe)/m);
  assert.match(text, /^call "%~1" engine-probe/m);
});
