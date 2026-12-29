// 可选卡片的页面一半（web/cards.js）：只载入开着的；开关、上下移、拖动当场生效并存下；一张坏了不连累别的；新卡片亮小点；没存上照实退回
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCards } from '../lib/cards.mjs';
import { openBrowser } from './_browser.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const browser = await openBrowser();
test.after(() => browser?.close());

test('编辑卡片：开关、排序、出错、新卡片，手机和英文', { skip: browser ? false : '这台机器没装 Playwright' }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'ui-cards-')), dir = path.join(top, 'cards'), asked = [];
  const make = async (id, x, js) => {
    await mkdir(path.join(dir, id), { recursive: true });
    await writeFile(path.join(dir, id, 'card.json'), JSON.stringify({ name: `卡${id}`, description: `说明${id}`, en: { name: `Card ${id}`, description: `About ${id}` }, preview: 'p.svg', ...x }));
    await writeFile(path.join(dir, id, 'p.svg'), '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 9 6"><rect width="9" height="6" fill="#f5b92e"/></svg>');
    await writeFile(path.join(dir, id, 'card.js'), js);
  };
  const good = 'export default async (box, ctx) => { const p = document.createElement("p"); p.textContent = await ctx.get(ctx.id, ctx.signal); box.append(p); return () => { window.gone = (window.gone || []).concat(ctx.id); }; };';
  await make('a', { on: true, order: 1 }, good); await make('b', { on: true, order: 2 }, 'export default () => { throw new Error("坏"); };'); await make('c', { on: true, order: 3 }, good); await make('d', {}, good);
  const store = createCards({ dir, file: path.join(top, 'cards.json'), page: 'stats' });
  let fail = false;
  const html = '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><button id="edit">编辑卡片</button><main id="root"></main><script src="/cards.js"></script><script src="/page.js"></script>';
  const srv = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x'), send = (t, b, s = 200) => { res.writeHead(s, { 'Content-Type': t, 'Content-Security-Policy': "default-src 'self'; style-src 'self'" }); res.end(b); };
    if (u.pathname === '/') return send('text/html', html);
    if (u.pathname === '/cards.js') return send('text/javascript', await readFile(path.join(plat, 'web', 'cards.js')));
    if (u.pathname === '/page.js') return send('text/javascript', 'const en = location.search.includes("en"); window.api = createCards({ root: document.getElementById("root"), button: document.getElementById("edit"), api: "/api/cards", assets: "/cards", lang: () => en ? "en" : "zh", ctx: { get: (id, signal) => fetch("/data/" + id, { signal }).then(r => r.text()) } });');
    if (u.pathname.startsWith('/data/')) { asked.push(u.pathname.slice(6)); return send('text/plain', `数据${u.pathname.slice(6)}`); }
    if (u.pathname.startsWith('/cards/')) return send(u.pathname.endsWith('.js') ? 'text/javascript' : 'image/svg+xml', await readFile(path.join(dir, u.pathname.slice(7))).catch(() => ''));
    if (u.pathname !== '/api/cards') return send('text/plain', '', 404);
    let raw = ''; for await (const b of req) raw += b;
    if (fail && req.method === 'POST') return send('application/json', '{"error":"x"}', 500);
    const r = await store.handle(req.method, raw ? JSON.parse(raw) : null); send('application/json', JSON.stringify(r.body), r.status);
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`, page = await browser.newPage({ viewport: { width: 390, height: 760 } });
  page.setDefaultTimeout(8000);
  const slots = () => page.$$eval('.card-slot', s => s.map(x => x.dataset.card).join(''));
  const saved = async () => (await store.list()).cards.map(c => `${c.id}${c.on ? '+' : '-'}`).join('');
  const until = async (fn, want) => { let got; for (let i = 0; i < 100; i++) { got = await fn(); if (got === want) return; await page.waitForTimeout(30); } assert.equal(got, want); };
  try {
    await page.goto(`${base}/`);
    await page.waitForFunction(() => /数据a[^]*数据c/.test(document.getElementById('root').innerText));
    assert.equal(await slots(), 'abc'); assert.match(await page.locator('[data-card="b"]').innerText(), /卡b[^]*这张卡片暂时显示不了/);
    assert.deepEqual([...new Set(asked)].sort(), ['a', 'c'], '关着的不取数据');
    assert.equal(await page.locator('#edit').evaluate(b => b.hasAttribute('data-cards-fresh')), true, '有没看过的新卡片');
    await page.click('#edit');
    await page.waitForSelector('.cards-dlg[open]');
    assert.match(await page.locator('.cards-item[data-card="d"]').innerText(), /新/);
    await page.waitForFunction(() => !document.getElementById('edit').hasAttribute('data-cards-fresh'));
    // 开关：当场出来、当场收掉
    await page.locator('.cards-item[data-card="d"] input').check();
    await page.waitForFunction(() => /数据d/.test(document.getElementById('root').textContent));
    await page.locator('.cards-item[data-card="a"] input').uncheck();
    await until(slots, 'bcd'); assert.deepEqual(await page.evaluate(() => window.gone), ['a'], '关掉时收拾过');
    await until(saved, 'a-b+c+d+');
    // 上下移：焦点还在这一张上，能接着按
    const loads = asked.length;
    await page.locator('.cards-item[data-card="d"] [data-move="up"]').click();
    await page.keyboard.press('Enter');
    await until(slots, 'dbc'); await until(saved, 'a-d+b+c+');
    assert.equal(asked.length, loads, '只是换位置，不重新取数据');
    // 拖把手
    const box = async id => page.locator(`.cards-item[data-card="${id}"]`).boundingBox();
    const grip = await page.locator('.cards-item[data-card="c"] .cards-grip').boundingBox(), first = await box('a');
    await page.mouse.move(grip.x + 5, grip.y + 10); await page.mouse.down(); await page.mouse.move(grip.x + 5, first.y + 4, { steps: 14 }); await page.mouse.up();
    await until(slots, 'cdb'); await until(saved, 'c+a-d+b+');
    if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}-zh.png` });
    // 没存上：说一声，退回电脑上的
    fail = true;
    await page.locator('.cards-item[data-card="b"] input').uncheck();
    await page.waitForFunction(() => document.querySelector('.cards-err').textContent === '没存上，稍后再试');
    await until(slots, 'cdb'); assert.equal(await page.locator('.cards-item[data-card="b"] input').isChecked(), true);
    fail = false;
    // 英文，窄屏不溢出，没有中文
    await page.setViewportSize({ width: 320, height: 640 });
    await page.goto(`${base}/?en`);
    await page.waitForFunction(() => document.querySelectorAll('.card-slot').length === 3);
    await page.click('#edit'); await page.waitForSelector('.cards-dlg[open]');
    assert.doesNotMatch(await page.locator('.cards-dlg').innerText(), /[\u4e00-\u9fff]/);
    assert.equal(await page.evaluate(() => { const d = document.querySelector('.cards-dlg'), l = document.querySelector('.cards-list'); return d.getBoundingClientRect().right <= innerWidth && l.scrollWidth <= l.clientWidth; }), true);
    // 都关掉：说怎么打开
    for (const id of ['b', 'c', 'd']) await page.locator(`.cards-item[data-card="${id}"] input`).uncheck();
    await page.waitForFunction(() => /All cards are off/.test(document.getElementById('root').textContent));
    // Agent 或别的设备改了：回到这一页跟着变
    await until(saved, 'c-a-d-b-');
    await store.save({ on: { a: true } });
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await until(slots, 'a');
    // 正存着的时候切回来：别处改的也不漏
    let go; const held = new Promise(r => { go = r; });
    await page.route('**/api/cards', async r => { if (r.request().method() !== 'POST') return r.continue(); const got = await r.fetch(); await held; return r.fulfill({ response: got }); });
    const wrote = page.waitForRequest(r => r.method() === 'POST');
    await page.evaluate(() => { document.querySelector('.cards-item[data-card="d"] input').click(); }); await wrote;
    await until(saved, 'c-a+d+b-');
    await store.save({ on: { c: true } });
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))); go();
    await until(slots, 'cad');
  } finally { await page.close(); srv.closeAllConnections?.(); srv.close(); await rm(top, { recursive: true, force: true }); }
});

