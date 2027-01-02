// 等别人处理的有期限：到期转成待议要用户了断——现在解决、丢弃，或只延一次；没到期的不动。无痕对话跨对话接口不列、不按名字给
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDev } from '../core/dev.mjs';
import { createCatbox } from '../server.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url))), DAY = 86400e3;

test('待办追加指示：接在原文后面、执行时一起发；待办不能转成待议；待议、在执行和做完的不收', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-add-')), file = path.join(top, '.catbox', 'todos.json');
  const dev = createDev({ home: top, selfDir: plat, catboxDir: top, tree: { nodes: async () => [], find: async () => null } });
  const list = async () => JSON.parse(await readFile(file, 'utf8')).items, act = (action, more) => dev.mutateTodo({ id: 'catbox', action, ...more });
  try {
    await mkdir(path.dirname(file), { recursive: true });
    await act('add', { text: '换个图标' }); await act('add', { text: '要哪种颜色', kind: 'triage' });
    const [ask, it] = await list();
    await act('append', { itemId: it.id, text: '  用圆角的 ' }); await act('append', { itemId: it.id, text: '深浅色都要' });
    assert.equal((await list())[1].text, '换个图标\n\n追加指示：用圆角的\n\n追加指示：深浅色都要');
    await assert.rejects(act('kind', { itemId: it.id, kind: 'triage' }), /不能转成待议/);
    await assert.rejects(act('append', { itemId: ask.id, text: '红' }), /只有待办/);
    for (const [status, why] of [['doing', /在执行/], ['done', /做完/]]) { await act('status', { itemId: it.id, status }); await assert.rejects(act('append', { itemId: it.id, text: '晚了' }), why); }
    assert.ok(!(await list()).some(x => /晚了|红/.test(x.text)) && !(await list())[1].kind);
  } finally { await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});

test('等别人处理：到期转待议；再等一次后只剩两个选择；丢弃当场了结；选解决变成待办', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-wait-')), file = path.join(top, '.catbox', 'todos.json');
  let t = Date.now();
  const dev = createDev({ home: top, selfDir: plat, catboxDir: top, tree: { nodes: async () => [], find: async () => null }, now: () => t });
  const one = async text => JSON.parse(await readFile(file, 'utf8')).items.find(x => x.text.includes(text));
  const pick = async (text, key) => dev.replyTriage({ id: 'catbox', itemId: (await one(text)).id, pick: key });
  try {
    await mkdir(path.dirname(file), { recursive: true });
    for (const [text, waitDays] of [['等甲回信'], ['等乙报价'], ['等丙很久', 30]]) await dev.mutateTodo({ id: 'catbox', action: 'add', text, status: 'waiting', ...(waitDays ? { waitDays } : {}) });
    t += 6 * DAY; assert.equal(await dev.expireWaiting(), 0, '没到期不动');
    t += 2 * DAY; assert.equal(await dev.expireWaiting(), 2);
    let it = await one('等甲回信');
    assert.deepEqual([it.status, it.kind, it.options.map(o => o.key)], ['todo', 'triage', ['A', 'B', 'C']]);
    assert.match(it.text, /已经等了 8 天/);
    assert.equal((await one('等丙很久')).status, 'waiting', '自己定了更长期限的接着等');

    await pick('等甲回信', 'C');
    it = await one('等甲回信');
    assert.deepEqual([it.text, it.status, it.kind], ['等甲回信', 'waiting', undefined]);
    t += 8 * DAY; assert.equal(await dev.expireWaiting(), 1);
    it = await one('等甲回信');
    assert.deepEqual(it.options.map(o => o.key), ['A', 'B'], '只能延一次');
    assert.match(it.text, /已经等了 16 天/);
    await pick('等甲回信', 'B');
    it = await one('等甲回信');
    assert.deepEqual([it.text, it.status], ['等甲回信', 'done']);

    await pick('等乙报价', 'A');
    it = await one('等乙报价');
    assert.deepEqual([it.status, it.kind], ['todo', undefined]);
    assert.match(it.text, /等乙报价[\s\S]*已定：A 现在解决/);
  } finally { await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
});

