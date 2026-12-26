// 离线写作全程：电脑关着时改稿、新建对话、写稿，强关再开都在；电脑回来自动交，两边都改过的看合并稿、采用、撤回；对话页离线说的话先存着
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCatbox } from '../server.mjs';
import { chatPageServer, openBrowser } from './_browser.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const browser = await openBrowser();
test.after(() => browser?.close());
const skip = browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）';
const shot = async (page, name) => { if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, `${name}.png`) }); };

test('飞机上写稿：改旧稿、新建对话写新稿，强关再开都在；落地自动交，两边都改过的采用合并稿、能撤回', { timeout: 120000, skip }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-write-')), home = path.join(top, 'home'), chats = path.join(top, 'chats'), tpl = path.join(top, 'templates', 'film');
  for (const d of [home, chats, tpl]) await mkdir(d, { recursive: true });
  await writeFile(path.join(home, 'roots.json'), '[]');
  await writeFile(path.join(tpl, 'template.json'), JSON.stringify({ name: '片子', offline: { docs: [{ path: '稿.txt', name: '文案' }] } }));
  const start = async (port = 0) => { const box = createCatbox({ home, selfDir: plat, chatsDir: chats, catboxDir: path.join(chats, '猫窝'), templatesDir: path.dirname(tpl), agentOptions: { models: async () => ({}) } }); await new Promise(r => box.server.listen(port, '127.0.0.1', r)); return box; };
  const stop = box => new Promise(r => { box.server.closeAllConnections?.(); box.server.close(r); });
  let box = await start();
  const port = box.server.address().port, base = `http://127.0.0.1:${port}`;
  const id = await box.tree.add({ name: '旧片', template: 'film' }), file = path.join((await box.tree.find(id)).dir, '稿.txt');
  const OLD = '大家好。今天说三件事。第一件很简单。最后总结。';
  await writeFile(file, OLD);
  const ctx = await browser.newContext({ viewport: { width: 1200, height: 800 } });
  await ctx.addInitScript(() => localStorage.setItem('catbox-offline', '1'));
  let page = await ctx.newPage();
  const writer = async () => (await (await page.waitForSelector('#views iframe:not([data-off])[src*="tabs/write/"]')).contentFrame());
  const cached = p => page.evaluate(async () => (await (await caches.open('catbox-offline-v1')).keys()).map(r => new URL(r.url).pathname));
  const until = async (fn, what) => { for (let i = 0; i < 150; i++) { if (await fn().catch(() => false)) return; await page.waitForTimeout(100); } assert.fail(`等不到：${what}`); };
  try {
    await page.goto(base);
    await page.waitForFunction(() => navigator.serviceWorker.ready.then(r => !!r.active));
    await page.reload();
    await page.waitForFunction(() => !!navigator.serviceWorker.controller);
    await until(() => page.evaluate(i => window.catboxOutbox.docs(window.catboxOutbox.uidOf(i)).length === 1, id), '稿子预存下来');
    await page.evaluate(() => fetch('/api/templates').then(r => r.text()));
    await until(async () => { const c = await cached(); return ['/raw/catbox/tabs/write/write.js', '/api/templates', '/api/tree', '/shell.js'].every(x => c.includes(x)); }, '页面存下来');

    await stop(box); box = null;
    await page.waitForSelector('#desk-refresh.offline', { timeout: 30000 });
    await page.click(`.node[data-id="${id}"] button.name`);
    await page.click('#tabs [data-tkey="write"]');
    let w = await writer();
    await w.waitForSelector('textarea');
    assert.equal(await w.inputValue('textarea'), OLD, '没打开过的稿子也在');
    await w.fill('textarea', OLD.replace('最后总结。', '最后总结一下。记得点赞。'));
    await w.waitForFunction(() => /已存在这台设备上，连上电脑后自动交/.test(document.querySelector('.state').textContent));
    await page.waitForFunction(() => /1 处改动存在这台设备上/.test(document.getElementById('offbar-text').textContent));
    await shot(page, '1-离线改稿');

    await page.click('button.addroot');
    await page.waitForSelector('#ask[open] #ask-yes:not([disabled])');
    await page.fill('#ask-name', '飞机上的新片');
    await page.evaluate(() => { const s = document.getElementById('ask-in'); s.value = ''; s.dispatchEvent(new Event('change')); });
    await page.evaluate(() => { const s = document.getElementById('ask-skill'); s.value = 'film'; s.dispatchEvent(new Event('change')); });
    await page.click('#ask-yes');
    await page.waitForSelector('.node[aria-current="true"][data-id^="local-"] .tag.sync');
    w = await writer();
    await w.waitForSelector('textarea');
    await w.fill('textarea', '新片第一句。');
    await w.waitForFunction(() => /已存在这台设备上/.test(document.querySelector('.state').textContent));
    await shot(page, '2-离线新建');

    // 强关再开：都在
    await page.close(); page = await ctx.newPage();
    await page.goto(base);
    await page.waitForSelector('.node[data-id^="local-"]');
    assert.equal(await page.evaluate(() => window.catboxOutbox.waiting().length), 3);
    // 这期间电脑上也改了旧稿
    await writeFile(file, OLD.replace('今天说三件事', '今天聊三件事'));
    box = await start(port);
    await until(async () => (await box.tree.nodes()).some(n => n.name === '飞机上的新片'), '新对话落到电脑上');
    const made = (await box.tree.nodes()).find(n => n.name === '飞机上的新片');
    await until(async () => await readFile(path.join(made.dir, '稿.txt'), 'utf8') === '新片第一句。', '新稿落到电脑上');
    await page.waitForSelector(`.node[data-id="${made.id}"]`);
    await page.waitForSelector('.node[data-id^="local-"]', { state: 'detached' });
    assert.match(await readFile(file, 'utf8'), /今天聊三件事。第一件很简单。最后总结。$/, '两边都改过的，正本一字不变');

    await page.waitForSelector(`.node[data-id="${id}"] .tag.sync`);
    await page.click(`.node[data-id="${id}"] button.name`);
    await page.click('#tabs [data-tkey="write"]');
    w = await writer();
    await w.waitForSelector('mark.client');
    assert.equal(await w.textContent('mark.server'), '今天聊三件事。');
    assert.equal(await w.textContent('mark.client'), '最后总结一下。记得点赞。');
    await shot(page, '3-合并稿');
    await page.setViewportSize({ width: 390, height: 844 });
    await shot(page, '4-合并稿手机');
    assert.equal(await w.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, '手机上不横向溢出');
    await page.setViewportSize({ width: 1200, height: 800 });
    await w.click('text=采用合并稿');
    await until(async () => await readFile(file, 'utf8') === '大家好。今天聊三件事。第一件很简单。最后总结一下。记得点赞。', '采用后写进正本');
    await w.click('text=撤回');
    await until(async () => /最后总结。$/.test(await readFile(file, 'utf8')), '撤回');
    await w.waitForSelector('text=用离线版');
    await w.click('text=用离线版');
    await until(async () => await readFile(file, 'utf8') === OLD.replace('最后总结。', '最后总结一下。记得点赞。'), '用离线版');
    await page.waitForSelector(`.node[data-id="${id}"] .tag.sync`, { state: 'detached' });
    await until(() => page.evaluate(() => window.catboxOutbox.waiting().length === 0), '没有没交的了');
  } finally {
    await ctx.close();
    if (box) await stop(box);
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('对话页：离线说的话先存着、列出来，能放回输入框；对话有了新进展先问', { skip }, async () => {
  const srv = await chatPageServer(async (req, res, p) => {
    if (p === '/term/api/agent/stream') { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write(`data: ${JSON.stringify({ op: 'reset', items: [{ k: 'ai', text: '好', at: 1000 }], phase: 'idle', now: Date.now() })}\n\n`); }
  });
  const page = await browser.newPage({ viewport: { width: 390, height: 800 } });
  try {
    await page.addInitScript(() => {
      const list = window.__list = [], sure = window.__sure = [], tell = () => postMessage({ catbox: 'outbox' }, '*');
      window.catboxOutbox = { ready: Promise.resolve(), messages: id => list.filter(m => m.id === id), sure: x => { sure.push(x); tell(); }, drop: async k => { list.splice(list.findIndex(m => m.key === k), 1); tell(); } };
      window.catboxSay = async m => { list.push({ ...m, key: `msg:${list.length}`, opId: `op${list.length}` }); tell(); };
    });
    await page.goto(`${srv.base}/term/chat?id=trip&lang=zh`);
    await page.waitForFunction(() => document.getElementById('cover').hidden);
    await page.evaluate(() => postMessage({ catbox: 'offline', on: true }, '*'));
    await page.waitForFunction(() => /先存着/.test(document.getElementById('text').placeholder));
    await page.fill('#text', '把开头改短');
    await page.click('#go');
    await page.waitForSelector('#heldsay .heldrow');
    assert.equal(await page.inputValue('#text'), '');
    assert.deepEqual(await page.evaluate(() => [window.__list[0].text, window.__list[0].after]), ['把开头改短', 1000]);
    await page.evaluate(() => { window.__list[0].state = 'ask'; postMessage({ catbox: 'outbox' }, '*'); });
    await page.click('#heldsay button:has-text("发送")');
    assert.deepEqual(await page.evaluate(() => window.__sure), ['op0']);
    await shot(page, '5-离线说的话');
    await page.click('#heldsay button:has-text("不发了")');
    await page.waitForFunction(() => document.getElementById('heldsay').hidden);
    assert.equal(await page.inputValue('#text'), '把开头改短', '不发的放回输入框');
  } finally { await page.close(); srv.close(); }
});

test('离线新建的没建成：左栏标出来、说得出原因，能整段删掉；改名、置顶这些做不了的不给', { skip }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-stuck-')), home = path.join(top, 'home'), chats = path.join(top, 'chats');
  for (const d of [home, chats]) await mkdir(d, { recursive: true });
  await writeFile(path.join(home, 'roots.json'), '[]');
  const box = createCatbox({ home, selfDir: plat, chatsDir: chats, catboxDir: path.join(chats, '猫窝'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
  try {
    await page.goto(`http://127.0.0.1:${box.server.address().port}/?lang=zh`);
    await page.waitForSelector('.node[data-id="catbox"], #home');
    const id = await page.evaluate(async () => { const { id, uid } = await window.catboxOutbox.newChat({ name: '没模板的', template: 'nope' }); await window.catboxOutbox.say({ id, uid, text: '开工' }); await window.catboxOutbox.flush(); return id; });
    const tag = await page.waitForSelector(`.node[data-id="${id}"] .tag.sync:has-text("没建成")`);
    assert.match(await tag.getAttribute('title'), /模板/);
    assert.match(await page.evaluate(i => window.catboxLocalError(i), id), /模板/);
    await page.click(`.node[data-id="${id}"] button.name`, { button: 'right' });
    await page.waitForSelector('#menu:not([hidden])');
    assert.deepEqual(await page.evaluate(() => ['drop', 'pin', 'rename'].map(x => { const b = document.getElementById(x); return b.hidden ? '' : b.textContent; })), ['删掉', '', '']);
    await page.click('#drop');
    await page.click('#ok-yes, dialog[open] button[value="yes"], dialog[open] .primary');
    await page.waitForFunction(i => !document.querySelector(`.node[data-id="${i}"]`), id);
    assert.equal(await page.evaluate(() => window.catboxOutbox.waiting().length), 0);
  } finally { await page.close(); box.server.closeAllConnections?.(); await new Promise(r => box.server.close(r)); await rm(top, { recursive: true, force: true }); }
});

test('新建对话：建好之前左栏有「正在建」；停在离线新建的那段里，换成正式编号时左栏拿到旧清单也不跳走', { skip }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-making-')), home = path.join(top, 'home'), chats = path.join(top, 'chats');
  for (const d of [home, chats]) await mkdir(d, { recursive: true });
  await writeFile(path.join(home, 'roots.json'), '[]');
  const box = createCatbox({ home, selfDir: plat, chatsDir: chats, catboxDir: path.join(chats, '猫窝'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
  try {
    let go; const gate = new Promise(r => { go = r; });
    await page.route('**/api/tree/add', async r => { await gate; await r.continue(); });
    await page.goto(`http://127.0.0.1:${box.server.address().port}/?lang=zh`);
    await page.click('button.addroot');
    await page.waitForSelector('#ask[open] #ask-yes:not([disabled])');
    await page.fill('#ask-name', '周末'); await page.click('#ask-yes');
    await page.waitForSelector('.making:has-text("正在建")'); await shot(page, '6-正在建');
    go();
    await page.waitForFunction(() => document.querySelector('.node[aria-current="true"]')?.textContent.includes('周末') && !document.querySelector('.making'));

    // 离线新建的那段：交上去以后先回一份旧清单
    let stale = null, hold = false;
    await page.route('**/api/tree', async r => { const res = await r.fetch(), text = await res.text(); if (hold && stale) { const t = stale; stale = null; return r.fulfill({ response: res, body: t }); } if (!hold) stale = text; return r.fulfill({ response: res, body: text }); });
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    for (let i = 0; i < 100 && !stale; i++) await page.waitForTimeout(20);
    let block = true;
    await page.route('**/api/sync/push', async r => { if (block) return r.abort(); hold = true; return r.continue(); });
    const id = await page.evaluate(async () => (await window.catboxOutbox.newChat({ name: '飞机上的' })).id);
    await page.click(`.node[data-id="${id}"] button.name`);
    const picks = page.evaluate(() => new Promise(r => { const seen = new Set(); const t = setInterval(() => { const c = document.querySelector('.node[aria-current="true"], .home[aria-current="true"]'); seen.add(c?.id === 'home' ? '猫窝' : c?.querySelector('.name')?.textContent.replace('还没上传', '') || ''); if (document.querySelector('.node[aria-current="true"]:not([data-id^="local-"])')?.textContent.includes('飞机上的')) { clearInterval(t); r([...seen]); } }, 5); setTimeout(() => { clearInterval(t); r([...seen, '没落地']); }, 15000); }));
    block = false; await page.evaluate(() => window.catboxOutbox.flush());
    const seen = await picks;
    assert.ok(seen.every(x => x.includes('飞机上的')), seen.join(' → '));
  } finally { await page.unrouteAll({ behavior: 'ignoreErrors' }); await page.close(); box.server.closeAllConnections?.(); await new Promise(r => box.server.close(r)); await rm(top, { recursive: true, force: true }); }
});
