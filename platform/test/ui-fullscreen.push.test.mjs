// 全屏：右栏每一页都能一键盖满整个屏幕，跟着手机方向转（竖着进、横过来照样铺满），Esc / 退出钮 / 返回键退出；页面里也能自己发消息进出
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCatbox } from '../server.mjs';
import { openBrowser } from './_browser.mjs';
import { methodOf } from './_java.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const browser = await openBrowser();
test.after(() => browser?.close());

async function setup() {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-full-'));
  const home = path.join(top, 'home'), proj = path.join(top, 'game');
  await mkdir(home, { recursive: true });
  await mkdir(proj, { recursive: true });
  const game = http.createServer((req, res) => { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end('<!doctype html><body style="margin:0;background:#0a0"><canvas id="c"></canvas>'); });
  await new Promise(r => game.listen(0, '127.0.0.1', r));
  await writeFile(path.join(home, 'roots.json'), JSON.stringify([{ id: 'game', dir: proj }]));
  await mkdir(path.join(proj, '.catbox'), { recursive: true });
  await writeFile(path.join(proj, '.catbox', 'chat.json'), JSON.stringify({ id: 'game', name: '贪吃蛇', tabs: [{ name: '游戏', url: `http://127.0.0.1:${game.address().port}/` }] }));
  const box = createCatbox({ home, selfDir: plat, catboxDir: path.join(top, 'nest'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  return {
    base: `http://127.0.0.1:${box.server.address().port}/`,
    async close() { box.server.closeAllConnections?.(); box.server.close(); game.close(); await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); },
  };
}
// 正在露着的那一页在屏幕上的位置
const shown = page => page.evaluate(() => {
  const v = [...document.getElementById('views').children].find(x => !x.hasAttribute('data-off') && x.tagName === 'IFRAME');
  if (!v) return null;
  const r = v.getBoundingClientRect(), hit = document.elementFromPoint(innerWidth / 2, innerHeight / 2);
  return { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height), vw: innerWidth, vh: innerHeight, top: hit === v, exit: !document.getElementById('full-exit').hidden };
});
// 进出全屏后位置要等外壳下一次排版才到位：机器忙时量早了是半新半旧的位置，等它停在要的样子（最多 3 秒）再比
const settle = async (page, want) => { let got; for (let i = 0; i < 60; i++) { got = await shown(page); if (JSON.stringify(got) === JSON.stringify(want)) break; await page.waitForTimeout(50); } return got; };
// 手机翻页翻完：那一栏的左边对齐了整排的左边
const slid = (page, which) => page.waitForFunction(w => document.body.dataset.pane === w && Math.abs(document.getElementById(w).getBoundingClientRect().left - document.getElementById('cols').getBoundingClientRect().left) < 1, which);
// 模拟的浏览器全屏进出事件都到齐了（排着的都发完了，外壳也处理完了）
const fsSettled = page => page.waitForFunction(() => window.__fsPending === 0);
const waitFrame = async page => { for (let i = 0; i < 100; i++) { if (await shown(page)) return; await page.waitForTimeout(50); } throw new Error('右栏页面没出来'); };

test('全屏：桌面点全屏铺满窗口、Esc 和退出钮退出；页面自己发消息也能进出', { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const s = await setup();
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  // 模拟浏览器全屏：进出事件都是异步到的，退出那次故意晚 300 毫秒（机器忙时真会这样）
  await page.addInitScript(() => {
    let el = null;
    Object.defineProperty(Document.prototype, 'fullscreenElement', { configurable: true, get: () => el });
    window.__fsPending = 0;
    const fire = ms => { window.__fsPending++; setTimeout(() => { document.dispatchEvent(new Event('fullscreenchange')); window.__fsPending--; }, ms); };
    // 跟真浏览器一样：不是用户点出来的（页面发消息要全屏）不让进浏览器全屏
    Element.prototype.requestFullscreen = function () { if (window.event?.type === 'message') return Promise.reject(new TypeError('Permissions check failed')); el = this; fire(20); return Promise.resolve(); };
    Document.prototype.exitFullscreen = function () { el = null; fire(300); return Promise.resolve(); };
  });
  try {
    await page.goto(s.base);
    await page.click('.node[data-id="game"] button.name');
    await waitFrame(page);
    const before = await shown(page);
    assert.ok(before.w < 1280 && !before.exit, '平时在右栏里');
    await page.click('#desk-full');
    assert.deepEqual(await settle(page, { x: 0, y: 0, w: 1280, h: 800, vw: 1280, vh: 800, top: true, exit: true }), { x: 0, y: 0, w: 1280, h: 800, vw: 1280, vh: 800, top: true, exit: true });
    // 外壳有焦点时按 Esc
    await page.evaluate(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
    assert.deepEqual(await settle(page, before), before, 'Esc 退回右栏');
    // 页面自己要全屏（游戏开局）、自己退
    await page.evaluate(() => [...document.querySelectorAll('#views iframe')].find(x => !x.hasAttribute('data-off')).contentWindow.eval("parent.postMessage({ catbox: 'fullscreen', on: true }, '*')"));
    // 消息是异步到的：机器忙时 100 毫秒不一定到，等它到位（最多 3 秒）
    for (let i = 0; i < 60 && (await shown(page)).w !== 1280; i++) await page.waitForTimeout(50);
    assert.equal((await shown(page)).w, 1280);
    // 前面 Esc 退出时浏览器那边的「已退出全屏」晚到（模拟的是 300 毫秒后）：不能把这次又进的全屏关掉
    await fsSettled(page);
    assert.equal((await shown(page)).exit, true, '迟到的退出事件不算');
    await page.click('#full-exit');
    // 用户自己退了浏览器全屏（不是外壳退的）：跟着退
    await page.click('#desk-full');
    await fsSettled(page);   // 进浏览器全屏的事件到了，外壳才认得这是它进的全屏
    await page.evaluate(() => document.exitFullscreen());
    await fsSettled(page);
    assert.equal((await shown(page)).exit, false, '浏览器全屏退了跟着退');
    assert.deepEqual(await settle(page, before), before, '退出钮退回');

    // 全屏下打开全局弹窗：第 1 次 Esc 只关弹窗、保持全屏且焦点不滞留 popup-frame，第 2 次 Esc 退出全屏
    await page.click('#desk-full');
    await settle(page, { x: 0, y: 0, w: 1280, h: 800, vw: 1280, vh: 800, top: true, exit: true });
    await page.evaluate(() => window.postMessage({ catbox: 'popup', title: '测试弹窗', url: '/raw/catbox/tabs/trash/index.html' }, '*'));
    await page.waitForFunction(() => document.getElementById('popup').open);
    await fsSettled(page);
    // 模拟弹窗打开时外壳收到 Esc：不穿透关全屏
    await page.evaluate(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    assert.equal((await shown(page)).exit, true, '弹窗打开时 Esc 不穿透关全屏');
    // 模拟弹窗关闭（如弹窗内按 Esc）：焦点归还顶层退出钮，不再滞留 popup-frame
    await page.evaluate(() => { document.getElementById('popup-frame').focus(); document.getElementById('popup').close(); });
    await page.waitForFunction(() => !document.getElementById('popup').open);
    assert.equal((await shown(page)).exit, true, '关弹窗后保持全屏');
    assert.notEqual(await page.evaluate(() => document.activeElement?.id), 'popup-frame', '关弹窗后焦点不滞留在已关闭的 popup-frame');
    await page.evaluate(() => document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    assert.deepEqual(await settle(page, before), before, '第 2 次 Esc 顺利退出全屏');

    // 系统页签（div.view.settings 内嵌同源 iframe）全屏时，焦点在内嵌子 iframe 内按 Esc 也能退出全屏
    await page.click('#home');
    await page.waitForFunction(() => [...document.querySelectorAll('#views .view.settings iframe')].some(f => f.contentDocument?.readyState === 'complete' && f.contentDocument.location.href !== 'about:blank'));   // 框先是空白页，那也算载完
    await page.click('#desk-full');
    await page.waitForFunction(() => document.body.classList.contains('full'));
    await page.evaluate(() => {
      const f = [...document.querySelectorAll('#views .view.settings iframe')].find(x => !x.hasAttribute('data-off'));
      f.contentWindow.dispatchEvent(new f.contentWindow.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    await page.waitForFunction(() => !document.body.classList.contains('full'), null, { timeout: 3000 });
  } finally { await page.close(); await s.close(); }
});

test('全屏：手机竖着进全屏，横过来照样铺满整个屏幕，返回键先退出全屏', { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const s = await setup();
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  try {
    // 装作在安卓壳里：系统栏和转向归壳管，不调网页全屏
    await page.addInitScript(() => {
      window.__fs = [];
      window.CatboxAndroid = {
        capabilities: () => JSON.stringify({ version: 2, keyed: true, methods: ['ui.fullscreen'] }),
        callSync: (m, p) => { if (m === 'ui.fullscreen') window.__fs.push(!!JSON.parse(p || '{}').on); return JSON.stringify({ ok: true, data: true }); },
      };
    });
    await page.goto(s.base);
    await page.tap('.mtop-tabs button[data-pane="left"]');
    await slid(page, 'left');
    await page.tap('.node[data-id="game"] button.name');
    await slid(page, 'mid');
    await page.tap('.mtop-tabs button[data-pane="right"]');
    await waitFrame(page);
    await slid(page, 'right');
    assert.equal(await page.isVisible('#mtop-full'), true, '在「页面」这一栏才有全屏钮');
    await page.tap('#mtop-full');
    assert.deepEqual(await settle(page, { x: 0, y: 0, w: 390, h: 844, vw: 390, vh: 844, top: true, exit: true }), { x: 0, y: 0, w: 390, h: 844, vw: 390, vh: 844, top: true, exit: true });
    await page.setViewportSize({ width: 844, height: 390 });
    assert.deepEqual(await settle(page, { x: 0, y: 0, w: 844, h: 390, vw: 844, vh: 390, top: true, exit: true }), { x: 0, y: 0, w: 844, h: 390, vw: 844, vh: 390, top: true, exit: true }, '横过来铺满');
    // 全屏之上盖着全局弹窗时：第一下返回键先关弹窗（不退全屏），第二下才退全屏
    await page.evaluate(() => window.postMessage({ catbox: 'popup', title: '测试弹窗', url: '/raw/catbox/tabs/settings/index.html' }, location.origin));
    await page.waitForFunction(() => document.getElementById('popup')?.open === true);
    assert.equal(await page.evaluate(() => window.catboxBack()), true);
    assert.deepEqual(await page.evaluate(() => [document.getElementById('popup')?.open, document.body.classList.contains('full')]), [false, true], '第一下返回键先关全局弹窗，保持全屏');
    assert.equal(await page.evaluate(() => window.catboxBack()), true);
    assert.equal((await shown(page)).exit, false, '返回键退出全屏');
    assert.deepEqual(await page.evaluate(() => [window.__fs, !!document.fullscreenElement]), [[false, true, false], false], '安卓壳：进出各告诉壳一次（开头先还原），不调网页全屏');
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForFunction(() => innerWidth === 390);
    await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
    assert.equal(await page.evaluate(() => document.body.dataset.pane), 'right', '横屏退全屏转回竖屏仍留在「页面」栏');
    assert.equal(await page.isVisible('#mtop-full'), true, '转回竖屏在「页面」栏仍显示全屏钮');
    await page.tap('.mtop-tabs button[data-pane="mid"]');
    await slid(page, 'mid');
    assert.equal(await page.isVisible('#mtop-full'), false, '对话栏不显示全屏钮');
  } finally { await page.close(); await s.close(); }
});

test('页面里的视频自己按全屏：外壳不把它退掉，它退了也不带着整页全屏一起退', { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const s = await setup(), page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await page.addInitScript(() => {
    window.__el = null; window.__exits = 0;
    Object.defineProperty(Document.prototype, 'fullscreenElement', { configurable: true, get: () => window.__el });
    Element.prototype.requestFullscreen = function () { window.__el = this; document.dispatchEvent(new Event('fullscreenchange')); return Promise.resolve(); };
    Document.prototype.exitFullscreen = () => { window.__exits++; return Promise.resolve(); };
    window.__full = el => { window.__el = el; document.dispatchEvent(new Event('fullscreenchange')); };
  });
  try {
    await page.goto(s.base);
    await page.click('.node[data-id="game"] button.name');
    await waitFrame(page);
    const frame = "[...document.querySelectorAll('#views iframe')].find(x => !x.hasAttribute('data-off'))";
    await page.evaluate(`window.__full(${frame})`);
    assert.equal(await page.evaluate(() => window.__exits), 0, '视频的全屏不退');
    await page.evaluate(() => window.__full(null));
    // 整页铺满着时视频进出一次全屏：整页还铺满
    await page.click('#desk-full');
    await page.evaluate(`window.__full(${frame})`);
    await page.evaluate(() => window.__full(document.documentElement));
    assert.equal((await shown(page)).exit, true);
  } finally { await page.close(); await s.close(); }
});

test('全屏避让挖孔区：外壳把安全区发给全屏的那一页，转屏跟着变，退出归零；外壳自己带页签的由外壳让开', { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const s = await setup(), ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }), page = await ctx.newPage();
  await ctx.addInitScript(() => { if (window !== top) { window.__safe = []; addEventListener('message', e => { if (e.data?.catbox === 'safe') window.__safe.push([e.data.top, e.data.right, e.data.bottom, e.data.left, e.data.exit].join()); }); } });
  const game = () => page.frames().find(f => f.parentFrame() && f.url().includes('/svc/') || /:\d+\/\?/.test(f.url()) && f.parentFrame()), last = async v => { for (let i = 0; i < 100; i++) { if (await game()?.evaluate(() => window.__safe.at(-1)) === v) return; await new Promise(r => setTimeout(r, 30)); } assert.fail(`没等到 ${v}：${await game()?.evaluate(() => window.__safe.join(' | '))}`); };
  try {
    const cdp = await ctx.newCDPSession(page), insets = i => cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 0, right: 0, bottom: 0, left: 0, ...i } });
    await page.goto(s.base);
    await page.click('.node[data-id="game"] .name');
    await page.evaluate(() => [...document.querySelectorAll('#mtop .mtop-tabs button')].at(-1).click());
    await page.waitForFunction(() => [...document.querySelectorAll('#views iframe')].some(f => f.checkVisibility() && !f.dataset.loading));
    await insets({ top: 42 });
    await page.click('#mtop-full');
    await last('42,0,0,0,42');
    await insets({ left: 42 });
    await last('0,0,0,42,42');
    await page.click('#full-exit');
    await last('0,0,0,0,0');
    const css = await readFile(path.join(plat, 'web', 'shell.css'), 'utf8');
    assert.match(css, /\.stack > \.full:not\(iframe\) \{[^}]*padding: env\(safe-area-inset-top\)/);
  } finally { await ctx.close(); await s.close(); }
});

test('安卓壳方向：手机平时锁定竖屏、平板不锁，进全屏自由转向、退全屏还原', async () => {
  const src = await readFile(path.join(plat, 'android', 'src', 'local', 'catbox', 'workbench', 'MainActivity.java'), 'utf8');
  assert.match(src, /smallestScreenWidthDp\s*>=\s*600[\s\S]*SCREEN_ORIENTATION_UNSPECIFIED[\s\S]*SCREEN_ORIENTATION_PORTRAIT/);
  assert.match(methodOf(src, /void onCreate\(/).split('setContentView(')[0], /setRequestedOrientation\(defaultOrientation\(\)\)/, '画出来之前就定好方向');
  // 铺进挖孔区要带 LAYOUT_FULLSCREEN；退出后网页的安全区要明确归零，不然留双倍空白
  assert.match(src, /FULL_FLAGS = [^;]*SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN/);
  assert.match(src, /if \(!on && web != null\)[^\n]*dispatchApplyWindowInsets\(/);
  assert.match(src, /setFull\(boolean on\)[\s\S]{0,200}SCREEN_ORIENTATION_FULL_SENSOR\s*:\s*defaultOrientation\(\)/);
});

test('安卓壳：页面里的视频能全屏，返回键先退视频全屏', async () => {
  const src = await readFile(path.join(plat, 'android', 'src', 'local', 'catbox', 'workbench', 'MainActivity.java'), 'utf8');
  assert.match(src, /void onShowCustomView\(/); assert.match(src, /void onHideCustomView\(/);
  assert.match(src, /void onBackPressed\(\) \{\s*if \(videoView != null\)/);
});

test('切后台回来与 WebView 重建：后台触发 fullscreenchange 不退全屏，刷新后恢复右栏与全屏态', { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const s = await setup();
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await ctx.addInitScript(() => {
    window.__hidden = false;
    window.__fsEl = null;
    Object.defineProperty(Document.prototype, 'hidden', { configurable: true, get: () => window.__hidden });
    Object.defineProperty(Document.prototype, 'fullscreenElement', { configurable: true, get: () => window.__fsEl });
    Element.prototype.requestFullscreen = function () { window.__fsEl = this; document.dispatchEvent(new Event('fullscreenchange')); return Promise.resolve(); };
    Document.prototype.exitFullscreen = function () { window.__fsEl = null; document.dispatchEvent(new Event('fullscreenchange')); return Promise.resolve(); };
  });
  const page = await ctx.newPage();
  try {
    await page.goto(s.base);
    await page.tap('.mtop-tabs button[data-pane="left"]');
    await slid(page, 'left');
    await page.tap('.node[data-id="game"] button.name');
    await slid(page, 'mid');
    await page.tap('.mtop-tabs button[data-pane="right"]');
    await waitFrame(page);
    await slid(page, 'right');
    await page.tap('#mtop-full');
    assert.deepEqual(await settle(page, { x: 0, y: 0, w: 390, h: 844, vw: 390, vh: 844, top: true, exit: true }), { x: 0, y: 0, w: 390, h: 844, vw: 390, vh: 844, top: true, exit: true });

    // 模拟切去别的 App：document.hidden=true 时系统退出浏览器全屏，外壳不得把全屏态关掉
    await page.evaluate(() => {
      window.__hidden = true;
      window.__fsEl = null;
      document.dispatchEvent(new Event('fullscreenchange'));
      window.__hidden = false;
      document.dispatchEvent(new Event('visibilitychange'));
    });
    assert.equal((await shown(page)).exit, true, '切后台触发 fullscreenchange 不退出全屏');

    // 模拟 Android 后台回收 WebView 渲染进程后重载页面：自动回到右栏并恢复全屏
    await page.reload();
    await waitFrame(page);
    assert.deepEqual(await settle(page, { x: 0, y: 0, w: 390, h: 844, vw: 390, vh: 844, top: true, exit: true }), { x: 0, y: 0, w: 390, h: 844, vw: 390, vh: 844, top: true, exit: true }, 'WebView 重载后仍保持右栏全屏');
  } finally { await ctx.close(); await s.close(); }
});

test('服务重启换了端口：全屏中的 iframe 自动切到新端口加载，不会停在死端口黑屏', { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-portswap-'));
  const home = path.join(top, 'home'), proj = path.join(top, 'game');
  await mkdir(home, { recursive: true });
  await mkdir(path.join(proj, '.catbox'), { recursive: true });
  const srv1 = http.createServer((req, res) => { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end('<!doctype html><body id="p1">old-port</body>'); });
  const srv2 = http.createServer((req, res) => { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end('<!doctype html><body id="p2">new-port</body>'); });
  await new Promise(r => srv1.listen(0, '127.0.0.1', r));
  await new Promise(r => srv2.listen(0, '127.0.0.1', r));
  await writeFile(path.join(home, 'roots.json'), JSON.stringify([{ id: 'game', dir: proj }]));
  const chatFile = path.join(proj, '.catbox', 'chat.json');
  await writeFile(chatFile, JSON.stringify({ id: 'game', name: '贪吃蛇', tabs: [{ name: '游戏', url: `http://127.0.0.1:${srv1.address().port}/` }] }));
  const box = createCatbox({ home, selfDir: plat, catboxDir: path.join(top, 'nest'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  try {
    await page.goto(`http://127.0.0.1:${box.server.address().port}/`);
    await page.click('.node[data-id="game"] button.name');
    await waitFrame(page);
    await page.click('#desk-full');
    await settle(page, { x: 0, y: 0, w: 1280, h: 800, vw: 1280, vh: 800, top: true, exit: true });
    // 关掉旧端口，模拟服务重启换到新端口后 /api/tree 返回新端口 URL，并触发 tree 刷新
    const oldPort = srv1.address().port, newPort = srv2.address().port;
    srv1.close();
    await page.route('**/api/tree*', async route => {
      const resp = await route.fetch();
      const body = (await resp.text()).replaceAll(`:${oldPort}/`, `:${newPort}/`);
      await route.fulfill({ response: resp, body });
    });
    await page.evaluate(() => fetch('/api/ui/reload', { method: 'POST', headers: { 'X-Catbox': '1', 'Content-Type': 'application/json' }, body: JSON.stringify({ id: 'game' }) }));
    await page.waitForFunction(p => {
      const f = [...document.getElementById('views').children].find(x => !x.hasAttribute('data-off') && x.tagName === 'IFRAME');
      const src = String(f?.src || '');
      return f && String(f.baseUrl || '').includes(`:${p}/`) && (src.includes(`:${p}/`) || src.includes(`/svc/${p}/`));
    }, newPort, { timeout: 8000 });
    assert.equal((await shown(page)).exit, true, '换端口重连后仍保持全屏');
  } finally {
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    await page.close();
    box.server.closeAllConnections?.(); box.server.close(); srv1.close(); srv2.close();
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('全屏时从通知打开同一段对话、分享进来、页面往输入框填字：都退出全屏，看得见对话；翻栏手势和窗口变窄不退', { skip: browser ? false : '这台机器没装 Playwright' }, async () => {
  const s = await setup(), page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await page.addInitScript(() => { Element.prototype.requestFullscreen = () => Promise.reject(new TypeError('不给')); });   // 真进了浏览器全屏就改不了窗口大小
  const full = () => page.evaluate(() => document.body.classList.contains('full')), enter = async () => { await page.evaluate(() => window.catboxGo('game', '游戏')); await waitFrame(page); await slid(page, 'right'); await page.tap('#mtop-full'); assert.equal(await full(), true); };
  try {
    await page.goto(s.base);
    await page.waitForSelector('.node[data-id="game"]', { state: 'attached' });
    for (const open of [() => window.catboxOpenChat('game'), () => window.catboxIncomingShare({ text: '分享' }), () => window.postMessage({ catbox: 'draft', text: '填进来' }, '*')]) {
      await enter();
      await page.evaluate(open);
      await slid(page, 'mid');
      assert.equal(await full(), false);
      assert.ok(await page.evaluate(() => !!document.elementFromPoint(innerWidth / 2, innerHeight / 2).closest('#mid')), '对话没被盖住');
    }
    await enter();
    await page.evaluate(() => { window.postMessage({ catbox: 'swipe', dir: 'prev' }, '*'); return new Promise(ok => { addEventListener('message', e => { if (e.data === 'after') ok(); }); window.postMessage('after', '*'); }); });
    assert.deepEqual([await full(), await page.evaluate(() => document.body.dataset.pane)], [true, 'right'], '全屏的页里横滑不翻栏');
    await page.setViewportSize({ width: 1200, height: 800 });
    await page.waitForFunction(() => innerWidth === 1200);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForFunction(() => innerWidth === 390);
    await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
    assert.equal(await full(), true, '宽窄来回变不退全屏');
    // 宽屏上全屏的页填字，一样看得见输入框
    await page.setViewportSize({ width: 1200, height: 800 });
    await page.waitForFunction(() => innerWidth === 1200);
    await page.evaluate(() => window.postMessage({ catbox: 'draft', text: '填进来' }, '*'));
    await page.waitForFunction(() => !document.body.classList.contains('full'));
  } finally { await page.close(); await s.close(); }
});
