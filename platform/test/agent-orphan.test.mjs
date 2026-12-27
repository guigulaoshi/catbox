// Agent 进程自成一组：起它的进程退了要连它一起收；来不及收的（被强杀），下次照账本清掉
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { reapStale } from '../lib/agent/proc.mjs';

const proc = pathToFileURL(path.join(import.meta.dirname, '../lib/agent/proc.mjs')).href;
const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
const gone = async pid => { for (const end = Date.now() + 15000; alive(pid);) { assert.ok(Date.now() < end, `进程 ${pid} 还在`); await new Promise(r => setTimeout(r, 20)); } };

// 起一个「主服务」：它用 spawnLines 起一个赖着不走的子进程，报出进程号
async function parent(dir, end) {
  const kid = path.join(dir, 'kid.mjs');
  await writeFile(kid, "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000); console.log(JSON.stringify({ pid: process.pid }));");
  const code = `const { spawnLines, usePidBook } = await import(${JSON.stringify(proc)}); usePidBook(${JSON.stringify(path.join(dir, 'pids.json'))});
    spawnLines(process.execPath, [${JSON.stringify(kid)}], { onMessage: m => { console.log(m.pid); ${end} } }); setInterval(() => {}, 1000);`;
  const p = spawn(process.execPath, ['--input-type=module', '-e', code], { stdio: ['ignore', 'pipe', 'inherit'] });
  const pid = await new Promise((ok, no) => { p.stdout.once('data', d => ok(Number(String(d).trim()))); p.once('error', no); });
  return { p, pid };
}

for (const [name, end] of [['正常退出时一起收', 'process.exit(0);'], ['被强杀后照账本清', '']]) {
  test(name, { timeout: 40000 }, async t => {
    const dir = await mkdtemp(path.join(tmpdir(), 'catbox-orphan-'));
    let pid = 0;
    t.after(async () => { if (pid && alive(pid)) process.kill(pid, 'SIGKILL'); await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });
    const r = await parent(dir, end); pid = r.pid;
    if (!end) {
      r.p.kill('SIGKILL');
      await new Promise(ok => r.p.once('exit', ok));
      assert.ok(Object.keys(JSON.parse(await readFile(path.join(dir, 'pids.json'), 'utf8'))).includes(String(pid)));
      if (process.platform !== 'win32') assert.equal(reapStale(path.join(dir, 'pids.json')), 1);
      else if (alive(pid)) reapStale(path.join(dir, 'pids.json'));
    }
    await gone(pid);
  });
}
