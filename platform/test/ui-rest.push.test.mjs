// 看不见的页面真的停下：切走的、手机上滑到屏幕外的页面不再画（一个 3D 页在后台画会把整台手机拖卡）；回来接着动、滚动位置还在；正在录像的不停
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCatbox } from '../server.mjs';
import { chatPageServer, openBrowser } from './_browser.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const browser = await openBrowser();
test.after(() => browser?.close());
const skip = browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）';
const GAME = '<!doctype html><title>x</title><div style="height:4000px">动</div><script>work=on=>top.postMessage({catbox:\'working\',on},\'*\');n=0;(function t(){n++;requestAnimationFrame(t)})()</script>';

test('手机：滑回对话、换到别的对话，动画页都停画；回来接着动、滚到哪还在哪；说自己在干活的不停', { skip }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-rest-')), home = path.join(top, 'home'), nest = path.join(top, 'chats', '猫窝'), roots = [];
  await mkdir(home, { recursive: true }); await mkdir(path.join(nest, '.catbox'), { recursive: true });
  for (const id of ['game', 'other']) {
    const dir = path.join(top, 'chats', id); await mkdir(path.join(dir, '.catbox'), { recursive: true });
    await writeFile(path.join(dir, 'g.html'), GAME);
    await writeFile(path.join(dir, '.catbox', 'chat.json'), JSON.stringify({ id, name: id, ...(id === 'game' ? { tabs: [{ name: '试玩', file: 'g.html', keep: true }] } : {}) })); roots.push({ id, dir });
  }
  await writeFile(path.join(home, 'roots.json'), JSON.stringify(roots));
  const box = createCatbox({ home, selfDir: plat, catboxDir: nest, chatsDir: path.join(top, 'chats'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const files = await chatPageServer(), page = await browser.newPage({ viewport: { width: 390, height: 800 } });
  try {
    await page.route(u => /^\/term\/(?!api\/)/.test(u.pathname), async r => { const u = new URL(r.request().url()); return r.fulfill({ response: await r.fetch({ url: `${files.base}${u.pathname}${u.search}` }) }); });
    await page.goto(`http://127.0.0.1:${box.server.address().port}/?lang=zh`);
    const pane = p => page.evaluate(x => document.querySelector(`.mtop-tabs [data-pane=${x}]`).click(), p), pick = id => page.evaluate(i => document.querySelector(`.node[data-id="${i}"] button.name`).click(), id);
    const G = "document.querySelector('#views iframe[name*=\"game|\"]')";
    // 等到：连着一段时间一次都没画 / 又画起来了
    const until = async (fn, what) => { for (let i = 0; i < 200; i++) { if (await page.evaluate(fn)) return; await page.waitForTimeout(40); } assert.fail(`等不到：${what}`); };
    const still = () => until(`(() => { const w = ${G}.contentWindow, now = performance.now(); if (window.__n !== w.n) { window.__n = w.n; window.__at = now; } return now - window.__at > 400; })()`, '停画');
    const moving = () => page.evaluate(`(async () => { const w = ${G}.contentWindow, a = w.n; for (let i = 0; i < 200 && w.n < a + 10; i++) await new Promise(r => setTimeout(r, 20)); return w.n >= a + 10; })()`);
    await page.waitForSelector('.node[data-id="game"]');
    await pick('game'); await pane('right');
    await until(`${G}?.contentWindow?.n > 5`, '动画页打开');
    await page.evaluate(`${G}.contentWindow.scrollTo(0, 700)`);
    await pane('mid'); await still();
    await pane('right'); assert.ok(await moving(), '滑回来接着动');
    await pick('other'); await still();
    await pick('game'); await pane('right'); assert.ok(await moving(), '换回来接着动');
    assert.equal(await page.evaluate(`${G}.contentWindow.scrollY`), 700);
    await page.evaluate(`${G}.contentWindow.work(true)`);
    await until(`${G}.hasAttribute('data-working')`, '外壳记下在干活');
    await pane('mid'); await page.waitForFunction(() => document.getElementById('views').hasAttribute('data-rest')); assert.ok(await moving(), '正在录的不停');
    await page.evaluate(`${G}.contentWindow.work(false)`); await still();
  } finally { await page.unrouteAll({ behavior: 'ignoreErrors' }); await page.close(); files.close(); box.server.closeAllConnections?.(); await new Promise(r => box.server.close(r)); await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
});

test('载入中的转圈：收起来就真的不见、不再动', { skip }, async () => {
  const srv = await chatPageServer(async (req, res, p) => {
    if (p === '/term/api/open') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{"kind":"chat"}'); }
    if (p === '/term/api/agent/stream') { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write(`data: ${JSON.stringify({ op: 'reset', items: [], phase: 'idle', now: Date.now() })}\n\n`); }
  });
  const page = await browser.newPage({ viewport: { width: 390, height: 800 } });
  try {
    await page.goto(`${srv.base}/term/chat?id=x&phone=1&lang=zh`);
    await page.waitForFunction(() => document.getElementById('cover').hidden);
    assert.equal(await page.isVisible('#tunewait'), true);
    await page.evaluate(() => postMessage({ catbox: 'tune', models: [{ agent: 'claude', model: 'm', name: 'M', group: 'Claude', efforts: [] }], tunes: {}, agent: 'claude', model: 'm', effort: '' }, '*'));
    await page.waitForFunction(() => document.getElementById('tunewait').hidden);
    assert.equal(await page.isVisible('#tunewait'), false);
    assert.equal(await page.evaluate(() => document.getAnimations().filter(a => a.animationName === 'cb-spin' && a.effect.target.id === 'tunewait').length), 0);
  } finally { await page.close(); srv.close(); }
});
