// 深色下打开弹窗（提交详情这类）不先闪一下白：弹窗里的页面还没载完时，框里显示的是弹窗自己的深色底和加载转圈，不是 about:blank 的白底。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCatbox } from '../server.mjs';
import { openBrowser } from './_browser.mjs';
import { shellBox } from './_shell.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const browser = await openBrowser();
test.after(() => browser?.close());

// 截图里某一点有多亮（0 黑 ~ 255 白）：把截图画进画布读像素
async function brightness(page, png, x, y) {
  const p = await browser.newPage();
  try {
    return await p.evaluate(async ([b64, x, y]) => {
      const img = new Image(); img.src = `data:image/png;base64,${b64}`; await img.decode();
      const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
      const g = c.getContext('2d'); g.drawImage(img, 0, 0);
      const [r, gg, b] = g.getImageData(x, y, 1, 1).data; return (r + gg + b) / 3;
    }, [png.toString('base64'), x, y]);
  } finally { await p.close(); }
}

test('深色：弹窗页面还没载完时不露白底', { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-popdark-'));
  const home = path.join(top, 'home');
  await mkdir(home, { recursive: true });
  await writeFile(path.join(home, 'roots.json'), '[]');
  await writeFile(path.join(home, 'theme.json'), JSON.stringify({ mode: 'dark', lang: 'zh' }));
  const box = createCatbox({ home, selfDir: plat, catboxDir: path.join(top, 'nest'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${box.server.address().port}`;
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, colorScheme: 'light' });
  let release;
  const gate = new Promise(r => { release = r; });
  await page.route('**/slow-page.html*', async r => { await gate; await r.fulfill({ contentType: 'text/html', body: '<!doctype html><link rel="stylesheet" href="/theme.css"><body style="background:var(--paper)">ok' }); });
  // 弹窗打开的动画走完（弹窗里没有还在跑的动画，加载转圈那种一直转的不算）再截图
  const settled = () => page.waitForFunction(() => document.getAnimations().every(a => a.playState !== 'running' || !document.getElementById('popup').contains(a.effect?.target) || a.effect.getTiming().iterations === Infinity));
  try {
    const css = await fetch(`${base}/loading.css`);
    assert.equal(css.status, 200, '共用的加载动画样式各页都取得到');
    assert.match(css.headers.get('content-type'), /text\/css/);
    await page.goto(base);
    await page.waitForSelector('#home');
    await page.evaluate(() => window.postMessage({ catbox: 'popup', title: '提交详情', url: '/slow-page.html' }, '*'));
    await page.waitForSelector('#popup[open]');
    await settled();
    const box1 = await page.$eval('#popup-frame', f => { const r = f.getBoundingClientRect(); return [Math.round(r.left + r.width / 2), Math.round(r.top + r.height / 2)]; });
    const shot = await page.screenshot();
    const lum = await brightness(page, shot, ...box1);
    assert.ok(lum < 80, `页面没载完时框里该是深色底，现在亮度 ${lum}`);
    assert.equal(await page.getAttribute('#popup', 'data-loading'), '1', '页面没载完：弹窗垫着加载转圈');
    assert.match(await page.$eval('#popup-frame', f => getComputedStyle(f).backgroundImage), /loading\.svg/);
    release();
    await page.waitForFunction(() => document.querySelector('#popup-frame').contentDocument?.body?.textContent === 'ok');
    await page.waitForFunction(() => !document.querySelector('#popup').hasAttribute('data-loading'));
    // 关了再开（第二次开时框里先是上次关时留下的 about:blank）
    await page.evaluate(() => document.querySelector('#popup-x').click());
    let release2; const gate2 = new Promise(r => { release2 = r; });
    await page.unroute('**/slow-page.html*');
    await page.route('**/slow-page.html*', async r => { await gate2; await r.fulfill({ contentType: 'text/html', body: 'ok' }); });
    await page.evaluate(() => window.postMessage({ catbox: 'popup', title: '提交详情', url: '/slow-page.html?2' }, '*'));
    await page.waitForSelector('#popup[open]');
    await settled();
    const lum2 = await brightness(page, await page.screenshot(), ...box1);
    release2();
    assert.ok(lum2 < 80, `第二次开、页面没载完时也该是深色底，现在亮度 ${lum2}`);
  } finally { release?.(); await page.close(); box.server.close(); await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
});

test('弹窗刚关又开一个：新的照样载出来，不变空白', { skip: browser ? false : '这台机器没装 Playwright' }, async () => {
  const b = await shellBox([{ id: 'aa', name: '甲' }]), page = await browser.newPage();
  try {
    await page.goto(b.base);
    await page.waitForSelector('.node[data-id="aa"]');
    const say = list => page.evaluate(l => { for (const m of l) window.postMessage(m, '*'); }, list), at = x => `/raw/catbox/tabs/trash/index.html?n=${x}`;
    await say([{ catbox: 'popup', title: '一', url: at(1) }]);
    await page.waitForSelector('#popup[open]');
    await page.evaluate(() => { window.__closed = new Promise(ok => document.getElementById('popup').addEventListener('close', () => ok())); });
    await say([{ catbox: 'popup-close' }, { catbox: 'popup', title: '二', url: at(2) }]);
    await page.evaluate(() => window.__closed);
    assert.deepEqual(await page.evaluate(() => [document.getElementById('popup').open, new URL(document.getElementById('popup-frame').src).searchParams.get('n')]), [true, '2']);
  } finally { await page.close(); await b.close(); }
});
