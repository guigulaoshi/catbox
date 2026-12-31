// 对话页等数据时一律是蜂蜜色转圈（/loading.css 的 .cb-loading），不写「正在…」的字；读失败不说「没有」
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chatPageServer, openBrowser } from './_browser.mjs';

const browser = await openBrowser();
test.after(() => browser?.close());
const skip = browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）';
const json = (res, body, code = 200) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
const gate = () => { let open; const p = new Promise(r => { open = r; }); return { wait: () => p, open: () => open() }; };
const svgOf = (page, sel, pseudo = '::before') => page.evaluate(([s, ps]) => { const e = document.querySelector(s); return e ? getComputedStyle(e, ps).animationName : ''; }, [sel, pseudo]);

test('对话页：样式表没到时、打开对话时都是转圈，不写字', { skip }, async () => {
  const css = gate(), open = gate();
  const srv = await chatPageServer(async (req, res, p) => {
    if (p === '/term/chat.css') await css.wait();
    if (p === '/term/api/open') { await open.wait(); return json(res, { kind: 'chat' }); }
    if (p === '/term/api/agent/stream') { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write(`data: ${JSON.stringify({ op: 'reset', items: [], phase: 'idle', now: Date.now() })}\n\n`); }
  });
  const page = await browser.newPage({ viewport: { width: 900, height: 700 } });
  try {
    await page.goto(`${srv.base}/term/chat?id=demo`, { waitUntil: 'commit' });
    await page.waitForSelector('#boot');
    await page.waitForFunction(() => getComputedStyle(document.getElementById('boot')).backgroundImage.includes('loading.svg'));
    assert.equal(await page.evaluate(() => document.querySelectorAll('#boot i').length), 0, '没有三个跳动圆点');
    css.open();
    await page.waitForFunction(() => document.documentElement.classList.contains('booted'));
    // 打开还没回话：300ms 后盖上遮罩，里面只有转圈
    await page.waitForFunction(() => !document.getElementById('cover').hidden);
    const cover = await page.evaluate(() => { const c = document.getElementById('cover'), s = c.querySelector('.cb-loading'); return { text: c.innerText.trim(), shown: !!s && getComputedStyle(s).display !== 'none' }; });
    assert.deepEqual(cover, { text: '', shown: true }, '遮罩只转圈、不写「正在打开」');
    assert.match(await svgOf(page, '#cover .cb-loading'), /cb-spin/);
    open.open();
    await page.waitForFunction(() => document.getElementById('cover').hidden);
  } finally { css.open(); open.open(); await page.close(); srv.close(); }
});

test('对话页：加载记录的遮罩、往上翻读更早的记录都是转圈', { skip }, async () => {
  let push = null;
  const older = gate();
  const now = Date.now();
  const items = Array.from({ length: 40 }, (_, i) => ({ k: i % 2 ? 'ai' : 'me', text: `第 ${i} 句`, at: now - (40 - i) * 1000 }));
  const srv = await chatPageServer(async (req, res, p) => {
    if (p === '/term/api/open') return json(res, { kind: 'chat' });
    if (p === '/term/api/agent/stream') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      push = m => res.write(`data: ${JSON.stringify(m)}\n\n`);
      push({ op: 'reset', items: [], phase: 'idle', warming: true, hasResume: true, now });
      return;
    }
    if (p === '/api/chat/older') { await older.wait(); return json(res, { items: [{ k: 'me', text: '更早的一句', at: now - 99000 }], more: false }); }
  });
  const page = await browser.newPage({ viewport: { width: 900, height: 600 } });
  try {
    await page.goto(`${srv.base}/term/chat?id=demo`);
    await page.waitForFunction(() => !document.getElementById('cover').hidden);
    assert.equal(await page.evaluate(() => document.getElementById('cover').innerText.trim()), '', '不写「正在加载记录」');
    assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('#cover .cb-loading')).display !== 'none'), true);
    push({ op: 'reset', items, phase: 'idle', now });
    await page.waitForFunction(() => document.getElementById('cover').hidden && document.body.innerText.includes('第 39 句'));
    // 手上的先补完（一打开只画最后一截），再滑到顶才去取更早的
    await page.waitForFunction(() => { const l = document.getElementById('log'); l.scrollTop = 0; l.dispatchEvent(new Event('scroll')); return !!document.querySelector('#log .olderspin.cb-loading'); }, null, { polling: 100 });
    assert.match(await svgOf(page, '#log .olderspin.cb-loading'), /cb-spin/);
    older.open();
    await page.waitForFunction(() => document.body.innerText.includes('更早的一句') && !document.querySelector('.olderspin'));
  } finally { older.open(); await page.close(); srv.close(); }
});