test('功能包：打开前说明后台会跑什么、花不花额度、缺什么，点头才开；本机写的标出来；自己的接口和翻译；关了能删数据', { skip: browser ? false : '这台机器没装 Playwright' }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'ui-packs-')), dir = path.join(top, 'cards'), put = async (at, id, files) => { await mkdir(path.join(at, id), { recursive: true }); for (const [f, s] of Object.entries({ 'p.svg': '<svg xmlns="http://www.w3.org/2000/svg"/>', ...files })) await writeFile(path.join(at, id, f), typeof s === 'string' ? s : JSON.stringify(s)); };
  const about = (name, en, x) => ({ name, description: `${name}的说明`, en: { name: en, description: `About ${en}` }, preview: 'p.svg', ...x });
  const js = 'export default async (box, { t, api }) => { const r = await api("count", { method: "POST", body: { by: 2 } }); const p = document.createElement("p"); p.textContent = t("一共 {} 次", r.n); box.append(p); };';
  const api = 'import { readFileSync, writeFileSync } from "node:fs"; import path from "node:path"; export function handle(req, ctx) { const f = path.join(ctx.dataDir, "n"); let n = 0; try { n = Number(readFileSync(f, "utf8")); } catch {} n += req.body.by; writeFileSync(f, String(n)); return { n }; } export const tasks = { night: () => "" };';
  await put(dir, 'count', { 'card.json': about('计数', 'Counter', { tasks: [{ id: 'night', name: '夜里归零', en: { name: 'Nightly reset' }, when: 'nightly' }, { id: 'talk', name: '写总结', en: { name: 'Summary' }, when: '30 9 * * 1', prompt: 'x' }], needs: { tools: ['no-such-tool-x'] } }), 'card.js': js, 'api.mjs': api, 'lang.json': { '一共 {} 次': '{} times' } });
  await put(path.join(top, 'data', 'my-packs', 'stats'), 'my-note', { 'card.json': about('便签', 'Note'), 'card.js': 'export default box => { box.textContent = "OK"; };' });
  const store = createCards({ dir, file: path.join(top, 'data', 'cards.json'), page: 'stats', log: () => {} });
  const srv = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x'), send = (t, b, s = 200) => { res.writeHead(s, { 'Content-Type': t }); res.end(b); };
    let raw = ''; for await (const b of req) raw += b;
    if (u.pathname === '/') return send('text/html', `<!doctype html><meta charset="utf-8"><button id="edit">编辑</button><main id="root"></main><script src="/cards.js"></script><script>createCards({ root: document.getElementById('root'), button: document.getElementById('edit'), api: '/api/cards', assets: '/cards', packs: '/api/packs', lang: () => '${u.searchParams.get('lang')}' });</script>`);
    if (u.pathname === '/cards.js') return send('text/javascript', await readFile(path.join(plat, 'web', 'cards.js')));
    const own = /^\/cards\/([^/]+)\/([^/]+)$/.exec(u.pathname), call = /^\/api\/packs\/([^/]+)(\/.*)$/.exec(u.pathname);
    if (own) { const f = await store.asset(own[1], own[2]); return f ? send(f.endsWith('.js') ? 'text/javascript' : f.endsWith('.json') ? 'application/json' : 'image/svg+xml', await readFile(f)) : send('text/plain', '', 404); }
    const r = call ? await store.call(call[1], { method: req.method, path: call[2], body: raw ? JSON.parse(raw) : null }) : u.pathname === '/api/cards' ? await store.handle(req.method, raw ? JSON.parse(raw) : null) : { status: 404, body: {} };
    send('application/json', JSON.stringify(r.body), r.status);
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const page = await browser.newPage({ viewport: { width: 390, height: 760 } }), errs = []; page.on('pageerror', e => errs.push(e.message)); page.setDefaultTimeout(8000);
  const item = id => page.locator(`.cards-item[data-card="${id}"]`);
  try {
    await page.goto(`http://127.0.0.1:${srv.address().port}/?lang=zh`);
    await page.click('#edit'); await item('count').waitFor();
    assert.match(await item('my-note').innerText(), /本机写的/); assert.doesNotMatch(await item('count').innerText(), /本机写的/);
    // 点开关先问，取消就还是关着
    await item('count').locator('input').click();
    const askBox = page.locator('.cards-dlg[open]', { has: page.locator('.cards-ask') });
    await askBox.waitFor();
    const said = await askBox.innerText();
    for (const re of [/打开「计数」？/, /夜里归零（每天半夜，不用 AI）/, /写总结（每周一 09:30，用 AI 额度）/, /no-such-tool-x/]) assert.match(said, re);
    if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}-ask.png` });
    await askBox.locator('button', { hasText: '取消' }).click();
    assert.equal(await item('count').locator('input').isChecked(), false); assert.equal((await store.list()).cards.find(c => c.id === 'count').on, false);
    // 点头才开，画出来
    await item('count').locator('input').click(); await askBox.locator('.cards-yes').click();
    await page.waitForFunction(() => /一共 \d+ 次/.test(document.getElementById('root').textContent));
    assert.equal(await item('count').locator('input').isChecked(), true);
    await item('my-note').locator('input').click(); assert.match(await askBox.innerText(), /没有随版本审过/); await askBox.locator('.cards-yes').click();
    await page.waitForFunction(() => /OK/.test(document.getElementById('root').textContent));
    // 关了才出「删除数据」，删之前再问一次
    assert.equal(await page.locator('.cards-wipe').count(), 0);
    await item('count').locator('input').click(); await item('count').locator('.cards-wipe').click();
    await askBox.locator('.cards-yes').click();
    await page.waitForFunction(() => !document.querySelector('.cards-wipe'));
    for (let i = 0; i < 100 && (await store.list()).cards.find(c => c.id === 'count').hasData; i++) await page.waitForTimeout(30);
    assert.equal((await store.list()).cards.find(c => c.id === 'count').hasData, false);
    // 英文：框里和卡片里都没有中文
    await store.save({ on: { count: true }, confirm: ['count'] }); await page.goto(`http://127.0.0.1:${srv.address().port}/?lang=en`);
    await page.waitForFunction(() => /\d+ times/.test(document.getElementById('root').textContent));
    await store.save({ on: { count: false } }); await page.reload(); await page.click('#edit'); await item('count').locator('input').click(); await askBox.waitFor();
    assert.doesNotMatch(await askBox.innerText(), /[\u4e00-\u9fff（）]/);
    assert.match(await askBox.innerText(), /Summary \(every Monday at 09:30, uses AI quota\)/);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true); assert.deepEqual(errs, []);
  } finally { await page.close(); store.close(); srv.closeAllConnections?.(); srv.close(); await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});

