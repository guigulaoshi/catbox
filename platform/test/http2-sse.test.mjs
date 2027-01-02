// 外网口（4502）启用 HTTP/2（并兼容 HTTP/1.1）：
// 1. 单条 HTTP/2 连接上并发 10 条 SSE（平台事件流 + /term/ 代理 + /svc/ 代理）不占满连接槽、不阻塞新请求；
// 2. 上游带 Connection/Transfer-Encoding 等 HTTP/1.1 逐跳头与客户端带 :authority/:method 等伪头时，双向代理均正常不报错；
// 3. 关闭 HTTP/2 SSE 流后上游连接及时断开，且 HTTP/1.1 客户端回退与 closeAllConnections 均正常。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import https from 'node:https';
import http2 from 'node:http2';
import net from 'node:net';
import { connect as tlsConnect } from 'node:tls';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { createPlatform } from '../lib/server.mjs';
import { createTermProxy } from '../lib/term-proxy.mjs';
import { createEvents } from '../core/events.mjs';
import { relayRequest } from '../lib/proxy-relay.mjs';
import { createSiteGate } from '../lib/site-gate.mjs';
import { createSvcProxy } from '../lib/svc-proxy.mjs';
import { selfTls } from '../lib/tls.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

const listen = (srv, host = '127.0.0.1') => new Promise((resolve, reject) => {
  srv.once('error', reject);
  srv.listen(0, host, () => resolve(srv.address().port));
});

const h2Req = (client, headers, body = null) => new Promise((resolve, reject) => {
  const req = client.request(headers);
  let status = 0, respHeaders = {};
  const chunks = [];
  req.on('response', h => { status = Number(h[':status'] || 0); respHeaders = h; });
  req.on('data', c => chunks.push(c));
  req.on('end', () => resolve({ status, headers: respHeaders, body: Buffer.concat(chunks).toString('utf8') }));
  req.on('error', reject);
  if (body !== null) req.end(body); else req.end();
});

const openH2Sse = (client, pathUrl) => new Promise((resolve, reject) => {
  const req = client.request({ ':path': pathUrl, ':method': 'GET', accept: 'text/event-stream', cookie: 'catbox_dev=deadbeef' });
  let status = 0, settled = false;
  req.on('response', h => { status = Number(h[':status'] || 0); });
  req.on('data', chunk => {
    if (settled) return;
    settled = true;
    resolve({ req, status, first: chunk.toString('utf8') });
  });
  req.on('error', e => { if (!settled) { settled = true; reject(e); } });
});

