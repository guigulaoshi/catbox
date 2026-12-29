// 待办页的知会：只有「转待办」「知道了」，不能勾选；「全部知道了」一次清掉；正文里的网址能点开、只认 http(s)、点了不勾选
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

test('知会和正文里的链接', { skip: browser ? false : '这台机器没装 Playwright' }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-fyi-ui-')), home = path.join(top, 'home'), nest = path.join(top, 'nest'), file = path.join(nest, '.catbox', 'todos.json'), at = Date.now();
  await mkdir(home, { recursive: true }); await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify({ items: [
    { id: 'f1', kind: 'fyi', text: '图书馆的书三天后到期。[来源邮件](https://mail.example.com/#inbox/abc)', status: 'todo', at },
    { id: 'f2', kind: 'fyi', text: '活动改期 [别点](javascript:alert(1))', status: 'todo', at },
    { id: 'f3', kind: 'fyi', text: '要去办的', status: 'todo', at },
    { id: 't1', text: '看一下 (https://example.com/issues/7)', status: 'todo', at },
  ] }));
  const box = createCatbox({ home, selfDir: plat, catboxDir: nest, agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const ctx = await browser.newContext({ viewport: { width: 390, height: 800 } }), page = await ctx.newPage();
  page.setDefaultTimeout(8000);
  await ctx.route(/example\.com/, r => r.fulfill({ contentType: 'text/html', body: 'ok' }));
  const status = async () => Object.fromEntries(JSON.parse(await readFile(file, 'utf8')).items.map(x => [x.id, `${x.status}${x.kind ? `/${x.kind}` : ''}`]));
  try {
    await page.goto(`http://127.0.0.1:${box.server.address().port}/raw/catbox/tabs/dev/index.html?id=catbox&view=todo&lang=zh`);
    await page.waitForSelector('.fyi-sec');
    assert.equal(await page.locator('.fyi-sec input').count(), 0, '不能勾选执行');
    assert.deepEqual(await page.$$eval('.todo-link', as => as.map(a => [a.textContent, a.getAttribute('href')])), [['来源邮件', 'https://mail.example.com/#inbox/abc'], ['https://example.com/issues/7', 'https://example.com/issues/7']], '不是 http(s) 的不变成链接');
    const [pop] = await Promise.all([ctx.waitForEvent('page'), page.click('.todo-row.selectable .todo-link')]);
    await pop.close();
    assert.equal(await page.locator('.todo-row.selected').count(), 0, '点链接不勾选');
    await page.locator('.todo-row.fyi', { hasText: '要去办的' }).locator('button', { hasText: '转待办' }).click();
    await page.locator('.todo-row.selectable', { hasText: '要去办的' }).waitFor();
    await page.click('text=全部知道了');
    await page.waitForSelector('.fyi-sec', { state: 'detached' });
    assert.deepEqual(await status(), { f1: 'done/fyi', f2: 'done/fyi', f3: 'todo', t1: 'todo' });
  } finally {
    await ctx.close(); box.server.closeAllConnections?.(); box.server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
