// iPhone 主屏幕 App：没配对给配对页（不露 JSON）、图标和 manifest 不配对也能拿、6 位码配对（连错限次）、Tailscale 正规证书按 SNI 给。
import { test } from 'node:test';
import { existsSync } from 'node:fs';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { createDevices } from '../lib/devices.mjs';
import { createPlatform } from '../lib/server.mjs';
import { selfTls, createTailscaleTls } from '../lib/tls.mjs';

const platRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('6 位配对码：对上发凭据、用过作废；一个地址连错 10 次只挡它自己，码和配对地址照样能用', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'pin-'));
  try {
    const devices = createDevices({ file: path.join(top, 'devices.json') });
    const code = devices.newCode(), pin = devices.pinOf(code);
    assert.match(pin, /^\d{6}$/);
    assert.match(await devices.pairPin(pin, 'iPhone Safari'), /^[0-9a-f]{64}$/);
    assert.equal(await devices.pairPin(pin, 'iPhone Safari'), '', '用过的码作废');
    const code2 = devices.newCode(), pin2 = devices.pinOf(code2);
    const wrong = pin2 === '000000' ? '000001' : '000000';
    for (let i = 0; i < 10; i++) assert.equal(await devices.pairPin(wrong, 'x', { from: '10.0.0.9' }), '');
    await assert.rejects(devices.pairPin(pin2, 'x', { from: '10.0.0.9' }), { status: 429 });
    assert.match(await devices.pairPin(pin2, 'iPhone', { from: '10.0.0.7' }), /^[0-9a-f]{64}$/, '别的地址不受影响');
    const code3 = devices.newCode(), pin3 = devices.pinOf(code3);
    for (let i = 0; i < 10; i++) await devices.pairPin(pin3 === '000000' ? '000001' : '000000', 'x', { from: '10.0.0.8' });
    assert.match(await devices.pair(code3, 'x'), /^[0-9a-f]{64}$/, '配对地址不因别人试错作废');
  } finally { await rm(top, { recursive: true, force: true }); }
});

test('换着地址试配对码、密码：总数多了只一个个慢慢看，拿着对的那个人先轮到，不被锁', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'pin-wide-'));
  try {
    const slow = [];
    const devices = createDevices({ file: path.join(top, 'devices.json'), later: fn => { slow.push(fn); return {}; } });
    const { password } = await devices.setWeb({ enabled: true });
    const code = devices.newCode(), pin = devices.pinOf(code), wrong = pin === '000000' ? '000001' : '000000';
    for (const [bad, good, ok] of [
      [from => devices.pairPin(wrong, 'x', { from }), from => devices.pairPin(pin, 'x', { from }), r => /^[0-9a-f]{64}$/.test(r)],
      [from => devices.pairPassword('wrong-pass-0000', 'x', { from }), from => devices.pairPassword(password, 'x', { from }), r => r.ok],
    ]) {
      for (let i = 0; i < 30; i++) await bad(`10.1.0.${i}`);
      assert.equal(slow.length, 0, '没到总数以前不减速');
      let seen = 0;
      const rest = Array.from({ length: 5 }, (_, i) => bad(`10.1.0.${i}`).then(() => { seen++; }));
      const mine = good('10.0.0.5');
      assert.equal(slow.length, 1, '后面的排着队，一次只看一个');
      slow.shift()();
      assert.ok(ok(await mine), '没错过的先轮到');
      assert.equal(seen, 0);
      for (let i = 0; i < 5; i++) slow.shift()();
      await Promise.all(rest);
      slow.length = 0;
    }
  } finally { await rm(top, { recursive: true, force: true }); }
});

test('配对只按旧 Cookie 换记录：同型号另一台手机不顶掉已有设备，带旧 Cookie 才原地替换', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'dedupe-'));
  try {
    const file = path.join(top, 'devices.json');
    const ua = 'Mozilla/5.0 (Linux; Android 17; Pixel 7 Pro Build/CP3A; wv) AppleWebKit/537.36';
    const devices = createDevices({ file });
    const t1 = await devices.pair(devices.newCode(), 'Pixel 7 Pro', { fp: `Pixel 7 Pro|${ua}` });
    assert.ok(t1);
    const id1 = (await devices.list())[0].id;
    // 无旧 Cookie 的同型号第二台设备：保留两台，不顶掉第一台
    const t2 = await devices.pair(devices.newCode(), 'Pixel 7 Pro', { fp: `Pixel 7 Pro|${ua}` });
    assert.ok(t2);
    assert.equal((await devices.list()).length, 2);
    assert.ok(await devices.check(t1), '第一台凭据仍有效');
    // 带旧 Cookie 重新配对：原地替换并沿用编号
    const t3 = await devices.pair(devices.newCode(), 'Pixel 7 Pro', { fp: `Pixel 7 Pro|${ua}`, oldToken: t1 });
    assert.ok(t3);
    const list = await devices.list();
    assert.equal(list.length, 2);
    assert.equal(list[0].id, id1);
    assert.equal(await devices.check(t1), null);
    assert.ok(await devices.check(t3));
  } finally { await rm(top, { recursive: true, force: true }); }
});

