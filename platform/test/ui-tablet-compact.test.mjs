// 平板临界三栏（821×1024）：中栏窄宽切精简模型胶囊显示短模型名，右栏二级导航 .setnav 溢出时右侧显柔和渐隐遮罩并在滑到底后消隐
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCatbox } from '../server.mjs';
import { chatPageServer, openBrowser } from './_browser.mjs';
import { shellBox } from './_shell.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const browser = await openBrowser();
test.after(() => browser?.close());

test('窄中栏（327px 桌面 iframe）：切精简 #mmodel 胶囊显示完整短模型名且点击可打开模型选择器', { skip: browser ? false : '这台机器没装 Playwright' }, async () => {
  const srv = await chatPageServer(async (req, res, p) => {
    const json = b => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(b)); };
    if (p === '/host') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end('<!doctype html><meta charset="utf-8"><body style="margin:0"><iframe id="f" src="/term/chat?id=x" style="width:327px;height:680px;border:0;display:block"></iframe></body>');
    }
    if (p === '/api/chat/list') return json({ chats: [{ id: 'x', name: 'x' }] });
    if (p === '/term/api/open') return json({ kind: 'chat' });
    if (p === '/term/api/agent/stream') { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write(`data: ${JSON.stringify({ op: 'reset', items: [], phase: 'idle', now: Date.now() })}\n\n`); return; }
  });
  const page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
  try {
    await page.goto(`${srv.base}/host`);
    const frame = page.frameLocator('#f');
    await frame.locator('#text').waitFor();
    await page.evaluate(() => {
      const w = document.getElementById('f').contentWindow;
      w.postMessage({
        catbox: 'tune', agent: 'claude', model: 'opus', effort: 'medium', tunes: {},
        models: [{ agent: 'claude', model: 'opus', name: 'Opus', group: 'Claude', efforts: ['medium', 'high'] }],
        image: { agent: 'antigravity', name: 'Antigravity', options: [{ agent: 'antigravity', name: 'Antigravity' }] },
      }, '*');
      w.postMessage({ catbox: 'usage', agent: 'claude', model: 'opus', windows: [{ key: 'five', label: '5 小时', left: 72, resetAt: Date.now() + 3600e3 }] }, '*');
    });
    await frame.locator('#mmodel .mlabel').waitFor();
    const got = await page.evaluate(() => {
      const doc = document.getElementById('f').contentDocument;
      const pick = doc.querySelector('#model-btn');
      const mbtn = doc.querySelector('#mmodel');
      const label = mbtn.querySelector('.mlabel');
      const r = el => el.getBoundingClientRect();
      return {
        isPhone: doc.documentElement.hasAttribute('data-phone'),
        pickDisplay: getComputedStyle(pick).display,
        mbtnDisplay: getComputedStyle(mbtn).display,
        labelText: label.textContent,
        labelClipped: label.scrollWidth > label.clientWidth + 1,
        mbtnRight: Math.round(r(mbtn).right),
        micLeft: Math.round(r(doc.querySelector('#mic')).left),
        overflowX: doc.documentElement.scrollWidth > doc.documentElement.clientWidth,
      };
    });
    assert.equal(got.isPhone, false);
    assert.equal(got.pickDisplay, 'none');
    assert.equal(got.mbtnDisplay, 'flex');
    assert.ok(got.labelText.includes('Opus'), `应显示短模型名：${JSON.stringify(got)}`);
    assert.equal(got.labelClipped, false, `短模型名不应截断：${JSON.stringify(got)}`);
    assert.ok(got.mbtnRight <= got.micLeft, `模型胶囊不压住话筒：${JSON.stringify(got)}`);
    assert.equal(got.overflowX, false, '不引入横向溢出');

    await frame.locator('#mmodel').click();
    await frame.locator('.menu.mpicker:not([hidden]) .mp-foot .mp-btn').first().waitFor();
  } finally { await page.close(); srv.close(); }
});

