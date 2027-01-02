// 上一段还在识别时随时能再录，识别好了按先后接进框里；快捷键 ⌘ / Ctrl 按住说话、松开停，单按开录、再按停，跟别的键连按不算
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chatPageServer, openBrowser } from './_browser.mjs';
import { until } from './_until.mjs';

const browser = await openBrowser();
test.after(() => browser?.close());
const skip = browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）';
const UA = { Meta: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/140.0.0.0 Safari/537.36', Control: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/140.0.0.0 Safari/537.36' };

for (const [key, userAgent] of Object.entries(UA)) test(`识别没好也能接着录；单按 ${key} 开录和停`, { timeout: 60000, skip }, async () => {
  const held = [], json = (res, b) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(b)); };
  const srv = await chatPageServer(async (req, res, p) => {
    if (p === '/term/api/open') return json(res, { kind: 'chat' });
    if (p === '/term/api/agent/stream') { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write(`data: ${JSON.stringify({ op: 'reset', items: [], phase: 'idle', now: Date.now() })}\n\n`); return; }
    if (p !== '/term/api/voice') return;
    req.resume();
    if (req.headers['x-voice-partial']) return json(res, { text: '', skip: 'none' });
    await new Promise(go => held.push(text => { json(res, { text }); go(); }));
  });
  const ctx = await browser.newContext({ userAgent });
  await ctx.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = async () => { const a = new AudioContext(), o = a.createOscillator(), d = a.createMediaStreamDestination(); o.connect(d); o.start(); return d.stream; };
  });
  const page = await ctx.newPage();
  const on = () => page.waitForFunction(() => document.getElementById('mic').dataset.rec === '1');
  const off = () => page.waitForFunction(() => !document.getElementById('mic').dataset.rec);
  const heard = () => page.waitForFunction(() => { if (rec?.state === 'recording') rec.requestData(); return recChunks.reduce((n, b) => n + b.size, 0) >= 200; }, null, { polling: 100 });
  try {
    await page.goto(`${srv.base}/term/chat?id=x&lang=zh`);
    await page.waitForFunction(() => document.getElementById('cover').hidden);
    await page.focus('#text');
    assert.match(await page.getAttribute('#mic', 'title'), key === 'Meta' ? /⌘/ : /Ctrl/);

    // 连按别的键、按着点鼠标：不算
    await page.keyboard.press(`${key}+b`);
    await page.keyboard.down(key); await page.mouse.click(5, 5); await page.keyboard.up(key);
    await page.keyboard.press('Shift');
    assert.equal(await page.evaluate(() => micStarting || !!rec), false);

    await page.keyboard.press(key); await on(); await heard();
    await page.keyboard.press(key); await off();
    await until(() => held.length === 1, '第一段送去识别');
    assert.notEqual(await page.$eval('#mic', e => getComputedStyle(e).cursor), 'progress');

    // 按住说话、松开停；按住又去按别的键，这一截不要
    await page.keyboard.down(key); await on(); await heard(); await page.keyboard.up(key); await off();
    await page.keyboard.down(key); await on(); await page.keyboard.press('b'); await off(); await page.keyboard.up(key);
    // 麦克风还没开好就松手：不留着录
    await page.evaluate(() => { const m = navigator.mediaDevices, get = m.getUserMedia; m.getUserMedia = async a => { await new Promise(r => { window.letMic = r; }); m.getUserMedia = get; return window.lateMic = await get(a); }; });
    await page.keyboard.down(key); await page.waitForFunction(() => window.letMic); await page.keyboard.up(key);
    await page.evaluate(() => letMic());
    await page.waitForFunction(() => window.lateMic && !micStarting && lateMic.getTracks().every(t => t.readyState === 'ended'));
    assert.deepEqual(await page.evaluate(() => [rec?.state === 'recording', voiceQ.length]), [false, 2], '只多了按住说的那一段');

    // 第一段没回来：照样能录
    await page.click('#mic'); await on(); await heard();
    held[0]('第一段。');
    await page.waitForFunction(() => document.getElementById('text').value.includes('第一段'));
    assert.equal(await page.$eval('#mic', e => e.dataset.rec), '1', '前一段出字不打断正在录的');
    await page.click('#mic'); await off();
    await until(() => held.length === 2, '按住说的那段送去识别'); held[1]('按住说的。');
    await until(() => held.length === 3, '第二段送去识别');

    // 两段都排着，点发送：等字齐了一起发，这时不再开录
    await page.click('#mic'); await on(); await heard(); await page.click('#mic'); await off();
    await page.evaluate(() => { sendAfterRec = true; setPhase(phase); });
    await page.click('#mic');
    assert.equal(await page.evaluate(() => micStarting || !!document.getElementById('mic').dataset.rec), false);
    await page.evaluate(() => { sendAfterRec = false; });
    held[2]('第二段。');
    await until(() => held.length === 4, '第三段接着送');
    held[3]('第三段。');
    await page.waitForSelector('#recbusy', { state: 'hidden' });
    assert.equal(await page.inputValue('#text'), '第一段。按住说的。第二段。第三段。');
  } finally { await ctx.close(); srv.close(); }
});

test('焦点在外壳上按快捷键：外壳和对话页引同一份脚本，交给正开着的对话', async () => {
  const { readFile } = await import('node:fs/promises');
  const read = f => readFile(new URL(`../${f}`, import.meta.url), 'utf8');
  for (const f of ['web/shell.html', 'lib/agent/chat.html']) assert.match(await read(f), /src="\/raw\/catbox\/web\/mic-key\.js"/, f);
  assert.match(await read('web/shell.js'), /catboxMicKey\?\.on\([\s\S]{0,120}catboxMicAct/);
});
