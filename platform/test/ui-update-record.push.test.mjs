// 「设置 › 通用 › 版本」：升级方案按 Markdown 排出来，里面的 HTML、脚本链接、外面的图都不起作用；说明小字跟右边的版本对齐
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createCatbox } from '../server.mjs';
import { openBrowser } from './_browser.mjs';

const browser = await openBrowser();
test.after(() => browser?.close());

test('更新记录：方案排成标题、列表，不露 Markdown 原文，也跑不了里面的东西；失败的说明靠右', { skip: !browser, timeout: 60000 }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-record-')), home = path.join(top, 'home');
  await mkdir(home, { recursive: true });
  const box = createCatbox({ home, catboxDir: path.join(top, 'nest'), templatesDir: path.join(top, 'none'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const page = await browser.newPage({ viewport: { width: 560, height: 900 } }), outside = [];
  page.on('request', r => { if (r.url().includes('example.invalid')) outside.push(r.url()); });
  const view = { source: false, current: 'v2.0.0', latest: 'v2.0.0', upgrade: { active: false, phase: 'done', by: 'Claude', summary: '已经更新好了', hasPlan: true } };
  let now = view;
  await page.route('**/api/update', r => r.fulfill({ json: now }));
  await page.route('**/api/update/plan', r => r.fulfill({ json: { text: '# 方案\n\n## 步骤\n- 先看**现状**\n- 再换\n\n<img src=x onerror="window.hit=1"><script>window.hit=1</script>\n\n[点](javascript:window.hit=1) ![图](https://example.invalid/a.png)' } }));
  try {
    const url = `http://127.0.0.1:${box.server.address().port}/raw/catbox/tabs/settings/index.html?lang=zh`;
    await page.goto(url);
    await page.click('.selfplan summary');
    await page.waitForSelector('.selfplan .md h2');
    assert.deepEqual(await page.$$eval('.selfplan .md :is(h1, h2, li, strong)', e => e.map(x => x.textContent)), ['方案', '步骤', '先看现状', '现状', '再换']);
    assert.doesNotMatch(await page.innerText('.selfplan .md'), /^#|\*\*/m);
    assert.equal(await page.$$eval('.selfplan .md :is(img, script, a[href^="javascript"])', e => e.length), 0);
    assert.equal(await page.evaluate(() => window.hit), undefined);
    assert.deepEqual(outside, []);
    now = { ...view, error: '更新到一半停了', upgrade: { active: false, phase: 'failed', hasPlan: false } };
    await page.reload();
    await page.waitForSelector('#self-version .note');
    const gap = await page.$eval('#self-version', box => { const r = document.createRange(); r.selectNodeContents(box.querySelector('.note')); return Math.abs(r.getBoundingClientRect().right - box.getBoundingClientRect().right); });
    assert.ok(gap < 2, `说明跟右边差 ${gap}`);
  } finally { await page.close(); box.server.closeAllConnections?.(); await new Promise(r => box.server.close(r)); await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});
