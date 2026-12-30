// 对话的文件夹不在了（移动硬盘拔了、被挪走了）：左栏名字划掉变灰，点开中栏说找不到文件夹、给出路径；文件夹回来了切回对话。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { renameRetry } from '../lib/portable.mjs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCatbox } from '../server.mjs';
import { openBrowser } from './_browser.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const browser = await openBrowser();
test.after(() => browser?.close());

test('对话文件夹不在了：左栏划掉，中栏说找不到、给路径，不是一片空白；回来了切回对话', { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-gone-'));
  const home = path.join(top, 'home'), disk = path.join(top, 'usb', '资料'), off = path.join(top, 'usb-off');
  await mkdir(path.join(disk, '.catbox'), { recursive: true });
  await writeFile(path.join(disk, '.catbox', 'chat.json'), JSON.stringify({ id: 'disk', name: '资料' }));
  await mkdir(home, { recursive: true });
  await writeFile(path.join(home, 'roots.json'), JSON.stringify([{ id: 'disk', dir: disk }]));
  await renameRetry(path.join(top, 'usb'), off);
  const box = createCatbox({ home, selfDir: plat, catboxDir: path.join(top, 'nest'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${box.server.address().port}`;
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  try {
    await page.goto(base);
    await page.waitForSelector('.node[data-id="disk"][data-missing]');
    const look = await page.$eval('.node[data-id="disk"] .label', e => getComputedStyle(e).textDecorationLine);
    assert.equal(look, 'line-through', '最上层的也划掉');
    await page.click('.node[data-id="disk"] .name');
    await page.waitForSelector('#gone:not([hidden])');
    assert.equal(await page.textContent('#gone p'), '找不到这段对话的文件夹');
    assert.equal(await page.textContent('#gone-dir'), disk);
    // 插回去，回到这个窗口：切回对话
    await renameRetry(off, path.join(top, 'usb'));
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await page.waitForSelector('#gone[hidden]', { state: 'attached' });
    await page.waitForSelector('#talks iframe:not([data-off])', { state: 'attached' });
    assert.equal(await page.$('.node[data-id="disk"][data-missing]'), null);
    // 回猫窝：说明收起来
    await page.click('#home');
    assert.equal(await page.isHidden('#gone'), true);
  } finally { await page.close(); box.server.closeAllConnections?.(); box.server.close(); await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
});
