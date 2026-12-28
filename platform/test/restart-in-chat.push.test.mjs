// 在对话里重启：Agent 跑的命令和它同一个进程组，停对话服务时连这一组一起硬收。重启脚本要先挪出去，不然死在半路、两个服务没人再起
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const plat = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const start = path.join(plat, 'bin', 'start.mjs');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const freePort = () => new Promise(r => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => r(port)); }); });
const up = p => fetch(`http://127.0.0.1:${p}/api/ping`, { signal: AbortSignal.timeout(1000) }).then(() => true, () => false);
const until = async (ok, ms) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(200)) if (await ok()) return true; return false; };

test('在对话里跑 all：对话服务连 Agent 整组硬收，重启照样做完，两个服务都起回来', { timeout: 90000 }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'restart-in-chat-'));
  const home = path.join(top, 'home'), run = path.join(home, 'run'), chats = path.join(top, 'chats'), tpl = path.join(top, 'templates');
  await Promise.all([run, chats, tpl].map(d => mkdir(d, { recursive: true })));
  const [port, chatPort, sitePort] = [await freePort(), await freePort(), await freePort()];
  const env = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('CATBOX_'))), CATBOX_STAGING: '1', CATBOX_HOME: home, CATBOX_DATA: home, CATBOX_CHATS: chats, CATBOX_TEMPLATES: tpl,
    CATBOX_PORT: String(port), CATBOX_CHAT_PORT: String(chatPort), CATBOX_SITE_PORT: String(sitePort) };
  // 旧的对话服务：底下一个自成一组的 Agent，Agent 直接跑重启；被请退出时把那一组硬收掉再退
  const agent = path.join(top, 'agent.mjs'), host = path.join(top, 'host.mjs');
  await writeFile(agent, `import { spawn } from 'node:child_process';
spawn(process.execPath, [${JSON.stringify(start)}, 'all', '--force'], { stdio: 'ignore', env: { ...process.env, CATBOX_EDIT_ID: 'demo' } });
setInterval(() => {}, 1000);`);
  await writeFile(host, `import http from 'node:http'; import { spawn } from 'node:child_process'; import { killTree } from ${JSON.stringify(pathToFileURL(path.join(plat, 'lib', 'os.mjs')).href)};
let kid = null;
const bye = () => { if (kid) killTree(kid.pid, 'SIGKILL'); process.exit(0); };
process.on('SIGTERM', bye);
http.createServer((q, r) => { r.setHeader('Content-Type', 'application/json'); r.end('{"ok":true,"sessions":[]}'); if (q.url === '/api/quit') setTimeout(bye, 50); })
  .listen(${chatPort}, '127.0.0.1', () => { kid = spawn(process.execPath, [${JSON.stringify(agent)}], { detached: true, stdio: 'ignore', windowsHide: true }); });`);
  await writeFile(path.join(run, 'term.json'), JSON.stringify({ port: chatPort, token: 'old' }));
  const old = spawn(process.execPath, [host], { stdio: 'ignore', env });
  try {
    assert.ok(await until(() => old.exitCode !== null || old.signalCode !== null, 30000), '旧的对话服务被收了');
    const back = await until(async () => await up(port) && await up(chatPort), 30000);
    assert.ok(back, `两个服务都要起回来：${await readFile(path.join(home, 'logs', 'start.log'), 'utf8').catch(() => '没有 start.log')}`);
  } finally {
    old.kill('SIGKILL');
    await new Promise(r => execFile(process.execPath, [start, 'stop'], { env }, () => r()));
    await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
