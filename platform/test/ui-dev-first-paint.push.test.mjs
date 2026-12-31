// 「系统 › 待办」和「开发」是同一页（tabs/dev，view=todo 区分；「进行中」是开发里的一个页签）：数据还没回来时就该是自己那种样子，
// 不能先闪一下带「待办 / 代码 / 服务……」页签和「跑测试」按钮的另一种页面；进行中不等开发数据就画。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openBrowser } from './_browser.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const browser = await openBrowser();
test.after(() => browser?.close());

test('开发页：数据回来之前，待办页不露页签，开发页不露「待办」「服务」和「跑测试」；「进行中」不等开发数据', { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const types = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml' };
  const asked = [];
  const server = http.createServer(async (req, res) => {
    const p = new URL(req.url, 'http://x').pathname;
    // 数据一直不回：看的就是数据到之前那一下
    if (p === '/api/dev') { asked.push(p); return; }
    if (p === '/api/procs') asked.push(p);
    if (p.startsWith('/api/')) { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{}'); }
    let file = '';
    if (p.startsWith('/raw/catbox/')) file = path.join(plat, decodeURIComponent(p.slice(12)));
    else if (p === '/i18n.js') file = path.join(plat, 'web/i18n.js');
    else if (p === '/loading.svg') file = path.join(plat, 'web/loading.svg');
    else if (p === '/theme.css') { res.writeHead(200, { 'Content-Type': 'text/css' }); return res.end(''); }
    const body = file && await readFile(file).catch(() => null);
    if (!body) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    res.end(body);
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}/raw/catbox/tabs/dev/index.html`;
  const page = await browser.newPage({ viewport: { width: 600, height: 500 } });
  const seen = sel => page.$eval(sel, e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden'; }).catch(() => false);
  try {
    await page.goto(`${base}?id=demo&view=todo`, { waitUntil: 'domcontentloaded' });
    assert.equal(await seen('#subtabs'), false, '待办页一开始就没有页签');
    // 页面载完、已经在等开发数据：不等数据能画的都画了
    await page.waitForLoadState('load');
    await page.waitForFunction(() => document.readyState === 'complete');
    for (let i = 0; i < 100 && !asked.includes('/api/dev'); i++) await page.waitForTimeout(20);
    assert.ok(asked.includes('/api/dev'), '页面去取开发数据了');
    await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
    assert.equal(await seen('#subtabs'), false, '等着数据时也没有页签');

    // 旧地址 view=procs：打开「开发」停在「进行中」，开发数据没回来也照样取服务、画出来
    await page.goto(`${base}?id=demo&view=procs`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => !document.querySelector('#body .cb-loading'), null, { timeout: 3000 });
    assert.ok(asked.includes('/api/procs'), '开发数据没回来也照样取服务、画出来');
    assert.equal(await page.$eval('#subtabs [aria-selected="true"]', e => e.dataset.tab), 'procs', '停在「进行中」页签');

    await page.goto(`${base}?id=demo`, { waitUntil: 'domcontentloaded' });
    assert.equal(await seen('#subtabs [data-tab="todo"]'), false, '开发页一开始就没有「待办」页签');
    assert.equal(await seen('#subtabs [data-tab="procs"]'), true, '「进行中」在开发页的页签里');
    await page.waitForFunction(() => document.querySelector('#subtabs [aria-selected="true"]'), null, { timeout: 3000 });
    assert.notEqual(await page.$eval('#subtabs [aria-selected="true"]', e => e.dataset.tab), 'todo', '不等数据就选中了开发自己的页签');
  } finally {
    await page.close();
    server.closeAllConnections?.(); server.close();
  }
});

test('开发 › 代码：耗时趋势标题写最近几次就画几根，排满整行', { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const types = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml' };
  const runs = Array.from({ length: 30 }, (_, i) => ({ at: Date.now() - i * 3600e3, ok: i !== 4, pass: 10, fail: i === 4 ? 1 : 0, durationMs: 12000 + i * 100 }));
  const dev = { at: Date.now(), repo: '/tmp/x', branch: 'main', totalCommits: 1, worktrees: 0, uncommitted: { files: 0 }, unpushed: { commits: 0 }, recent: [], todos: [], tests: { configured: true, command: 'npm test', running: false, runs } };
  const server = http.createServer(async (req, res) => {
    const p = new URL(req.url, 'http://x').pathname;
    if (p === '/api/dev') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify(dev)); }
    if (p.startsWith('/api/')) { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{}'); }
    let file = '';
    if (p.startsWith('/raw/catbox/')) file = path.join(plat, decodeURIComponent(p.slice(12)));
    else if (p === '/i18n.js') file = path.join(plat, 'web/i18n.js');
    else if (p === '/loading.svg') file = path.join(plat, 'web/loading.svg');
    else if (p === '/theme.css') { res.writeHead(200, { 'Content-Type': 'text/css' }); return res.end(''); }
    const body = file && await readFile(file).catch(() => null);
    if (!body) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    res.end(body);
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const page = await browser.newPage({ viewport: { width: 1100, height: 700 } });
  try {
    await page.goto(`http://127.0.0.1:${server.address().port}/raw/catbox/tabs/dev/index.html?id=demo`);
    await page.waitForSelector('#subtabs [data-tab="tests"]');
    await page.click('#subtabs [data-tab="tests"]');
    await page.waitForSelector('.bars .bar');
    const got = await page.$eval('.bars', box => { const r = box.getBoundingClientRect(), bars = [...box.querySelectorAll('.bar')], last = bars.at(-1).getBoundingClientRect(); return { n: bars.length, gap: r.right - last.right }; });
    assert.equal(got.n, 30, '最近 30 次就画 30 根');
    assert.ok(got.gap < 30, `右边不留一大截空（空了 ${Math.round(got.gap)}px）`);
    // 只有一次时不撑满一整行
    dev.tests.runs = runs.slice(0, 1);
    await page.reload();
    await page.waitForSelector('#subtabs [data-tab="tests"]');
    await page.click('#subtabs [data-tab="tests"]');
    await page.waitForSelector('.bars .bar');
    const one = await page.$eval('.bars', box => box.querySelector('.bar').getBoundingClientRect().width / box.getBoundingClientRect().width);
    assert.ok(one < 0.1, `一根不撑满（占了 ${Math.round(one * 100)}%）`);
  } finally {
    await page.close();
    server.closeAllConnections?.(); server.close();
  }
});
