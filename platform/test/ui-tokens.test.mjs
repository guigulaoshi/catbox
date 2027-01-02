// Token 页：大数按四舍五入后的值换单位（不出现 1000K、1000.0M）；读不到用量时说一句，不露原始报错
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCatbox } from '../server.mjs';
import { openBrowser } from './_browser.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const browser = await openBrowser();
test.after(() => browser?.close());

test('Token 页：999 600 写 1.00M 不写 1000K；读不到时说没连上，不露原始报错', { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-tokfmt-'));
  const home = path.join(top, 'home');
  await mkdir(home, { recursive: true });
  const box = createCatbox({ home, selfDir: plat, catboxDir: path.join(top, 'nest'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${box.server.address().port}`;
  const page = await browser.newPage({ viewport: { width: 900, height: 700 } });
  const stat = { input: 999960000, output: 999600, cacheRead: 0, cacheWrite: 0, total: 999600, net: 999600, turns: 3, byAgent: {}, byTalk: {} };
  let broken = false;
  await page.route('**/api/tokens*', r => (broken ? r.abort('failed') : r.fulfill({ contentType: 'application/json', body: JSON.stringify({ grandTotal: stat, daily: [{ day: '2026-12-17', ...stat }], weekly: [], monthly: [] }) })));
  try {
    await page.goto(`${base}/raw/catbox/tabs/tokens/index.html?id=catbox`);
    await page.waitForSelector('#cards .card .v');
    const text = await page.textContent('#cards');
    assert.doesNotMatch(text, /1000K|1000\.0M/, text);
    assert.match(text, /1\.00M/);
    assert.match(text, /1\.00B/);
    broken = true;
    await page.click('#refresh');
    // 旧页面上环形图也有「暂无数据」的空块：等整页换成没连上那一句再比
    await page.waitForFunction(() => [...document.querySelectorAll('#body .empty')].some(e => e.textContent === '没连上，稍后再试'), null, { timeout: 5000 }).catch(() => {});
    assert.deepEqual(await page.$$eval('#body .empty', l => l.map(e => e.textContent)), ['没连上，稍后再试']);
  } finally { await page.close(); box.server.closeAllConnections?.(); box.server.close(); await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
});

test('Token 页：右栏 520px 与手机 390px 下饼图卡片单列堆叠且 Agent 名称不被挤压截断', { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-tokpie-'));
  const home = path.join(top, 'home');
  await mkdir(home, { recursive: true });
  const box = createCatbox({ home, selfDir: plat, catboxDir: path.join(top, 'nest'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${box.server.address().port}`;
  const stat = {
    input: 8370000, output: 1150000, cacheRead: 283600000, cacheWrite: 1470000,
    total: 294600000, net: 9520000, turns: 1429,
    byAgent: {
      antigravity: { total: 209600000 },
      codex: { total: 60500000 },
      claude: { total: 24600000 },
    },
    byTalk: { catbox: { total: 294600000 } },
  };
  const page = await browser.newPage({ viewport: { width: 520, height: 800 } });
  await page.route('**/api/tokens*', r => r.fulfill({ contentType: 'application/json', body: JSON.stringify({ grandTotal: stat, daily: [{ day: '2026-12-28', ...stat }], weekly: [], monthly: [] }) }));
  try {
    for (const width of [520, 390]) {
      await page.setViewportSize({ width, height: 800 });
      await page.goto(`${base}/raw/catbox/tabs/tokens/index.html?id=catbox&lang=en`);
      await page.waitForSelector('.piecard .legrow .ln');
      const info = await page.evaluate(() => {
        const cards = [...document.querySelectorAll('.piecard')].map(c => c.getBoundingClientRect());
        const agentLabels = [...document.querySelectorAll('.piecard')[0].querySelectorAll('.legrow .ln')].map(el => ({
          text: el.textContent,
          clientWidth: el.clientWidth,
          scrollWidth: el.scrollWidth,
        }));
        return {
          cards: cards.map(r => ({ top: Math.round(r.top), bottom: Math.round(r.bottom) })),
          agentLabels,
          overflow: document.documentElement.scrollWidth > window.innerWidth,
        };
      });
      assert.equal(info.overflow, false, `${width}px 不应横向溢出`);
      assert.ok(info.cards.length >= 2, `${width}px 应渲染两张饼图卡片`);
      assert.ok(info.cards[1].top >= info.cards[0].bottom - 1, `${width}px 两张饼图卡片应单列堆叠: ${JSON.stringify(info.cards)}`);
      assert.deepEqual(info.agentLabels.map(x => x.text), ['Antigravity', 'Codex', 'Claude']);
      for (const lbl of info.agentLabels) {
        assert.ok(lbl.clientWidth >= 36 && lbl.scrollWidth <= lbl.clientWidth + 1, `${width}px Agent 名称 ${lbl.text} 被截断: ${JSON.stringify(lbl)}`);
      }
    }
  } finally { await page.close(); box.server.closeAllConnections?.(); box.server.close(); await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
});

test('Token 页（猫窝）：标题写这台电脑，对话以外的单列一行，加起来等于总数；趋势图停在最新时宽窄变了照样贴着最右', { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-toksum-')), home = path.join(top, 'home');
  await mkdir(home, { recursive: true });
  const box = createCatbox({ home, selfDir: plat, catboxDir: path.join(top, 'nest'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${box.server.address().port}`;
  const stat = (total, byTalk) => ({ input: total, output: 0, cacheRead: 0, cacheWrite: 0, total, net: total, turns: 1, byAgent: { codex: { total } }, byTalk });
  const day = stat(900000, { catbox: { total: 200000 }, _other: { total: 700000 } });
  const daily = Array.from({ length: 60 }, (_, i) => ({ day: new Date(Date.UTC(2026, 11, 28 - i)).toISOString().slice(0, 10), ...day }));
  const page = await browser.newPage({ viewport: { width: 1100, height: 800 } });
  await page.route('**/api/tokens*', r => r.fulfill({ json: { grandTotal: day, daily, weekly: [], monthly: [], byId: { catbox: { own: { total: 200000 }, tree: { total: 200000 } } } } }));
  try {
    for (const [lang, title, rest] of [['zh', '这台电脑', '对话以外'], ['en', 'This computer', 'Outside chats']]) {
      await page.goto(`${base}/raw/catbox/tabs/tokens/index.html?id=catbox&lang=${lang}`);
      await page.waitForFunction(t => document.querySelector('#head b')?.textContent === t, title);
      const pie = await page.$eval('.piecard:nth-child(2)', c => ({ sum: c.querySelector('.center b').textContent, rows: [...c.querySelectorAll('.ln')].map(x => x.textContent) }));
      assert.equal(pie.sum, '900K', '和总数对得上'); assert.equal(pie.rows.length, 2); assert.equal(pie.rows[1], rest);
    }
    const edge = () => page.$eval('.chart', c => Math.round(c.scrollWidth - c.clientWidth - c.scrollLeft));
    await page.waitForFunction(() => { const c = document.querySelector('.chart'); return c.scrollLeft > 0 && c.scrollWidth - c.clientWidth - c.scrollLeft < 2; });
    for (const width of [520, 1100, 390]) {
      await page.setViewportSize({ width, height: 800 });
      await page.waitForFunction(() => { const c = document.querySelector('.chart'); return c.scrollWidth - c.clientWidth - c.scrollLeft < 2; }, null, { timeout: 5000 }).catch(() => {});
      assert.ok(await edge() < 2, `${width}px 最新的那根跑到屏幕外了：${await edge()}`);
    }
    // 往前翻着看的，变宽窄不拽回来
    await page.$eval('.chart', c => new Promise(ok => { c.addEventListener('scroll', ok, { once: true }); c.scrollLeft = 100; }));
    await page.setViewportSize({ width: 520, height: 800 });
    await page.evaluate(() => new Promise(ok => requestAnimationFrame(() => requestAnimationFrame(ok))));
    assert.ok(await edge() > 50);
  } finally { await page.close(); box.server.closeAllConnections?.(); box.server.close(); await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
});
