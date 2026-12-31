// 左栏取一次要一秒半以上（电脑忙、网慢、树大）：轮询不能一份顶一份、一份都画不上；别处改的名字、归档照样跟上，同一时间只有一份在取
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCatbox } from '../server.mjs';
import { openBrowser } from './_browser.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const browser = await openBrowser();
test.after(() => browser?.close());

// 页面里每发一次取左栏就记一笔（外壳调 fetch 那一下同步记），测试拿它和路由扣下的份数对账：对上了才说明没有还在路上没被扣到的
const countTrees = () => {
  window.__treeAsked = 0;
  const f = window.fetch;
  window.fetch = function (u, ...a) { try { if (new URL(typeof u === 'string' ? u : u.url, location.href).pathname === '/api/tree') window.__treeAsked++; } catch { /* 不是网址 */ } return f.call(this, u, ...a); };
};
// 取左栏的请求一律扣在队列里，由测试在确定的时刻放行（等扣到、放到底都不设时限：外壳该发的不发、一直发不停就是毛病，由整条测试的时限兜底报出来）
async function holdTrees(page) {
  const q = { held: [], fetching: 0, most: 0, hits: 0, waiters: [] };
  const wake = () => { for (const w of q.waiters.splice(0)) w(); };
  const asked0 = await page.evaluate(() => window.__treeAsked);
  q.extra = async () => (await page.evaluate(() => window.__treeAsked)) - asked0 - q.hits;   // 页面发了、还没被扣到的
  await page.route(u => u.pathname === '/api/tree', r => {
    // 只扣外壳自己取的；右栏、对话框里的页面也会取左栏，那些照常放行
    let mine = false; try { mine = r.request().frame() === page.mainFrame(); } catch { /* 不是页面发的 */ }
    if (!mine) return void r.continue().catch(() => {});
    q.hits++; q.held.push(r);
    q.most = Math.max(q.most, q.held.length + q.fetching);
    wake();
  });
  // 等到扣着的有 n 份
  q.until = n => new Promise(res => { const ok = () => q.held.length >= n; if (ok()) return res(); const w = () => (ok() ? res() : q.waiters.push(w)); q.waiters.push(w); });
  // 放行现在扣着的全部，等它们都交给页面
  q.release = async () => {
    const list = q.held.splice(0);
    q.fetching += list.length;
    // 自己取回来再交给页面：电脑很忙时 route.continue() 放行的请求偶尔一直不回，测的就成了测试工具
    await Promise.all(list.map(async r => { try { const resp = await r.fetch(); await r.fulfill({ response: resp }); } catch { await r.abort().catch(() => {}); } finally { q.fetching--; } }));
  };
  // 放到底：放行、等外壳处理完（两帧），页面发出的份数和扣到的对上、也没有新扣着的，才算没有在取的了
  q.drain = async () => {
    for (;;) {
      await q.release();
      await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
      const asked = await page.evaluate(() => window.__treeAsked);
      if (asked - asked0 === q.hits) { if (!q.held.length) return; } else await q.until(q.held.length + 1);
    }
  };
  return q;
}

