// 慢网（移动网络、机上 WiFi）：外网口压缩着发、没变的不重发、实时推送不压；新网页引用了旧服务清单里没有的文件也照发，外壳不会整个起不来
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import https from 'node:https';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Readable } from 'node:stream';
import { gunzipSync } from 'node:zlib';
import { createPlatform } from '../lib/server.mjs';
import { selfTls } from '../lib/tls.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const big = JSON.stringify({ list: Array.from({ length: 4000 }, (_, i) => `第 ${i} 条`) });

async function setup() {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-slow-'));
  const { server, site } = createPlatform({
    devices: { check: async () => ({ id: 'd1' }) }, term: () => {}, root: plat, tls: await selfTls(top),
    pages: { '/': 'web/shell.html', '/shell.js': 'web/shell.js' },   // 故意不写 outbox.js：当自己是旧服务
    handlers: [({ url, res, send }) => {
      if (url.pathname === '/api/big') { send(200, JSON.parse(big)); return true; }
      if (url.pathname === '/api/pipe') { res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(big) }); Readable.from(Buffer.from(big).toString('latin1').match(/[^]{1,900}/g).map(x => Buffer.from(x, 'latin1'))).pipe(res); return true; }
      if (url.pathname === '/api/live') { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write('data: 1\n\n'); return true; }
      if (url.pathname === '/api/clip') { res.writeHead(200, { 'Content-Type': 'video/mp4' }); res.end(Buffer.alloc(5000)); return true; }
      return false;
    }],
  });
  await Promise.all([server, site].map(s => new Promise(r => s.listen(0, '127.0.0.1', r))));
  const ask = (s, at, headers = {}, method = 'GET') => new Promise((resolve, reject) => {
    const q = (s === site ? https : http).request({ host: '127.0.0.1', port: s.address().port, path: at, method, headers, rejectUnauthorized: false, agent: false }, r => {
      const got = [];
      r.on('data', c => { got.push(c); if (at === '/api/live') { q.destroy(); resolve({ status: r.statusCode, headers: r.headers, body: Buffer.concat(got) }); } });
      r.on('end', () => resolve({ status: r.statusCode, headers: r.headers, body: Buffer.concat(got) }));
    });
    q.on('error', reject); q.end();
  });
  const close = async () => { for (const s of [server, site]) { s.closeAllConnections(); await new Promise(r => s.close(r)); } await rm(top, { recursive: true, force: true }); };
  return { server, site, ask, close };
}
const GZ = { 'Accept-Encoding': 'gzip, br' };

test('外网口：文字类压缩着发、内容不变；视频、实时推送、不收压缩的照原样；本机口不压', async () => {
  const s = await setup();
  try {
    const src = await readFile(path.join(plat, 'web/shell.js'));
    const js = await s.ask(s.site, '/shell.js', GZ);
    assert.equal(js.headers['content-encoding'], 'gzip');
    assert.ok(js.body.length < src.length / 2, `${src.length} 压到 ${js.body.length}`);
    assert.deepEqual(gunzipSync(js.body), src);
    for (const at of ['/api/big', '/api/pipe']) {
      const r = await s.ask(s.site, at, GZ);
      assert.equal(r.headers['content-encoding'], 'gzip', at);
      assert.equal(r.headers['content-length'], undefined, '压完长度变了，不能带原来的长度');
      assert.equal(gunzipSync(r.body).toString(), big, at);
    }
    const live = await s.ask(s.site, '/api/live', GZ);
    assert.equal(live.headers['content-encoding'], undefined);
    assert.equal(live.body.toString(), 'data: 1\n\n', '推送一条到一条，不攒着');
    assert.equal((await s.ask(s.site, '/api/clip', GZ)).headers['content-encoding'], undefined);
    assert.equal((await s.ask(s.site, '/api/big')).body.toString(), big);
    assert.equal((await s.ask(s.site, '/api/big', { 'Accept-Encoding': 'gzip;q=0' })).headers['content-encoding'], undefined);
    assert.equal((await s.ask(s.site, '/shell.js', GZ, 'HEAD')).body.length, 0);
    assert.equal((await s.ask(s.server, '/shell.js', GZ)).headers['content-encoding'], undefined);
  } finally { await s.close(); }
});

test('脚本带版本号：没变回 304 不重发，变了整份给；页面每次整份', async () => {
  const s = await setup();
  try {
    const first = await s.ask(s.site, '/shell.js', GZ);
    assert.ok(first.headers.etag);
    const again = await s.ask(s.site, '/shell.js', { ...GZ, 'If-None-Match': first.headers.etag });
    assert.equal(again.status, 304);
    assert.equal(again.body.length, 0);
    assert.equal((await s.ask(s.site, '/shell.js', { ...GZ, 'If-None-Match': 'W/"old"' })).status, 200);
    assert.equal((await s.ask(s.site, '/', GZ)).headers.etag, undefined);
  } finally { await s.close(); }
});

test('新网页配旧服务：外壳引用的脚本不在清单里也照发；目录外的、没有的还是 404', async () => {
  const s = await setup();
  try {
    const used = [...(await readFile(path.join(plat, 'web/shell.js'), 'utf8')).matchAll(/^import\b[^'"]*['"](\/[\w.-]+)['"]/gm)].map(m => m[1]);
    assert.ok(used.length, '外壳有引用别的脚本');
    for (const at of used) {
      const r = await s.ask(s.site, at);
      assert.equal(r.status, 200, at);
      assert.match(r.headers['content-type'], /^text\/javascript/);
    }
    for (const at of ['/no-such.js', '/server.mjs', '/package.json', '/..%2fserver.js', '/shell.html']) assert.equal((await s.ask(s.site, at)).status, 404, at);
  } finally { await s.close(); }
});
