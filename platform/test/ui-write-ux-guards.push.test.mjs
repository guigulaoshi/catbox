// UX 铁律回归：500 JSON 含 SQLITE_BUSY/路径时不露原始错误、英文无残余中文、按钮恢复可点；慢写期间按钮有 busy/文案反馈且连点不重发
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
const SKIP = browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）';
const RAW_500 = { error: 'SQLITE_BUSY: database is locked at /app/core/db.mjs:42' };

test('待办与定时页：500 原始错误不外露、英文无中文，慢写按钮有 busy/文案反馈且连点不重发', { skip: SKIP }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-ux-dev-'));
  const home = path.join(top, 'runtime'), nest = path.join(top, 'chats', '猫窝');
  await mkdir(home, { recursive: true });
  await mkdir(path.join(nest, '.catbox'), { recursive: true });
  await writeFile(path.join(nest, '.catbox', 'todos.json'), JSON.stringify({
    items: [{ id: 't_1', text: 'Check backup', status: 'todo', done: false, images: [], at: Date.now() }],
  }));
  await writeFile(path.join(nest, '.catbox', 'schedules.json'), JSON.stringify([
    { id: 's_1', name: 'Nightly job', when: '0 4 * * *', command: 'true' },
  ]));
  const box = createCatbox({ home, selfDir: plat, catboxDir: nest, agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${box.server.address().port}`;
  const page = await browser.newPage({ viewport: { width: 900, height: 800 } });
  const said = [];
  page.on('dialog', d => { said.push(d.message()); void d.dismiss().catch(() => {}); });
  try {
    // 1. 待办行「等别人」：慢写期间 disabled + aria-busy + 文本「处理中…」，连点不重发；收到 500 原始错误时不露 SQLITE_BUSY 和路径，按钮恢复可点
    let todoHits = 0, releaseTodo = null;
    await page.route('**/api/dev/todos', async route => {
      if (route.request().method() !== 'POST') return route.continue();
      todoHits++;
      await new Promise(r => { releaseTodo = r; });
      await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify(RAW_500) });
    });
    await page.goto(`${base}/raw/catbox/tabs/dev/index.html?id=catbox&view=todo&lang=zh`);
    const waitBtn = page.locator('.todo-wait');
    await waitBtn.waitFor({ state: 'visible' });
    await waitBtn.click();
    for (let i = 0; i < 60 && !releaseTodo; i++) await page.waitForTimeout(20);
    assert.deepEqual(
      await waitBtn.evaluate(b => [b.disabled, b.getAttribute('aria-busy'), b.textContent]),
      [true, 'true', '处理中…'],
      '待办慢写期间应有明确 busy 与文案反馈',
    );
    await waitBtn.click({ force: true });
    assert.equal(todoHits, 1, '等待期间连点不重发');
    releaseTodo();
    for (let i = 0; i < 60 && !said.length; i++) await page.waitForTimeout(20);
    assert.deepEqual(said.splice(0), ['没成功，稍后再试']);
    await page.waitForFunction(() => {
      const b = document.querySelector('.todo-wait');
      return b && !b.disabled && !b.hasAttribute('aria-busy') && b.textContent === '等别人';
    });

    // 2. 英文模式下待办 500 原始错误：弹英文温和提示、无中文
    await page.unrouteAll();
    await page.route('**/api/dev/todos', r => (r.request().method() === 'POST'
      ? r.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify(RAW_500) })
      : r.continue()));
    await page.goto(`${base}/raw/catbox/tabs/dev/index.html?id=catbox&view=todo&lang=en`);
    await page.locator('.todo-wait').waitFor({ state: 'visible' });
    await page.locator('.todo-wait').click();
    for (let i = 0; i < 60 && !said.length; i++) await page.waitForTimeout(20);
    const enAlert = said.splice(0)[0] || '';
    assert.equal(enAlert, 'Didn’t work; try again later');
    assert.doesNotMatch(enAlert, /SQLITE_BUSY|\/app\/|[\u4e00-\u9fa5]/);

    // 3. 定时任务菜单「暂停」：慢写期间 disabled + aria-busy + 文本「暂停中…」，连点不重发；500 原始错误在英文下不露 SQLITE_BUSY 且无中文
    await page.unrouteAll();
    let schedHits = 0, releaseSched = null;
    await page.route('**/api/schedules/toggle', async route => {
      schedHits++;
      await new Promise(r => { releaseSched = r; });
      await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify(RAW_500) });
    });
    await page.goto(`${base}/raw/catbox/tabs/dev/index.html?id=catbox&view=run&lang=en`);
    const sched = page.locator('.sched', { hasText: 'Nightly job' });
    await sched.waitFor({ state: 'visible' });
    await sched.locator('.btn.more').click();
    const pauseBtn = sched.locator('.schedmenu button', { hasText: 'Pause' });
    await pauseBtn.waitFor({ state: 'visible' });
    await pauseBtn.click();
    for (let i = 0; i < 60 && !releaseSched; i++) await page.waitForTimeout(20);
    const busyPause = sched.locator('.schedmenu button[aria-busy="true"]');
    assert.deepEqual(
      await busyPause.evaluate(b => [b.disabled, b.getAttribute('aria-busy'), b.textContent]),
      [true, 'true', 'Pausing…'],
      '定时菜单慢写期间应有明确 busy 与英文文案反馈',
    );
    await busyPause.click({ force: true });
    assert.equal(schedHits, 1, '定时菜单等待期间连点不重发');
    releaseSched();
    const errEl = page.locator('.schederr');
    await errEl.waitFor({ state: 'visible' });
    const schedErr = (await errEl.textContent()) || '';
    assert.equal(schedErr, 'Didn’t work; try again later');
    assert.doesNotMatch(schedErr, /SQLITE_BUSY|\/app\/|[\u4e00-\u9fa5]/);
  } finally {
    await page.close();
    box.server.closeAllConnections?.(); box.server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('归档页：慢写期间切换「删除中…」且连点不重发，500 原始错误不外露并恢复可点', { skip: SKIP }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-ux-trash-'));
  const home = path.join(top, 'home'), boxDir = path.join(top, 'box');
  await mkdir(home, { recursive: true });
  await mkdir(path.join(boxDir, '.catbox'), { recursive: true });
  await writeFile(path.join(boxDir, '.catbox', 'chat.json'), JSON.stringify({ id: 'box', name: 'Box' }));
  await writeFile(path.join(home, 'roots.json'), JSON.stringify([{ id: 'box', dir: boxDir }]));
  const cb = createCatbox({ home, selfDir: plat, catboxDir: path.join(top, 'nest'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => cb.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${cb.server.address().port}`;
  const post = (u, b) => fetch(base + u, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' }, body: JSON.stringify(b) }).then(r => r.json());
  const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
  try {
    const added = await post('/api/tree/add', { parent: 'box', name: 'SampleChat' });
    await post('/api/tree/remove', { id: added.id });

    // 1. 中文模式：二次点击「从本地删除」->「确认从本地删除」，慢写期间变「删除中…」、disabled + aria-busy，连点不重发，500 后恢复可点且不露 SQLITE_BUSY
    let purgeHits = 0, releasePurge = null;
    await page.route('**/api/trash/purge', async route => {
      purgeHits++;
      await new Promise(r => { releasePurge = r; });
      await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify(RAW_500) });
    });
    await page.goto(`${base}/raw/catbox/tabs/trash/index.html?lang=zh`);
    const delBtn = page.locator('.item button.danger');
    await delBtn.waitFor({ state: 'visible' });
    await delBtn.click();
    await page.waitForFunction(() => document.querySelector('.item button.danger')?.textContent === '确认从本地删除');
    await delBtn.click();
    for (let i = 0; i < 60 && !releasePurge; i++) await page.waitForTimeout(20);
    assert.deepEqual(
      await delBtn.evaluate(b => [b.disabled, b.getAttribute('aria-busy'), b.textContent]),
      [true, 'true', '删除中…'],
      '归档删除慢写期间应有明确 busy 与文案反馈',
    );
    await delBtn.click({ force: true });
    assert.equal(purgeHits, 1, '归档删除等待期间连点不重发');
    releasePurge();
    await page.locator('#list > .err').waitFor({ state: 'visible' });
    const zhErr = (await page.locator('#list > .err').textContent()) || '';
    assert.equal(zhErr, '没成功，稍后再试');
    assert.doesNotMatch(zhErr, /SQLITE_BUSY|\/app\//);
    await page.waitForFunction(() => {
      const b = document.querySelector('.item button.danger');
      return b && !b.disabled && !b.hasAttribute('aria-busy') && b.textContent === '从本地删除';
    });

    // 2. 英文模式：500 原始错误不露 SQLITE_BUSY、无残余中文
    await page.unrouteAll();
    await page.route('**/api/trash/restore', r => r.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify(RAW_500) }));
    await page.goto(`${base}/raw/catbox/tabs/trash/index.html?lang=en`);
    const restoreBtn = page.locator('.item button.main');
    await restoreBtn.waitFor({ state: 'visible' });
    await restoreBtn.click();
    await page.locator('#list > .err').waitFor({ state: 'visible' });
    const enErr = (await page.locator('#list > .err').textContent()) || '';
    assert.equal(enErr, 'Didn’t work; try again later');
    assert.doesNotMatch(enErr, /SQLITE_BUSY|\/app\/|[\u4e00-\u9fa5]/);
  } finally {
    await page.close();
    cb.server.closeAllConnections?.(); cb.server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
