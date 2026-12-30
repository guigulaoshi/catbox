// 对话页：点发送那一刻这句就出现在对话里（淡一点带转圈），服务器收下去掉转圈，推回来那条到了换掉它、不重复；没收下撤掉、话放回输入框
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chatPageServer, openBrowser } from './_browser.mjs';

const browser = await openBrowser();
test.after(() => browser?.close());

test('对话页：发出去马上显示，确认、推回、失败都对', { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const state = { items: [{ k: 'ai', text: '你好' }], stream: null, release: null, fail: false };
  const srv = await chatPageServer(async (req, res, p) => {
    const json = (body, code = 200) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (p === '/api/chat/list') return json({ chats: [{ id: 'k', name: '京都' }] });
    if (p === '/term/api/open') return json({ kind: 'chat' });
    if (p === '/term/api/agent/stream') { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write(`data: ${JSON.stringify({ op: 'reset', items: state.items, phase: 'done', now: Date.now() })}\n\n`); state.stream = res; return new Promise(() => {}); }
    if (p === '/term/api/agent/send') {
      for await (const _ of req) { /* 读完 */ }
      if (state.fail) return json({ error: '坏了' }, 500);
      return new Promise(r => { state.release = () => { json({}); r(); }; });   // 网络慢：等测试放行才回
    }
  });
  const put = item => { state.stream.write(`data: ${JSON.stringify({ op: 'put', i: state.items.length, item })}\n\n`); state.items.push(item); };
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();
  const rows = () => page.evaluate(() => [...document.querySelectorAll('#log .row')].map(r => `${r.classList.contains('sending') ? '…' : ''}${r.classList.contains('me') ? '我' : '它'}:${(r.querySelector('.bubble, .aibody')?.textContent || '').trim()}`));
  try {
    await page.goto(`${srv.base}/term/chat?id=k`);
    await page.waitForFunction(() => document.querySelector('.row.ai'));
    // 1. 点发送：服务器还没回，这句已经在对话里（转圈）
    await page.fill('#text', '第一句');
    await page.click('#go');   // 手机上回车是换行，点发送钮
    await page.waitForFunction(() => document.querySelector('.row.me.sending'));
    assert.deepEqual(await rows(), ['它:你好', '…我:第一句']);
    assert.equal(await page.evaluate(() => document.getElementById('text').value), '');
    assert.equal(await page.evaluate(() => window.catboxCanReload()), false, '有正在发的：外壳先别换新版对话页');
    // 2. 服务器收下：去掉转圈，还是一条
    state.release();
    await page.waitForFunction(() => !document.querySelector('.row.sending'));
    assert.deepEqual(await rows(), ['它:你好', '我:第一句']);
    // 3. 推回来那条到了、接着 Agent 回话：不重复，顺序对
    put({ k: 'me', text: '第一句', at: Date.now() });
    put({ k: 'ai', text: '收到' });
    await page.waitForFunction(() => document.querySelectorAll('#log .row').length === 3);
    assert.deepEqual(await rows(), ['它:你好', '我:第一句', '它:收到']);
    await page.evaluate(() => document.getElementById('text').blur());
    assert.equal(await page.evaluate(() => window.catboxCanReload()), true, '空下来了：可以换');
    // 4. 推回来比服务器回话还快：也只有一条
    await page.fill('#text', '第二句');
    await page.click('#go');   // 手机上回车是换行，点发送钮
    await page.waitForFunction(() => document.querySelector('.row.me.sending'));
    put({ k: 'me', text: '第二句', at: Date.now() });
    await page.waitForFunction(() => !document.querySelector('.row.sending'));
    state.release();
    // 服务器的回话处理完（没有正在发的了；输入框的焦点不算），再看还是只有一条
    await page.evaluate(() => document.getElementById('text').blur());
    await page.waitForFunction(() => window.catboxCanReload());
    assert.deepEqual(await rows(), ['它:你好', '我:第一句', '它:收到', '我:第二句']);
    // 5. 服务器没收下：这条撤掉，话放回输入框
    state.fail = true;
    await page.fill('#text', '第三句');
    await page.click('#go');   // 手机上回车是换行，点发送钮
    await page.waitForFunction(() => document.getElementById('text').value === '第三句');
    assert.deepEqual(await rows(), ['它:你好', '我:第一句', '它:收到', '我:第二句']);
  } finally { await ctx.close(); srv.close(); }
});

