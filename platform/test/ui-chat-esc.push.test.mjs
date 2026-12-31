// 对话页的 Esc：Agent 在干活时按 Esc 打断；但先关上面盖着的（看大图），输入法选字时按的 Esc 不打断
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chatPageServer, openBrowser } from './_browser.mjs';

const browser = await openBrowser();
test.after(() => browser?.close());

test('Agent 在干活：看大图时按 Esc 只关大图；输入法选字时的 Esc 不打断；平常按 Esc 才打断', { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  let stops = 0;
  const srv = await chatPageServer(async (req, res, p) => {
    const json = b => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(b)); };
    if (p === '/api/chat/list') return json({ chats: [{ id: 'x', name: 'x' }] });
    if (p === '/term/api/open') return json({ kind: 'chat' });
    if (p === '/term/api/agent/image') { res.writeHead(200, { 'Content-Type': 'image/png' }); return res.end(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64')); }
    if (p === '/term/api/agent/stop') { stops++; return json({ phase: 'run' }); }
    if (p === '/term/api/agent/stream') { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write(`data: ${JSON.stringify({ op: 'reset', items: [{ k: 'ai', at: Date.now(), text: `看图：\n\n![图](/tmp/截图.png)` }], phase: 'run', now: Date.now() })}\n\n`); return; }
  });
  const page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
  // 页面发出的「打断」按发出的先后记下：前两次 Esc 要是误发了打断，会排在最后那次真打断前面
  const sent = [];
  page.on('request', r => { if (r.url().includes('/term/api/agent/stop')) sent.push(r.url()); });
  try {
    await page.goto(`${srv.base}/term/chat?id=x`);
    await page.waitForSelector('.ai img.pic');
    // 看大图
    await page.click('.ai img.pic');
    await page.waitForSelector('#viewer:not([hidden])');
    await page.keyboard.press('Escape');
    await page.waitForSelector('#viewer', { state: 'hidden' });
    // 输入法选字时按 Esc（取消候选）
    await page.focus('#text');
    await page.evaluate(() => {
      const t = document.getElementById('text');
      t.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
      t.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 229, isComposing: true, bubbles: true }));
    });
    await page.evaluate(() => document.getElementById('text').dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '' })));
    // 平常按 Esc：打断。等到服务回了话（浏览器那边也记下了）再数，不只看服务收没收到
    const answered = page.waitForResponse(/agent\/stop/);
    await page.keyboard.press('Escape');
    await answered;
    assert.equal(stops, 1, '平常按 Esc 打断');
    assert.equal(sent.length, 1, '看大图时、输入法选字时按的 Esc 都没发打断，只有最后这次');
  } finally { await page.close(); srv.close(); }
});

test('发送钮连点两下：第二下不打断刚发的这句；过一会儿再点才停', { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const srv = await chatPageServer(async (req, res, p) => {
    const json = b => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(b)); };
    if (p === '/api/chat/list') return json({ chats: [{ id: 'x', name: 'x' }] });
    if (p === '/term/api/open') return json({ kind: 'chat' });
    if (p === '/term/api/agent/send' || p === '/term/api/agent/stop') return json({ phase: 'run' });
    if (p === '/term/api/agent/stream') { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write(`data: ${JSON.stringify({ op: 'reset', items: [], phase: 'run', now: Date.now() })}\n\n`); return; }
  });
  const page = await browser.newPage({ viewport: { width: 390, height: 700 } });
  const sent = [];
  page.on('request', r => { const m = r.url().match(/\/term\/api\/agent\/(send|stop)/); if (m) sent.push(m[1]); });
  try {
    await page.goto(`${srv.base}/term/chat?id=x`);
    await page.waitForSelector('#go.stop, #go[aria-label="停止"]');
    await page.evaluate(() => { let t = Date.now(); Date.now = () => t; window.passTime = ms => { t += ms; }; });   // 页面的钟由测试拨：机器再慢，两下也算连点
    await page.fill('#text', '说一句');
    await page.click('#go');
    await page.click('#go');
    // 过了连点的时间再点一次（拨快页面的钟，不干等）
    await page.evaluate(() => window.passTime(2000));
    const stopped = page.waitForRequest(/agent\/stop/);
    await page.click('#go');
    await stopped;
    assert.deepEqual(sent, ['send', 'stop']);
  } finally { await page.close(); srv.close(); }
});

test('手机上模型弹层点「确认」连点两下：落到发送钮的第二下不发框里的话', { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const srv = await chatPageServer(async (req, res, p) => {
    const json = b => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(b)); };
    if (p === '/api/chat/list') return json({ chats: [{ id: 'x', name: 'x' }] });
    if (p === '/term/api/open') return json({ kind: 'chat' });
    if (p === '/term/api/agent/send') return json({ phase: 'run' });
    if (p === '/term/api/agent/stream') { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write(`data: ${JSON.stringify({ op: 'reset', items: [], phase: 'idle', now: Date.now() })}\n\n`); return; }
  });
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  const sent = [];
  page.on('request', r => { if (r.url().includes('/term/api/agent/send')) sent.push(r.url()); });
  try {
    await page.goto(`${srv.base}/term/chat?id=x&phone=1`);
    await page.waitForSelector('#text');
    await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', { source: window.parent, data: { catbox: 'tune', agent: 'claude', model: 'opus', effort: 'medium', tunes: {},
      models: [{ agent: 'claude', model: 'opus', name: 'Opus', group: 'Claude', efforts: ['medium'] }] } })));
    await page.evaluate(() => { let t = Date.now(); Date.now = () => t; window.passTime = ms => { t += ms; }; });   // 页面的钟由测试拨：机器再慢，两下也算连点
    await page.fill('#text', '还没写完');
    await page.click('#mmodel');
    await page.click('#popback', { position: { x: 20, y: 20 } });
    await page.click('#go');
    assert.equal(sent.length, 0, '弹层刚关，这一下不发');
    await page.evaluate(() => window.passTime(2000));
    const out = page.waitForRequest(/agent\/send/);
    await page.click('#go');
    await out;
  } finally { await context.close(); srv.close(); }
});
