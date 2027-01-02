// 离线：开过的页面存在设备上（web/sw.js），电脑关了照样打开；生成型页面开过一次，它文件夹里没点开过的（登机牌、票）也存下；
// 连不上时右上角刷新钮变成离线；电脑回来自动恢复。视频不存；不是生成型页面文件夹的不整包存。
import { test } from 'node:test';
import net from 'node:net';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCatbox } from '../server.mjs';
import { chatPageServer, openBrowser, untilIn } from './_browser.mjs';
import { until } from './_until.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const browser = await openBrowser();
test.after(() => browser?.close());

async function setup() {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-offline-'));
  const home = path.join(top, 'home'), trip = path.join(top, 'trip'), page = path.join(trip, '.catbox', 'tabs', 'itinerary');
  await mkdir(home, { recursive: true });
  await mkdir(path.join(page, 'passes'), { recursive: true });
  await writeFile(path.join(home, 'roots.json'), JSON.stringify([{ id: 'trip', dir: trip }]));
  await writeFile(path.join(trip, '.catbox', 'chat.json'), JSON.stringify({ id: 'trip', name: '里斯本', tabs: [{ id: 'itinerary', name: '行程', file: '{data}/index.html', empty: 'empty.html' }] }));
  await writeFile(path.join(trip, 'empty.html'), '<p>还没有</p>');
  await writeFile(path.join(page, 'index.html'), '<!doctype html><h1 id="t">第一天 贝伦塔</h1><script>fetch("./trip.json").then(r => r.json()).then(j => { document.body.dataset.days = j.days; });</script>');
  await writeFile(path.join(page, 'trip.json'), '{"days":5}');
  await writeFile(path.join(page, 'passes', 'boarding.svg'), '<svg xmlns="http://www.w3.org/2000/svg"><text>AC 123</text></svg>');
  await writeFile(path.join(page, 'passes', 'clip.mp4'), 'video');
  await writeFile(path.join(trip, 'notes.md'), '私人');
  return { top, home, trip };
}
const start = async (s, port = 0) => {
  const box = createCatbox({ home: s.home, selfDir: plat, catboxDir: path.join(s.top, 'nest'), chatsDir: path.join(s.top, 'chats'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(port, '127.0.0.1', r));
  return box;
};
const stop = box => new Promise(r => { box.server.closeAllConnections?.(); box.server.close(r); });

test('离线清单：只列生成型页面文件夹里的，不带视频', async () => {
  const s = await setup();
  const box = await start(s);
  try {
    const base = `http://127.0.0.1:${box.server.address().port}`;
    const files = (await (await fetch(`${base}/api/offline/files?page=${encodeURIComponent('/raw/trip/.catbox/tabs/itinerary/index.html')}`)).json()).files.sort();
    assert.deepEqual(files, ['/raw/trip/.catbox/tabs/itinerary/index.html', '/raw/trip/.catbox/tabs/itinerary/passes/boarding.svg', '/raw/trip/.catbox/tabs/itinerary/trip.json']);
    assert.deepEqual((await (await fetch(`${base}/api/offline/files?page=/raw/trip/notes.md`)).json()).files, [], '不是页面文件夹的不整包给');
    assert.deepEqual((await (await fetch(`${base}/api/offline/files?page=/raw/trip/.catbox/tabs/../../notes.md`)).json()).files, []);
  } finally { await stop(box); await rm(s.top, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
});

test('离线：开过行程页，电脑关了照样打开，没点开过的登机牌也在；右上角变离线，电脑回来恢复', { timeout: 90000, skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const s = await setup();
  let box = await start(s);
  const port = box.server.address().port, base = `http://127.0.0.1:${port}`;
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await ctx.addInitScript(() => localStorage.setItem('catbox-offline', '1'));   // 本机地址默认不开离线，测试强开
  await ctx.addInitScript(() => new MutationObserver((_, o) => { if (document.querySelector('.node[data-id="trip"]')) { window.__treeAt = performance.now(); o.disconnect(); } }).observe(document, { childList: true, subtree: true }));
  // 黑洞那一段要干等两次心跳超时：置了 fastProbe 时把心跳的 10 秒换成 1 秒
  await ctx.addInitScript(() => { const timeout = AbortSignal.timeout.bind(AbortSignal); AbortSignal.timeout = ms => timeout(ms === 10000 && localStorage.getItem('fastProbe') ? 1000 : ms); });
  const page = await ctx.newPage();
  const tabFrame = () => page.frames().find(f => f.url().includes('/raw/trip/.catbox/tabs/itinerary/'));
  const openTrip = async () => {
    await page.tap('.mtop-tabs button[data-pane="left"]');
    await page.waitForSelector('.node[data-id="trip"] button.name');
    await page.tap('.node[data-id="trip"] button.name');
    // 点了对话自动翻到对话那一栏，翻完再点「页面」
    await page.waitForFunction(() => document.body.dataset.pane === 'mid' && Math.abs(document.getElementById('mid').getBoundingClientRect().left - document.getElementById('cols').getBoundingClientRect().left) < 1);
    await page.tap('.mtop-tabs button[data-pane="right"]');
    for (let i = 0; i < 100 && !(await tabFrame()?.evaluate(() => document.body?.dataset.days).catch(() => null)); i++) await page.waitForTimeout(100);
  };
  const cached = () => page.evaluate(async () => (await (await caches.open('catbox-offline-v1')).keys()).map(r => new URL(r.url).pathname));
  const offline = () => page.evaluate(() => document.getElementById('mtop-refresh').classList.contains('offline'));
  try {
    await page.goto(base);
    await page.waitForFunction(() => navigator.serviceWorker.ready.then(r => !!r.active), null, { timeout: 15000 });
    await page.reload();   // 第二次起页面由离线那层接管
    await page.waitForFunction(() => !!navigator.serviceWorker.controller);
    await openTrip();
    assert.equal(await tabFrame().evaluate(() => document.body.dataset.days), '5');
    // 整个页面文件夹存下了（登机牌没点开过也在），视频不存
    for (let i = 0; i < 50 && !(await cached()).some(p => p.endsWith('boarding.svg')); i++) await page.waitForTimeout(100);
    const keys = await cached();
    assert.ok(keys.some(p => p.endsWith('passes/boarding.svg')), '没点开过的登机牌也存了');
    assert.ok(!keys.some(p => p.endsWith('.mp4')), '视频不存');
    assert.equal(await offline(), false);
    // 家里电脑关了：重新打开照样能看行程，登机牌也打得开，右上角是离线
    await stop(box);
    await page.reload();
    await page.waitForSelector('.node[data-id="trip"]', { state: 'attached', timeout: 15000 });
    await openTrip();
    assert.equal(await tabFrame().evaluate(() => document.getElementById('t').textContent), '第一天 贝伦塔');
    assert.equal(await tabFrame().evaluate(() => document.body.dataset.days), '5', '行程数据也在');
    assert.equal(await tabFrame().evaluate(async () => (await fetch('./passes/boarding.svg')).status), 200, '登机牌打得开');
    for (let i = 0; i < 50 && !(await offline()); i++) await page.waitForTimeout(100);
    assert.equal(await offline(), true, '右上角显示离线');
    // 从没开过的页面：给说明页，不露浏览器的错误页
    const never = await page.evaluate(() => new Promise(r => { const f = document.createElement('iframe'); f.src = '/raw/trip/never-opened.html'; f.onload = () => r(f.contentDocument?.getElementById('catbox-not-saved')?.textContent || ''); f.id = 'never'; document.body.append(f); setTimeout(() => r('timeout'), 8000); }));
    assert.match(never, /还没存到这台设备上/);
    // 顶栏下面的横条只显示：离线、显示的是几点存下的，横条里没有重试钮；重新连接点右上角：
    // 一点钮就转圈、横条写正在重新连接，电脑还关着就说还是连不上、钮变回离线
    const bar = () => page.evaluate(() => ({ shown: !document.getElementById('offbar').hidden, ok: document.getElementById('offbar').classList.contains('ok'), text: document.getElementById('offbar-text').textContent, more: !document.getElementById('offbar-more').hidden, retryBtn: !!document.getElementById('off-retry'), spin: document.getElementById('mtop-refresh').classList.contains('retrying') }));
    for (let i = 0; i < 30 && !(await bar()).shown; i++) await page.waitForTimeout(100);
    assert.match((await bar()).text, /^离线 · 显示的是 \d\d:\d\d 存下的内容$/);
    assert.equal((await bar()).retryBtn, false, '横条里没有重试钮');
    // 手机窄屏下离线红条紧贴顶栏下方、位于三栏上方常规文档流，不遮挡 #where 标题文字与任何一栏
    await page.tap('.mtop-tabs button[data-pane="mid"]');
    await page.waitForFunction(() => document.body.dataset.pane === 'mid' && Math.abs(document.getElementById('mid').getBoundingClientRect().left - document.getElementById('cols').getBoundingClientRect().left) < 1);
    const overlap = await page.evaluate(() => {
      const a = document.getElementById('offbar').getBoundingClientRect();
      const b = document.getElementById('where').getBoundingClientRect();
      const cols = document.getElementById('cols').getBoundingClientRect();
      const hit = a.width > 0 && a.height > 0 && b.width > 0 && b.height > 0 && !(a.right <= b.left || a.left >= b.right || a.bottom <= b.top || a.top >= b.bottom);
      return { hit, pos: getComputedStyle(document.getElementById('offbar')).position, offBottom: Math.round(a.bottom), colsTop: Math.round(cols.top), whereTop: Math.round(b.top) };
    });
    assert.equal(overlap.hit, false, `手机端离线红条不能遮挡 #where 标题栏：${JSON.stringify(overlap)}`);
    assert.equal(overlap.pos, 'static', `手机端离线红条应走常规文档流：${JSON.stringify(overlap)}`);
    assert.ok(overlap.offBottom <= overlap.colsTop + 1, `手机端离线红条应位于三栏上方：${JSON.stringify(overlap)}`);
    await page.tap('.mtop-tabs button[data-pane="right"]');
    await page.waitForFunction(() => document.body.dataset.pane === 'right' && Math.abs(document.getElementById('right').getBoundingClientRect().left - document.getElementById('cols').getBoundingClientRect().left) < 1);
    await page.tap('#offbar-main');
    assert.equal((await bar()).more, false, '浏览器里点横条不展开什么');
    // 电脑关着时重新连接一下就失败了：在页面里记下点之后横条和钮经过的每个样子，不靠事后去读
    await page.evaluate(() => {
      window.__seen = [];
      const note = () => window.__seen.push([document.getElementById('mtop-refresh').classList.contains('retrying'), document.getElementById('offbar-text').textContent]);
      const mo = new MutationObserver(note);
      mo.observe(document.getElementById('offbar-text'), { childList: true, characterData: true, subtree: true });
      mo.observe(document.getElementById('mtop-refresh'), { attributes: true, attributeFilter: ['class'] });
    });
    await page.tap('#mtop-refresh');
    for (let i = 0; i < 30 && !(await page.evaluate(() => window.__seen.length)); i++) await page.waitForTimeout(50);
    assert.ok((await page.evaluate(() => window.__seen)).some(([spin, text]) => spin && text === '正在重新连接…'), '点右上角马上转圈、横条写正在重新连接');
    for (let i = 0; i < 80 && (await bar()).spin; i++) await page.waitForTimeout(100);
    assert.deepEqual([(await bar()).spin, (await bar()).text], [false, '还是连不上 · 点右上角再试']);
    // 电脑回来：自己恢复，横条变绿「已连上」，过 2 秒收起
    box = await start(s, port);
    for (let i = 0; i < 80 && (await offline()); i++) await page.waitForTimeout(100);
    assert.equal(await offline(), false, '连上了恢复');
    const back = await bar();
    assert.equal(back.shown && back.ok && back.text === '已连上', true, `连上了横条变绿：${JSON.stringify(back)}`);
    for (let i = 0; i < 40 && (await bar()).shown; i++) await page.waitForTimeout(100);
    assert.equal((await bar()).shown, false, '过一会儿收起');
    // 那张「还没存到这台设备上」的说明页也自己重新打开
    const stuck = () => page.evaluate(() => { const f = document.getElementById('never'); f.contentWindow.dispatchEvent(new Event('online')); return !!f.contentDocument?.getElementById('catbox-not-saved'); });
    for (let i = 0; i < 80 && (await stuck()); i++) await page.waitForTimeout(100);
    assert.equal(await stuck(), false, '连上了说明页自己换掉');
    await page.evaluate(() => document.getElementById('never').remove());
    // 网断了可连电脑的请求不报错、一直挂着（手机开着 Tailscale 断网就这样）：页面等 4 秒、接口等 12 秒就拿存着的，左栏照样有，右上角离线
    await stop(box);
    const held = [], hole = net.createServer(sock => held.push(sock));
    await new Promise(r => hole.listen(port, '127.0.0.1', r));
    try {
      await page.evaluate(() => localStorage.setItem('fastProbe', '1'));
      await page.reload();
      await page.waitForSelector('.node[data-id="trip"]', { state: 'attached', timeout: 40000 });
      // 知道连不上以后有存货的直接拿，不再一个个干等（挂着的连接占满名额，原来要半分钟左栏才出来）；
      // 在页面里记几时出来的，从这次打开算起
      const at = await page.evaluate(() => window.__treeAt);
      assert.ok(at < 15000, `左栏 ${Math.round(at)} 毫秒才出来`);
      // 心跳一次最多等 10 秒，连着两次没回音才算
      await page.waitForSelector('#mtop-refresh.offline', { state: 'attached', timeout: 30000 });
      assert.equal(await offline(), true, '一直挂着也算离线');
    } finally { for (const x of held) x.destroy(); await new Promise(r => hole.close(r)); }
    box = await start(s, port);
    await page.evaluate(() => localStorage.removeItem('fastProbe'));
    for (let i = 0; i < 120 && (await offline()); i++) await page.waitForTimeout(100);
    assert.equal(await offline(), false, '网回来了恢复在线');
    // 连没连上只看心跳：零星的慢请求不让右上角在「已连上」「离线」之间来回跳
    await page.evaluate(() => { window.__flips = 0; new MutationObserver(() => { if (document.getElementById('mtop-refresh').classList.contains('offline')) window.__flips++; }).observe(document.getElementById('mtop-refresh'), { attributes: true }); });
    // 单独预存一个只由此处读取的文件，避免版本化资源直接命中缓存或其他框先取同一个地址。
    const slowUrl = '/__catbox-offline-slow.txt';
    const realEmit = box.server.emit.bind(box.server);
    let hold = false, heldResponse;
    box.server.emit = (ev, req, res) => {
      if (ev !== 'request' || req.url !== slowUrl) return realEmit(ev, req, res);
      if (hold) heldResponse = res;
      else res.writeHead(200, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' }).end('已存下的内容');
      return true;
    };
    try {
      const readSlow = () => page.evaluate(url => fetch(url).then(r => r.text()), slowUrl);
      assert.equal(await readSlow(), '已存下的内容');
      await untilIn(page, async url => !!(await caches.match(url)), slowUrl, { timeout: 10000 });
      // 只记收到离线缓存提醒后有成功回应的真心跳，包括收到提醒时已在跑的那次。
      await page.evaluate(() => {
        let hinted = false;
        navigator.serviceWorker.addEventListener('message', e => { if (e.data?.catbox === 'net-hint') hinted = true; });
        const realFetch = window.fetch;
        window.fetch = (...args) => {
          const job = realFetch(...args);
          if (args[0] === '/api/ping?probe=1') void job.then(r => { if (hinted && r.ok) window.__verifiedSlow = true; }, () => {});
          return job;
        };
      });
      hold = true;
      assert.equal(await readSlow(), '已存下的内容', '电脑没回文件时拿存货');
      assert.ok(heldResponse && !heldResponse.headersSent, '网络请求已到电脑，但仍未回');
      await page.waitForFunction(() => window.__verifiedSlow, null, { timeout: 25000 });
      assert.equal(await page.evaluate(() => window.__flips), 0, '慢一点不算离线');
    } finally {
      box.server.emit = realEmit;
      if (heldResponse && !heldResponse.destroyed) heldResponse.writeHead(200, { 'Content-Type': 'text/plain' }).end('电脑返回的新内容');
    }
  } finally { await ctx.close(); await stop(box).catch(() => {}); await rm(s.top, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
});

test('离线：第一次打开、没刷新过，首页也存上了，电脑关了照样打开（App 断网冷启动开的就是首页）', { timeout: 60000, skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const s = await setup();
  let box = await start(s);
  const port = box.server.address().port, base = `http://127.0.0.1:${port}`;
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await ctx.addInitScript(() => localStorage.setItem('catbox-offline', '1'));
  const page = await ctx.newPage();
  try {
    await page.goto(base);
    await page.waitForSelector('.node[data-id="trip"]', { state: 'attached' });
    // 不刷新：第一次打开的首页当时没经过离线那层，靠接管后补存
    const hasRoot = () => page.evaluate(async () => !!(await caches.match(`${location.origin}/`)) && !!(await caches.match(`${location.origin}/api/tree`)));
    for (let i = 0; i < 100 && !(await hasRoot()); i++) await page.waitForTimeout(100);
    assert.equal(await hasRoot(), true, '首页和左栏都存上了（机器忙时左栏接口慢，要等它存好再断）');
    // 行程页也是接管前就开着的：外壳补存时发它的地址过去，它那一页文件夹（没点开过的登机牌）也要跟着存
    await page.evaluate(() => navigator.serviceWorker.controller.postMessage({ catbox: 'keep', urls: [`${location.origin}/raw/trip/.catbox/tabs/itinerary/index.html?lang=zh&_cb=1`] }));
    const hasPass = () => page.evaluate(async () => !!(await caches.match(`${location.origin}/raw/trip/.catbox/tabs/itinerary/passes/boarding.svg`)));
    for (let i = 0; i < 50 && !(await hasPass()); i++) await page.waitForTimeout(100);
    assert.equal(await hasPass(), true, '接管前就开着的行程页，整页文件夹也存了');
    await stop(box);
    await page.goto(base);
    await page.waitForSelector('.node[data-id="trip"]', { state: 'attached', timeout: 15000 });
    assert.equal(await page.evaluate(() => !!document.getElementById('cols')), true);
    // 安卓 App 一打开带 ?boot=1：连电脑的请求挂着不回时，首页和左栏不等满 4 秒，先拿存着的
    const held = [], hole = net.createServer(sock => held.push(sock));
    await new Promise(r => hole.listen(port, '127.0.0.1', r));
    try {
      // 像 App 冷启动：离线层停掉重起，还不知道连不连得上（存着的都还在）
      const cdp = await ctx.newCDPSession(page);
      await cdp.send('ServiceWorker.enable'); await cdp.send('ServiceWorker.stopAllWorkers');
      await page.goto(`${base}/?boot=1`);
      await page.waitForSelector('.node[data-id="trip"]', { state: 'attached', timeout: 20000 });
      const quick = await page.evaluate(() => performance.getEntriesByType('navigation')[0].responseEnd);
      assert.ok(quick < 3000, `App 冷启动应直接拿缓存秒开，实际 ${Math.round(quick)}ms`);
    } finally { for (const x of held) x.destroy(); await new Promise(r => hole.close(r)); }

    // 服务端返回 502（如服务重启瞬间）时，不能把 502 原始错误直接吐给用户，应回退到本地缓存
    const bad502 = await import('node:http').then(({ createServer }) => createServer((req, res) => { res.writeHead(502, { 'Content-Type': 'text/plain' }); res.end('Bad Gateway'); }));
    await new Promise(r => bad502.listen(port, '127.0.0.1', r));
    try {
      const rTree = await page.evaluate(async () => { const r = await fetch('/api/tree'); return { status: r.status, body: await r.text() }; });
      assert.equal(rTree.status, 200, '服务端回 502 时应拿本地缓存而不是露出 502 错误');
      assert.ok(rTree.body.includes('"trip"'), '回退到缓存的树数据');
      // 模拟存过一次 /term/chat?id=catbox&tone=light&phone=1 后，离线切换到别的对话和深色主题也能命中同一份静态 HTML 缓存
      const rChat = await page.evaluate(async () => {
        const c = await caches.open('catbox-offline-v1');
        await c.put(`${location.origin}/term/chat`, new Response('<!doctype html><title>chat-cached</title>', { status: 200, headers: { 'Content-Type': 'text/html' } }));
        const r = await fetch('/term/chat?id=trip&tone=dark&phone=1');
        return { status: r.status, text: await r.text() };
      });
      assert.equal(rChat.status, 200, '不同 id/tone 的对话页离线也命中缓存');
      assert.match(rChat.text, /chat-cached/);
    } finally { await new Promise(r => bad502.close(r)); }
  } finally { await ctx.close(); await stop(box).catch(() => {}); await rm(s.top, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
});

test('离线存货有上限：超过 1500 条（一分钟清一次）先删最早存的，核心外壳文件留着，刚存的在', { timeout: 60000, skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const s = await setup();
  const box = await start(s);
  const base = `http://127.0.0.1:${box.server.address().port}`;
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await ctx.addInitScript(() => localStorage.setItem('catbox-offline', '1'));
  const page = await ctx.newPage();
  try {
    await page.goto(base);
    await page.waitForFunction(() => navigator.serviceWorker.ready.then(r => !!r.active), null, { timeout: 15000 });
    await untilIn(page, async () => !!(await caches.match(`${location.origin}/shell.js`)), null, { timeout: 15000 });
    // 几个月攒下的旧存货
    await page.evaluate(async () => { const c = await caches.open('catbox-offline-v1'); for (let i = 0; i < 1600; i++) await c.put(`${location.origin}/raw/trip/old/f${i}.txt`, new Response('x')); });
    // 离线层重起（隔天再打开）后存一样新的，顺手清掉最早的
    const cdp = await ctx.newCDPSession(page);
    await cdp.send('ServiceWorker.enable'); await cdp.send('ServiceWorker.stopAllWorkers');
    await page.goto(base);
    await page.waitForFunction(() => !!navigator.serviceWorker.controller, null, { timeout: 15000 });
    await page.evaluate(() => fetch('/raw/trip/notes.md?fresh=1'));
    // save() 在 waitUntil 后台写盘，且 page.goto 自己就可能先触发 trim()：等到裁剪完成且刚取的 notes.md 落盘再断言
    await untilIn(page, async () => {
      const c = await caches.open('catbox-offline-v1');
      return (await c.keys()).length <= 1550 && !!(await c.match(`${location.origin}/raw/trip/notes.md?fresh=1`));
    }, null, { timeout: 10000 });
    const got = await page.evaluate(async () => { const c = await caches.open('catbox-offline-v1'); return { n: (await c.keys()).length, oldest: !!(await c.match(`${location.origin}/raw/trip/old/f0.txt`)), newestOld: !!(await c.match(`${location.origin}/raw/trip/old/f1599.txt`)), shell: !!(await c.match(`${location.origin}/shell.js`)), fresh: !!(await c.match(`${location.origin}/raw/trip/notes.md?fresh=1`)) }; });
    assert.ok(got.n <= 1550, `清到 1500 条上下（现在 ${got.n}）`);
    assert.deepEqual({ ...got, n: 0 }, { n: 0, oldest: false, newestOld: true, shell: true, fresh: true });
  } finally { await ctx.close(); await stop(box).catch(() => {}); await rm(s.top, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
});

test('离线：在跑什么、后台在等什么不拿存着的旧结果冒充现在的', { timeout: 60000, skip: browser ? false : '这台机器没装 Playwright' }, async () => {
  const s = await setup();
  const box = await start(s);
  const ctx = await browser.newContext();
  await ctx.addInitScript(() => localStorage.setItem('catbox-offline', '1'));
  const page = await ctx.newPage();
  try {
    await page.goto(`http://127.0.0.1:${box.server.address().port}`);
    await page.waitForFunction(() => !!navigator.serviceWorker.controller);
    const live = ['/api/chat/waiting?id=trip', '/api/chat/waiting/detail?id=trip', '/api/cluster?id=catbox&talks=1'];
    // 以前的版本存下的也不用
    await page.evaluate(async us => { const c = await caches.open('catbox-offline-v1'); for (const u of us) { await fetch(u); await c.put(location.origin + u, new Response('{"items":[],"nodes":[]}', { headers: { 'Content-Type': 'application/json' } })); } }, live);
    await stop(box);
    const got = await page.evaluate(us => Promise.all(us.map(u => fetch(u).then(r => r.status, () => 'lost'))), live);
    assert.deepEqual(got, ['lost', 'lost', 'lost']);
    assert.equal(await page.evaluate(() => fetch('/api/tree').then(r => r.status)), 200, '别的照样拿存着的');
  } finally { await ctx.close(); await stop(box).catch(() => {}); await rm(s.top, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
});

test('慢网：一个文件要等四秒多，外壳文件照样预存得下（下次打开不用从头等）', { timeout: 60000, skip: browser ? false : '这台机器没装 Playwright' }, async () => {
  const s = await setup();
  const box = await start(s);
  const slow = '/raw/catbox/tabs/write/write.js';   // 只有预存会取它，外壳页自己不引
  const [handle] = box.server.listeners('request');
  box.server.removeAllListeners('request');
  box.server.on('request', (req, res) => { if (req.url === slow) setTimeout(() => handle(req, res), 4500); else handle(req, res); });
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  try {
    await ctx.addInitScript(() => localStorage.setItem('catbox-offline', '1'));
    const page = await ctx.newPage();
    await page.goto(`http://127.0.0.1:${box.server.address().port}/`);
    // 在页面里一帧帧看存货里有没有它（waitForFunction 不等异步的判断，回了 Promise 就当成立）
    const has = await page.evaluate(async at => {
      const cache = await caches.open('catbox-offline-v1');
      for (const end = performance.now() + 12000; performance.now() < end; await new Promise(requestAnimationFrame)) if (await cache.match(at)) return true;
      return false;
    }, slow);
    assert.ok(has, '慢的那个也存下了');
  } finally { await ctx.close(); await stop(box); await rm(s.top, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
});

test('离线排队消息冲突确认：处理一条时顶部 #offbar 立刻更新数字，全部处理完立刻收起不残留 12 秒', { timeout: 60000, skip: browser ? false : '这台机器没装 Playwright' }, async () => {
  const s = await setup();
  const box = await start(s);
  const termSrv = await chatPageServer(async (req, res, p) => {
    if (p === '/term/api/open') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{"kind":"chat"}'); }
    if (p === '/term/api/agent/stream') { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); return res.end(`data: ${JSON.stringify({ op: 'reset', items: [{ k: 'ai', text: '旧消息', at: 1000 }], phase: 'idle', now: Date.now() })}\n\n`); }
  });
  const base = `http://127.0.0.1:${box.server.address().port}`;
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, serviceWorkers: 'block' });
  await ctx.addInitScript(() => localStorage.setItem('catbox-offline', '1'));
  // 提示条过 12 秒会自己收起：这个定时不让它走，数字变了、条收了只能是当场更新的
  await ctx.addInitScript(() => { const later = window.setTimeout.bind(window); window.setTimeout = (f, ms, ...a) => (ms === 12000 ? 0 : later(f, ms, ...a)); });
  const page = await ctx.newPage();
  let down = false;
  const sent = [];
  await page.route('**/term/**', async r => {
    const u = new URL(r.request().url());
    const res = await r.fetch({ url: `${termSrv.base}${u.pathname}${u.search}` });
    await r.fulfill({ response: res });
  });
  await page.route('**/api/ping*', r => (down ? r.abort('connectionrefused') : r.continue()));
  await page.route('**/api/sync/push', async r => {
    if (down) return r.abort('connectionrefused');
    const body = r.request().postDataJSON();
    const results = (body?.ops || []).map(op => {
      if (op.type === 'message.send') {
        if (!op.sure) return { opId: op.opId, status: 'ask' };
        sent.push(op.text);
        return { opId: op.opId, status: 'done' };
      }
      return { opId: op.opId, status: 'done' };
    });
    await r.fulfill({ json: { results } });
  });
  try {
    await page.goto(`${base}/?lang=zh`);
    await page.waitForSelector('.node[data-id="trip"] button.name');
    await page.click('.node[data-id="trip"] button.name');
    const chatFrame = await (await page.waitForSelector('#talks iframe:not([data-off])[src*="id=trip"]')).contentFrame();
    await chatFrame.waitForFunction(() => document.getElementById('cover')?.hidden);

    // 断网：排队两条离线消息
    down = true;
    await page.evaluate(() => window.dispatchEvent(new Event('offline')));
    await page.waitForSelector('#desk-refresh.offline', { state: 'attached', timeout: 15000 });
    await chatFrame.waitForFunction(() => /先存着/.test(document.getElementById('text')?.placeholder || ''));
    for (const [i, msg] of ['离线消息一', '离线消息二'].entries()) {
      await chatFrame.fill('#text', msg);
      await chatFrame.click('#go');
      await chatFrame.waitForFunction(n => document.querySelectorAll('#heldsay .heldrow').length === n, i + 1);
    }
    await page.waitForFunction(() => document.getElementById('offbar-text')?.textContent === '离线 · 2 处改动存在这台设备上');

    // 恢复在线：服务端有新进展，触发 ask 确认条与顶部琥珀色 todo 提示条
    down = false;
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await page.waitForSelector('#desk-refresh:not(.offline)', { state: 'attached', timeout: 15000 });
    await page.waitForFunction(() => {
      const b = document.getElementById('offbar');
      return b && !b.hidden && b.dataset.kind === 'todo' && document.getElementById('offbar-text')?.textContent === '有 2 句离线时写的话，等你定还发不发';
    }, null, { timeout: 10000 });
    await chatFrame.waitForFunction(() => document.querySelectorAll('#heldsay .heldrow button').length >= 4);

    // 点掉第一条「不发了」：顶部提示条立刻从 2 变为 1
    await chatFrame.locator('#heldsay .heldrow').first().locator('button:has-text("不发了")').click();
    await page.waitForFunction(() => {
      const b = document.getElementById('offbar');
      return b && !b.hidden && b.dataset.kind === 'todo' && document.getElementById('offbar-text')?.textContent === '有 1 句离线时写的话，等你定还发不发';
    });

    // 点第二条「发送」：发完后 #heldsay 与顶部 #offbar 立刻隐藏（不等 12 秒到期）
    await chatFrame.locator('#heldsay .heldrow').first().locator('button:has-text("发送")').click();
    await chatFrame.waitForFunction(() => document.getElementById('heldsay')?.hidden === true);
    await page.waitForFunction(() => {
      const b = document.getElementById('offbar');
      return b && b.hidden === true && !b.dataset.kind;
    });
    assert.deepEqual(sent, ['离线消息二']);
  } finally {
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    await ctx.close();
    termSrv.close();
    await stop(box);
    await rm(s.top, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

test('安卓 App 里离线：隔一阵让 App 把配对的几个地址再试一遍，越问越慢；连上了不再问', { timeout: 60000, skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const s = await setup();
  let box = await start(s);
  const port = box.server.address().port;
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await ctx.addInitScript(() => {
    localStorage.setItem('catbox-offline', '1');
    if (window.top !== window) return;
    window.__asked = [];
    // 退避按 Date.now 算：置了 __now 就停在那一刻，由测试一步步拨
    const now = Date.now.bind(Date);
    Date.now = () => window.__now ?? now();
    window.CatboxAndroid = { capabilities: () => JSON.stringify({ version: 2, keyed: true, methods: ['host.retry'] }), callSync: m => { if (m === 'host.retry') window.__asked.push(performance.now()); return '{"ok":true,"data":true}'; }, call: () => {} };
  });
  const page = await ctx.newPage();
  const asked = () => page.evaluate(() => window.__asked);
  try {
    await page.goto(`http://127.0.0.1:${port}`);
    await page.waitForSelector('.node[data-id="trip"]', { state: 'attached' });
    await page.waitForFunction(() => !!navigator.serviceWorker.controller);
    assert.deepEqual(await asked(), [], '连着时不问');
    const t0 = await page.evaluate(() => (window.__now = Date.now()));
    await stop(box); box = null;
    await page.evaluate(() => window.dispatchEvent(new Event('offline')));
    await page.waitForFunction(() => window.__asked.length === 1);
    // 拨到某一刻，再让心跳落空一次，看这一次问没问
    const asksAt = async ms => {
      await page.evaluate(at => { window.__now = at; }, t0 + ms);
      const missed = page.waitForEvent('requestfailed', r => r.url().includes('/api/ping?probe=1'));
      await page.evaluate(() => window.dispatchEvent(new Event('offline')));
      await missed;
      await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
      return (await asked()).length;
    };
    assert.equal(await asksAt(4999), 1, '不到 5 秒不再问');
    assert.equal(await asksAt(5000), 2, '过了 5 秒再问');
    assert.equal(await asksAt(14999), 2, '第二次要隔 10 秒');
    assert.equal(await asksAt(15000), 3, '过了 10 秒再问');
    await page.evaluate(() => { window.__now = undefined; });
    box = await start(s, port);
    await page.waitForFunction(() => document.getElementById('offbar').hidden, null, { timeout: 20000 });
    const n = (await asked()).length;
    const beat = page.waitForResponse(r => r.url().includes('/api/ping') && r.ok());
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await beat;
    assert.equal((await asked()).length, n, '连上了不再问');
  } finally { await ctx.close(); if (box) await stop(box); await rm(s.top, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
});
