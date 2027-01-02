// 手机上存着的外壳和电脑上的差了一版：页面旧、脚本新（或反过来）都要起得来，不停在转圈；真救不回来的说明白、给重试，不来回重载
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { openBrowser, untilIn } from './_browser.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const browser = await openBrowser();
test.after(() => browser?.close());
const opt = { timeout: 90000, skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' };

// 造两版外壳：新版的页面比旧版多一个元素 #newbie，新脚本一上来就要用它；旧版页面有 #oldie，旧脚本要用它
async function setup(t) {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-skew-')), home = path.join(top, 'home'), chats = path.join(top, 'chats'), self = path.join(top, 'platform'), web = path.join(self, 'web');
  for (const d of [home, chats, self]) await mkdir(d, { recursive: true });
  // 外壳从 server.mjs 自己所在的目录发：整个平台拷一份，改的是拷贝里的
  for (const d of ['web', 'tabs', 'lib', 'core', 'bin', 'server.mjs', 'catbox.json', 'tools.json', 'package.json']) await cp(path.join(plat, d), path.join(self, d), { recursive: true });
  const { createCatbox } = await import(pathToFileURL(path.join(self, 'server.mjs')));
  await writeFile(path.join(home, 'roots.json'), '[]');
  const html = await readFile(path.join(web, 'shell.html'), 'utf8'), js = await readFile(path.join(web, 'shell.js'), 'utf8');
  const need = "const $ = id => document.getElementById(id);";
  assert.ok(js.includes(need) && html.includes('<main id="cols"'));
  const page = id => html.replace('<main id="cols"', `<i id="${id}" hidden></i><main id="cols"`), script = (id, how) => js.replace(need, () => `${need}\n${how === 'late' ? '' : `$('${id}').dataset.on = '1';`}`).replace('function redrawTree() {', x => `${x}\n  ${how === 'late' ? `$('${id}').dataset.on = '1';` : ''}`);
  const put = async (id, how) => { await writeFile(path.join(web, 'shell.html'), page(id)); await writeFile(path.join(web, 'shell.js'), script(id, how)); };
  await put('oldie');
  const box = createCatbox({ home, selfDir: self, chatsDir: chats, catboxDir: path.join(chats, '猫窝'), templatesDir: path.join(top, 'none'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } }), base = `http://127.0.0.1:${box.server.address().port}`;
  await ctx.addInitScript(() => localStorage.setItem('catbox-offline', '1'));
  t.after(async () => { await ctx.close(); box.server.closeAllConnections?.(); await new Promise(r => box.server.close(r)); await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
  const code = async () => (await (await ctx.request.get(`${base}/api/tree`)).json()).code.shell;
  const up = p => p.waitForFunction(() => document.querySelector('#tree .noresult, #tree .node') && !document.querySelector('#addroot[data-wait]'), null, { timeout: 15000 });
  const tags = p => p.evaluate(async () => { const c = await caches.open('catbox-offline-v1'), at = async u => (await c.match(location.origin + u))?.headers.get('X-Catbox-Tag') || ''; return [await at('/'), await at('/shell.js')]; });
  return { web, put, page, script, box, ctx, base, code, up, tags,
    // 先用旧版打开到整套都记上版本；再换成新版，手机知道了电脑上是新的、自己还没重载，就被划掉
    async aged() {
      const p = await ctx.newPage(), was = await code();
      await p.goto(base); await up(p); await p.evaluate(() => navigator.serviceWorker.ready.then(() => {})); await untilIn(p, () => caches.match('/__catbox-stamp').then(r => !!r));
      for (let i = 0; i < 20 && (await tags(p)).some(x => x !== was); i++) { await p.reload(); await up(p); await p.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))); }
      assert.deepEqual(await tags(p), [was, was], '旧的一套都存下了');
      await put('newbie');
      for (let i = 0; i < 400 && await code() === was; i++) await p.evaluate(() => new Promise(r => requestAnimationFrame(r)));
      const now = await code(); assert.notEqual(now, was);
      await p.evaluate(c => new Promise(r => { const m = new MessageChannel(); m.port1.onmessage = r; navigator.serviceWorker.controller.postMessage({ catbox: 'stamp', code: c }, [m.port2]); }), (await (await ctx.request.get(`${base}/api/tree`)).json()).code);
      await p.close();
      return { was, now };
    },
    // 新开一页，记下页面脚本报的错和载了几回
    async open(url = `${base}/?boot=1`, before) { const p = await ctx.newPage(), errs = [], loads = []; p.on('pageerror', e => errs.push(e.message)); p.on('domcontentloaded', () => loads.push(p.url())); await before?.(p); await p.goto(url).catch(() => {}); return { p, errs, loads }; },
  };
}

