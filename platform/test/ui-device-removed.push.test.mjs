// 设备被移除后（接口一律 403）：没有待交的换到配对页，只跳一次；有没交的话留在原页、说明白、给去配对的入口，不反复重载
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { openBrowser } from './_browser.mjs';
import { shellBox } from './_shell.mjs';

const browser = await openBrowser();
test.after(() => browser?.close());

for (const unsent of [false, true]) test(`设备被移除，${unsent ? '有没交的话：停在原页、心跳停下，横条里能去配对' : '没有待交的：换到配对页'}，重载不超过一次`, { skip: browser ? false : '这台机器没装 Playwright' }, async () => {
  const b = await shellBox([{ id: 'aa', name: '甲' }]);
  let removed = false, refused = 0;   // 心跳或取左栏哪个先被拒都算发现了
  // 前面垫一层：移除以后照没配对的设备回（首页给配对页，别的 403）
  const front = http.createServer((q, r) => {
    const u = new URL(q.url, 'http://x');
    if (removed) {
      if (u.pathname === '/') { r.writeHead(200, { 'Content-Type': 'text/html' }); return r.end('<title>PAIR</title>'); }
      refused++;
      r.writeHead(403, { 'Content-Type': 'application/json' }); return r.end('{"error":"这台设备还没配对"}');
    }
    const p = http.request({ host: '127.0.0.1', port: b.port, path: q.url, method: q.method, headers: { ...q.headers, host: `127.0.0.1:${b.port}`, ...(q.headers.origin ? { origin: b.base } : {}) } }, x => { r.writeHead(x.statusCode, x.headers); x.pipe(r); });
    p.on('error', () => r.destroy()); q.pipe(p);
  });
  await new Promise(ok => front.listen(0, '127.0.0.1', ok));
  const base = `http://127.0.0.1:${front.address().port}`, ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  try {
    await ctx.addInitScript(() => localStorage.setItem('catbox-offline', '1'));
    const page = await ctx.newPage();
    await page.goto(base);
    await page.waitForSelector('.node[data-id="aa"]', { state: 'attached' });
    // 外壳存进了离线缓存：重载首页拿到的还是外壳，才会一圈圈转
    await page.waitForFunction(() => navigator.serviceWorker.controller);
    await page.reload();
    await page.waitForSelector('.node[data-id="aa"]', { state: 'attached' });
    let loads = 0; page.on('framenavigated', f => { if (f === page.mainFrame()) loads++; });
    if (unsent) await page.evaluate(() => window.catboxOutbox.say({ id: 'aa', text: '没交的话', after: 0 }));
    removed = true;
    front.closeAllConnections(); b.box.server.closeAllConnections();   // 实时推送断了，外壳马上去问心跳
    if (!unsent) {
      await page.waitForFunction(() => document.title === 'PAIR');
      assert.equal(new URL(page.url()).search, '?probe=1');
      assert.equal(await page.evaluate(() => localStorage.getItem('catbox.lang')), 'zh');
      assert.equal(loads, 1);
      return;
    }
    await page.waitForFunction(() => !document.getElementById('off-repair').hidden && document.getElementById('off-repair').checkVisibility());
    assert.match(await page.textContent('#offbar-text'), /已被移除/);
    // 心跳停了：网络恢复、切回来都不再约下一次
    const booked = await page.evaluate(async () => {
      const asked = [], real = window.setTimeout, get = window.fetch, frame = () => new Promise(r => requestAnimationFrame(r));
      window.fetch = (u, ...a) => { if (String(u).includes('/api/ping')) asked.push(String(u)); return get(u, ...a); };
      window.setTimeout = (f, _t, ...a) => real(f, 0, ...a);   // 约好以后再问的马上跑，看它到底问不问
      dispatchEvent(new Event('online')); document.dispatchEvent(new Event('visibilitychange'));
      for (let i = 0; i < 6; i++) await frame();
      window.setTimeout = real; window.fetch = get;
      return asked;
    });
    assert.deepEqual(booked, []);
    assert.equal(loads, 0);
    assert.ok(refused >= 1);
    assert.equal(await page.evaluate(() => window.catboxOutbox.waiting().length), 1, '没交的还在');
    await page.click('#off-repair');
    await page.waitForFunction(() => document.title === 'PAIR');
  } finally { await ctx.close(); front.closeAllConnections(); front.close(); await b.close(); }
});
