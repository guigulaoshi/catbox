// 对话页「正在加载记录」遮罩：Agent 还在起（warming）、记录先到了（被打断的提示、刚说的话），就该揭开，不能一直盖到 Agent 起完。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chatPageServer, openBrowser } from './_browser.mjs';

const browser = await openBrowser();
test.after(() => browser?.close());

test('对话页：Agent 还在起时来了记录，揭开「正在加载记录」', { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  let push = null;
  const srv = await chatPageServer(async (req, res, p) => {
    if (p === '/term/api/open') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{"kind":"chat","warming":true}'); }
    if (p === '/term/api/agent/stream') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
      const say = m => res.write(`data: ${JSON.stringify(m)}\n\n`);
      say({ op: 'reset', items: [], phase: 'run', warming: true, hasResume: true, now: Date.now() });
      push = say;
      return;
    }
  });
  const server = srv.server;
  const page = await browser.newPage({ viewport: { width: 900, height: 700 } });
  try {
    await page.goto(`http://127.0.0.1:${server.address().port}/term/chat?id=demo`);
    await page.waitForFunction(() => !document.getElementById('cover').hidden);
    assert.ok(push, '连上了记录流');
    push({ op: 'put', i: 0, item: { k: 'note', text: '上次退出时这一轮被打断了，接着做', at: Date.now() } });
    await page.waitForFunction(() => document.getElementById('cover').hidden, null, { timeout: 3000 });
  } finally {
    await page.close();
    server.closeAllConnections?.(); server.close();
  }
});

test('对话页：连不上电脑或服务重启返回 502/503 时，显示存在这台设备上的上次记录，不盖遮罩', { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  let mode = 'ok';
  const srv = await chatPageServer(async (req, res, p) => {
    if (mode === 'hang' && p.startsWith('/term/api/')) return new Promise(() => {});   // 断了：一直挂着不回
    if ((mode === '502' || mode === '503') && p === '/term/api/open') {
      res.writeHead(Number(mode), { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ proxy: true, error: '对话服务正在重启' }));
    }
    if (p === '/term/api/open') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{"kind":"chat"}'); }
    if (p === '/term/api/agent/stream') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
      res.write(`data: ${JSON.stringify({ op: 'reset', items: [{ k: 'me', text: '行程排好了吗', at: Date.now() }, { k: 'ai', text: '排好了，第一天去 贝伦塔', at: Date.now() }], phase: 'idle', now: Date.now() })}\n\n`);
      return;
    }
  });
  const server = srv.server;
  const page = await browser.newPage({ viewport: { width: 390, height: 800 } });
  const url = `http://127.0.0.1:${server.address().port}/term/chat?id=trip`;
  let opens = 0;
  page.on('request', r => { if (new URL(r.url()).pathname === '/term/api/open') opens++; });
  // 遮罩只会马上盖，或者用 veilTimer 晚一点盖（页面是普通脚本，顶层的 let 在页面全局能读到）：没盖、也没排着要盖，才算真的不盖
  const noVeil = () => page.evaluate(() => document.getElementById('cover').hidden && veilTimer === 0);
  try {
    await page.goto(url);
    await page.waitForFunction(() => document.body.innerText.includes('第一天去 贝伦塔'));
    await page.waitForFunction(() => localStorage.getItem('catbox-items:trip'));   // 存进这台设备
    for (const m of ['hang', '502', '503']) {
      mode = m;
      // 挂着：开的请求发出去就够（要不要晚点盖遮罩是发请求之前定的）；502/503：等它自己再开一次，说明那次的回话已经处理完了
      const n = opens, want = m === 'hang' ? 1 : 2;
      const asked = page.waitForRequest(r => new URL(r.url()).pathname === '/term/api/open' && opens >= n + want, { timeout: 5000 });
      await page.goto(url);
      await page.waitForFunction(() => document.body.innerText.includes('第一天去 贝伦塔'), null, { timeout: 3000 });
      await asked;
      assert.equal(await noVeil(), true, `${m} 时已有本地缓存不能盖「对话服务重连中…」遮罩`);
    }
    // 别的对话不串：存着的记录是脚本一起来就同步画上的，开的请求都发出去了还没有，就是没有
    mode = 'hang';
    const otherAsked = page.waitForRequest(r => r.url().includes('/term/api/open'));
    await page.goto(url.replace('trip', 'other'));
    await otherAsked;
    assert.equal(await page.evaluate(() => document.body.innerText.includes('贝伦塔')), false);
  } finally {
    await page.close();
    server.closeAllConnections?.(); server.close();
  }
});