test('列表按指纹里的浏览器标识重新起名（老记录也显示机型）', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'dedupe-'));
  try {
    const file = path.join(top, 'devices.json');
    const ua = 'Mozilla/5.0 (Linux; Android 17; Pixel 7 Pro Build/CP3A; wv) AppleWebKit/537.36';
    await writeFile(file, JSON.stringify({ devices: [{ id: 'old1', name: '安卓 Chrome', fp: `安卓 Chrome|${ua}`, hash: 'x', at: 1, seen: 1 }] }));
    const devices = createDevices({ file });
    assert.equal((await devices.list())[0].name, 'Pixel 7 Pro', '老记录也显示机型');
  } finally { await rm(top, { recursive: true, force: true }); }
});

test('外网口：没配对给配对页和公开文件，输码配对后放行', async () => {
  const https = await import('node:https');
  const top = await mkdtemp(path.join(tmpdir(), 'pwa-')), home = path.join(top, 'home');
  await mkdir(home, { recursive: true });
  const tls = await selfTls(path.join(home, 'tls'));
  const devices = createDevices({ file: path.join(home, 'devices.json') });
  const { site } = createPlatform({
    devices, term: () => {}, root: platRoot, tls, sitePort: 4599, pairPage: 'web/pair.html',
    open: { '/pair.js': 'web/pair.js', '/manifest.webmanifest': 'web/manifest.webmanifest', '/icons/apple-touch-icon.png': 'web/icons/apple-touch-icon.png' },
    pages: { '/': 'web/shell.html' },
    handlers: [ctx => { if (ctx.url.pathname !== '/api/live') return false; ctx.res.writeHead(200); ctx.res.write('在'); return true; }, ctx => { if (ctx.url.pathname !== '/api/whoami') return false; ctx.send(200, { remote: ctx.remote }); return true; }],
  });
  await new Promise(r => site.listen(0, '127.0.0.1', r));
  const port = site.address().port;
  const req = (p, { method = 'GET', headers = {}, body = '' } = {}) => new Promise((resolve, reject) => {
    const r = https.request({ host: '127.0.0.1', port, path: p, method, headers, rejectUnauthorized: false }, res => { let d = ''; res.on('data', x => { d += x; }); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: d })); });
    r.on('error', reject); r.end(body);
  });
  try {
    const page = await req('/', { headers: { Accept: 'text/html' } });
    assert.equal(page.status, 200);
    assert.match(page.body, /连接猫窝/, '没配对打开页面给配对页');
    assert.equal((await req('/api/tree')).status, 403, '接口照旧拦');
    const mf = await req('/manifest.webmanifest');
    assert.equal(mf.status, 200);
    assert.equal(JSON.parse(mf.body).display, 'standalone');
    assert.equal((await req('/icons/apple-touch-icon.png')).headers['content-type'], 'image/png');
    const pin = devices.pinOf(devices.newCode());
    const post = body => req('/api/devices/pin', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Catbox': '1', 'User-Agent': 'iPhone Safari/604' }, body: JSON.stringify(body) });
    assert.equal((await post({ pin: '123' })).status, 403);
    const ok = await post({ pin });
    assert.equal(ok.status, 200);
    const cookie = String(ok.headers['set-cookie']?.[0] || '').split(';')[0];
    assert.match(cookie, /^catbox_dev=[0-9a-f]{64}$/);
    const shell = await req('/', { headers: { Accept: 'text/html', Cookie: cookie } });
    assert.match(shell.body, /manifest\.webmanifest/, '配对后进猫窝本身，页面带主屏幕 App 的 manifest');
    assert.doesNotMatch(shell.body, /连接猫窝/);
    // 配对过的设备交给各路由时标着是外面来的（权限跟本机一样，只是有的页面据此换说法）
    assert.equal(JSON.parse((await req('/api/whoami', { headers: { Cookie: cookie } })).body).remote, true);
    // 移除这台：开着的长连接当场断，不等它自己断
    const live = https.request({ host: '127.0.0.1', port, path: '/api/live', headers: { Cookie: cookie }, rejectUnauthorized: false }); live.on('error', () => {}); live.end();
    const stream = await new Promise(r => live.once('response', r)); stream.on('error', () => {});
    await new Promise(r => stream.once('data', r));
    const cut = new Promise(r => stream.once('close', r));
    const other = await post({ pin: devices.pinOf(devices.newCode()) }), otherCookie = String(other.headers['set-cookie']?.[0] || '').split(';')[0];
    const gone = (await devices.check(cookie.split('=')[1])).id;
    await req('/api/devices/remove', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Catbox': '1', Cookie: otherCookie }, body: JSON.stringify({ id: gone }) });
    await cut;
    assert.equal((await req('/api/whoami', { headers: { Cookie: cookie } })).status, 403);
    // 被移除的拿着旧凭据回登录页：说得出原因；没带、乱编的不说；重新配上就不再说
    const why = async (...c) => JSON.parse((await req('/api/devices/auth-mode', { headers: c.length ? { Cookie: c[0] } : {} })).body).why;
    assert.deepEqual([await why(cookie), await why(), await why(`catbox_dev=${'a'.repeat(64)}`), await why(otherCookie)], ['removed', undefined, undefined, undefined]);
    // iPad 的 Safari 把自己报成 Mac：登录页说是触屏的，记成 iPad、算手机；真 Mac 不算，别的系统说了也不改名
    const mac = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15', win = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130.0 Safari/537.36';
    const join = async (ua, more, Cookie = '') => req('/api/devices/pin', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Catbox': '1', 'User-Agent': ua, Cookie }, body: JSON.stringify({ pin: devices.pinOf(devices.newCode()), ...more }) });
    await devices.remove((await devices.check(otherCookie.split('=')[1])).id);
    await join(mac, {}); await join(win, { touch: true });
    assert.equal(await devices.hasPhone(), false);
    await join(mac, { touch: true }, cookie);
    assert.equal(await devices.hasPhone(), true);
    assert.equal(await why(cookie), undefined);
    // 名字都不一样：不给地址；来了同名的，两台都给地址尾段，只给最后一段；自己那台标出来
    assert.deepEqual((await devices.list()).map(d => [d.name, d.tail]), [['Mac Safari', undefined], ['Windows Chrome', undefined], ['iPad Safari', undefined]]);
    const two = String((await join(mac, {})).headers['set-cookie'][0]).split(';')[0];
    const seen = JSON.parse((await req('/api/devices', { headers: { Cookie: two } })).body).devices;
    assert.deepEqual(seen.map(d => [d.name, d.tail, d.me]), [['Mac Safari', '1', undefined], ['Windows Chrome', undefined, undefined], ['iPad Safari', undefined, undefined], ['Mac Safari', '1', true]]);
  } finally { await new Promise(r => site.close(r)); await rm(top, { recursive: true, force: true }); }
});

test('Tailscale 证书：在跑就签，快到期重签，没在跑沿用手上的，没有回空', { skip: existsSync('/usr/bin/openssl') ? false : '这台没有 /usr/bin/openssl 签测试证书' }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'ts-'));
  const host = 'mac.tailtest.ts.net';
  let state = 'Running', signed = 0, days = 90;
  const run = async (bin, args) => {
    if (bin !== 'tailscale') throw Object.assign(new Error('nope'), { code: 'ENOENT' });
    if (args[0] === 'status') return JSON.stringify({ BackendState: state, CertDomains: [host] });
    signed++;
    const [, , cert, , key] = args;
    await promisify(execFile)('/usr/bin/openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert, '-days', String(days), '-subj', `/CN=${host}`, '-addext', `subjectAltName=DNS:${host}`]);
    return '';
  };
  try {
    const ts = createTailscaleTls({ dir: top, run });
    const a = await ts.get();
    assert.equal(a.host, host);
    assert.equal(signed, 1);
    await ts.get();
    assert.equal(signed, 1, '还远没到期不重签');
    state = 'Stopped';
    assert.equal((await ts.get()).host, host, '没在跑沿用手上没过期的');
    state = 'Running'; days = 10;
    await writeFile(path.join(top, 'ts.crt'), ''); // 证书坏了也重签
    await ts.get();
    assert.equal(signed, 2);
    await ts.get();
    assert.equal(signed, 3, '30 天内到期的每次都让 Tailscale 续');
    const none = createTailscaleTls({ dir: path.join(top, 'empty'), run: async () => { throw Object.assign(new Error('x'), { code: 'ENOENT' }); } });
    assert.equal(await none.get(), null);
  } finally { await rm(top, { recursive: true, force: true }); }
});
