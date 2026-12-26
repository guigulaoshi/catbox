// 页签栏放不下时，哪边还有没露出来的页签，那边就挂上淡出（more-left / more-right），看得出能滑；放得下就不挂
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

test('页签栏放不下时两头按能滑的方向淡出', { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-tabedge-'));
  const home = path.join(top, 'home');
  const tabs = Array.from({ length: 12 }, (_, i) => ({ id: `p${i}`, name: `很长的页面名字${i}`, url: 'about:blank' }));
  await mkdir(path.join(top, 'many', '.catbox'), { recursive: true });
  await writeFile(path.join(top, 'many', '.catbox', 'chat.json'), JSON.stringify({ id: 'many', name: '很多页', tabs }));
  await mkdir(path.join(top, 'few', '.catbox'), { recursive: true });
  await writeFile(path.join(top, 'few', '.catbox', 'chat.json'), JSON.stringify({ id: 'few', name: '没几页' }));
  await mkdir(home, { recursive: true });
  await writeFile(path.join(home, 'roots.json'), JSON.stringify(['many', 'few'].map(id => ({ id, dir: path.join(top, id) }))));
  const box = createCatbox({ home, selfDir: plat, catboxDir: path.join(top, 'nest'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const cls = () => page.$eval('#tabs', b => [b.classList.contains('more-left'), b.classList.contains('more-right')]);
  try {
    await page.goto(`http://127.0.0.1:${box.server.address().port}/`);
    await page.click('.node[data-id="many"] .name');
    await page.waitForSelector('#tabs button:nth-child(10)');
    await page.$eval('#tabs', b => { b.scrollLeft = 0; });
    await page.waitForFunction(() => document.querySelector('#tabs').classList.contains('more-right'));
    assert.deepEqual(await cls(), [false, true], '最左边：只有右边还有');
    await page.$eval('#tabs', b => { b.scrollLeft = 200; });
    await page.waitForFunction(() => document.querySelector('#tabs').classList.contains('more-left'));
    assert.deepEqual(await cls(), [true, true], '中间：两边都有');
    await page.$eval('#tabs', b => { b.scrollLeft = b.scrollWidth; });
    await page.waitForFunction(() => !document.querySelector('#tabs').classList.contains('more-right'));
    assert.deepEqual(await cls(), [true, false], '最右边：只有左边还有');
    assert.notEqual(await page.$eval('#tabs', b => getComputedStyle(b).maskImage || getComputedStyle(b).webkitMaskImage), 'none');

    await page.click('.node[data-id="few"] .name');
    await page.waitForFunction(() => !document.querySelector('#tabs').classList.contains('more-left'));
    assert.deepEqual(await cls(), [false, false], '放得下就不淡出');
  } finally {
    await page.close();
    box.server.closeAllConnections?.(); box.server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('开发/设置/文档子导航与系统二级导航溢出时按方向挂 data-fade 渐隐，放得下不挂', { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-subfade-'));
  const home = path.join(top, 'home');
  const nest = path.join(top, 'nest');
  await mkdir(path.join(nest, '.catbox'), { recursive: true });
  await mkdir(home, { recursive: true });
  await writeFile(path.join(home, 'roots.json'), '[]');
  const box = createCatbox({ home, selfDir: plat, catboxDir: nest, agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${box.server.address().port}`;
  const page = await browser.newPage({ viewport: { width: 360, height: 700 } });
  const fadeOf = sel => page.$eval(sel, el => el.getAttribute('data-fade'));
  const maskOf = sel => page.$eval(sel, el => getComputedStyle(el).maskImage || getComputedStyle(el).webkitMaskImage);
  try {
    // 1. Dev 顶部 .subtabs（英文）：窄宽溢出 -> right / both / left；宽屏放得下 -> 无渐隐
    await page.goto(`${base}/raw/catbox/tabs/dev/index.html?id=catbox&lang=en`);
    await page.waitForFunction(() => document.querySelector('#subtabs')?.getAttribute('data-fade') === 'right');
    assert.equal(await fadeOf('#subtabs'), 'right', 'Dev 窄宽最左侧应挂右侧渐隐');
    assert.notEqual(await maskOf('#subtabs'), 'none', 'Dev 溢出时应启用 mask-image');

    await page.$eval('#subtabs', b => { b.scrollLeft = Math.max(10, Math.floor((b.scrollWidth - b.clientWidth) / 2)); });
    await page.waitForFunction(() => document.querySelector('#subtabs')?.getAttribute('data-fade') === 'both');
    assert.equal(await fadeOf('#subtabs'), 'both', 'Dev 滚到中间应两边渐隐');

    await page.$eval('#subtabs', b => { b.scrollLeft = b.scrollWidth; });
    await page.waitForFunction(() => document.querySelector('#subtabs')?.getAttribute('data-fade') === 'left');
    assert.equal(await fadeOf('#subtabs'), 'left', 'Dev 滚到底应只留左侧渐隐');

    await page.setViewportSize({ width: 900, height: 700 });
    await page.waitForFunction(() => !document.querySelector('#subtabs')?.hasAttribute('data-fade'));
    assert.equal(await fadeOf('#subtabs'), null, 'Dev 宽屏放得下不应挂渐隐');
    assert.equal(await maskOf('#subtabs'), 'none', 'Dev 不溢出时不应带 mask-image');

    // 2. Settings 顶部 .subtabs（英文）：超窄宽溢出 -> right / left；宽屏 -> 无渐隐
    await page.setViewportSize({ width: 260, height: 700 });
    await page.goto(`${base}/raw/catbox/tabs/settings/index.html?id=catbox&lang=en`);
    await page.waitForFunction(() => document.querySelector('#subtabs')?.getAttribute('data-fade') === 'right');
    await page.$eval('#subtabs', b => { b.scrollLeft = b.scrollWidth; });
    await page.waitForFunction(() => document.querySelector('#subtabs')?.getAttribute('data-fade') === 'left');
    await page.setViewportSize({ width: 700, height: 700 });
    await page.waitForFunction(() => !document.querySelector('#subtabs')?.hasAttribute('data-fade'));

    // 3. Context 顶部 .subtabs（英文）：超窄宽溢出 -> right / left；宽屏 -> 无渐隐
    await page.setViewportSize({ width: 180, height: 700 });
    await page.goto(`${base}/raw/catbox/tabs/context/index.html?id=catbox&lang=en`);
    await page.waitForFunction(() => document.querySelector('#subtabs')?.getAttribute('data-fade') === 'right');
    await page.$eval('#subtabs', b => { b.scrollLeft = b.scrollWidth; });
    await page.waitForFunction(() => document.querySelector('#subtabs')?.getAttribute('data-fade') === 'left');
    await page.setViewportSize({ width: 700, height: 700 });
    await page.waitForFunction(() => !document.querySelector('#subtabs')?.hasAttribute('data-fade'));

    // 4. 外壳「系统」二级导航 .setnav（英文）：窄宽溢出 -> right / left；宽屏 -> 无渐隐
    await page.setViewportSize({ width: 280, height: 700 });
    await page.goto(`${base}/?lang=en`);
    await page.waitForSelector('.setnav button');
    await page.waitForFunction(() => document.querySelector('.setnav')?.getAttribute('data-fade') === 'right');
    await page.$eval('.setnav', b => { b.scrollLeft = b.scrollWidth; });
    await page.waitForFunction(() => document.querySelector('.setnav')?.getAttribute('data-fade') === 'left');
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.waitForFunction(() => !document.querySelector('.setnav')?.hasAttribute('data-fade'));
  } finally {
    await page.close();
    box.server.closeAllConnections?.(); box.server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
