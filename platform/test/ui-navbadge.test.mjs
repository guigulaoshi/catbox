// 手机上「列表」页签的黄点跟列表里的黄点一致：点开干完没看的那段（原地换选中、不重画整棵树）后，那一行的点没了，页签上的也跟着灭。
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

test('手机：点开干完没看的对话，「列表」页签的黄点跟着灭', { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-badge-'));
  const home = path.join(top, 'home'), life = path.join(top, 'life');
  const chat = async (dir, j) => { await mkdir(path.join(dir, '.catbox'), { recursive: true }); await writeFile(path.join(dir, '.catbox', 'chat.json'), JSON.stringify(j)); };
  await chat(life, { id: 'life', name: '生活' });
  await chat(path.join(life, 'trip'), { id: 'trip', name: '旅行' });
  await mkdir(home, { recursive: true });
  await writeFile(path.join(home, 'roots.json'), JSON.stringify([{ id: 'life', dir: life }]));
  const box = createCatbox({ home, selfDir: plat, catboxDir: path.join(top, 'nest'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${box.server.address().port}`;
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  // 「旅行」刚干完、还没看
  const doneAt = Date.now();
  await page.route('**/api/tree', async r => {
    const res = await r.fetch(), j = await res.json();
    for (const n of j.nodes) if (n.id === 'life.trip') Object.assign(n, { phase: 'done', doneAt, seenAt: 0 });
    await r.fulfill({ response: res, json: j });
  });
  await page.route('**/api/chat/seen', r => r.fulfill({ json: { ok: true } }));
  try {
    await page.goto(base);
    await page.waitForSelector('.node[data-id="life.trip"][data-phase="done"]');
    assert.equal(await page.isHidden('#navbadge'), false, '有干完没看的：页签亮黄点');
    await page.tap('.node[data-id="life.trip"] .name');
    await page.waitForFunction(() => document.querySelector('.node[data-id="life.trip"]')?.getAttribute('aria-current') === 'true');
    assert.equal(await page.getAttribute('.node[data-id="life.trip"]', 'data-phase'), null, '那一行的点没了');
    assert.equal(await page.isHidden('#navbadge'), true, '页签上的黄点也跟着灭');
    // 收起的上级替下级亮点：点开上级、上级自己在忙，点都还在，跟页签一致；下级看过了两处一起灭
    let phase = 'done', busy = 'run';
    await page.unroute('**/api/tree');
    await page.route('**/api/tree', async r => {
      const res = await r.fetch(), j = await res.json();
      for (const n of j.nodes) { if (n.id === 'life.trip') Object.assign(n, { phase, doneAt: doneAt + 1000, seenAt: 0 }); if (n.id === 'life') n.phase = busy; }
      await r.fulfill({ response: res, json: j });
    });
    await page.evaluate(() => { localStorage.clear(); });
    await page.reload();
    await page.waitForSelector('.node[data-id="life.trip"][data-phase="done"]', { state: 'attached' });
    await page.click('#mtop [data-pane="left"]');
    await page.tap('.node[data-id="life"] .caret');
    const dot = () => page.$eval('.node[data-id="life"] .dot', e => getComputedStyle(e).backgroundColor !== 'rgba(0, 0, 0, 0)');
    await page.waitForSelector('.node[data-id="life"][data-phase="run"]');
    assert.equal(await dot(), true, '上级自己在忙，也看得出下面有没看的');
    await page.tap('.node[data-id="life"] .name');
    await page.waitForFunction(() => document.querySelector('.node[data-id="life"]')?.getAttribute('aria-current') === 'true');
    assert.deepEqual([await dot(), await page.isHidden('#navbadge')], [true, false], '点开上级不算看过下级：两处都还亮');
    // 开着在等回答的下级，收起上级再点走：点补上
    phase = 'ask'; busy = '';
    await page.reload();
    await page.waitForSelector('.node[data-id="life"]', { state: 'attached' });
    await page.click('#mtop [data-pane="left"]');
    if (await page.getAttribute('.node[data-id="life"] .name', 'aria-expanded') === 'false') await page.tap('.node[data-id="life"] .caret');
    await page.tap('.node[data-id="life.trip"] .name');
    await page.click('#mtop [data-pane="left"]');
    await page.tap('.node[data-id="life"] .caret');
    await page.tap('#home');
    await page.waitForFunction(() => document.getElementById('home').getAttribute('aria-current') === 'true');
    assert.deepEqual([await page.$eval('.node[data-id="life"]', e => e.hasAttribute('data-under')), await page.isHidden('#navbadge')], [true, false]);
  } finally { await page.close(); box.server.close(); await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
});

test('手机：发完话切到「列表」等着，开着的那段干完了照样亮黄点，翻回对话栏才算看过', { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-badge-')), home = path.join(top, 'home'), life = path.join(top, 'life');
  await mkdir(path.join(life, '.catbox'), { recursive: true }); await mkdir(home, { recursive: true });
  await writeFile(path.join(life, '.catbox', 'chat.json'), JSON.stringify({ id: 'life', name: '生活' }));
  await writeFile(path.join(home, 'roots.json'), JSON.stringify([{ id: 'life', dir: life }]));
  const box = createCatbox({ home, selfDir: plat, catboxDir: path.join(top, 'nest'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  let state = { phase: 'run' };
  const seen = [];
  await page.route('**/api/tree', async r => { const res = await r.fetch(), j = await res.json(); for (const n of j.nodes) if (n.id === 'life') Object.assign(n, state); await r.fulfill({ response: res, json: j }); });
  await page.route('**/api/chat/seen', r => { seen.push(r.request().postDataJSON().id); return r.fulfill({ json: { ok: true } }); });
  const row = '.node[data-id="life"]';
  try {
    await page.goto(`http://127.0.0.1:${box.server.address().port}/?lang=zh`);
    await page.click('#mtop [data-pane="left"]');
    await page.tap(`${row} .name`);
    await page.waitForFunction(() => document.body.dataset.pane === 'mid');
    await page.click('#mtop [data-pane="left"]');
    await page.waitForFunction(() => document.body.dataset.pane === 'left');
    state = { phase: 'done', doneAt: Date.now(), seenAt: 0 };
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));   // 回到前台会重取左栏
    await page.waitForSelector(`${row}[data-phase="done"]`);
    assert.equal(await page.isHidden('#navbadge'), false, '页签上也亮');
    assert.deepEqual(seen, [], '没翻回去：不记成看过');
    await page.click('#mtop [data-pane="mid"]');
    await page.waitForSelector(`${row}:not([data-phase])`, { state: 'attached' });
    assert.deepEqual([...new Set(seen)], ['life'], '翻回对话栏才算看过');
  } finally { await page.close(); box.server.closeAllConnections?.(); box.server.close(); await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
});
