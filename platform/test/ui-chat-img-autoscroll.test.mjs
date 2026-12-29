// 回复末尾图片异步加载撑高内容：贴底跟随时自动补滚到底部，往上翻看历史时不抢夺滚动位置
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chatPageServer, openBrowser } from './_browser.mjs';

const browser = await openBrowser();
test.after(() => browser?.close());

const SVG_PIC = '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="360"><rect width="400" height="360" fill="#3b82f6"/></svg>';

test('对话页图片异步加载：贴底跟随时补滚到底，翻历史时不强行滚底', { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const baseAt = Date.now() - 60_000;
  const initItems = Array.from({ length: 16 }, (_, i) => ({
    k: i % 2 ? 'ai' : 'me',
    text: `历史消息第 ${i + 1} 条，用来撑出足够高的滚动区域便于测试贴底与上翻。`,
    at: baseAt + i * 1000,
  }));
  let sse = null;
  const pendingImgs = new Map();   // name -> { res, done }
  const imgWaiters = new Map();    // name -> resolve
  const waitImgReq = (name, ms = 8000) => new Promise((resolve, reject) => {
    if (pendingImgs.has(name)) return resolve();
    const t = setTimeout(() => { imgWaiters.delete(name); reject(new Error(`超时未收到图片请求：${name}`)); }, ms);
    imgWaiters.set(name, () => { clearTimeout(t); resolve(); });
  });
  const releaseImg = name => {
    const entry = pendingImgs.get(name);
    assert.ok(entry, `图片请求尚未到达：${name}`);
    pendingImgs.delete(name);
    entry.res.writeHead(200, { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'no-store' });
    entry.res.end(SVG_PIC);
    entry.done();
  };

  const srv = await chatPageServer(async (req, res, p) => {
    if (p === '/api/chat/list') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ chats: [{ id: 'k', name: '测试' }] })); }
    if (p === '/term/api/open') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{"kind":"chat"}'); }
    if (p === '/term/api/agent/stream') {
      sse = res;
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(`data: ${JSON.stringify({ op: 'reset', items: initItems, from: 0, phase: 'idle', now: Date.now() })}\n\n`);
      return;
    }
    if (p === '/term/api/agent/image') {
      const file = new URL(req.url, 'http://x').searchParams.get('path') || '';
      const name = file.split('/').pop() || file;
      return new Promise(done => {
        pendingImgs.set(name, { res, done });
        imgWaiters.get(name)?.();
        imgWaiters.delete(name);
      });
    }
  });

  const page = await browser.newPage({ viewport: { width: 800, height: 520 } });
  const frames = () => page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  try {
    await page.goto(`${srv.base}/term/chat?id=k`);
    await page.waitForFunction(() => document.querySelectorAll('#log .row').length === 16);
    await frames();

    // 确认初始有滚动条且处于贴底状态
    const initScroll = await page.$eval('#log', log => ({
      top: log.scrollTop,
      gap: log.scrollHeight - log.scrollTop - log.clientHeight,
      scrollable: log.scrollHeight > log.clientHeight + 100,
    }));
    assert.ok(initScroll.scrollable, '初始对话应有足够高度可滚动');
    assert.ok(initScroll.gap <= 2, `初始应贴底，实际距底 ${initScroll.gap}px`);

    // 场景 1：贴底跟随时，新回复带图片异步加载撑高内容 -> 自动补滚到底部
    sse.write(`data: ${JSON.stringify({
      op: 'put',
      i: 16,
      item: { k: 'ai', text: '这是刚生成的图片：\n\n![pic1](/tmp/chart-1.png)', at: Date.now() },
    })}\n\n`);
    await page.waitForFunction(() => document.querySelectorAll('#log img.pic').length === 1);
    await waitImgReq('chart-1.png');
    await frames();
    const hBefore = await page.$eval('#log', log => log.scrollHeight);

    releaseImg('chart-1.png');
    await page.waitForFunction(() => {
      const img = document.querySelector('#log img.pic');
      return !!img && img.complete && img.naturalHeight > 0;
    });
    await frames();

    const afterFollow = await page.$eval('#log', log => {
      const img = log.querySelector('img.pic');
      const lr = log.getBoundingClientRect();
      const ir = img.getBoundingClientRect();
      return {
        scrollHeight: log.scrollHeight,
        gap: log.scrollHeight - log.scrollTop - log.clientHeight,
        imgVisibleBottom: ir.bottom <= lr.bottom + 2,
      };
    });
    assert.ok(afterFollow.scrollHeight > hBefore + 100, `图片加载应撑高内容（${hBefore} -> ${afterFollow.scrollHeight}）`);
    assert.ok(afterFollow.gap <= 2, `贴底跟随时图片加载完应自动补滚到底部，实际距底 ${afterFollow.gap}px`);
    assert.ok(afterFollow.imgVisibleBottom, '图片底部应完整露出在可视区内');

    // 场景 2：用户向上翻看历史（未贴底）-> 图片异步加载完成绝不强行拉回底部
    await page.$eval('#log', log => new Promise(resolve => {
      log.addEventListener('scroll', () => resolve(), { once: true });
      log.scrollTop = 100;
    }));
    await frames();

    sse.write(`data: ${JSON.stringify({
      op: 'put',
      i: 17,
      item: { k: 'ai', text: '第二张图片：\n\n![pic2](/tmp/chart-2.png)', at: Date.now() + 1000 },
    })}\n\n`);
    await page.waitForFunction(() => document.querySelectorAll('#log img.pic').length === 2);
    // 图 2 在视口下方，带 loading="lazy" 时浏览器会延迟请求；改为 eager 触发异步加载以验证不抢滚动位置
    await page.evaluate(() => {
      const imgs = document.querySelectorAll('#log img.pic');
      imgs[1].loading = 'eager';
    });
    await waitImgReq('chart-2.png');
    releaseImg('chart-2.png');
    await page.waitForFunction(() => {
      const imgs = document.querySelectorAll('#log img.pic');
      return imgs.length === 2 && imgs[1].complete && imgs[1].naturalHeight > 0;
    });
    await frames();

    const afterHistory = await page.$eval('#log', log => ({
      top: log.scrollTop,
      gap: log.scrollHeight - log.scrollTop - log.clientHeight,
    }));
    assert.ok(Math.abs(afterHistory.top - 100) <= 2, `向上翻历史时图片加载不应抢夺滚动位置（期望 ~100，实际 ${afterHistory.top}）`);
    assert.ok(afterHistory.gap > 200, '向上翻历史时不应被拉回底部');
  } finally {
    for (const { res, done } of pendingImgs.values()) { try { res.end(); } catch {} done(); }
    pendingImgs.clear();
    await page.close();
    srv.close();
  }
});
