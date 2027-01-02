// 多对多：一台手机配几台电脑。配过哪几台由安卓 App 记（通用桥 host.list），外壳页在手机顶栏左边显示现在连的电脑名（电脑报的 /api/tree computer），
// 点开列出各台：换过去、移除（先问）、添加；离线小条的「换电脑」开同一个菜单；返回键先关菜单。浏览器里（没有安卓 App）不显示。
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

// 假的安卓 App：记着两台电脑，调用记进 window.__calls
const fakeApp = list => `(() => {
  window.__calls = [];
  window.__catboxKey = 'k-fake';
  const state = ${JSON.stringify(list)};
  window.CatboxAndroid = {
    capabilities: () => JSON.stringify({ version: 2, keyed: true, methods: ['host.list', 'host.use', 'host.add', 'host.remove', 'host.rename', 'host.pair'] }),
    callSync: (m, p) => {
      const j = JSON.parse(p || '{}');
      if (m === 'host.list') return JSON.stringify({ ok: true, data: state });
      if (m === 'host.use') window.__calls.push('use:' + j.id);
      else if (m === 'host.add') window.__calls.push('add');
      else if (m === 'host.remove') window.__calls.push('remove:' + j.id);
      else if (m === 'host.rename') window.__calls.push('name:' + j.name);
      else if (m === 'host.pair') window.__calls.push('pair');
      return JSON.stringify({ ok: true, data: true });
    },
  };
})()`;

