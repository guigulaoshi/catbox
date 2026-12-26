// 网慢时切到中栏：屏上还是旧的就有进度条，取到就收；不等「打开」回来就先接；只要末尾几条，更早的接在一起不丢，之后的改动落在对的那条上；
// 推送悄悄断了，外壳核对出来就重接
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chatPageServer, openBrowser } from './_browser.mjs';

const browser = await openBrowser();
test.after(() => browser?.close());

test('切回来：先接上、只取末尾、有进度条；断了没发觉的重接', { timeout: 60000, skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const all = Array.from({ length: 60 }, (_, i) => ({ k: i % 2 ? 'ai' : 'me', text: `第${i}句`, at: i + 1 }));
  let holdOpen = false, holdStream = false, push = null, streams = 0; const waits = [], lasts = [];
  const gate = on => (on ? new Promise(r => waits.push(r)) : null);
  const srv = await chatPageServer(async (req, res, p) => {
    if (p === '/term/api/open') { await gate(holdOpen); res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{"kind":"chat"}'); }
    if (p !== '/term/api/agent/stream') return;
    streams++;
    const last = Number(new URL(req.url, 'http://x').searchParams.get('last')); lasts.push(last);
    await gate(holdStream);
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    push = m => res.write(`data: ${JSON.stringify(m)}\n\n`);
    const from = Math.max(0, all.length - last);
    push({ op: 'reset', from, items: all.slice(from), phase: 'idle', now: Date.now() });
  });
  const page = await browser.newPage({ viewport: { width: 390, height: 800 } });
  const chat = f => page.frames().find(x => x.url().includes('/term/chat?')).evaluate(f);
  const until = f => page.frames().find(x => x.url().includes('/term/chat?')).waitForFunction(f, null, { timeout: 8000 });
  try {
    await page.goto(`${srv.base}/term/chat.css`);
    await page.setContent(`<iframe id="f" src="${srv.base}/term/chat?id=a&phone=1&lang=zh" style="width:380px;height:780px"></iframe>`);
    for (let i = 0; i < 100 && !page.frames().some(x => x.url().includes('/term/chat?')); i++) await page.waitForTimeout(50);
    await until(() => document.getElementById('log')?.textContent.includes('第59句'));
    assert.equal(lasts[0], 40);
    const off = on => page.evaluate(on => document.getElementById('f').toggleAttribute('data-off', on), on);
    await off(true);
    await until(() => !stream);
    all.push({ k: 'me', text: '新问的', at: 100 }, { k: 'ai', text: '新答的', at: 101 });
    holdOpen = holdStream = true;
    await off(false);
    await until(() => !document.getElementById('syncbar').hidden);
    for (let i = 0; i < 100 && streams < 2; i++) await page.waitForTimeout(20);
    assert.equal(streams, 2, '打开那一趟还没回，已经先接了');
    holdStream = false; waits.pop()();   // 只放行推送那条
    await until(() => document.getElementById('log').textContent.includes('新答的') && document.getElementById('syncbar').hidden);
    assert.equal(await chat(() => items.length), 60 - 20 + 2, '以前的接在一起');
    push({ op: 'put', i: 61, item: { k: 'ai', text: '新答的，改过', at: 101 } });
    await until(() => items.at(-1).text === '新答的，改过' && document.getElementById('log').textContent.includes('改过'));
    holdOpen = false; for (const w of waits.splice(0)) w();
    await until(() => !joining);

    all.push({ k: 'ai', text: '断着时出的', at: 200 });
    await page.evaluate(() => document.getElementById('f').contentWindow.postMessage({ catbox: 'ahead', check: true, from: 62, items: [{ k: 'ai', text: '断着时出的', at: 200 }], phase: 'done' }, '*'));
    await until(() => document.getElementById('log').textContent.includes('断着时出的'));
    assert.equal(await chat(() => items.length), 43);
  } finally { for (const w of waits.splice(0)) w(); await page.close(); srv.close(); }
});
