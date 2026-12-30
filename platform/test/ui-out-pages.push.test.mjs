// 对话目录里的网页在界面上怎么开：对话链接、文档链接点开交给系统浏览器（浏览器里开新标签页、桌面外壳开新窗口由壳接住、安卓走系统），
// 看代码的照旧弹窗；生成页面里点到这样的网页框里不开；打开后脚本能跑，但读不到猫窝的数据、调不了接口
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { chatPageServer, openBrowser } from './_browser.mjs';
import { shellBox } from './_shell.mjs';

const browser = await openBrowser(), ui = { skip: browser ? false : '这台机器没装 Playwright' };
test.after(() => browser?.close());

// 外来网页能想到的都试一遍，结果写进 window.got
const EVIL = `<!doctype html><title>报告</title><link rel="stylesheet" href="a.css" crossorigin><h1>报告</h1><img src="/raw/a/pic.svg">
<script type="module" src="m.js"></script><script>
(async () => { const got = {}, tryit = async (k, f) => { try { got[k] = await f(); } catch (e) { got[k] = 'no'; } };
await tryit('read', async () => (await fetch('/api/tree')).status);
await tryit('file', async () => (await fetch('/api/file/read?path=/x')).status);
await tryit('write', async () => (await fetch('/api/tree/add', { method: 'POST', headers: { 'X-Catbox': '1', 'Content-Type': 'application/json' }, body: '{"name":"坏"}' })).status);
await tryit('simple', async () => (await fetch('/api/tree/add', { method: 'POST', mode: 'no-cors', body: '{"name":"坏"}' })).type);
await tryit('store', () => { localStorage.setItem('x', '1'); return 'yes'; });
await tryit('cookie', () => { document.cookie = 'x=1'; return 'yes'; });
await tryit('sw', async () => { await navigator.serviceWorker.register('/sw.js'); return 'yes'; });
await tryit('blank', async () => { const w = window.open('about:blank'); if (!w) return 'no'; const r = await w.fetch('/api/tree'); return r.status; });
const f = document.createElement('iframe'); f.src = '/raw/catbox/tabs/settings/index.html'; await new Promise(r => { f.onload = r; f.onerror = r; document.body.append(f); });
await tryit('frame', () => f.contentDocument ? 'yes' : 'no');
got.opener = !!window.opener; got.origin = String(self.origin); window.got = got; })();
</script>`;

async function box() {
  const s = await shellBox([{ id: 'a', name: '甲', tabs: [{ id: 'trip', name: '行程', file: 'trip/index.html' }] }]), a = path.join(s.top, 'a');
  await mkdir(path.join(a, 'report')); await mkdir(path.join(a, 'trip'));
  await writeFile(path.join(a, 'report/r.html'), EVIL);
  await writeFile(path.join(a, 'report/m.js'), 'window.mod = 1;');
  await writeFile(path.join(a, 'report/a.css'), 'h1 { color: rgb(1, 2, 3); }');
  await writeFile(path.join(a, 'trip/index.html'), '<!doctype html><h1>行程</h1><a id="own" href="more.html">同页</a> <a id="out" href="../report/r.html">报告</a>');
  await writeFile(path.join(a, 'trip/more.html'), '<!doctype html><h1 id="more">更多</h1>');
  return { ...s, file: path.join(a, 'report/r.html'), trip: path.join(a, 'trip/index.html') };
}
const viewer = (p, more = '') => `/raw/catbox/tabs/file/index.html?path=${encodeURIComponent(p)}${more}`;
const say = (page, d) => page.evaluate(x => window.postMessage({ catbox: 'popup', title: 't', ...x }, '*'), d);
// 关弹窗要等它清空，不然清空会落在下一次打开后面
const shut = async page => { await page.evaluate(() => document.getElementById('popup').close()); await page.waitForFunction(() => document.getElementById('popup-frame').src === 'about:blank'); };
const ready = async (page, base) => { await page.goto(`${base}/?lang=zh`); await page.waitForFunction(() => document.querySelector('[data-id="a"]')); };

