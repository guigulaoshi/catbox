// 左滑删除：任务页一行左滑露出删除键，点了等于点叉（能撤销）；滑开着往右滑回去只收起、不翻栏；上下滚和只点一下不露
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCatbox } from '../server.mjs';
import { openBrowser, phonePage } from './_browser.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const browser = await openBrowser();
test.after(() => browser?.close());

test('任务页左滑删除：真手指滑动', { skip: browser ? false : '这台机器没装 Playwright' }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-swipe-'));
  const home = path.join(top, 'runtime'), nest = path.join(top, 'chats', '猫窝');
  await mkdir(home, { recursive: true });
  await mkdir(path.join(nest, '.catbox'), { recursive: true });
  await writeFile(path.join(nest, '.catbox', 'todos.json'), JSON.stringify({ items: [
    { id: 't_a', text: '浇花', status: 'todo', done: false, images: [], at: Date.now() },
    { id: 't_b', text: '买什么', status: 'todo', kind: 'triage', done: false, images: [], at: Date.now() },
    { id: 't_c', text: '等回信', status: 'waiting', waitUntil: Date.now() + 3 * 86400e3, images: [], at: Date.now() },
    { id: 't_d', text: '倒垃圾', status: 'done', done: true, images: [], at: Date.now() },
  ] }));
  const box = createCatbox({ home, selfDir: plat, catboxDir: nest, agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const page = await phonePage(browser);
  page.setDefaultTimeout(8000);
  try {
    const base = `http://127.0.0.1:${box.server.address().port}`;
    // 套进一层框，跟外壳里一样；外壳的翻栏判断看的是行上的 data-swipe
    await page.goto(`${base}/raw/catbox/tabs/dev/index.html?id=catbox&view=todo&lang=zh`);
    const cdp = await page.context().newCDPSession(page);
    const swipe = async (text, dx, dy = 0) => {
      const at = await page.locator('.todo-row:not(.gone)', { hasText: text }).evaluate(e => { e.scrollIntoView({ block: 'center' }); const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2 + 60, y: r.top + 14 }; });
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: at.x, y: at.y }] });
      for (let i = 1; i <= 6; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: at.x + dx * i / 6, y: at.y + dy * i / 6 }] });
      const mid = await page.evaluate(() => !!document.querySelector('[data-swipe]'));
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      return mid;
    };
    const opened = () => page.locator('[data-swipe]').count();
    await page.waitForSelector('.todo-del');
    for (const k of ['waiting', 'done']) await page.evaluate(k => { document.querySelector(`[data-fold="${k}"]`).open = true; }, k);
    for (const text of ['浇花', '买什么', '等回信', '倒垃圾']) {
      assert.equal(await swipe(text, -110), true, `${text}：滑着时行上有记号，外壳不翻栏`);
      assert.equal(await opened(), 1, `${text} 滑开，别的收起`);
    }
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, '不撑出横向滚动');
    assert.equal(await swipe('倒垃圾', 110), true, '往回滑也不翻栏');
    assert.equal(await opened(), 0, '收起了');
    assert.equal(await swipe('浇花', 110), false, '合着时往右滑不管，留给翻栏');
    await swipe('浇花', -30);
    assert.equal(await opened(), 0, '只滑一点点不露');
    assert.equal(await page.locator('.todo-row.selected').count(), 0, '滑动不当成勾选');
    await swipe('浇花', -110);
    await page.locator('.todo-row', { hasText: '浇花' }).locator('.swipe-key').tap();
    await page.waitForSelector('.todo-row.gone');
    assert.match(await page.textContent('.todo-row.gone'), /已删除\s*浇花.*撤销/, '删了能撤销');
    assert.equal(await page.locator('.todo-row .todo-del').first().isVisible(), true, '手机上删除按钮照样看得见');
  } finally {
    await page.context().close();
    box.server.closeAllConnections?.(); box.server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