test('外网口启用 HTTP/2：10 路并发 SSE 不阻塞请求，双代理剥离伪头与逐跳头，支持 HTTP/1.1 回退', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'catbox-h2-'));
  let termUpClosed = 0, onTermUpClose = null;
  const termUp = http.createServer((req, res) => {
    if (req.url.startsWith('/api/agent/stream')) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
      res.write('data: {"op":"reset","items":[]}\n\n');
      req.on('close', () => { termUpClosed++; onTermUpClose?.(); });
      return;
    }
    if (req.url.startsWith('/api/open') && req.method === 'POST') {
      let buf = '';
      req.on('data', c => { buf += c; });
      req.on('end', () => {
        res.writeHead(200, { 'Content-Type': 'application/json', Connection: 'close' });
        res.end(JSON.stringify({ ok: true, auth: req.headers.authorization, got: buf }));
      });
      return;
    }
    res.writeHead(404); res.end();
  });
  const svcUp = http.createServer((req, res) => {
    if (req.url === '/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', Connection: 'keep-alive' });
      res.write(': svc-ok\n\n');
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json', Connection: 'keep-alive' });
    res.end(JSON.stringify({ svc: true, base: req.headers['x-catbox-base'] || '' }));
  });

  const termPort = await listen(termUp);
  const svcPort = await listen(svcUp);
  const tls = await selfTls(path.join(dir, 'tls'));

  const term = createTermProxy({ termInfo: async () => ({ port: termPort, token: 'secret' }) });
  const svc = createSvcProxy({ allowedPorts: async () => new Set([svcPort]) });
  const { site, activeConns } = createPlatform({
    devices: { check: async t => (t === 'deadbeef' ? { id: 'd1', name: 'phone' } : null) },
    term,
    svc: Object.assign(svc, { match: (_req, url) => url.pathname.startsWith('/svc/') }),
    root: plat,
    tls,
    handlers: [
      ({ req, res, url, send }) => {
        if (url.pathname === '/api/events') {
          res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-store', Connection: 'keep-alive' });
          res.write(': ok\n\n');
          return true;
        }
        if (url.pathname === '/api/ping') { send(200, { ok: true, ver: req.httpVersion }); return true; }
        return false;
      },
    ],
  });

  const sitePort = await listen(site);
  const client = http2.connect(`https://127.0.0.1:${sitePort}`, { rejectUnauthorized: false });
  const streams = [];
  try {
    // 1. 同一条 HTTP/2 连接上并发打开 10 条 SSE（远超 HTTP/1.1 的 6 连接上限）
    for (let i = 0; i < 4; i++) streams.push(await openH2Sse(client, '/api/events'));
    for (let i = 0; i < 4; i++) streams.push(await openH2Sse(client, `/term/api/agent/stream?id=c${i}`));
    for (let i = 0; i < 2; i++) streams.push(await openH2Sse(client, `/svc/${svcPort}/events`));
    assert.equal(streams.length, 10);
    for (const s of streams) assert.equal(s.status, 200);
    const h2Live = activeConns().filter(c => c.remote && c.ver === '2.0');
    assert.ok(h2Live.length >= 10, `activeConns 应记录全部活跃 HTTP/2 长连接，实际 ${h2Live.length}`);

    // 2. 在 10 条 SSE 全开期间，普通 GET / POST / /term/ POST / /svc/ GET 均立即成功
    const ping = await h2Req(client, { ':path': '/api/ping', ':method': 'GET', cookie: 'catbox_dev=deadbeef' });
    assert.equal(ping.status, 200);
    assert.equal(JSON.parse(ping.body).ver, '2.0');

    const origin = `https://127.0.0.1:${sitePort}`;
    const openRes = await h2Req(client, {
      ':path': '/term/api/open?id=c1',
      ':method': 'POST',
      cookie: 'catbox_dev=deadbeef',
      origin,
      'x-catbox': '1',
      'content-type': 'application/json',
    }, JSON.stringify({ page: 'chat' }));
    assert.equal(openRes.status, 200, openRes.body);
    assert.equal(JSON.parse(openRes.body).auth, 'Bearer secret');

    const svcRes = await h2Req(client, { ':path': `/svc/${svcPort}/api`, ':method': 'GET', cookie: 'catbox_dev=deadbeef' });
    assert.equal(svcRes.status, 200, svcRes.body);
    assert.equal(JSON.parse(svcRes.body).base, `${origin}/svc/${svcPort}`);

    // 3. 关闭一条 /term/ SSE 流后，上游连接立即断开
    const before = termUpClosed;
    const closedUp = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('关闭 HTTP/2 SSE 流后上游未及时断开')), 2000);
      onTermUpClose = () => { if (termUpClosed > before) { clearTimeout(timer); onTermUpClose = null; resolve(); } };
    });
    streams[4].req.close();
    await closedUp;
    assert.ok(termUpClosed > before, '关闭 HTTP/2 SSE 流应立刻断开上游 term 连接');

    // 4. HTTP/1.1 客户端回退照常可用（allowHTTP1: true）
    const h1 = await new Promise((resolve, reject) => {
      const r = https.get({ host: '127.0.0.1', port: sitePort, path: '/api/ping', rejectUnauthorized: false, headers: { cookie: 'catbox_dev=deadbeef' } }, res => {
        let data = '';
        res.on('data', c => { data += c; });
        res.on('end', () => resolve({ status: res.statusCode, body: data }));
      });
      r.on('error', reject);
    });
    assert.equal(h1.status, 200);
    assert.equal(JSON.parse(h1.body).ver, '1.1');

    // 5. 在仍有活跃 HTTP/2 SSE 时，site.close() + closeAllConnections() 能立刻收完不卡住
    const closed = new Promise(r => site.close(r));
    site.closeAllConnections();
    await Promise.race([closed, new Promise((_, rej) => setTimeout(() => rej(new Error('site.close 超时')), 2000))]);
  } finally {
    for (const s of streams) { try { s.req.close(); } catch { /* ignore */ } }
    try { client.close(); } catch { /* ignore */ }
    termUp.close(); termUp.closeAllConnections?.();
    svcUp.close(); svcUp.closeAllConnections?.();
    if (site.listening) { site.close(); site.closeAllConnections?.(); }
    await rm(dir, { recursive: true, force: true });
  }
});