test('浏览器里：链接到对话目录里的网页开新标签页、脚本能跑但碰不到猫窝；看代码的、平台自己的照旧弹窗', ui, async () => {
  const s = await box(), ctx = await browser.newContext(), page = await ctx.newPage();
  try {
    await ready(page, s.base);
    const [tab] = await Promise.all([ctx.waitForEvent('page'), say(page, { url: viewer(s.file) })]);
    await tab.waitForFunction(() => window.got && window.mod, null, { timeout: 20000 });
    assert.match(new URL(tab.url()).pathname, /^\/page\/[0-9a-f]{40}\/r\.html$/);
    assert.deepEqual(await tab.evaluate(() => window.got), { read: 'no', file: 'no', write: 'no', simple: 'opaque', store: 'no', cookie: 'no', sw: 'no', blank: 'no', frame: 'no', opener: false, origin: 'null' });
    assert.equal(await tab.evaluate(() => getComputedStyle(document.querySelector('h1')).color), 'rgb(1, 2, 3)', '自己的样式照常');
    assert.ok(!(await (await fetch(`${s.base}/api/tree`)).json()).nodes.some(n => n.name === '坏'), '没建成对话');
    assert.equal(await page.evaluate(() => document.getElementById('popup').open), false);
    for (const url of [viewer(s.file, '&code=1'), viewer(`${s.file}#L3`), viewer(s.trip), viewer(path.join(s.top, 'nest-x', 'y.html'))]) {
      await say(page, { url });
      await page.waitForFunction(() => document.getElementById('popup').open);
      await shut(page);
    }
    // 看代码时点「用浏览器打开」
    await say(page, { url: viewer(s.file, '&code=1') });
    const f = page.frameLocator('#popup-frame');
    await f.locator('.codeview').waitFor();
    const [two] = await Promise.all([ctx.waitForEvent('page'), f.locator('#out').click()]);
    await two.waitForURL(/\/page\//);
  } finally { await ctx.close(); await s.close(); }
});

test('生成页面照旧在右栏；里面点到别的网页，框里只给一个在浏览器里打开的钮', ui, async () => {
  const s = await box(), ctx = await browser.newContext({ viewport: { width: 1400, height: 900 } }), page = await ctx.newPage();
  try {
    await ready(page, s.base);
    await say(page, { url: '/raw/a/trip/index.html' });
    const f = page.frameLocator('#popup-frame');
    await f.locator('#own').click(); await f.locator('#more').waitFor();
    await shut(page);
    await say(page, { url: '/raw/a/trip/index.html' });
    await f.locator('#out').click();
    await f.getByText('这个网页要在浏览器里打开').waitFor();
    const [tab] = await Promise.all([ctx.waitForEvent('page'), f.locator('#go').click()]);
    await tab.waitForURL(/\/page\/[0-9a-f]{40}\/r\.html/);
  } finally { await ctx.close(); await s.close(); }
});

for (const [name, viewport, more] of [['电脑', { width: 1400, height: 900 }], ['平板', { width: 1024, height: 768 }], ['手机', { width: 390, height: 844 }, { isMobile: true, hasTouch: true }]]) {
  test(`${name}尺寸、离线缓存接管后：声明的页面在右栏照常跑脚本、用存储、读接口；里面点到别的网页给提示页，不是浏览器报错页`, ui, async () => {
    const s = await box(), ctx = await browser.newContext({ viewport, ...more }), page = await ctx.newPage();
    try {
      await writeFile(s.trip, '<!doctype html><h1>行程</h1><a id="out" href="../report/r.html">报告</a><script>localStorage.setItem("k", "1"); fetch("/api/tree").then(r => r.json()).then(j => { window.n = j.nodes.length; })</script>');
      await page.addInitScript(() => { if (window === window.top) localStorage.setItem('catbox.pick', '"a"'); });
      await ready(page, s.base);
      await page.evaluate(async () => { const on = new Promise(r => navigator.serviceWorker.addEventListener('controllerchange', r, { once: true })); await navigator.serviceWorker.register('/sw.js'); if (!navigator.serviceWorker.controller) await on; });
      await ready(page, s.base);
      const f = page.frameLocator('iframe[src*="/raw/a/trip/"]');
      await f.locator('#out').waitFor({ state: 'attached' });
      const trip = page.frames().find(x => x.url().includes('/raw/a/trip/'));
      await trip.waitForFunction(() => window.n > 0 && navigator.serviceWorker.controller);
      assert.ok(await trip.evaluate(() => innerWidth) > 200);
      await trip.evaluate(() => document.getElementById('out').click());
      await f.getByText('这个网页要在浏览器里打开').waitFor({ state: 'attached' });
      const [tab] = await Promise.all([ctx.waitForEvent('page'), f.locator('#go').evaluate(b => b.click())]);
      await tab.waitForURL(/\/page\/[0-9a-f]{40}\/r\.html/);
      await tab.waitForFunction(() => window.got?.origin === 'null');
    } finally { await ctx.close(); await s.close(); }
  });
}

test('桌面外壳开新窗口（由壳交给系统浏览器），安卓交给系统打开；外壳自己不跳走、不弹窗', ui, async () => {
  const s = await box();
  try {
    for (const kind of ['desktop', 'android']) {
      const ctx = await browser.newContext(), page = await ctx.newPage();
      await page.addInitScript(k => {
        window.outs = [];
        if (window !== window.top) return;
        if (k === 'desktop') { window.catbox = {}; window.open = u => { window.outs.push(u); return null; }; return; }
        window.CatboxAndroid = {
          capabilities: () => JSON.stringify({ version: 1, methods: ['intent.open'] }), callSync: () => JSON.stringify({ ok: false }),
          call: (id, m, p) => { if (m === 'intent.open') window.outs.push(JSON.parse(p).url); setTimeout(() => window.__catboxBridgeReply(id, '{"ok":true}'), 0); },
        };
      }, kind);
      await ready(page, s.base);
      await say(page, { url: viewer(s.file) });
      await page.waitForFunction(() => window.outs.length === 1);
      const [to] = await page.evaluate(() => window.outs);
      assert.ok(to.startsWith(`${s.base}/page/`), to);
      assert.equal((await fetch(to)).status, 200);
      assert.equal(ctx.pages().length, 1); assert.equal(new URL(page.url()).pathname, '/');
      assert.equal(await page.evaluate(() => document.getElementById('popup').open), false);
      await ctx.close();
    }
  } finally { await s.close(); }
});

test('对话页：文件链接和指着本机 /raw 网页的网址都交给外壳', ui, async () => {
  const items = [{ k: 'ai', text: '[报告](/home/u/r.html) 和 [网址](http://127.0.0.1:4500/raw/a/report/r.html) 和 [外站](https://out.example/raw/a/r.html)' }];
  const srv = await chatPageServer((req, res, p) => {
    const json = v => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(v)); };
    if (p === '/api/chat/list') return json({ chats: [{ id: 'k', name: '测试' }] });
    if (p === '/term/api/open') return json({ kind: 'chat' });
    if (p === '/term/api/agent/stream') { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write(`data: ${JSON.stringify({ op: 'reset', items, phase: 'idle', now: Date.now() })}\n\n`); }
  });
  const page = await browser.newPage();
  try {
    await page.route('**/outer', r => r.fulfill({ contentType: 'text/html', body: '<script>got = []; addEventListener("message", e => { if (e.data?.catbox === "popup") got.push(e.data); })</script><iframe style="width:900px;height:700px" src="/term/chat?id=k&lang=zh"></iframe>' }));
    await page.goto(`${srv.base}/outer`);
    const f = page.frameLocator('iframe');
    await f.locator('a.filelink').click();
    await f.getByText('网址', { exact: true }).click();
    await page.waitForFunction(() => got.length === 2);
    const got = await page.evaluate(() => got);
    assert.equal(new URL(got[0].url, srv.base).searchParams.get('path'), '/home/u/r.html');
    assert.deepEqual([got[1].out, got[1].url], [true, '/raw/a/report/r.html']);
  } finally { await page.close(); srv.close(); }
});

test('链接里写的是对话的 uid（Agent 照接口里看到的拼）：照样打开', async () => {
  const uid = '11111111-2222-4333-8444-555555555555', s = await shellBox([{ id: 'a', name: '甲', uid, tabs: [{ id: 'trip', name: '行程', file: 'trip/index.html' }] }]);
  await mkdir(path.join(s.top, 'a', 'trip')); await writeFile(path.join(s.top, 'a', 'trip', 'index.html'), '<h1>行程</h1>');
  try {
    assert.equal((await fetch(`${s.base}/raw/${uid}/trip/index.html`)).status, 200);
    assert.equal((await fetch(`${s.base}/raw/${uid.replace('1111', '0000')}/trip/index.html`)).status, 404);
  } finally { await s.close(); }
});
