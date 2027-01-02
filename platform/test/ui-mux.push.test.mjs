// 外壳和对话页共用一条 /api/events：这条半断了、电脑忘了它、收不到 hello、订和退乱着到，对话都要自己恢复，不一直转圈也不悄悄停更
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCatbox } from '../server.mjs';
import { chatPageServer, openBrowser } from './_browser.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const browser = await openBrowser();
test.after(() => browser?.close());
const skip = browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）';
const listen = s => new Promise(r => s.listen(0, '127.0.0.1', () => r(s.address().port)));

// 真外壳 + 真主服务 + 假对话服务，中间隔一层能捣乱的代理：net.mode 管 /api/events 这条，net.holdUnsub 让退订晚到
async function setup() {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-mux-')), home = path.join(top, 'runtime'), nest = path.join(top, 'chats', '猫窝'), roots = [];
  await mkdir(path.join(home, 'run'), { recursive: true }); await mkdir(path.join(nest, '.catbox'), { recursive: true });
  for (const id of ['one', 'two']) {
    const dir = path.join(top, 'chats', id);
    await mkdir(path.join(dir, '.catbox'), { recursive: true });
    await writeFile(path.join(dir, '.catbox', 'chat.json'), JSON.stringify({ id, name: id }));
    roots.push({ id, dir });
  }
  await writeFile(path.join(home, 'roots.json'), JSON.stringify(roots));
  const files = await chatPageServer(), ups = new Map(), net = { mode: '', holdUnsub: 0, events: 0, direct: 0, cut: null, slowPing: null };
  const term = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x'), id = u.searchParams.get('id');
    if (u.pathname === '/api/agent/stream') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(`data: ${JSON.stringify({ op: 'reset', items: [{ k: 'ai', text: `这里是 ${id}`, at: 1 }], phase: 'idle', now: Date.now() })}\n\n`);
      const set = ups.get(id) || ups.set(id, new Set()).get(id); set.add(res); res.on('close', () => set.delete(res));
      return;
    }
    if (u.pathname.startsWith('/api/')) { req.resume(); res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{"kind":"chat"}'); }
    const r = await fetch(`${files.base}/term${u.pathname}${u.search}`);
    res.writeHead(r.status, { 'Content-Type': r.headers.get('content-type') || 'text/plain' }); res.end(Buffer.from(await r.arrayBuffer()));
  });
  await writeFile(path.join(home, 'run', 'term.json'), JSON.stringify({ port: await listen(term), token: 't' }));
  const box = createCatbox({ home, selfDir: plat, catboxDir: nest, chatsDir: path.join(top, 'chats'), agentOptions: { models: async () => ({}) } });
  const boxPort = await listen(box.server);
  const proxy = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x'), chunks = [];
    for await (const c of req) chunks.push(c);
    const body = Buffer.concat(chunks);
    if (u.pathname === '/api/events/sub' && net.holdUnsub && !JSON.parse(body).chat) await new Promise(r => setTimeout(r, net.holdUnsub));
    if (u.pathname === '/term/api/agent/stream') net.direct++;
    if (u.pathname === '/api/ping') await net.slowPing;
    const up = http.request({ host: '127.0.0.1', port: boxPort, path: req.url, method: req.method, headers: req.headers }, r => {
      res.writeHead(r.statusCode, r.headers);
      if (u.pathname !== '/api/events') return r.pipe(res);
      net.events++; res.flushHeaders(); if (net.events > 1) net.back?.();
      const me = { mute: false };
      net.cut = () => { me.dead = true; up.destroy(); };   // 电脑那头断了，浏览器这头还以为连着
      net.mute = () => { me.mute = true; };                 // 两头都连着，东西到不了
      r.on('data', c => { const s = String(c); if (!me.mute && !(net.mode === 'nohello' && s.includes('event: hello'))) res.write(c); if (net.mode === 'brief' && s.includes('event: hello')) { net.mode = ''; up.destroy(); res.end(); } });
      r.on('end', () => { if (!me.dead) res.end(); }); r.on('error', () => {});
    });
    up.on('error', () => { if (u.pathname !== '/api/events' && !res.headersSent) { res.writeHead(502); res.end(); } });
    res.on('close', () => up.destroy());
    up.end(body);
  });
  const base = `http://127.0.0.1:${await listen(proxy)}`;
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } }), page = await ctx.newPage();
  // 几处等待改短，别的照原样
  const quick = (glob, pairs) => page.route(glob, async r => { const got = await r.fetch(); let text = await got.text(); for (const [a, b] of pairs) { assert.ok(text.includes(a), a); text = text.replace(a, b); } return r.fulfill({ response: got, body: text }); });
  await quick('**/term/chat.js', [['STREAM_WAIT_MS = 12000', 'STREAM_WAIT_MS = 800']]);
  await quick('**/shell.js', [['}, 4000);', '}, 400);'], ['fresh = 5000', 'fresh = 0'], ['reviveEvents(true, 500)', 'reviveEvents(true, 0)']]);
  const shows = (id, want = `这里是 ${id}`) => page.waitForFunction(([id, want]) => {
    const d = [...document.querySelectorAll('#talks iframe')].find(x => new URL(x.src).searchParams.get('id') === id)?.contentDocument;
    return !!d?.getElementById('cover')?.hidden && d.documentElement.classList.contains('booted') && d.body.innerText.includes(want);
  }, [id, want], { timeout: 10000 });
  return {
    net, ups, page, shows, frame: id => page.frames().find(f => f.url().includes('/term/chat') && f.url().includes(`id=${id}`)),
    async go(id) { await page.click(`.node[data-id="${id}"] button.name`); await shows(id); },
    async open() { await page.goto(`${base}/?lang=zh`); await this.go('one'); },
    async close() {
      net.back?.(); await ctx.close(); files.close();
      for (const s of [proxy, term, box.server]) { s.closeAllConnections?.(); await new Promise(r => s.close(r)); }
      await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    },
  };
}

