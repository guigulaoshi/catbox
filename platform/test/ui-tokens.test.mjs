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
