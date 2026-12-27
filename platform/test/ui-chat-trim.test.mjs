// 记录太长，电脑裁掉最早几条后整份重发：翻在上面看历史的人还停在原来那一条，裁掉的也还在上面
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chatPageServer, openBrowser } from './_browser.mjs';

const browser = await openBrowser();
test.after(() => browser?.close());

const items = (from, to) => Array.from({ length: to - from }, (_, i) => ({ k: 'me', text: `第 ${from + i} 条`, at: 1000 + from + i }));

test('对话页：整份重发时裁掉了开头，看历史的位置不动', { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  let stream = null;
  const reset = list => `data: ${JSON.stringify({ op: 'reset', items: list, phase: 'done', now: Date.now() })}\n\n`;
  const srv = await chatPageServer(async (req, res, p) => {
    const json = body => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (p === '/api/chat/list') return json({ chats: [{ id: 'k', name: '京都' }] });
    if (p === '/term/api/open') return json({ kind: 'chat' });
    if (p === '/api/chat/older') return json({ items: [], more: false });
    if (p === '/term/api/agent/stream') { stream = res; res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write(reset(items(0, 100))); }
  });
  const ctx = await browser.newContext({ viewport: { width: 390, height: 700 } });
  const page = await ctx.newPage();
  // 屏上最顶那一条是哪句、在什么位置
  const top = () => page.evaluate(() => {
    const log = document.getElementById('log'), from = log.getBoundingClientRect().top;
    const row = [...log.querySelectorAll('.row.me')].find(r => r.getBoundingClientRect().bottom > from);
    return [row.innerText.match(/第 \d+ 条/)[0], Math.round(row.getBoundingClientRect().top)];
  });
  const count = () => page.evaluate(() => [...document.querySelectorAll('#log .row.me')].map(r => Number(r.innerText.match(/第 (\d+) 条/)[1])));
  try {
    await page.goto(`${srv.base}/term/chat?id=k`);
    await page.waitForFunction(() => document.querySelector('.row.me'));
    // 翻到中间（画出来了几批、还没到最早）
    await page.evaluate(() => { document.getElementById('log').scrollTop = 0; });
    await page.waitForFunction(() => document.querySelectorAll('#log .row.me').length > 20);
    await page.evaluate(() => { document.getElementById('log').scrollTop = 300; });
    const before = await top();
    stream.write(reset(items(10, 110)));
    await page.waitForFunction(() => document.getElementById('log').textContent.includes('第 109 条'));
    assert.deepEqual(await top(), before, '还停在原来那一条');
    // 再裁到比画出来的最早一条还靠后：裁掉的挪到「更早的」里，一条不少
    const oldest = (await count())[0];
    stream.write(reset(items(oldest + 5, oldest + 105)));
    await page.waitForFunction(n => document.getElementById('log').textContent.includes(`第 ${n} 条`), oldest + 104);
    assert.deepEqual(await top(), before);
    const seen = await count();
    assert.deepEqual(seen, seen.map((_, i) => oldest + i), '从最早画过的那条起连着、不重');
  } finally { await ctx.close(); srv.close(); }
});