test('共用的长连接电脑那头没了、浏览器还当连着：点开别的对话，自己重开一条画出来', { skip, timeout: 60000 }, async () => {
  const t = await setup();
  try {
    await t.open();
    assert.equal(t.net.direct, 0, '平时不另开流');
    const was = t.net.events;
    t.net.cut();
    await t.go('two');
    assert.ok(t.net.events > was, '重开了共用的那条');
    assert.equal(t.net.direct, 0);
  } finally { await t.close(); }
});

test('订上了却一个字都到不了：等不到第一份就重开，画得出来', { skip, timeout: 60000 }, async () => {
  const t = await setup();
  try {
    await t.open();
    const was = t.net.events;
    t.net.mute();
    await t.go('two');
    assert.ok(t.net.events > was);
  } finally { await t.close(); }
});

test('电脑上是旧版、不回 hello：对话自己直连', { skip, timeout: 60000 }, async () => {
  const t = await setup();
  try { t.net.mode = 'nohello'; await t.open(); assert.ok(t.net.direct > 0); } finally { await t.close(); }
});

test('刚连上、收到 hello 就断了一下：不当成旧版，重连后还走共用的那条', { skip, timeout: 60000 }, async () => {
  const t = await setup();
  try {
    t.net.mode = 'brief'; t.net.slowPing = new Promise(r => { t.net.back = r; });   // 网慢：心跳也要等浏览器自己重连上才通
    await t.open(); assert.ok(t.net.events > 1, '断过又连上'); assert.equal(t.net.direct, 0);
  } finally { await t.close(); }
});

test('静默重接时退订晚到：不把新订的撤掉，后来的话照样出来', { skip, timeout: 60000 }, async () => {
  const t = await setup();
  try {
    await t.open();
    t.net.holdUnsub = 300;
    const late = t.page.waitForResponse(r => r.url().endsWith('/api/events/sub') && !JSON.parse(r.request().postData()).chat);
    await t.frame('one').evaluate(() => join({ quiet: true }));
    await late;
    for (let i = 0; i < 100 && t.ups.get('one').size !== 1; i++) await t.page.waitForTimeout(20);
    assert.equal(t.ups.get('one').size, 1);
    for (const r of t.ups.get('one')) r.write(`data: ${JSON.stringify({ op: 'put', i: 1, item: { k: 'ai', text: '后来的话', at: 2 } })}\n\n`);
    await t.shows('one', '后来的话');
  } finally { await t.close(); }
});
