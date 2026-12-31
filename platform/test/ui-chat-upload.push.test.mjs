// 附件和离线的话：传的时候看得到进度，点了发送就等传完自动发；离线连点两下只存一条；没听出内容就当没录过
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chatPageServer, openBrowser } from './_browser.mjs';

const browser = await openBrowser();
test.after(() => browser?.close());
const SKIP = browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）';

async function open(extra = async () => {}, vp = { width: 390, height: 800 }, lang = 'zh') {
  const srv = await chatPageServer(async (req, res, p) => {
    if (p === '/term/api/open') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{"kind":"chat"}'); }
    if (p === '/term/api/agent/stream') { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); return res.write(`data: ${JSON.stringify({ op: 'reset', items: [], phase: 'idle', now: Date.now() })}\n\n`); }
    await extra(req, res, p);
  });
  const page = await browser.newPage({ viewport: vp });
  page.on('dialog', d => void d.accept().catch(() => {}));
  await page.goto(`${srv.base}/term/chat?id=x&phone=1&lang=${lang}`);
  await page.waitForFunction(() => document.getElementById('cover').hidden);
  return { page, close: async () => { await page.close(); srv.close(); } };
}

test('传附件时点发送：转着等，传完自动发，带上附件', { skip: SKIP }, async () => {
  let go; const gate = new Promise(r => { go = r; }), sent = [];
  const { page, close } = await open(async (req, res, p) => {
    if (p === '/term/api/file') { for await (const _ of req); await gate; res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{"file":"/tmp/a.png","kind":"image"}'); }
    if (p === '/term/api/agent/send') { let b = ''; for await (const c of req) b += c; sent.push(JSON.parse(b).text); res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{}'); }
  });
  try {
    await page.setInputFiles('#filein', { name: 'a.png', mimeType: 'image/png', buffer: Buffer.alloc(3000, 1) });
    await page.waitForSelector('#pics .pic[data-wait] .up');
    await page.fill('#text', '看这张');
    await page.click('#go');
    await page.waitForSelector('#go.pending');
    assert.equal(sent.length, 0);
    go();
    for (let i = 0; i < 200 && !sent.length; i++) await page.waitForTimeout(20);
    assert.match(sent[0], /看这张[\s\S]*\/tmp\/a\.png/);
    assert.equal(sent.length, 1);
  } finally { go(); await close(); }
});

test('离线连点两下发送：只存一条', { skip: SKIP }, async () => {
  const { page, close } = await open();
  try {
    await page.evaluate(() => {
      window.saved = []; window.catboxOutbox = { ready: Promise.resolve(), messages: () => [] };
      window.catboxSay = m => new Promise(r => { window.stored = () => { saved.push(m.text); r(); }; });   // 存得慢：第二下来时第一下还没存完
      setChatOffline(true);
    });
    await page.fill('#text', '回来再说');
    await page.evaluate(() => { submit(); submit(); });
    await page.waitForFunction(() => window.stored); await page.evaluate(() => window.stored());
    await page.waitForFunction(() => document.getElementById('text').value === '');
    assert.deepEqual(await page.evaluate(() => saved), ['回来再说']);
  } finally { await close(); }
});

test('识别出来是空的：当没录过，不提示、不给重试和取消，打好的字留着；真出错了才能重试，320 宽英文下发送键不被挤出去', { skip: SKIP }, async () => {
  let broken = false;
  const { page, close } = await open(async (req, res, p) => { if (p === '/term/api/voice') { req.resume(); res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(broken ? '{"error":"识别程序坏了"}' : '{"text":" "}'); } }, { width: 320, height: 640 }, 'en');
  try {
    const said = []; page.on('dialog', d => said.push(d.message()));
    await page.fill('#text', '打了一半');
    await page.evaluate(() => transcribe(new Blob([new Uint8Array(500)], { type: 'audio/webm' })));
    assert.deepEqual(await page.evaluate(() => [document.getElementById('recbusy').checkVisibility(), document.getElementById('recretry').checkVisibility(), document.getElementById('text').value, 'wait' in micBtn.dataset, !!heldVoice]), [false, false, '打了一半', false, false]);
    assert.deepEqual(said, []);
    broken = true;
    await page.evaluate(() => transcribe(new Blob([new Uint8Array(500)], { type: 'audio/webm' })));
    await page.waitForSelector('#recretry:visible');
    assert.ok(await page.evaluate(() => [...document.querySelectorAll('.say .tright button')].filter(b => b.offsetWidth).every(b => b.getBoundingClientRect().right <= innerWidth)));
  } finally { await close(); }
});

const png = name => ({ name, mimeType: 'image/png', buffer: Buffer.alloc(3000, 1) });
test('一次选几张、传的时候点发送：等全部传完一起发；等的时候拿掉附件就不自己发了', { skip: SKIP }, async () => {
  let gates = [], n = 0; const sent = [];
  const { page, close } = await open(async (req, res, p) => {
    if (p === '/term/api/file') { for await (const _ of req); const i = ++n; await new Promise(r => gates.push(r)); if (res.destroyed) return; res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(`{"file":"/tmp/${i}.png","kind":"image"}`); }
    if (p === '/term/api/agent/send') { let b = ''; for await (const c of req) b += c; sent.push(JSON.parse(b).text); res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{}'); }
  });
  const next = async k => { for (let i = 0; i < 200 && gates.length < k; i++) await page.waitForTimeout(20); gates[k - 1](); };
  try {
    await page.setInputFiles('#filein', [png('a.png'), png('b.png'), png('c.png')]);
    await page.waitForFunction(() => document.querySelectorAll('#pics .pic').length === 3);
    await page.fill('#text', '看这三张'); await page.click('#go'); await page.waitForSelector('#go.pending');
    for (const k of [1, 2, 3]) await next(k);
    for (let i = 0; i < 200 && !sent.length; i++) await page.waitForTimeout(20);
    for (const k of [1, 2, 3]) assert.match(sent[0], new RegExp(`/tmp/${k}\\.png`));
    assert.equal(sent.length, 1);

    await page.setInputFiles('#filein', png('d.png'));
    await page.waitForSelector('#pics .pic[data-wait]');
    await page.fill('#text', '看这张'); await page.click('#go'); await page.waitForSelector('#go.pending');
    await page.click('#pics .pic .x');
    await page.waitForSelector('#go:not(.pending)');
    await page.fill('#text', '算了，我再想');
    // 再传一张传完：没点发送，就不发
    await page.setInputFiles('#filein', png('e.png'));
    await next(4); await next(5);
    await page.waitForFunction(() => document.querySelectorAll('#pics .pic:not([data-wait])').length === 1 && !document.querySelector('#pics [data-wait]'));
    assert.equal(sent.length, 1); assert.equal(await page.inputValue('#text'), '算了，我再想');
  } finally { for (const g of gates) g(); await close(); }
});

test('发出去没回音，再发同一句带同一个编号（电脑不说第二遍）；发成了再说一样的是新的一句', { skip: SKIP }, async () => {
  const got = []; let drop = true;
  const { page, close } = await open();
  // 在浏览器这头断：真断连接时 Chromium 会自己重发一次，数不准
  await page.route('**/term/api/agent/send*', r => { got.push(r.request().postDataJSON()); return drop ? r.abort() : r.fulfill({ status: 200, contentType: 'application/json', body: '{}' }); });
  const say = async n => { await page.fill('#text', '接着做'); await page.click('#go'); for (let i = 0; i < 200 && got.length < n; i++) await page.waitForTimeout(20); };
  try {
    // 等「没发出去」弹过再点：弹框落在按下和抬起之间，那一下点击会丢
    await Promise.all([page.waitForEvent('dialog'), say(1)]); await page.waitForFunction(() => document.getElementById('text').value === '接着做');
    drop = false; await say(2); await page.waitForFunction(() => !document.querySelector('.row.me.sending'));
    await say(3);
    assert.ok(got[0].mid); assert.equal(got[1].mid, got[0].mid); assert.notEqual(got[2].mid, got[0].mid);
  } finally { await close(); }
});

test('表格脚本没载入：对话照样显示，不整页空白', { skip: SKIP }, async () => {
  const { page, close } = await open();
  try {
    assert.match(await page.evaluate(() => { delete window.catboxTables; return mdr.parse('| 甲 | 乙 |\n|---|---|\n| 1 | 2 |\n\n后面的话'); }), /<table>[\s\S]*后面的话/);
  } finally { await close(); }
});

test('无痕对话离线时：不往设备上存，字留在框里、说清楚', { skip: SKIP }, async () => {
  const { page, close } = await open();
  try {
    await page.evaluate(() => { window.saved = 0; window.catboxOutbox = { ready: Promise.resolve(), messages: () => [] }; window.catboxNoHold = () => true; window.catboxSay = async () => { saved++; }; window.said = []; window.alert = m => said.push(m); setChatOffline(true); });
    assert.doesNotMatch(await page.getAttribute('#text', 'placeholder'), /存着/);
    await page.fill('#text', '悄悄话'); await page.click('#go');
    await page.waitForFunction(() => said.length === 1);
    assert.deepEqual(await page.evaluate(() => [saved, document.getElementById('text').value]), [0, '悄悄话']);
  } finally { await close(); }
});