test('平板临界三栏（821×1024）：右栏 .setnav 溢出时右侧有渐隐遮罩，滑到右端后自动消隐且整页无横向溢出', { skip: browser ? false : '这台机器没装 Playwright' }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-tablet-'));
  const home = path.join(top, 'home');
  const nest = path.join(top, 'nest');
  await mkdir(path.join(nest, '.catbox'), { recursive: true });
  await mkdir(home, { recursive: true });
  await writeFile(path.join(home, 'roots.json'), '[]');
  const box = createCatbox({ home, selfDir: plat, catboxDir: nest, agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const page = await browser.newPage({ viewport: { width: 821, height: 1024 } });
  try {
    await page.goto(`http://127.0.0.1:${box.server.address().port}/?lang=zh`);
    await page.waitForSelector('.setnav button');
    await page.waitForFunction(() => document.querySelector('.setnav')?.getAttribute('data-fade') === 'right' && Number(getComputedStyle(document.querySelector('.setwrap'), '::after').opacity) === 1);

    const before = await page.evaluate(() => {
      const wrap = document.querySelector('.setwrap');
      const nav = document.querySelector('.setnav');
      return {
        fade: nav.getAttribute('data-fade'),
        afterOpacity: Number(getComputedStyle(wrap, '::after').opacity),
        beforeOpacity: Number(getComputedStyle(wrap, '::before').opacity),
        mask: getComputedStyle(nav).maskImage || getComputedStyle(nav).webkitMaskImage,
        pageOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
      };
    });
    assert.equal(before.fade, 'right');
    assert.equal(before.afterOpacity, 1, '溢出未滑到底时右侧渐隐遮罩应显示');
    assert.equal(before.beforeOpacity, 0, '最左侧时左侧渐隐遮罩应隐藏');
    assert.notEqual(before.mask, 'none');
    assert.equal(before.pageOverflow, false, '不引入整页横向溢出');

    await page.$eval('.setnav', el => { el.scrollLeft = el.scrollWidth; });
    await page.waitForFunction(() => document.querySelector('.setnav')?.getAttribute('data-fade') === 'left' && Number(getComputedStyle(document.querySelector('.setwrap'), '::after').opacity) === 0);
    const after = await page.evaluate(() => {
      const wrap = document.querySelector('.setwrap');
      const nav = document.querySelector('.setnav');
      return {
        fade: nav.getAttribute('data-fade'),
        afterOpacity: Number(getComputedStyle(wrap, '::after').opacity),
        beforeOpacity: Number(getComputedStyle(wrap, '::before').opacity),
        pageOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
      };
    });
    assert.equal(after.fade, 'left');
    assert.equal(after.afterOpacity, 0, '滑到右端后右侧渐隐遮罩应自动消隐');
    assert.ok(after.beforeOpacity > 0, '滑到右端后左侧渐隐遮罩应显示');
    assert.equal(after.pageOverflow, false);
  } finally {
    await page.close();
    box.server.closeAllConnections?.(); box.server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('中栏和右栏的分割线拖到头：停在样式给右栏留的宽度上，记下的宽度就是画出来的宽度', { skip: browser ? false : '这台机器没装 Playwright' }, async () => {
  const s = await shellBox([{ id: 'aa', name: '甲' }]);
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  try {
    await page.goto(s.base);
    await page.waitForSelector('.node[data-id="aa"]');
    const width = sel => page.$eval(sel, e => Math.round(e.getBoundingClientRect().width));
    // 中栏想要多宽都行时，右栏剩下的就是样式留的宽度
    await page.evaluate(() => document.documentElement.style.setProperty('--midw', '5000px'));
    const floor = await width('#tabs');
    await page.evaluate(() => document.documentElement.style.removeProperty('--midw'));
    const bar = await page.locator('#split2').boundingBox();
    await page.mouse.move(bar.x, bar.y + 100);
    await page.mouse.down();
    await page.mouse.move(1279, bar.y + 100, { steps: 4 });
    await page.mouse.up();
    const asked = await page.evaluate(() => Math.round(parseFloat(document.documentElement.style.getPropertyValue('--midw'))));
    assert.equal(await width('#mid'), asked, '记下的中栏宽度超出了样式允许的');
    assert.equal(await width('#tabs'), floor, '右栏没拖到留的最小宽度');
  } finally { await page.close(); await s.close(); }
});
