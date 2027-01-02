// 待办「待议」界面测试：无「讨论」按钮；待议卡片拆出可点击选项（含推荐高亮）与行内输入框；
// 点选项或在输入框写自己的答案回车，都直接转可执行、不叫 Agent 思考；中英文均正常。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCatbox } from '../server.mjs';
import { openBrowser } from './_browser.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const browser = await openBrowser();
test.after(() => browser?.close());

test('待办「待议」：无讨论按钮，点选项或写自己的答案都直接转可执行、不叫 Agent，中英文正常', { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-todo-triage-'));
  const home = path.join(top, 'runtime'), nest = path.join(top, 'chats', '猫窝'), sub = path.join(nest, '子对话');
  await mkdir(home, { recursive: true });
  await mkdir(path.join(nest, '.catbox'), { recursive: true });
  await mkdir(path.join(sub, '.catbox'), { recursive: true });
  await writeFile(path.join(sub, '.catbox', 'chat.json'), JSON.stringify({ id: '子对话' }));
  await writeFile(path.join(nest, '.catbox', 'todos.json'), JSON.stringify({
    items: [
      { id: 't_do', text: '把按钮调大', status: 'todo', at: Date.now() },
      {
        id: 't_opts',
        kind: 'triage',
        status: 'todo',
        at: Date.now() - 1000,
        text: '调试接口一直开着，插线就能读页面内容。选项：A 只在调试包开；B 加一个设置开关，默认关；C 维持现状（需解锁手机）。推荐 B：默认安全，验收照样能用。',
      },
      {
        id: 't_chat',
        kind: 'triage',
        status: 'todo',
        at: Date.now() - 2000,
        text: '签名口令写死在脚本里。选项：A 挪进环境变量（老手机证书不变可覆盖装）；B 维持现状。推荐 A：更安全。',
      },
    ],
  }));

  const decideCalls = [];
  const box = createCatbox({
    home,
    selfDir: plat,
    catboxDir: nest,
    agentOptions: { models: async () => ({}) },
    devOptions: { triageDecide: async ({ input }) => { decideCalls.push(input); return { decided: false, reply: '', options: [] }; } },
  });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${box.server.address().port}`;
  const page = await browser.newPage({ viewport: { width: 1100, height: 860 } });
  try {
    let runBody = null;
    await page.route('**/api/dev/todos/run', async route => { runBody = route.request().postDataJSON(); await route.fulfill({ status: 200, contentType: 'application/json', body: '{}' }); });
    await page.goto(`${base}/raw/catbox/tabs/dev/index.html?id=catbox&view=todo`);
    await page.waitForSelector('.need-sec .triage-card');

    // 不再有「讨论」按钮；标题叫「待议」不叫「待分拣」
    assert.equal(await page.locator('button[data-act="discuss"]').count(), 0, '已去掉「讨论」按钮');
    const counts = () => page.evaluate(() => [document.querySelectorAll('.todo-row.selectable').length, document.querySelectorAll('.need-sec .triage-card').length]);
    assert.deepEqual(await counts(), [1, 2]);

    // 选项解析：第一张待议卡片有 3 个可点击选项，B 带「推荐」与理由
    const card1 = page.locator('.triage-card[data-todo-id="t_opts"]');
    assert.equal(await card1.locator('.triage-opt').count(), 3);
    assert.equal(await card1.locator('.triage-opt.rec').getAttribute('data-pick'), 'B');
    assert.match(await card1.locator('.triage-opt.rec').textContent(), /推荐/);
    assert.match(await card1.locator('.triage-opt.rec').textContent(), /默认安全/);

    // 窄屏（手机 390px）：待议正文和可执行正文都占满整行宽度，不被右侧时间/操作挤出一整条空白列
    await page.setViewportSize({ width: 390, height: 844 });
    const geom = await page.evaluate(() => {
      const card = document.querySelector('.triage-card[data-todo-id="t_opts"]');
      const txt = card?.querySelector('.todo-text');
      const row = document.querySelector('.todo-row.selectable');
      const rtxt = row?.querySelector('.todo-text');
      return {
        cardW: card ? card.getBoundingClientRect().width : 0,
        txtW: txt ? txt.getBoundingClientRect().width : 0,
        rowW: row ? row.getBoundingClientRect().width : 0,
        rtxtW: rtxt ? rtxt.getBoundingClientRect().width : 0,
      };
    });
    assert.ok(geom.cardW > 300 && geom.txtW / geom.cardW > 0.85, `待议正文应占满整卡宽度（实际 ${Math.round(geom.txtW)}/${Math.round(geom.cardW)}）`);
    assert.ok(geom.rowW > 300 && geom.rtxtW / geom.rowW > 0.78, `窄屏可执行正文也应占满宽度（实际 ${Math.round(geom.rtxtW)}/${Math.round(geom.rowW)}）`);
    await page.setViewportSize({ width: 1100, height: 860 });

    // 点击选项 B：立刻乐观转入可执行；若服务端失败则自动退回待议并显示报错
    let failOnce = true;
    let holdPick = null;
    await page.route('**/api/dev/todos/reply', async route => {
      const body = route.request().postDataJSON();
      if (body?.pick === 'B' && failOnce) {
        failOnce = false;
        await new Promise(r => { holdPick = r; });
        await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: '测试保存失败' }) });
        return;
      }
      await route.continue();
    });
    await card1.locator('.triage-opt[data-pick="B"]').click();
    // 响应还没回来前，界面已经立刻乐观转入可执行（不在待议里转圈）
    await page.waitForFunction(() => document.querySelectorAll('.triage-card').length === 1);
    for (let i = 0; i < 50 && !holdPick; i++) await page.waitForTimeout(20);
    holdPick();
    // 服务端返回失败：自动退回待议并展示行内报错
    await page.waitForFunction(() => document.querySelectorAll('.triage-card').length === 2);
    assert.match(await card1.locator('.triage-err').textContent(), /测试保存失败/);
    await page.unroute('**/api/dev/todos/reply');

    // 再点一次选项 B：成功，持久转成可执行，正文写上「已定：B ...」
    await Promise.all([
      page.waitForResponse(r => r.url().includes('/api/dev/todos/reply')),
      card1.locator('.triage-opt[data-pick="B"]').click(),
    ]);
    await page.waitForFunction(() => document.querySelectorAll('.triage-card').length === 1);
    assert.deepEqual(await counts(), [2, 1]);
    const afterPick = JSON.parse(await readFile(path.join(nest, '.catbox', 'todos.json'), 'utf8')).items;
    const picked = afterPick.find(x => x.id === 't_opts');
    assert.equal(picked.kind, undefined);
    assert.match(picked.text, /已定：B 加一个设置开关，默认关/);

    // 聚焦输入框时按发送按钮，输入框不失焦（防止手机收键盘吞掉点击）；只拦 mousedown，拦 pointerdown 在 WebKit 触屏上点击就没了
    const card2 = page.locator('.triage-card[data-todo-id="t_chat"]');
    await card2.locator('.triage-input').focus();
    const keptFocus = await page.evaluate(() => {
      const card = document.querySelector('.triage-card[data-todo-id="t_chat"]');
      const btn = card.querySelector('.triage-send');
      return [new PointerEvent('pointerdown', { bubbles: true, cancelable: true }), new MouseEvent('mousedown', { bubbles: true, cancelable: true })].map(ev => { btn.dispatchEvent(ev); return ev.defaultPrevented; });
    });
    assert.deepEqual(keptFocus, [false, true], '聚焦输入框时按发送按钮：pointerdown 放行、mousedown 拦下');

    // 切换目标对话下拉框：可执行和待议都能选目标对话，且点下拉框不误勾选可执行行
    const doRow = page.locator('.todo-row.selectable').first();
    assert.equal(await doRow.locator('.todo-target option').count(), 1, '没点开时只放现在这一个，对话多也不卡');
    await doRow.locator('.todo-target').focus();
    // 挑着的时候待办有变化：先不重画，下拉框不被收掉；挑完再补画
    await doRow.locator('.todo-target').evaluate(e => { e.dataset.mark = '1'; });
    await Promise.all([
      page.waitForResponse(r => r.url().includes('/api/dev/todos?') && r.request().method() === 'GET'),
      page.evaluate(() => fetch('/api/dev/todos', { method: 'POST', headers: { 'X-Catbox': '1', 'Content-Type': 'application/json' }, body: JSON.stringify({ id: 'catbox', from: 'catbox', action: 'add', kind: 'fyi', text: '挑着的时候来的一条' }) })),
    ]);
    await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
    assert.equal(await page.locator('.todo-target[data-mark="1"]').count(), 1, '下拉框还在');
    assert.equal(await page.getByText('挑着的时候来的一条').count(), 0);
    await Promise.all([
      page.waitForResponse(r => r.url().includes('/api/dev/todos') && r.request().method() === 'POST'),
      doRow.locator('.todo-target').selectOption('catbox.子对话'),
    ]);
    await page.waitForFunction(() => document.querySelector('.todo-row.selectable .todo-target')?.value === 'catbox.子对话');
    assert.equal(await doRow.locator('.todo-check').isChecked(), false, '切换下拉框不误触勾选');
    await page.getByText('挑着的时候来的一条').first().waitFor();
    await card2.locator('.todo-target').focus();
    await Promise.all([
      page.waitForResponse(r => r.url().includes('/api/dev/todos') && r.request().method() === 'POST'),
      card2.locator('.todo-target').selectOption('catbox.子对话'),
    ]);
    await page.waitForFunction(() => document.querySelector('.triage-card[data-todo-id="t_chat"] .todo-target')?.value === 'catbox.子对话');
    const savedTarget = JSON.parse(await readFile(path.join(nest, '.catbox', 'todos.json'), 'utf8')).items;
    assert.equal(savedTarget.find(x => x.id === 't_chat')?.target, 'catbox.子对话');

    // 勾选可执行里的项并点击执行：待议项不会跟着发出去
    await page.locator('.todo-row.selectable').nth(0).click();
    await page.click('button[data-act="run"]');
    for (let i = 0; i < 40 && !runBody; i++) await page.waitForTimeout(50);
    assert.ok(runBody?.itemIds?.length === 1 && !runBody.itemIds.includes('t_chat'), '待议条目不跟着执行');

    // 在输入框输入自定义答案按回车：立刻从待议转成可执行待办，不思考不调 Agent
    await card2.locator('.triage-input').fill('行，那就按环境变量来改');
    await Promise.all([
      page.waitForResponse(r => r.url().includes('/api/dev/todos/reply')),
      card2.locator('.triage-input').press('Enter'),
    ]);
    await page.waitForFunction(() => document.querySelectorAll('.triage-card').length === 0);
    assert.equal(decideCalls.length, 0, '自定义答案直接转待办，不再调用 Agent 思考');
    const afterDecide = JSON.parse(await readFile(path.join(nest, '.catbox', 'todos.json'), 'utf8')).items;
    const decided = afterDecide.find(x => x.id === 't_chat');
    assert.equal(decided.kind, undefined);
    assert.match(decided.text, /已定：行，那就按环境变量来改/);
    assert.equal(decided.thread.length, 1);

    // 待办没有「转待议」；点「追加指示」在这一行下面写，手机宽也放得下，写到一半重画不丢，回车接在原文后面；点输入框不算勾选
    const todo = page.locator('.todo-row.selectable', { hasText: '把按钮调大' });
    assert.equal(await page.locator('.todo-row.selectable .todo-move').count(), 0);
    await page.setViewportSize({ width: 390, height: 844 });
    await todo.getByRole('button', { name: '追加指示' }).click();
    const note = todo.locator('.triage-input');
    assert.ok(await note.evaluate(e => e === document.activeElement && e.getBoundingClientRect().width > 200 && document.documentElement.scrollWidth <= innerWidth));
    await note.fill('只改');
    await page.evaluate(() => dispatchEvent(new Event('focus')));
    await note.click();
    assert.equal(await todo.locator('.todo-check').isChecked(), false);
    await note.fill('只改首页的');
    await note.press('Enter');
    await page.locator('.todo-row.selectable', { hasText: '追加指示：只改首页的' }).waitFor();
    await page.waitForFunction(() => !document.querySelector('.todo-row.selectable .triage-ask'));
    assert.equal(JSON.parse(await readFile(path.join(nest, '.catbox', 'todos.json'), 'utf8')).items.find(x => x.id === 't_do').text, '把按钮调大\n\n追加指示：只改首页的');
    await page.setViewportSize({ width: 1100, height: 860 });

    // 再来一条待议，检查英文界面无残留中文
    await page.request.post(`${base}/api/dev/todos`, { headers: { 'X-Catbox': '1' }, data: { id: 'catbox', action: 'add', kind: 'triage', text: 'Pick a color' } });
    await page.goto(`${base}/raw/catbox/tabs/dev/index.html?id=catbox&view=todo&lang=en`);
    await page.waitForSelector('.triage-card');
    const gheads = await page.locator('.gname-left').allTextContents();
    assert.ok(gheads.some(t => /To discuss/.test(t)), `任务分组标题应译为 To discuss，实际：${JSON.stringify(gheads)}`);
    assert.equal(await page.locator('button[data-act="discuss"]').count(), 0);
    assert.match(await page.locator('.triage-card .todo-move').first().textContent(), /Move to to-do/);
    assert.match(await page.locator('.triage-send').first().textContent(), /Send/);
    await page.getByRole('button', { name: 'Add a note' }).first().click();
    assert.deepEqual(await page.locator('.todo-row.selectable .triage-ask').evaluate(e => [e.querySelector('input').placeholder, e.querySelector('button').textContent]), ['Anything to add…', 'Add']);
  } finally {
    await page.close();
    box.server.closeAllConnections?.(); box.server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('进行中卡片：刚派发 15 秒内即使 waiting 尚空也显示「准备中」不误报「对话已停」，超过 15 秒才标「对话已停」', { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-todo-coldstart-'));
  const home = path.join(top, 'runtime'), nest = path.join(top, 'chats', '猫窝'), sub = path.join(nest, '子对话');
  await mkdir(home, { recursive: true });
  await mkdir(path.join(nest, '.catbox'), { recursive: true });
  await mkdir(path.join(sub, '.catbox'), { recursive: true });
  await writeFile(path.join(sub, '.catbox', 'chat.json'), JSON.stringify({ id: '子对话' }));
  const now = Date.now();
  await writeFile(path.join(nest, '.catbox', 'todos.json'), JSON.stringify({
    items: [
      { id: 't_fresh', text: '刚派发的待办', status: 'doing', at: now, startedAt: now },
    ],
  }));
  await writeFile(path.join(sub, '.catbox', 'todos.json'), JSON.stringify({
    items: [
      { id: 't_stale', text: '超时停掉的待办', status: 'doing', at: now - 60000, startedAt: now - 60000 },
    ],
  }));

  const box = createCatbox({
    home,
    selfDir: plat,
    catboxDir: nest,
    agentOptions: { models: async () => ({}) },
  });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${box.server.address().port}`;
  const page = await browser.newPage({ viewport: { width: 1100, height: 860 } });
  try {
    let detailHits = 0;
    await page.route('**/api/cluster?*', async route => {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ nodes: [] }) });
    });
    await page.route('**/api/chat/waiting/detail?*', async route => {
      detailHits++;
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ items: [] }) });
    });
    await page.goto(`${base}/raw/catbox/tabs/dev/index.html?id=catbox&view=todo`);
    // 等 tickLive 真正拿到两张卡片的空 waiting 详情（known === true && !running）
    await page.waitForFunction(() => document.querySelector('.run-card[data-chat="catbox.子对话"]')?.classList.contains('stale'));
    assert.ok(detailHits >= 2, '已拿到两段对话的空 waiting 详情');

    const staleCard = page.locator('.run-card[data-chat="catbox.子对话"]');
    assert.equal(await staleCard.evaluate(el => el.classList.contains('stale')), true, '超过 15 秒无活动标 stale');
    assert.equal(await staleCard.locator('.stale-dot').count(), 1);
    assert.equal(await staleCard.locator('.run-time').textContent(), '对话已停');
    assert.equal(await staleCard.locator('.run-hint').count(), 1, '超时后正常显示已停提示');
    // 刚派发的还没起来：在「开发 › 进行中」写准备中
    await page.goto(`${base}/raw/catbox/tabs/dev/index.html?id=catbox&view=procs`);
    await page.waitForSelector('.run-card[data-chat="catbox"]');
    const freshCard = page.locator('.run-card[data-chat="catbox"]');
    assert.equal(await freshCard.evaluate(el => el.classList.contains('stale')), false, '刚派发的卡片不标 stale');
    assert.equal(await freshCard.locator('.pulse-dot').count(), 1);
    assert.equal(await freshCard.locator('.run-time').textContent(), '准备中');
    assert.equal(await freshCard.locator('.run-hint').count(), 0, '准备中不显示已停提示');

  } finally {
    await page.close();
    box.server.closeAllConnections?.(); box.server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('260px 窄右栏任务页：长对话名下 .todo-target 下拉框右缘不超出卡片', { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-todo-narrow-'));
  const home = path.join(top, 'runtime'), nest = path.join(top, 'chats', '猫窝');
  const longName = '一个特别长用于验证260px窄右栏目标对话下拉框不右侧溢出的子对话名称';
  const sub = path.join(nest, longName);
  await mkdir(home, { recursive: true });
  await mkdir(path.join(nest, '.catbox'), { recursive: true });
  await mkdir(path.join(sub, '.catbox'), { recursive: true });
  await writeFile(path.join(sub, '.catbox', 'chat.json'), JSON.stringify({ id: longName }));
  await writeFile(path.join(nest, '.catbox', 'todos.json'), JSON.stringify({
    items: [
      { id: 't_do', text: '窄右栏可执行待办', status: 'todo', target: `catbox.${longName}`, at: Date.now() },
      { id: 't_tri', kind: 'triage', status: 'todo', target: `catbox.${longName}`, at: Date.now() - 1000, text: '窄右栏待议事项。选项：A 方案一；B 方案二。推荐 A：稳妥。' },
    ],
  }));

  const box = createCatbox({ home, selfDir: plat, catboxDir: nest, agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${box.server.address().port}`;
  const page = await browser.newPage({ viewport: { width: 260, height: 700 } });
  try {
    await page.goto(`${base}/raw/catbox/tabs/dev/index.html?id=catbox&view=todo`);
    await page.waitForSelector('.todo-row.selectable .todo-target');
    await page.waitForSelector('.triage-card .todo-target');
    const got = await page.evaluate(() => {
      const check = rowSel => {
        const row = document.querySelector(rowSel);
        const sel = row?.querySelector('.todo-target');
        const rr = row.getBoundingClientRect(), sr = sel.getBoundingClientRect();
        return { rowRight: Math.round(rr.right), selRight: Math.round(sr.right), selW: Math.round(sr.width) };
      };
      return { todo: check('.todo-row.selectable'), triage: check('.triage-card') };
    });
    assert.ok(got.todo.selW > 0 && got.todo.selRight <= got.todo.rowRight, `待办行 .todo-target 右缘不超出卡片：${JSON.stringify(got.todo)}`);
    assert.ok(got.triage.selW > 0 && got.triage.selRight <= got.triage.rowRight, `待议卡 .todo-target 右缘不超出卡片：${JSON.stringify(got.triage)}`);
  } finally {
    await page.close();
    box.server.closeAllConnections?.(); box.server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
