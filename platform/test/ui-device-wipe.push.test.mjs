// 设备被移除（或换了访问密码被退出）以后，整条走一遍：存着的对话、列表清干净，没发的话、没交的稿子、草稿和设置留着；断网再开是说明页；重新登录后都回来。
// 没得到电脑明确一句「移除了」的（断网、网关出错、没说原因）一样都不清
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { openBrowser, untilIn } from './_browser.mjs';
import { shellBox } from './_shell.mjs';
import { until } from './_until.mjs';

const browser = await openBrowser(), opt = { timeout: 90000, skip: browser ? false : '这台机器没装 Playwright' };
test.after(() => browser?.close());
const PAIR = await readFile(new URL('../web/pair.html', import.meta.url), 'utf8');
const GUEST = ['/pair.js', '/wipe.js', '/outbox.js', '/android-bridge.js', '/sw.js', '/logo-small.png'];

// 电脑前面垫一层，照外网口的样子回：st.out 是移除了没有，st.mode 是怎么答「为什么退出」（why / none 没说 / 502），st.bad 整个网关出错；down / up 断网、恢复
async function setup(lang = 'zh') {
  const b = await shellBox([{ id: 'aa', name: '机密甲' }, { id: 'bb', name: '机密乙' }]), st = { out: false, mode: 'why', bad: false, why: 0, pings: 0 };
  const make = () => http.createServer((q, r) => {
    const u = new URL(q.url, 'http://x'), send = (code, body, type = 'application/json', more = {}) => { r.writeHead(code, { 'Content-Type': type, ...more }); r.end(typeof body === 'string' ? body : JSON.stringify(body)); };
    if (u.pathname === '/api/ping') st.pings++;
    if (st.bad) return send(502, '<h1>bad gateway</h1>', 'text/html');
    if (u.pathname === '/api/devices/auth-mode') { st.why++; return st.mode === '502' ? send(502, '{}') : send(200, { password: false, ...(st.out && st.mode === 'why' ? { why: 'removed' } : {}) }); }
    if (u.pathname === '/api/devices/pin') { st.out = false; return send(200, { ok: true, to: '/' }); }
    if (st.out && !GUEST.includes(u.pathname)) return /text\/html/.test(q.headers.accept || '') ? send(200, PAIR, 'text/html; charset=utf-8', { 'X-Catbox-Missing': '1' }) : send(403, { error: '这台设备还没配对' });
    const p = http.request({ host: '127.0.0.1', port: b.port, path: q.url, method: q.method, headers: { ...q.headers, host: `127.0.0.1:${b.port}`, ...(q.headers.origin ? { origin: b.base } : {}) } }, x => { r.writeHead(x.statusCode, x.headers); x.pipe(r); });
    p.on('error', () => r.destroy()); q.pipe(p);
  });
  let front = make(), port = 0;
  const up = async () => { front = make(); await new Promise(ok => front.listen(port, '127.0.0.1', ok)); port = front.address().port; };
  const down = async () => { front.closeAllConnections(); await new Promise(ok => front.close(ok)); };
  await up();
  const base = `http://127.0.0.1:${port}/`, ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: lang === 'en' ? 'en-US' : 'zh-CN' }), errors = [];
  await ctx.addInitScript(l => { localStorage.setItem('catbox-offline', '1'); localStorage.setItem('catbox.lang', l); }, lang);
  const open = async (at = base) => { const page = await ctx.newPage(); page.on('pageerror', e => errors.push(e.message)); await page.goto(at); return page; };
  // 打开、等离线缓存接管并存好列表，再放进各样存着的东西
  const seeded = async () => {
    const page = await open();
    await page.waitForSelector('.node[data-id="aa"]', { state: 'attached' });
    await page.waitForFunction(() => navigator.serviceWorker.controller);
    await page.reload();
    await page.waitForSelector('.node[data-id="aa"]', { state: 'attached' });
    await untilIn(page, () => caches.match('/api/tree').then(r => !!r));
    await page.evaluate(async () => {
      for (const [k, v] of Object.entries({ 'catbox-items:aa': '[{"text":"机密一句"}]', 'catbox-items': '["catbox-items:aa"]', 'catbox-said:aa': '["机密说过"]', 'catbox-ahead:aa': 'done:1', 'catbox-draft:aa': '{"text":"草稿还在","at":1}', 'catbox.widths': '{"left":300}' })) localStorage.setItem(k, v);
      sessionStorage.setItem('catbox-draft:bb', '{"text":"无痕草稿","at":1}'); sessionStorage.setItem('catbox.keep:/x|aa', '"机密"');
      await (await caches.open('catbox-offline-v1')).put('/raw/aa/.catbox/tabs/x/index.html', new Response('机密页面'));
      const db = await new Promise(ok => { const r = indexedDB.open('cupcat-pieces', 1); r.onupgradeneeded = () => r.result.createObjectStore('data'); r.onsuccess = () => ok(r.result); }); db.close();
      const box = window.catboxOutbox;
      await box.adopt({ uid: 'u1', id: 'aa', path: '稿.md', name: '机密稿' }, '机密正文');
      await box.adopt({ uid: 'u2', id: 'bb', path: '稿.md' }, '原来的'); await box.edit({ uid: 'u2', id: 'bb', path: '稿.md' }, '改过没交');
      await box.say({ id: 'nowhere', uid: 'nowhere', text: '没交的话' });
    });
    return page;
  };
  const cut = async page => { front.closeAllConnections(); b.box.server.closeAllConnections(); await page?.evaluate(() => dispatchEvent(new Event('online'))); };   // 实时推送断了；给了 page 的让它马上去问心跳
  return { b, st, ctx, base, errors, open, seeded, up, down, cut, close: async () => { await ctx.close(); await down().catch(() => {}); await b.close(); } };
}
// 这个来源下存着的全部
const dump = page => page.evaluate(async () => {
  const cached = {};
  for (const n of await caches.keys()) { const c = await caches.open(n); for (const k of await c.keys()) cached[k.url] = await (await c.match(k)).text(); }
  const rows = await new Promise((ok, no) => { const r = indexedDB.open('catbox-outbox', 1); r.onupgradeneeded = () => r.result.createObjectStore('rows'); r.onerror = no; r.onsuccess = () => { const q = r.result.transaction('rows').objectStore('rows').getAll(); q.onsuccess = () => { r.result.close(); ok(q.result); }; }; });
  return { local: { ...localStorage }, session: { ...sessionStorage }, cached, rows, dbs: (await indexedDB.databases()).map(d => d.name) };
});
const wiped = page => page.waitForFunction(() => document.documentElement.dataset.wiped === '1');
function assertClean(d) {
  // 程序文件里没有这些字；没交的稿子、话里也没有
  assert.doesNotMatch(JSON.stringify([d.local, d.session, d.cached, d.rows]), /机密/);
  assert.ok(!Object.keys(d.cached).some(u => /\/api\/|\/raw\/aa\//.test(u)), Object.keys(d.cached).join());
  assert.ok(!Object.keys(d.local).some(k => /^catbox-(items|said|ahead|lit)|^catbox\.(pick|closed|seenDone|lastView)/.test(k)), Object.keys(d.local).join());
  assert.ok(!d.dbs.includes('cupcat-pieces'));
  assert.match(d.local['catbox-draft:aa'], /草稿还在/); assert.equal(d.local['catbox.widths'], '{"left":300}'); assert.ok(d.local['catbox.lang']);
  assert.deepEqual(d.rows.map(r => r.text).sort(), ['改过没交', '没交的话'].sort());
}

test('开着两个标签页时被移除：都到登录页、清干净，没交的和草稿留着；断网再开是说明页；重新登录后列表回来、草稿和没发的都在', opt, async () => {
  const t = await setup();
  try {
    const one = await t.seeded(), two = await t.open();
    await two.waitForSelector('.node[data-id="aa"]', { state: 'attached' });
    t.st.out = true; t.cut();
    for (const p of [one, two]) { await p.waitForSelector('#f:not([hidden])'); await wiped(p); assert.match(await p.textContent('#why'), /被移除了.*没发出去的话和草稿还在/); }
    const d = await dump(one);
    assertClean(d); assert.match(d.session['catbox-draft:bb'], /无痕草稿/);
    await two.close();

    // 断网再开：说明页，不露列表、不转圈
    await t.down();
    await one.goto(`${t.base}?boot=1`);
    assert.match(await one.textContent('#catbox-removed'), /已经从电脑上移除/);
    assert.equal(await one.locator('#cols, .cb-loading, .node').count(), 0);
    await wiped(one); assertClean(await dump(one));

    // 连上了自己到登录页，输码进去
    await t.up();
    await one.evaluate(() => dispatchEvent(new Event('online')));
    await one.waitForSelector('#f:not([hidden])');
    await one.fill('#pin', '123456'); await one.click('#go');
    await one.waitForSelector('.node[data-id="aa"]', { state: 'attached' });
    await untilIn(one, async () => !await caches.has('catbox-wiped') && !!await caches.match('/api/tree'));   // 离线缓存又接着存了
    const back = await dump(one);
    assert.equal(back.local['catbox-wiped'], undefined);
    assert.match(back.local['catbox-draft:aa'], /草稿还在/);
    assert.ok(back.rows.some(r => r.text === '没交的话') && back.rows.some(r => r.text === '改过没交'));
    // 又能离线打开了
    await t.down(); await one.reload();
    await one.waitForSelector('.node[data-id="aa"]', { state: 'attached' });
    assert.deepEqual(t.errors, []);
  } finally { await t.close(); }
});

test('没开着时被移除，下次打开直接是登录页：照样清；清到一半关掉、断网再开：说明页接着清，英文界面是英文', opt, async () => {
  const t = await setup('en');
  try {
    let page = await t.seeded(); await page.close();
    t.st.out = true;
    page = await t.open(); await wiped(page); assertClean(await dump(page));
    assert.match(await page.textContent('#why'), /removed on the computer\. .*Unsent messages and drafts are still on this device/);
    // 刚做完记号就被关掉：东西还在
    await page.evaluate(async () => { localStorage.setItem('catbox-items:aa', '机密一句'); await (await caches.open('catbox-offline-v1')).put('/api/tree', new Response('机密')); });
    await page.close(); await t.down();
    page = await t.open();
    const say = await page.textContent('#catbox-removed');
    assert.match(say, /removed on your computer/); assert.doesNotMatch(say, /[\u4e00-\u9fff]/);
    await wiped(page); assertClean(await dump(page));
  } finally { await t.close(); }
});

test('对话页里有只在内存里的东西（正在录的音）：存着的当场清，页面等它弄完再走', opt, async () => {
  const t = await setup();
  try {
    const page = await t.seeded();
    // 对话那个框在、真载完了再动它：没载完时挂上的，换页就冲掉了
    await page.waitForFunction(() => { const w = document.querySelector('#talks iframe')?.contentWindow; return w && w.location.href !== 'about:blank' && w.document.readyState === 'complete'; });
    await page.evaluate(() => { window.__hold = true; document.querySelector('#talks iframe').contentWindow.catboxHolding = () => window.__hold; });
    t.st.out = true; t.cut();
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('catbox-wiped') || '{}').done);
    assert.match(await page.textContent('#offbar-text'), /已被移除/); assert.ok(await page.locator('#off-repair').isVisible());
    assertClean(await dump(page));
    await page.evaluate(() => { window.__hold = false; });
    await page.waitForSelector('#f:not([hidden])');
  } finally { await t.close(); }
});

