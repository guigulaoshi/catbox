// Markdown 表格在手机上看得全：短列不折行、长列不挤成一个字一行；放不下能左右滑，右边还有时有提示、点了滑过去、到头就收；
// 文档类页面（tabs/context/md.js）同一套
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chatPageServer, openBrowser } from './_browser.mjs';

const browser = await openBrowser();
test.after(() => browser?.close());
const SKIP = browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）';
const WIDE = '| # | 商品（官方店） | 售价 | 佣金率 | 单笔赚 | 选品理由 |\n|---|---|---|---|---|---|\n| 1 | **某某防脱固发洗发水**（侧柏叶滋养套装） | ¥29 | 26.0% | **¥7.54** | 老牌子，认得的人多，价格低，适合冲销量，评论区也好聊 |\n| 2 | **某某叶黄素软胶囊** 20mg | ¥110.2 | 24.4% | ¥26.86 | 常看屏幕的人用得上，单笔赚得多 |';

const measure = page => page.evaluate(() => {
  const w = document.querySelector('.tbl'), box = w.querySelector('.tblin'), rows = [...box.querySelectorAll('tbody tr')];
  const lines = td => { const r = document.createRange(); r.selectNodeContents(td); return new Set([...r.getClientRects()].map(x => Math.round(x.top / 6))).size; };
  return { over: document.documentElement.scrollWidth > innerWidth, more: w.hasAttribute('data-r'), left: w.hasAttribute('data-l'), scroll: box.scrollWidth > box.clientWidth, price: Math.max(...rows.map(r => lines(r.cells[2]))), why: rows[0].cells[5].getBoundingClientRect().width, no: rows[0].cells[0].getBoundingClientRect().width };
});

test('对话页：宽表能滑到底、有提示；窄表没有提示', { skip: SKIP }, async () => {
  const srv = await chatPageServer(async (req, res, p) => {
    if (p === '/term/api/open') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{"kind":"chat"}'); }
    if (p === '/term/api/agent/stream') { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write(`data: ${JSON.stringify({ op: 'reset', items: [{ k: 'ai', text: `选品如下：\n\n${WIDE}\n\n以上。`, at: 1 }, { k: 'me', text: '好', at: 2 }, { k: 'ai', text: '| 甲 | 乙 |\n|---|---|\n| 1 | 2 |', at: 3 }], phase: 'idle', now: Date.now() })}\n\n`); }
  });
  const ctx = await browser.newContext({ viewport: { width: 393, height: 800 }, hasTouch: true, isMobile: true }), page = await ctx.newPage();
  try {
    await page.goto(`${srv.base}/term/chat?id=x&phone=1&lang=zh`);
    await page.waitForSelector('.tbl[data-r] > button.r:visible');
    if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}-1.png` });
    const a = await measure(page);
    assert.deepEqual([a.over, a.more, a.left, a.scroll, a.price], [false, true, false, true, 1]);
    assert.ok(a.why > 150, `最后一列够宽：${a.why}`); assert.ok(a.no < 45, `编号列不占地方：${a.no}`);
    assert.equal(await page.evaluate(() => { const b = document.querySelector('.tbl > button.r').getBoundingClientRect(); return !!document.elementFromPoint(b.left + 20, b.top + 20)?.closest('.tblin'); }), true, '提示不挡手指');
    await page.evaluate(() => { const b = document.querySelector('.tblin'); b.scrollTo({ left: b.scrollWidth, behavior: 'instant' }); });
    await page.waitForFunction(() => { const w = document.querySelector('.tbl'), b = w.querySelector('.tblin'); return !w.hasAttribute('data-r') && w.hasAttribute('data-l') && b.scrollLeft + b.clientWidth >= b.scrollWidth - 3; });
    if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}-2.png` });
    assert.equal(await page.evaluate(() => [...document.querySelectorAll('.tbl')].at(-1).matches('[data-r], [data-l]')), false);
  } finally { await ctx.close(); srv.close(); }
});

test('文档类页面：同一套', { skip: SKIP }, async () => {
  const srv = await chatPageServer();
  const page = await browser.newPage({ viewport: { width: 393, height: 800 } });
  try {
    await page.goto(`${srv.base}/raw/catbox/tabs/context/context.css`);
    await page.setContent('<!doctype html><html><head><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/raw/catbox/tabs/context/context.css"></head><body><div class="md" id="m"></div></body></html>');
    await page.evaluate(async md => { const m = await import('/raw/catbox/tabs/context/md.js'); document.getElementById('m').innerHTML = m.md(md); }, WIDE);
    await page.waitForSelector('.tbl[data-r]');
    const a = await measure(page);
    assert.deepEqual([a.over, a.scroll, a.price], [false, true, 1]);
    assert.ok(a.why > 150);
    await page.click('.tbl > button.r:visible');
    await page.waitForFunction(() => document.querySelector('.tblin').scrollLeft > 100);   // 电脑上点提示就往右滑
  } finally { await page.close(); srv.close(); }
});
