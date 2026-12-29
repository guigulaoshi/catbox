// 回归测试：猫窝子对话定时分组、后台/日志页并发重画不叠双份、待办删除与备份切换慢网防重入。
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

test('猫窝直属子对话定时按子对话名分组 + 后台页并发重画不叠双份 + 待办删除与备份切换慢网防重入', { skip: browser ? false : '这台机器没装 Playwright' }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-devguards-'));
  const home = path.join(top, 'home');
  const nest = path.join(top, 'nest');
  const sub = path.join(nest, '定时子对话');
  const other = path.join(top, 'other');
  await mkdir(path.join(nest, '.catbox'), { recursive: true });
  await mkdir(path.join(sub, '.catbox'), { recursive: true });
  await mkdir(path.join(other, '.catbox'), { recursive: true });
  await mkdir(home, { recursive: true });
  await writeFile(path.join(sub, '.catbox', 'chat.json'), JSON.stringify({ id: 'sub1', name: '定时子对话' }));
  await writeFile(path.join(sub, '.catbox', 'schedules.json'), JSON.stringify([
    { id: 's1', name: '子对话任务', when: '0 9 * * *', command: 'true' },
  ]));
  await writeFile(path.join(other, '.catbox', 'chat.json'), JSON.stringify({ id: 'top1', name: '独立项目' }));
  await writeFile(path.join(other, '.catbox', 'schedules.json'), JSON.stringify([
    { id: 's2', name: '独立任务', when: '0 10 * * *', command: 'true' },
  ]));
  await writeFile(path.join(nest, '.catbox', 'todos.json'), JSON.stringify([
    { id: 't1', text: '慢网删除测试', status: 'todo', at: Date.now() },
  ]));
  await writeFile(path.join(home, 'roots.json'), JSON.stringify([{ id: 'top1', dir: other }]));

  const box = createCatbox({ home, selfDir: plat, catboxDir: nest, agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${box.server.address().port}`;
  const page = await browser.newPage({ viewport: { width: 900, height: 800 } });
  try {
    // 1. 猫窝「任务」页：直属子对话按「定时子对话」分组，不归到「猫窝」
    await page.goto(`${base}/raw/catbox/tabs/dev/index.html?id=catbox&view=run&lang=en`);
    await page.waitForSelector('.sgroup summary b');
    const groups = await page.$$eval('.sgroup summary b', els => els.map(e => e.textContent.trim()));
    assert.ok(groups.includes('定时子对话'), `直属子对话应按子对话名分组，实际：${groups.join(', ')}`);
    assert.ok(groups.includes('独立项目'), `独立顶层对话应按顶层名分组，实际：${groups.join(', ')}`);
    assert.ok(!groups.includes('猫窝'), `不应把直属子对话折叠到「猫窝」分组，实际：${groups.join(', ')}`);

    // 2. 待办删除按钮慢网防重入：连点 3 次只发 1 次 POST
    // 三下点在同一拍里，要是没防住，三个 POST 都在第一个回来之前发出；删完会再取一遍待办（GET），等到那次 GET 时该发的 POST 都已经数到了
    await page.goto(`${base}/raw/catbox/tabs/dev/index.html?id=catbox&view=todo&lang=en`);
    let todoPosts = 0;
    await page.route('**/api/dev/todos', async route => {
      if (route.request().method() === 'POST') todoPosts++;
      await route.continue();
    });
    const todoRefetch = page.waitForRequest(r => r.method() === 'GET' && r.url().includes('/api/dev/todos?'));
    const delBtn = page.locator('.todo-row .todo-del').first();
    await delBtn.waitFor({ state: 'visible' });
    await page.evaluate(() => {
      const b = document.querySelector('.todo-row .todo-del');
      b.click(); b.click(); b.click();
    });
    await todoRefetch;
    assert.equal(todoPosts, 1, `慢网连点待办删除应只发 1 次 POST，实际 ${todoPosts}`);
    await page.unroute('**/api/dev/todos');

    // 3. 资源页并发重画不叠出双份服务列表
    // 开发页只有套在外壳的框里才听 BroadcastChannel 的推送，所以照外壳的样子把它套进同源的一层框
    await page.route(`${base}/__wrap.html`, route => route.fulfill({ contentType: 'text/html', body: `<iframe src="/raw/catbox/tabs/dev/index.html?id=catbox#res" style="width:880px;height:760px"></iframe>` }));
    let procsAsked = 0;
    page.on('request', r => { if (new URL(r.url()).pathname === '/api/procs') procsAsked++; });
    await page.goto(`${base}/__wrap.html`);
    const dev = page.frames().find(f => f !== page.mainFrame());
    await dev.waitForSelector('.svc');
    const beforeCount = await dev.locator('.svc').count();
    // 两条推送连着到：第一条重画，第二条记成「画完再画一遍」，一共再取两次；第二次取回来画完再数
    const asked = procsAsked;
    const second = page.waitForResponse(r => new URL(r.url()).pathname === '/api/procs' && procsAsked >= asked + 2);
    await page.evaluate(() => {
      const bc = new BroadcastChannel('catbox-events');
      bc.postMessage({ topic: 'procs', data: {} });
      bc.postMessage({ topic: 'procs', data: {} });
      bc.close();
    });
    await (await second).finished();
    await dev.waitForSelector('.svc');
    await dev.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
    assert.equal(procsAsked, asked + 2, `两条推送应合成两次重画（${procsAsked - asked} 次）`);
    const afterCount = await dev.locator('.svc').count();
    assert.equal(afterCount, beforeCount, `并发 SSE procs 重画不应叠出重复服务行（服务在「资源」页，${beforeCount} -> ${afterCount}）`);

    // 4. 设置 › 连接 › 数据备份切换按钮慢网防重入：连点 3 次只发 1 次 POST
    // 三下点在同一拍里；存完会再取一遍连接（integrations），等到那次时该发的 POST 都已经数到了
    let backupPosts = 0;
    await page.route('**/api/dev/backup-target', async route => {
      if (route.request().method() === 'POST') backupPosts++;
      await route.continue();
    });
    await page.goto(`${base}/raw/catbox/tabs/settings/index.html?id=catbox`);
    await page.click('button[data-tab="conn"]');
    await page.waitForSelector('#integrations .int-row');
    await page.locator('#integrations .int-row').first().locator('button').click();
    await page.waitForSelector('.int-pick .int-chip');
    const backupRefetch = page.waitForRequest(r => r.method() === 'GET' && new URL(r.url()).pathname === '/api/dev/integrations');
    await page.evaluate(() => {
      const chips = [...document.querySelectorAll('.int-pick .int-chip')];
      const tm = chips.find(b => b.textContent.includes('整机备份'));
      tm.click(); tm.click(); tm.click();
    });
    await backupRefetch;
    assert.equal(backupPosts, 1, `慢网连点备份切换应只发 1 次 POST，实际 ${backupPosts}`);
  } finally {
    await page.close();
    box.server.closeAllConnections?.(); box.server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
