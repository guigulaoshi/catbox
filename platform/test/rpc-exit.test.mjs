import assert from 'node:assert/strict';
import test from 'node:test';
import { createRpc } from '../lib/agent/proc.mjs';

const run = script => createRpc({ command: process.execPath, args: ['-e', script], cwd: process.cwd(), env: process.env }).call('initialize', {});

test('命令行起到一半就退出：报它最后那句错误，没写错误的才说退出了', async () => {
  await assert.rejects(run(`process.stdin.once('data', () => { console.error('warming up\\nNot logged in'); process.exit(1); })`), { message: 'Not logged in' });
  await assert.rejects(run(`process.stdin.once('data', () => process.exit(1))`), { message: 'Agent 退出了' });
});
