// 待办页：勾选、删除、清掉已完成没成（连不上、服务在重启回了一页错）要说一声，不是点了没反应；英文界面说英文
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCatbox } from '../server.mjs';
import { openBrowser } from './_browser.mjs';
import { shellBox } from './_shell.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const browser = await openBrowser();
test.after(() => browser?.close());

test('待办页：删除没成（断网、服务在重启）弹一句没连上，不是点了没反应', { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-todo-fail-'));
  const home = path.join(top, 'runtime'), nest = path.join(top, 'chats', '猫窝');
  await mkdir(home, { recursive: true });
  await mkdir(path.join(nest, '.catbox'), { recursive: true });
  await writeFile(path.join(nest, '.catbox', 'todos.json'), JSON.stringify({ items: [{ id: 't_a', text: 'Water the plants', status: 'todo', done: false, images: [], at: Date.now() }] }));
  const box = createCatbox({ home, selfDir: plat, catboxDir: nest, agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const page = await browser.newPage({ viewport: { width: 900, height: 700 } });
  const said = [];
  page.on('dialog', d => { said.push(d.message()); void d.dismiss().catch(() => {}); });
  try {
    for (const [lang, how, want] of [['zh', 'abort', '没连上，稍后再试'], ['en', 'abort', 'Couldn’t connect; try again later'], ['zh', 'html', '没连上，稍后再试']]) {
      await page.unrouteAll();
      await page.route('**/api/dev/todos', r => (r.request().method() !== 'POST' ? r.continue() : how === 'abort' ? r.abort('failed') : r.fulfill({ status: 502, contentType: 'text/html', body: '<html>Bad Gateway</html>' })));
      await page.goto(`http://127.0.0.1:${box.server.address().port}/raw/catbox/tabs/dev/index.html?id=catbox&view=todo&lang=${lang}`);
      await page.waitForSelector('.todo-del');
      said.length = 0;
      await page.click('.todo-del');
      for (let i = 0; i < 40 && !said.length; i++) await page.waitForTimeout(50);
      assert.deepEqual(said, [want], `${lang} ${how}`);
    }
  } finally {
    await page.close();
    box.server.closeAllConnections?.(); box.server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('待办页：点叉删了一条，原处留「已删除 · 撤销」，点撤销放回来', { skip: browser ? false : '这台机器没装 Playwright' }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-todo-undo-'));
  const home = path.join(top, 'runtime'), nest = path.join(top, 'chats', '猫窝');
  await mkdir(home, { recursive: true });
  await mkdir(path.join(nest, '.catbox'), { recursive: true });
  await writeFile(path.join(nest, '.catbox', 'todos.json'), JSON.stringify({ items: [
    { id: 't_a', text: '浇花', status: 'todo', done: false, images: [], at: Date.now() },
    { id: 't_b', text: '倒垃圾', status: 'todo', done: false, images: [], at: Date.now() },
  ] }));
  const box = createCatbox({ home, selfDir: plat, catboxDir: nest, agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const page = await browser.newPage({ viewport: { width: 390, height: 700 } });
  page.setDefaultTimeout(8000);
  const texts = () => page.$$eval('.todo-row:not(.gone) .todo-text, .todo-row:not(.gone) .todo-main', l => l.map(e => e.textContent.trim()));
  try {
    await page.goto(`http://127.0.0.1:${box.server.address().port}/raw/catbox/tabs/dev/index.html?id=catbox&view=todo`);
    await page.waitForSelector('.todo-del');
    await page.locator('.todo-row', { hasText: '浇花' }).locator('.todo-del').click();
    await page.waitForSelector('.todo-row.gone');
    assert.match(await page.textContent('.todo-row.gone'), /已删除\s*浇花/);
    assert.equal(await page.locator('.todo-row:not(.gone)', { hasText: '浇花' }).count(), 0, '删掉了');
    await page.click('.todo-row.gone button');
    await page.waitForSelector('.todo-row:not(.gone) >> text=浇花');
    assert.equal(await page.locator('.todo-row.gone').count(), 0, '撤销后那一窄行收起');
    assert.deepEqual(JSON.parse(await (await import('node:fs/promises')).readFile(path.join(nest, '.catbox', 'todos.json'), 'utf8')).items.map(x => x.text), ['浇花', '倒垃圾'], '放回原来的位置');
  } finally {
    await page.close();
    box.server.closeAllConnections?.(); box.server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('离线时待办页：没有待议就不多出一栏「没连上」；在线却没读到的照说', { skip: browser ? false : '这台机器没装 Playwright' }, async () => {
  const s = await shellBox([]), page = await browser.newPage();
  try {
    await page.route('**/api/cluster*', r => r.abort('failed'));
    await page.goto(`${s.base}/raw/catbox/tabs/dev/index.html?id=catbox&view=todo&lang=zh`);
    await page.waitForSelector('.need-sec .empty');
    await page.evaluate(() => window.postMessage({ catbox: 'offline', on: true }, '*'));
    await page.waitForSelector('.need-sec', { state: 'hidden' });
    await page.evaluate(() => window.postMessage({ catbox: 'offline', on: false }, '*'));
    await page.waitForSelector('.need-sec .empty');
  } finally { await page.close(); await s.close(); }
});
