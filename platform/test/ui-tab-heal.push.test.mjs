// 平台自己的页（tabs/）：服务重启那一下页面脚本、或它引的模块没取到，自己重载救回来；一直取不到就写「没连上」给重试，不一直转圈、不来回重载
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCatbox } from '../server.mjs';
import { openBrowser } from './_browser.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const browser = await openBrowser();
test.after(() => browser?.close());
const opt = { timeout: 120000, skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' };
const PAGES = readdirSync(path.join(plat, 'tabs'), { withFileTypes: true }).filter(e => e.isDirectory()).map(e => e.name).filter(n => readdirSync(path.join(plat, 'tabs', n)).includes('index.html'));

async function setup(t) {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-heal-')), home = path.join(top, 'home'), chats = path.join(top, 'chats');
  for (const d of [home, chats]) await mkdir(d, { recursive: true });
  await writeFile(path.join(home, 'roots.json'), '[]');
  const box = createCatbox({ home, chatsDir: chats, catboxDir: path.join(chats, '猫窝'), templatesDir: path.join(top, 'none'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const ctx = await browser.newContext();
  t.after(async () => { await ctx.close(); box.server.closeAllConnections?.(); await new Promise(r => box.server.close(r)); await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
  return { ctx, base: `http://127.0.0.1:${box.server.address().port}` };
}
const url = (base, name, q = 'lang=zh') => `${base}/raw/catbox/tabs/${name}/index.html?${q}`;
// 这一页的主脚本和它直接引的第一个模块
async function scripts(ctx, base, name) {
  const html = await (await ctx.request.get(url(base, name))).text(), main = /<script type="module" src="([^"]+)"/.exec(html)?.[1];
  assert.ok(main, `${name} 有页面脚本`);
  const at = new URL(main, url(base, name)), js = await (await ctx.request.get(at.href)).text(), dep = /^import\s+(?:[^'"]*from\s+)?['"]([^'"]+)['"]/m.exec(js)?.[1];
  return [at.pathname, dep && new URL(dep, at).pathname].filter(Boolean);
}

test('每一页：主脚本、它引的模块第一次没取到，都自己救回来', opt, async t => {
  const { ctx, base } = await setup(t);
  assert.ok(PAGES.length >= 10);
  for (const name of PAGES) for (const file of await scripts(ctx, base, name)) {
    const p = await ctx.newPage(); let n = 0, loads = 0;
    p.on('domcontentloaded', () => loads++);
    await p.route(u => u.pathname === file, r => (++n === 1 ? r.abort() : r.continue()));
    await p.goto(url(base, name)).catch(() => {});
    await p.waitForFunction(() => history.state?.healed === 0 && document.readyState === 'complete', null, { timeout: 20000 }).catch(e => { throw new Error(`${name} 的 ${file} 没救回来：${e.message}`); });
    assert.equal(await p.$('.page-fail'), null, `${name} ${file}`);
    assert.equal(loads, 2, `${name} ${file}：只多载一回`);
    await p.close();
  }
});

test('一直取不到：重载三次就停，写没连上、给重试；取得到了点重试就好，英文页说英文', opt, async t => {
  const { ctx, base } = await setup(t);
  for (const [lang, said, again] of [['zh', '没连上', '重试'], ['en', 'Not connected', 'Retry']]) {
    const p = await ctx.newPage(); let bad = true, loads = 0;
    p.on('domcontentloaded', () => loads++);
    await p.route(u => /\/tabs\/settings\/settings\.js$/.test(u.pathname), r => (bad ? r.abort() : r.continue()));
    await p.goto(url(base, 'settings', `lang=${lang}`)).catch(() => {});
    await p.waitForSelector('.page-fail button:enabled');
    assert.equal(await p.textContent('.page-fail span'), said);
    assert.equal(await p.textContent('.page-fail button'), again);
    assert.equal(await p.$('.cb-loading'), null, '不留转圈');
    assert.equal(loads, 4, '打开一次、自动重载三次');
    bad = false;
    await p.click('.page-fail button');
    await p.waitForSelector('#modes [role=radio], #modes .pill');
    assert.equal(await p.$('.page-fail'), null);
    await p.close();
  }
});

test('整个服务正断着：翻译脚本、页面脚本全取不到也有兜底，等服务答得上了才重载', opt, async t => {
  const { ctx, base } = await setup(t), p = await ctx.newPage(); let down = true, pings = 0, early = 0;
  await p.route('**/*', r => {
    const u = new URL(r.request().url());
    if (r.request().isNavigationRequest()) { if (down && pings) early++; return r.continue(); }
    if (u.pathname === '/api/ping' && ++pings >= 3) down = false;
    return down ? r.abort() : r.continue();
  });
  await p.goto(url(base, 'settings')).catch(() => {});
  await p.waitForSelector('#modes .pill');
  assert.equal(early, 0, '服务没起来以前不重载');
  assert.equal(await p.$('.page-fail'), null);
});

// 外壳里的样子：这一页装在框里，断和连由外壳报（postMessage）
async function framed(ctx, base, name, block) {
  const p = await ctx.newPage();
  await p.route(u => u.pathname === '/outer', r => r.fulfill({ contentType: 'text/html', body: `<iframe style="width:800px;height:600px" src="${url(base, name)}"></iframe>` }));
  await block(p);
  await p.goto(`${base}/outer`, { waitUntil: 'commit' });
  await p.waitForSelector('iframe', { state: 'attached' });
  const net = on => p.evaluate(on => document.querySelector('iframe').contentWindow.postMessage({ catbox: 'offline', on }, '*'), on);
  const frame = () => p.frames().find(f => f.url().includes(`/tabs/${name}/`));
  return { p, net, frame };
}

test('样式没取到也自己重载，不留没样子的页', opt, async t => {
  const { ctx, base } = await setup(t), p = await ctx.newPage(); let n = 0;
  await p.route(u => /\/tabs\/tokens\/[\w-]+\.css$/.test(u.pathname), r => (++n === 1 ? r.abort() : r.continue()));
  await p.goto(url(base, 'tokens')).catch(() => {});
  await p.waitForFunction(() => history.state?.healed === 0 && document.readyState === 'complete' && [...document.styleSheets].some(s => /\/tabs\/tokens\//.test(s.href)));
  assert.equal(n, 2);
});

test('写了「没连上」以后又连上：外壳一说连上就自己载好，不用人点', opt, async t => {
  const { ctx, base } = await setup(t); let bad = true;
  const { p, net, frame } = await framed(ctx, base, 'settings', p => p.route(u => /\/tabs\/settings\/settings\.js$/.test(u.pathname), r => (bad ? r.abort() : r.continue())));
  await p.frameLocator('iframe').locator('.page-fail button:enabled').waitFor();
  bad = false; await net(false);
  await p.frameLocator('iframe').locator('#modes .pill').first().waitFor();
  assert.equal(await frame().$('.page-fail'), null);
});

test('断的时候脚本卡在半路、一直没回音：连上了重新载', opt, async t => {
  const { ctx, base } = await setup(t); let n = 0, asked; const hung = new Promise(r => { asked = r; });
  const { p, net } = await framed(ctx, base, 'settings', p => p.route(u => /\/tabs\/settings\/settings\.js$/.test(u.pathname), r => (++n === 1 ? asked() : r.continue())));
  await hung;
  // 页面的字都读完了、只差这个脚本：这时 readyState 已经是 interactive，照样算没载完
  await p.waitForFunction(() => document.querySelector('iframe').contentDocument.readyState === 'interactive');
  await net(true); await net(false);
  await p.frameLocator('iframe').locator('#modes .pill').first().waitFor({ timeout: 15000 });
  assert.ok(n >= 2);
});
