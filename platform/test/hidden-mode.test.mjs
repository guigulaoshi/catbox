// 猫窝隐藏模式端到端测试：不备份（.catbox-nobackup + 快照计划跳过）、下级自动继承、归档立刻彻底删除不进回收站、左栏一键显隐与搜索隔离
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCatbox } from '../server.mjs';
import { chatDirs, NO_BACKUP_MARK, sizeOf } from '../core/snapshot-plan.mjs';
import { backupSizes } from '../core/dev.mjs';
import { openBrowser, untilIn } from './_browser.mjs';
import { until } from './_until.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const browser = await openBrowser();
test.after(() => browser?.close());

test('隐藏模式：不备份标记、下级继承、跳过快照统计，归档时立刻彻底删除且不留归档记录', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-hidden-core-'));
  const home = path.join(top, 'home');
  const chats = path.join(top, 'chats');
  await mkdir(home, { recursive: true });
  await mkdir(chats, { recursive: true });
  await writeFile(path.join(home, 'roots.json'), '[]');

  const box = createCatbox({ home, selfDir: plat, chatsDir: chats, catboxDir: path.join(chats, '猫窝'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${box.server.address().port}`;
  try {
    // 1. 新建隐藏顶层对话
    const addRes = await fetch(`${base}/api/tree/add`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' },
      body: JSON.stringify({ name: '私密箱', hidden: true }),
    }).then(r => r.json());
    assert.ok(addRes.id, '拿到新建隐藏对话编号');

    const rootNode = await box.tree.find(addRes.id);
    assert.equal(rootNode.hidden, true, '节点标为隐藏');
    assert.equal(existsSync(path.join(rootNode.dir, NO_BACKUP_MARK)), true, '目录根自动写入 .catbox-nobackup');

    // 2. 下级对话自动继承隐藏模式
    const childRes = await fetch(`${base}/api/tree/add`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' },
      body: JSON.stringify({ parent: addRes.id, name: '子私密' }),
    }).then(r => r.json());
    const childNode = await box.tree.find(childRes.id);
    assert.equal(childNode.hidden, true, '下级对话自动继承隐藏模式');
    assert.equal(existsSync(path.join(childNode.dir, NO_BACKUP_MARK)), true, '下级目录同样写入 .catbox-nobackup');

    // 3. 快照计划（chatDirs、sizeOf）跳过隐藏目录
    await writeFile(path.join(rootNode.dir, 'secret.txt'), 'x'.repeat(2048));
    assert.equal(chatDirs(chats).includes(rootNode.dir), false, 'chatDirs 跳过隐藏对话目录');
    assert.equal(await sizeOf(rootNode.dir), 0, 'sizeOf 不把隐藏对话算进本地备份大小');

    // 模拟本机上传附件残留，验证删除时一并抹除
    const upDir = path.join(home, 'uploads', addRes.id);
    await mkdir(upDir, { recursive: true });
    await writeFile(path.join(upDir, 'a.png'), 'png');

    // 4. 归档（remove）隐藏对话 -> 立刻彻底删除，不进归档回收站
    const rmRes = await fetch(`${base}/api/tree/remove`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' },
      body: JSON.stringify({ id: addRes.id }),
    }).then(r => r.json());
    assert.equal(rmRes.purged, true, '返回 purged=true 表示立刻彻底删除');
    assert.equal(existsSync(rootNode.dir), false, '对话目录已立刻永久删除');
    assert.equal(existsSync(upDir), false, '本机上传附件目录已同步抹除');

    const trash = await fetch(`${base}/api/trash`).then(r => r.json());
    assert.equal((trash.items || []).length, 0, '归档列表不留任何记录');
  } finally {
    box.server.closeAllConnections?.(); box.server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('隐藏模式 UI：新建勾选、左栏隐私锁、一键藏起与搜索隔离、彻底删除并清本地缓存', { skip: browser ? false : '这台机器没装 Playwright' }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-hidden-ui-'));
  const home = path.join(top, 'home');
  const chats = path.join(top, 'chats');
  await mkdir(home, { recursive: true });
  await mkdir(chats, { recursive: true });
  await writeFile(path.join(home, 'roots.json'), '[]');

  const box = createCatbox({ home, selfDir: plat, chatsDir: chats, catboxDir: path.join(chats, '猫窝'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${box.server.address().port}`;
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  try {
    await page.goto(`${base}/?lang=zh`);
    await page.waitForSelector('button.addroot');
    assert.equal(await page.isVisible('#toggle-hidden'), false, '没有隐藏对话时不显示藏起按钮');

    // 1. 新建勾选隐藏模式
    await page.click('button.addroot');
    await page.waitForSelector('#ask[open] #ask-yes:not([disabled])');
    await page.fill('#ask-name', '私密草稿');
    await page.check('#ask-hidden');
    await page.click('#ask-yes');

    await page.waitForSelector('.node.is-hidden .hlock');
    const hidId = await page.locator('.node.is-hidden').getAttribute('data-id');
    assert.ok(hidId, '拿到隐藏对话编号');
    assert.equal(await page.isVisible('#toggle-hidden'), true, '有隐藏对话后左栏底部出现一键显隐按钮');

    // 写入假本地草稿缓存，稍后验证彻底删除时被清掉
    await page.evaluate(id => { localStorage.setItem(`catbox-draft:${id}`, JSON.stringify({ text: 'secret' })); }, hidId);

    // 2. 一键藏起：左栏和搜索结果里完全消失，且自动切回猫窝
    await page.click('#toggle-hidden');
    await page.waitForFunction(id => !document.querySelector(`.node[data-id="${id}"]`), hidId);
    await page.fill('#treeq', '私密草稿');
    await page.waitForSelector('.noresult');
    await page.fill('#treeq', ''); await page.press('#treeq', 'Escape');   // 退出搜索，别的钮才回来

    // 3. 再点显示隐藏 -> 回来
    await page.click('#toggle-hidden');
    await page.waitForSelector(`.node[data-id="${hidId}"]`);

    // 4. 右键菜单显示「彻底删除」-> 确认后立刻永久删除并清掉本地草稿
    await page.click(`.node[data-id="${hidId}"] button.name`, { button: 'right' });
    await page.waitForSelector('#menu:not([hidden])');
    assert.equal(await page.textContent('#drop'), '彻底删除');
    await page.click('#drop');
    await page.waitForSelector('#notice[open]');
    assert.match(await page.textContent('#notice-msg'), /彻底删除「私密草稿」/);
    await page.click('#notice-yes');
    await page.waitForFunction(id => !document.querySelector(`.node[data-id="${id}"]`), hidId);
    assert.equal(await page.evaluate(id => localStorage.getItem(`catbox-draft:${id}`), hidId), null, '本机 localStorage 草稿已彻底清掉');
  } finally {
    await page.close();
    box.server.closeAllConnections?.(); box.server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('无痕模式：设置 › 备份的本地数据统计（backupSizes）完全排除无痕对话与 .catbox-nobackup 目录', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-hidden-backup-'));
  try {
    const data = path.join(top, 'data');
    const pub = path.join(top, 'pub');
    const sec = path.join(top, 'sec');
    await mkdir(path.join(pub, '.catbox', 'history', '2026-12'), { recursive: true });
    await mkdir(path.join(sec, '.catbox', 'history', '2026-12'), { recursive: true });
    await writeFile(path.join(pub, '.catbox', 'history', '2026-12', 'talk.jsonl'), '{"k":"me","text":"hello"}\n');
    await writeFile(path.join(sec, '.catbox', 'history', '2026-12', 'talk.jsonl'), '{"k":"me","text":"secret"}\n');
    await writeFile(path.join(sec, NO_BACKUP_MARK), '');
    const res = await backupSizes(data, [
      { id: 'pub', name: '普通对话', dir: pub, hidden: false },
      { id: 'sec', name: '无痕隐私对话', dir: sec, hidden: true },
    ]);
    assert.deepEqual(res.archive.map(x => x.name), ['普通对话'], '聊天记录统计不应暴露无痕对话');
  } finally {
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('无痕模式：藏起后待办页、任务页（进行中、定时）、后台页和「系统」黄点都不露它；再显示都回来', { skip: browser ? false : '这台机器没装 Playwright' }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-hidden-task-'));
  const home = path.join(top, 'home'), chats = path.join(top, 'chats');
  await mkdir(home, { recursive: true });
  await mkdir(chats, { recursive: true });
  await writeFile(path.join(home, 'roots.json'), '[]');
  const box = createCatbox({ home, selfDir: plat, chatsDir: chats, catboxDir: path.join(chats, '猫窝'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${box.server.address().port}`;
  const post = (p, body) => fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' }, body: JSON.stringify(body) }).then(r => r.json());
  const h = (await post('/api/tree/add', { name: '私密箱', hidden: true })).id;
  await post('/api/schedules/save', { owner: h, task: { name: '私密定时', when: '0 5 * * *', prompt: 'x' } });
  await post('/api/schedules/save', { owner: 'catbox', task: { name: '普通定时', when: '0 6 * * *', prompt: 'x' } });
  await post('/api/dev/todos', { id: h, action: 'add', text: '私密待议', kind: 'triage' });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } }), page = await ctx.newPage();
  await page.route('**/term/**', r => r.fulfill({ contentType: 'text/html', body: '' }));
  await page.route('**/api/cluster*', r => r.fulfill({ json: { nodes: [{ id: h, kind: 'talk', name: '私密箱', parent: '', phase: 'run', busy: 'run' }, { id: 'g1', kind: 'agent', name: '私密助手', parent: h, phase: 'run' }, { id: 'catbox', kind: 'talk', name: '猫窝', parent: '', phase: 'run', busy: 'run' }] } }));
  await page.route('**/api/chat/waiting/detail*', r => r.fulfill({ json: { items: [{ kind: 'fg', name: 'Claude', ask: r.request().url().includes('id=catbox') ? '普通的话' : '私密的话', task: '', elapsedMs: 9000 }] } }));
  try {
    await page.goto(`${base}/?lang=zh`);
    await page.waitForFunction(() => document.querySelector('#tabs [data-tkey="settings"]'));
    await page.evaluate(() => window.catboxGo('catbox', 'dev'));
    await page.waitForFunction(() => document.querySelector('#tabs [data-tkey="settings"]').hasAttribute('data-new'));
    await page.click('#toggle-hidden');
    await page.waitForFunction(() => !document.querySelector('#tabs [data-tkey="settings"]').hasAttribute('data-new'));
    await page.evaluate(() => window.catboxGo('catbox', 'todo'));
    await page.waitForSelector('#views iframe[src*="view=todo"]');
    const f = await (await page.$('#views iframe[src*="view=todo"]')).contentFrame();
    await f.waitForSelector('.todo-empty');   // 藏着：待议一栏不出现
    const text = await f.innerText('#body');
    assert.doesNotMatch(text, /普通的话|普通定时/, '在跑的在「开发 › 进行中」，定时在「任务」页，都不在「待办」');
    assert.doesNotMatch(text, /私密/);
    await page.click('#toggle-hidden');
    await f.waitForFunction(() => /私密待议/.test(document.body.innerText));
    await page.click('#toggle-hidden');
    await f.waitForFunction(() => !/私密/.test(document.body.innerText));
    assert.deepEqual(await page.$$eval('#views .setnav [data-skey]', bs => bs.filter(b => b.checkVisibility()).map(b => b.textContent.trim())).then(l => l.slice(l.indexOf('待办'), l.indexOf('待办') + 2)), ['待办', '任务']);
    await page.evaluate(() => window.catboxGo('catbox', 'run'));
    await page.waitForSelector('#views iframe[src*="view=run"]');
    const s = await (await page.$('#views iframe[src*="view=run"]')).contentFrame();
    await s.waitForSelector('.sched');
    assert.match(await s.innerText('#body'), /普通定时/); assert.doesNotMatch(await s.innerText('#body'), /普通的话/, '在干活的对话不在这'); assert.doesNotMatch(await s.innerText('#body'), /私密/);
    await page.click('#toggle-hidden');
    await s.waitForFunction(() => /私密定时/.test(document.body.innerText));
    await page.click('#toggle-hidden');
    await s.waitForFunction(() => !/私密/.test(document.body.innerText));
    await page.goto(`${base}/raw/catbox/tabs/dev/index.html?view=procs`);
    await page.waitForFunction(() => /猫窝/.test(document.querySelector('.cluster .crewjobs')?.innerText || '') && /普通的话/.test(document.querySelector('.live-sec')?.innerText || ''));
    assert.doesNotMatch(await page.innerText('#body'), /私密/);
  } finally {
    await ctx.close();
    box.server.closeAllConnections?.(); box.server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('彻底删除：这台设备离线缓存里存着的它的接口数据、页面和汇总一起清掉，别的对话的留着；目录在外面的说明目录留着', { timeout: 60000, skip: browser ? false : '这台机器没装 Playwright' }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-hidden-cache-'));
  const home = path.join(top, 'home'), chats = path.join(top, 'chats');
  await mkdir(home, { recursive: true });
  await mkdir(chats, { recursive: true });
  await writeFile(path.join(home, 'roots.json'), '[]');
  const box = createCatbox({ home, selfDir: plat, chatsDir: chats, catboxDir: path.join(chats, '猫窝'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${box.server.address().port}`;
  const post = (p, body) => fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' }, body: JSON.stringify(body) }).then(r => r.json());
  const h = (await post('/api/tree/add', { name: 'SecretBox', hidden: true })).id, o = (await post('/api/tree/add', { name: 'Plain' })).id;
  const dir = (await box.tree.find(h)).dir;
  await writeFile(path.join(dir, 'note.md'), 'SecretNote');
  await post('/api/dev/todos', { id: h, action: 'add', text: 'SecretTodo' });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await ctx.addInitScript(() => localStorage.setItem('catbox-offline', '1'));
  const page = await ctx.newPage();
  const cached = () => page.evaluate(async () => { const c = await caches.open('catbox-offline-v1'); return Promise.all((await c.keys()).map(async k => [decodeURIComponent(k.url.slice(location.origin.length)), await (await c.match(k))?.text() ?? ''])); });
  let outside = true;
  await ctx.route('**/api/tree', async r => { if (r.request().method() !== 'GET') return r.continue(); const res = await r.fetch(), j = await res.json(); await r.fulfill({ response: res, json: { ...j, nodes: j.nodes.map(n => (outside && n.id === h ? { ...n, outside: true } : n)) } }); });
  const remove = async () => { await page.click(`.node[data-id="${h}"] .name`, { button: 'right' }); await page.click('#drop'); await page.waitForSelector('#notice[open]'); return page.textContent('#notice-msg'); };
  try {
    await page.goto(`${base}/?lang=zh`);
    await page.waitForFunction(() => !!navigator.serviceWorker.controller);
    assert.match(await remove(), /只从列表拿掉、清掉记录，目录留着/);
    await page.click('#notice-no');
    outside = false;
    await page.reload();
    await page.waitForSelector(`.node[data-id="${h}"]`);
    // 左栏清单头一回存下时，正在路上的回应不存：没存上就再取一次
    await untilIn(page, async ({ h, o, dir }) => {
      for (const u of [`/api/dev/todos?id=${h}&scope=1`, '/api/dev/todos?id=catbox&scope=1', `/api/dev/todos?id=${o}&scope=1`, `/raw/${h}/note.md`, `/api/file/read?path=${encodeURIComponent(`${dir}/note.md`)}`]) await fetch(u);
      const c = await caches.open('catbox-offline-v1'); const ks = (await c.keys()).map(k => k.url); return ks.some(u => u.includes('id=catbox&scope=1')) && ks.some(u => u.includes('id=Plain'));
    }, { h, o, dir });
    assert.deepEqual((await cached()).map(x => x[0]).filter(u => u.includes('/api/file/read') || u.includes(`/raw/${h}/`)), [], '无痕对话自己的页面和文件本来就不存');
    assert.match(await remove(), /立刻永久删除本地文件与记录/);
    await page.click('#notice-yes');
    await page.waitForSelector(`.node[data-id="${h}"]`, { state: 'detached' });
    await untilIn(page, async h => { const c = await caches.open('catbox-offline-v1'), r = await c.match(`${location.origin}/api/tree`); return r && !(await r.json()).nodes.some(n => n.id === h); }, h);
    // 清单换新以后还在一条条删：等删完再看
    const secret = ([u, t]) => /Secret(Box|Todo|Note)/.test(u + t);
    let left = [];
    await until(async () => !(left = await cached()).some(secret), '无痕对话存着的都清了');
    assert.ok(left.some(([u]) => u.includes(`id=${o}`)), '别的对话存着的还在');
  } finally {
    await ctx.unrouteAll({ behavior: 'ignoreErrors' });
    await ctx.close();
    box.server.closeAllConnections?.(); box.server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('藏着无痕对话时打开待办页，头几次没取到对话清单：不把藏着的当成没藏，取到了再画', { skip: browser ? false : '这台机器没装 Playwright' }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-hidden-late-')), home = path.join(top, 'home'), chats = path.join(top, 'chats');
  await mkdir(home, { recursive: true }); await mkdir(chats, { recursive: true }); await writeFile(path.join(home, 'roots.json'), '[]');
  const box = createCatbox({ home, selfDir: plat, chatsDir: chats, catboxDir: path.join(chats, '猫窝'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${box.server.address().port}`, post = (p, body) => fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' }, body: JSON.stringify(body) }).then(r => r.json());
  const page = await browser.newPage();
  try {
    const id = (await post('/api/tree/add', { name: '私密箱', hidden: true })).id;
    await post('/api/dev/todos', { id, action: 'add', text: '私密的事' }); await post('/api/dev/todos', { id: 'catbox', action: 'add', text: '普通的事' });
    await page.addInitScript(() => { localStorage.setItem('catbox.showHidden', 'false'); window.leaked = false; new MutationObserver(() => { if (/私密/.test(document.body?.innerText || '')) window.leaked = true; }).observe(document, { childList: true, subtree: true }); });
    let bad = 2; await page.route('**/api/tree', r => (bad-- > 0 ? r.abort() : r.continue()));
    await page.goto(`${base}/raw/catbox/tabs/dev/index.html?id=catbox&view=todo&lang=zh`);
    await page.waitForFunction(() => /普通的事/.test(document.body.innerText));
    assert.equal(await page.evaluate(() => window.leaked), false);
  } finally { await page.close(); box.server.closeAllConnections?.(); box.server.close(); await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});
