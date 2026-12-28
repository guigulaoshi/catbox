// 边说边出字：录着就把认出来的写进输入框、存进草稿，更准的换掉前面的；停顿处切段定稿；中途断网、改字、打字都不丢已经出来的字
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chatPageServer, openBrowser } from './_browser.mjs';

const browser = await openBrowser(), skip = browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）';
test.after(() => browser?.close());

// reply(先认一遍吗, 第几次)：回要出的字；给 null 就回「不会先认」，给 false 就断开
async function desk(reply, { phone = false } = {}) {
  const seen = { live: 0, final: 0 }, sent = [];
  const json = (res, code, b) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(b)); };
  const srv = await chatPageServer(async (req, res, p) => {
    if (p === '/term/api/open') return json(res, 200, { kind: 'chat' });
    if (p === '/term/api/agent/stream') { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write(`data: ${JSON.stringify({ op: 'reset', items: [], phase: 'idle', now: Date.now() })}\n\n`); return; }
    if (p === '/term/api/agent/send') { let b = ''; for await (const c of req) b += c; sent.push(JSON.parse(b).text); return json(res, 200, {}); }
    if (p !== '/term/api/voice') return;
    const live = !!req.headers['x-voice-partial'];
    for await (const c of req) void c;
    const said = reply(live, ++seen[live ? 'live' : 'final']);
    if (said === false) { req.socket.destroy(); return; }
    return json(res, 200, said === null ? { skip: 'none' } : { text: said });
  });
  const ctx = await browser.newContext({ viewport: { width: 390, height: 800 } });
  // 麦克风换成能开关声音的真音频流：gain 归零就是停顿
  await ctx.addInitScript(() => { navigator.mediaDevices.getUserMedia = async () => { const a = new AudioContext(), o = a.createOscillator(), g = window.voiceGain = a.createGain(), d = a.createMediaStreamDestination(); o.connect(g); g.connect(d); o.start(); return d.stream; }; });
  const page = await ctx.newPage(), dialogs = [];
  page.setDefaultTimeout(15000);
  page.on('dialog', d => { dialogs.push(d.message()); void d.dismiss().catch(() => {}); });
  const open = async () => { await page.goto(`${srv.base}/term/chat?id=x&lang=zh${phone ? '&phone=1' : ''}`); await page.waitForFunction(() => document.getElementById('cover').hidden); };
  await open();
  return { page, seen, sent, dialogs, open, box: () => page.inputValue('#text'), has: t => page.waitForFunction(x => document.getElementById('text').value === x, t), close: async () => { await ctx.close(); srv.close(); } };
}

test('录着就出字：先认的写进框、存进草稿，页面没了也还在；更准的换掉它；说完按发送带上全部', { timeout: 60000, skip }, async () => {
  const d = await desk((live, n) => (live ? (n === 1 ? '今天下语。' : '今天下雨了') : '今天下雨了，带伞。'));
  try {
    await d.page.fill('#text', '备注：');
    await d.page.click('#mic');
    await d.has('备注：今天下语');
    assert.equal(await d.page.$eval('#mic', e => e.dataset.rec), '1', '还在录');
    await d.has('备注：今天下雨了');
    assert.match(await d.page.evaluate(() => localStorage.getItem('catbox-draft:x')), /今天下雨了/, '出来的字当场存进草稿');
    await d.page.click('#go');
    await d.page.waitForFunction(() => document.getElementById('text').value === '');
    assert.deepEqual([d.sent, d.dialogs], [['备注：今天下雨了，带伞。'], []]);
    // 录到一半页面没了：前面说的还在框里
    await d.page.click('#mic');
    await d.has('今天下雨了');
    await d.open();
    assert.equal(await d.box(), '今天下雨了');
  } finally { await d.close(); }
});

test('停顿处切段：前一段定稿、录音不断；说着说着断网，前面的字留着，剩下的连上了接着转，顺序不乱', { timeout: 60000, skip }, async () => {
  let cut = false;
  const d = await desk((live, n) => (cut ? false : live ? '半句' : `第${n}段。`));
  try {
    await d.page.click('#mic');
    await d.has('半句');
    await d.page.evaluate(() => { liveSeg.t0 -= 4000; voiceGain.gain.value = 0; });
    await d.has('第1段。');
    assert.equal(await d.page.$eval('#mic', e => e.dataset.rec), '1', '切段以后还在录');
    cut = true;
    await d.page.evaluate(() => { voiceGain.gain.value = 1; });
    await d.page.waitForFunction(() => liveSeg.heard && recChunks.length > 1);
    await d.page.evaluate(() => cutSeg());
    await d.page.waitForFunction(() => heldVoice && recChunks.length > 1);
    await d.page.click('#mic');
    await d.page.waitForSelector('#recstop:visible');
    assert.equal(await d.box(), '第1段。');
    cut = false;
    await d.page.evaluate(() => retryVoice());
    await d.page.waitForFunction(() => !document.getElementById('mic').dataset.wait);
    assert.match(await d.box(), /^第1段。第\d段。第\d段。$/);
    assert.deepEqual(d.dialogs, []);
  } finally { await d.close(); }
});

test('边说边改：改别处位置跟着挪；改了正在写的那截就不再盖掉，后面说的接着补；取消只丢没转的', { timeout: 60000, skip }, async () => {
  let live = '一二三四', done = '一二三四五六', cut = false;
  const d = await desk(l => (cut ? false : l ? live : done));
  const type = v => d.page.evaluate(x => { const t = document.getElementById('text'); t.value = x; t.dispatchEvent(new Event('input')); }, v);
  try {
    await d.page.fill('#text', '头');
    await d.page.click('#mic');
    await d.has('头一二三四');
    await type('开头一二三四');
    live = '一二三四五';
    await d.has('开头一二三四五');
    await type('开头一贰三四五');   // 改到正在写的这截：从这里另起一段
    live = '七';
    await d.has('开头一贰三四五六七');
    done = '七八';
    await d.page.click('#mic');
    await d.has('开头一贰三四五六七八');
    // 取消只丢没转的：再录一段但定稿断网挂起，点取消后前面已经出来的字留着且不自动发送
    cut = true;
    await d.page.click('#mic');
    await d.page.waitForFunction(() => recChunks.length > 1);
    await d.page.click('#mic');
    await d.page.waitForSelector('#recstop:visible');
    await d.page.click('#recstop');
    await d.page.waitForFunction(() => document.getElementById('recbusy').hidden && !document.getElementById('mic').dataset.wait);
    assert.equal(await d.box(), '开头一贰三四五六七八');
    assert.deepEqual([d.sent, d.dialogs], [[], []]);
  } finally { await d.close(); }
});

test('电脑上只有慢的那种识别：不边说边认，一段说完照样出字', { timeout: 60000, skip }, async () => {
  const d = await desk(l => (l ? null : '说完的'), { phone: true });
  try {
    await d.page.click('#mic');
    await d.page.waitForFunction(() => !liveOn && recChunks.length > 3);
    assert.equal(d.seen.live, 1, '问过一次就不再问');
    assert.equal(await d.box(), '');
    await d.page.click('#mic');
    await d.has('说完的');
  } finally { await d.close(); }
});