test('对话页：手机切后台回来或恢复在线时，自动静默重连补拉其他端新消息', { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const state = { items: [{ k: 'ai', text: '旧消息' }], streams: 0 };
  const srv = await chatPageServer(async (_req, res, p) => {
    const json = (body, code = 200) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (p === '/api/chat/list') return json({ chats: [{ id: 'k', name: '测试' }] });
    if (p === '/term/api/open') return json({ kind: 'chat' });
    if (p === '/term/api/agent/stream') {
      state.streams++;
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(`data: ${JSON.stringify({ op: 'reset', items: state.items, phase: 'done', now: Date.now() })}\n\n`);
      return new Promise(() => {});
    }
  });
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();
  try {
    await page.goto(`${srv.base}/term/chat?id=k`);
    await page.waitForFunction(() => document.querySelectorAll('#log .row').length === 1);

    // 模拟在电脑端新增了一条消息，但手机旧 SSE 已挂起没收到推送
    state.items = [...state.items, { k: 'me', text: '电脑上刚发的话', at: Date.now() }];
    // 模拟手机切后台再切回前台（visibilitychange hidden=true -> hidden=false）
    await page.evaluate(() => {
      let hid = true;
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => hid });
      document.dispatchEvent(new Event('visibilitychange'));
      hid = false;
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await page.waitForFunction(() => [...document.querySelectorAll('#log .row.me')].some(r => r.textContent.includes('电脑上刚发的话')), null, { timeout: 5000 });
    assert.ok(state.streams >= 2, '切回前台后自动静默重连拉取了最新记录');

    // 再模拟离线恢复在线（catbox: offline false）自动补拉新消息
    state.items = [...state.items, { k: 'ai', text: '离线期间的新回复' }];
    await page.evaluate(() => {
      window.postMessage({ catbox: 'offline', on: true }, '*');
      window.postMessage({ catbox: 'offline', on: false }, '*');
    });
    await page.waitForFunction(() => [...document.querySelectorAll('#log .row.ai')].some(r => r.textContent.includes('离线期间的新回复')), null, { timeout: 5000 });
  } finally { await ctx.close(); srv.close(); }
});

test('发之前要等定位：连着发的两句按先后送到', { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const sent = [];
  const srv = await chatPageServer(async (req, res, p) => {
    const json = body => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (p === '/term/api/open') return json({ kind: 'chat' });
    if (p === '/term/api/agent/stream') { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write(`data: ${JSON.stringify({ op: 'reset', items: [{ k: 'ai', text: '你好' }], phase: 'done', now: Date.now() })}\n\n`); return new Promise(() => {}); }
    if (p === '/term/api/agent/send') { let raw = ''; for await (const c of req) raw += c; sent.push(JSON.parse(raw).text); return json({}); }
  });
  const page = await browser.newPage();
  try {
    await page.goto(`${srv.base}/term/chat?id=k`);
    await page.waitForFunction(() => document.querySelector('.row.ai'));
    // 第一句在等定位，第二句外壳说正忙、不用等
    await page.evaluate(() => { let n = 0; window.catboxSyncLocation = () => (n++ ? false : new Promise(r => { window.located = r; })); });
    await page.fill('#text', '第一句'); await page.click('#go');
    await page.waitForFunction(() => window.located);
    await page.fill('#text', '第二句'); await page.click('#go');
    await page.waitForFunction(() => document.querySelectorAll('.row.sending').length === 2);
    await page.evaluate(() => window.located(true));
    await page.waitForFunction(() => !document.querySelector('.row.sending'));
    assert.deepEqual(sent, ['第一句', '第二句']);
  } finally { await page.close(); srv.close(); }
});
