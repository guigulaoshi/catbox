// 对话页发送：长文转附件上传时再点一次发送，只发出去、不会顺手停掉 Agent；带图的没发成，放回来的图照样看得见
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chatPageServer, openBrowser } from './_browser.mjs';
import { until } from './_shell.mjs';

const browser = await openBrowser(), ui = { skip: browser ? false : '这台机器没装 Playwright' };
test.after(() => browser?.close());
const J = (res, o, code = 200) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
async function open(phase, more) {
  const srv = await chatPageServer(async (req, res, p) => {
    if (p === '/term/api/open') return J(res, { kind: 'chat' });
    if (p === '/term/api/agent/stream') { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); return void res.write(`data: ${JSON.stringify({ op: 'reset', items: [{ k: 'me', text: 'hi', at: 1 }], phase, now: Date.now() })}\n\n`); }
    await more(req, res, p);
  });
  const page = await browser.newPage(); page.on('dialog', d => void d.accept().catch(() => {}));
  await page.goto(`${srv.base}/term/chat?id=x`);
  await page.waitForFunction(() => document.getElementById('cover').hidden);
  return { page, close: async () => { await page.close(); srv.close(); } };
}

test('Agent 在跑，长文转附件上传时又点了发送：只发一次，不停 Agent', ui, async () => {
  let go; const gate = new Promise(ok => { go = ok; }), calls = [];
  const { page, close } = await open('run', async (req, res, p) => {
    if (p === '/term/api/file') { for await (const _ of req); await gate; return J(res, { file: '/tmp/a.txt', kind: 'file' }); }
    if (/agent\/(send|stop)$/.test(p)) { req.resume(); calls.push(p.split('/').at(-1)); return J(res, {}); }
  });
  try {
    await page.evaluate(() => { const t = document.getElementById('text'); t.value = '长'.repeat(120000); t.dispatchEvent(new Event('input')); });
    await page.click('#go');
    await page.waitForSelector('#pics .pic[data-wait]');
    await page.click('#go');
    go();
    await until('发出去了', () => calls.includes('send'));
    // 探针发出时，同一串里要发的停止早该到了
    await page.waitForFunction(() => !document.querySelector('#pics .pic'));
    await page.evaluate(() => fetch('/term/api/probe').then(r => r.text()));
    assert.deepEqual(calls, ['send']);
  } finally { go(); await close(); }
});

test('带图的消息没发成：放回输入框的缩略图还是那张图', ui, async () => {
  const { page, close } = await open('idle', async (req, res, p) => {
    if (p === '/term/api/file') { for await (const _ of req); return J(res, { file: '/tmp/a.png', kind: 'image' }); }
    if (p === '/term/api/agent/send') { req.resume(); return J(res, {}, 503); }
  });
  try {
    await page.setInputFiles('#filein', { name: 'a.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64') });
    await page.waitForFunction(() => document.querySelector('#pics img') && !document.querySelector('#pics [data-wait]'));
    await page.evaluate(() => { document.querySelector('#pics img').dataset.first = '1'; });
    await page.fill('#text', '看图');
    await page.click('#go');
    await page.waitForFunction(() => { const i = document.querySelector('#pics img'); return i && !i.dataset.first && i.complete; });
    assert.equal(await page.$eval('#pics img', i => i.naturalWidth), 1);
    assert.equal(await page.inputValue('#text'), '看图');
  } finally { await close(); }
});