test('对话页：存在这台设备上的记录里有公式，再打开时首屏那层转圈照样揭开', { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const srv = await chatPageServer(async (req, res, p) => {
    if (p === '/term/api/open') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{"kind":"chat"}'); }
    if (p === '/term/api/agent/stream') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
      res.write(`data: ${JSON.stringify({ op: 'reset', items: [{ k: 'me', text: '面积怎么算', at: Date.now() }, { k: 'ai', text: '圆的面积：\n\n$$S = \\pi r^2$$', at: Date.now() }], phase: 'idle', now: Date.now() })}\n\n`);
      return;
    }
  });
  const page = await browser.newPage({ viewport: { width: 390, height: 800 } });
  const shown = () => page.waitForFunction(() => getComputedStyle(document.getElementById('boot')).display === 'none' && document.getElementById('cover').hidden && !!document.querySelector('.math'), null, { timeout: 5000 });
  try {
    await page.goto(`${srv.base}/term/chat?id=maths`);
    await shown();
    await page.waitForFunction(() => localStorage.getItem('catbox-items:maths'));
    await page.reload();   // 这回一起来就照存着的画，公式样式在首屏揭开之前就插进来了
    await shown();
  } finally { await page.close(); srv.close(); }
});

test('对话页：存着的记录是各样条目（登录过期提示、提问、工具、代码、带草稿），一起来就画得出、不报没初始化、存着的不丢', { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const srv = await chatPageServer(async (req, res, p) => { if (p.startsWith('/term/api/')) return new Promise(() => {}); });   // 电脑一直不回：看到的都是存着的
  const at = Date.now(), items = [
    { k: 'me', text: '看看这个', at }, { k: 'tools', list: ['读了 a.md'], ats: [at], n: 1, at }, { k: 'ai', text: '```js\nlet a = 1;\n```\n\n| 甲 | 乙 |\n|---|---|\n| 1 | 2 |', at },
    { k: 'ask', id: 'q', done: true, questions: [{ question: '选哪个', options: [{ label: '甲' }, { label: '乙' }] }], answers: {}, at }, { k: 'me', text: '排着的', at, queued: true }, { k: 'note', text: 'Claude 登录过期，请重新登录', at },
  ];
  try { for (const width of [390, 1200]) {
    const page = await browser.newPage({ viewport: { width, height: 800 } });
    try {
      const cdp = await page.context().newCDPSession(page), early = [];
      await cdp.send('Debugger.enable'); await cdp.send('Debugger.setPauseOnExceptions', { state: 'all' });
      cdp.on('Debugger.paused', e => { const d = String(e.data?.description || ''); if (/before initialization/.test(d)) early.push(d.slice(0, 300)); void cdp.send('Debugger.resume').catch(() => {}); });
      await page.goto(`${srv.base}/i18n.js`);
      await page.evaluate(x => { localStorage.setItem('catbox-items:kinds', JSON.stringify(x)); localStorage.setItem('catbox-draft:kinds', JSON.stringify({ text: '没写完' })); }, items);
      await page.goto(`${srv.base}/term/chat?id=kinds`);
      await page.waitForFunction(() => getComputedStyle(document.getElementById('boot')).display === 'none' && document.getElementById('cover').hidden && document.body.innerText.includes('登录过期'), null, { timeout: 5000 }).catch(async e => { throw new Error(`${e.message}\n${early.join('\n')}\n${await page.evaluate(() => JSON.stringify([document.getElementById('cover').hidden, document.documentElement.className, document.body.innerText.slice(0, 300)]))}`); });
      assert.deepEqual(early, []);
      assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('catbox-items:kinds')).length), items.length);
    } finally { await page.close(); }
  } } finally { srv.close(); }
});