test('对话页：额度圈没到前转圈，到了换成圈；选模型卡额度没读完转圈', { skip }, async () => {
  const srv = await chatPageServer(async (req, res, p) => {
    if (p === '/term/api/open') return json(res, { kind: 'chat' });
    if (p === '/term/api/agent/stream') { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write(`data: ${JSON.stringify({ op: 'reset', items: [{ k: 'me', text: '你好', at: Date.now() }], phase: 'idle', now: Date.now() })}\n\n`); }
  });
  const page = await browser.newPage({ viewport: { width: 1000, height: 800 } });
  try {
    await page.goto(`${srv.base}/term/chat?id=demo`);
    await page.waitForFunction(() => document.getElementById('cover').hidden);
    await page.evaluate(() => postMessage({ catbox: 'tune', models: [{ agent: 'claude', model: 'opus', name: 'Opus', group: 'Claude' }], agent: 'claude', model: 'opus', effort: '' }, '*'));
    await page.waitForSelector('#usage .cb-loading.inline');
    assert.match(await svgOf(page, '#usage .cb-loading'), /cb-spin/);
    await page.evaluate(() => postMessage({ catbox: 'usage', agent: 'claude', model: 'opus', windows: [{ key: 'five', label: '5 小时', left: 60, resetAt: 0 }] }, '*'));
    await page.waitForFunction(() => document.querySelector('#usage .ring') && !document.querySelector('#usage .cb-loading'));
    const q = await page.evaluate(() => {
      const card = window.catboxPicker.card({ models: [{ agent: 'claude', model: 'opus', name: 'Opus', group: 'Claude', efforts: [] }], draft: { agent: 'claude', model: 'opus', effort: '' }, loaded: false });
      const bar = card.querySelector('.mp-quota');
      return { spin: !!bar.querySelector('.cb-loading.inline'), text: bar.innerText.trim() };
    });
    assert.deepEqual(q, { spin: true, text: '' }, '额度没读完：转圈，不写「正在读取各厂商余额」');
  } finally { await page.close(); srv.close(); }
});

test('对话页：空对话有未发草稿时，服务持续 502 不遮盖草稿、超 3 秒显示顶部重连提示并在恢复后自动收起', { skip }, async () => {
  let down = false, streamRes = null, open502 = 0;
  const srv = await chatPageServer(async (req, res, p) => {
    if (p === '/term/api/open') {
      if (down) { open502++; return json(res, { proxy: true, error: '对话服务正在重启' }, 502); }
      return json(res, { kind: 'chat' });
    }
    if (p === '/term/api/agent/stream') {
      if (down) return json(res, { proxy: true, error: '对话服务正在重启' }, 502);
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
      res.write(`data: ${JSON.stringify({ op: 'reset', items: [], phase: 'idle', now: Date.now() })}\n\n`);
      streamRes = res;
      return;
    }
  });
  const page = await browser.newPage({ viewport: { width: 900, height: 700 } });
  try {
    await page.goto(`${srv.base}/term/chat?id=draft502&lang=zh`);
    await page.waitForFunction(() => document.getElementById('cover').hidden);
    await page.fill('#text', '这段没发出去的草稿不能被遮住');
    // 模拟对话服务崩溃断开，随后持续返回 502
    down = true;
    streamRes?.end();
    // 等第一次 502 返回：瞬断阶段不盖全屏遮罩，也不立刻闪出顶部重连提示
    await page.waitForFunction(() => document.getElementById('cover').hidden && document.getElementById('text').value === '这段没发出去的草稿不能被遮住');
    for (const end = Date.now() + 20000; open502 < 1;) { assert.ok(Date.now() < end, '断了以后没再去接'); await page.waitForTimeout(50); }
    assert.deepEqual(await page.evaluate(() => ({ coverHidden: document.getElementById('cover').hidden, barHidden: document.getElementById('reconnbar').hidden, draft: document.getElementById('text').value })), { coverHidden: true, barHidden: true, draft: '这段没发出去的草稿不能被遮住' }, '刚断连 502 时不盖遮罩且瞬断不闪提示条');
    // 持续断连超过 3 秒：顶部出现温和重连提示，草稿与输入框依然未被遮盖且可编辑
    await page.waitForFunction(() => !document.getElementById('reconnbar').hidden, null, { timeout: 6000 });
    assert.equal(await page.evaluate(() => document.getElementById('cover').hidden), true, '持续 502 仍不盖全屏遮罩');
    assert.match(await page.textContent('#reconnbar'), /对话服务连接中断，正在重连/);
    assert.equal(await page.inputValue('#text'), '这段没发出去的草稿不能被遮住');
    // 恢复正常：自动重连拿到 reset 后，顶部提示条自动收起，草稿完好
    down = false;
    await page.waitForFunction(() => document.getElementById('reconnbar').hidden, null, { timeout: 6000 });
    assert.equal(await page.evaluate(() => document.getElementById('cover').hidden), true);
    assert.equal(await page.inputValue('#text'), '这段没发出去的草稿不能被遮住');
  } finally {
    streamRes?.end();
    await page.close();
    srv.close();
  }
});
