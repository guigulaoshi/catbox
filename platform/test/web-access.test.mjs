// 网页版访问密码：本机「设置 › 连接 › 网页版」开启/查看/重置/关闭固定密码，浏览器打开外网地址输密码登录（记入设备列表，错多次锁 1 分钟，外网接口拿不到密码）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import https from 'node:https';
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDevices } from '../lib/devices.mjs';
import { createPlatform } from '../lib/server.mjs';
import { selfTls } from '../lib/tls.mjs';
import { createCatbox } from '../server.mjs';
import { openBrowser } from './_browser.mjs';

const platRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const browser = await openBrowser();
test.after(() => browser?.close());

function reqHttps(port, p, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const r = https.request({ host: '127.0.0.1', port, path: p, method, headers, rejectUnauthorized: false }, res => {
      let d = ''; res.on('data', c => { d += c; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: d }));
    });
    r.on('error', reject);
    if (body) r.write(body);
    r.end();
  });
}

test('网页版密码逻辑：默认关闭、开启生成、大小写与连字符宽松匹配、重置作废旧密码、连错 5 次锁定 1 分钟', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-web-pw-'));
  let t = 1_000_000;
  try {
    const devices = createDevices({ file: path.join(top, 'devices.json'), now: () => t });
    assert.deepEqual(await devices.webInfo(), { enabled: false, password: '', at: 0 });
    assert.equal((await devices.pairPassword('anything', 'Mac Chrome')).ok, false);

    const on = await devices.setWeb({ enabled: true });
    assert.equal(on.enabled, true);
    assert.match(on.password, /^[2-9a-hjkmnpqrstuvwxyz]{4}-[2-9a-hjkmnpqrstuvwxyz]{4}-[2-9a-hjkmnpqrstuvwxyz]{4}$/);

    // 大小写、去连字符、带空格都认
    const loose = on.password.toUpperCase().replaceAll('-', ' ');
    const r1 = await devices.pairPassword(loose, 'Mac Chrome', { fp: 'Mac Chrome|Chrome/130' });
    assert.equal(r1.ok, true);
    assert.match(r1.token, /^[0-9a-f]{64}$/);
    assert.equal((await devices.list()).length, 1);

    // 连错 5 次锁定 60 秒
    for (let i = 0; i < 4; i++) assert.deepEqual(await devices.pairPassword('wrong-pass-0000', 'x'), { ok: false });
    const locked = await devices.pairPassword('wrong-pass-0000', 'x');
    assert.equal(locked.ok, false);
    assert.equal(locked.locked, true);
    assert.equal((await devices.pairPassword(on.password, 'x')).locked, true, '锁定期内对的密码也先挡住');
    t += 61_000;
    assert.equal((await devices.pairPassword(on.password, 'Mac Chrome', { oldToken: r1.token })).ok, true, '过 1 分钟解锁');

    // 一次并发发一大批也只能试 5 个：后面的即使猜对了也挡住
    const burst = await Promise.all([...Array.from({ length: 20 }, () => 'wrong-pass-0000'), on.password].map(p => devices.pairPassword(p, 'x')));
    assert.equal(burst.filter(r => !r.locked).length, 4, '锁定前只回 4 个「密码不对」');
    assert.equal(burst.at(-1).locked, true);
    t += 61_000;

    // 重置密码后旧密码作废
    const next = await devices.setWeb({ reset: true });
    assert.notEqual(next.password, on.password);
    assert.equal((await devices.pairPassword(on.password, 'x')).ok, false);
    assert.equal((await devices.pairPassword(next.password, 'x')).ok, true);

    // 关闭后新登录被拒，已配对凭据照常有效直到在设备里移除
    await devices.setWeb({ enabled: false });
    assert.equal((await devices.pairPassword(next.password, 'x')).ok, false);
  } finally {
    await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

test('重置密码：用密码登录的设备全部退出，用配对码连的、点重置的那台留着；以前连的分不清就不动、说有几台', async t => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-web-out-')), file = path.join(top, 'devices.json'); t.after(() => rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
  await writeFile(file, JSON.stringify({ devices: [{ id: 'old1', name: '以前的', hash: 'a'.repeat(64), at: 1, seen: 1 }] }));
  const devices = createDevices({ file }), ok = async x => !!(await devices.check(x));
  const { password, out } = await devices.setWeb({ enabled: true }); assert.equal(out, undefined, '头一次开不算换密码');
  const login = async () => (await devices.pairPassword(password, 'Chrome')).token, [a, b] = [await login(), await login()], phone = await devices.pair(devices.newCode(), '手机');
  const mine = (await devices.check(b)).id, gone = (await devices.check(a)).id;
  const got = await devices.setWeb({ reset: true, keep: mine });
  assert.deepEqual([got.out, got.unsure], [[gone], 1]);
  assert.deepEqual([await ok(a), await ok(b), await ok(phone)], [false, true, true]); assert.ok((await devices.list()).some(d => d.id === 'old1'));
  assert.equal(await devices.needSite(), true);
  // 只关、再开（密码没换）不踢人
  assert.equal((await devices.setWeb({ enabled: false })).out, undefined); assert.equal((await devices.setWeb({ enabled: true })).out, undefined); assert.ok(await ok(b));
  // 重置和用旧密码登录撞在一起：登录的要么没成，要么也被退出
  const [r, late] = await Promise.all([devices.setWeb({ reset: true }), devices.pairPassword(got.password, 'Chrome')]);
  assert.ok(!late.token || !(await ok(late.token)), '旧密码不留下能用的'); assert.ok(r.out.includes(mine));
});

test('没配对的请求只收几 KB、限时收完；配过对的设备照样传大内容；密码锁定只锁试错的那个地址', { timeout: 30000 }, async t => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-guest-'));
  const devices = createDevices({ file: path.join(top, 'devices.json') });
  const { site, server } = createPlatform({ devices, term: () => {}, root: platRoot, tls: await selfTls(path.join(top, 'tls')), guestMs: 50,
    handlers: [async ({ url, send, body }) => { if (url.pathname !== '/api/echo') return false; send(200, { size: (await body()).x.length }); return true; }] });
  await new Promise(r => site.listen(0, '127.0.0.1', r));
  t.after(async () => { server.close(); site.closeAllConnections(); site.close(); await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); });
  const port = site.address().port, json = { 'Content-Type': 'application/json', 'X-Catbox': '1' };
  for (const p of ['/api/devices/pin', '/api/devices/login']) {
    assert.equal((await reqHttps(port, p, { method: 'POST', headers: json, body: JSON.stringify({ pin: '1'.repeat(5000), password: '1'.repeat(5000) }) })).status, 413, p);
    // 说好有 100 字、只发一半就停住：到时限就回，不一直等
    const half = await new Promise((resolve, reject) => {
      const r = https.request({ host: '127.0.0.1', port, path: p, method: 'POST', headers: { ...json, 'Content-Length': 100 }, rejectUnauthorized: false }, res => { res.resume(); resolve(res.statusCode); r.destroy(); });
      r.on('error', reject);
      r.write('{');
    });
    assert.equal(half, 408, p);
  }
  const Cookie = `catbox_dev=${await devices.pair(devices.newCode(), 'x')}`;
  // 配过对的：分两截发，中间隔过没配对的时限
  const got = await new Promise((resolve, reject) => {
    const r = https.request({ host: '127.0.0.1', port, path: '/api/echo', method: 'POST', headers: { ...json, Cookie }, rejectUnauthorized: false }, res => { let d = ''; res.on('data', c => { d += c; }); res.on('end', () => resolve(d)); });
    r.on('error', reject);
    r.write(`{"x":"${'1'.repeat(1 << 20)}`);
    const late = https.request({ host: '127.0.0.1', port, path: '/api/devices/pin', method: 'POST', headers: { ...json, 'Content-Length': 100 }, rejectUnauthorized: false }, res => { res.resume(); r.end(`${'1'.repeat(1 << 20)}"}`); late.destroy(); });
    late.on('error', reject);
    late.write('{');
  });
  assert.deepEqual(JSON.parse(got), { size: 2 << 20 });
  const { password } = await devices.setWeb({ enabled: true });
  for (let i = 0; i < 5; i++) await devices.pairPassword('wrong-pass-0000', 'x', { from: '10.0.0.9' });
  assert.equal((await devices.pairPassword(password, 'x', { from: '10.0.0.9' })).locked, true);
  assert.equal((await devices.pairPassword(password, 'x', { from: '10.0.0.7' })).ok, true, '别的地址照常登录');
  // 从口子上进来的带着对方的地址
  for (let i = 0; i < 4; i++) assert.equal((await reqHttps(port, '/api/devices/login', { method: 'POST', headers: json, body: '{"password":"wrong-pass-0000"}' })).status, 403);
  assert.equal((await reqHttps(port, '/api/devices/login', { method: 'POST', headers: json, body: '{"password":"wrong-pass-0000"}' })).status, 429);
  assert.equal((await devices.pairPassword(password, 'x', { from: '127.0.0.1' })).locked, true);
});