test('左栏取得慢：别处改名照样画上，同时只有一份在取；归档后点了别的不被拽回', { timeout: 60000, skip: browser ? false : '这台机器没装 Playwright' }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-slowtree-'));
  const home = path.join(top, 'home'), proj = path.join(top, 'proj');
  await mkdir(path.join(proj, '.catbox'), { recursive: true });
  await writeFile(path.join(proj, '.catbox', 'chat.json'), JSON.stringify({ id: 'proj', name: '原来的名字' }));
  for (const sub of ['甲', '乙']) { await mkdir(path.join(proj, sub, '.catbox'), { recursive: true }); await writeFile(path.join(proj, sub, '.catbox', 'chat.json'), JSON.stringify({ id: sub === '甲' ? 'a' : 'b', name: sub })); }
  await mkdir(home, { recursive: true });
  await writeFile(path.join(home, 'roots.json'), JSON.stringify([{ id: 'proj', dir: proj }]));
  const box = createCatbox({ home, selfDir: plat, catboxDir: path.join(top, 'nest'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${box.server.address().port}`;
  const page = await browser.newPage({ viewport: { width: 1280, height: 700 } });
  await page.addInitScript(countTrees);
  try {
    await page.goto(`${base}/`);
    await page.waitForSelector('.node[data-id="proj"]');
    // 从这里起每份左栏都扣着，测试说放才放
    const q = await holdTrees(page);
    const ren = await fetch(`${base}/api/tree/rename`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' }, body: JSON.stringify({ id: 'proj', name: '别处改的名字' }) });
    assert.equal(ren.status, 200);
    // 改名的事件叫外壳来取：第一份到了、扣着；这时再来几次会引起刷新的（窗口获得焦点），外壳是同步处理的
    await q.until(1);
    await page.evaluate(() => { for (let i = 0; i < 3; i++) window.dispatchEvent(new Event('focus')); });
    await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
    assert.equal(q.held.length, 1, `取着的时候又要取，只记一笔、不另发：扣着 ${q.held.length} 份`);
    assert.equal(await q.extra(), 0, '页面也没有另发');
    await q.drain();
    assert.equal(await page.evaluate(() => document.querySelector('.node[data-id="proj"] button.name')?.textContent.includes('别处改的名字')), true, '别处改的名字画上了');
    assert.ok(q.most <= 1, `同一时间只该有一份左栏在取，最多时有 ${q.most} 份`);
    // 右键归档开着的这段，等左栏的工夫点去了别的对话：不能被拽回上级
    await page.evaluate(() => window.catboxGo('proj.a'));
    await page.waitForFunction(() => document.querySelector('.node[data-id="proj.a"]')?.getAttribute('aria-current') === 'true');
    await page.click('.node[data-id="proj.a"] button.name', { button: 'right' });
    await page.waitForSelector('#drop', { state: 'visible' });
    await page.click('#drop');
    await page.waitForSelector('#notice[open] #notice-yes');
    await page.click('#notice-yes');
    await page.waitForFunction(() => !document.querySelector('#notice[open]'));
    // 归档后外壳要等一份左栏才收尾：那份扣着，先点别的对话，再放行
    await q.until(1);
    await page.click('.node[data-id="proj.b"] button.name');
    await page.waitForFunction(() => document.querySelector('.node[data-id="proj.b"]')?.getAttribute('aria-current') === 'true');
    await q.drain();
    assert.equal(await page.evaluate(() => !document.querySelector('.node[data-id="proj.a"]')), true, '归档的那段从左栏拿掉了');
    assert.equal(await page.evaluate(() => document.querySelector('.node[aria-current="true"]')?.dataset.id), 'proj.b', '归档后点了别的对话，不该被拽回上级');
    assert.ok(q.most <= 1, `同一时间只该有一份左栏在取，最多时有 ${q.most} 份`);
  } finally {
    await page.close();
    box.server.closeAllConnections?.(); box.server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('左栏那份一直不回（网络半断）：到点放掉再取，别处改的名照样画上，不永远卡住', { timeout: 60000, skip: browser ? false : '这台机器没装 Playwright' }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-hungtree-'));
  const home = path.join(top, 'home'), proj = path.join(top, 'proj');
  await mkdir(path.join(proj, '.catbox'), { recursive: true });
  await writeFile(path.join(proj, '.catbox', 'chat.json'), JSON.stringify({ id: 'proj', name: '原来的名字' }));
  await mkdir(home, { recursive: true });
  await writeFile(path.join(home, 'roots.json'), JSON.stringify([{ id: 'proj', dir: proj }]));
  const box = createCatbox({ home, selfDir: plat, catboxDir: path.join(top, 'nest'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${box.server.address().port}`;
  const page = await browser.newPage({ viewport: { width: 1280, height: 700 } });
  // 页面里的定时由测试推进：外壳放掉那份用的是 AbortSignal.timeout（假时钟管不到），换成同样意思、走 setTimeout 的写法，就跟着假时钟走
  await page.clock.install();
  await page.addInitScript(() => {
    AbortSignal.timeout = ms => { const c = new AbortController(); setTimeout(() => c.abort(new DOMException('signal timed out', 'TimeoutError')), ms); return c.signal; };
  });
  try {
    await page.goto(`${base}/`);
    await page.waitForSelector('.node[data-id="proj"]');
    // 下一份左栏一直挂着不回（不放行也不断开），之后的照常
    let held = 0, heldReq = null, onHeld;
    const heldNow = new Promise(r => { onHeld = r; });
    await page.route(u => u.pathname === '/api/tree', r => { if (held++ === 0) { heldReq = r.request(); onHeld(); return; } void r.continue().catch(() => {}); });
    // 别处改名：事件叫外壳来取，这一份被挂住
    const ren = await fetch(`${base}/api/tree/rename`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' }, body: JSON.stringify({ id: 'proj', name: '别处改的名字' }) });
    assert.equal(ren.status, 200);
    await heldNow;
    assert.equal(held, 1, '要有一份被挂住');
    // 把页面里的时间往前拨过放掉的时限（15 秒）：挂着的那份被页面自己放掉
    const dropped = page.waitForEvent('requestfailed', r => r === heldReq);
    await page.clock.runFor(15000);
    await dropped;
    // 放掉后隔 5 秒自己再取一次（不等兜底的慢轮询）：再拨 5 秒，这一份照常回来，新名字画上
    const again = page.waitForRequest(r => new URL(r.url()).pathname === '/api/tree');
    await page.clock.runFor(5000);
    await again;
    await page.waitForFunction(() => document.querySelector('.node[data-id="proj"] button.name')?.textContent.includes('别处改的名字'));
  } finally {
    await page.close();
    box.server.closeAllConnections?.(); box.server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('一打开就没取到左栏：说一声、能重试，不点也过一会儿自己再取；一直取不到的越隔越久', { timeout: 60000, skip: browser ? false : '这台机器没装 Playwright' }, async () => {
  const { shellBox } = await import('./_shell.mjs'), b = await shellBox([{ id: 'work', name: '工作' }]);
  const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
  try {
    let cut = true, asked = 0;
    await page.clock.install();
    await page.route(u => u.pathname === '/api/tree', r => { asked++; return cut ? r.abort('connectionrefused') : r.continue(); });
    await page.goto(b.base);
    await page.waitForSelector('.treefail-again');
    const after = async ms => { const n = asked; await page.clock.runFor(ms); for (let i = 0; i < 50 && asked === n; i++) await page.evaluate(() => 0); return asked - n; };
    assert.equal(await after(4000), 0, '五秒没到'); assert.equal(await after(1500), 1, '五秒后自己再取');
    await page.waitForSelector('.treefail-again:not([disabled])');
    assert.equal(await after(5500), 0, '又没取到：隔得久一点'); cut = false; assert.ok(await after(5000) >= 1);
    await page.waitForSelector('.node[data-id="work"]');
  } finally { await page.close(); await b.close(); }
});
