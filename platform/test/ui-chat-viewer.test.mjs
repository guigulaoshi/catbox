// 对话页点图片看大图：关闭按钮贴在图片自己的右上角，不在整个屏幕的角上（大屏上不好找）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chatPageServer, openBrowser } from './_browser.mjs';

const browser = await openBrowser();
test.after(() => browser?.close());

test('对话页看大图：关闭按钮在图片右上角', { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  // 400×200 的图（远小于屏幕：以前关闭按钮在屏幕右上角，离图很远）
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="200"><rect width="400" height="200" fill="#e94"/></svg>';
  const srv = await chatPageServer(async (req, res, p) => {
    if (p === '/term/api/agent/image') { res.writeHead(200, { 'Content-Type': 'image/svg+xml' }); return res.end(svg); }
    if (p === '/term/api/open') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{"kind":"chat"}'); }
    if (p === '/term/api/agent/stream') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
      res.write(`data: ${JSON.stringify({ op: 'reset', items: [{ k: 'ai', text: '对照图：\n\n![对照](/tmp/a.png)', at: Date.now() }], phase: 'idle', now: Date.now() })}\n\n`);
      return;
    }
  });
  const server = srv.server;
  const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
  try {
    await page.goto(`http://127.0.0.1:${server.address().port}/term/chat?id=demo`);
    await page.waitForSelector('img.pic');
    await page.click('img.pic');
    await page.waitForFunction(() => { const i = document.getElementById('viewer-img'); return !document.getElementById('viewer').hidden && i.complete && i.naturalWidth > 0; });
    const r = await page.evaluate(() => {
      const i = document.getElementById('viewer-img').getBoundingClientRect(), c = document.getElementById('viewer-close').getBoundingClientRect();
      return { iTop: i.top, iRight: i.right, cTop: c.top, cRight: c.right, cLeft: c.left, cBottom: c.bottom };
    });
    assert.ok(r.cRight <= r.iRight + 1 && r.cRight >= r.iRight - 24, `关闭按钮贴着图片右边（图右 ${r.iRight}，按钮右 ${r.cRight}）`);
    assert.ok(r.cTop >= r.iTop - 1 && r.cTop <= r.iTop + 24, `关闭按钮贴着图片上边（图上 ${r.iTop}，按钮上 ${r.cTop}）`);
    await page.click('#viewer-close');
    assert.equal(await page.$eval('#viewer', e => e.hidden), true, '点了就关');
  } finally {
    await page.close();
    server.closeAllConnections?.(); server.close();
  }
});

test('没传上去的图片：点它只重传，不顺带打开大图', { skip: browser ? false : '这台机器没装 Playwright' }, async () => {
  const srv = await chatPageServer(async (req, res, p) => {
    if (p === '/term/api/open') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{"kind":"chat"}'); }
    if (p === '/term/api/agent/stream') { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write(`data: ${JSON.stringify({ op: 'reset', items: [], phase: 'idle', now: Date.now() })}\n\n`); }
  });
  const page = await browser.newPage();
  let tries = 0;
  await page.route('**/term/api/file**', r => { tries++; return r.abort('failed'); });
  try {
    await page.goto(`${srv.base}/term/chat?id=x`);
    await page.setInputFiles('#filein', { name: 'a.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64') });
    await page.waitForSelector('.pic[data-bad]');
    assert.equal(await page.evaluate(() => window.catboxHolding()), true, '还没传上去：外壳别重载');
    const again = page.waitForRequest('**/term/api/file**');
    await page.click('.pic[data-bad] img');
    await again;
    await page.waitForSelector('.pic[data-bad]');
    assert.equal(tries, 2, '重传一次');
    assert.equal(await page.$eval('#viewer', e => e.hidden), true, '没打开大图');
  } finally { await page.close(); srv.close(); }
});

test('同名图片被盖成新的：点开放大看到新的、对话里那张也换上；后说的消息再贴同一个地址直接是新的；取不到时留着手上那张', { skip: browser ? false : '这台机器没装 Playwright' }, async () => {
  let width = 40, push = null, asked = 0;
  const at = Date.now() - 60e3, said = { k: 'ai', text: '![图](/tmp/a.png)', at };
  const srv = await chatPageServer(async (req, res, p) => {
    if (p === '/term/api/agent/image') { asked++; if (!width) { res.writeHead(404); return res.end(); } res.writeHead(200, { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'no-cache' }); return res.end(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="20"/>`); }
    if (p === '/term/api/open') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{"kind":"chat"}'); }
    if (p === '/term/api/agent/stream') { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); push = items => res.write(`data: ${JSON.stringify({ op: 'reset', items, phase: 'idle', now: Date.now() })}\n\n`); push([said]); }
  });
  const page = await browser.newPage();
  const wide = (sel, w) => page.waitForFunction(([s, n]) => [...document.querySelectorAll(s)].at(-1)?.naturalWidth === n, [sel, w]);
  try {
    await page.goto(`${srv.base}/term/chat?id=x`);
    await wide('img.pic', 40);
    width = 80;
    await page.click('img.pic');
    await wide('#viewer-img', 80); await wide('img.pic', 80);
    await page.click('#viewer-close');
    width = 120;
    push([said, { ...said, at: at + 30e3 }]);
    await page.waitForFunction(() => document.querySelectorAll('img.pic').length === 2);
    await wide('img.pic', 120);
    width = 0; const before = asked;
    const failed = page.waitForResponse(r => r.url().includes('agent/image') && r.status() === 404);
    await page.click('.row:last-child img.pic');
    await failed;
    assert.ok(asked > before);
    await wide('#viewer-img', 120);
  } finally { await page.close(); srv.close(); }
});

test('用户贴图同名覆盖：点开放大看到新的、对话里缩略图也换上；后发消息再贴同一路径直接是新的', { skip: browser ? false : '这台机器没装 Playwright' }, async () => {
  let width = 40, push = null;
  const at = Date.now() - 60e3, said = { k: 'me', text: '看这张\n（贴了一张图：/tmp/u.png）', at };
  const srv = await chatPageServer(async (req, res, p) => {
    if (p === '/term/api/agent/image') { res.writeHead(200, { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'no-cache' }); return res.end(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="20"/>`); }
    if (p === '/term/api/open') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{"kind":"chat"}'); }
    if (p === '/term/api/agent/stream') { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); push = items => res.write(`data: ${JSON.stringify({ op: 'reset', items, phase: 'idle', now: Date.now() })}\n\n`); push([said]); }
  });
  const page = await browser.newPage();
  const wide = (sel, w) => page.waitForFunction(([s, n]) => [...document.querySelectorAll(s)].at(-1)?.naturalWidth === n, [sel, w]);
  try {
    await page.goto(`${srv.base}/term/chat?id=x`);
    await wide('.thumb img', 40);
    assert.match(await page.getAttribute('.thumb img', 'src'), new RegExp(`&t=${at}$`));
    width = 80;
    await page.click('.thumb img');
    await wide('#viewer-img', 80); await wide('.thumb img', 80);
    await page.click('#viewer-close');
    width = 120;
    push([said, { ...said, at: at + 30e3 }]);
    await page.waitForFunction(() => document.querySelectorAll('.thumb img').length === 2);
    await wide('.thumb img', 120);
  } finally { await page.close(); srv.close(); }
});
