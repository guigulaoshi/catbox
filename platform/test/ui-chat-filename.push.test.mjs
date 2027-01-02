// 对话里自己贴的文件：卡片上写的是看得出来的名字——不带存的时候加的「时间-随机码-」前缀，Windows 路径（反斜杠）也只显示文件名
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chatPageServer, openBrowser } from './_browser.mjs';

const browser = await openBrowser();
test.after(() => browser?.close());

test('对话页：贴的文件卡片显示原来的名字，不露存盘前缀和整条路径', { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const items = [
    { k: 'me', text: '看看这两个\n（贴了一个文件：/home/u/uploads/play/20261218-042159-8dd8-购物清单.txt）\n（贴了一个文件：C:\\Users\\u\\CatBox\\uploads\\play\\20261218-042201-0a1f-报价单.xlsx）' },
    { k: 'ai', text: '好' },
  ];
  const srv = await chatPageServer(async (req, res, p) => {
    if (p === '/api/chat/list') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ chats: [{ id: 'k', name: '测试' }] })); }
    if (p === '/term/api/open') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{"kind":"chat"}'); }
    if (p === '/term/api/agent/stream') { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write(`data: ${JSON.stringify({ op: 'reset', items, phase: 'idle', now: Date.now() })}\n\n`); return; }
  });
  const page = await browser.newPage({ viewport: { width: 1000, height: 800 } });
  try {
    await page.goto(`${srv.base}/term/chat?id=k&lang=zh`);
    await page.waitForFunction(() => document.querySelectorAll('.thumb .fname').length === 2);
    assert.deepEqual(await page.$$eval('.thumb .fname', e => e.map(x => x.textContent)), ['购物清单.txt', '报价单.xlsx']);
    assert.deepEqual(await page.$$eval('.thumb .badge', e => e.map(x => x.textContent)), ['TXT', 'XLSX']);
  } finally { await page.close(); srv.close(); }
});

test('对话页：存盘时改过名的，刚发的、重开后的气泡和预览标题都写原名，名字当普通字显示', { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const saved = '20261218-042159-8dd8-清单-甲-终稿-.txt', file = `/home/u/uploads/play/${saved}`, orig = '清单 甲（终稿）<img src=x onerror=window.hit=1>.txt';
  const items = [{ k: 'me', text: `（贴了一个文件：${file}）`, names: { [saved]: orig }, at: 1000 }, { k: 'ai', text: '好', at: 1001 }];
  const sent = '20261218-042200-0a1f-草稿-一.txt'; let release;
  const held = new Promise(r => { release = r; });
  const srv = await chatPageServer(async (req, res, p) => {
    const json = v => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(v)); };
    if (p === '/wrap') { res.writeHead(200, { 'Content-Type': 'text/html' }); return res.end('<script>window.got=[];onmessage=e=>{if(e.data?.catbox==="popup")got.push(e.data)}</script><iframe src="/term/chat?id=k&lang=zh" style="width:900px;height:700px"></iframe>'); }
    if (p === '/api/chat/list') return json({ chats: [{ id: 'k', name: '测试' }] });
    if (p === '/term/api/open') return json({ kind: 'chat' });
    if (p === '/term/api/file') { req.resume(); return json({ file: `/home/u/uploads/play/${sent}`, name: '草稿 一.txt', kind: 'file' }); }
    if (p === '/term/api/agent/send') { await held; return json({ ok: true }); }
    if (p === '/term/api/agent/stream') { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write(`data: ${JSON.stringify({ op: 'reset', items, phase: 'idle', now: Date.now() })}\n\n`); }
  });
  const page = await browser.newPage({ viewport: { width: 1000, height: 800 } });
  try {
    await page.goto(`${srv.base}/wrap`);
    const f = page.frameLocator('iframe'), name = f.locator('.thumb .fname').first();
    await name.waitFor();
    assert.equal(await name.textContent(), orig);
    assert.equal(await f.locator('.thumb').first().evaluate(e => e.translate), false);
    await name.click();
    await page.waitForFunction(() => window.got.length);
    assert.deepEqual(await page.evaluate(() => [got[0].title, new URL(got[0].url, location.href).searchParams.get('path')]), [orig, file]);
    await f.locator('#filein').setInputFiles({ name: '草稿 一.txt', mimeType: 'text/plain', buffer: Buffer.from('x') });
    await f.locator('.pic .fname').waitFor(); await f.locator('.pic:not([data-wait])').waitFor();
    await f.locator('#go').click();
    await f.locator('.row.sending .thumb .fname').waitFor();
    assert.equal(await f.locator('.row.sending .thumb .fname').textContent(), '草稿 一.txt');
    assert.equal(await page.frames()[1].evaluate(() => window.hit), undefined);
  } finally { release(); await page.close(); srv.close(); }
});
