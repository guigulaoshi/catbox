// 左栏：手指按着一行时左栏刚好重画，抬手后不弹菜单；没取到列表时「重试」等真取完才变回来；离线新建的正在交时删掉，说明白、不当成删了
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openBrowser } from './_browser.mjs';
import { shellBox } from './_shell.mjs';

const browser = await openBrowser(), ui = { skip: browser ? false : '这台机器没装 Playwright' };
test.after(() => browser?.close());

test('轻点一行时左栏刚好重画：打开那段，不弹长按菜单；按住不放照样弹', ui, async () => {
  const b = await shellBox([{ id: 'aa', name: '甲' }, { id: 'bb', name: '乙' }]);
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  try {
    const page = await ctx.newPage(); await page.goto(b.base);
    await page.waitForSelector('.node[data-id="bb"]', { state: 'attached' });
    await page.tap('.mtop-tabs button[data-pane="left"]');
    // 别处改了名：左栏整棵重画
    const redraw = async name => { await fetch(`${b.base}/api/tree/rename`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' }, body: JSON.stringify({ id: 'aa', name }) }); await page.waitForFunction(n => document.querySelector('.node[data-id="aa"] .label')?.textContent === n, name); };
    const at = async id => { const r = await page.locator(`.node[data-id="${id}"] .name`).boundingBox(); return { x: r.x + 60, y: r.y + r.height / 2 }; };
    await page.waitForFunction(() => { const r = document.querySelector('.node[data-id="bb"]').getBoundingClientRect(); return r.left >= 0 && r.left < 60; });
    const cdp = await ctx.newCDPSession(page), touch = (type, pts) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts });
    // 长按的计时拿出来自己拨
    await page.evaluate(() => { window.holds = []; const real = window.setTimeout, clear = window.clearTimeout; window.setTimeout = (f, t, ...a) => { if (t !== 450) return real(f, t, ...a); window.holds.push({ f, on: true }); return 1e9 + window.holds.length; }; window.clearTimeout = n => { if (n > 1e9) window.holds[n - 1e9 - 1].on = false; else clear(n); }; window.fireHold = () => { const h = window.holds.at(-1); if (h?.on) h.f(); return !!h?.on; }; });
    await touch('touchStart', [await at('bb')]);
    await page.waitForFunction(() => window.holds.length === 1);
    await page.evaluate(() => { window.was = document.querySelector('.node[data-id="bb"]'); });
    await redraw('甲一');
    assert.ok(await page.evaluate(() => !window.was.isConnected), '行换成新的了');
    await touch('touchEnd', []);
    await page.waitForFunction(() => window.holds[0].on === false, null, { timeout: 5000 });
    assert.equal(await page.evaluate(() => window.fireHold()), false, '抬手了，计时已经取消');
    assert.ok(await page.evaluate(() => document.getElementById('menu').hidden));
    await page.tap('.mtop-tabs button[data-pane="left"]');
    await page.waitForFunction(() => { const r = document.querySelector('.node[data-id="aa"]').getBoundingClientRect(); return r.left >= 0 && r.left < 60; });
    await touch('touchStart', [await at('aa')]);
    await page.waitForFunction(() => window.holds.length === 2);
    await redraw('甲二');
    assert.equal(await page.evaluate(() => window.fireHold()), true);
    assert.ok(await page.evaluate(() => !document.getElementById('menu').hidden), '按住不放：重画了也照样弹');
    await touch('touchEnd', []);
    // 菜单弹出后又按了一会儿才抬手：抬手带出的点击不关菜单
    await page.keyboard.press('Escape');
    await touch('touchStart', [await at('bb')]);
    await page.waitForFunction(() => window.holds.length === 3);
    await page.evaluate(() => { window.fireHold(); const real = Date.now; Date.now = () => real() + 1000; });
    const clicked = page.evaluate(() => new Promise(done => document.querySelector('.node[data-id="bb"] .name').addEventListener('click', () => done(true), { once: true })));
    await touch('touchEnd', []);
    await clicked;
    assert.ok(await page.evaluate(() => !document.getElementById('menu').hidden), '抬手后菜单还在');
  } finally { await ctx.close(); await b.close(); }
});

test('没取到对话列表：点「重试」写着正在重试，取完了才变回来', ui, async () => {
  const b = await shellBox([{ id: 'aa', name: '甲' }]);
  const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
  try {
    let gate = null;
    await page.route('**/api/tree*', async r => { if (gate) await gate; await r.abort('connectionrefused').catch(() => {}); });
    await page.goto(b.base);
    await page.waitForSelector('.treefail-again');
    let go; gate = new Promise(ok => { go = ok; });
    await page.click('.treefail-again');
    const look = () => page.$eval('.treefail-again', x => [x.disabled, x.textContent]);
    assert.deepEqual(await look(), [true, '正在重试…']);
    go();
    await page.waitForFunction(() => { const x = document.querySelector('.treefail-again'); return !x.disabled && x.textContent === '重试'; });
  } finally { await page.close(); await b.close(); }
});

test('离线新建的对话正在交给电脑时点删掉：提示交完再归档，这一行还在', ui, async () => {
  const b = await shellBox([{ id: 'aa', name: '甲' }]);
  const ctx = await browser.newContext({ viewport: { width: 1200, height: 800 }, serviceWorkers: 'block' });
  try {
    await ctx.addInitScript(() => localStorage.setItem('catbox-offline', '1'));
    const page = await ctx.newPage();
    let go, asked; const gate = new Promise(ok => { go = ok; }), sent = new Promise(ok => { asked = ok; });
    await page.route('**/api/sync/push', async r => { asked(); await gate; await r.abort().catch(() => {}); });
    await page.goto(b.base);
    await page.waitForSelector('.node[data-id="aa"]');
    const id = await page.evaluate(async () => { const { id } = await window.catboxOutbox.newChat({ name: '新的', parent: null, template: '' }); void window.catboxOutbox.flush(); return id; });
    await sent;
    await page.waitForSelector(`.node[data-id="${id}"]`);
    await page.click(`.node[data-id="${id}"]`, { button: 'right' });
    await page.click('#drop');
    await page.click('#notice-yes');
    await page.waitForFunction(() => /正在交给电脑，交完再归档/.test(document.getElementById('notice-msg').textContent || ''));
    assert.ok(await page.$(`.node[data-id="${id}"]`), '还在左栏');
    go();
  } finally { await ctx.close(); await b.close(); }
});

test('打开时没取到对话列表，重试取到了：选中的那段中栏也开出来，不留空白', ui, async () => {
  const b = await shellBox([{ id: 'aa', name: '甲' }]);
  const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
  try {
    let down = true;
    await page.route('**/api/tree', r => (down ? r.fulfill({ status: 500, json: {} }) : r.continue()));
    await page.goto(b.base);
    await page.waitForSelector('.treefail-again');
    down = false;
    await page.click('.treefail-again');
    await page.waitForSelector('.node[data-id="aa"]');
    await page.waitForSelector('#talks iframe[src*="id=catbox"]:not([data-off])', { state: 'attached', timeout: 10000 });
  } finally { await page.close(); await b.close(); }
});
