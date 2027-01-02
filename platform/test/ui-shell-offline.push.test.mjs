// 外壳：连不上主服务（重启、断网）不往错误日志里记「请求失败」，接口真回错才记；离线后心跳通一次就恢复
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCatbox } from '../server.mjs';
import { openBrowser } from './_browser.mjs';
import { until } from './_until.mjs';
import { shellBox } from './_shell.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const browser = await openBrowser();
test.after(() => browser?.close());

test('外壳：连不上不记错误，接口回错照记', { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-offline-'));
  const home = path.join(top, 'home');
  await mkdir(home, { recursive: true });
  await writeFile(path.join(home, 'roots.json'), '[]');
  const box = createCatbox({ home, selfDir: plat, catboxDir: path.join(top, 'nest'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const reports = [];
  page.on('request', r => { if (r.url().includes('/api/dev/logs/report')) reports.push(r.postDataJSON()); });
  try {
    // 头一回取对话树连不上
    let fail = 'abort';
    await page.route('**/api/tree*', r => (fail === 'abort' ? r.abort('connectionrefused') : fail === '500' ? r.fulfill({ status: 500, json: { error: '坏了' } }) : r.continue()));
    await page.goto(`http://127.0.0.1:${box.server.address().port}/`);
    // 取不到左栏会写「没取到对话列表」；要记错是在那之前、同一拍里发出去的。再从页面发个探针，探针发出时前面要发的早该数到了
    await page.waitForSelector('#tree .treefail');
    await page.evaluate(() => fetch('/api/ping').then(r => r.text()));
    assert.deepEqual(reports.filter(r => r.source === '请求失败'), [], '连不上不记');
    // 接口真回错：照记
    fail = '500';
    await page.reload();
    for (let i = 0; i < 40 && !reports.some(r => r.source === '请求失败'); i++) await page.waitForTimeout(50);
    assert.ok(reports.some(r => r.source === '请求失败' && /坏了/.test(r.message)), '回错照记');
  } finally {
    await page.close();
    box.server.closeAllConnections?.(); box.server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('外壳：连续两次不通才算离线，离线后心跳通一次就恢复', { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-ping-'));
  const home = path.join(top, 'home');
  await mkdir(home, { recursive: true });
  await writeFile(path.join(home, 'roots.json'), '[]');
  const box = createCatbox({ home, selfDir: plat, catboxDir: path.join(top, 'nest'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  // 离线缓存拦着的请求 page.route 看不到：不让它注册，只测外壳自己的心跳
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, serviceWorkers: 'block' });
  await ctx.addInitScript(() => localStorage.setItem('catbox-offline', '1'));
  const page = await ctx.newPage();
  try {
    let down = true, failed = 0, passed = 0;
    // 每次心跳发出时页面上是不是离线
    const seen = [];
    await page.route(/\/api\/ping\?probe=1/, async r => {
      seen.push(await page.evaluate(() => document.getElementById('desk-refresh').classList.contains('offline')));
      if (down) { failed++; return r.abort('connectionrefused'); }
      passed++;
      return r.fulfill({ json: { ok: true } });
    });
    await page.goto(`http://127.0.0.1:${box.server.address().port}/`);
    await page.waitForSelector('#desk-refresh.offline', { state: 'attached' });
    assert.ok(failed >= 2, '离线前至少两次不通');
    assert.deepEqual(seen.slice(0, 2), [false, false], '只有一次不通还不算离线');
    down = false;
    await page.waitForSelector('#desk-refresh:not(.offline)', { state: 'attached' });
    assert.equal(passed, 1, '通一次就恢复，不等第二次');
  } finally {
    await ctx.close();
    box.server.closeAllConnections?.(); box.server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('慢网：心跳要五六秒才回，不当成离线', { timeout: 60000, skip: browser ? false : '这台机器没装 Playwright' }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-slowping-'));
  const home = path.join(top, 'home');
  await mkdir(home, { recursive: true });
  await writeFile(path.join(home, 'roots.json'), '[]');
  const box = createCatbox({ home, selfDir: plat, catboxDir: path.join(top, 'nest'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, serviceWorkers: 'block' });
  await ctx.addInitScript(() => localStorage.setItem('catbox-offline', '1'));
  const page = await ctx.newPage();
  try {
    // 心跳扣住，由测试拨钟过 5.5 秒再回。超时用的 AbortSignal.timeout 假时钟管不到，换成走 setTimeout 的写法
    const held = [];
    let sent = 0;
    await page.route(/\/api\/ping\?probe=1/, r => { sent++; held.push(r); });
    await page.clock.install();
    await page.addInitScript(() => { AbortSignal.timeout = ms => { const c = new AbortController(); setTimeout(() => c.abort(new DOMException('signal timed out', 'TimeoutError')), ms); return c.signal; }; });
    const slowPong = async () => {
      await until(() => held.length, '外壳发出心跳');
      await page.clock.runFor(5500);
      await held.shift().fulfill({ json: { ok: true } }).catch(() => {});
    };
    // 每次变成离线记一笔；心跳成了的也记（没等到就掐断的没有回应）
    await page.addInitScript(() => {
      window.__flips = 0; window.__pongs = 0;
      const real = window.fetch;
      window.fetch = (...a) => { const p = real(...a); if (String(a[0]).includes('/api/ping?probe=1')) p.then(() => { window.__pongs++; }, () => { window.__lost = (window.__lost || 0) + 1; }); return p; };
      document.addEventListener('DOMContentLoaded', () => { const b = document.getElementById('desk-refresh'); new MutationObserver(() => { if (b.classList.contains('offline')) window.__flips++; }).observe(b, { attributes: true }); });
    });
    await page.goto(`http://127.0.0.1:${box.server.address().port}/`);
    await slowPong();
    await page.waitForFunction(() => window.__pongs >= 1 || window.__lost);
    // 再问一次（像切回来那样），两次都慢也不算
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await page.clock.runFor(1000);   // online 过一会儿才问
    await slowPong();
    await page.waitForFunction(() => window.__pongs >= 2 || window.__lost);
    assert.deepEqual(await page.evaluate(() => [window.__flips, window.__lost || 0]), [0, 0], '慢不是断');
    assert.ok(sent >= 2);
  } finally {
    await ctx.close();
    box.server.closeAllConnections?.(); box.server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('离线重连：电脑通了，对话框里有重载会丢的（没转字的录音、没传完的附件）就不整页重载；没有才重载', { skip: browser ? false : '这台机器没装 Playwright' }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-retry-'));
  const home = path.join(top, 'home'), chats = path.join(top, 'chats');
  await mkdir(home, { recursive: true });
  await mkdir(chats, { recursive: true });
  await writeFile(path.join(home, 'roots.json'), '[]');
  const box = createCatbox({ home, selfDir: plat, chatsDir: chats, catboxDir: path.join(chats, '猫窝'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${box.server.address().port}`;
  const post = (p, body) => fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' }, body: JSON.stringify(body) }).then(r => r.json());
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, serviceWorkers: 'block' });
  await ctx.addInitScript(() => localStorage.setItem('catbox-offline', '1'));
  const page = await ctx.newPage();
  let down = true;
  await page.route('**/term/**', r => r.fulfill({ contentType: 'text/html', body: '<script>window.catboxHolding = () => !!parent.__holding</script>' }));
  await page.route('**/api/ping*', r => (down ? r.abort('connectionrefused') : r.continue()));
  try {
    await page.goto(base);
    await page.waitForSelector('#talks iframe[data-ready]');
    await page.waitForSelector('#desk-refresh.offline');
    await page.evaluate(() => { window.__same = 1; window.__holding = true; });
    const again = page.waitForResponse(r => /\/api\/tree$/.test(r.url()));
    await page.click('#desk-refresh');
    await page.waitForFunction(() => document.getElementById('offbar-text').textContent === '已连上' || !window.__same);
    await again;
    assert.equal(await page.evaluate(() => window.__same), 1, '没重载');
    assert.equal(await page.$eval('#desk-refresh', b => b.classList.contains('retrying')), false);
    await page.waitForSelector('#desk-refresh.offline');
    await page.evaluate(() => { window.__holding = false; });
    await page.click('#desk-refresh');
    await page.waitForFunction(() => !window.__same);
  } finally {
    down = false;
    await ctx.close();
    box.server.closeAllConnections?.(); box.server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('带宽被大图、附件占满，心跳一直等不到回音：还有东西在传就不算断；东西也停了，照旧两次不通就算离线', { timeout: 60000, skip: browser ? false : '这台机器没装 Playwright' }, async () => {
  const s = await shellBox([]), ctx = await browser.newContext({ serviceWorkers: 'block' });
  await ctx.addInitScript(() => localStorage.setItem('catbox-offline', '1'));
  const page = await ctx.newPage();
  try {
    let sent = 0;
    await page.route(/\/api\/ping\?probe=1/, () => { sent++; });   // 一直不回
    await page.route(/\/api\/events$/, r => r.abort());
    await page.clock.install();
    await page.addInitScript(() => { AbortSignal.timeout = ms => { const c = new AbortController(); setTimeout(() => c.abort(new DOMException('signal timed out', 'TimeoutError')), ms); return c.signal; }; });
    await page.goto(s.base);
    const off = () => page.evaluate(() => document.getElementById('desk-refresh').classList.contains('offline'));
    // 等满一次心跳：moving 时每秒有东西过来
    const round = async moving => {
      const was = sent;
      await until(async () => { await page.clock.runFor(1000); if (moving) await page.evaluate(() => window.catboxAlive()); return sent > was; }, '又问了一次');
    };
    await until(() => sent > 0, '发出第一次心跳');
    for (let i = 0; i < 4; i++) { await round(true); assert.equal(await off(), false, `第 ${i + 1} 次：慢不是断`); }
    await round(false); await round(false);
    await page.waitForSelector('#desk-refresh.offline', { state: 'attached' });
  } finally { await ctx.close(); await s.close(); }
});
