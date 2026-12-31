// 右栏页签：声明 mobile: false 的手机上不列；产物变了自动刷新，keep 的页和正在忙的对话不刷
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { openBrowser, phonePage } from './_browser.mjs';
import { shellBox, until } from './_shell.mjs';

const browser = await openBrowser();
const ui = { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' };
test.after(() => browser?.close());

const names = page => page.$$eval('#tabs button', l => l.map(b => b.textContent.trim()));
const open = async (page, base, id) => {
  await page.goto(`${base}/?lang=zh`);
  await page.waitForSelector(`.node[data-id="${id}"] button.name`);
  await page.evaluate(id => document.querySelector(`.node[data-id="${id}"] button.name`).click(), id);
};
const tab = (page, name) => page.evaluate(name => [...document.querySelectorAll('#tabs button')].find(b => b.textContent.trim() === name).click(), name);

test('声明 mobile: false 的页签：电脑上有，手机上不列', ui, async () => {
  const s = await shellBox([{ id: 'r', name: '示例', tabs: [{ name: '甲页', file: 'a.html' }, { name: '只在电脑', file: 'b.html', mobile: false }] }]);
  const desk = await browser.newPage({ viewport: { width: 1280, height: 820 } }), phone = await phonePage(browser);
  try {
    for (const [page, want] of [[desk, true], [phone, false]]) {
      await open(page, s.base, 'r');
      await page.waitForFunction(() => [...document.querySelectorAll('#tabs button')].some(b => b.textContent.trim() === '甲页'));
      assert.equal((await names(page)).includes('只在电脑'), want);
    }
  } finally { await desk.close(); await phone.context().close(); await s.close(); }
});

test('手机：页签在底部、带图标；框里穿上来的左右滑动翻栏，顶上三个钮跟着走', ui, async () => {
  const s = await shellBox([{ id: 'r', name: '示例', tabs: [{ name: '甲页', file: 'a.html' }] }]);
  const page = await phonePage(browser);
  try {
    await open(page, s.base, 'r');
    const on = pane => page.waitForFunction(pane => document.body.dataset.pane === pane && document.querySelector(`.mtop-tabs button[data-pane="${pane}"]`).getAttribute('aria-selected') === 'true', pane);
    await on('mid');
    // 滑动要等三栏停稳了才认：发了没翻就再发
    const swipe = (dir, to) => page.waitForFunction(([dir, to]) => { if (document.body.dataset.pane === to) return true; window.postMessage({ catbox: 'swipe', dir }, '*'); return false; }, [dir, to], { polling: 100 });
    await swipe('next', 'right'); await on('right');
    await page.waitForFunction(() => document.querySelector('#tabs button'));
    assert.ok(await page.evaluate(() => [...document.querySelectorAll('#tabs button')].every(b => b.querySelector('svg'))), '每个页签带图标');
    assert.ok(await page.evaluate(() => document.getElementById('tabs').getBoundingClientRect().top >= document.getElementById('views').getBoundingClientRect().bottom - 1), '页签在页面下面');
    await swipe('prev', 'mid'); await on('mid');
  } finally { await page.context().close(); await s.close(); }
});

test('页面自动刷新：正在忙的对话不刷，keep 的页一直不刷', ui, async () => {
  const s = await shellBox([{ id: 'r', name: '示例', tabs: [{ name: '甲页', file: 'a.html' }, { name: '常开', file: 'k.html', keep: true }] }]);
  const page = await browser.newPage({ viewport: { width: 1280, height: 820 } });
  try {
    for (const f of ['a.html', 'k.html']) await writeFile(path.join(s.top, 'r', f), `<p>${f}</p>`);
    let busy = [], asked = 0;
    await page.route('**/api/busy', route => { asked++; return route.fulfill({ json: { busy } }); });
    // 每次自动刷新的地址带着那次的时间戳 _cb
    const loads = [];
    page.on('request', r => { const u = new URL(r.url()); if (u.searchParams.has('_cb')) loads.push({ file: u.pathname.split('/').pop(), at: Number(u.searchParams.get('_cb')) }); });
    await open(page, s.base, 'r');
    const loaded = file => page.waitForFunction(file => [...document.querySelectorAll('#views iframe')].some(f => f.contentDocument?.body?.textContent === file), file);
    await tab(page, '常开'); await loaded('k.html');
    await tab(page, '甲页'); await loaded('a.html');
    const reload = async () => (await fetch(`${s.base}/api/ui/reload`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' }, body: JSON.stringify({ id: 'r' }) })).json();

    busy = ['示例'];
    const before = asked, first = await reload();
    await until(() => asked > before, '刷新前问过哪些对话在忙');
    busy = [];
    const second = await reload();
    await until(() => loads.some(x => x.file === 'a.html' && x.at >= second.stamp), '不忙了照常刷新');
    assert.deepEqual(loads.filter(x => x.file === 'a.html' && x.at >= first.stamp && x.at < second.stamp), [], '忙的时候那一次没刷');
    assert.deepEqual(loads.filter(x => x.file === 'k.html' && x.at >= first.stamp), [], 'keep 的页不刷');
    assert.equal(await page.evaluate(() => [...document.querySelectorAll('#views iframe')].find(f => f.name.endsWith('常开')).dataset.stale), undefined, 'keep 的页也不记成过期');
  } finally { await page.close(); await s.close(); }
});
