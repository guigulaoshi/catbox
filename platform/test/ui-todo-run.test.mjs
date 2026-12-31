// 待办点「执行」：勾的那几行当场变成执行中，不等发进对话（对话要先打开、在忙时要等一阵）；服务端标完执行中马上发 todos 事件
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCatbox } from '../server.mjs';
import { openBrowser } from './_browser.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const browser = await openBrowser();
test.after(() => browser?.close());

test('待办点「执行」：勾的那几行当场算进行中，发进对话前就是；在「开发 › 进行中」看得到', { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-todo-run-'));
  const home = path.join(top, 'runtime'), nest = path.join(top, 'chats', '猫窝');
  await mkdir(home, { recursive: true });
  await mkdir(path.join(nest, '.catbox'), { recursive: true });
  await writeFile(path.join(nest, '.catbox', 'todos.json'), JSON.stringify({ items: [
    { id: 't_a', text: '把按钮调大', status: 'todo', at: Date.now() },
    { id: 't_b', text: '换个图标', status: 'todo', at: Date.now() - 1000 },
    { id: 't_c', text: '整理目录', status: 'doing', runBy: 'catbox', startedAt: Date.now() - 5000, at: Date.now() - 9000 },
  ] }));
  const box = createCatbox({ home, selfDir: plat, catboxDir: nest, agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const page = await browser.newPage({ viewport: { width: 1000, height: 800 } });
  let release;
  const held = new Promise(r => { release = r; });
  try {
    // 发进对话那一步一直不回：页面不能等它
    await page.route('**/api/dev/todos/run', async route => { await held; await route.fulfill({ status: 200, contentType: 'application/json', body: '{}' }); });
    await page.goto(`http://127.0.0.1:${box.server.address().port}/raw/catbox/tabs/dev/index.html?id=catbox&view=todo`);
    await page.waitForSelector('.todo-row.selectable');
    // 「待办」页：没有待议就不出那一栏；派出去的只留一行，点了去「开发 › 进行中」
    assert.equal(await page.locator('.need-sec').isVisible(), false);
    assert.equal(await page.locator('.gname:visible').textContent(), '全选执行', '页名就是「待办」，不再写一遍标题');
    assert.equal(await page.locator('#refresh').isVisible(), false, '外壳右上角已有刷新');
    assert.equal(await page.locator('.sched-sec, .live-sec').count(), 0, '在跑的在「开发 › 进行中」，定时在「任务」页');
    assert.equal(await page.locator('.todo-doing').textContent(), '进行中 1');
    await page.locator('.todo-row.selectable', { hasText: '把按钮调大' }).click();
    await page.click('button[data-act="run"]');
    await page.waitForFunction(() => document.querySelector('.todo-doing')?.textContent === '进行中 2', null, { timeout: 3000 });
    assert.equal(await page.locator('.todo-row.selectable', { hasText: '把按钮调大' }).count(), 0, '刚点下去就从待办里拿走');
    assert.equal(await page.locator('.todo-row.selectable', { hasText: '换个图标' }).count(), 1, '没勾的照旧是可执行');
    // 「开发 › 进行中」
    await page.goto(`http://127.0.0.1:${box.server.address().port}/raw/catbox/tabs/dev/index.html?id=catbox&view=procs`);
    await page.waitForSelector('.live-sec .run-card');
    assert.equal(await page.locator('.live-sec .doing-badge').textContent(), '1');
    // 执行中的待办放在那段对话的卡里：卡头写对话名
    assert.equal(await page.locator('.run-card', { hasText: '整理目录' }).locator('.run-chat').textContent(), '猫窝');
    // 卡头各样之间留着空，不粘在一起
    // 卡片会跟着状态重画：量的时候元素还在页面上、排好了版才算数
    await page.waitForFunction(() => { const a = [...document.querySelectorAll('.run-card')].find(c => c.textContent.includes('整理目录'))?.querySelector('.run-chat'), r = a?.getBoundingClientRect(), b = a?.nextElementSibling?.getBoundingClientRect(); return r?.width > 0 && b?.width > 0 && b.left - r.right >= 4; }, null, { timeout: 5000 });
    // 派出去的还算刚派：机器慢、前面拖久了也不变成停了
    const file = path.join(nest, '.catbox', 'todos.json'), all = JSON.parse(await readFile(file, 'utf8')); for (const x of all.items) if (x.status === 'doing') x.startedAt = Date.now() + 600e3; await writeFile(file, JSON.stringify(all));
    // 外壳里点「待办」那行「进行中 N」：打开「开发」停在「进行中」；「开发」已经开着、停在别的子页也切过去
    await page.goto(`http://127.0.0.1:${box.server.address().port}/?lang=zh`); await page.waitForFunction(() => document.querySelector('#tabs [data-tkey="settings"]'));
    const inner = async want => { const h = await page.waitForSelector(want); return h.contentFrame(); }, TODO = '#views iframe[src*="view=todo"]', DEV = '#views iframe[src$="tabs/dev/index.html"], #views iframe[src*="tabs/dev/index.html?"]:not([src*="view="])';
    for (const round of ['头一回打开', '已经开着']) {
      await page.evaluate(() => window.catboxGo('catbox', 'todo'));
      const f = await inner(TODO); await f.waitForSelector('.todo-doing:not([hidden])'); await f.click('.todo-doing');
      const d = await inner(DEV); await d.waitForFunction(() => document.querySelector('#subtabs [aria-selected="true"]')?.textContent === '进行中', null, { timeout: 5000 });
      await d.waitForSelector('.live-sec .run-card'); assert.equal(await d.evaluate(() => sessionStorage.getItem('catbox-dev-go')), null, `${round}：用过就清掉`);
      await d.click('#subtabs [data-tab="tests"]');
    }
  } finally {
    release();
    await page.close(); box.server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});