// 只有外网口的一份：devices.check 和 termInfo 能拖慢，几个时限改短
async function siteOnly({ wait = {}, handlers = [], ...opt } = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), 'catbox-h2b-'));
  const ups = new Set(), bodies = [];
  const termUp = http.createServer((req, res) => {
    if (req.method === 'POST') { const b = { size: 0, done: false, aborted: false }; bodies.push(b); req.on('data', c => { b.size += c.length; }); req.on('end', () => { b.done = req.complete; res.end('{}'); }); req.on('close', () => { b.aborted = !req.complete; }); req.on('error', () => {}); return; }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write('data: {}\n\n'); ups.add(res); res.on('close', () => ups.delete(res));
  });
  const port = await listen(termUp);
  const { site } = createPlatform({
    devices: { check: async t => { await wait.check; return t === 'deadbeef' ? { id: 'd1', name: 'phone' } : null; }, pairPin: async () => null },
    term: createTermProxy({ termInfo: async () => { await wait.info; return { port, token: 's' }; } }),
    root: plat, tls: await selfTls(path.join(dir, 'tls')), handlers, ...opt,
  });
  const sitePort = await listen(site), clients = [], socks = [];
  const until = async (ok, why, ms = 4000) => { for (const end = Date.now() + ms; Date.now() < end;) { if (await ok()) return; await new Promise(r => setTimeout(r, 15)); } assert.fail(why); };
  return {
    site, sitePort, ups, bodies, until,
    h2() { const c = http2.connect(`https://127.0.0.1:${sitePort}`, { rejectUnauthorized: false }); c.on('error', () => {}); clients.push(c); return c; },
    raw(text) { const s = tlsConnect({ host: '127.0.0.1', port: site.address().port, rejectUnauthorized: false, ALPNProtocols: ['http/1.1'] }, () => s.write(text)); s.on('error', () => {}); s.resume(); socks.push(s); return s; },
    async close() { for (const c of clients) c.destroy(); for (const s of socks) s.destroy(); for (const s of [site, termUp]) { s.close(); s.closeAllConnections?.(); } await rm(dir, { recursive: true, force: true }); },
  };
}
const as = (p, more = {}) => ({ ':path': p, ':method': 'GET', cookie: 'catbox_dev=deadbeef', ...more });

test('HTTP/2：认设备、等口令的工夫里对方走了，不留下上游流和事件连接', async () => {
  const wait = {}, events = createEvents();
  const s = await siteOnly({ wait, handlers: [ctx => events.handle(ctx)] });
  try {
    const c = s.h2();
    for (const key of ['check', 'info']) {
      let go; wait[key] = new Promise(r => { go = r; });
      const reqs = [1, 2, 3].map(i => c.request(as(`/term/api/agent/stream?id=${i}`)));
      if (key === 'check') reqs.push(c.request(as('/api/events', { accept: 'text/event-stream' })));
      for (const r of reqs) r.on('error', () => {});
      await new Promise(r => c.ping(r));   // 请求都到了
      const gone = reqs.map(r => new Promise(ok => r.once('close', ok)));
      for (const r of reqs) r.close(http2.constants.NGHTTP2_CANCEL);
      await Promise.all(gone); await new Promise(r => c.ping(r));
      go(); wait[key] = null;
      // 后来的两条先后接上了：前面走了的要是还去接上游，早该接上了
      const live = [];
      for (const n of [1, 2]) { const ok = c.request(as('/term/api/agent/stream?id=live')); ok.on('error', () => {}); ok.resume(); live.push(ok); await s.until(() => s.ups.size >= n, '还在的接上'); }
      assert.equal(s.ups.size, 2, `${key}：走了的不该留着上游`);
      assert.equal(events.clientCount(), 0);
      for (const x of live) x.close();
      await s.until(() => s.ups.size === 0, '关掉的也收了');
    }
  } finally { await s.close(); }
});

