// 对话页离线时：这台设备没存过的对话不一直转圈，字照样能写；没到的图先占好位置；传着的文件百分比不压名字；取不到的附件图换成文件卡片
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chatPageServer, openBrowser } from './_browser.mjs';

const browser = await openBrowser();
const ui = { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' };
test.after(() => browser?.close());

test('离线打开没存过的对话：不盖转圈，说明还没有记录，输入框能写；连上了照常接上', ui, async () => {
  let up = false;
  const srv = await chatPageServer(async (req, res, p) => {
    if (!up && p.startsWith('/term/api/')) { req.socket.destroy(); return new Promise(() => {}); }
    if (p === '/term/api/open') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{"kind":"chat"}'); }
    if (p === '/term/api/agent/stream') { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write(`data: ${JSON.stringify({ op: 'reset', items: [{ k: 'ai', text: '接上了', at: Date.now() }], phase: 'idle', now: Date.now() })}\n\n`); return; }
  });
  const page = await browser.newPage({ viewport: { width: 390, height: 800 } });
  try {
    await page.goto(`${srv.base}/term/chat?id=never`);
    await page.waitForFunction(() => !document.getElementById('cover').hidden);
    await page.evaluate(() => postMessage({ catbox: 'offline', on: true }, '*'));
    await page.waitForFunction(() => document.getElementById('cover').hidden);
    assert.match(await page.evaluate(() => getComputedStyle(document.getElementById('log'), '::before').content), /还没有这段的记录/);
    // 再重开一次（失败后它自己会隔一会再试）也不盖回来
    await page.evaluate(() => { void join(); veil(WAIT); });
    assert.equal(await page.evaluate(() => document.getElementById('cover').hidden), true);
    await page.click('#text'); await page.keyboard.type('先记一句');
    assert.equal(await page.inputValue('#text'), '先记一句');
    up = true;
    await page.evaluate(() => postMessage({ catbox: 'offline', on: false }, '*'));
    await page.waitForFunction(() => document.getElementById('log').textContent.includes('接上了'), null, { timeout: 8000 });
    assert.equal(await page.inputValue('#text'), '先记一句', '写的字还在');
  } finally { await page.close(); srv.close(); }
});

test('没到的图占着位置，到了按原样；上传中的文件卡片百分比不压名字；取不到的附件图换成文件卡片', ui, async () => {
  let give = null, came; const asked = new Promise(r => { came = r; });
  const srv = await chatPageServer(async (req, res, p) => {
    if (p === '/term/api/open') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{"kind":"chat"}'); }
    if (p === '/term/api/agent/stream') { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write(`data: ${JSON.stringify({ op: 'reset', items: [{ k: 'ai', text: '![图](/tmp/a.png)', at: Date.now() }], phase: 'idle', now: Date.now() })}\n\n`); return; }
    if (p === '/term/api/agent/image') return new Promise(done => { give = () => { res.writeHead(200, { 'Content-Type': 'image/svg+xml' }); res.end('<svg xmlns="http://www.w3.org/2000/svg" width="40" height="30"/>'); done(); }; came(); });
  });
  const page = await browser.newPage({ viewport: { width: 390, height: 800 } });
  const box = () => page.evaluate(() => { const r = document.querySelector('#log img.pic').getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; });
  try {
    await page.goto(`${srv.base}/term/chat?id=k`);
    await page.waitForSelector('#log img.pic', { state: 'attached' });
    await asked;
    const [w, h] = await box();
    assert.ok(w >= 160 && h >= 120, `等图时占着位置：${w}×${h}`);
    give();
    await page.waitForFunction(() => document.querySelector('#log img.pic').dataset.got);
    assert.deepEqual(await box(), [42, 32], '到了按原来的大小');
    const got = await page.evaluate(() => {
      attached = [{ name: '很长的文件名字用来看会不会被压住.bin', kind: 'file', file: '', up: 19, src: new File(['x'], 'a') }]; drawPics();
      const up = document.querySelector('#pics .up').getBoundingClientRect(), name = document.querySelector('#pics .fname').getBoundingClientRect();
      return { apart: up.right <= name.left + 1, up: document.querySelector('#pics .up').textContent };
    });
    assert.deepEqual(got, { apart: true, up: '19%' });
    await page.evaluate(() => { attached = [{ name: '照片.png', kind: 'image', file: '/x/照片.png', url: 'data:image/png;base64,AAAA' }]; drawPics(); });
    await page.waitForFunction(() => !document.querySelector('#pics img') && document.querySelector('#pics .fname')?.textContent === '照片.png');
  } finally { await page.close(); srv.close(); }
});

test('排着的话：标记当场出现，轮到了当场消失；空白对话的输入框提一句能做什么，说过话就不占', ui, async () => {
  let push = null;
  const srv = await chatPageServer(async (req, res, p) => {
    if (p === '/term/api/open') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{"kind":"chat"}'); }
    if (p === '/term/api/agent/stream') { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); push = m => res.write(`data: ${JSON.stringify(m)}\n\n`); push({ op: 'reset', items: [], phase: 'idle', now: Date.now() }); return; }
  });
  const page = await browser.newPage({ viewport: { width: 390, height: 800 } });
  try {
    await page.goto(`${srv.base}/term/chat?id=q`);
    await page.waitForFunction(() => document.getElementById('text').placeholder === '想做什么，直接说');
    const item = { k: 'me', by: 'platform', text: '【执行待办】买牛奶', at: Date.now() };
    push({ op: 'put', i: 0, item });
    await page.waitForSelector('#log .row.me');
    assert.equal(await page.getAttribute('#text', 'placeholder'), '');
    push({ op: 'put', i: 0, item: { ...item, queued: true } });
    await page.waitForSelector('#log .waits');
    push({ op: 'put', i: 0, item: { ...item, startAt: Date.now() } });
    await page.waitForSelector('#log .waits', { state: 'detached' });
  } finally { await page.close(); srv.close(); }
});
