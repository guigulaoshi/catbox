// 手机界面回归：无头浏览器里按手机尺寸点一遍，拦下修过又坏的界面问题。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCatbox } from '../server.mjs';
import { chatPageServer, openBrowser, phonePage } from './_browser.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const browser = await openBrowser();
const ui = { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' };
test.after(() => browser?.close());

// 对话页单独起：/term/chat 和同目录文件取 lib/agent/，/raw/catbox/ 取平台目录；
// 发出去的话记下来；fail 里写的路径按次数先回 500
async function chatServer({ fail = {} } = {}) {
  const sent = [], hits = {};
  const srv = await chatPageServer(async (req, res, p) => {
    hits[p] = (hits[p] || 0) + 1;
    if (fail[p] && hits[p] <= fail[p]) { res.writeHead(500); return res.end(); }
    if (p === '/term/api/agent/send') {
      let b = ''; for await (const c of req) b += c;
      sent.push(JSON.parse(b || '{}').text);
      res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{"ok":true}');
    }
    // 别的接口照原样回 404（对话页按连不上处理）
    if (p.startsWith('/term/api/') || p.startsWith('/api/')) { res.writeHead(404); return res.end(); }
  });
  return { server: srv.server, sent, hits, base: srv.base };
}

test('手机顶上三个主标签：窄屏（320、360）、英文也不压在全屏、刷新钮和左边换电脑钮上；宽一点的照样居中', ui, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-ui-'));
  const home = path.join(top, 'home');
  await mkdir(home, { recursive: true }); await writeFile(path.join(home, 'roots.json'), '[]');
  const box = createCatbox({ home, selfDir: plat, catboxDir: path.join(top, 'nest'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${box.server.address().port}`;
  try {
    for (const lang of ['zh', 'en']) for (const width of [320, 360, 375, 414]) {
      const ctx = await browser.newContext({ viewport: { width, height: 700 }, hasTouch: true, isMobile: true });
      const page = await ctx.newPage();
      await page.goto(`${base}/?lang=${lang}`);
      await page.waitForSelector('#mtop [data-pane="right"]');
      await page.click('#mtop [data-pane="right"]');
      await page.waitForSelector('#mtop-full', { state: 'visible' });
      // 安卓壳里左边还有现在连的电脑名
      await page.evaluate(() => { const h = document.getElementById('hostbtn'); h.hidden = false; document.getElementById('hostname').textContent = '一台名字很长的工作电脑'; });
      // 量之前：翻到「页面」那一栏翻完、字体载完、顶栏里没有还在走的过渡和动画，再过两帧（排版是读的时候同步算的）
      await page.waitForFunction(() => Math.abs(document.getElementById('right').getBoundingClientRect().left - document.getElementById('cols').getBoundingClientRect().left) < 1
        && document.fonts.status === 'loaded'
        && document.getAnimations().every(a => a.playState !== 'running' || a.effect?.getTiming().iterations === Infinity || !document.getElementById('mtop').contains(a.effect?.target)));
      await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
      const measure = () => page.evaluate(() => {
        const tabs = [...document.querySelectorAll('.mtop-tabs button')].map(b => b.getBoundingClientRect());
        const right = Math.min(...['#mtop-full', '#mtop-refresh'].map(s => document.querySelector(s).getBoundingClientRect().left));
        const host = document.getElementById('hostbtn').getBoundingClientRect().right;
        const mid = (tabs[0].left + tabs.at(-1).right) / 2;
        return { right: Math.round(right - Math.max(...tabs.map(t => t.right))), left: Math.round(Math.min(...tabs.map(t => t.left)) - host), off: Math.round(Math.abs(mid - innerWidth / 2)) };
      });
      const r = await measure();
      assert.ok(r.right >= 4, `${lang} ${width}：标签压到右边的钮 ${JSON.stringify(r)}`);
      assert.ok(r.left >= 0, `${lang} ${width}：标签压到换电脑钮 ${JSON.stringify(r)}`);
      if (width >= 414) assert.ok(r.off <= 2, `${lang} ${width}：宽屏照样居中 ${JSON.stringify(r)}`);
      await ctx.close();
    }
  } finally {
    box.server.closeAllConnections?.(); box.server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('手机：服务慢、还没起好就点了「页面」或「列表」：起好后停在点的那一栏，不被拽回对话', ui, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-ui-'));
  const home = path.join(top, 'home');
  await mkdir(home, { recursive: true }); await writeFile(path.join(home, 'roots.json'), '[]');
  const box = createCatbox({ home, selfDir: plat, catboxDir: path.join(top, 'nest'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${box.server.address().port}`;
  try {
    for (const pane of ['right', 'left']) {
      const ctx = await browser.newContext({ viewport: { width: 390, height: 760 }, hasTouch: true, isMobile: true });
      const page = await ctx.newPage();
      let hold; const held = new Promise(r => { hold = r; });
      await page.route('**/api/tree*', async route => { await held; await route.continue(); });
      await page.goto(base + '/');
      await page.waitForSelector(`#mtop [data-pane="${pane}"]`);
      await page.click(`#mtop [data-pane="${pane}"]`);
      // 翻到点的那一栏、翻完了，再放左栏那份回来
      await page.waitForFunction(p => Math.abs(document.getElementById(p).getBoundingClientRect().left - document.getElementById('cols').getBoundingClientRect().left) < 1, pane);
      const got = page.waitForResponse(r => r.url().includes('/api/tree'));
      hold();
      await (await got).finished();
      // 外壳起好：左栏画出来了（没有对话时画的是「新对话」钮；画完紧跟着同步决定要不要翻回对话），再过两帧
      await page.waitForSelector('#tree .node, #tree .addroot', { state: 'attached' });
      await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
      const at = await page.evaluate(() => { const c = document.getElementById('cols'), w = c.clientWidth; return c.scrollLeft < w * 0.5 ? 'left' : c.scrollLeft > w * 1.5 ? 'right' : 'mid'; });
      assert.equal(at, pane, `点了 ${pane}，起好后被挪到 ${at}`);
      await ctx.close();
    }
  } finally {
    box.server.closeAllConnections?.(); box.server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('手机：滑屏动画途中调 catboxBack 优先按目标栏判断，点「列表」后立刻按返回能退回对话', ui, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-ui-'));
  const home = path.join(top, 'home');
  await mkdir(home, { recursive: true }); await writeFile(path.join(home, 'roots.json'), '[]');
  const box = createCatbox({ home, selfDir: plat, catboxDir: path.join(top, 'nest'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${box.server.address().port}`;
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const page = await ctx.newPage();
  try {
    await page.goto(base + '/');
    await page.waitForFunction(() => document.body.dataset.pane === 'mid' && document.getElementById('cols').scrollLeft >= 300);
    // 点「列表」启动 200ms 滑屏动画后立刻（仍在 mid 一侧、未滑过半屏时）触发 catboxBack
    const res = await page.evaluate(() => {
      document.querySelector('#mtop [data-pane="left"]').click();
      const cols = document.getElementById('cols');
      const midScroll = cols.scrollLeft;
      const targetBefore = document.body.dataset.pane;
      const handled = window.catboxBack();
      return { midScroll, width: cols.clientWidth, targetBefore, handled, targetAfter: document.body.dataset.pane };
    });
    assert.ok(res.midScroll > res.width * 0.5, `触发返回时确实还在滑屏前半段：${JSON.stringify(res)}`);
    assert.equal(res.targetBefore, 'left');
    assert.equal(res.handled, true, `动画途中 catboxBack 应返回 true：${JSON.stringify(res)}`);
    assert.equal(res.targetAfter, 'mid');
    await page.waitForFunction(() => {
      const c = document.getElementById('cols'), w = c.clientWidth;
      return Math.abs(c.scrollLeft - w) < 2 && document.body.dataset.pane === 'mid';
    });
  } finally {
    await ctx.close();
    box.server.closeAllConnections?.(); box.server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
