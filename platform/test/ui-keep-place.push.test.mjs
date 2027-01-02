// 刷新后留在原处：在真外壳里进「文档 › 大小」，点刷新钮、整页重载，都还在「大小」，选的那组、那一类也在；换一段对话各记各的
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

test('刷新后留在原来的子页', { timeout: 60000, skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-keep-')), home = path.join(top, 'home'), chats = path.join(top, 'chats'), kid = path.join(chats, 'one');
  for (const d of [home, path.join(kid, '.catbox'), path.join(chats, '猫窝', '.catbox')]) await mkdir(d, { recursive: true });
  await writeFile(path.join(kid, '.catbox', 'chat.json'), JSON.stringify({ id: 'one', name: 'one' })); await writeFile(path.join(kid, 'AGENTS.md'), '# 一');
  await writeFile(path.join(home, 'roots.json'), JSON.stringify([{ id: 'one', dir: kid }]));
  const box = createCatbox({ home, selfDir: plat, chatsDir: chats, catboxDir: path.join(chats, '猫窝'), templatesDir: path.join(top, 'none'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } }), page = await ctx.newPage(), base = `http://127.0.0.1:${box.server.address().port}`;
  const url = id => `${base}/raw/catbox/tabs/context/index.html?id=${id}&lang=zh`;
  const at = () => page.evaluate(() => ({ tab: document.querySelector('#subtabs [aria-selected="true"]').dataset.tab, scope: document.querySelector('.doc-units [aria-pressed="true"]')?.dataset.key, kind: document.querySelector('.doc-kind-row[aria-pressed="true"]')?.dataset.kind }));
  try {
    await page.goto(url('catbox'));
    await page.click('#subtabs [data-tab="size"]');
    await page.click('.doc-units [data-key="c:one"]');
    await page.click('.doc-kind-row[data-kind="mine"]');
    // 刷新钮会给地址换一个防缓存的参数，整页重载不换：两样都留在原处
    for (const go of [() => page.goto(`${url('catbox')}&_cb=${Date.now()}`), () => page.reload()]) {
      await go();
      await page.waitForSelector('.doc-kind-row[aria-pressed="true"]');
      assert.deepEqual(await at(), { tab: 'size', scope: 'c:one', kind: 'mine' });
    }
    await page.goto(url('one'));
    assert.equal((await at()).tab, 'about', '别的对话各记各的');
    // 文件页记着的目录没有了：回最上面，不说没连上
    await mkdir(path.join(kid, '里面')); await writeFile(path.join(kid, '里面', 'a.md'), '# 甲');
    await page.click('#subtabs [data-tab="files"]');
    await page.getByText('里面', { exact: true }).click();
    await page.getByText('a.md', { exact: true }).waitFor();
    await rm(path.join(kid, '里面'), { recursive: true });
    await page.reload();
    await page.locator('#file-list').getByText('AGENTS.md', { exact: true }).waitFor();
  } finally {
    await ctx.close(); box.server.closeAllConnections?.(); await new Promise(r => box.server.close(r));
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
