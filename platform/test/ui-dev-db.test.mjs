// 开发 › 数据库（英文界面）：结果下面的「N 行 · M ms」和平台自己写的报错（查询超时、没结果）跟着换成英文；SQLite 自己的报错原样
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

test('开发 › 数据库英文界面：行数、超时说英文，SQLite 报错原样', { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-dben-'));
  const home = path.join(top, 'home');
  await mkdir(home, { recursive: true });
  const box = createCatbox({ home, selfDir: plat, catboxDir: path.join(top, 'nest'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const page = await browser.newPage({ viewport: { width: 900, height: 700 } });
  const answers = [{ columns: ['id', 'blob'], rows: [[1, '<24 字节>'], [2, null]], ms: 3 }, { error: '查询超过 2 秒，已停止' }, { error: 'no such table: nope' }];
  await page.route('**/api/dev/dbs*', r => r.fulfill({ contentType: 'application/json', body: JSON.stringify({ dbs: [{ path: '/x/a.sqlite3', name: 'a.sqlite3', size: 1, tables: [{ name: 't', rows: 2, columns: [{ name: 'id', pk: 1 }, { name: 'blob', type: 'BLOB' }] }] }] }) }));
  await page.route('**/api/dev/db/query', r => r.fulfill({ contentType: 'application/json', body: JSON.stringify(answers.shift() || { error: 'x' }) }));
  try {
    await page.goto(`http://127.0.0.1:${box.server.address().port}/raw/catbox/tabs/dev/index.html?id=catbox&lang=en#dbs`);
    await page.waitForFunction(() => [...document.querySelectorAll('.dbstat')].some(e => / ms$/.test(e.textContent)));
    assert.ok((await page.$$eval('.dbstat', l => l.map(e => e.textContent))).includes('2 rows · 3 ms'));
    const blobCell = await page.$eval('.dbgrid tbody tr:first-child td:nth-child(3)', e => ({ text: e.textContent, title: e.title }));
    assert.deepEqual(blobCell, { text: '<24 bytes>', title: '<24 bytes>' });
    const run = async () => { await page.click('.dbbar .btn.main'); };
    await run();
    await page.waitForSelector('.dberr');
    assert.equal(await page.textContent('.dberr'), 'Query ran over 2 s and was stopped');
    await run();
    await page.waitForFunction(() => document.querySelector('.dberr')?.textContent === 'no such table: nope');
  } finally { await page.close(); box.server.closeAllConnections?.(); box.server.close(); await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
});
