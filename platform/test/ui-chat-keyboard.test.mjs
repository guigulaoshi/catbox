// 手机上弹出键盘、记录区变矮：原来停在最底下的还停在最底下；往上翻着的不拽走
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chatPageServer, openBrowser } from './_browser.mjs';

const browser = await openBrowser();
test.after(() => browser?.close());

test('对话页：屏幕变矮（弹出键盘）时最后一句还露着', { skip: browser ? false : '这台机器没装 Playwright' }, async () => {
  const items = Array.from({ length: 7 }, (_, i) => ({ k: i % 2 ? 'ai' : 'me', text: `第 ${i} 句`, at: Date.now() }));
  const srv = await chatPageServer(async (req, res, p) => {
    const json = body => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (p === '/api/chat/list') return json({ chats: [{ id: 'k', name: '京都' }] });
    if (p === '/term/api/open') return json({ kind: 'chat' });
    if (p === '/term/api/agent/stream') { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write(`data: ${JSON.stringify({ op: 'reset', items, phase: 'done', now: Date.now() })}\n\n`); return; }
  });
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();
  const gap = () => page.evaluate(() => { const l = document.getElementById('log'); return l.scrollHeight - l.scrollTop - l.clientHeight; });
  const settle = () => page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  try {
    await page.goto(`${srv.base}/term/chat?id=k`);
    await page.waitForFunction(() => document.querySelectorAll('.row').length >= 7);
    await page.setViewportSize({ width: 390, height: 420 });
    await page.waitForFunction(() => { const l = document.getElementById('log'); return l.scrollHeight > l.clientHeight; });
    await settle();
    assert.ok(await gap() < 2, `停在最底下（差 ${await gap()}）`);
    // 欢迎区放不下时停在开头
    await page.evaluate(() => { const l = document.getElementById('log'), w = document.createElement('section'); w.className = 'welcome'; w.style.cssText = 'display:block;min-height:900px;flex:none'; l.replaceChildren(w); l.scrollTop = 0; });
    await page.setViewportSize({ width: 390, height: 500 });
    await settle();
    assert.equal(await page.evaluate(() => document.getElementById('log').scrollTop), 0);
    await page.reload();
    await page.waitForFunction(() => document.querySelectorAll('.row').length >= 7);
    await page.setViewportSize({ width: 390, height: 420 });
    await settle();
    // 往上翻着的：再变矮也不拽回底下
    await page.evaluate(() => new Promise(r => { const l = document.getElementById('log'); l.addEventListener('scroll', () => r(), { once: true }); l.scrollTop = 0; }));
    await page.setViewportSize({ width: 390, height: 380 });
    await settle();
    assert.equal(await page.evaluate(() => document.getElementById('log').scrollTop), 0);
  } finally { await ctx.close(); srv.close(); }
});