test('以前记下、没有期限的也按记下的时间算；手动改回待办再等，期限重新算', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-wait-old-')), file = path.join(top, '.catbox', 'todos.json');
  const t = Date.now(), dev = createDev({ home: top, selfDir: plat, catboxDir: top, tree: { nodes: async () => [], find: async () => null }, now: () => t });
  try {
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, JSON.stringify({ items: [{ id: 'a', text: '老的', status: 'waiting', at: t - 20 * DAY }, { id: 'b', text: '新的', status: 'waiting', at: t - 20 * DAY, waitingAt: t - DAY }] }));
    assert.equal(await dev.expireWaiting(), 1);
    await dev.mutateTodo({ id: 'catbox', action: 'status', itemId: 'a', status: 'waiting' });
    const a = JSON.parse(await readFile(file, 'utf8')).items.find(x => x.id === 'a');
    assert.deepEqual([a.status, a.kind, a.waitUntil], ['waiting', undefined, t + 7 * DAY]);
  } finally { await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
});

test('到期待议：自定义答案立刻转为待办不问 Agent；放回去等换回原话、算延过一次；没记时间的从现在起算', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-wait-re-')), file = path.join(top, '.catbox', 'todos.json');
  let t = Date.now();
  const dev = createDev({ home: top, selfDir: plat, catboxDir: top, tree: { nodes: async () => [], find: async () => null }, now: () => t,
    triageDecide: async () => assert.fail('自定义答案也不该问 Agent') });
  const read = async id => JSON.parse(await readFile(file, 'utf8')).items.find(x => x.id === id);
  try {
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, JSON.stringify({ items: [{ id: 'a', text: '等报价', status: 'waiting', at: t - 9 * DAY }, { id: 'b', text: '等回信', status: 'waiting', at: t - 9 * DAY }, { id: 'c', text: '手写的', status: 'waiting' }] }));
    assert.equal(await dev.expireWaiting(), 2);
    assert.deepEqual([(await read('c')).status, (await read('c')).waitUntil], ['waiting', t + 7 * DAY]);
    const r = await dev.replyTriage({ id: 'catbox', itemId: 'a', text: '直接换一家做' });
    assert.equal(r.decided, true);
    const a = await read('a');
    assert.deepEqual([a.status, a.kind, a.text], ['todo', undefined, '等报价\n已定：直接换一家做']);
    await dev.mutateTodo({ id: 'catbox', action: 'status', itemId: 'b', status: 'waiting' });
    assert.deepEqual([(await read('b')).text, (await read('b')).waitTimes], ['等回信', 1]);
    t += 8 * DAY; await dev.expireWaiting();
    const b = await read('b');
    assert.equal(b.text.match(/到期了/g).length, 1);
    assert.equal(b.options.length, 2, '只能延一次');
  } finally { await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
});

