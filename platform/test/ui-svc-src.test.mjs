// 模板服务的页经 /svc/<端口>/ 打开（手机都是这样）：脚本里设的图片、视频、内嵌页地址都走带前缀的，来源页认不出时也取得到；内嵌页、跳走的整页自己也带前缀
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createCatbox } from '../server.mjs';
import { shimWay } from '../lib/svc-proxy.mjs';
import { openBrowser } from './_browser.mjs';

const browser = await openBrowser();
test.after(() => browser?.close());
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

test('注入的脚本怎么放：许内嵌的写进页面，只许同源文件的引文件，都不许的不注入', () => {
  for (const [csp, way] of [['', 'inline'], ["frame-ancestors 'self'", 'inline'], ["default-src 'self'; script-src 'self' 'unsafe-inline'", 'inline'], ["default-src 'self'; script-src 'self'", 'file'], ["default-src 'self'", 'file'], ["script-src 'self' 'unsafe-inline' 'nonce-ab'", 'file'], ["default-src 'none'; style-src 'self'", ''], ["default-src 'self'; script-src 'none'", ''], ["sandbox allow-scripts; default-src 'none'; script-src http://x/ 'unsafe-inline'", 'inline']]) assert.equal(shimWay(csp), way, csp);
});

for (const [name, csp] of [['', ''], ['（页面不许内嵌脚本）', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-src *; frame-ancestors http://127.0.0.1:*"]]) test(`经转发打开的页面${name}：脚本设的 src、poster、srcset、setAttribute 都取得到，页面读回来还是原来写的；内嵌页和跳走的整页带上前缀；接口和事件流也带`, { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-svcsrc-')), home = path.join(top, 'home'), proj = path.join(top, 'p'), got = [];
  await mkdir(home); await mkdir(proj);
  const html = (res, body) => { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Referrer-Policy': 'no-referrer', ...(csp ? { 'Content-Security-Policy': csp } : {}) }); res.end(`<!doctype html><html><head></head><body>${body}</body></html>`); };
  const up = http.createServer((req, res) => {
    got.push(req.url);
    if (req.url === '/') return html(res, '<div id="box"></div>');
    if (req.url === '/inner') return html(res, '<script src="/inner.js"></script>');
    if (req.url === '/inner.js') { res.writeHead(200, { 'Content-Type': 'text/javascript' }); return res.end(`const i = new Image(); i.referrerPolicy = "no-referrer"; i.onload = () => { document.title = "内嵌好了"; }; i.src = "/api/inner.png"; document.body.append(i);`); }
    if (req.url === '/api/stream') { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); return res.write('data: 好\n\n'); }
    if (req.url === '/api/say') { res.writeHead(200, { 'Content-Type': 'text/plain' }); return res.end('有'); }
    if (req.url === '/next') return html(res, '<p>到了</p>');
    if (req.url.includes('.png')) { res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' }); return res.end(PNG); }
    res.writeHead(404); res.end();
  });
  await new Promise(r => up.listen(0, '127.0.0.1', r));
  const port = up.address().port;
  await writeFile(path.join(home, 'roots.json'), JSON.stringify([{ id: 'p', dir: proj }]));
  await writeFile(path.join(proj, 'catbox.json'), JSON.stringify({ name: '甲', tabs: [{ name: '页', url: `http://127.0.0.1:${port}/` }] }));
  const box = createCatbox({ home, selfDir: path.dirname(import.meta.dirname), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${box.server.address().port}`, P = `/svc/${port}`, page = await browser.newPage(), asked = [];
  page.on('request', r => { const u = new URL(r.url()); if (u.origin === base) asked.push(u.pathname); });
  try {
    await page.goto(`${base}${P}/`);
    const read = await page.evaluate(async ([P, png]) => {
      const box = document.getElementById('box'), out = {};
      const load = (name, make) => new Promise(ok => { const i = new Image(); i.referrerPolicy = 'no-referrer'; i.onload = () => { out[name] = i.getAttribute(name === 'srcset' ? 'srcset' : 'src'); ok(); }; i.onerror = () => { out[name] = '没取到'; ok(); }; make(i); box.append(i); });
      await load('prop', i => { i.src = '/api/prop.png'; });
      await load('attr', i => { i.setAttribute('src', '/api/attr.png'); });
      await load('srcset', i => { i.srcset = '/api/set.png 1x, /api/set2.png 2x'; });
      await load('gap', i => { i.srcset = '\n  /api/gap.png 1x'; });
      await load('url', i => { i.src = new URL('/api/url.png', location.href); });
      await load('abs', i => { i.src = `${location.origin}/api/abs.png`; });
      await load('kept', i => { i.src = `${P}/api/kept.png`; });
      await load('data', i => { i.src = `data:image/png;base64,${png}`; });
      out.say = await fetch('/api/say').then(r => r.text()); out.stream = await new Promise((ok, no) => { const es = new EventSource('/api/stream'); es.onmessage = e => { ok(e.data); es.close(); }; es.onerror = () => no(new Error('事件流没连上')); });
      const v = document.createElement('video'); v.poster = '/api/poster.png'; box.append(v); out.poster = [v.getAttribute('poster'), new URL(v.poster).pathname];
      const a = new Audio('/api/a.mp3'); out.audio = [new URL(a.src).pathname, a instanceof HTMLAudioElement]; a.removeAttribute('src');
      const far = document.createElement('iframe'); far.setAttribute('src', 'https://example.com/x'); out.far = far.src;
      const b = document.createElement('b'); b.setAttribute('title', '/不是地址'); out.title = b.getAttribute('title'); out.none = b.getAttribute('src');
      return out;
    }, [P, PNG.toString('base64')]);
    const png = PNG.toString('base64');
    for (const f of ['gap', 'url', 'abs']) { assert.notEqual(read[f], '没取到', f); delete read[f]; }
    assert.deepEqual(read, { say: '有', stream: '好', prop: '/api/prop.png', attr: '/api/attr.png', srcset: '/api/set.png 1x, /api/set2.png 2x', kept: `${P}/api/kept.png`, data: `data:image/png;base64,${png}`, poster: ['/api/poster.png', `${P}/api/poster.png`], audio: [`${P}/api/a.mp3`, true], far: 'https://example.com/x', title: '/不是地址', none: null });
    // 内嵌页：脚本设的，和拼 HTML 拼出来的（来源页认得出端口、转到带前缀的），里面自己再取的都取得到
    for (const how of ['src', 'html']) {
      await page.evaluate(how => { const box = document.getElementById('box'); if (how === 'src') { const f = document.createElement('iframe'); f.src = '/inner'; box.replaceChildren(f); } else box.innerHTML = '<iframe src="/inner"></iframe>'; }, how);
      const frame = await (await page.waitForSelector('#box iframe')).contentFrame();
      await frame.waitForFunction(() => document.title === '内嵌好了', null, { timeout: 5000 });
      assert.equal(await frame.evaluate(() => location.pathname), `${P}/inner`, how);
    }
    await Promise.all([page.waitForURL(`${base}${P}/next`), page.evaluate(() => { location.href = '/next'; })]);
    assert.deepEqual(asked.filter(p => p.startsWith('/api/')), [], '没有落到平台自己的接口上的');
    for (const f of ['prop', 'attr', 'kept', 'poster', 'inner']) assert.ok(got.some(u => u.includes(f)), f);
  } finally {
    await page.close(); box.server.closeAllConnections?.(); up.closeAllConnections?.();
    await Promise.all([box.server, up].map(s => new Promise(r => s.close(r)))); await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

test('从转发的页里开整页、服务又起不来：转到等待页就停下，不再转回去', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-svcwait-')), home = path.join(top, 'home'), proj = path.join(top, 'p');
  await mkdir(home); await mkdir(proj);
  const gone = http.createServer(); await new Promise(r => gone.listen(0, '127.0.0.1', r)); const port = gone.address().port; await new Promise(r => gone.close(r));
  await writeFile(path.join(home, 'roots.json'), JSON.stringify([{ id: 'p', dir: proj }]));
  await writeFile(path.join(proj, 'catbox.json'), JSON.stringify({ name: '甲', tabs: [{ name: '页', url: `http://127.0.0.1:${port}/` }] }));
  const box = createCatbox({ home, selfDir: path.dirname(import.meta.dirname), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${box.server.address().port}`;
  try {
    let at = '/next', hops = 0, r;
    for (; hops < 8; hops++) {
      r = await fetch(base + at, { redirect: 'manual', headers: { Accept: 'text/html', Referer: `${base}/svc/${port}/`, 'Sec-Fetch-Dest': 'document' } });
      if (r.status !== 302) break;
      at = r.headers.get('location');
    }
    assert.equal(r.status, 200, `转了 ${hops} 次还没停：${at}`); assert.match(at, /^\/raw\/catbox\/tabs\/wait\//); assert.equal(new URL(at, base).searchParams.get('url'), `/svc/${port}/next`);
  } finally { box.server.closeAllConnections?.(); await new Promise(r => box.server.close(r)); await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
});
