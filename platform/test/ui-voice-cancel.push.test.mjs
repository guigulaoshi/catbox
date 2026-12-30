// 语音转文字能取消：正在识别时一点就停、请求断掉（电脑那边跟着停），框里的字留着不自动发；没转成的录音留着能重试；录音压得小
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chatPageServer, openBrowser } from './_browser.mjs';

const browser = await openBrowser();
test.after(() => browser?.close());

test('识别中能取消；没转成的能重试；取消以后照常再录', { timeout: 60000, skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  let mode = 'hang', calls = 0, cut = 0;
  const sent = [];
  const json = (res, code, b) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(b)); };
  const srv = await chatPageServer(async (req, res, p) => {
    if (p === '/term/api/open') return json(res, 200, { kind: 'chat' });
    if (p === '/term/api/agent/stream') { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write(`data: ${JSON.stringify({ op: 'reset', items: [], phase: 'idle', now: Date.now() })}\n\n`); return; }
    if (p === '/term/api/agent/send') { sent.push(1); return json(res, 200, {}); }
    if (p !== '/term/api/voice') return;
    calls++; req.resume();
    if (mode === 'bad') return json(res, 500, { error: '语音识别失败，请重试' });
    if (mode === 'ok') return json(res, 200, { text: '后来说的' });
    await new Promise(done => res.on('close', () => { cut++; done(); }));
    res.writeHead(499); res.end();
  });
  const ctx = await browser.newContext({ viewport: { width: 320, height: 700 } });
  await ctx.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = async () => { const a = new AudioContext(), o = a.createOscillator(), d = a.createMediaStreamDestination(); o.connect(d); o.start(); return d.stream; };
    const R = MediaRecorder; window.MediaRecorder = class extends R { constructor(s, o) { super(s, o); window.recOpts = o; } };
  });
  const page = await ctx.newPage(), dialogs = [];
  page.on('dialog', d => { dialogs.push(d.message()); void d.dismiss().catch(() => {}); });
  const until = async fn => { for (let i = 0; i < 200; i++) { if (fn()) return; await page.waitForTimeout(20); } assert.fail(`等不到 ${fn}`); };
  const speak = async () => {
    await page.click('#mic');
    await page.waitForFunction(() => { if (rec?.state === 'recording') rec.requestData(); return recChunks.reduce((n, b) => n + b.size, 0) >= 200; }, null, { polling: 100 });
    await page.click('#mic');
  };
  try {
    await page.goto(`${srv.base}/term/chat?id=x&phone=1&lang=zh`);
    await page.waitForFunction(() => document.getElementById('cover').hidden);
    await page.fill('#text', '先打好的字');
    await speak();
    await page.waitForSelector('#recstop:visible');
    assert.ok(await page.evaluate(() => window.recOpts.audioBitsPerSecond <= 16000), '录得小');
    await until(() => calls === 1);
    assert.ok(await page.evaluate(() => [...document.querySelectorAll('.say button')].filter(b => b.offsetWidth).every(b => b.getBoundingClientRect().right <= innerWidth)), '窄手机上按钮不出屏');
    if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
    await page.click('#go');   // 说了要连着发：取消以后也不许自己发出去
    await page.click('#recstop');
    await page.waitForSelector('#recbusy', { state: 'hidden' });
    await until(() => cut === 1);
    assert.equal(await page.inputValue('#text'), '先打好的字');
    assert.deepEqual([sent.length, dialogs.length, await page.$eval('#mic', e => e.dataset.wait || '')], [0, 0, '']);

    mode = 'bad'; await speak();
    await page.waitForSelector('#recretry:visible');
    assert.equal(await page.textContent('#recsay'), '没转成');
    assert.equal(dialogs.length, 1);
    // 没转成时先打字发出去：录音还在，重试出来的字接进清空后的框
    await page.click('#go');
    await until(() => sent.length === 1);
    assert.equal(await page.inputValue('#text'), '');
    assert.equal(await page.isVisible('#recretry'), true);
    await page.fill('#text', '接着打');
    mode = 'ok'; await page.click('#recretry');
    await page.waitForSelector('#recbusy', { state: 'hidden' });
    assert.equal(await page.inputValue('#text'), '接着打后来说的');
    assert.equal(sent.length, 1);
  } finally { await ctx.close(); srv.close(); }
});

