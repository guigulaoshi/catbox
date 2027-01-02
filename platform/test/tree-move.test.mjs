// 左栏拖拽排序与跨层级改变从属关系测试：顶层/下级排序持久化、跨父级移动（目录+会话+置顶无损迁移）、不合法从属关系拦截（自身/后代/模板 requires/limit）及无头 UI 拖拽
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCatbox } from '../server.mjs';
import { openBrowser } from './_browser.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const browser = await openBrowser();
test.after(() => browser?.close());

test('树移动接口：同级排序持久化、跨父级移动迁移目录与会话，且严格拦截非法从属关系', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-move-core-'));
  const home = path.join(top, 'home');
  const chats = path.join(top, 'chats');
  const tplDir = path.join(top, 'templates');
  await mkdir(home, { recursive: true });
  await mkdir(chats, { recursive: true });
  await mkdir(path.join(tplDir, 'parent-tpl'), { recursive: true });
  await mkdir(path.join(tplDir, 'child-only'), { recursive: true });
  await writeFile(path.join(tplDir, 'parent-tpl', 'template.json'), JSON.stringify({ name: '母模板' }));
  await writeFile(path.join(tplDir, 'child-only', 'template.json'), JSON.stringify({ name: '专属子模板', requires: 'parent-tpl', limit: 1 }));
  await writeFile(path.join(home, 'roots.json'), '[]');

  const box = createCatbox({
    home, selfDir: plat, chatsDir: chats, catboxDir: path.join(chats, '猫窝'),
    templatesDir: tplDir,
    agentOptions: { models: async () => ({}), has: () => true },
  });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${box.server.address().port}`;
  const post = (p, body) => fetch(`${base}${p}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' }, body: JSON.stringify(body),
  });
  try {
    const a = (await (await post('/api/tree/add', { name: '项目A' })).json()).id;
    const b = (await (await post('/api/tree/add', { name: '项目B' })).json()).id;
    const c = (await (await post('/api/tree/add', { name: '项目C' })).json()).id;

    // 1. 顶层同级排序：把 项目C 拖到 项目A 前面
    const r1 = await post('/api/tree/move', { id: c, parent: '', beforeId: a });
    assert.equal(r1.status, 200);
    const ids1 = (await box.tree.nodes()).filter(n => !n.parent && n.id !== 'catbox').map(n => n.id);
    assert.deepEqual(ids1, [c, a, b], '顶层顺序按 roots.json 持久化');

    // 2. 跨父级移动：把 项目B 拖进 项目A 下面（先给 项目B 记一条会话，验证迁移不丢）
    await box.chats.setAgent(b, 'codex');
    const oldDirB = (await box.tree.find(b)).dir;
    const r2 = await post('/api/tree/move', { id: b, parent: a, beforeId: '' });
    assert.equal(r2.status, 200);
    const j2 = await r2.json();
    assert.equal(j2.moved, true);
    assert.equal(j2.id, `${a}.${b}`);
    assert.equal(existsSync(oldDirB), false, '旧顶层目录已移走');
    const newNodeB = await box.tree.find(j2.id);
    assert.ok(newNodeB && existsSync(newNodeB.dir), '新子目录存在');
    assert.equal(await box.chats.ownAgent(j2.id), 'codex', '会话偏好已无损迁移到新编号');

    // 3. 下级同级排序：在 项目A 下再建一个 子D，把 子D 拖到 项目B 前面
    const d = (await (await post('/api/tree/add', { parent: a, name: '子D' })).json()).id;
    const r3 = await post('/api/tree/move', { id: d, parent: a, beforeId: j2.id });
    assert.equal(r3.status, 200);
    const kidsA = (await box.tree.nodes()).filter(n => n.parent === a).map(n => n.id);
    assert.deepEqual(kidsA, [d, j2.id], '下级顺序持久化到父节点 chat.json');

    // 4. 非法移动拦截：移到自己下面、移到自己后代下面、移猫窝自己、移到猫窝前面
    for (const bad of [
      { id: a, parent: a, beforeId: '' },
      { id: a, parent: j2.id, beforeId: '' },
      { id: 'catbox', parent: a, beforeId: '' },
      { id: c, parent: '', beforeId: 'catbox' },
    ]) {
      const rb = await post('/api/tree/move', bad);
      assert.equal(rb.status, 400, `非法移动应返回 400: ${JSON.stringify(bad)}`);
    }

    // 5. 模板 requires 与 limit 约束校验
    const p1 = (await (await post('/api/tree/add', { name: '母1', template: 'parent-tpl' })).json()).id;
    const p2 = (await (await post('/api/tree/add', { name: '母2', template: 'parent-tpl' })).json()).id;
    const ch1 = (await (await post('/api/tree/add', { parent: p1, name: '专1', template: 'child-only' })).json()).id;
    const ch2 = (await (await post('/api/tree/add', { parent: p2, name: '专2', template: 'child-only' })).json()).id;
    assert.ok(p1 && p2 && ch1 && ch2, '模板测试对话均成功创建');
    // 专属子模板不能拖到普通节点 项目C 下，也不能拖到顶层
    const badReq1 = await post('/api/tree/move', { id: ch1, parent: c, beforeId: '' });
    assert.equal(badReq1.status, 400, '不满足 requires 的父节点应拒绝');
    assert.match((await badReq1.json()).error || '', /需要放在/, '返回 requires 约束报错');
    const badReq2 = await post('/api/tree/move', { id: ch1, parent: '', beforeId: '' });
    assert.equal(badReq2.status, 400, '不满足 requires 移到顶层应拒绝');
    assert.match((await badReq2.json()).error || '', /需要放在/, '移到顶层返回 requires 约束报错');
    // limit=1：母1 下面已有 专1，把 专2 拖到 母1 下面应拒绝
    const badLim = await post('/api/tree/move', { id: ch2, parent: p1, beforeId: '' });
    assert.equal(badLim.status, 400, '超出 limit 限制应拒绝');
    assert.match((await badLim.json()).error || '', /最多只能建/, '返回 limit 约束报错');

    // 6. 外部目录对话移入无痕父对话：即使目录不动，也必须自动写入 .catbox-nobackup 与 hidden: true
    const extDir = path.join(top, 'external-chat');
    await mkdir(extDir, { recursive: true });
    const hidParent = (await (await post('/api/tree/add', { name: '无痕父', hidden: true })).json()).id;
    const extId = (await (await post('/api/tree/add', { name: '外部对话', dir: extDir })).json()).id;
    const rExtMove = await post('/api/tree/move', { id: extId, parent: hidParent, beforeId: '' });
    assert.equal(rExtMove.status, 200, '外部目录对话允许移入无痕父对话');
    assert.ok(await stat(path.join(extDir, '.catbox-nobackup')).then(() => true, () => false), '外部目录移入无痕父对话应写入 .catbox-nobackup');
    const extChatJson = JSON.parse(await readFile(path.join(extDir, '.catbox', 'chat.json'), 'utf8'));
    assert.equal(extChatJson.hidden, true, '外部目录移入无痕父对话应标记 hidden: true');
  } finally {
    box.server.closeAllConnections?.(); box.server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('左栏 UI 拖拽：上边缘排序、中部放进下级，以及不合法目标显示禁止态', { skip: browser ? false : '这台机器没装 Playwright' }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-move-ui-'));
  const home = path.join(top, 'home');
  const chats = path.join(top, 'chats');
  await mkdir(home, { recursive: true });
  await mkdir(chats, { recursive: true });
  await writeFile(path.join(home, 'roots.json'), '[]');

  const box = createCatbox({ home, selfDir: plat, chatsDir: chats, catboxDir: path.join(chats, '猫窝'), agentOptions: { models: async () => ({}), has: () => true } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${box.server.address().port}`;
  const add = name => fetch(`${base}/api/tree/add`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' }, body: JSON.stringify({ name }) }).then(r => r.json());
  const a = (await add('甲')).id;
  const b = (await add('乙')).id;

  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  try {
    await page.goto(`${base}/`);
    await page.waitForSelector(`.node[data-id="${b}"]`);

    // 1. 拖「乙」到「甲」的上边缘（rel=0.1）→ 同级排序到「甲」前面
    await page.evaluate(({ fromId, toId }) => {
      const src = document.querySelector(`.node[data-id="${fromId}"]`);
      const dst = document.querySelector(`.node[data-id="${toId}"]`);
      const rect = dst.getBoundingClientRect();
      const dt = new DataTransfer();
      src.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
      dst.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, clientX: rect.left + 20, clientY: rect.top + rect.height * 0.1, dataTransfer: dt }));
      dst.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, clientX: rect.left + 20, clientY: rect.top + rect.height * 0.1, dataTransfer: dt }));
      src.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer: dt }));
    }, { fromId: b, toId: a });

    await page.waitForFunction(({ first, second }) => {
      const ids = [...document.querySelectorAll('#tree .node')].map(e => e.dataset.id);
      return ids.indexOf(first) >= 0 && ids.indexOf(first) < ids.indexOf(second);
    }, { first: b, second: a });

    // 拖「乙」到底下的「新对话」钮 → 排到最上层的最后
    await page.evaluate(id => {
      const src = document.querySelector(`.node[data-id="${id}"]`), dst = document.getElementById('addroot'), at = { bubbles: true, cancelable: true, dataTransfer: new DataTransfer() };
      for (const [el, type] of [[src, 'dragstart'], [dst, 'dragover'], [dst, 'drop'], [src, 'dragend']]) el.dispatchEvent(new DragEvent(type, at));
    }, b);
    await page.waitForFunction(id => [...document.querySelectorAll('#tree .node')].at(-1).dataset.id === id, b);
    await page.evaluate(({ a, b }) => {   // 放回去，接着测
      const src = document.querySelector(`.node[data-id="${b}"]`), dst = document.querySelector(`.node[data-id="${a}"]`), r = dst.getBoundingClientRect(), at = { bubbles: true, cancelable: true, clientX: r.left + 20, clientY: r.top + r.height * 0.1, dataTransfer: new DataTransfer() };
      for (const [el, type] of [[src, 'dragstart'], [dst, 'dragover'], [dst, 'drop'], [src, 'dragend']]) el.dispatchEvent(new DragEvent(type, at));
    }, { a, b });
    await page.waitForFunction(id => document.querySelector('#tree .node').dataset.id === id, b);

    // 2. 拖「乙」到「甲」的中部（rel=0.5）→ 成为「甲」的下级对话
    await page.evaluate(({ fromId, toId }) => {
      const src = document.querySelector(`.node[data-id="${fromId}"]`);
      const dst = document.querySelector(`.node[data-id="${toId}"]`);
      const rect = dst.getBoundingClientRect();
      const dt = new DataTransfer();
      src.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
      dst.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, clientX: rect.left + 20, clientY: rect.top + rect.height * 0.5, dataTransfer: dt }));
      dst.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, clientX: rect.left + 20, clientY: rect.top + rect.height * 0.5, dataTransfer: dt }));
      src.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer: dt }));
    }, { fromId: b, toId: a });

    await page.waitForSelector(`.node[data-id="${a}.${b}"]`);

    // 3. 拖「甲」到它的下级「甲.乙」中部 → 应标记 .drop-deny 禁止放下
    const denied = await page.evaluate(({ fromId, toId }) => {
      const src = document.querySelector(`.node[data-id="${fromId}"]`);
      const dst = document.querySelector(`.node[data-id="${toId}"]`);
      const rect = dst.getBoundingClientRect();
      const dt = new DataTransfer();
      src.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
      dst.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, clientX: rect.left + 20, clientY: rect.top + rect.height * 0.5, dataTransfer: dt }));
      const hasDeny = dst.classList.contains('drop-deny');
      src.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer: dt }));
      return hasDeny;
    }, { fromId: a, toId: `${a}.${b}` });
    assert.equal(denied, true, '拖到自己的下级时显示禁止态 .drop-deny');
  } finally {
    await page.close();
    box.server.closeAllConnections?.(); box.server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('左栏 UI：移走换了编号，草稿、离线记录、停在哪页跟着新编号走，正看着的还是它；框里有没弄完的先不移', { skip: browser ? false : '这台机器没装 Playwright' }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-move-keep-'));
  const home = path.join(top, 'home'), chats = path.join(top, 'chats');
  await mkdir(home, { recursive: true });
  await mkdir(chats, { recursive: true });
  await writeFile(path.join(home, 'roots.json'), '[]');
  const box = createCatbox({ home, selfDir: plat, chatsDir: chats, catboxDir: path.join(chats, '猫窝'), agentOptions: { models: async () => ({}), has: () => true } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${box.server.address().port}`;
  const post = (p, body) => fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' }, body: JSON.stringify(body) }).then(r => r.json());
  const a = (await post('/api/tree/add', { name: '甲' })).id, b = (await post('/api/tree/add', { name: '乙' })).id;
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await page.route('**/term/**', r => r.fulfill({ contentType: 'text/html', body: '<script>window.catboxCanReload = () => !parent.__busy</script>' }));
  await page.route('**/api/tree', async r => { const res = await r.fetch(), j = await res.json(); await r.fulfill({ response: res, json: { ...j, renamed: { 旧的旧的: b, [b]: `${a}.${b}` } } }); });
  const drag = () => page.evaluate(({ fromId, toId }) => {
    const src = document.querySelector(`.node[data-id="${fromId}"]`), dst = document.querySelector(`.node[data-id="${toId}"]`), rect = dst.getBoundingClientRect(), dataTransfer = new DataTransfer();
    const at = { bubbles: true, cancelable: true, clientX: rect.left + 20, clientY: rect.top + rect.height * 0.5, dataTransfer };
    src.dispatchEvent(new DragEvent('dragstart', at)); dst.dispatchEvent(new DragEvent('dragover', at)); dst.dispatchEvent(new DragEvent('drop', at)); src.dispatchEvent(new DragEvent('dragend', at));
  }, { fromId: b, toId: a });
  try {
    await page.goto(base);
    await page.click(`.node[data-id="${b}"] .name`);
    await page.waitForSelector('#talks iframe[data-ready]:not([data-off])');
    await page.evaluate(b => {
      localStorage.setItem(`catbox-draft:${b}`, '{"text":"没发的话"}');
      localStorage.setItem(`catbox-said:${b}`, '["旧的"]');
      localStorage.setItem(`catbox-items:${b}`, '[]'); localStorage.setItem('catbox-items', JSON.stringify([`catbox-items:${b}`]));
      localStorage.setItem(`catbox.tab.${b}`, '"settings"');
      window.__busy = true;
    }, b);
    await page.evaluate(id => localStorage.setItem(`catbox-said:${id}`, '["新的"]'), `${a}.${b}`);
    await drag();
    await page.waitForSelector('#notice[open]');
    assert.match(await page.textContent('#notice-msg'), /「乙」里有正在录的音/);
    await page.click('#notice-yes');
    assert.ok(await box.tree.find(b), '没移');
    await page.evaluate(() => { window.__busy = false; });
    await drag();
    await page.waitForSelector(`.node[data-id="${a}.${b}"][aria-current="true"]`);
    await page.waitForFunction(b => !localStorage.getItem(`catbox-draft:${b}`), b);
    const got = await page.evaluate(id => ['catbox-draft:', 'catbox-said:', 'catbox.tab.'].map(k => localStorage.getItem(k + id)).concat(localStorage.getItem('catbox-items'), JSON.parse(localStorage.getItem('catbox.pick'))), `${a}.${b}`);
    assert.equal(got[0], '{"text":"没发的话"}');
    assert.equal(got[1], '["新的"]', '新编号已经有的不盖');
    assert.equal(got[2], '"settings"');
    assert.deepEqual(JSON.parse(got[3]), [`catbox-items:${a}.${b}`]);
    assert.equal(got[4], `${a}.${b}`);
  } finally {
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    await page.close();
    box.server.closeAllConnections?.(); box.server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