test('不是明确移除的一样都不清：断网、网关出错、问原因时出错、只说没配对没说原因', opt, async () => {
  const t = await setup();
  try {
    let page = await t.seeded();
    const kept = async why => { const d = await dump(page); assert.match(d.local['catbox-items:aa'] || '', /机密一句/, why); assert.equal(d.local['catbox-wiped'], undefined, why); assert.ok(d.cached[`${t.base}api/tree`], why); assert.ok(d.cached[`${t.base}raw/aa/.catbox/tabs/x/index.html`], why); };
    const offline = () => page.waitForFunction(() => !document.getElementById('offbar').hidden && /离线/.test(document.getElementById('offbar-text').textContent));
    const online = () => page.waitForFunction(() => document.getElementById('offbar').hidden || !/离线/.test(document.getElementById('offbar-text').textContent));
    await t.down(); await page.evaluate(() => dispatchEvent(new Event('offline'))); await offline(); await kept('断网');
    await t.up(); await online();
    t.st.bad = true; await t.cut(page); await offline(); await kept('网关出错');
    t.st.bad = false; await online();
    // 心跳说没配对，问原因时网关出错：不清，过会儿再问
    t.st.out = true; t.st.mode = '502'; await t.cut(page);
    await until(() => t.st.why >= 2); await kept('问原因时出错');
    // 答了，没说是移除的：停在原页（有没交的），不清；去登录页也不清
    t.st.mode = 'none';
    await page.waitForFunction(() => !document.getElementById('off-repair').hidden); await kept('没说原因');
    await page.click('#off-repair'); await page.waitForSelector('#f:not([hidden])'); await kept('登录页上没说原因');
    assert.equal(await page.locator('#why').isHidden(), true);
  } finally { await t.close(); }
});
