// 皮肤、语言是整个平台的设置：别的设备（手机、另一个窗口）上改了，开着的外壳不用手动刷新就跟上
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCatbox } from '../server.mjs';
import { openBrowser } from './_browser.mjs';
import { shellBox, until } from './_shell.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const browser = await openBrowser();
test.after(() => browser?.close());

test('别处改了皮肤：开着的外壳原地换；改了语言：重新载入成新语言', { skip: browser ? false : '这台机器没装 Playwright' }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-themesync-'));
  const home = path.join(top, 'home');
  await mkdir(home, { recursive: true });
  await writeFile(path.join(home, 'roots.json'), '[]');
  await writeFile(path.join(home, 'theme.json'), JSON.stringify({ mode: 'light', lang: 'zh' }));
  const box = createCatbox({ home, selfDir: plat, catboxDir: path.join(top, 'nest'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${box.server.address().port}`;
  const set = j => fetch(`${base}/api/theme`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' }, body: JSON.stringify(j) });
  const page = await browser.newPage({ viewport: { width: 1100, height: 700 } });
  try {
    // 推送连上：服务器回了事件流的头，就已经记下这条连接（core/events.mjs 先登记再回）
    const pushed = page.waitForResponse(r => r.url().endsWith('/api/events'));
    await page.goto(`${base}/`);
    await page.waitForFunction(() => getComputedStyle(document.documentElement).getPropertyValue('--paper').trim() === '#ffffff');
    await pushed;
    await page.waitForFunction(() => [...document.querySelectorAll('#views iframe')].some(f => f.contentDocument?.readyState === 'complete' && f.contentDocument.location.href !== 'about:blank'));
    await set({ mode: 'dark' });
    await page.waitForFunction(() => getComputedStyle(document.documentElement).getPropertyValue('--paper').trim() === '#16171c', null, { timeout: 8000 });
    await page.waitForFunction(() => [...document.querySelectorAll('#views iframe')].some(f => {
      try { return getComputedStyle(f.contentDocument.documentElement).getPropertyValue('--paper').trim() === '#16171c'; } catch { return false; }
    }), null, { timeout: 8000 });
    await page.evaluate(() => { window.__still = 1; });
    await set({ lang: 'en' });
    await page.waitForFunction(() => !window.__still && window.CATBOX_LANG === 'en', null, { timeout: 8000 });
  } finally {
    await page.close();
    box.server.closeAllConnections?.(); box.server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('跟随系统时系统变深变浅、别处换了皮肤：外壳也告诉中间的对话页，不是只告诉右栏', { skip: browser ? false : '这台机器没装 Playwright' }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-chattone-'));
  const home = path.join(top, 'home');
  await mkdir(home, { recursive: true });
  await writeFile(path.join(home, 'roots.json'), '[]');
  await writeFile(path.join(home, 'theme.json'), JSON.stringify({ mode: '', lang: 'zh' }));
  const box = createCatbox({ home, selfDir: plat, catboxDir: path.join(top, 'nest'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${box.server.address().port}`;
  const set = j => fetch(`${base}/api/theme`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' }, body: JSON.stringify(j) });
  const page = await browser.newPage({ viewport: { width: 1100, height: 700 } });
  // 对话页那一格的深浅（外壳同源时直接写在它的 data-mode 上）
  const mode = () => page.evaluate(() => document.querySelector('#talks iframe')?.contentDocument?.documentElement?.dataset.mode || '');
  const until = async want => { for (let i = 0; i < 80; i++) { if (await mode() === want) return; await page.waitForTimeout(100); } assert.fail(`对话页应是 ${want}，现在是「${await mode()}」`); };
  try {
    await page.emulateMedia({ colorScheme: 'light' });
    const pushed = page.waitForResponse(r => r.url().endsWith('/api/events'));
    await page.goto(`${base}/`);
    await page.waitForFunction(() => { const d = document.querySelector('#talks iframe')?.contentDocument; return d?.readyState === 'complete' && d.location.href !== 'about:blank'; });   // 框先是空白页，那也算载完
    await pushed;   // 推送连上
    await page.emulateMedia({ colorScheme: 'dark' });
    await until('dark');
    await page.emulateMedia({ colorScheme: 'light' });
    await until('light');
    await set({ mode: 'dark' });
    await until('dark');
  } finally {
    await page.close();
    box.server.closeAllConnections?.(); box.server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('对话页收到外壳说的深浅：原地换颜色，再拿一次皮肤', { skip: browser ? false : '这台机器没装 Playwright' }, async () => {
  const { chatPageServer } = await import('./_browser.mjs');
  let themeHits = 0;
  const srv = await chatPageServer(async (req, res, p) => {
    const json = b => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(b)); };
    if (p === '/theme.css') { themeHits++; res.writeHead(200, { 'Content-Type': 'text/css' }); return res.end(''); }
    if (p === '/api/chat/list') return json({ chats: [{ id: 'x', name: 'x' }] });
    if (p === '/term/api/open') return json({ kind: 'chat' });
    if (p === '/term/api/agent/stream') { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write(`data: ${JSON.stringify({ op: 'reset', items: [], phase: 'idle', now: Date.now() })}\n\n`); return; }
  });
  const page = await browser.newPage();
  const paper = () => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--paper').trim());
  try {
    await page.goto(`${srv.base}/term/chat?id=x&tone=light`);
    await page.waitForSelector('#text');
    assert.equal(await paper(), '#fff');
    const before = themeHits;
    await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: { catbox: 'tone', tone: 'dark' }, source: window.parent })));
    await page.waitForFunction(() => getComputedStyle(document.documentElement).getPropertyValue('--paper').trim() === '#16171c');
    await page.evaluate(() => window.catboxTone('light'));
    await page.waitForFunction(() => getComputedStyle(document.documentElement).getPropertyValue('--paper').trim() === '#fff');
    for (let i = 0; i < 20 && themeHits < before + 2; i++) await page.waitForTimeout(50);
    assert.ok(themeHits >= before + 2, '每次都再拿一次皮肤');
  } finally { await page.close(); srv.close(); }
});

