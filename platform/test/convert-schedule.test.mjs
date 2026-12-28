// 定时换算：输入时区和电脑时区不同时，另给按电脑时区算的时间（浏览器表单填它）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { python } from '../lib/portable.mjs';

const script = path.join(import.meta.dirname, '../../templates/media/skills/publish/scripts/convert_schedule.py');

test('convert_schedule：computer 按电脑时区算', { skip: (!existsSync(script) && '独立导出的 platform 仓库不含外部模板') || (process.platform === 'win32' && 'Windows 上不适用') }, () => {
  const [cmd, ...pre] = [python()].flat();
  const out = JSON.parse(execFileSync(cmd, [...pre, script, '2030-01-02 09:00', '--timezone', 'Asia/Shanghai'], { encoding: 'utf8', env: { ...process.env, TZ: 'America/Los_Angeles' } }));
  assert.equal(out.local.time, '09:00');
  assert.deepEqual([out.computer.date, out.computer.time], ['2030-01-01', '17:00']);
});