test('对话页：连上了、只是 Agent 起得慢，不说连接慢、不叫人重试', { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const srv = await chatPageServer(async (req, res, p) => {
    if (p === '/term/api/open') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{"kind":"chat","warming":true}'); }
    if (p === '/term/api/agent/stream') { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write(`data: ${JSON.stringify({ op: 'reset', items: [], phase: 'run', warming: true, hasResume: true, now: Date.now() })}\n\n`); }
  });
  const page = await browser.newPage({ viewport: { width: 390, height: 800 } });
  try {
    await page.route('**/term/chat.js', async r => { const got = await r.fetch(), text = await got.text(); assert.ok(text.includes('SLOW_VEIL_MS = 10000')); return r.fulfill({ response: got, body: text.replace('SLOW_VEIL_MS = 10000', 'SLOW_VEIL_MS = 300') }); });
    await page.goto(`${srv.base}/term/chat?id=warm`);
    await page.waitForFunction(() => document.querySelector('#cover.slow p')?.textContent === '正在打开，稍等…', null, { timeout: 5000 });
    assert.equal(await page.isVisible('#cover button'), false);
  } finally { await page.close(); srv.close(); }
});

test('对话页：离线时输入框写「离线中，连上后再发」，点发送不发、字留着；连上了照常发', { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const sent = [];
  const srv = await chatPageServer(async (req, res, p) => {
    if (p === '/term/api/agent/send') { let b = ''; for await (const c of req) b += c; sent.push(JSON.parse(b || '{}').text); res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{}'); }
    if (p === '/term/api/agent/stream') { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write(`data: ${JSON.stringify({ op: 'reset', items: [], phase: 'idle', now: Date.now() })}\n\n`); return; }
  });
  const page = await browser.newPage({ viewport: { width: 390, height: 800 } });
  try {
    await page.goto(`${srv.base}/term/chat?id=trip`);
    await page.waitForFunction(() => document.getElementById('cover').hidden);
    await page.evaluate(() => postMessage({ catbox: 'offline', on: true }, '*'));   // 外壳转来的
    await page.waitForFunction(() => document.getElementById('text').placeholder === '离线中，连上后再发');
    await page.fill('#text', '明天几点出发');
    const asked = [];
    page.on('request', r => { if (r.url().includes('/term/api/agent/send')) asked.push(r.url()); });
    await page.click('#go');
    // 发送是点下去那一拍里就发出的；之后再从页面发一个探针，探针发出去时前面要发的早该数到了
    await page.evaluate(() => fetch('/term/api/probe').then(r => r.text()));
    assert.deepEqual(asked, [], '离线不发');
    assert.deepEqual(sent, [], '离线不发');
    assert.equal(await page.inputValue('#text'), '明天几点出发', '字留着');
    await page.evaluate(() => postMessage({ catbox: 'offline', on: false }, '*'));
    await page.click('#go');
    for (let i = 0; i < 30 && !sent.length; i++) await page.waitForTimeout(100);
    assert.deepEqual(sent, ['明天几点出发'], '连上了照常发');
  } finally { await page.close(); srv.close(); }
});

test('对话页：这段对话已经不在了（清单里没有）：说一声，不一直显示「正在打开」、不每两秒重开', { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  let opens = 0;
  const srv = await chatPageServer(async (req, res, p) => {
    if (p === '/term/api/open') { opens++; res.writeHead(404, { 'Content-Type': 'application/json' }); return res.end('{"error":"清单里没有这一条"}'); }
  });
  const page = await browser.newPage({ viewport: { width: 900, height: 700 } });
  try {
    await page.goto(`${srv.base}/term/chat?id=gone`);
    await page.waitForFunction(() => /不在了/.test(document.getElementById('cover')?.textContent || ''), null, { timeout: 5000 });
    // 没排着重开（retryTimer），也没在开（joining）、没连着流：不会再自己开
    const n = opens;
    assert.deepEqual(await page.evaluate(() => ({ retryTimer, joining, stream })), { retryTimer: 0, joining: false, stream: null }, '说完「不在了」不该排着自己重开');
    assert.equal(opens, n, `不该自己一直重开：又开了 ${opens - n} 次`);
  } finally { await page.close(); srv.close(); }
});
