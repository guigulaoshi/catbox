// 对话服务重启时收上次留下的 Agent 进程：进程号会被系统复用，只收登记前后一分钟内起的那个，不收后来拿到同一个号的别的程序
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { reapStale } from '../lib/agent/proc.mjs';
import { IS_WIN, killTree, startedAt } from '../lib/os.mjs';
import { until } from './_until.mjs';

const gone = p => until(() => p.exitCode !== null || p.signalCode !== null, '登记过的进程收掉');

test('Agent 进程账本：号被登记以后才起的程序占着的不收，登记时起的照收', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'pidbook-'));
  const book = path.join(dir, 'pids.json');
  const later = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], { stdio: 'ignore', detached: !IS_WIN, windowsHide: true });
  const mine = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], { stdio: 'ignore', detached: !IS_WIN, windowsHide: true });
  try {
    // 等两个进程都在进程表里查得到
    for (let i = 0; i < 100 && !(startedAt(later.pid) && startedAt(mine.pid)); i++) await new Promise(r => setImmediate(r));
    writeFileSync(book, JSON.stringify({
      [later.pid]: { cmd: process.execPath, at: Date.now() - 10 * 60e3 },
      [mine.pid]: { cmd: process.execPath, at: Date.now() },
    }));
    assert.equal(reapStale(book), 1, '只收一个');
    await gone(mine);
    assert.equal(later.exitCode, null, '后来拿到同一个号的没收');
    assert.equal(later.signalCode, null, '后来拿到同一个号的没收');
  } finally {
    for (const p of [later, mine]) killTree(p.pid, 'SIGKILL');
    rmSync(dir, { recursive: true, force: true });
  }
});
