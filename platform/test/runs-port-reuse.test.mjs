// 临时进程：端口换了主人不误收
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createRuns } from '../core/runs.mjs';
import { killTree } from '../lib/os.mjs';

const temp = name => mkdtempSync(path.join(tmpdir(), `cb-${name}-`));

test('登记的进程没了、端口给了别的程序：只划掉登记，不收别人的', async () => {
  const child = spawn(process.execPath, ['-e', 'const s=require("http").createServer().listen(0,"127.0.0.1",()=>console.log(s.address().port))'], { stdio: ['ignore', 'pipe', 'ignore'] });
  const home = temp('runs');
  try {
    const port = Number(await new Promise(r => child.stdout.once('data', d => r(String(d).trim()))));
    const long = Date.now() - 10 * 60e3, book = path.join(home, 'runs.json');
    let clock = Date.now();
    writeFileSync(book, JSON.stringify({ r1: { id: 'r1', from: 'p', name: 'dev', command: 'x', cwd: home, port, pid: 999999, idle: 15, at: long, reg: long } }));
    const runs = createRuns({ home, rootDir: path.join(home, 'none'), now: () => clock, rows: async () => [], tree: { nodes: async () => [{ id: 'p', name: 'p', dir: home }], find: async () => ({ id: 'p' }) } });
    await runs.sweep(); clock += 16 * 60e3; await runs.sweep();
    assert.equal(JSON.parse(readFileSync(book, 'utf8')).r1, undefined);
    assert.equal(child.exitCode, null);
    // 之前见过它在这个端口上听的，还算自己的：起它的那层先退了也照样收得到
    writeFileSync(book, JSON.stringify({ r2: { id: 'r2', from: 'p', name: 'dev', command: 'x', cwd: home, port, pid: 999999, portPids: [child.pid], idle: 15, at: long, reg: long } }));
    await runs.sweep(); clock += 16 * 60e3; await runs.sweep();
    if (child.exitCode === null && child.signalCode === null) await once(child, 'exit');
  } finally {
    if (child.exitCode === null && child.signalCode === null) killTree(child.pid, 'SIGKILL');
    rmSync(home, { recursive: true, force: true, maxRetries: 3 });
  }
});
