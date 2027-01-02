// 模板页面：主脚本第一次没取到（服务正重启），自己重载救回来；一直取不到写「没连上」给重试；本来就没有的文件不管。共用的那段在 web/tone.js，随 portable.json 同步进各模板
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openBrowser } from './_browser.mjs';

const tpls = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'templates');
const browser = await openBrowser();
test.after(() => browser?.close());
const opt = { timeout: 120000, skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' };
const PAGES = ['kidstudy/web', 'life/tasks/web', 'vibecut/engine/web', 'vibecut/web/recorder', 'trip-planner/app/dist', 'wechat/web'].filter(d => existsSync(path.join(tpls, d, 'index.html')));
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css' };

// 只发静态文件（模板单独用时就没有平台）；broken(路径) 回状态码就照它回
async function serve(t, dir, broken = () => 0) {
  const hits = new Map();
  const srv = http.createServer(async (req, res) => {
    const p = new URL(req.url, 'http://x').pathname.replace(/^\/vibecut\/web\//, '/'), file = p === '/' ? '/index.html' : p;
    hits.set(file, (hits.get(file) || 0) + 1);
    const code = broken(file, hits.get(file));
    if (code) return res.writeHead(code).end();
    // 剪辑页还引 engine/core/ 里的
    const at = file.startsWith('/vibecut/') ? path.join(tpls, 'vibecut', 'engine', file.slice('/vibecut'.length)) : path.join(tpls, dir, file);
    try { const body = await readFile(at); res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream' }).end(body); } catch { res.writeHead(404).end(); }
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const ctx = await browser.newContext({ locale: 'zh-CN' }), p = await ctx.newPage();
  t.after(async () => { await ctx.close(); srv.closeAllConnections(); await new Promise(r => srv.close(r)); });
  return { p, loads: () => hits.get('/index.html'), url: `http://127.0.0.1:${srv.address().port}/` };
}
// 主脚本：页面里最后一个带 src 的
const mainOf = async dir => path.posix.join('/', [...(await readFile(path.join(tpls, dir, 'index.html'), 'utf8')).matchAll(/<script[^>]* src="([^"]+)"/g)].at(-1)[1].replace(/^\/vibecut\/web\//, '/'));
// 重载过、起来了：次数清掉（有的页面自己会把 history.state 换掉，也算清掉）
const settled = p => p.waitForFunction(() => performance.getEntriesByType('navigation')[0].type === 'reload' && document.readyState === 'complete' && !history.state?.healed);

test('各模板的页面：主脚本第一次没取到，只多载一回就好', opt, async t => {
  for (const dir of PAGES) {
    const main = await mainOf(dir), { p, loads, url } = await serve(t, dir, (f, n) => (f === main && n === 1 ? 503 : 0));
    await p.goto(url);
    await settled(p).catch(e => { throw new Error(`${dir} 的 ${main} 没救回来：${e.message}`); });
    assert.equal(loads(), 2, dir);
    assert.equal(await p.$('.page-fail'), null, dir);
  }
});

test('一直取不到：重载三次就停，写没连上；取得到了点重试就好', { ...opt, skip: opt.skip || (PAGES.includes('life/tasks/web') ? false : '没有这个模板（只导出平台时）') }, async t => {
  // 探的时候在、载的时候又没有：每回载入都失败。还有一个本来就没有的文件，查完它才轮到主脚本失败：次数不能被它清零
  let bad = true;
  const { p, loads, url } = await serve(t, 'life/tasks/web', f => (f === '/keep.js' ? 404 : 0));
  await p.route(u => u.pathname === '/app.js', async r => {
    if (!bad || r.request().resourceType() !== 'script') return r.continue();
    await p.waitForFunction(() => performance.getEntriesByType('resource').some(x => x.initiatorType === 'fetch' && x.name.endsWith('/keep.js')));
    await r.abort();
  });
  await p.goto(url);
  await p.waitForSelector('.page-fail button:enabled');
  assert.equal(await p.textContent('.page-fail span'), '没连上');
  assert.equal(loads(), 4);
  bad = false;
  await p.click('.page-fail button');
  await settled(p);
  assert.equal(await p.$('.page-fail'), null);
});

test('本来就没有的文件（404）不算没连上：不重载，也不挡别的没取到的', { ...opt, skip: opt.skip || (PAGES.includes('life/tasks/web') ? false : '没有这个模板（只导出平台时）') }, async t => {
  const gone = await serve(t, 'life/tasks/web', f => (f === '/keep.js' ? 404 : 0));
  await gone.p.goto(gone.url);
  await gone.p.waitForFunction(() => document.readyState === 'complete' && performance.getEntriesByType('resource').some(x => x.initiatorType === 'fetch' && x.name.endsWith('/keep.js')));   // 去查过了
  assert.ok(!await gone.p.evaluate(() => history.state?.healed));
  assert.equal(gone.loads(), 1);
  const both = await serve(t, 'life/tasks/web', (f, n) => (f === '/keep.js' ? 404 : f === '/app.js' && n === 1 ? 503 : 0));
  await both.p.goto(both.url);
  await settled(both.p);
  assert.equal(both.loads(), 2);
});
