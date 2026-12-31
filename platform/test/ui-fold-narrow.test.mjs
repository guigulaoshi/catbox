// 收起左边两栏是记住的：窗口缩窄、平板竖过来变成一次一栏时，对话照常看得见；键盘开的弹窗关掉后焦点回到原来的按钮
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCatbox } from '../server.mjs';
import { openBrowser } from './_browser.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const browser = await openBrowser();
const ui = { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' };
test.after(() => browser?.close());

async function withShell(viewport, fn) {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-foldn-')), home = path.join(top, 'home');
  await mkdir(home, { recursive: true });
  await writeFile(path.join(home, 'roots.json'), '[]');
  const box = createCatbox({ home, selfDir: plat, catboxDir: path.join(top, 'nest'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const page = await browser.newPage({ viewport });
  try {
    await page.goto(`http://127.0.0.1:${box.server.address().port}/`);
    await page.waitForSelector('#home');
    await page.waitForSelector('#talks iframe', { state: 'attached' });
    await fn(page);
  } finally { await page.close(); box.server.closeAllConnections?.(); await new Promise(r => box.server.close(r)); await rm(top, { recursive: true, force: true, maxRetries: 5 }); }
}

test('三栏时收起左边两栏，缩窄成一次一栏后对话照常显示；拉宽回来还是收起的', ui, () => withShell({ width: 1280, height: 900 }, async page => {
  const look = () => page.evaluate(() => { const f = document.querySelector('#talks iframe:not([data-off])') || document.querySelector('#talks iframe'), c = getComputedStyle(f); return [getComputedStyle(document.getElementById('mid')).visibility, c.contentVisibility]; });
  await page.evaluate(() => document.querySelector('.split .fold').click());
  assert.deepEqual(await look(), ['hidden', 'hidden'], '三栏收起：藏着也不画');
  await page.setViewportSize({ width: 768, height: 1024 });
  await page.evaluate(() => { document.body.dataset.pane = 'mid'; document.querySelector('#talks')?.closest('.stack')?.removeAttribute('data-rest'); });
  assert.deepEqual(await look(), ['visible', 'visible'], '一次一栏：看得见');
  await page.setViewportSize({ width: 1280, height: 900 });
  assert.equal((await look())[0], 'hidden');
}));

test('弹窗按 Esc 关掉：焦点回到打开它的按钮，在右栏页面里的也回得去', ui, () => withShell({ width: 1280, height: 900 }, async page => {
  await page.focus('#recycle');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.getElementById('popup').open);
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.getElementById('popup').open);
  await page.waitForFunction(() => document.activeElement?.id === 'recycle');
  // 右栏页面里的按钮
  await page.evaluate(() => new Promise(r => { const f = document.createElement('iframe'); f.id = 't-page'; f.srcdoc = '<button id="b">查看</button>'; f.onload = r; document.querySelector('.right .stack').append(f); }));
  await page.evaluate(() => { const f = document.getElementById('t-page'); f.contentWindow.focus(); f.contentDocument.getElementById('b').focus(); });
  await page.evaluate(() => window.postMessage({ catbox: 'popup', title: '试', url: '/theme.css' }, '*'));
  await page.waitForFunction(() => document.getElementById('popup').open);
  await page.evaluate(() => document.getElementById('popup-x').click());
  await page.waitForFunction(() => document.activeElement?.id === 't-page' && document.getElementById('t-page').contentDocument.activeElement?.id === 'b');
}));
