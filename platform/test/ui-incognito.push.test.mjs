// 无痕对话不在这台设备上留痕：说过的话、草稿、离线记录、模型选择都不进 localStorage，以前存下的也清掉；草稿只留到这次关掉为止
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chatPageServer, openBrowser } from './_browser.mjs';
import { shellBox } from './_shell.mjs';

const browser = await openBrowser(), ui = { skip: browser ? false : '这台机器没装 Playwright' };
test.after(() => browser?.close());
const traces = id => Object.entries(localStorage).filter(([k, v]) => k.includes(id) || v.includes(id)).map(([k]) => k);
const old = id => { if (localStorage.seeded) return; localStorage.seeded = '1'; for (const k of ['catbox-said:', 'catbox-items:', 'catbox.tune.']) localStorage.setItem(k + id, '[]'); localStorage.setItem(`catbox-draft:${id}`, JSON.stringify({ text: '没发的话', at: 1 })); localStorage.setItem('catbox-items', JSON.stringify([`catbox-items:${id}`])); };

test('无痕对话页：旧的清掉、草稿放回来，发一句、再打一句，localStorage 里什么都没有；重新载入草稿还在', ui, async () => {
  const srv = await chatPageServer(async (req, res, p) => {
    if (p === '/term/api/open') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{"kind":"chat"}'); }
    if (p === '/term/api/agent/stream') { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write(`data: ${JSON.stringify({ op: 'reset', items: [{ k: 'ai', text: '在', at: 1 }], phase: 'idle', now: Date.now() })}\n\n`); }
  });
  const page = await browser.newPage();
  try {
    await page.addInitScript(`(${old})('zzhid')`);
    const url = `${srv.base}/term/chat?id=zzhid&hidden=1`;
    await page.goto(url);
    await page.waitForFunction(() => document.getElementById('cover').hidden);
    assert.equal(await page.inputValue('#text'), '没发的话');
    await page.evaluate(() => postMessage({ catbox: 'tune', models: [{ agent: 'claude', model: 'm', name: 'M' }], tunes: {}, agent: 'claude', model: 'm', effort: '' }, '*'));
    await page.fill('#text', '悄悄话');
    const sent = page.waitForResponse(r => r.url().includes('/term/api/agent/send'));
    await page.click('#go'); await sent;
    await page.fill('#text', '又一句');
    await page.waitForFunction(() => /又一句/.test(sessionStorage.getItem('catbox-draft:zzhid') || ''));
    assert.deepEqual(await page.evaluate(`(${traces})('zzhid')`), []);
    await page.reload();
    await page.waitForFunction(() => document.getElementById('text').value === '又一句');
    // 不是无痕的照旧存
    await page.goto(`${srv.base}/term/chat?id=zzopen`);
    await page.fill('#text', '草稿');
    await page.waitForFunction(() => /草稿/.test(localStorage.getItem('catbox-draft:zzopen') || ''));
  } finally { await page.close(); srv.close(); }
});

test('外壳：左栏里有无痕对话，以前按它的编号存下的话、草稿、记录一并清掉', ui, async () => {
  const b = await shellBox([{ id: 'zzhid', name: '悄悄', hidden: true }, { id: 'aa', name: '甲' }]), page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
  try {
    await page.addInitScript(`(${old})('zzhid')`);
    await page.goto(b.base);
    await page.waitForSelector('.node[data-id="zzhid"]', { state: 'attached' });
    assert.deepEqual(await page.evaluate(`(${traces})('zzhid')`), []);
    assert.match(await page.evaluate(() => sessionStorage.getItem('catbox-draft:zzhid')), /没发的话/);
  } finally { await page.close(); await b.close(); }
});
