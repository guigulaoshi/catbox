// 手机上的离线缓存：没变的页面、脚本、图标直接用存着的，一趟都不跑；电脑上改了，打开就是新的；换图标、换皮肤照样跟着变
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCatbox } from '../server.mjs';
import { createSvcProxy } from '../lib/svc-proxy.mjs';
import { openBrowser, untilIn } from './_browser.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const browser = await openBrowser();
test.after(() => browser?.close());

test('没变的不再问电脑；电脑上改了代码、换了图标，再打开就是新的', { timeout: 90000, skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-swcache-')), home = path.join(top, 'home'), chats = path.join(top, 'chats'), self = path.join(top, 'platform'), tpl = path.join(top, 'templates', 'film');
  for (const d of [home, chats, self, tpl]) await mkdir(d, { recursive: true });
  for (const d of ['web', 'tabs', 'lib']) await cp(path.join(plat, d), path.join(self, d), { recursive: true });
  await cp(path.join(plat, 'catbox.json'), path.join(self, 'catbox.json'));
  await writeFile(path.join(home, 'roots.json'), '[]');
  await writeFile(path.join(tpl, 'template.json'), JSON.stringify({ name: '片子', icon: 'icon.svg' }));
  await writeFile(path.join(tpl, 'icon.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
  const box = createCatbox({ home, selfDir: self, chatsDir: chats, catboxDir: path.join(chats, '猫窝'), templatesDir: path.dirname(tpl), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const id = await box.tree.add({ name: '甲', template: 'film' });
  const lists = await Promise.all([1, 2, 3].map(() => fetch(`http://127.0.0.1:${box.server.address().port}/api/tree`).then(r => r.json())));
  assert.ok(lists.every(x => x.stamp && x.code.shell), '刚启动时几个一起来问，个个都拿到代码版本');
  const seen = [];
  box.server.prependListener('request', req => { const p = new URL(req.url, 'http://x').pathname; if (!/^\/(term\/)?api\/(?!templates\/icon)/.test(p) && !p.startsWith('/term/') && p !== '/sw.js') seen.push(p); });
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await ctx.addInitScript(() => localStorage.setItem('catbox-offline', '1'));
  const page = await ctx.newPage(), base = `http://127.0.0.1:${box.server.address().port}/`;
  const iconAt = () => page.evaluate(id => new URL(document.querySelector(`.node[data-id="${id}"] img.picon`).src).search, id);
  // 打开、等左栏和图标都出来
  const open = async () => { await page.goto(base); await page.waitForFunction(id => document.querySelector(`.node[data-id="${id}"] img.picon`)?.complete, id); await untilIn(page, () => caches.match('/__catbox-stamp').then(r => !!r)); };
  try {
    await open();
    await page.evaluate(() => navigator.serviceWorker.ready.then(() => {}));
    await open(); await open();
    // 还不知道代码版本时就存下的那几样，下次用到才重取、记上版本：多打开几次，都记上了再数。
    // 连着重开时图片直接从浏览器内存里拿、不经过离线层，另要一次
    const untagged = () => page.evaluate(async () => { const c = await caches.open('catbox-offline-v1'), stamp = await caches.match('/__catbox-stamp').then(r => r?.json()); return (await Promise.all(['/loading.svg', '/logo-box.png', '/logo-head.png', '/raw/catbox/web/vendor/marked.umd.js', '/raw/catbox/web/tables.js', '/raw/catbox/lib/agent/model-picker.js', '/raw/catbox/lib/agent/model-picker.css'].map(async u => { const r = await c.match(location.origin + u); return r?.headers.get('X-Catbox-Tag') ? '' : `${u}（${r ? '没记版本' : '没存'}，${JSON.stringify(stamp)}）`; }))).filter(Boolean); });
    // 框里的页也载完再开下一次，不然框里用的脚本还没取就换页了
    const framed = () => page.waitForFunction(() => [...document.querySelectorAll('iframe')].every(f => f.contentDocument?.readyState === 'complete'));
    for (let i = 0; i < 40 && (await untagged()).length; i++) { await open(); await framed(); await page.evaluate(() => Promise.all(['/logo-box.png', '/logo-head.png'].map(u => fetch(u, { cache: 'no-cache' })))); }
    assert.deepEqual(await untagged(), [], '用过的都记上了版本');
    await framed();
    seen.length = 0;
    await open();
    assert.deepEqual(seen.filter(p => p !== '/theme.css'), [], '再打开一次，页面、脚本、图标一趟都不跑');

    const was = await iconAt();
    await writeFile(path.join(tpl, 'icon.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="2"/>');
    await writeFile(path.join(self, 'tabs', 'dev', 'dev.js'), '// 改过');
    // 服务端的代码指纹两秒内用同一份：等它换了再打开
    const old = (await (await page.request.get(`${base}api/tree`)).json()).code.shell;
    for (let i = 0; i < 60 && (await (await page.request.get(`${base}api/tree`)).json()).code.shell === old; i++) await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
    seen.length = 0;
    await open();
    await untilIn(page, async code => (await (await caches.open('catbox-offline-v1')).match(`${location.origin}/shell.js`))?.headers.get('X-Catbox-Tag') === code, (await (await page.request.get(`${base}api/tree`)).json()).code.shell);
    assert.ok(seen.includes('/shell.js'), '外壳重新取过');
    await page.waitForFunction(id => document.querySelector(`.node[data-id="${id}"] img.picon`)?.complete, id);
    assert.notEqual(await iconAt(), was, '图标换了版本号');
  } finally {
    await ctx.close(); box.server.closeAllConnections?.(); box.server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('模板服务的脚本、图片没给版本号的：转发时补上，没变回 304；页面和接口照旧', async () => {
  const svc = http.createServer((req, res) => { const js = req.url === '/a.js'; res.writeHead(200, { 'Content-Type': js ? 'text/javascript' : 'application/json' }); res.end(js ? 'let a = 1;' : '{}'); });
  await new Promise(r => svc.listen(0, '127.0.0.1', r));
  const port = svc.address().port, proxy = createSvcProxy({ allowedPorts: async () => new Set([port]) });
  const front = http.createServer((req, res) => void proxy(req, res, new URL(req.url, 'http://x')));
  await new Promise(r => front.listen(0, '127.0.0.1', r));
  try {
    const at = `http://127.0.0.1:${front.address().port}/svc/${port}`, r = await fetch(`${at}/a.js`), tag = r.headers.get('etag');
    assert.equal(await r.text(), 'let a = 1;');
    assert.ok(tag);
    assert.equal((await fetch(`${at}/a.js`, { headers: { 'If-None-Match': tag } })).status, 304);
    assert.equal((await fetch(`${at}/b`)).headers.get('etag'), null);
  } finally { for (const s of [front, svc]) { s.closeAllConnections(); s.close(); } }
});
