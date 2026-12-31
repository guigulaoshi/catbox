// 离线说的话不丢：连不上电脑时录好的音留着、「识别中」一直亮，连上了再转成字放进输入框；离线时发送钮暗下来
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chatPageServer, openBrowser } from './_browser.mjs';

const browser = await openBrowser();
test.after(() => browser?.close());

test('离线录音：连上了再转文字，不丢；离线时发送钮暗着', { timeout: 60000, skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  let voiceCalls = 0;
  const srv = await chatPageServer(async (req, res, p) => {
    if (p === '/api/chat/list') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ chats: [{ id: 'x', name: 'x' }] })); }
    if (p === '/term/api/open') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{"kind":"chat"}'); }
    if (p === '/term/api/agent/stream') { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write(`data: ${JSON.stringify({ op: 'reset', items: [], phase: 'idle', now: Date.now() })}\n\n`); return; }
  });
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  // 麦克风换成一路静音的真音频流，录音机用浏览器自己的；顺带记下传入的约束以便断言关闭回声消除
  await ctx.addInitScript(() => { navigator.mediaDevices.getUserMedia = async opts => { window.__gumOpts = opts; const a = new AudioContext(), o = a.createOscillator(), d = a.createMediaStreamDestination(); o.connect(d); o.start(); return d.stream; }; });
  const page = await ctx.newPage();
  page.setDefaultTimeout(8000);
  const dialogs = [];
  page.on('dialog', d => { dialogs.push(d.message()); void d.dismiss().catch(() => {}); });
  let cut = true;
  // 转文字：先当断网，连上了才回字
  await page.route('**/term/api/voice**', r => { voiceCalls++; return cut ? r.abort('internetdisconnected') : r.fulfill({ contentType: 'application/json', body: JSON.stringify({ text: '地铁里说的' }) }); });
  try {
    await page.goto(`${srv.base}/term/chat?id=x`);
    await page.waitForSelector('#mic');
    await page.evaluate(() => window.postMessage({ catbox: 'offline', on: true }, '*'));
    await page.waitForFunction(() => document.documentElement.hasAttribute('data-offline'));
    assert.ok(Number(await page.$eval('#go', e => getComputedStyle(e).opacity)) < 0.5, '离线时发送钮暗着');
    await page.click('#mic');
    await page.waitForFunction(() => document.getElementById('mic').dataset.rec === '1');
    assert.deepEqual(await page.evaluate(() => window.__gumOpts), { audio: { echoCancellation: false } }, '录音关闭回声消除，避免 Android 切入通话模式');
    // 录到够长（太短的不送去转）：隔一会儿让录音机先交出录到的（rec、recChunks 是对话页的顶层变量），攒够 200 字节再停
    await page.waitForFunction(() => { if (rec?.state === 'recording') rec.requestData(); return recChunks.reduce((n, b) => n + b.size, 0) >= 200; }, null, { polling: 100 });
    await page.click('#mic');
    await page.waitForFunction(() => document.getElementById('mic').dataset.wait === '1');
    // 转文字那次连不上，录音收进 heldVoice 留着等连上：到这一步就是不会再自己放弃了
    await page.waitForFunction(() => heldVoice);
    assert.equal(await page.$eval('#mic', e => e.dataset.wait), '1', '连不上：一直在「识别中」，录音没扔');
    assert.equal(await page.inputValue('#text'), '');
    cut = false;
    await page.evaluate(() => window.postMessage({ catbox: 'offline', on: false }, '*'));
    await page.waitForFunction(() => document.getElementById('text').value.includes('地铁里说的'), null, { timeout: 5000 });
    assert.equal(await page.$eval('#mic', e => e.dataset.wait || ''), '', '转完了麦克风放开');
    assert.equal(voiceCalls, 2, '断网那次加连上后再转一次');
    assert.deepEqual(dialogs, [], '不弹「语音识别失败」');
    assert.equal(Number(await page.$eval('#go', e => getComputedStyle(e).opacity)), 1, '连上了发送钮亮回来');
  } finally { await ctx.close(); srv.close(); }
});