test('麦克风打不开：再试一次；还不行说原因，绝不换成手机系统的语音输入', { timeout: 60000, skip: browser ? false : '这台机器没装 Playwright' }, async () => {
  const srv = await chatPageServer(async (req, res, p) => {
    if (p === '/term/api/open') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{"kind":"chat"}'); }
    if (p === '/term/api/agent/stream') { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write(`data: ${JSON.stringify({ op: 'reset', items: [], phase: 'idle', now: Date.now() })}\n\n`); }
  });
  const page = await browser.newPage(), dialogs = [];
  page.on('dialog', d => { dialogs.push(d.message()); void d.dismiss().catch(() => {}); });
  await page.addInitScript(() => {
    window.asked = 0; window.native = []; window.fail = 'NotReadableError';
    navigator.mediaDevices.getUserMedia = async () => { asked++; if (fail === 'once' && asked > 1) { const a = new AudioContext(); return a.createMediaStreamDestination().stream; } throw new DOMException('x', fail === 'once' ? 'AbortError' : fail); };
    window.CatboxAndroid = { callSync: m => { native.push(m); return '{"ok":true}'; } }; window.__catboxKey = 'k';
  });
  try {
    await page.goto(`${srv.base}/term/chat?id=x&lang=zh`);
    await page.waitForFunction(() => document.getElementById('cover').hidden);
    for (const [fail, asked, say] of [['NotReadableError', 2, /打不开/], ['NotAllowedError', 1, /没有麦克风权限/]]) {
      await page.evaluate(f => { asked = 0; fail = f; }, fail);
      await page.click('#mic');
      for (let i = 0; i < 200 && !dialogs.length; i++) await page.waitForTimeout(20);
      assert.match(dialogs.pop(), say);
      assert.equal(await page.evaluate(() => asked), asked);
    }
    // App 里：系统没给的说去哪开；当场给了的接着录
    await page.evaluate(() => { fail = 'NotAllowedError'; window.catboxMic = async () => false; });
    await page.click('#mic');
    for (let i = 0; i < 200 && !dialogs.length; i++) await page.waitForTimeout(20);
    assert.match(dialogs.pop(), /手机没允许[\s\S]*麦克风/);
    await page.evaluate(() => { window.catboxMic = async () => { fail = 'once'; asked = 1; return true; }; });
    await page.click('#mic');
    await page.waitForFunction(() => document.getElementById('mic').dataset.rec === '1');
    await page.evaluate(() => { stopRec(); rec = null; });
    await page.waitForFunction(() => !document.getElementById('mic').dataset.rec);
    await page.evaluate(() => { asked = 0; fail = 'once'; });
    await page.click('#mic');
    await page.waitForFunction(() => document.getElementById('mic').dataset.rec === '1');
    assert.deepEqual(await page.evaluate(() => native.filter(m => /speech/.test(m))), []);
  } finally { await page.close(); srv.close(); }
});

test('320px/390px 手机语音转写与失败态：收起左侧模型条与附件钮，#recbusy 不压盖、不溢出且取消后恢复', { timeout: 60000, skip: browser ? false : '这台机器没装 Playwright' }, async () => {
  const srv = await chatPageServer(async (req, res, p) => {
    if (p === '/term/api/open') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{"kind":"chat"}'); }
    if (p === '/term/api/agent/stream') { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write(`data: ${JSON.stringify({ op: 'reset', items: [], phase: 'idle', now: Date.now() })}\n\n`); }
  });
  try {
    for (const [width, lang] of [[320, 'zh'], [320, 'en'], [390, 'zh'], [390, 'en']]) {
      const page = await browser.newPage({ viewport: { width, height: 700 } });
      try {
        await page.goto(`${srv.base}/term/chat?id=x&phone=1&lang=${lang}`);
        await page.waitForFunction(() => document.getElementById('cover').hidden);
        await page.evaluate(() => window.postMessage({
          catbox: 'tune',
          agent: 'claude',
          model: 'claude-opus-4-6',
          effort: 'high',
          models: [{ agent: 'claude', model: 'claude-opus-4-6', name: 'Claude Opus 4.6', group: 'Claude', efforts: ['high'] }],
        }, '*'));
        await page.waitForSelector('#mmodel:visible');
        await page.waitForSelector('#addfile:visible');

        for (const failed of [false, true]) {
          await page.evaluate(f => voiceBusy(true, f), failed);
          await page.waitForSelector('#recbusy:visible');
          const check = await page.evaluate(() => {
            const box = document.querySelector('.say .toolsbar').getBoundingClientRect();
            const mmodel = document.getElementById('mmodel').getBoundingClientRect();
            const addfile = document.getElementById('addfile').getBoundingClientRect();
            const visible = ['#recbusy', '#recretry', '#recstop', '#mic', '#go']
              .map(s => [s, document.querySelector(s)])
              .filter(([, el]) => el && el.offsetWidth > 0)
              .map(([s, el]) => ({ s, r: el.getBoundingClientRect() }));
            const btns = visible.filter(x => x.s !== '#recbusy');
            const overlaps = [];
            for (let i = 0; i < btns.length; i++) {
              for (let j = i + 1; j < btns.length; j++) {
                if (btns[i].r.right > btns[j].r.left + 0.5 && btns[j].r.right > btns[i].r.left + 0.5) overlaps.push([btns[i].s, btns[j].s]);
              }
            }
            const outOfBounds = visible.filter(x => x.r.left < box.left - 0.5 || x.r.right > innerWidth + 0.5).map(x => x.s);
            return { mmodelW: mmodel.width, addfileW: addfile.width, overlaps, outOfBounds };
          });
          assert.equal(check.mmodelW, 0, `${width}px ${lang} failed=${failed}: #mmodel 应收起`);
          assert.equal(check.addfileW, 0, `${width}px ${lang} failed=${failed}: #addfile 应收起`);
          assert.deepEqual(check.overlaps, [], `${width}px ${lang} failed=${failed}: 右侧控件不应重叠`);
          assert.deepEqual(check.outOfBounds, [], `${width}px ${lang} failed=${failed}: 右侧控件不应溢出`);
        }

        await page.evaluate(() => voiceBusy(false));
        await page.waitForSelector('#mmodel:visible');
        await page.waitForSelector('#addfile:visible');
      } finally { await page.close(); }
    }
  } finally { srv.close(); }
});

