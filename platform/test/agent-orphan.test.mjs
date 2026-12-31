// Agent 进程自成一组：起它的进程退了要连它一起收；来不及收的（被强杀），下次照账本清掉
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { reapStale, spawnLines } from '../lib/agent/proc.mjs';
import { until } from './_until.mjs';

const proc = pathToFileURL(path.join(import.meta.dirname, '../lib/agent/proc.mjs')).href;
const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };
const gone = pid => until(() => !alive(pid), `进程 ${pid} 收掉`);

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

// Agent 跑命令多半给每条单独一个进程组：收 Agent 时要一起收，不然重启后接着做，同一条命令就有两份在跑
const KID = "const { spawn } = await import('node:child_process'); const c = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore' }); console.log(JSON.stringify({ cmd: c.pid, me: process.pid })); setInterval(() => {}, 1000);";
const nix = { skip: process.platform === 'win32' && 'Windows 上按父子关系整棵收', timeout: 40000 };
test('收 Agent 时，它另开进程组跑着的命令一起收', nix, async t => {
  let ids; const got = new Promise(r => { ids = r; });
  const a = spawnLines(process.execPath, ['--input-type=module', '-e', KID], { env: process.env, onMessage: ids });
  const { cmd, me } = await got;
  t.after(() => { for (const p of [cmd, me]) if (alive(p)) process.kill(p, 'SIGKILL'); });
  assert.ok(alive(cmd));
  a.kill();
  await gone(me); await gone(cmd);
});
test('对话服务被强杀：Agent 起的命令记在账本里，下次起来照着收', nix, async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'catbox-sides-')), book = path.join(dir, 'pids.json');
  const code = `const { noteSides, spawnLines, usePidBook } = await import(${JSON.stringify(proc)}); usePidBook(${JSON.stringify(book)});
    spawnLines(process.execPath, ['--input-type=module', '-e', ${JSON.stringify(KID)}], { env: process.env, onMessage: async m => { await noteSides(); console.log(JSON.stringify(m)); } }); setInterval(() => {}, 1000);`;
  const p = spawn(process.execPath, ['--input-type=module', '-e', code], { stdio: ['ignore', 'pipe', 'inherit'] });
  const { cmd, me } = JSON.parse(String(await new Promise(r => p.stdout.once('data', r))));
  t.after(async () => { for (const x of [cmd, me]) if (alive(x)) process.kill(x, 'SIGKILL'); await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });
  p.kill('SIGKILL'); await new Promise(ok => p.once('exit', ok));
  process.kill(me, 'SIGKILL'); await gone(me);   // Agent 自己也没了，只剩那条命令
  assert.ok(alive(cmd));
  reapStale(book);
  await gone(cmd);
});

test('请对话服务自己退：老版本退的时候不收 Agent 正在跑的命令，由这边收掉，不留着跟续跑的撞上', nix, async t => {
  const { askChatQuit } = await import('../core/down-plan.mjs'), net = await import('node:net');
  const home = await mkdtemp(path.join(tmpdir(), 'catbox-oldquit-'));
  // 装成老版本：叫它退就退，底下另开进程组的命令不管
  const code = "const { spawn } = require('node:child_process'); const c = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore' }); const s = require('node:http').createServer((q, r) => { r.end('{}', () => process.exit(0)); }).listen(0, '127.0.0.1', () => console.log(JSON.stringify({ port: s.address().port, cmd: c.pid })));";
  const old = spawn(process.execPath, ['-e', code], { stdio: ['ignore', 'pipe', 'inherit'] });
  const { port, cmd } = JSON.parse(String(await new Promise(r => old.stdout.once('data', r))));
  t.after(async () => { for (const p of [old.pid, cmd]) if (alive(p)) process.kill(p, 'SIGKILL'); await rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });
  await mkdir(path.join(home, 'run')); await writeFile(path.join(home, 'run', 'term.json'), JSON.stringify({ port, token: 't' }));
  assert.ok(alive(cmd));
  const isUp = p => new Promise(r => { const s = net.connect(p, '127.0.0.1'); s.once('connect', () => { s.destroy(); r(true); }); s.once('error', () => r(false)); });
  assert.equal(await askChatQuit({ home, port, isUp }), true);
  assert.equal(alive(cmd), false, '命令一起收了');
});
