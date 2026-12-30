// 手机浏览器里（没有外壳）：返回键先关浮层再翻栏；横屏弹出键盘只剩一窄条时发送钮还露着；底部页签的黄点跟着图标。
// 电脑上：鼠标打开的改名框按回车关掉，左栏不留键盘焦点框；对话自己在 chat.json 加了一页，右栏自己多出来；服务停着时点开的对话不留空白
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCatbox } from '../server.mjs';
import { chatPageServer, openBrowser } from './_browser.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const browser = await openBrowser();
test.after(() => browser?.close());
const skip = browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）';

async function open(opts) {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-phone-web-'));
  const home = path.join(top, 'home'), proj = path.join(top, 'demo'), meta = path.join(proj, '.catbox', 'chat.json');
  await mkdir(home, { recursive: true }); await mkdir(path.dirname(meta), { recursive: true });
  await writeFile(path.join(home, 'roots.json'), JSON.stringify([{ id: 'demo', dir: proj }]));
  await writeFile(meta, JSON.stringify({ id: 'demo', name: '演示' }));
  const box = createCatbox({ home, selfDir: plat, catboxDir: path.join(top, 'nest'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const page = await browser.newPage(opts);
  const close = async () => { await page.close(); box.server.closeAllConnections?.(); box.server.close(); await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); };
  try { await page.goto(`http://127.0.0.1:${box.server.address().port}/`); await page.waitForSelector('.node[data-id="demo"]', { state: 'attached' }); } catch (e) { await close(); throw e; }
  return { page, proj, meta, box, close };
}

test('手机浏览器：返回先关弹窗、再翻回对话栏，都没有了才离开', { skip }, async () => {
  const { page, close } = await open({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  try {
    const paneIs = v => page.waitForFunction(x => document.body.dataset.pane === x, v);
    await page.tap('.mtop-tabs button[data-pane="left"]'); await paneIs('left');
    await page.evaluate(() => document.getElementById('rename-dlg').showModal());
    await page.evaluate(() => history.back());
    await page.waitForFunction(() => !document.getElementById('rename-dlg').open);
    assert.equal(await page.evaluate(() => document.body.dataset.pane), 'left', '关弹窗不翻栏');
    await page.evaluate(() => history.back());
    await paneIs('mid');
    await page.evaluate(() => history.back());
    await page.waitForFunction(() => !history.state?.cbBack, null, { timeout: 5000 }).catch(e => { if (page.url() !== 'about:blank') throw e; });
  } finally { await close(); }
});

test('手机浏览器：弹窗换过几次内容、只在对话框里点过、只滑动过，返回照样一次关一层', { skip }, async () => {
  const { page, close } = await open({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  try {
    const popupIs = v => page.waitForFunction(x => document.getElementById('popup').open === x, v), base = await page.evaluate(() => history.length);
    const show = async n => {
      await page.evaluate(k => window.postMessage({ catbox: 'popup', title: `第${k}个`, url: `/raw/catbox/tabs/settings/index.html?n=${k}` }, location.origin), n);
      await page.waitForFunction(k => document.getElementById('popup').open && document.getElementById('popup-frame').contentWindow.location.search.includes(`n=${k}`) && document.getElementById('popup-frame').contentDocument.readyState === 'complete', n);
    };
    // 点过对话框里面就垫好了
    const chat = page.frames().find(f => f.url().includes('/term/chat'));
    await chat.waitForLoadState();
    await page.waitForSelector('#talks iframe[data-ready="1"]:not([data-off])');
    await chat.evaluate(() => document.body.click());
    assert.equal(await page.evaluate(() => history.state?.cbBack), 3);
    for (const n of [1, 2, 3]) { await show(n); await page.evaluate(() => document.getElementById('popup-x').click()); await popupIs(false); }
    assert.equal(await page.evaluate(() => history.length), base + 3, '弹窗换页不往历史里塞');
    await show(4);
    await page.evaluate(() => history.back());
    await popupIs(false);
    await page.evaluate(() => { document.getElementById('cols').scrollLeft = 0; });
    await page.waitForFunction(() => document.body.dataset.pane === 'left' && history.state?.cbBack === 3);
    await page.evaluate(() => history.back());
    await page.waitForFunction(() => document.body.dataset.pane === 'mid');
  } finally { await close(); }
});

test('手机横屏弹出键盘：对话标题那一行收起；底部页签的黄点贴着图标', { skip }, async () => {
  const { page, close } = await open({ viewport: { width: 844, height: 200 }, isMobile: true, hasTouch: true });
  try {
    assert.ok(await page.evaluate(() => document.getElementById('talks').clientHeight) >= 140, '留给对话的高度');
    await page.setViewportSize({ width: 390, height: 844 });
    await page.tap('.mtop-tabs button[data-pane="right"]');
    const gap = await page.evaluate(() => {
      const b = [...document.querySelectorAll('.tabs button')].find(x => x.offsetParent); b.dataset.new = '1';
      const box = b.getBoundingClientRect(), i = b.querySelector('.ticon').getBoundingClientRect(), s = getComputedStyle(b, '::before');
      return box.left + parseFloat(s.left) - i.right;
    });
    assert.ok(Math.abs(gap) <= 6, `黄点离图标 ${gap}px`);
  } finally { await close(); }
});

test('对话框矮到只剩一窄条：发送钮露着，写了好几行也一样', { skip }, async () => {
  const srv = await chatPageServer(async (req, res, p) => {
    if (p === '/term/api/open') { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ kind: 'chat' })); }
    if (p === '/term/api/agent/stream') { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write(`data: ${JSON.stringify({ op: 'reset', items: [{ k: 'ai', at: 1, text: '在' }], phase: 'idle', now: Date.now() })}\n\n`); }
  });
  const page = await browser.newPage({ viewport: { width: 844, height: 145 }, isMobile: true, hasTouch: true });
  try {
    await page.goto(`${srv.base}/term/chat?id=x&lang=zh&phone=1`);
    await page.waitForFunction(() => document.getElementById('cover').hidden);
    for (const say of ['', '一\n二\n三\n四\n五\n六']) {
      await page.fill('.say textarea', say);
      const r = await page.evaluate(() => { const b = document.getElementById('go').getBoundingClientRect(); return { top: b.top, bottom: b.bottom, h: innerHeight }; });
      assert.ok(r.top >= 0 && r.bottom <= r.h, `发送钮在框里：${JSON.stringify(r)}`);
    }
  } finally { await page.close(); srv.close(); }
});

test('电脑：鼠标点开的改名框按回车关掉，不留键盘焦点框；chat.json 加了一页，右栏自己多出来', { skip }, async () => {
  const { page, proj, meta, close } = await open({ viewport: { width: 1280, height: 800 } });
  try {
    await page.click('.node[data-id="demo"] button.name');
    await page.click('.node[data-id="demo"] button.name', { button: 'right' });
    await page.click('#rename');
    await page.fill('#rename-input', '换个名字');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.querySelector('.node[data-id="demo"]').textContent.includes('换个名字') && !document.getElementById('rename-dlg').open);
    await page.waitForFunction(() => !document.querySelector('#left :focus-visible'), null, { timeout: 5000 });
    await writeFile(path.join(proj, 'card.html'), '<!doctype html><p>卡片</p>');
    await writeFile(meta, JSON.stringify({ id: 'demo', name: '换个名字', tabs: [{ id: 'card', name: '卡片页', file: 'card.html' }] }));
    await page.waitForFunction(() => [...document.querySelectorAll('.tabs button')].some(b => b.textContent.includes('卡片页')), null, { timeout: 10000 });
  } finally { await close(); }
});

test('服务停着时点开一段没开过的对话：不是一片空白，写着没连上；服务回来自己打开', { skip }, async () => {
  const { page, box, close } = await open({ viewport: { width: 1280, height: 800 } });
  try {
    await page.waitForSelector('#talks iframe[data-ready="1"]:not([data-off])');
    const port = box.server.address().port, said = () => page.evaluate(() => getComputedStyle(document.getElementById('talks'), '::after').content);
    assert.equal(await said(), 'none');
    box.server.closeAllConnections(); await new Promise(r => box.server.close(r));
    await page.click('.node[data-id="demo"] button.name');
    await page.waitForSelector('#talks iframe[data-broken]:not([data-off])', { state: 'attached' });
    assert.match(await said(), /没连上/);
    // 这时新建一段：右栏还没有页面，也说一句
    await page.waitForSelector('#desk-refresh.offline');
    await page.click('.addroot');
    await page.waitForSelector('#ask[open]');
    await page.click('#ask button[type="submit"], #ask-yes');
    await page.waitForSelector('#views[data-none]');
    assert.match(await page.evaluate(() => getComputedStyle(document.getElementById('views'), '::after').content), /没连上/);
    await new Promise(r => box.server.listen(port, '127.0.0.1', r));
    await page.waitForSelector('#talks iframe[data-ready="1"]:not([data-off]):not([data-broken])', { timeout: 20000 });
    assert.equal(await said(), 'none');
  } finally { await close(); }
});

test('触屏：待办那几个小字按钮在上下多出来的地方也点得中，电脑上不放大', { skip }, async () => {
  const css = await readFile(path.join(plat, 'tabs', 'dev', 'dev.css'), 'utf8');
  for (const phone of [true, false]) {
    const page = await browser.newPage(phone ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } : { viewport: { width: 1000, height: 700 } });
    try {
      await page.setContent(`<meta name="viewport" content="width=device-width"><style>${css}</style><div style="padding:60px"><button class="gact">转待办</button> <button class="todo-del">×</button></div>`);
      for (const c of ['gact', 'todo-del']) {
        const hit = await page.evaluate(k => { const b = document.querySelector(`.${k}`), r = b.getBoundingClientRect(); return document.elementFromPoint(r.left + r.width / 2, r.top - 8) === b; }, c);
        assert.equal(hit, phone, `${phone ? '手机' : '电脑'} .${c}`);
      }
    } finally { await page.close(); }
  }
});

test('点两下才删的按钮：双击不算确认，隔开再点才算', { skip }, async () => {
  const page = await browser.newPage();
  try {
    await page.setContent('<button id="b">删除</button>');
    await page.addScriptTag({ path: path.join(plat, 'web', 'i18n.js') });
    await page.evaluate(() => { window.done = 0; const b = document.getElementById('b'); b.onclick = () => { if (!b.classList.contains('sure')) b.classList.add('sure'); else window.done++; }; });
    await page.dblclick('#b');
    assert.deepEqual(await page.evaluate(() => [window.done, document.getElementById('b').className]), [0, 'sure']);
    await page.evaluate(() => document.getElementById('b').click());
    assert.equal(await page.evaluate(() => window.done), 1);
  } finally { await page.close(); }
});
