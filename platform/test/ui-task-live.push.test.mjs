// 任务 › 进行中：按对话一张卡，写清哪段对话在跑、在做哪件事、第几步在干什么、跑了多久，后台测试带进度条和还要多久；
// 对话已经停了、待办还挂着执行中的，标「对话已停」并能直接勾完成
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCatbox } from '../server.mjs';
import { openBrowser } from './_browser.mjs';
import { until } from './_until.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const browser = await openBrowser();
test.after(() => browser?.close());

test('任务 › 进行中：在跑的对话一张卡写清在做什么、到哪了、多久、还要多久；停了的标出来能勾完成', { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-task-live-'));
  const home = path.join(top, 'runtime'), nest = path.join(top, 'chats', '猫窝'), file = path.join(nest, '.catbox', 'todos.json');
  await mkdir(home, { recursive: true });
  await mkdir(path.join(nest, '.catbox'), { recursive: true });
  await writeFile(file, JSON.stringify({ items: [
    { id: 't_old', text: '核对上回的修复', status: 'doing', runBy: 'catbox.helper', startedAt: Date.now() - 4 * 3600e3, at: Date.now() - 5 * 3600e3 },
    { id: 't_new', text: '还没开始的事', status: 'todo', at: Date.now() },
    { id: 't_ask', text: '选哪种颜色', status: 'todo', kind: 'triage', at: Date.now() },
    { id: 't_wait', text: '等回信', status: 'waiting', waitUntil: Date.now() + 3 * 86400e3, at: Date.now() },
  ] }));
  const box = createCatbox({ home, selfDir: plat, catboxDir: nest, agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const page = await browser.newPage({ viewport: { width: 1000, height: 900 } });
  try {
    const json = body => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    await page.route('**/api/cluster?*', route => route.fulfill(json({ nodes: [
      { id: 'catbox.pub.deep', kind: 'talk', name: '下下级', busy: 'run', phase: 'run' },
      { id: 'catbox.pub', kind: 'talk', name: '发布助手', busy: 'run', phase: 'run' },
      { id: 'catbox.bgonly', kind: 'talk', name: '只剩后台', phase: 'anchor' },
      { id: 'catbox', kind: 'talk', name: '猫窝', busy: 'run', phase: 'run' },
      { id: 'catbox.q', kind: 'talk', name: '停下来问的', busy: 'ask', phase: 'wait' },
    ] })));
    await page.route('**/api/chat/waiting/detail?*', route => {
      const id = new URL(route.request().url()).searchParams.get('id');
      if (id === 'catbox.bgonly') return route.fulfill(json({ items: [{ id: 'j2', kind: 'job', name: '后台命令', task: '等打包跑完', elapsedMs: 90000 }] }));
      const asked = { 'catbox.pub.deep': '【定时任务「每小时看一眼」1月2日 05:00】用户手动点了运行，照下面做。 做完时最后一条回答的第一行写一句话的结论。', catbox: '【跨对话消息 #ab12 来自「写稿」（id: catbox.w）】 对方通过 CatBox 跨对话接口发来协作请求：请直接按要求处理并给出清晰答复，不要反复追问确认；完成后第一行写一句话结论。 把封面换掉' }[id];
      if (asked) return route.fulfill(json({ items: [{ id: 'fg', kind: 'fg', name: 'Claude', task: '思考中…', elapsedMs: 1000, ask: asked, steps: [] }] }));
      if (id === 'catbox.q') return route.fulfill(json({ items: [{ kind: 'fg', name: 'Claude', task: '等你回答', elapsedMs: 5000 }] }));
      route.fulfill(json({ items: id === 'catbox.pub' ? [
        { id: 'fg', kind: 'fg', name: 'Claude', task: '跑命令 打包安装包', elapsedMs: 754000, totalSteps: 42, ask: '把新版打包发出去', steps: [] },
        { id: 'test:push', kind: 'test', name: '推送档', task: '推送档自动测试', tier: 'push', elapsedMs: 60000, expectMs: 240000 },
        { id: 'j1', kind: 'job', name: '后台命令', task: '等测试跑完', elapsedMs: 61000 },
      ] : [] }));
    });
    await page.goto(`http://127.0.0.1:${box.server.address().port}/raw/catbox/tabs/dev/index.html?id=catbox&view=procs`);
    const pub = page.locator('.run-card[data-chat="catbox.pub"]');
    await pub.waitFor();
    assert.equal(await pub.locator('.run-chat').textContent(), '发布助手', '哪段对话');
    assert.equal(await pub.locator('.run-agent').textContent(), 'Claude', '哪家 Agent');
    assert.equal(await pub.locator('.run-time').textContent(), '跑了 12:34', '跑了多久');
    assert.equal(await pub.locator('.run-ask').textContent(), '把新版打包发出去', '在做哪件事');
    assert.equal(await pub.locator('.run-step').textContent(), '第 42 步', '到第几步');
    assert.equal(await pub.locator('.run-what').textContent(), '跑命令 打包安装包', '这一步在干什么');
    const t = pub.locator('.run-bg.kind-test');
    assert.equal(await t.locator('.run-eta').textContent(), '还要约 3 分钟', '测试还要多久');
    assert.equal(await t.locator('.run-bar > i').evaluate(i => i.style.width), '25%', '测试进度条');
    assert.equal(await pub.locator('.run-bg.kind-job .run-bgtask').textContent(), '等测试跑完', '名字跟类别一样不再写一遍');
    // 平台替人发的那句不露给 Agent 的固定说明
    assert.equal(await page.locator('.run-card[data-chat="catbox.pub.deep"] .run-ask').textContent(), '定时任务：每小时看一眼');
    assert.equal(await page.locator('.run-card[data-chat="catbox"] .run-ask').textContent(), '跨对话协作 · 写稿 · 把封面换掉');
    // 前台停了、后台还有命令在跑的对话也有一张卡，不算停
    const bgOnly = page.locator('.run-card[data-chat="catbox.bgonly"]');
    assert.ok(!(await bgOnly.evaluate(c => c.classList.contains('stale'))), '后台在跑不算停');
    assert.equal(await bgOnly.locator('.run-time').textContent(), '后台在跑');
    assert.equal(await bgOnly.locator('.run-bgtask').textContent(), '等打包跑完');
    // 「开发 › 进行中」：在干活的对话在最上面，接着是 Agent；停下来问的、停了还挂着待办的不在这里；定时留在「任务」页
    await page.waitForFunction(() => document.querySelector('.cluster .gname')?.textContent.includes('Agent'));
    assert.equal(await page.locator('.sched-sec').count(), 0); assert.equal(await page.textContent('#subtabs [aria-selected="true"]'), '进行中');
    const heads = () => page.$$eval('#body > .group > .gname', gs => gs.map(g => (g.querySelector('.gname-left > span') || g.querySelector(':scope > span'))?.textContent));
    assert.deepEqual((await heads()).slice(0, 2), ['在干活的对话', 'Agent']);
    assert.equal(await page.locator('.live-sec .doing-badge').textContent(), '4');
    assert.deepEqual(await page.$$eval('.run-card', cs => cs.map(c => c.dataset.chat)), ['catbox', 'catbox.pub', 'catbox.bgonly', 'catbox.pub.deep'], '自己在最上面，下级按层级往下');
    // 待办比忙闲晚到、问那段在不在跑又慢：早停了的那段一次都不冒出来
    let open; const held = new Promise(r => { open = r; });
    await page.route(u => u.pathname === '/api/dev', async r => { await held; await r.continue(); });
    await page.addInitScript(() => { window.__seen = new Set(); new MutationObserver(() => { for (const c of document.querySelectorAll('.live-sec .run-card')) window.__seen.add(c.dataset.chat); }).observe(document, { childList: true, subtree: true }); });
    await page.reload(); await page.waitForSelector('.live-sec .run-card[data-chat="catbox.pub"]');
    const asked = page.waitForRequest(r => r.url().includes('/api/chat/waiting/detail') && r.url().includes('catbox.helper')); open(); await asked;
    await page.waitForFunction(() => document.querySelector('.run-card[data-chat="catbox"] .run-ask')); await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
    assert.ok(!(await page.evaluate(() => [...window.__seen])).includes('catbox.helper'));
    // 「待办」页：只放要用户处理的
    await page.goto(`http://127.0.0.1:${box.server.address().port}/raw/catbox/tabs/dev/index.html?id=catbox&view=todo`);
    // 对话已经停了、待办还挂着
    const old = page.locator('.run-card[data-chat="catbox.helper"]');
    await old.waitFor();
    assert.ok(await old.evaluate(c => c.classList.contains('stale')));
    assert.equal(await old.locator('.run-time').textContent(), '对话已停');
    assert.match(await old.locator('.todo-row.doing').textContent(), /核对上回的修复/);
    assert.equal((await heads())[0], '待议');
    assert.equal(await page.locator('.need-n').textContent(), '2', '停下来问的、要拍板的各一件');
    assert.deepEqual(await page.$$eval('.need-sec .run-card', cs => cs.map(c => c.dataset.chat)), ['catbox.q'], '停了还挂着待办的排在「待办」里');
    assert.deepEqual(await page.$$eval('.run-card', cs => cs.map(c => c.dataset.chat)), ['catbox.q', 'catbox.helper']);
    assert.equal(await page.locator('.need-sec .triage-card').count(), 1);
    assert.equal(await page.locator('.run-card.asking .run-answer').textContent(), '去回答');
    assert.equal(await page.locator('.todo-doing').isVisible(), false, '唯一挂着的那条对话已经停了，「进行中」里没有它，不写这一行');
    // 等别人处理平时收着；展开过的重开还开着
    assert.equal(await page.locator('.todo-row.waiting').isVisible(), false);
    await page.click('[data-fold="waiting"] summary');
    await page.waitForFunction(() => /waiting/.test(localStorage.getItem('catbox-todo-open') || ''));
    await old.locator('.todo-row.doing button', { hasText: '完成' }).click();
    for (let i = 0; i < 40; i++) { if (JSON.parse(await readFile(file, 'utf8')).items.find(x => x.id === 't_old')?.status === 'done') break; await page.waitForTimeout(50); }
    assert.equal(JSON.parse(await readFile(file, 'utf8')).items.find(x => x.id === 't_old').status, 'done', '停了的能直接勾完成');
    await page.locator('.run-card[data-chat="catbox.helper"]').waitFor({ state: 'detached' });
    // 英文
    await page.goto(`http://127.0.0.1:${box.server.address().port}/raw/catbox/tabs/dev/index.html?id=catbox&view=todo&lang=en`);
    await page.waitForSelector('.run-card.asking');
    assert.equal(await page.locator('.need-sec .gname-left > span').first().textContent(), 'To discuss');
    assert.equal(await page.locator('.todo-row.waiting').isVisible(), true, '展开过的记住');
    await page.goto(`http://127.0.0.1:${box.server.address().port}/raw/catbox/tabs/dev/index.html?id=catbox&view=procs&lang=en`);
    await pub.waitFor();
    await page.waitForFunction(() => document.querySelector('.run-card[data-chat="catbox.pub"] .run-time')?.textContent === 'Running 12:34');
    assert.equal(await pub.locator('.run-eta').textContent(), 'About 3 min left');
    assert.equal(await pub.locator('.run-step').textContent(), 'Step 42');
    await page.waitForFunction(() => /Chat running/.test(document.querySelector('.cluster')?.innerText || '')); assert.doesNotMatch(await page.innerText('.cluster'), /对话在跑|后台命令|子 Agent/);
  } finally {
    await page.close(); box.server.closeAllConnections?.(); box.server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

test('任务 › 进行中：某段的后台详情没读到，写「准备中」，不说成「对话已停」；读到过的留着上次的；全读不到说没连上', { skip: browser ? false : '这台机器没装 Playwright' }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-task-miss-'));
  const home = path.join(top, 'home'), chats = path.join(top, 'chats');
  await mkdir(home, { recursive: true });
  await mkdir(chats, { recursive: true });
  await writeFile(path.join(home, 'roots.json'), '[]');
  const box = createCatbox({ home, selfDir: plat, chatsDir: chats, catboxDir: path.join(chats, '猫窝'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${box.server.address().port}`;
  const post = (p, body) => fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' }, body: JSON.stringify(body) }).then(r => r.json());
  await post('/api/dev/todos', { id: 'catbox', action: 'add', text: '派出去的事' });
  const it = (await fetch(`${base}/api/dev/todos?id=catbox`).then(r => r.json())).todos[0];
  await post('/api/dev/todos', { id: 'catbox', action: 'status', itemId: it.id, status: 'doing' });
  const page = await browser.newPage();
  // 页面 2 秒问一次，这条要等好几轮：问得勤一点
  await page.addInitScript(() => { const every = window.setInterval.bind(window); window.setInterval = (f, ms, ...a) => every(f, ms === 2000 ? 100 : ms, ...a); });
  let cluster = false, detail = null, asked = 0;
  await page.route('**/api/cluster?*', r => (cluster ? r.fulfill({ json: { nodes: [] } }) : r.abort('failed')));
  await page.route('**/api/chat/waiting/detail?*', r => { asked++; return detail ? r.fulfill({ json: { items: detail } }) : r.fulfill({ status: 503, json: {} }); });
  const askedMore = async n => { const at = asked; await until(() => asked >= at + n, `后台详情又问了 ${n} 次`); };
  try {
    await page.goto(`${base}/raw/catbox/tabs/dev/index.html?id=catbox&view=procs&lang=zh`);
    await page.waitForSelector('.run-card[data-chat="catbox"]');
    cluster = true;
    await askedMore(2);
    assert.equal(await page.textContent('.run-card .run-time'), '准备中');
    detail = [{ kind: 'fg', name: 'Claude', task: '', elapsedMs: 9000 }];
    await page.waitForFunction(() => /跑了/.test(document.querySelector('.run-card .run-time').textContent));
    detail = null;
    await askedMore(2);
    assert.match(await page.textContent('.run-card .run-time'), /跑了/, '没读到留着上次的');
    // 一段都没有、又读不到
    cluster = false;
    await post('/api/dev/todos', { id: 'catbox', action: 'status', itemId: it.id, status: 'todo' });
    await page.reload();
    await page.waitForFunction(() => /没连上/.test(document.querySelector('.live-runs')?.textContent || ''));
  } finally {
    await page.close();
    box.server.closeAllConnections?.(); box.server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
