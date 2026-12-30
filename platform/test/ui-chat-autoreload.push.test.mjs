// 对话页代码更新了：开着的对话页空下来自动换成新的（不用用户点刷新，手机 App 一直开着也能拿到新版），
// 正在打字、正在发时先不换；藏着的切过去时再换；只是对话页变了不亮外壳的刷新钮
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCatbox } from '../server.mjs';
import { openBrowser } from './_browser.mjs';
import { shellBox } from './_shell.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const browser = await openBrowser();
test.after(() => browser?.close());

test('对话页代码更新：空下来自动换新，忙着先不换，藏着的露出来再换', { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-chatreload-'));
  const home = path.join(top, 'home');
  await mkdir(home, { recursive: true });
  for (const id of ['aa', 'bb']) { await mkdir(path.join(top, id, '.catbox'), { recursive: true }); await writeFile(path.join(top, id, '.catbox', 'chat.json'), JSON.stringify({ id, name: id })); }
  await writeFile(path.join(home, 'roots.json'), JSON.stringify([{ id: 'aa', dir: path.join(top, 'aa') }, { id: 'bb', dir: path.join(top, 'bb') }]));
  const box = createCatbox({ home, selfDir: plat, catboxDir: path.join(top, 'nest'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${box.server.address().port}`;
  // 服务器真给的两个时间戳都在
  const tree = await (await fetch(`${base}/api/tree`)).json();
  assert.ok(tree.stamp > 0 && tree.chatStamp > 0, '外壳和对话页各一个更新时间');
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const bump = { chat: 0, shell: 0 }, loads = { aa: 0, bb: 0 };
  // 假的对话页：数自己被载入了几次；忙不忙由测试拨
  await page.route('**/term/chat?*', r => {
    const id = new URL(r.request().url()).searchParams.get('id'); loads[id] = (loads[id] || 0) + 1;
    const gen = loads[id];
    r.fulfill({ contentType: 'text/html', body: `<!doctype html><textarea id="text"></textarea><script>window.__gen = ${gen}; window.busy = false; window.catboxCanReload = () => !window.busy;</script>` });
  });
  await page.route('**/api/tree', async r => { const res = await r.fetch(); const j = await res.json(); j.chatStamp += bump.chat; j.stamp += bump.shell; r.fulfill({ response: res, json: j }); });
  const frame = id => page.frames().find(f => f.url().includes(`/term/chat?`) && f.url().includes(`id=${id}`));
  // 真的代码一改，主服务（server.mjs 的 pulse）发 tree 事件叫外壳来取；这里改的是假回应，所以自己发一个事件
  const poke = () => fetch(`${base}/api/chat/seen`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' }, body: JSON.stringify({ id: 'aa', at: 0 }) });
  const until = async (fn, ms = 4000) => { for (let t = 0; t < ms; t += 100) { if (await fn()) return true; await page.waitForTimeout(100); } return false; };
  try {
    await page.goto(base);
    await page.click('.node[data-id="aa"] button.name');
    await until(() => loads.aa >= 1);
    await page.click('.node[data-id="bb"] button.name');
    await until(() => loads.bb >= 1);
    // 两段对话页都载完了再记起点
    assert.ok(await until(async () => { for (const id of ['aa', 'bb']) if (!(await frame(id)?.evaluate(() => document.readyState === 'complete').catch(() => false))) return false; return true; }), '两段对话页没载完');
    const start = { ...loads };
    // 1. 对话页代码变了：露着的 bb 自动换新，藏着的 aa 不动；刷新钮不亮
    bump.chat = 1000; await poke();
    assert.ok(await until(() => loads.bb === start.bb + 1), '露着的自动换新');
    assert.equal(loads.aa, start.aa, '藏着的先不换');
    assert.equal(await page.evaluate(() => document.getElementById('desk-refresh').classList.contains('dirty')), false, '只是对话页变了不亮刷新钮');
    // 2. 切回 aa：这时才换
    await page.click('.node[data-id="aa"] button.name');
    assert.ok(await until(() => loads.aa === start.aa + 1), '藏着的露出来再换');
    // 3. 正在忙（打字、在发）：先不换，空下来再换
    // 刚换新的那一页真正挂载完了再拨（用 __gen 对上当前次数，避免拨在还没卸掉的旧页上）
    const setBusy = async on => {
      const want = loads.aa;
      assert.ok(await until(async () => {
        try {
          return await frame('aa')?.evaluate(([v, g]) => {
            if (window.__gen !== g || document.readyState !== 'complete' || !window.catboxCanReload) return false;
            window.busy = v;
            return true;
          }, [on, want]);
        } catch { return false; }
      }), '拨不到对话页');
    };
    await setBusy(true);
    bump.chat = 2000; await poke();
    // 外壳取到新版本号、把 aa 标成过期（标的同时就问过它忙不忙）：标上了还没换，就是忙着不换
    assert.ok(await until(() => page.evaluate(() => [...document.querySelectorAll('iframe')].some(f => f.src.includes('/term/chat?') && f.src.includes('id=aa') && f.dataset.stale === '1'))), '外壳没看到对话页有新版');
    assert.equal(loads.aa, start.aa + 1, '忙着不换');
    await setBusy(false);
    assert.ok(await until(() => loads.aa === start.aa + 2), '空下来就换');
    // 4. 外壳自己变了：照旧亮刷新钮
    bump.shell = 1000; await poke();
    assert.ok(await until(() => page.evaluate(() => document.getElementById('desk-refresh').classList.contains('dirty'))), '外壳更新亮刷新钮');
  } finally {
    await page.close();
    box.server.closeAllConnections?.(); box.server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

for (const how of ['换新版', '点刷新']) test(`对话框正在重载（${how}）时分享进来的：等新的一页载好再给，不落在旧页里`, { skip: browser ? false : '这台机器没装 Playwright' }, async () => {
  const b = await shellBox([{ id: 'aa', name: '甲' }]);
  const page = await browser.newPage({ viewport: { width: 390, height: 800 } });
  let n = 0, go; const gate = new Promise(r => { go = r; });
  await page.route('**/term/chat?*', async r => {
    const gen = ++n; if (gen > 1) await gate;
    await r.fulfill({ contentType: 'text/html', body: `<script>window.catboxCanReload = () => true; addEventListener('message', e => { if (e.data?.catbox === 'incoming-share') (top.__got ||= []).push(${gen}); });</script>` });
  });
  try {
    await page.goto(b.base);
    await page.waitForSelector('#talks iframe[data-ready]', { state: 'attached' });
    if (how === '点刷新') await page.click('#mtop-refresh');
    else await page.evaluate(() => { document.querySelector('#talks iframe').dataset.stale = '1'; window.dispatchEvent(new Event('focus')); });
    await page.waitForFunction(() => document.querySelector('#talks iframe').src.includes('_cb='));
    // 旧页也处理完它收到的消息了，再放行新的一页
    await page.evaluate(() => { window.catboxIncomingShare({ text: '分享的' }); return new Promise(ok => { const f = document.querySelector('#talks iframe').contentWindow; f.addEventListener('message', e => { if (e.data === 'after') ok(); }); f.postMessage('after', '*'); }); });
    go();
    await page.waitForFunction(() => window.__got?.length);
    assert.deepEqual(await page.evaluate(() => window.__got), [2]);
  } finally { go(); await page.close(); await b.close(); }
});