test('外面的口要关时，HTTP/1.1 的半截请求、长连接也断得掉，随后还能再开', async () => {
  const s = await siteOnly({ handlers: [({ res, url }) => { if (url.pathname !== '/api/events') return false; res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write(': ok\n\n'); return true; }] });
  let want = true;
  const gate = createSiteGate({ server: s.site, port: s.sitePort, host: '127.0.0.1', need: () => want, graceMs: 100 });
  try {
    for (const text of ['GET /api/ping HTTP/1.1\r\nHost: x\r\n', 'POST /api/x HTTP/1.1\r\nHost: x\r\nContent-Length: 100\r\n\r\nabc', 'GET /api/events HTTP/1.1\r\nHost: x\r\nCookie: catbox_dev=deadbeef\r\n\r\n']) {
      const sock = s.raw(text); await new Promise(r => sock.once('secureConnect', r));
      await s.until(() => new Promise(r => s.site.getConnections((_e, n) => r(n > 0))), '连上');
      want = false;
      assert.equal(await Promise.race([gate.sync(), new Promise(r => setTimeout(() => r('卡住'), 2500))]), false, text.slice(0, 20));
      want = true;
      assert.equal(await gate.sync(), true);
    }
  } finally { await s.close(); }
});

test('HTTP/2：空着的连接到时收掉、有流又答得上话的留着；没配对的半截请求掐得断；传到一半断了不算传完（写没写长度都一样）', async () => {
  const s = await siteOnly({ h2TickMs: 60, guestMs: 100, cutMs: 200 });
  try {
    const idle = s.h2(), busy = s.h2();
    const stream = busy.request(as('/term/api/agent/stream?id=1')); stream.on('error', () => {}); stream.resume();
    await s.until(() => idle.closed || idle.destroyed, '空着的没收');
    assert.equal(busy.closed || busy.destroyed, false);

    const up = busy.request(as('/term/api/agent/file?id=1', { ':method': 'POST', origin: `https://127.0.0.1:${s.sitePort}`, 'x-catbox': '1' })); up.on('error', () => {});
    up.write(Buffer.alloc(50000));
    await s.until(() => s.bodies[0]?.size === 50000, '传到一半');
    up.destroy();   // 跟浏览器一样只发重置；Node 的 close() 会先补一个正常收尾，那就真成传完了
    await s.until(() => s.bodies[0].aborted, '上游没认出断了');
    assert.equal(s.bodies[0].done, false);

    // 写了长度的也一样
    const sized = busy.request(as('/term/api/agent/file?id=1', { ':method': 'POST', origin: `https://127.0.0.1:${s.sitePort}`, 'x-catbox': '1', 'content-length': '90000' })); sized.on('error', () => {});
    sized.write(Buffer.alloc(50000));
    await s.until(() => s.bodies[1]?.size === 50000, '传到一半');
    sized.destroy();
    await s.until(() => s.bodies[1].aborted, '上游没认出断了');
    assert.equal(s.bodies[1].done, false);

    // 真的走到配对那一步、只发了半截的：到时回 408，再过一会儿连流一起掐掉
    const guest = busy.request({ ':path': '/api/devices/pin', ':method': 'POST', 'x-catbox': '1', origin: `https://127.0.0.1:${s.sitePort}` }); guest.on('error', () => {}); guest.resume();
    let status = 0; guest.on('response', h => { status = h[':status']; });
    guest.write('{"a":');
    await s.until(() => guest.closed || guest.destroyed, '没配对的半截请求还占着');
    assert.deepEqual([status, guest.rstCode], [408, http2.constants.NGHTTP2_CANCEL]);
  } finally { await s.close(); }
});