test('推送断着的时候别处改了皮肤、语言：重新连上后外壳自己跟上；没取到设置时深浅色不变', { skip: browser ? false : '这台机器没装 Playwright' }, async () => {
  const b = await shellBox([{ id: 'aa', name: '甲' }]), page = await browser.newPage({ colorScheme: 'light' });
  const set = j => fetch(`${b.base}/api/theme`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' }, body: JSON.stringify(j) });
  const paper = want => page.waitForFunction(w => getComputedStyle(document.documentElement).getPropertyValue('--paper').trim() === w, want);
  // 推送由测试拨：连上、断开又连上
  await page.addInitScript(() => { window.EventSource = class extends EventTarget { constructor() { super(); this.readyState = 1; (window.__es ||= []).push(this); } close() { this.readyState = 2; } }; });
  const open = () => page.evaluate(() => window.__es.at(-1).dispatchEvent(new Event('open')));
  try {
    await set({ mode: 'light', lang: 'zh' });
    await page.goto(b.base);
    await page.waitForSelector('.node[data-id="aa"]');
    await paper('#ffffff'); await open();
    await set({ mode: 'dark' }); await open(); await paper('#16171c');
    const toned = () => page.evaluate(() => document.querySelector('#talks iframe').contentDocument.documentElement.dataset.mode);
    await until('框里也是深色', async () => await toned() === 'dark');
    await page.route('**/api/theme', r => r.fulfill({ status: 500, json: {} }));
    const failed = page.waitForResponse(r => r.url().endsWith('/api/theme'));
    await page.evaluate(() => { document.querySelector('#talks iframe').contentDocument.documentElement.dataset.mode = ''; });
    await open(); await failed;
    await until('重新告诉了框', async () => !!await toned());
    assert.equal(await toned(), 'dark');
    await page.unroute('**/api/theme');
    await set({ lang: 'en' }); await open();
    await page.waitForFunction(() => window.CATBOX_LANG === 'en');
  } finally { await page.close(); await b.close(); }
});