test('功能包刚打开：等「打开」存下再要数据，存得慢也不显示坏了', { skip: browser ? false : '这台机器没装 Playwright' }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'ui-packs-slow-')), dir = path.join(top, 'cards'), at = path.join(dir, 'slow');
  await mkdir(at, { recursive: true });
  for (const [f, s] of Object.entries({ 'p.svg': '<svg xmlns="http://www.w3.org/2000/svg"/>', 'card.json': JSON.stringify({ name: '慢', description: '说明', en: { name: 'Slow', description: 'About' }, preview: 'p.svg' }), 'api.mjs': 'export const handle = () => ({ ok: 1 });', 'card.js': 'export default async (box, { api }) => { document.title = "载入了"; const got = await api("x"); box.textContent = `拿到${got.ok}`; };' })) await writeFile(path.join(at, f), s);
  const store = createCards({ dir, file: path.join(top, 'cards.json'), page: 'stats' }), log = [];
  let letGo; const held = new Promise(r => { letGo = r; });
  const srv = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x'), send = (t, b, s = 200) => { res.writeHead(s, { 'Content-Type': t }); res.end(b); }, own = /^\/cards\/([^/]+)\/([^/]+)$/.exec(u.pathname), call = /^\/api\/packs\/([^/]+)(\/.*)$/.exec(u.pathname);
    if (u.pathname === '/') return send('text/html', '<!doctype html><meta charset="utf-8"><button id="edit">编辑</button><main id="root"></main><script src="/cards.js"></script><script>createCards({ root: document.getElementById("root"), button: document.getElementById("edit"), api: "/api/cards", assets: "/cards", packs: "/api/packs" });</script>');
    if (u.pathname === '/cards.js') return send('text/javascript', await readFile(path.join(plat, 'web', 'cards.js')));
    if (own) return send(own[2].endsWith('.js') ? 'text/javascript' : 'image/svg+xml', await readFile(await store.asset(own[1], own[2])).catch(() => ''));
    let raw = ''; for await (const b of req) raw += b;
    const change = raw ? JSON.parse(raw) : null;
    if (change?.on) { await held; log.push('存下'); }
    if (call) log.push('要数据');
    const r = call ? await store.call(call[1], { method: req.method, path: call[2] }) : u.pathname === '/api/cards' ? await store.handle(req.method, change) : { status: 404, body: null };
    send('application/json', JSON.stringify(r.body), r.status);
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const page = await browser.newPage(); page.setDefaultTimeout(8000);
  try {
    await page.goto(`http://127.0.0.1:${srv.address().port}/`);
    await page.waitForSelector('#edit[data-cards-fresh]');
    await page.click('#edit'); await page.locator('.cards-item input').check();
    await page.waitForFunction(() => document.title === '载入了');
    await page.evaluate(() => fetch('/cards.js').then(r => r.text()));   // 后发的请求都回来了：要抢先的话早就到了
    letGo();
    await page.waitForFunction(() => /拿到1/.test(document.getElementById('root').textContent));
    assert.deepEqual(log, ['存下', '要数据']);
  } finally { letGo(); await page.close(); store.close(); srv.closeAllConnections(); srv.close(); await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});