test('网页版端到端：外网拿不到密码、浏览器输密码登录进猫窝，本机设置页可开启/重置/关闭且中英文正常', { skip: browser ? false : '没有无头浏览器' }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-web-e2e-'));
  const home = path.join(top, 'home'), root = path.join(top, 'root');
  await mkdir(home, { recursive: true });
  await mkdir(path.join(root, 'web'), { recursive: true });
  for (const f of ['pair.html', 'pair.js']) await copyFile(path.join(platRoot, 'web', f), path.join(root, 'web', f));
  await writeFile(path.join(root, 'web/real.html'), '<!doctype html><title>猫窝</title><p id="real">已登录猫窝</p>');
  const tls = await selfTls(path.join(home, 'tls'));
  const devices = createDevices({ file: path.join(home, 'devices.json') });
  const { server, site } = createPlatform({
    devices, term: () => {}, root, tls, sitePort: 4598, hosts: () => ['demo.ts.net'],
    pairPage: 'web/pair.html',
    open: { '/pair.js': 'web/pair.js' },
    pages: { '/': 'web/real.html' },
    handlers: [ctx => { if (ctx.url.pathname !== '/api/theme') return false; ctx.send(200, { lang: 'zh' }); return true; }],
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  await new Promise(r => site.listen(0, '127.0.0.1', r));
  const localPort = server.address().port, sitePort = site.address().port;

  // 另起一个完整 CatBox 测试设置页 UI（含中英文）
  const nest = path.join(top, 'nest'), uiHome = path.join(top, 'ui-home');
  await mkdir(path.join(nest, '.catbox'), { recursive: true });
  await mkdir(uiHome, { recursive: true });
  const uiTls = await selfTls(path.join(uiHome, 'tls'));
  const box = createCatbox({ home: uiHome, selfDir: platRoot, catboxDir: nest, tls: uiTls, sitePort: 4502, hosts: () => ['demo.ts.net'], agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const uiPort = box.server.address().port;

  try {
    // 1. 默认未开启：auth-mode 返回 password: false，外网拿不到 /api/devices/web
    const m0 = await reqHttps(sitePort, '/api/devices/auth-mode');
    assert.equal(m0.status, 200);
    assert.deepEqual(JSON.parse(m0.body), { password: false });
    assert.equal((await reqHttps(sitePort, '/api/devices/web')).status, 403);

    // 2. 本机开启网页版并拿密码；缺 X-Catbox: 1 时 GET /api/devices/web 与非 GET 方法均返 403
    assert.equal((await fetch(`http://127.0.0.1:${localPort}/api/devices/web`)).status, 403);
    for (const method of ['PUT', 'DELETE', 'PATCH']) {
      assert.equal((await fetch(`http://127.0.0.1:${localPort}/api/devices/web`, { method })).status, 403, `${method} 缺 X-Catbox: 1 应返 403`);
    }
    const on = await fetch(`http://127.0.0.1:${localPort}/api/devices/web`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' }, body: JSON.stringify({ enabled: true }),
    }).then(r => r.json());
    assert.equal(on.enabled, true);
    assert.equal(on.urls[0], 'https://demo.ts.net:4598/');
    assert.ok(on.password);
    assert.deepEqual(JSON.parse((await reqHttps(sitePort, '/api/devices/auth-mode')).body), { password: true });

    // 3. 浏览器打开外网地址：自动切到「密码」模式，错密码提示错误，对密码直进猫窝并记入设备列表
    const ctx = await browser.newContext({ ignoreHTTPSErrors: true });
    const page = await ctx.newPage();
    await page.goto(`https://127.0.0.1:${sitePort}/?lang=zh`);
    await page.waitForSelector('#pw:visible', { timeout: 5000 });
    // 浏览器里没有「换电脑」；安卓 App 里（有原生桥）落到这页要能换电脑
    assert.equal(await page.locator('#hosts').isVisible(), false);
    // 说清密码、配对码去哪看：第一次连的人不用猜
    assert.match(await page.locator('#how').textContent(), /网页版/);
    await page.click('#tab-pin');
    assert.match(await page.locator('#how').textContent(), /连一台新的/);
    await page.click('#tab-pw');
    const app = await ctx.newPage();
    await app.addInitScript(() => { window.__catboxKey = 'k'; window.CatboxAndroid = { callSync: (...a) => { window.__called = a; return '{"ok":true}'; } }; });
    await app.goto(`https://127.0.0.1:${sitePort}/?lang=zh`);
    await app.getByRole('button', { name: '换电脑' }).click();
    assert.deepEqual(await app.evaluate(() => window.__called), ['host.choose', '{}', 'k']);
    await app.close();
    const shell = await ctx.newPage();
    await shell.addInitScript(() => { window.catbox = { hosts: { use: id => { window.__used = id; } } }; });
    await shell.goto(`https://127.0.0.1:${sitePort}/?lang=zh`);
    await shell.getByRole('button', { name: '回到本机' }).click();
    assert.equal(await shell.evaluate(() => window.__used), 'local');
    await shell.close();
    await page.fill('#pw', 'bad-pass-0000');
    await page.click('#go');
    await page.waitForFunction(() => /密码不对/.test(document.getElementById('err')?.textContent || ''), null, { timeout: 5000 });
    await page.fill('#pw', on.password);
    await page.click('#go');
    await page.waitForSelector('#real', { timeout: 5000 });
    assert.equal((await devices.list()).length, 1);

    // 登录进来的浏览器跟本机一样能看网页版设置（但缺 X-Catbox: 1 仍返 403）
    assert.equal(await page.evaluate(() => fetch('/api/devices/web').then(r => r.status)), 403);
    assert.equal(await page.evaluate(() => fetch('/api/devices/web', { headers: { 'X-Catbox': '1' } }).then(r => r.status)), 200);

    // 切换到「配对码」标签仍能用 6 位配对码登录，同时验证英文登录页标题为 CatBox
    const ctxPin = await browser.newContext({ ignoreHTTPSErrors: true });
    const pagePin = await ctxPin.newPage();
    await pagePin.goto(`https://127.0.0.1:${sitePort}/?lang=en`);
    await pagePin.waitForSelector('#tab-pin:visible', { timeout: 5000 });
    assert.equal(await pagePin.title(), 'CatBox', '英文登录页标题为 CatBox');
    const code = devices.newCode(), pin6 = devices.pinOf(code);
    await pagePin.goto(`https://127.0.0.1:${sitePort}/?lang=zh`);
    await pagePin.waitForSelector('#tab-pin:visible', { timeout: 5000 });
    await pagePin.click('#tab-pin');
    await pagePin.waitForSelector('#pin:visible', { timeout: 5000 });
    await pagePin.fill('#pin', pin6);
    await pagePin.click('#go');
    await pagePin.waitForSelector('#real', { timeout: 5000 });
    await ctxPin.close();

    // 电脑上重置：用密码登录的那个浏览器当场退出，回到登录页；用配对码连的照常
    const reset = await fetch(`http://127.0.0.1:${localPort}/api/devices/web`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' }, body: JSON.stringify({ reset: true }) }).then(r => r.json());
    assert.ok(reset.out >= 1 && reset.unsure === 0, JSON.stringify(reset)); assert.notEqual(reset.password, on.password);
    assert.equal((await devices.list()).length, 1, '只剩用配对码连的那台');
    await page.goto(`https://127.0.0.1:${sitePort}/?lang=zh`); await page.waitForSelector('#pw:visible', { timeout: 5000 });
    // 说清为什么要重新登录；头一次来的不说
    assert.equal(await page.locator('#why:visible').textContent(), '访问密码换过了，要重新登录。');
    await page.goto(`https://127.0.0.1:${sitePort}/?lang=en`); await page.waitForSelector('#pw:visible', { timeout: 5000 });
    assert.match(await page.locator('#why:visible').textContent(), /^The access password was changed\./);
    if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/pair-why.png` });
    // 英文登录页不留中文
    const ctxEn = await browser.newContext({ ignoreHTTPSErrors: true });
    const pageEn = await ctxEn.newPage();
    await pageEn.goto(`https://127.0.0.1:${sitePort}/?lang=en`);
    await pageEn.waitForSelector('#pw:visible', { timeout: 5000 });
    const enBody = await pageEn.textContent('main');
    assert.equal(await pageEn.locator('#why').isVisible(), false);
    assert.match(enBody, /Connect to CatBox/);
    assert.match(enBody, /Password/);
    assert.doesNotMatch(enBody, /[\u4e00-\u9fff]/, '英文登录页不留中文');
    await ctxEn.close();
    await ctx.close();

    // 锁着时刷新登录页：接着倒数，按钮还是灰的；没锁时不带剩余秒数
    assert.deepEqual(JSON.parse((await reqHttps(sitePort, '/api/devices/auth-mode')).body), { password: true });
    const ctxLock = await browser.newContext({ ignoreHTTPSErrors: true }), pageLock = await ctxLock.newPage();
    for (let i = 0; i < 5; i++) await reqHttps(sitePort, '/api/devices/login', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' }, body: '{"password":"wrong-pass-0000"}' });
    const mode = JSON.parse((await reqHttps(sitePort, '/api/devices/auth-mode')).body);
    assert.ok(mode.password && mode.retryAfter > 0 && mode.retryAfter <= 60, JSON.stringify(mode));
    await pageLock.goto(`https://127.0.0.1:${sitePort}/?lang=zh`); await pageLock.waitForSelector('#pw:visible', { timeout: 5000 });
    assert.match(await pageLock.textContent('#err'), /密码错太多次，请 \d+ 秒后再试/);
    await pageLock.fill('#pw', reset.password); assert.equal(await pageLock.locator('#go').isDisabled(), true);
    await ctxLock.close();

    // 4. 本机「设置 › 连接 › 网页版」卡片交互（开启 → 展示地址与密码 → 重置密码 → 英文无残留中文）
    const sp = await browser.newPage({ viewport: { width: 1000, height: 700 } });
    // 两台同名的：各写地址尾段，分得清该移除哪台
    for (const from of ['100.64.0.7', '192.168.1.23']) await box.devices.pair(box.devices.newCode(), 'Mac Chrome', { from });
    await sp.goto(`http://127.0.0.1:${uiPort}/raw/catbox/tabs/settings/index.html#conn`);
    await sp.waitForFunction(() => document.querySelectorAll('#devices .int-row').length === 2);
    const rows = await sp.locator('#devices .int-val').allTextContents();
    assert.match(rows[0], /^上次连 .+ · 地址尾段 7$/); assert.match(rows[1], /^上次连 .+ · 地址尾段 23$/);
    if (process.env.SHOTS) { await sp.locator('#devices').scrollIntoViewIfNeeded(); await sp.screenshot({ path: `${process.env.SHOTS}/devices.png` }); }
    // 移除点第一下：说一句存着的对话要等它再连上才清得掉；只剩一台、没开网页版的说清 10 分钟
    await sp.locator('#devices .int-btn.quiet').first().click();
    assert.equal(await sp.textContent('#devices .dev-note'), '它上面存着的对话，要等它再连上一次才清得掉');
    await sp.locator('#devices .int-btn.sure').click();
    await sp.waitForFunction(() => document.querySelectorAll('#devices .int-row').length === 1);
    await sp.locator('#devices .int-btn.quiet').click();
    assert.match(await sp.textContent('#devices .dev-note'), /移除后 10 分钟内再连上一次才清得掉/);
    await sp.waitForSelector('#sec-web:not([hidden])', { timeout: 5000 });
    await sp.waitForFunction(() => /未开启/.test(document.getElementById('web-access')?.textContent || ''), null, { timeout: 5000 });
    await sp.click('#web-acts button');
    await sp.waitForSelector('#web-access .web-pw', { timeout: 5000 });
    const pw1 = (await sp.textContent('#web-access .web-pw')).trim();
    assert.match(pw1, /^[2-9a-hjkmnpqrstuvwxyz]{4}-[2-9a-hjkmnpqrstuvwxyz]{4}-[2-9a-hjkmnpqrstuvwxyz]{4}$/);
    assert.match(await sp.textContent('#web-access'), /https:\/\/demo\.ts\.net:4502\//);
    await sp.click('#web-access button:has-text("重置密码")');
    await sp.waitForFunction(old => {
      const cur = document.querySelector('#web-access .web-pw')?.textContent?.trim();
      return !!cur && cur !== old;
    }, pw1, { timeout: 5000 });
    assert.match(await sp.textContent('#web-access'), /已重置，没有别的设备是用密码登录的/);
    // 有用密码登录的、有以前连的：说清退出几台、几台没动；整句看得全
    await sp.route('**/api/devices/web', async r => (r.request().method() === 'POST' ? r.fulfill({ json: { enabled: true, password: 'x', out: 2, unsure: 1 } }) : r.continue()));
    await sp.click('#web-access button:has-text("重置密码")');
    await sp.waitForFunction(() => /2 台用密码登录的设备退出了/.test(document.getElementById('web-access').textContent));
    assert.match(await sp.textContent('#web-access'), /还有 1 台是以前连的，分不清/);
    assert.match(await sp.textContent('#web-access'), /退出的设备上存着的对话，要等它再连上一次才清得掉/);
    assert.ok(await sp.$$eval('#web-access .web-note', l => l.every(x => x.scrollWidth <= x.clientWidth + 1)));

    // 英文设置页检查
    await sp.goto(`http://127.0.0.1:${uiPort}/raw/catbox/tabs/settings/index.html?lang=en#conn`);
    await sp.waitForSelector('#web-access .web-pw', { timeout: 5000 });
    const webSecText = await sp.textContent('#sec-web');
    assert.match(webSecText, /Web access/);
    assert.match(webSecText, /Copy link & password/);
    assert.match(webSecText, /Turn off/);
    assert.match(webSecText, /Reset password/);
    assert.doesNotMatch(webSecText, /[\u4e00-\u9fff]/, '英文设置页网页版卡片不留中文');
    await sp.click('#web-access button:has-text("Reset password")');
    await sp.waitForFunction(() => /2 devices that signed in/.test(document.getElementById('web-access').textContent));
    assert.doesNotMatch(await sp.textContent('#sec-web'), /[\u4e00-\u9fff]/, '重置后的说明也有英文');
    await sp.setViewportSize({ width: 390, height: 800 });
    assert.ok(await sp.$$eval('.web-note', l => l.length === 4 && l.every(x => { const r = document.createRange(); r.selectNodeContents(x); const b = r.getBoundingClientRect(), box = x.closest('.int-list').getBoundingClientRect(); return b.left >= box.left && b.right <= box.right; })), '手机上整句看得全');
    await sp.screenshot({ path: process.env.SHOT || path.join(top, 's.png') });
    await sp.close();
  } finally {
    server.closeAllConnections?.(); server.close();
    site.closeAllConnections?.(); site.close();
    box.server.closeAllConnections?.(); box.server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