test('无痕对话：跨对话接口不列、按名字找不到；写准确编号能读', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-relay-hid-')), home = path.join(top, 'home'), chats = path.join(top, 'chats');
  await mkdir(home, { recursive: true }); await mkdir(chats, { recursive: true });
  await writeFile(path.join(home, 'roots.json'), '[]');
  const box = createCatbox({ home, selfDir: plat, chatsDir: chats, catboxDir: path.join(chats, '猫窝'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const get = p => fetch(`http://127.0.0.1:${box.server.address().port}${p}`);
  try {
    const up = await box.tree.add({ name: '箱', hidden: true }), id = await box.tree.add({ name: '悄悄话', parent: up });
    await box.tree.add({ name: '平常' });
    const { chats: list } = await (await get('/api/chat/list')).json();
    assert.deepEqual(list.map(c => c.name).filter(n => n !== '猫窝'), ['平常']);
    for (const q of ['悄悄话', '箱/悄悄话']) assert.equal((await get(`/api/chat/read?id=${encodeURIComponent(q)}`)).status, 404);
    assert.equal((await get(`/api/chat/read?id=${encodeURIComponent(id)}`)).status, 200);
  } finally { box.server.closeAllConnections?.(); box.server.close(); await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});

test('到期待议：转回待办、改正文、讨论后拍板，都不留平台那句「已经等了 N 天」和到期选项', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-wait-back-')), file = path.join(top, '.catbox', 'todos.json');
  const t = Date.now();
  const dev = createDev({ home: top, selfDir: plat, catboxDir: top, tree: { nodes: async () => [], find: async () => null }, now: () => t, triageDecide: async () => ({ decided: true, reply: '好', todoText: '' }) });
  const get = async id => JSON.parse(await readFile(file, 'utf8')).items.find(x => x.id === id);
  try {
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, JSON.stringify({ items: ['a', 'b', 'c'].map(id => ({ id, text: `原话${id}`, status: 'waiting', at: t - 20 * DAY, waitingAt: t - 20 * DAY })) }));
    assert.equal(await dev.expireWaiting(), 3);
    await dev.mutateTodo({ id: 'catbox', action: 'kind', itemId: 'a', kind: 'todo' });
    let it = await get('a'); assert.deepEqual([it.text, it.kind, it.overdue, it.options?.length || 0], ['原话a', undefined, undefined, 0]);
    await dev.mutateTodo({ id: 'catbox', action: 'edit', itemId: 'b', text: '改过的' });
    it = await get('b'); assert.deepEqual([it.text, it.kind, it.overdue, it.options?.length || 0], ['改过的', 'triage', undefined, 0]);
    await dev.replyTriage({ id: 'catbox', itemId: 'c', text: '就按上次说的办' });
    it = await get('c'); assert.equal(it.kind, undefined); assert.match(it.text, /^原话c\n已定：/);
  } finally { await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
});

test('待议选项带 done 的（不处理这类）：点了直接算已完成；别的选项照常变成待办，都不叫 Agent', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-triage-done-')), file = path.join(top, '.catbox', 'todos.json');
  const dev = createDev({ home: top, selfDir: plat, catboxDir: top, tree: { nodes: async () => [], find: async () => null }, triageDecide: async () => assert.fail('点选项不该问 Agent') });
  const options = [{ key: 'A', label: '交给 Agent', rec: true }, { key: 'B', label: '不处理', done: true }];
  try {
    await mkdir(path.dirname(file), { recursive: true });
    for (const text of ['甲', '乙']) await dev.mutateTodo({ id: 'catbox', action: 'add', kind: 'triage', text, options });
    const read = async () => JSON.parse(await readFile(file, 'utf8')).items;
    for (const it of await read()) await dev.replyTriage({ id: 'catbox', itemId: it.id, pick: it.text === '甲' ? 'A' : 'B' });
    const by = Object.fromEntries((await read()).map(x => [x.text.split('\n')[0], x]));
    assert.deepEqual([by['甲'].status, by['甲'].kind, by['乙'].status, by['乙'].kind], ['todo', undefined, 'done', undefined]);
    assert.match(by['乙'].text, /已定：B 不处理/);
  } finally { await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
});

test('知会（fyi）：不能执行，点「知道了」算完；要办的转成待办才能执行', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-fyi-')), file = path.join(top, '.catbox', 'todos.json');
  const dev = createDev({ home: top, selfDir: plat, catboxDir: top, tree: { nodes: async () => [], find: async () => null } });
  const read = async () => JSON.parse(await readFile(file, 'utf8')).items[0];
  try {
    await mkdir(path.dirname(file), { recursive: true });
    await dev.mutateTodo({ id: 'catbox', action: 'add', kind: 'fyi', text: '来了封信' });
    const { id, kind } = await read(); assert.equal(kind, 'fyi');
    assert.ok((await dev.runTodos({ id: 'catbox', itemIds: [id] })).error, '派不出去');
    await assert.rejects(dev.mutateTodo({ id: 'catbox', action: 'status', itemId: id, status: 'doing' }), /不用执行/);
    await dev.mutateTodo({ id: 'catbox', action: 'kind', itemId: id, kind: 'do' });
    assert.equal((await read()).kind, undefined);
    await dev.mutateTodo({ id: 'catbox', action: 'kind', itemId: id, kind: 'fyi' });
    await dev.mutateTodo({ id: 'catbox', action: 'status', itemId: id, status: 'done' });
    assert.equal((await read()).status, 'done');
  } finally { await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
});
