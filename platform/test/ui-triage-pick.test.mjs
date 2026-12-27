// 待议点选项：点完那条留在「可执行」，不被画回待议——待办变了只取待办，不再把整页数据（手机走远程时慢、超时会拿到离线存的旧数据）重取一遍；
// 整页数据里的历次测试不带各测试用例的明细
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

test('待议点选项：点完留在可执行，整页数据是旧的也不画回去；整页数据不带测试用例明细', { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-triage-pick-'));
  const home = path.join(top, 'runtime'), nest = path.join(top, 'chats', '猫窝');
  await mkdir(home, { recursive: true });
  await mkdir(path.join(nest, '.catbox'), { recursive: true });
  await writeFile(path.join(nest, '.catbox', 'todos.json'), JSON.stringify({ items: [
    { id: 't_q', kind: 'triage', status: 'todo', at: Date.now(), text: '图标用哪种颜色？', options: [{ key: 'A', label: '暖色', rec: true }, { key: 'B', label: '冷色' }] },
  ] }));
  await writeFile(path.join(home, 'dev-tests.json'), JSON.stringify({ runs: [{ at: Date.now(), ok: true, pass: 2, fail: 0, durationMs: 1000, cases: [{ name: '甲', ok: true }, { name: '乙', ok: true }] }] }));
  const box = createCatbox({ home, selfDir: plat, catboxDir: nest, agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${box.server.address().port}`;
  const page = await browser.newPage({ viewport: { width: 1000, height: 800 } });
  try {
    const dev = await (await fetch(`${base}/api/dev?id=catbox`)).json();
    assert.equal(dev.tests.runs.length, 1);
    assert.equal(dev.tests.runs[0].cases, undefined, '整页数据不带测试用例明细');
    assert.equal(dev.tests.runs[0].pass, 2);
    // 整页数据：第一次照常，之后一律回第一次那份（像手机上超时拿到离线存的旧数据）
    let first = null;
    await page.route('**/api/dev?*', async route => {
      if (!first) { const r = await route.fetch(); first = await r.text(); }
      await route.fulfill({ status: 200, contentType: 'application/json', body: first });
    });
    await page.goto(`${base}/raw/catbox/tabs/dev/index.html?id=catbox&view=todo`);
    await page.waitForSelector('.triage-opt[data-pick="A"]');
    // 拍板发出去、回来以后页面会再取一次数据（拿到的是旧的那份）：等这次取完、画过两帧，再看有没有被画回待议
    let replied = false;
    page.on('response', r => { if (r.url().includes('/api/dev/todos/reply')) replied = true; });
    const refetched = page.waitForResponse(r => replied && r.request().method() === 'GET' && /\/api\/dev(\/todos)?\?/.test(r.url()));
    await page.click('.triage-opt[data-pick="A"]');
    await page.waitForFunction(() => !document.querySelector('.triage-card'));
    await (await refetched).finished();
    await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
    assert.equal(await page.$$eval('.triage-card', c => c.length), 0, '没被画回待议');
    assert.match(await page.$eval('.todo-row.selectable', r => r.textContent), /已定：A 暖色/);
  } finally { await page.unrouteAll({ behavior: 'ignoreErrors' }); await page.close(); box.server.close(); await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
});
