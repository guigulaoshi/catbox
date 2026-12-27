// 起服务时端口已被占：是别的程序或另一套猫窝就说清楚、退出码 1，不把别人的网址当成装好了
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import http from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { homeTag } from '../lib/home-tag.mjs';

const start = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../bin/start.mjs');
const listen = handler => new Promise(r => { const s = http.createServer(handler); s.listen(0, '127.0.0.1', () => r(s)); });
const run = env => new Promise(r => execFile(process.execPath, [start], { env: { ...process.env, ...env } }, (err, out, errOut) => r({ code: err?.code ?? 0, out: out + errOut })));

test('端口被别的程序或另一套猫窝占着：说清楚并退出 1；是自己这一套照常给网址', async () => {
  const home = await mkdtemp(path.join(tmpdir(), 'start-port-'));
  let reply = { ok: true, tag: 'someoneelse' };
  const main = await listen((req, res) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(req.url === '/api/ping' ? JSON.stringify(reply) : '{}'); });
  let chatStatus = 200;
  const chat = await listen((req, res) => { res.writeHead(chatStatus); res.end('x'); });
  const env = { CATBOX_HOME: home, CATBOX_PORT: String(main.address().port), CATBOX_CHAT_PORT: String(chat.address().port) };
  try {
    let r = await run(env);
    assert.equal(r.code, 1);
    assert.match(r.out, /另一套猫窝/);
    reply = { nope: 1 };
    r = await run(env);
    assert.equal(r.code, 1);
    assert.match(r.out, /别的程序/);
    reply = { ok: true, tag: homeTag(home) };
    r = await run(env);
    assert.equal(r.code, 0);
    assert.match(r.out, /CatBox：http:\/\/127\.0\.0\.1:/);
    reply = { ok: true };
    assert.equal((await run(env)).code, 0, '老版本没有 tag 的不拦');
    chatStatus = 401;   // 对话口上是另一套的对话服务：不认这一套的口令
    r = await run(env);
    assert.equal(r.code, 1);
    assert.match(r.out, /对话服务）被另一套/);
  } finally { main.close(); chat.close(); await rm(home, { recursive: true, force: true }); }
});