test('HTTP/2：发到一半断了要带错误码收流，对方才看得出没发完（对话流、项目服务、平台自己的接口，压不压缩都一样）', async () => {
  const half = new Set(), up = http.createServer((_q, r) => { r.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': 1000 }); r.write('x'); half.add(r); });
  const port = await listen(up), svc = Object.assign(createSvcProxy({ allowedPorts: async () => new Set([port]) }), { match: (_q, url) => url.pathname.startsWith('/svc/') });
  let fail; const gate = () => new Promise((_, no) => { fail = () => no(new Error('读到一半坏了')); });
  const s = await siteOnly({ svc, handlers: [async ({ res, url }) => { if (url.pathname !== '/api/half') return false; res.writeHead(200, { 'Content-Type': 'application/json' }); res.write('{"a":['); await gate(); return true; }] });
  try {
    const c = s.h2(), open = (p, more) => { const q = c.request(as(p, more)), one = { rst: null, began: false }; q.on('error', () => {}); q.on('response', () => { one.began = true; }); q.on('close', () => { one.rst = q.rstCode; }); q.resume(); return one; };
    const ends = async (p, cut, more) => { const one = open(p, more); await s.until(() => one.began, `${p} 开始回`); cut(); await s.until(() => one.rst !== null, `${p} 收了`); assert.equal(one.rst, http2.constants.NGHTTP2_INTERNAL_ERROR, p); };
    // 服务好好关掉连接、进程崩了被系统重置，两种断法都算
    for (const cut of [r => r.destroy(), r => r.socket.resetAndDestroy()]) {
      await ends('/term/api/agent/stream?id=1', () => { for (const r of s.ups) cut(r); });
      await ends(`/svc/${port}/file`, () => { for (const r of half) { half.delete(r); cut(r); } });
    }
    await ends('/api/half', () => fail());
    await ends('/api/half', () => fail(), { 'accept-encoding': 'gzip' });
  } finally { await s.close(); up.closeAllConnections(); up.close(); }
});

test('relayRequest：写了长度、收到的字节不够就报「收完了」的，不让上游当成传完', async () => {
  const body = [], ups = http.createServer((req, res) => { const b = { done: false, cut: false }; body.push(b); req.resume(); req.on('end', () => { b.done = req.complete; res.end(); }); req.on('close', () => { b.cut = !req.complete; }); req.on('error', () => {}); });
  const port = await listen(ups);
  try {
    for (const [len, full] of [['10', false], ['5', true]]) {
      const req = Object.assign(new PassThrough(), { httpVersionMajor: 2, headers: { 'content-length': len }, complete: true }), res = new PassThrough();
      const up = http.request({ host: '127.0.0.1', port, method: 'POST', headers: { 'content-length': len } }); up.on('error', () => {}); up.on('response', r => r.resume());
      relayRequest(req, res, up); up.flushHeaders(); req.write('12345');
      const n = body.length; for (const end = Date.now() + 4000; body.length === n && Date.now() < end;) await new Promise(r => setImmediate(r));
      req.end();
      for (const end = Date.now() + 4000; !(body[n].done || body[n].cut) && Date.now() < end;) await new Promise(r => setImmediate(r));
      up.destroy();
      assert.deepEqual([body[n].done, body[n].cut], [full, !full], `写了 ${len}、发了 5`);
    }
  } finally { ups.closeAllConnections(); ups.close(); }
});

test('HTTP/2：开着流、对方却再没一个字节来的（换了网、半断）：到时断开，上游也收掉', async () => {
  const s = await siteOnly({ h2TickMs: 60 }), socks = [];
  let mute = false;
  const mid = net.createServer(a => { const b = net.connect(s.sitePort, '127.0.0.1'); socks.push(a, b); for (const x of [a, b]) x.on('error', () => {}); a.on('data', d => { if (!mute) b.write(d); }); b.on('data', d => { if (!mute) a.write(d); }); b.on('close', () => a.destroy()); });
  const port = await listen(mid), c = http2.connect(`https://127.0.0.1:${port}`, { rejectUnauthorized: false }); c.on('error', () => {});
  try {
    const r = c.request(as('/term/api/agent/stream?id=1')); r.on('error', () => {}); r.resume();
    await s.until(() => s.ups.size === 1, '接上');
    mute = true;
    await s.until(() => s.ups.size === 0, '半断的还留着上游');
  } finally { c.destroy(); for (const x of socks) x.destroy(); mid.close(); await s.close(); }
});
