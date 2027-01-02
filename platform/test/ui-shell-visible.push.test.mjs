// 外壳：模板自己的「设置」页（在「系统 › 设置」里）跟别的页一样算在看、切回来先叫醒服务；系统切深浅色时告诉安卓壳换状态栏
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { openBrowser } from './_browser.mjs';
import { shellBox, until } from './_shell.mjs';

const browser = await openBrowser(), ui = { skip: browser ? false : '这台机器没装 Playwright' };
test.after(() => browser?.close());

test('开着模板的设置页：报它的端口在看；切走再切回，先叫醒它的服务', ui, async () => {
  const svc = http.createServer((q, r) => { r.writeHead(200, { 'Content-Type': 'text/html' }); r.end('<p>svc</p>'); });
  await new Promise(ok => svc.listen(0, '127.0.0.1', ok));
  const port = svc.address().port, b = await shellBox([{ id: 'aa', name: '甲', tabs: [{ id: 'p', name: '页', url: 'http://127.0.0.1:1/p' }, { id: 's', name: '设置', url: `http://127.0.0.1:${port}/s` }] }]);
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  try {
    const woke = [], seen = [];
    await page.route('**/api/procs/wake', r => { woke.push(JSON.parse(r.request().postData()).url); return r.fulfill({ json: { up: true } }); });
    await page.route('**/api/procs/seen', r => { seen.push(...JSON.parse(r.request().postData()).ports); return r.fulfill({ json: {} }); });
    await page.goto(b.base);
    await page.click('.node[data-id="aa"] .name');
    await page.click('#tabs [data-tkey="settings"]');
    await page.waitForSelector('iframe[name="cb:aa|ui:设置"]');
    await page.evaluate(() => { document.dispatchEvent(new Event('visibilitychange')); });
    await until(() => seen.includes(port), '报了设置页的端口');
    await page.click('#tabs [data-tkey="ui:页"]');
    woke.length = 0;
    await page.click('#tabs [data-tkey="settings"]');
    await until(() => woke.some(u => new URL(u).port === String(port)), '切回来叫醒设置页的服务');
  } finally { await page.close(); svc.closeAllConnections(); svc.close(); await b.close(); }
});

test('系统切到深色：告诉安卓壳换状态栏', ui, async () => {
  const b = await shellBox([{ id: 'aa', name: '甲' }]), ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: 'light' });
  try {
    await ctx.addInitScript(() => { if (window.top !== window) return; window.__calls = []; window.CatboxAndroid = { capabilities: () => JSON.stringify({ version: 2, keyed: true, methods: ['ui.setTheme'] }), callSync: (m, p) => { window.__calls.push([m, p]); return '{"ok":true,"data":true}'; }, call: () => {} }; });
    const page = await ctx.newPage(); await page.goto(b.base);
    const calls = () => page.evaluate(() => window.__calls.filter(x => x[0] === 'ui.setTheme').map(x => JSON.parse(x[1]).mode));
    await until(async () => (await calls()).length, '起好时说过一次');
    await page.evaluate(() => { window.__calls.length = 0; });
    await page.emulateMedia({ colorScheme: 'dark' });
    assert.deepEqual(await until(async () => { const c = await calls(); return c.length && c; }, '切深色时再说一次'), ['system']);
  } finally { await ctx.close(); await b.close(); }
});

test('安卓壳：打开时把深浅色和语言告诉它记着；没问到选的是哪种就不说，不盖掉它记着的', ui, async () => {
  const b = await shellBox([{ id: 'aa', name: '甲' }]);
  const open = async fail => {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: 'light' });
    await ctx.addInitScript(() => { if (window.top !== window) return; window.__calls = []; window.CatboxAndroid = { capabilities: () => JSON.stringify({ version: 2, keyed: true, methods: ['ui.setTheme'] }), callSync: (m, p) => { window.__calls.push([m, p]); return '{"ok":true,"data":true}'; }, call: () => {} }; });
    const page = await ctx.newPage(); let asked = 0;
    await page.route('**/api/theme', async r => { if (fail) await r.abort(); else await r.fulfill({ json: { mode: 'dark', lang: 'zh' } }); asked++; });
    await page.goto(`${b.base}/?lang=zh`);
    await until(() => asked, '问过深浅色');
    return { ctx, page, calls: () => page.evaluate(() => window.__calls.filter(x => x[0] === 'ui.setTheme').map(x => JSON.parse(x[1]))) };
  };
  try {
    const good = await open(false);
    assert.deepEqual(await until(async () => { const c = await good.calls(); return c.length && c[0]; }, '说过一次'), { mode: 'dark', lang: 'zh' });
    await good.ctx.close();
    const bad = await open(true);
    await bad.page.waitForSelector('.node[data-id="aa"]', { state: 'attached', timeout: 10000 });
    await bad.page.emulateMedia({ colorScheme: 'dark' });
    await bad.page.waitForFunction(() => matchMedia('(prefers-color-scheme: dark)').matches);
    await bad.page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
    assert.deepEqual(await bad.calls(), []);
    await bad.ctx.close();
  } finally { await b.close(); }
});
