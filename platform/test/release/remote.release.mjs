// 上线长程：从这台电脑连别的电脑上的猫窝（手机、另一台电脑连进来走的就是这条路）：连得上、看得到列表和状态、界面打得开；
// 在那边把一个睡着的按需服务叫起来、经 /svc/ 打开、再停掉、看状态跟着变；没配对的一律挡住，配过对的跟本机一样。
// 要先配对：在那台电脑「设置 › 连接 › 设备」点「连一台新的」，把地址和指纹交给 node platform/bin/release-test.mjs pair <地址> <指纹>。没配过的跳过。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openBrowser } from '../_browser.mjs';
import { readHosts, request, spkiPin } from './_remote.mjs';

const hosts = readHosts();
const sleep = ms => new Promise(r => setTimeout(r, ms));

test('配过至少一台别的电脑', { skip: hosts.length ? false : '没配过别的电脑（node platform/bin/release-test.mjs pair <配对地址> <证书指纹>）' }, () => {});

for (const h of hosts) {
  const go = (p, o = {}) => request(h.base, p, { cookie: h.cookie, pin: h.pin, ...o });

  test(`${h.name}：连得上，列表和电脑名拿得到`, async () => {
    const r = await go('/api/tree');
    assert.equal(r.status, 200, r.text.slice(0, 200));
    assert.ok(r.json.nodes?.some(n => n.id === 'catbox'), '列表里有猫窝');
    assert.ok(r.json.computer, '报了电脑名');
  });

  test(`${h.name}：没配对的一律挡住，配过对的跟本机一样`, async () => {
    assert.equal((await request(h.base, '/api/tree', { pin: h.pin })).status, 403, '没凭据拿不到列表');
    assert.equal((await request(h.base, '/api/tree', { pin: h.pin, cookie: '0'.repeat(64) })).status, 403, '假凭据拿不到列表');
    const page = await request(h.base, '/', { pin: h.pin, headers: { Accept: 'text/html' } });
    assert.ok(page.status === 200 && !/"nodes"/.test(page.text), '没配对打开首页给配对页');
    assert.equal((await go('/api/devices')).status, 200, '配过对的也能看设备列表');
    const mode = await request(h.base, '/api/devices/auth-mode', { pin: h.pin });
    assert.equal(mode.status, 200, '登录页能查是否开启密码登录');
    assert.equal(typeof mode.json?.password, 'boolean');
    assert.equal((await request(h.base, '/api/devices/login', { method: 'POST', pin: h.pin, body: { password: 'wrong-password-0000' } })).status, 403, '错密码登录被挡住');
    assert.equal((await go('/api/tree/add', { method: 'POST', body: {}, headers: { 'X-Catbox': '' } })).status, 403, '改东西要带本机标记');
  });

  test(`${h.name}：状态页的数据拿得到（后台服务、存储、用量、设置）`, async () => {
    for (const p of ['/api/procs', '/api/procs/quit', '/api/inventory?id=catbox', '/api/tokens', '/api/agents', '/api/theme']) {
      const r = await go(p, { timeout: 120000 });
      assert.equal(r.status, 200, `${p}：${r.text.slice(0, 200)}`);
      assert.ok(r.json && typeof r.json === 'object', `${p} 回的是 JSON`);
    }
  });

  test(`${h.name}：界面在无头浏览器里打得开，列表画出来、没有报错`, async t => {
    const browser = await openBrowser({ args: [`--ignore-certificate-errors-spki-list=${await spkiPin(h.base, h.pin)}`] });
    if (!browser) return t.skip('这台没装 Playwright');
    try {
      const ctx = await browser.newContext();
      const u = new URL(h.base);
      await ctx.addCookies([{ name: 'catbox_dev', value: h.cookie, domain: u.hostname, path: '/', secure: true, httpOnly: true, sameSite: 'Strict' }]);
      const page = await ctx.newPage(), errors = [];
      page.on('pageerror', e => errors.push(e.message));
      await page.goto(h.base + '/', { waitUntil: 'domcontentloaded', timeout: 60000 });
      await page.waitForFunction(() => document.querySelector('#tree')?.textContent.trim().length > 0, null, { timeout: 30000 });
      assert.deepEqual(errors, [], '页面没有报错');
      await page.goto(`${h.base}/raw/catbox/tabs/dev/index.html?id=catbox&lang=zh#res`, { waitUntil: 'domcontentloaded', timeout: 60000 });
      await page.waitForFunction(() => document.body.textContent.includes('主服务'), null, { timeout: 30000 });
    } finally { await browser.close(); }
  });

  test(`${h.name}：把睡着的按需服务叫起来、经 /svc/ 打开、再停掉，状态跟着变`, { timeout: 240000 }, async t => {
    const list = (await go('/api/procs')).json?.services || [];
    const s = list.find(x => x.managed && !x.running && !x.up);
    if (!s) return t.skip('那台电脑没有睡着的按需服务（装一个带 services 的模板再测）');
    const state = async () => (await go('/api/procs')).json?.services?.find(x => x.owner === s.owner && x.name === s.name) || {};
    try {
      const r = await go('/api/procs/start', { method: 'POST', body: { owner: s.owner, name: s.name } });
      assert.equal(r.status, 200, r.text);
      let now = {};
      for (let i = 0; i < 60 && !(now = await state()).up; i++) await sleep(1000);
      assert.ok(now.running && now.up, `起来了：${JSON.stringify(now)}`);
      const page = await go(`/svc/${s.port}/`, { headers: { Accept: 'text/html' } });
      assert.ok(page.status < 500, `经 /svc/${s.port}/ 打得开：${page.status}`);
    } finally {
      await go('/api/procs/stop', { method: 'POST', body: { owner: s.owner, name: s.name } });
    }
    let after = {};
    for (let i = 0; i < 30 && (after = await state()).up; i++) await sleep(1000);
    assert.ok(!after.running && !after.up, `停掉了：${JSON.stringify(after)}`);
  });
}
