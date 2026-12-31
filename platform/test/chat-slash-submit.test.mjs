// 手动输入内置斜杠命令（/clear、/new、/reset）后直接点击发送按钮 #go，必须执行清空而不是当作普通消息发给 Agent
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { chatPageServer, openBrowser } from './_browser.mjs';

const browser = await openBrowser();
after(() => browser?.close());

test('输入 /clear、/new、/reset 后点击发送按钮走清空逻辑，不发给 Agent', { skip: browser ? false : '这台机器没装 Playwright' }, async () => {
  const sent = [];
  const srv = await chatPageServer(async (req, res, p) => {
    if (p === '/term/api/open') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{"kind":"chat"}'); }
    if (p === '/term/api/agent/stream') { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); return void res.write(`data: ${JSON.stringify({ op: 'reset', items: [], phase: 'idle', now: Date.now() })}\n\n`); }
    if (p === '/term/api/agent/send') { let b = ''; for await (const c of req) b += c; sent.push(JSON.parse(b).text); res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{}'); }
  });
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  try {
    await page.goto(`${srv.base}/term/chat?id=slash-test&lang=zh`);
    await page.waitForSelector('#text');
    await page.evaluate(() => {
      window.__clears = 0;
      window.addEventListener('message', e => { if (e.data?.catbox === 'clear') window.__clears++; });
    });
    for (const cmd of ['/clear', '/new', '/reset']) {
      const before = await page.evaluate(() => window.__clears);
      await page.fill('#text', cmd);
      await page.click('#go');
      await page.waitForFunction(want => window.__clears === want, before + 1);
      assert.equal(await page.inputValue('#text'), '');
    }
    assert.deepEqual(sent, [], '内置斜杠命令不得作为普通消息发给 Agent');
  } finally {
    await page.close();
    srv.close();
  }
});
