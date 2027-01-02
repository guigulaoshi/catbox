// iPhone、iPad 的 Safari 用的是 WebKit：触屏点发送点得动、只发一次、输入框不丢焦点；手指点开的弹窗不画焦点框，键盘打开的照画。
// Chromium 也照跑一遍；WebKit 没装的电脑跳过那一半
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chatPageServer, chatStubs, openBrowser, openWebkit } from './_browser.mjs';
import { shellBox } from './_shell.mjs';

const engines = [['Chromium', await openBrowser(), '这台机器没装 Playwright'], ['WebKit', await openWebkit(), '这台机器没装 Playwright 的 WebKit']];
test.after(() => Promise.all(engines.map(([, b]) => b?.close())));

for (const [name, browser, why] of engines) {
  const skip = browser ? false : why;
  const touch = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, locale: 'zh-CN' };

  for (const [how, opts] of [['手指', touch], ['鼠标', { viewport: { width: 1000, height: 700 }, locale: 'zh-CN' }]]) {
    test(`${name}：${how}点发送，输入框有焦点也点得动，只发一次，焦点还在输入框`, { skip }, async () => {
      let sent = 0;
      const srv = await chatPageServer(chatStubs([], (req, res, p) => { if (p === '/term/api/agent/send') sent++; }));
      const ctx = await browser.newContext(opts), page = await ctx.newPage(), press = s => (how === '手指' ? page.tap(s) : page.click(s));
      try {
        await page.goto(`${srv.base}/term/chat?id=x&lang=zh${how === '手指' ? '&phone=1' : ''}`);
        await page.waitForFunction(() => document.getElementById('cover').hidden);
        await press('#text'); await page.fill('#text', '你好');
        await page.evaluate(() => {
          window.seen = { blur: 0, click: 0, submit: 0 };
          document.getElementById('text').addEventListener('blur', () => seen.blur++);
          document.getElementById('go').addEventListener('click', () => seen.click++);
          document.getElementById('say').addEventListener('submit', () => seen.submit++);
        });
        await Promise.all([page.waitForResponse(r => r.url().includes('/term/api/agent/send')), press('#go')]);
        assert.deepEqual(await page.evaluate(() => ({ ...seen, at: document.activeElement.id, left: document.getElementById('text').value })), { blur: 0, click: 1, submit: 1, at: 'text', left: '' });
        assert.equal(sent, 1);
      } finally { await ctx.close(); srv.close(); }
    });
  }

  test(`${name}：手指点「/」菜单里的一项，选得上，焦点还在输入框`, { skip }, async () => {
    const srv = await chatPageServer(chatStubs());
    const ctx = await browser.newContext(touch), page = await ctx.newPage();
    try {
      await page.goto(`${srv.base}/term/chat?id=x&lang=zh&phone=1`);
      await page.waitForFunction(() => document.getElementById('cover').hidden);
      await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', { source: window.parent, data: { catbox: 'slash', skills: [{ name: 'demo', description: '演示' }] } })));
      await page.tap('#text'); await page.fill('#text', '/');
      await page.tap('.slashmenu .sitem:has-text("/demo")');
      await page.waitForFunction(() => document.querySelector('.slashmenu').hidden);
      assert.deepEqual(await page.evaluate(() => [skillPick, document.activeElement.id]), ['demo', 'text']);
    } finally { await ctx.close(); srv.close(); }
  });

  test(`${name}：对话页的确认框，手指点开不画焦点框，键盘打开、点开后按 Tab 的画`, { skip }, async () => {
    const srv = await chatPageServer(chatStubs()), ctx = await browser.newContext(touch), page = await ctx.newPage();
    try {
      await page.goto(`${srv.base}/term/chat?id=x&lang=zh&phone=1`);
      await page.waitForFunction(() => document.getElementById('cover').hidden);
      const look = () => page.evaluate(() => { window.said = ask('清空对话？', '归档', '清空'); const a = document.activeElement; return [a.id, getComputedStyle(a).outlineStyle]; });
      await page.tap('#text');
      assert.deepEqual(await look(), ['sure-yes', 'none'], '手指点开');
      if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/sure-${name}.png` });
      await page.keyboard.press('Tab');
      assert.ok(await page.evaluate(() => document.documentElement.hasAttribute('data-keys')));
      await page.evaluate(() => { document.getElementById('sure-no').click(); return window.said; });
      assert.deepEqual(await look(), ['sure-yes', 'solid'], '键盘打开');
    } finally { await ctx.close(); srv.close(); }
  });

  // 正文、翻译脚本、样式表都还没到：画布已经是深色。Safari 在外壳深色、框里没说自己是什么色时会铺一层白
  test(`${name}：深色时对话页一返回就是深色底，不等翻译脚本`, { skip }, async () => {
    let free; const held = new Promise(r => { free = r; });
    const srv = await chatPageServer(async (req, res, p) => { if (p === '/i18n.js') await held; });
    const ctx = await browser.newContext({ colorScheme: 'light' }), page = await ctx.newPage();
    try {
      for (const [tone, want] of [['dark', ['rgb(22, 23, 28)', 'dark']], ['light', ['rgb(255, 255, 255)', 'light']]]) {
        await page.goto(`${srv.base}/term/chat?id=x&lang=zh&tone=${tone}`, { waitUntil: 'commit' });
        await page.waitForFunction(() => document.querySelector('script[src="/i18n.js"]'), null, { timeout: 5000 });
        assert.deepEqual(await page.evaluate(() => { const s = getComputedStyle(document.documentElement); return [s.backgroundColor, s.colorScheme]; }), want, tone);
      }
    } finally { free(); await ctx.close(); srv.close(); }
  });

  test(`${name}：手指点开的弹窗关闭钮不画焦点框，键盘打开的画；读屏名不变，焦点照旧落在它上面`, { skip }, async () => {
    const b = await shellBox([{ id: 'aa', name: '甲' }]), ctx = await browser.newContext(touch), page = await ctx.newPage();
    try {
      await page.goto(b.base);
      await page.waitForSelector('.node[data-id="aa"]', { state: 'attached' });
      const look = async () => {
        await page.evaluate(() => window.postMessage({ catbox: 'popup', title: '归档', url: '/raw/catbox/tabs/trash/index.html' }, location.origin));
        await page.waitForFunction(() => document.getElementById('popup').open);
        const got = await page.evaluate(() => { const a = document.activeElement; return { id: a.id, name: a.getAttribute('aria-label'), icon: !!a.querySelector('svg'), ring: getComputedStyle(a).outlineStyle }; });
        return got;
      };
      const shut = async () => { await page.keyboard.press('Escape'); await page.waitForFunction(() => !document.getElementById('popup').open); };
      const x = { id: 'popup-x', name: '关闭', icon: true };
      await page.tap('.mtop-tabs button[data-pane="left"]');
      assert.deepEqual(await look(), { ...x, ring: 'none' }, '手指点开');
      await shut();
      await page.keyboard.press('Tab');
      assert.deepEqual(await look(), { ...x, ring: 'solid' }, '键盘打开');
      await shut();
      // 在对话那个框里点的也算手指
      const chat = page.frames().find(f => f.url().includes('/term/chat'));
      await page.waitForSelector('#talks iframe[data-ready="1"]:not([data-off])', { state: 'attached' });
      assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('#talks iframe')).colorScheme), 'normal', '空白页透明，透出外壳的底色');
      await chat.evaluate(() => document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })));
      assert.equal((await look()).ring, 'none', '框里点开');
      // 打开以后按 Tab：接着用键盘的，框要回来
      await page.keyboard.press('Tab');
      assert.ok(await page.evaluate(() => document.documentElement.hasAttribute('data-keys')));
    } finally { await ctx.close(); await b.close(); }
  });
}