test('换电脑：安卓 App 里顶栏左边显示电脑名，刷新钮在顶栏右边，菜单能换、移除、添加；浏览器里不显示', { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-hosts-'));
  const home = path.join(top, 'home');
  await mkdir(home, { recursive: true });
  await writeFile(path.join(home, 'roots.json'), '[]');
  const was = process.env.CATBOX_COMPUTER;
  process.env.CATBOX_COMPUTER = '书房电脑';
  const box = createCatbox({ home, selfDir: plat, catboxDir: path.join(top, 'nest'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${box.server.address().port}/`;
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  try {
    const page = await ctx.newPage();
    await page.addInitScript(fakeApp({ current: 'aaaaaaaaaaaa', list: [{ id: 'aaaaaaaaaaaa', name: '旧名字' }, { id: 'bbbbbbbbbbbb', name: '客厅电脑' }] }));
    await page.goto(base);
    await page.waitForFunction(() => document.getElementById('hostname')?.textContent === '书房电脑', null, { timeout: 15000 });
    assert.ok((await page.evaluate(() => window.__calls)).includes('name:书房电脑'), '电脑名报给 App 记下');
    const where = () => page.evaluate(() => {
      const top = document.getElementById('mtop'), b = document.getElementById('hostbtn').getBoundingClientRect(), r = document.getElementById('mtop-refresh').getBoundingClientRect();
      const tabs = document.querySelector('.mtop-tabs button').getBoundingClientRect();
      return { inTop: top.contains(document.getElementById('hostbtn')) && top.contains(document.getElementById('mtop-refresh')), hostLeft: b.width > 0 && b.left < 20 && b.right <= tabs.left, refreshRight: r.width > 0 && r.right > innerWidth - 20 };
    });
    for (const pane of ['left', 'mid', 'right']) {
      await page.click(`#mtop [data-pane="${pane}"]`);
      assert.deepEqual(await where(), { inTop: true, hostLeft: true, refreshRight: true }, `「${pane}」栏：电脑名在顶栏左边、不压着三主 Tab，刷新在右边`);
    }
    // 点页签翻页的途中，页签一直停在点的那一栏，不闪回上一栏
    const seen = await page.evaluate(async () => {
      const got = new Set();
      document.querySelector('#mtop [data-pane="mid"]').click();
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));   // 翻页已经开始动（过了两帧），还没翻完
      document.querySelector('#mtop [data-pane="right"]').click();
      const t0 = performance.now();
      await new Promise(r => { const tick = () => { got.add(document.body.dataset.pane); if (performance.now() - t0 < 400) requestAnimationFrame(tick); else r(); }; tick(); });
      return [...got];
    });
    assert.deepEqual(seen, ['right'], `翻页途中页签闪过：${seen}`);
    // 切到「页面」后全屏钮才出来（等外壳切完）
    await page.waitForFunction(() => document.getElementById('mtop-full').getBoundingClientRect().width > 0, null, { timeout: 5000 });
    const full = await page.evaluate(() => { const f = document.getElementById('mtop-full').getBoundingClientRect(), r = document.getElementById('mtop-refresh').getBoundingClientRect(), h = document.getElementById('hostbtn').getBoundingClientRect(); return JSON.stringify({ f: [f.left, f.right], r: [r.left, r.right], h: [h.left, h.right], w: innerWidth }); });
    const { f, r, h } = JSON.parse(full);
    assert.ok(f[0] >= h[1] && f[0] - h[1] < 12 && r[0] - f[1] > 100, `「页面」栏的全屏钮挨着左边的电脑钮，离刷新远远的：${full}`);
    const open = async () => { await page.click('#hostbtn'); await page.waitForSelector('#hostmenu:not([hidden])'); };
    await open();
    const rows = await page.evaluate(() => [...document.querySelectorAll('#hostmenu .go')].map(b => `${b.textContent}${b.getAttribute('aria-checked') === 'true' ? '✓' : ''}`));
    assert.deepEqual(rows, ['书房电脑✓', '客厅电脑'], '现在连的打勾，名字用电脑自己报的');
    assert.equal(await page.evaluate(() => document.querySelector('#hostmenu .go').closest('#hostmenu').getBoundingClientRect().right <= innerWidth), true, '菜单不出屏幕');
    // 点现在这台不动；点另一台换过去
    await page.click('#hostmenu .hrow:nth-child(1) .go');
    assert.equal(await page.evaluate(() => document.getElementById('hostmenu').hidden), true);
    await open();
    await page.click('#hostmenu .hrow:nth-child(2) .go');
    // 移除：先问，取消就不动，好才移除
    await open();
    await page.click('#hostmenu .hrow:nth-child(2) .x');
    await page.waitForSelector('#notice[open]');
    assert.match(await page.textContent('#notice-msg'), /移除「客厅电脑」/);
    await page.click('#notice-no');
    await open();
    await page.click('#hostmenu .hrow:nth-child(2) .x');
    await page.click('#notice-yes');
    await open();
    await page.click('#hostmenu .add');
    // 返回键先关菜单
    await open();
    assert.equal(await page.evaluate(() => window.catboxBack()), true);
    assert.equal(await page.evaluate(() => document.getElementById('hostmenu').hidden), true, '返回键关掉菜单');
    const calls = (await page.evaluate(() => window.__calls)).filter(c => !c.startsWith('name:'));
    assert.deepEqual(calls, ['use:bbbbbbbbbbbb', 'remove:bbbbbbbbbbbb', 'add'], '点现在这台和取消移除都不调 App');
    // 离线小条只显示：有左上角换电脑钮的 App 里点它不展开（换电脑用左上角，重新连接用右上角）
    await page.evaluate(() => { document.getElementById('offbar').hidden = false; document.getElementById('offbar-main').click(); });
    assert.equal(await page.evaluate(() => document.getElementById('offbar-more').hidden), true, '离线小条不另给按钮');

    // 浏览器里（没有安卓 App）和没有 host.list 能力的壳里：不显示
    for (const init of ['', '(() => { window.CatboxAndroid = { capabilities: () => JSON.stringify({ version: 2, keyed: true, methods: ["host.pair"] }), callSync: () => JSON.stringify({ ok: true }) }; })()']) {
      const p = await ctx.newPage();
      if (init) await p.addInitScript(init);
      await p.goto(base);
      await p.waitForFunction(() => document.querySelector('.home .hname')?.textContent);
      assert.equal(await p.evaluate(() => document.getElementById('hostbtn').hidden), true, init ? '旧 App 不显示' : '浏览器不显示');
      await p.close();
    }
  } finally {
    await ctx.close();
    if (was === undefined) delete process.env.CATBOX_COMPUTER; else process.env.CATBOX_COMPUTER = was;
    box.server.closeAllConnections?.(); box.server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('换电脑：新版安卓 App 的敏感方法要带钥匙；钥匙没到前不调，到了（catbox-key 事件）才显示并带上钥匙', { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-hostkey-'));
  const home = path.join(top, 'home');
  await mkdir(home, { recursive: true });
  await writeFile(path.join(home, 'roots.json'), '[]');
  const box = createCatbox({ home, selfDir: plat, catboxDir: path.join(top, 'nest'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  try {
    const page = await ctx.newPage();
    await page.addInitScript(() => {
      window.__calls = [];
      const ok = k => k === 'k123';
      const state = { current: 'aaaaaaaaaaaa', list: [{ id: 'aaaaaaaaaaaa', name: '书房' }, { id: 'bbbbbbbbbbbb', name: '客厅' }] };
      window.CatboxAndroid = {
        capabilities: () => JSON.stringify({ version: 2, keyed: true, methods: ['host.list', 'host.use', 'host.remove', 'host.add', 'host.rename'] }),
        callSync: (m, p, k) => {
          const j = JSON.parse(p || '{}');
          if (m === 'host.list') { window.__calls.push('list:' + k); return ok(k) ? JSON.stringify({ ok: true, data: state }) : JSON.stringify({ ok: false, error: 'unauthorized' }); }
          if (m === 'host.use') window.__calls.push(`use:${j.id}:${k}`);
          else if (m === 'host.remove') window.__calls.push(`remove:${j.id}:${k}`);
          else if (m === 'host.add') window.__calls.push('add:' + k);
          return JSON.stringify({ ok: true, data: true });
        },
      };
    });
    // 外壳起好（左栏那份取回来处理完——拿到电脑名会再画一次电脑名、问 App），再看钥匙没到时有没有乱调
    const tree = page.waitForResponse(r => new URL(r.url()).pathname === '/api/tree');
    await page.goto(`http://127.0.0.1:${box.server.address().port}/`);
    await page.waitForFunction(() => document.getElementById('hostbtn'));
    await (await tree).finished();
    await page.waitForSelector('#tree .node, .addroot:not([data-wait])', { state: 'attached' });   // 没有对话时左栏画的是「新对话」钮
    await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
    assert.equal(await page.evaluate(() => document.getElementById('hostbtn').hidden), true, '钥匙没到：不显示');
    assert.deepEqual(await page.evaluate(() => window.__calls), [], '钥匙没到：一个敏感方法都不调');
    await page.evaluate(() => { window.__catboxKey = 'k123'; window.dispatchEvent(new Event('catbox-key')); });
    await page.waitForFunction(() => !document.getElementById('hostbtn').hidden);
    await page.click('#hostbtn');
    await page.click('#hostmenu .hrow:nth-child(2) .go');
    const calls = await page.evaluate(() => window.__calls);
    assert.ok(calls.includes('use:bbbbbbbbbbbb:k123'), `换电脑带上钥匙：${calls}`);
    assert.ok(calls.filter(c => c.startsWith('list:')).every(c => c === 'list:k123'), '列电脑都带钥匙');
  } finally { await ctx.close(); box.server.closeAllConnections?.(); box.server.close(); await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
});
