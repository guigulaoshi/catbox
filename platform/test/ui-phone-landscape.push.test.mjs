// 手机横竖都是手机布局：横过来宽过 760 也不切到电脑三栏（平板、电脑照旧）；手机上回车是换行，发送点发送钮
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCatbox } from '../server.mjs';
import { chatPageServer, openBrowser } from './_browser.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const browser = await openBrowser();
const ui = { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' };
test.after(() => browser?.close());

test('手机横过来（844×390）还是手机布局：顶上三个主页签，一次只看一栏；平板横屏照旧三栏', ui, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-land-'));
  const home = path.join(top, 'home');
  await mkdir(path.join(top, 'aa', '.catbox'), { recursive: true });
  await mkdir(path.join(top, 'aa', 'bb', '.catbox'), { recursive: true });
  await mkdir(home, { recursive: true });
  await writeFile(path.join(top, 'aa', '.catbox', 'chat.json'), JSON.stringify({ id: 'aa', name: 'aa' }));
  await writeFile(path.join(top, 'aa', 'bb', '.catbox', 'chat.json'), JSON.stringify({ id: 'bb', name: 'bb' }));
  await writeFile(path.join(home, 'roots.json'), JSON.stringify([{ id: 'aa', dir: path.join(top, 'aa') }]));
  const box = createCatbox({ home, selfDir: plat, catboxDir: path.join(top, 'nest'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${box.server.address().port}/`;
  const look = async (viewport, touch) => {
    const ctx = await browser.newContext({ viewport, hasTouch: touch, isMobile: touch });
    const page = await ctx.newPage();
    try {
      await page.goto(base);
      await page.waitForSelector('.node[data-id="aa"] button.name', { state: 'attached' });
      await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));   // 左栏画好、起好时的翻栏做完，排完版再量
      return await page.evaluate(() => {
        const tabs = document.querySelector('.mtop-tabs'), mid = document.getElementById('mid').getBoundingClientRect();
        const caret = document.querySelector('.node[data-id="aa"] > .caret')?.getBoundingClientRect();
        return {
          tabs: !!tabs && getComputedStyle(tabs).display !== 'none' && tabs.getBoundingClientRect().height > 0,
          midW: Math.round(mid.width),
          caretW: caret ? Math.round(caret.width) : 0,
          caretH: caret ? Math.round(caret.height) : 0,
        };
      });
    } finally { await ctx.close(); }
  };
  try {
    const phone = await look({ width: 844, height: 390 }, true);
    assert.ok(phone.tabs, '手机横屏有顶上三个主页签');
    assert.equal(phone.midW, 844, '对话那一栏占满整个宽度');
    assert.deepEqual({ w: phone.caretW, h: phone.caretH }, { w: 40, h: 40 }, '手机横屏左栏折叠箭头热区应保持 40×40px');
    const pad = await look({ width: 1180, height: 820 }, true);
    assert.ok(!pad.tabs && pad.midW < 1180, `平板横屏照旧三栏：${JSON.stringify(pad)}`);
    const laptop = await look({ width: 1280, height: 480 }, false);
    assert.ok(!laptop.tabs, '电脑窗口拉矮了也还是三栏');

    // 手机布局的上限和三栏的下限挨着：爪印不越出左栏
    for (const [width, phoneLike] of [[790, true], [821, false]]) {
      const ctx = await browser.newContext({ viewport: { width, height: 900 } }), page = await ctx.newPage();
      try {
        await page.goto(base);
        await page.waitForSelector('.node[data-id="aa"] button.name', { state: 'attached' });
        const got = await page.evaluate(() => { const r = q => document.querySelector(q).getBoundingClientRect(); return { tabs: r('.mtop-tabs').height > 0, over: Math.round(r('.paws').right - r('#left').right), wave: getComputedStyle(document.querySelector('.grip'), '::after').content }; });
        assert.equal(got.tabs, phoneLike, `${width}px`);
        if (phoneLike) assert.ok(got.over <= 0 && got.wave === 'none', `${width}px 爪印越出左栏：${JSON.stringify(got)}`);
      } finally { await ctx.close(); }
    }

    // 桌面端折叠（.cols.wide）后进入窄屏：列表与对话栏依然可见，不被 visibility: hidden 盖成白屏
    const narrowCtx = await browser.newContext({ viewport: { width: 759, height: 900 } });
    const narrowPage = await narrowCtx.newPage();
    try {
      await narrowPage.addInitScript(() => localStorage.setItem('catbox.wide', 'true'));
      await narrowPage.goto(`http://127.0.0.1:${box.server.address().port}/`);
      await narrowPage.waitForSelector('.cols.wide', { timeout: 5000 });
      const vis = await narrowPage.evaluate(() => ({
        left: getComputedStyle(document.getElementById('left')).visibility,
        mid: getComputedStyle(document.getElementById('mid')).visibility,
      }));
      assert.deepEqual(vis, { left: 'visible', mid: 'visible' }, '窄屏下列表与对话栏不能被 .cols.wide 隐藏');
    } finally { await narrowCtx.close(); }
  } finally {
    box.server.closeAllConnections?.(); box.server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('手机上回车换行、不发送（键盘上那个键写换行）；电脑上回车照旧发送', ui, async () => {
  const sent = [];
  const srv = await chatPageServer(async (req, res, p) => {
    if (p === '/term/api/agent/send') { let b = ''; for await (const c of req) b += c; sent.push(JSON.parse(b || '{}').text); res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{"ok":true}'); }
  });
  const run = async (viewport, touch) => {
    const ctx = await browser.newContext({ viewport, hasTouch: touch, isMobile: touch, userAgent: touch ? 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile/15E148' : undefined });
    const page = await ctx.newPage();
    try {
      await page.goto(`${srv.base}/term/chat?id=x`);
      await page.waitForFunction(() => document.documentElement.classList.contains('booted'));
      // 没有真的对话服务，「正在打开」的遮罩一直盖着：拿掉它，只测回车这一下
      await page.addStyleTag({ content: '#cover { display: none !important; }' });
      const asked = [];
      page.on('request', r => { if (r.url().includes('/term/api/agent/send')) asked.push(r.url()); });
      await page.click('#text');
      await page.keyboard.type('第一行');
      await page.keyboard.press('Enter');
      await page.keyboard.type('第二行');
      // 回车要发就是按下那一拍里发出去的；再从页面发个探针，探针发出时前面要发的早该数到了
      await page.evaluate(() => fetch('/term/api/probe').then(r => r.text()));
      return { asked: asked.length, value: await page.$eval('#text', t => t.value), hint: await page.$eval('#text', t => t.getAttribute('enterkeyhint')) };
    } finally { await ctx.close(); }
  };
  try {
    const phone = await run({ width: 390, height: 844 }, true);
    assert.equal(phone.value, '第一行\n第二行', '手机上回车换行');
    assert.equal(phone.hint, 'enter');
    assert.equal(phone.asked, 0, '手机上回车没发出去');
    assert.deepEqual(sent, [], '手机上回车没发出去');
    const desk = await run({ width: 1280, height: 820 }, false);
    for (let i = 0; i < 30 && !sent.length; i++) await new Promise(r => setTimeout(r, 50));
    assert.deepEqual(sent, ['第一行'], '电脑上回车发送');
    assert.equal(desk.hint, 'send');
  } finally { srv.server.closeAllConnections?.(); srv.server.close(); }
});

test('手机断网期间右侧同源页面加载失败，恢复在线并切横屏（844×390）后自动重装不白屏', ui, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-land-off-'));
  const home = path.join(top, 'home');
  const nest = path.join(top, 'chats', '猫窝');
  const demo = path.join(top, 'chats', 'demo1');
  await mkdir(home, { recursive: true });
  await mkdir(path.join(nest, '.catbox'), { recursive: true });
  await mkdir(path.join(demo, '.catbox'), { recursive: true });
  await writeFile(path.join(demo, '.catbox', 'chat.json'), JSON.stringify({ id: 'demo1', name: 'demo1' }));
  await writeFile(path.join(home, 'roots.json'), JSON.stringify([{ id: 'demo1', dir: demo }]));
  const box = createCatbox({ home, selfDir: plat, catboxDir: nest, chatsDir: path.join(top, 'chats'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, serviceWorkers: 'block' });
  const page = await ctx.newPage();
  try {
    await page.goto(`http://127.0.0.1:${box.server.address().port}/?lang=zh`);
    await page.waitForSelector('.node[data-id="demo1"] button.name', { state: 'attached' });
    await page.click('#mtop [data-pane="left"]');
    await page.click('.node[data-id="demo1"] button.name');
    await page.waitForFunction(() => document.body.dataset.pane === 'mid');

    // 断网并打开右侧「页面」让 .setbody 里的同源 iframe 触发失败（chrome-error://）
    await ctx.setOffline(true);
    await page.evaluate(() => window.dispatchEvent(new Event('offline')));
    await page.click('#mtop [data-pane="right"]');
    await page.waitForFunction(() => !!document.querySelector('#views .setbody iframe[data-broken="1"]'), null, { timeout: 8000 });
    await page.click('#mtop [data-pane="mid"]');
    await page.waitForFunction(() => document.body.dataset.pane === 'mid');

    // 恢复在线并切横屏 844×390，依次切 列表 → 对话 → 页面
    await ctx.setOffline(false);
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await page.setViewportSize({ width: 844, height: 390 });
    for (const p of ['left', 'mid', 'right']) {
      await page.click(`#mtop [data-pane="${p}"]`);
      await page.waitForFunction(want => document.body.dataset.pane === want, p);
    }

    const handle = await page.waitForFunction(() => {
      const f = document.querySelector('#views .view.settings:not([data-off]) .setbody iframe:not([data-off])');
      if (!f || f.dataset.broken === '1') return null;
      try {
        const text = (f.contentDocument?.body?.innerText || '').trim();
        if (!text.includes('进行中') && !text.includes('待办')) return null;
        const r = f.getBoundingClientRect();
        return { w: Math.round(r.width), h: Math.round(r.height), text };
      } catch { return null; }
    }, null, { timeout: 10000 });
    const got = await handle.jsonValue();
    assert.ok(got.w > 700 && got.h > 150, `横屏内容区尺寸正常：${JSON.stringify(got)}`);
    assert.ok(got.text.includes('进行中') || got.text.includes('待办'), `任务页正文已恢复渲染：${got.text.slice(0, 80)}`);
  } finally {
    await ctx.close();
    box.server.closeAllConnections?.(); box.server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('iPad 从竖屏（768×1024）旋回横屏（1024×768）后对话页清掉残留内联高度，输入框仍在可视区内', ui, async () => {
  const srv = await chatPageServer((req, res, p) => {
    if (p === '/term/api/open') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{"kind":"chat"}'); }
    if (p === '/term/api/agent/stream') { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); return void res.write(`data: ${JSON.stringify({ op: 'reset', items: [], phase: 'idle', now: Date.now() })}\n\n`); }
  });
  const ctx = await browser.newContext({ viewport: { width: 1024, height: 768 }, hasTouch: true, isMobile: true });
  const page = await ctx.newPage();
  try {
    await page.goto(`${srv.base}/term/chat?id=ipad-rot&lang=zh`);
    await page.waitForSelector('#say');
    await page.setViewportSize({ width: 768, height: 1024 });
    await page.waitForFunction(() => document.documentElement.hasAttribute('data-phone'));
    await page.setViewportSize({ width: 1024, height: 768 });
    await page.waitForFunction(() => !document.documentElement.hasAttribute('data-phone'));
    const box = await page.evaluate(() => {
      const r = document.getElementById('say').getBoundingClientRect();
      return { bodyH: document.body.style.height, innerH: window.innerHeight, top: Math.round(r.top), bottom: Math.round(r.bottom) };
    });
    assert.equal(box.bodyH, '', '旋回横屏后不应残留内联 body.style.height');
    assert.ok(box.top >= 0 && box.bottom <= box.innerH + 1, `输入框应在横屏可视区内：${JSON.stringify(box)}`);
  } finally { await ctx.close(); srv.server.closeAllConnections?.(); srv.server.close(); }
});