test('电脑上没装语音识别：录音留着、弹安装页；装好了自己接着转，字进输入框', { timeout: 60000, skip: browser ? false : '这台机器没装 Playwright' }, async () => {
  let installed = false, calls = 0;
  const json = (res, code, b) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(b)); };
  const srv = await chatPageServer(async (req, res, p) => {
    if (p === '/term/api/open') return json(res, 200, { kind: 'chat' });
    if (p === '/term/api/agent/stream') { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write(`data: ${JSON.stringify({ op: 'reset', items: [], phase: 'idle', now: Date.now() })}\n\n`); return; }
    if (p !== '/term/api/voice') return;
    calls++; req.resume();
    return installed ? json(res, 200, { text: '刚才说的' }) : json(res, 500, { error: '电脑上还没装语音识别', need: ['whisper-ggml', 'ffmpeg'] });
  });
  const ctx = await browser.newContext({ viewport: { width: 320, height: 700 } });
  await ctx.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = async () => { const a = new AudioContext(), o = a.createOscillator(), d = a.createMediaStreamDestination(); o.connect(d); o.start(); return d.stream; };
    window.opened = []; window.open = u => { opened.push(u); return null; };   // 单独打开时没有外壳，安装页走新窗口
  });
  const page = await ctx.newPage(), dialogs = [], asked = [];
  page.on('dialog', d => { dialogs.push(d.message()); void d.dismiss().catch(() => {}); });
  await page.route('**/api/tools/missing*', r => { asked.push(new URL(r.request().url()).searchParams.get('tools')); return r.fulfill({ json: { missing: installed ? [] : [{ id: 'whisper-ggml' }] } }); });
  try {
    await page.goto(`${srv.base}/term/chat?id=x&phone=1&lang=en`);
    await page.waitForFunction(() => document.getElementById('cover').hidden);
    await page.click('#mic');
    await page.waitForFunction(() => { if (rec?.state === 'recording') rec.requestData(); return recChunks.reduce((n, b) => n + b.size, 0) >= 200; }, null, { polling: 100 });
    await page.click('#mic');
    await page.waitForFunction(() => opened.length === 1);
    assert.match(await page.evaluate(() => opened[0]), /tabs\/need\/index\.html\?tools=whisper-ggml%2Cffmpeg/);
    assert.deepEqual(dialogs, [], '不只弹一句报错');
    assert.equal(await page.textContent('#recretry'), 'Install');
    assert.equal(await page.textContent('#recsay'), 'Speech not installed');
    assert.ok(await page.evaluate(() => [...document.querySelectorAll('.say button')].filter(b => b.offsetWidth).every(b => b.getBoundingClientRect().right <= innerWidth)), '窄手机上按钮不出屏');
    await page.click('#recretry');
    await page.waitForFunction(() => opened.length === 2);
    installed = true;
    await page.evaluate(() => new BroadcastChannel('catbox-events').postMessage({ topic: 'tools' }));
    await page.waitForFunction(() => document.getElementById('text').value.includes('刚才说的'));
    await page.waitForSelector('#recbusy', { state: 'hidden' });
    assert.equal(asked.at(-1), 'whisper-ggml,ffmpeg'); assert.equal(calls, 2, '同一段录音接着转，不用再说一遍');
  } finally { await ctx.close(); srv.close(); }
});
