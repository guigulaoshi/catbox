// 手机上新建对话：建好直接进到「对话」那一栏，选中的就是它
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

test('手机上新建对话，建好就进去', { timeout: 60000, skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-enter-')), home = path.join(top, 'home'), chats = path.join(top, 'chats');
  await mkdir(home, { recursive: true }); await mkdir(chats); await writeFile(path.join(home, 'roots.json'), '[]');
  const box = createCatbox({ home, selfDir: plat, chatsDir: chats, catboxDir: path.join(chats, '猫窝'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }), page = await ctx.newPage();
  try {
    await page.goto(`http://127.0.0.1:${box.server.address().port}/?lang=zh`);
    await page.tap('#mtop button[data-pane="left"]');
    await page.waitForFunction(() => document.body.dataset.pane === 'left');
    await page.tap('button.addroot');
    await page.fill('#ask-name', '周末计划');
    await page.tap('#ask-yes');
    await page.waitForFunction(() => document.querySelector('.node[aria-current="true"]')?.dataset.id === '周末计划' && document.body.dataset.pane === 'mid');
    assert.match(await page.textContent('#mid'), /周末计划/);
  } finally { await ctx.close(); box.server.closeAllConnections?.(); box.server.close(); await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});