test('安卓冷启动拿存着的旧页面：脚本也给同一版的，起得来；后台取好新的，刷新后整套是新的', opt, async t => {
  const s = await setup(t), { now } = await s.aged();
  const { p, errs } = await s.open();
  await s.up(p);
  assert.deepEqual(errs, [], '页面和脚本是同一版，一个错都没有');
  await untilIn(p, async code => { const c = await caches.open('catbox-offline-v1'); for (const u of ['/', '/shell.js']) if ((await c.match(location.origin + u))?.headers.get('X-Catbox-Tag') !== code) return false; return true; }, now);
  const again = await s.open(); await s.up(again.p);
  assert.ok(await again.p.$('#newbie')); assert.deepEqual(again.errs, []);
});

test('存着的页面旧、脚本已经是新的：离线层不抢先拿旧页面，打开就是新的一套', opt, async t => {
  const s = await setup(t); const { now } = await s.aged();
  const pre = await s.ctx.newPage(); await pre.goto(`${s.base}/loading.svg`);
  await pre.evaluate(async ([js, code]) => { const c = await caches.open('catbox-offline-v1'); await c.put(`${location.origin}/shell.js`, new Response(js, { headers: { 'Content-Type': 'text/javascript', 'X-Catbox-Tag': code } })); }, [s.script('newbie'), now]);
  await pre.close();
  const { p, errs } = await s.open(); await s.up(p);
  assert.ok(await p.$('#newbie')); assert.deepEqual(errs, []);
});

for (const [name, html, js, how] of [['页面旧、脚本新', 'oldie', 'newbie'], ['页面新、脚本旧', 'newbie', 'oldie'], ['页面旧、脚本新，画左栏时才用到', 'oldie', 'newbie', 'late']]) test(`离线层没拦住的错版（${name}）：存着的整套换掉、只重载一次就起得来`, opt, async t => {
  const s = await setup(t); await s.aged();
  await s.put('newbie', how);
  // 存着的两份都不记版本、各是一版：离线层认不出来
  const pre = await s.ctx.newPage(); await pre.goto(`${s.base}/loading.svg`);
  await pre.evaluate(async ([h, j]) => { const c = await caches.open('catbox-offline-v1'); await c.put(`${location.origin}/`, new Response(h, { headers: { 'Content-Type': 'text/html' } })); await c.put(`${location.origin}/shell.js`, new Response(j, { headers: { 'Content-Type': 'text/javascript' } })); }, [s.page(html), s.script(js, how)]);
  await pre.close();
  const { p, errs, loads } = await s.open(); await p.waitForSelector('#newbie', { state: 'attached', timeout: 20000 }); await s.up(p);
  assert.ok(errs.length, '头一回确实错版了');
  assert.equal(loads.length, 2, loads.join());
  await p.waitForFunction(() => sessionStorage.getItem('catbox.healed') === null);   // 起来了就清掉记号，下回还能救
});

test('换了整套还是起不来：说没打开全、给重试，不来回重载；电脑好了点重试就起来', opt, async t => {
  const s = await setup(t);
  await writeFile(path.join(s.web, 'shell.js'), s.script('nobody'));
  const { p, loads } = await s.open(s.base);
  await p.waitForSelector('#tree .treefail', { timeout: 20000 });
  assert.match(await p.innerText('#tree .treefail'), /猫窝没打开全[\s\S]*重试/);
  assert.equal(loads.length, 2, '只自动重载一次');
  await s.put('newbie');
  await p.click('#tree .treefail button'); await p.waitForSelector('#newbie', { state: 'attached' }); await s.up(p);
});
