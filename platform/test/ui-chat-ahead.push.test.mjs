// 别的对话出了结果：外壳先把最后几条取来，开着框的画进框里、没开过的存进这台设备；切过去时推送还没接上也已经是最新的
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCatbox } from '../server.mjs';
import { chatPageServer, openBrowser } from './_browser.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const browser = await openBrowser();
test.after(() => browser?.close());

test('出了结果先送到：开着的框当场画好，没开过的存在这台设备；同一次结果只取一回', { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-ahead-'));
  const home = path.join(top, 'runtime'), nest = path.join(top, 'chats', '猫窝'), roots = [];
  await mkdir(home, { recursive: true }); await mkdir(path.join(nest, '.catbox'), { recursive: true });
  for (const id of ['one', 'two']) {
    const dir = path.join(top, 'chats', id);
    await mkdir(path.join(dir, '.catbox'), { recursive: true });
    await writeFile(path.join(dir, '.catbox', 'chat.json'), JSON.stringify({ id, name: id }));
    roots.push({ id, dir });
  }
  await writeFile(path.join(home, 'roots.json'), JSON.stringify(roots));
  const box = createCatbox({ home, selfDir: plat, catboxDir: nest, chatsDir: path.join(top, 'chats'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const files = await chatPageServer();   // 对话页的静态文件（这里没起对话服务）
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const old = [{ k: 'me', text: '算一下', at: 1 }], done = [...old, { k: 'ai', text: '算好了：四十二', at: 2 }];
  const asked = [];
  const doneAt = { one: 5000, two: 5000 };
  let finished = false, hang = false, slow = null;
  const json = (route, body) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  try {
    await page.route('**/api/chat/usage*', r => json(r, {}));
    await page.route('**/api/inventory*', r => json(r, { sections: [] }));
    await page.route('**/api/tree', async r => {
      const res = await r.fetch(), j = await res.json();
      if (!finished) for (const n of j.nodes) if (n.id === 'two') n.phase = 'run';   // two 一直看着它在跑，one 没有
      if (finished) for (const n of j.nodes) if (n.id !== 'catbox') Object.assign(n, { phase: 'done', doneAt: doneAt[n.id], seenAt: 0 });
      return json(r, j);
    });
    await page.route(u => /^\/term\/(?!api\/)/.test(u.pathname), async r => { const u = new URL(r.request().url()); return r.fulfill({ response: await r.fetch({ url: `${files.base}${u.pathname}${u.search}` }) }); });
    await page.route('**/term/api/**', async r => {
      const u = new URL(r.request().url());
      if (u.pathname.endsWith('/agent/snapshot')) { asked.push(u.searchParams.get('id')); if (slow) await slow; return json(r, { phase: 'done', runAt: 0, from: 0, items: done }); }
      if (hang) return;   // 切过去以后推送一直接不上：看到的只能是提前送来的
      if (u.pathname.endsWith('/api/open')) return json(r, { kind: 'chat' });
      if (u.pathname.endsWith('/agent/stream')) return r.fulfill({ status: 200, contentType: 'text/event-stream', body: `data: ${JSON.stringify({ op: 'reset', items: old, phase: 'run', now: Date.now() })}\n\n` });
      return json(r, {});
    });
    const chatHas = (id, want) => page.waitForFunction(([id, want]) => {
      const f = [...document.querySelectorAll('#talks iframe')].find(x => new URL(x.src).searchParams.get('id') === id);
      return !!f?.contentDocument?.body?.innerText.includes(want);
    }, [id, want], { timeout: 10000 });
    await page.goto(`http://127.0.0.1:${box.server.address().port}/?lang=zh`);
    await page.click('.node[data-id="one"] button.name');
    await chatHas('one', '算一下');
    await page.click('#home button.name, #home');
    await page.waitForFunction(() => [...document.querySelectorAll('#talks iframe')].some(x => x.hasAttribute('data-off') && x.src.includes('id=one')));

    // 页面回到前台会重取左栏
    const refresh = async () => { const got = page.waitForResponse(r => new URL(r.url()).pathname === '/api/tree'); await page.evaluate(() => { document.dispatchEvent(new Event('visibilitychange')); }); await got; };
    hang = true; finished = true;
    let go; slow = new Promise(r => { go = r; });
    await refresh();
    for (let i = 0; i < 100 && asked.length < 2; i++) await page.waitForTimeout(20);
    assert.equal(await page.getAttribute('.node[data-id="two"]', 'data-phase'), 'run', '内容还在路上：先不亮黄点，看着它在跑的当它还在跑');
    assert.equal(await page.getAttribute('.node[data-id="one"]', 'data-phase'), null, '没看着它跑过的：不亮，也不装作在跑');
    go(); slow = null;
    await page.waitForFunction(() => document.querySelector('.node[data-id="two"]').dataset.phase === 'done');
    await page.waitForFunction(() => {
      const f = [...document.querySelectorAll('#talks iframe')].find(x => x.src.includes('id=one'));
      return f.hasAttribute('data-off') && f.contentDocument.getElementById('log').textContent.includes('四十二') && f.contentDocument.getElementById('log').textContent.includes('算一下');
    }, null, { timeout: 10000 });
    await page.waitForFunction(() => (localStorage.getItem('catbox-items:two') || '').includes('四十二'));
    await refresh();
    assert.deepEqual(asked.filter(x => x !== 'catbox').sort(), ['one', 'two'], '同一次结果只取一回');

    await page.click('.node[data-id="two"] button.name');
    await chatHas('two', '四十二');
    assert.equal(await page.evaluate(() => [...document.querySelectorAll('#talks iframe')].find(x => x.src.includes('id=two')).contentDocument.getElementById('cover').hidden), true, '不盖转圈');

    // 正在取一段时另一段又出了结果：取完接着取，不等下一次刷左栏
    asked.length = 0; slow = new Promise(r => { go = r; });
    doneAt.two = 6000; await refresh();
    for (let i = 0; i < 100 && !asked.length; i++) await page.waitForTimeout(20);
    doneAt.one = 7000; await refresh();
    assert.ok(!asked.includes('one'));
    go(); slow = null;
    for (let i = 0; i < 100 && !asked.includes('one'); i++) await page.waitForTimeout(20);
    assert.ok(asked.includes('one'));
  } finally {
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    await page.close();
    files.close();
    box.server.closeAllConnections?.();
    await box.close?.();
    await new Promise(r => box.server.close(r));
    await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});
