// 手机上亮黄点的对话已被对话服务空闲回收（/term/api/agent/snapshot 返回 404）时，外壳自动回退 /api/chat/older 预取最新文字存进本机，点进去首屏秒见最新内容、不出现加载圈、不灭未读黄点、无新内容不重复请求
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openBrowser } from './_browser.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const browser = await openBrowser();
after(() => browser?.close());

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json' };
const until = async (ok, what, timeout = 10000) => { for (const end = Date.now() + timeout; !(await ok());) { if (Date.now() > end) assert.fail(`等不到：${what}`); await new Promise(r => setTimeout(r, 25)); } };

// 假的一套猫窝：nodes 是左栏清单，snap(id) 决定预取回什么（可以拖着不回），open 卡住「打开」
const base = [{ id: 'catbox', name: '猫窝', template: 'platform', tabs: [], phase: 'idle', doneAt: 0, seenAt: 0 }];
const chat = (id, name, extra = {}) => ({ id, name, template: '', tabs: [], phase: 'done', doneAt: 1000, seenAt: 0, ...extra });
const said = (text, at) => [{ k: 'me', text: '帮我查一下', at: at - 1 }, { k: 'ai', text, at }];
async function fake({ nodes, snap, older, open }) {
  const hits = { snap: [], older: [] };
  const json = (res, code, j) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(j)); };
  const serve = async (res, files, type) => {
    for (const f of files) { const data = await readFile(f).catch(() => null); if (data) { res.writeHead(200, { 'Content-Type': type || MIME[path.extname(f)] || 'application/octet-stream' }); return res.end(data); } }
    res.writeHead(404); res.end();
  };
  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1'), p = u.pathname, id = u.searchParams.get('id');
    if (p === '/api/events') { res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' }); res.write(': ok\n\n'); return; }
    if (p === '/api/tree') return json(res, 200, { nodes: [...base, ...nodes()], archived: [], hidden: [] });
    if (p === '/term/api/agent/snapshot') { hits.snap.push(id); const items = await snap(id); return items ? json(res, 200, { items, from: 0, phase: 'done' }) : json(res, 404, { error: '这一条还没有对话' }); }
    if (p === '/api/chat/older') { hits.older.push(id); return json(res, 200, { items: await older?.(id) || [], more: false }); }
    if (p === '/term/api/open') { await open; return json(res, 200, { ok: true }); }
    if (p === '/term/api/agent/stream') { res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' }); return; }   // 推送一直不来：看到的字只能是预取的
    if (p === '/api/theme') return json(res, 200, { tone: 'light', lang: 'zh', hideHidden: false });
    if (['/api/ping', '/api/sync/status', '/api/dev/triage', '/api/chat/seen'].includes(p)) return json(res, 200, { ok: true, count: 0, items: [] });
    if (p === '/theme.css') { res.writeHead(200, { 'Content-Type': 'text/css' }); return res.end(''); }
    if (p === '/term/chat') return serve(res, [path.join(plat, 'lib', 'agent', 'chat.html')], MIME['.html']);
    if (p.startsWith('/term/')) return serve(res, ['lib/agent', 'web'].map(d => path.join(plat, d, p.slice('/term/'.length))));
    if (p.startsWith('/raw/catbox/')) return serve(res, [path.join(plat, p.slice('/raw/catbox/'.length))]);
    if (p.startsWith('/api/')) return json(res, 200, {});
    return serve(res, [path.join(plat, 'web', p === '/' ? 'shell.html' : p.slice(1))]);
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  return { hits, url: `http://127.0.0.1:${server.address().port}/?lang=zh`, close: () => { server.closeAllConnections?.(); server.close(); } };
}
const gate = () => { let open; const wait = new Promise(r => { open = r; }); return { wait, open }; };
const phone = () => browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
const toList = page => page.locator('#mtop button', { hasText: '列表' }).click();
const row = (page, id) => page.locator(`.node[data-id="${id}"]`);
const lit = (page, id) => page.locator(`.node[data-id="${id}"][data-phase="done"]`).count();
const log = page => page.frameLocator('#talks iframe:not([data-off])').locator('#log');
const skip = { skip: browser ? false : '这台机器没装 Playwright' };

test('手机：亮黄点的对话已空闲回收（快照 404）时回退磁盘档案预取，点进去首屏即见最新文字且不重复拉取', skip, async () => {
  const doneAt = Date.now(), text = '这是空闲回收后从档案提前同步到手机的最新回复', open = gate();
  const s = await fake({ nodes: () => [chat('life', '生活', { doneAt }), chat('secret', '悄悄话', { doneAt, hidden: true })], snap: () => null, older: () => said(text, doneAt), open: open.wait });
  const ctx = await phone();
  try {
    const page = await ctx.newPage();
    await page.goto(s.url);
    await until(() => page.evaluate(() => (localStorage.getItem('catbox-items:life') || '').includes('空闲回收后从档案提前同步')), 'life 预取写入 localStorage');
    assert.deepEqual(await page.evaluate(() => ['catbox-items:secret', 'catbox-ahead:secret'].map(k => localStorage.getItem(k))), [null, null], '无痕对话绝不预取存盘');
    await until(async () => await lit(page, 'life') === 1, '取到以后亮黄点');
    assert.equal(s.hits.older.filter(id => id === 'life').length, 1, 'life 只预取一次');
    // 「打开」和推送都卡着：首屏的字只能是预取的
    await toList(page);
    await row(page, 'life').locator('.name').click();
    await until(async () => (await log(page).textContent())?.includes(text), '点进对话首屏即见预取的最新文字');
    const frame = page.frameLocator('#talks iframe:not([data-off])');
    assert.equal(await frame.locator('#cover').isVisible(), false, '首屏有预取文字时不盖加载遮罩');
    assert.equal(s.hits.older.filter(id => id === 'life').length, 1, '没有新内容时不反复请求 /api/chat/older');
  } finally { open.open(); await ctx.close(); s.close(); }
});

test('手机刚打开猫窝：内容还没取到不亮黄点，取到了才亮；再打开时内容还在手机里，直接亮、不重复取', skip, async () => {
  const doneAt = Date.now(), text = '昨晚就做完的最新回复', snap = gate(), open = gate();
  const s = await fake({ nodes: () => [chat('life', '生活', { doneAt })], snap: async () => { await snap.wait; return said(text, doneAt); }, open: open.wait });
  const ctx = await phone();
  try {
    const page = await ctx.newPage();
    await page.goto(s.url);
    await until(() => s.hits.snap.includes('life'), '开始预取');
    await until(async () => await row(page, 'life').count() === 1, '左栏画出来');
    assert.equal(await row(page, 'life').getAttribute('data-phase') || '', '', '内容没到手：不亮黄点，也不装作还在跑');
    snap.open();
    await until(async () => await lit(page, 'life') === 1, '内容到了才亮');
    assert.ok((await page.evaluate(() => localStorage.getItem('catbox-items:life'))).includes(text), '亮的时候内容已经在手机里');
    await page.reload();
    await until(async () => await lit(page, 'life') === 1, '再打开直接亮');
    assert.equal(s.hits.snap.filter(id => id === 'life').length, 1, '内容还在手机里，不重复取');
    await toList(page);
    await row(page, 'life').locator('.name').click();
    await until(async () => (await log(page).textContent())?.includes(text), '点进去就是最新的');
    assert.equal(await page.locator('#talks iframe:not([data-off])').getAttribute('data-fresh'), '1', '已经是最新的：告诉对话页不用出「正在更新」');
  } finally { snap.open(); open.open(); await ctx.close(); s.close(); }
});

test('手机：取到一半就点进去的，取回来照样送进去，不扔掉重读', skip, async () => {
  const doneAt = Date.now(), text = '取到一半时点进来也看得到的回复', snap = gate(), open = gate();
  const s = await fake({ nodes: () => [chat('life', '生活', { doneAt })], snap: async () => { await snap.wait; return said(text, doneAt); }, open: open.wait });
  const ctx = await phone();
  try {
    const page = await ctx.newPage();
    await page.goto(s.url);
    await until(() => s.hits.snap.includes('life'), '开始预取');
    await toList(page);
    await row(page, 'life').locator('.name').click();
    await log(page).waitFor({ state: 'attached' });
    snap.open();
    await until(async () => (await log(page).textContent())?.includes(text), '推送还没来，预取的先画出来');
    assert.equal(await page.frameLocator('#talks iframe:not([data-off])').locator('#cover').isVisible(), false, '有字了就不盖加载遮罩');
  } finally { snap.open(); open.open(); await ctx.close(); s.close(); }
});

test('手机：十几段都有黄点，亮了的都已经在手机里，最新的不被挤掉', skip, async () => {
  const doneAt = Date.now(), ids = Array.from({ length: 16 }, (_, i) => `c${i}`);
  const s = await fake({ nodes: () => ids.map((id, i) => chat(id, id, { doneAt: doneAt - i * 1000 })), snap: async id => said(`${id} 的回复`, doneAt) });
  const ctx = await phone();
  try {
    await ctx.addInitScript(() => { if (window.top !== window || localStorage.getItem('catbox-items')) return; const old = Array.from({ length: 12 }, (_, i) => `catbox-items:c${i + 4}`); for (const k of old) localStorage.setItem(k, '[{"k":"ai","text":"旧的","at":1}]'); localStorage.setItem('catbox-items', JSON.stringify(old)); });
    const page = await ctx.newPage();
    await page.goto(s.url);
    await until(async () => await page.locator('.node[data-phase="done"]').count() === ids.length, '都亮了');
    const missing = await page.evaluate(list => list.filter(id => !(localStorage.getItem(`catbox-items:${id}`) || '').includes(`${id} 的回复`)), ids);
    assert.deepEqual(missing, [], '亮着的都有最新内容');
    // 对话页存自己那份时也不清没看过的
    await toList(page); await row(page, 'c0').locator('.name').click();
    await until(async () => (await log(page).textContent())?.includes('c0 的回复'), '最新那段点进去就有');
    assert.equal(await page.frameLocator('#talks iframe:not([data-off])').locator('#cover').isVisible(), false);
  } finally { await ctx.close(); s.close(); }
});

test('手机：一段取得慢，别的取到了先亮；取的工夫里新出的结果不用等它', skip, async () => {
  const doneAt = Date.now(), slow = gate();
  let more = false;
  const s = await fake({ nodes: () => [chat('slow', '慢的', { doneAt: doneAt + 9000 }), chat('quick', '快的', { doneAt }), ...(more ? [chat('late', '后来的', { doneAt: doneAt + 9500 })] : [])], snap: async id => { if (id === 'slow') await slow.wait; return said(`${id} 的回复`, doneAt); } });
  const ctx = await phone();
  try {
    const page = await ctx.newPage();
    await page.goto(s.url);
    await until(async () => await lit(page, 'quick') === 1, '快的先亮');
    assert.equal(await lit(page, 'slow'), 0, '慢的还没取到');
    more = true; await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await until(async () => await lit(page, 'late') === 1, '后来的也不等慢的');
    assert.equal(await lit(page, 'slow'), 0);
    slow.open(); await until(async () => await lit(page, 'slow') === 1, '取到了再亮');
  } finally { slow.open(); await ctx.close(); s.close(); }
});

test('手机停在「列表」页：开着的那段干完了也把内容取全，不只核对最后一条', skip, async () => {
  const doneAt = Date.now(), open = gate(); let phase = 'run';
  const s = await fake({ nodes: () => [chat('life', '生活', { doneAt: phase === 'run' ? 0 : doneAt, phase })], snap: async () => said('停在列表页时干完的回复', doneAt), open: open.wait });
  const ctx = await phone();
  try {
    const page = await ctx.newPage();
    await page.goto(s.url); await toList(page); await row(page, 'life').locator('.name').click();
    await until(() => page.evaluate(() => document.body.dataset.pane === 'mid'), '进了对话'); await log(page).waitFor({ state: 'attached' });
    await toList(page); await until(() => page.evaluate(() => document.body.dataset.pane === 'left'), '回到列表');
    phase = 'done'; await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await until(async () => await lit(page, 'life') === 1, '亮了');
    await until(async () => (await log(page).textContent())?.includes('停在列表页时干完的回复'), '推送没来，内容也已经画好');
  } finally { open.open(); await ctx.close(); s.close(); }
});
