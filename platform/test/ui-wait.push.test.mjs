// 服务型页面连不上时的等待页：点了「启动服务」没起来要写一句为什么，不是点了没反应
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCatbox } from '../server.mjs';
import { openBrowser } from './_browser.mjs';
import { shellBox, until } from './_shell.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const browser = await openBrowser();
const ui = { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）', timeout: 60000 };
test.after(() => browser?.close());

test('等待页：点了启动，平台不让起（试用版）就写原因；起了没听上就写「没起来」', ui, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-wait-'));
  const home = path.join(top, 'home');
  await mkdir(home, { recursive: true });
  await writeFile(path.join(home, 'roots.json'), '[]');
  const box = createCatbox({ home, selfDir: plat, catboxDir: path.join(top, 'nest'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${box.server.address().port}`;
  const page = await browser.newPage();
  page.setDefaultTimeout(15000);
  let answer = { status: 400, body: { error: '试用版不起模板服务' } };
  await page.route('**/api/procs?*', r => r.fulfill({ contentType: 'application/json', body: JSON.stringify({ services: [{ owner: 'x', name: '小站', port: 1, managed: true, asleep: false }] }) }));
  await page.route('**/api/procs/start', r => r.fulfill({ status: answer.status, contentType: 'application/json', body: JSON.stringify(answer.body) }));
  try {
    await page.goto(`${base}/raw/catbox/tabs/wait/index.html?id=x&url=${encodeURIComponent('http://127.0.0.1:1/')}&lang=zh&pollMs=20`);
    await page.waitForSelector('#go:not([hidden])');
    await page.click('#go');
    await page.waitForSelector('#why:not([hidden])');
    assert.equal(await page.textContent('#why'), '试用版不起模板服务');
    answer = { status: 200, body: {} };
    await page.click('#go');
    await page.waitForFunction(() => document.getElementById('why').textContent === '没起来');
  } finally { await page.close(); box.server.closeAllConnections?.(); box.server.close(); await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
});

test('等待页：端口超范围、端口上是另一套的服务，写一句原因，不跳过去、不给启动', ui, async () => {
  const svc = http.createServer((_q, r) => { r.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); r.end('<h1>别套的数据</h1>'); });
  await new Promise(ok => svc.listen(0, '127.0.0.1', ok));
  const port = svc.address().port;
  const b = await shellBox([{ id: 'aa', name: '甲', tabs: [{ id: 'p', name: '页', url: `http://127.0.0.1:${port}/p` }], services: [{ name: '小站', port, command: 'echo ok' }] }]);
  const page = await browser.newPage();
  page.setDefaultTimeout(15000);
  await page.route('**/api/procs/owner?*', r => r.fulfill({ json: { foreign: true } }));
  try {
    await page.goto(`${b.base}/raw/catbox/tabs/wait/index.html?why=range&port=65979&lang=zh`);
    await page.waitForSelector('main:not([hidden])');
    assert.match(await page.textContent('#what'), /65979 超出范围/);
    assert.equal(await page.isVisible('#go'), false);
    await page.goto(`${b.base}/raw/catbox/tabs/wait/index.html?id=aa&lang=en&url=${encodeURIComponent(`http://127.0.0.1:${port}/p`)}`);
    await page.waitForSelector('main:not([hidden])');
    assert.match(await page.textContent('#what'), /another copy of CatBox/);
    assert.match(page.url(), /tabs\/wait/);
  } finally { await page.close(); await b.close(); svc.closeAllConnections(); svc.close(); }
});

test('等待页：网络恢复再探一次，服务已经在了就自己跳过去', ui, async () => {
  const svc = http.createServer((_q, r) => { r.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); r.end('<h1 id="ok">ok</h1>'); });
  await new Promise(ok => svc.listen(0, '127.0.0.1', ok));
  const target = `http://127.0.0.1:${svc.address().port}/p`;
  const b = await shellBox([{ id: 'aa', name: '甲' }]);
  const page = await browser.newPage();
  page.setDefaultTimeout(15000);
  let up = false;
  await page.route(`${new URL(target).origin}/**`, r => (up ? r.continue() : r.abort('connectionrefused')));
  try {
    await page.goto(`${b.base}/raw/catbox/tabs/wait/index.html?id=aa&lang=zh&url=${encodeURIComponent(target)}`);
    await page.waitForSelector('main:not([hidden])');
    up = true;
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await page.waitForSelector('#ok');
    assert.equal(page.url(), target);
  } finally { await page.close(); await b.close(); svc.closeAllConnections(); svc.close(); }
});

test('服务型页面：服务停掉后 SSE 与切走再切回都能切回等待页，服务启动中不误切', ui, async () => {
  const svc = http.createServer((q, r) => {
    r.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    r.end('<h1 id="ok">service-ok</h1>');
  });
  await new Promise(ok => svc.listen(0, '127.0.0.1', ok));
  const port = svc.address().port;
  const b = await shellBox([{
    id: 'aa', name: '甲',
    tabs: [{ id: 'p', name: '页', url: `http://127.0.0.1:${port}/p` }],
    services: [{ name: '小站', port, command: 'echo ok' }],
  }]);
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  page.setDefaultTimeout(15000);
  let state = { up: true, running: true, asleep: false };
  await page.route(`http://127.0.0.1:${port}/**`, r => (state.up ? r.continue() : r.abort('connectionrefused')));
  await page.route('**/api/procs/wake', r => r.fulfill({ json: { managed: true, up: state.up, woke: false } }));
  await page.route('**/api/procs?*', r => r.fulfill({ json: { services: [{ owner: 'aa', name: '小站', port, managed: true, up: state.up, running: state.running, asleep: state.asleep }] } }));
  try {
    await page.goto(b.base);
    await page.click('.node[data-id="aa"] .name');
    await page.waitForSelector('iframe[name="cb:aa|ui:页"]');
    const frameUrl = () => page.frames().find(f => f.name() === 'cb:aa|ui:页')?.url() || '';
    await until(() => frameUrl().startsWith(`http://127.0.0.1:${port}/p`), '首次进入加载到真页面');

    // 服务正在启动中（up: false, running: true）：收到 procs 事件不误切回等待页
    state = { up: false, running: true, asleep: false };
    const answered = page.waitForResponse(r => r.url().includes('/api/procs?'));
    b.box.events.emit('procs', { owner: 'aa', name: '小站' });
    await (await answered).finished();   // 外壳拿到这次的状态了，再过两帧看它切没切
    await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
    assert.ok(frameUrl().startsWith(`http://127.0.0.1:${port}/p`), `启动中不应误切：${frameUrl()}`);

    // 服务已停止/休眠（up: false, running: false）：收到 procs SSE 自动切回等待页
    state = { up: false, running: false, asleep: false };
    b.box.events.emit('procs', { owner: 'aa', name: '小站' });
    await until(() => frameUrl().includes('/raw/catbox/tabs/wait/index.html'), '收到 procs 事件后切回等待页');

    // 服务重新起来：等待页收到 procs 后自动换回真页面
    state = { up: true, running: true, asleep: false };
    b.box.events.emit('procs', { owner: 'aa', name: '小站' });
    await until(() => frameUrl().startsWith(`http://127.0.0.1:${port}/p`), '服务起来后等待页换回真页面');

    // 切走到设置页，服务再停掉，切回服务型页面：wakeFrame 收到 up: false 时切回等待页
    await page.click('#tabs [data-tkey="settings"]');
    state = { up: false, running: false, asleep: false };
    await page.click('#tabs [data-tkey="ui:页"]');
    await until(() => frameUrl().includes('/raw/catbox/tabs/wait/index.html'), '切走再切回且服务已停时切回等待页');
  } finally {
    await page.close();
    svc.closeAllConnections(); svc.close();
    await b.close();
  }
});

test('手机上存过的服务页，服务停了再打开：停在等待页，不跳回存着的旧页；电脑也连不上时存着的照旧能看', ui, async () => {
  const svc = http.createServer((_q, r) => { r.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); r.end('<h1 id="ok">ok</h1>'); });
  await new Promise(ok => svc.listen(0, '127.0.0.1', ok));
  const port = svc.address().port, target = `/svc/${port}/p`;
  const b = await shellBox([{ id: 'aa', name: '甲', tabs: [{ id: 'p', name: '页', url: `http://127.0.0.1:${port}/p` }] }]);
  const ctx = await browser.newContext();
  await ctx.addInitScript(() => localStorage.setItem('catbox-offline', '1'));
  const page = await ctx.newPage(); page.setDefaultTimeout(15000);
  const kept = () => page.evaluate(async t => !!(await caches.match(new URL(t, location.origin).href)), target);
  try {
    await page.goto(b.base);
    await page.waitForFunction(() => !!navigator.serviceWorker.controller);
    await page.goto(b.base + target); await page.waitForSelector('#ok');
    await until(kept, '服务页存下来');
    svc.closeAllConnections(); await new Promise(ok => svc.close(ok));
    const wait = `${b.base}/raw/catbox/tabs/wait/index.html?id=aa&lang=zh&url=${encodeURIComponent(target)}`;
    await page.goto(wait);
    await page.waitForSelector('main:not([hidden])');
    assert.match(page.url(), /tabs\/wait/);
    b.box.server.closeAllConnections(); b.box.server.close();
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await page.waitForSelector('#ok');
  } finally { await ctx.close(); await b.close(); svc.closeAllConnections(); svc.close(); }
});
