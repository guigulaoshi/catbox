// 刷新钮：网慢时点下去马上转，内容真回来才停；转着再点不重来；有更新要整页重载的也先转
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCatbox } from '../server.mjs';
import { openBrowser } from './_browser.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const browser = await openBrowser();
test.after(() => browser?.close());

for (const [name, btn, viewport] of [['手机', '#mtop-refresh', { width: 390, height: 844 }], ['电脑', '#desk-refresh', { width: 1200, height: 800 }]]) {
  test(`${name}：网慢时点刷新，当场转圈，内容回来才停，转着再点不重来`, { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
    const top = await mkdtemp(path.join(tmpdir(), 'catbox-refresh-')), home = path.join(top, 'home'), chats = path.join(top, 'chats');
    await mkdir(home, { recursive: true }); await mkdir(chats, { recursive: true });
    await writeFile(path.join(home, 'roots.json'), '[]');
    const box = createCatbox({ home, selfDir: plat, chatsDir: chats, catboxDir: path.join(chats, '猫窝'), agentOptions: { models: async () => ({}) } });
    await new Promise(r => box.server.listen(0, '127.0.0.1', r));
    const page = await browser.newPage({ viewport });
    let slow = false, held = [];
    await page.route('**/api/tree', r => (slow ? void held.push(r) : r.continue()));
    await page.route('**/term/**', r => r.fulfill({ contentType: 'text/html', body: '<p>对话</p>' }));
    try {
      await page.goto(`http://127.0.0.1:${box.server.address().port}/?lang=zh`);
      await page.waitForSelector('#talks iframe[data-ready]');
      await page.waitForFunction(() => document.querySelector('#home .hname')?.textContent);
      slow = true;
      const look = () => page.$eval(btn, b => [b.classList.contains('spin'), b.getAttribute('aria-busy'), getComputedStyle(b.querySelector('.reficon')).animationName]);
      // 点下去的同一拍里就在转
      assert.equal(await page.$eval(btn, b => { b.click(); return b.classList.contains('spin'); }), true);
      assert.deepEqual(await look(), [true, 'true', 'cb-spin']);
      while (!held.length) await page.evaluate(() => new Promise(r => requestAnimationFrame(r)));
      await page.click(btn); await page.click(btn);
      // 过了最短的半秒，内容没回来就还在转
      await page.evaluate(() => { window.__t = performance.now(); });
      await page.waitForFunction(() => performance.now() - window.__t > 900);
      assert.equal((await look())[0], true);
      assert.equal(held.length, 1, '转着再点不重来');
      slow = false; for (const r of held) await r.continue();
      await page.waitForFunction(s => !document.querySelector(s).classList.contains('spin'), btn);
      assert.equal(await page.getAttribute(btn, 'aria-busy'), null);
    } finally {
      await page.close(); box.server.closeAllConnections?.(); box.server.close();
      await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });
}
