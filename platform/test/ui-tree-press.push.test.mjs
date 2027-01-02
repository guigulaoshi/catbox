// 左栏：手指按着一行时左栏刚好重画，抬手后不弹菜单；没取到列表时「重试」等真取完才变回来；离线新建的正在交时删掉，说明白、不当成删了
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openBrowser } from './_browser.mjs';
import { shellBox } from './_shell.mjs';

const browser = await openBrowser(), ui = { skip: browser ? false : '这台机器没装 Playwright' };
test.after(() => browser?.close());

test('轻点一行时左栏刚好重画：打开那段，不弹长按菜单；按住再抬手照样弹', ui, async () => {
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
    const menuOn = () => page.evaluate(() => !document.getElementById('menu').hidden);
    assert.equal(await page.evaluate(() => window.fireHold()), true);
    assert.deepEqual([await menuOn(), await page.$$eval('.node.lifted', l => l.map(e => e.dataset.id))], [false, ['aa']], '还不知道是要拖还是要菜单：只浮起来');
    await touch('touchEnd', []);
    assert.deepEqual([await menuOn(), await page.$$eval('.node.lifted', l => l.length)], [true, 0], '没动就抬手：弹菜单，左栏重画过也照样弹');
    // 抬手不带出点击：菜单还在，也没切去对话栏
    await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
    assert.equal(await menuOn(), true);
  } finally { await ctx.close(); await b.close(); }
});

test('手机上按住拖一行：从头到尾不弹菜单，松手马上落在新位置，不等电脑；路上取来的旧清单不弹回去，没办成才退回来', ui, async () => {
  const b = await shellBox(['甲', '乙', '丙', '丁'].map((name, i) => ({ id: `n${i}`, name })));
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  try {
    const page = await ctx.newPage(); let hold = Promise.withResolvers(), got = Promise.withResolvers(), broken = false;
    await page.route('**/api/tree/move', async r => { got.resolve(r.request().postDataJSON()); await hold.promise; if (broken) return r.fulfill({ status: 400, contentType: 'application/json', body: '{"error":"正在干活，等它停了再移"}' }); return r.continue(); });
    await page.addInitScript(() => { window.menus = 0; addEventListener('DOMContentLoaded', () => new MutationObserver(() => { if (!document.getElementById('menu').hidden) window.menus++; }).observe(document.getElementById('menu'), { attributes: true })); });
    await page.goto(b.base); await page.waitForSelector('.node[data-id="n3"]', { state: 'attached' });
    await page.tap('.mtop-tabs button[data-pane="left"]');
    await page.waitForFunction(() => { const r = document.querySelector('.node[data-id="n3"]').getBoundingClientRect(); return r.left >= 0 && r.left < 60; });
    const cdp = await ctx.newCDPSession(page), touch = (type, pts) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts });
    const order = () => page.$$eval('#tree .node', l => l.map(e => `${e.dataset.depth}${e.querySelector('.label').textContent}`).join(' '));
    // at：落在那一行的哪个高度（0 上边、0.5 中间、1 下边）
    const drag = async (from, to, at) => {
      const box = id => page.locator(`.node[data-id="${id}"]`).boundingBox(), a = await box(from), z = await box(to), x = a.x + 80, y0 = a.y + a.height / 2, y1 = z.y + z.height * at;
      await touch('touchStart', [{ x, y: y0 }]); await page.waitForSelector('.node.lifted');
      for (let i = 1; i <= 6; i++) await touch('touchMove', [{ x, y: y0 + (y1 - y0) * i / 6 }]);
      assert.equal(await page.$$eval('.dragghost', l => l.length), 1, '名字跟着手指');
      await touch('touchEnd', []);
    };
    await drag('n3', 'n0', 0.1);
    assert.equal(await order(), '0丁 0甲 0乙 0丙', '电脑还没回话，已经落好了');
    assert.deepEqual(await got.promise, { id: 'n3', parent: '', beforeId: 'n0' });
    // 这时取来一份旧清单（别处改了名）：新名字画上，位置不弹回去
    await fetch(`${b.base}/api/tree/rename`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' }, body: JSON.stringify({ id: 'n1', name: '乙乙' }) });
    await page.waitForFunction(() => document.querySelector('.node[data-id="n1"] .label').textContent === '乙乙');
    assert.equal(await order(), '0丁 0甲 0乙乙 0丙');
    hold.resolve(); await page.waitForResponse(r => r.url().includes('/api/tree/move'));
    // 放进别人下面：马上缩进去；电脑说不行，退回原处、说原因
    hold = Promise.withResolvers(); broken = true;
    await drag('n2', 'n0', 0.5);
    assert.equal(await order(), '0丁 0甲 1丙 0乙乙');
    hold.resolve();
    await page.waitForFunction(() => document.querySelector('.node[data-id="n2"]').dataset.depth === '0');
    assert.equal(await order(), '0丁 0甲 0乙乙 0丙');
    await page.getByText('正在干活，等它停了再移').waitFor();
    assert.deepEqual(await page.evaluate(() => [window.menus, document.querySelectorAll('.dragghost, .dragging, .lifted').length]), [0, 0], '一次菜单都没弹，影子都收了');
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
