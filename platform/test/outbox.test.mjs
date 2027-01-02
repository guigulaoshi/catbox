// 待交箱（手机端）接真的电脑端：先存进设备再交、没回音原样重交、交的时候又改、换编号、两边都改过、强关再开
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCatbox } from '../server.mjs';
import { createOutbox, localId, nativeStore } from '../web/outbox.js';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const mem = (data = new Map()) => ({ data, all: async () => Object.fromEntries([...data].map(([k, v]) => [k, JSON.parse(v)])), put: async (k, v) => { data.set(k, JSON.stringify(v)); }, del: async k => { data.delete(k); } });

async function setup(t) {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-outbox-')), home = path.join(top, 'home'), chats = path.join(top, 'chats'), tpl = path.join(top, 'templates', 'film');
  for (const d of [home, chats, tpl]) await mkdir(d, { recursive: true });
  await writeFile(path.join(home, 'roots.json'), '[]');
  await writeFile(path.join(tpl, 'template.json'), JSON.stringify({ name: '片子', offline: { docs: [{ path: '稿.txt', name: '稿' }] } }));
  const box = createCatbox({ home, selfDir: plat, chatsDir: chats, catboxDir: path.join(chats, '猫窝'), templatesDir: path.dirname(tpl), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${box.server.address().port}`, net = { up: true, lose: false };
  t.after(async () => { box.server.closeAllConnections?.(); box.server.close(); await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
  const ask = async (p, init) => {
    if (!net.up) throw new TypeError('断网');
    const r = await fetch(base + p, init), j = await r.json();
    if (net.lose) { net.lose = false; throw new TypeError('回来的路上断了'); }
    if (!r.ok) throw Object.assign(new Error(j.error), { status: r.status });
    return j;
  };
  const open = (store, more = {}) => createOutbox({ store, get: p => ask(p), post: (p, b) => ask(p, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' }, body: JSON.stringify(b) }), ...more });
  const id = await box.tree.add({ name: '甲', template: 'film' }), file = path.join((await box.tree.find(id)).dir, '稿.txt');
  await writeFile(file, '原稿');
  return { box, net, open, id, file, read: () => readFile(file, 'utf8'), ask };
}

test('离线改稿：存进设备，强关再开还在；连上就交，正本换成新的', async t => {
  const { net, open, id, read } = await setup(t);
  const store = mem(), a = open(store);
  await a.refresh();
  const uid = a.uidOf(id);
  assert.equal(a.doc(uid, '稿.txt').text, '原稿', '没打开过的也预存了');
  net.up = false;
  await a.edit({ uid, id, path: '稿.txt' }, '飞机上改的');
  await a.flush();
  const b = open(mem(store.data));
  await b.ready;
  assert.equal(b.doc(uid, '稿.txt').text, '飞机上改的');
  assert.equal(b.waiting().length, 1);
  net.up = true;
  await b.flush();
  assert.equal(await read(), '飞机上改的');
  assert.equal(b.waiting().length, 0);
});

test('电脑收下了、回音丢了，期间手机又改：原样重交，不算两边都改过', async t => {
  const { net, open, id, read, ask } = await setup(t);
  const a = open(mem());
  await a.refresh();
  const uid = a.uidOf(id), d = { uid, id, path: '稿.txt' };
  net.up = false; await a.edit(d, '一'); await a.flush(); net.up = true;
  net.lose = true; await a.flush();
  assert.equal(await read(), '一');
  await a.edit(d, '二'); await a.flush();
  assert.equal(await read(), '二');
  assert.deepEqual((await ask('/api/sync')).conflicts, []);
  assert.equal(a.waiting().length, 0);
});

test('两边都改过：手机上还是自己那份，等合完再换成定下来的', async t => {
  const { net, open, id, file, read, ask } = await setup(t);
  const a = open(mem());
  await a.refresh();
  const uid = a.uidOf(id), d = { uid, id, path: '稿.txt' };
  net.up = false; await a.edit(d, '手机版'); await a.flush();
  await writeFile(file, '电脑版'); net.up = true;
  await a.flush(); await a.refresh();
  assert.equal(await read(), '电脑版');
  assert.equal(a.doc(uid, '稿.txt').text, '手机版');
  const [c] = (await ask('/api/sync')).conflicts, { hash } = await ask(`/api/sync?chat=${encodeURIComponent(id)}&id=${c.id}`);
  assert.equal(a.doc(uid, '稿.txt').conflict, c.id);
  await ask('/api/sync/resolve', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' }, body: JSON.stringify({ chat: id, id: c.id, use: 'text', text: '合好的', hash }) });
  await a.refresh();
  assert.equal(a.doc(uid, '稿.txt').text, '合好的');
  assert.ok(!a.doc(uid, '稿.txt').conflict);
});

test('离线新建对话、写稿、写好要发的话：连上后按顺序落地，编号换成正式的', async t => {
  const { box, net, open, id } = await setup(t);
  const moved = {}, a = open(mem(), { onMoved: m => Object.assign(moved, m) });
  await a.refresh();
  net.up = false;
  const n = await a.newChat({ name: '飞机上的新片', parent: null, template: 'film', docs: [{ path: '稿.txt', name: '稿' }] });
  assert.equal(n.id, localId(n.uid));
  await a.edit({ uid: n.uid, id: n.id, path: '稿.txt' }, '第一句');
  await a.say({ id: n.id, text: '帮我顺一遍' });
  await a.flush();
  assert.equal(a.waiting().length, 3);
  net.up = true;
  await a.flush();
  const node = (await box.tree.nodes()).find(x => x.uid === n.uid);
  assert.equal(moved[n.id], node.id);
  assert.equal(await readFile(path.join(node.dir, '稿.txt'), 'utf8'), '第一句');
  // 测试里没有对话服务：话留着，已经记到正式编号下
  assert.deepEqual(a.messages(node.id).map(m => [m.text, m.state]), [['帮我顺一遍', 'retry']]);
  assert.equal(a.waiting().length, 1);
  assert.notEqual(node.id, id);
});

test('写不进设备就报错，不说已经存好', async t => {
  const { net, open, id } = await setup(t);
  const store = mem(), a = open(store);
  await a.refresh();
  net.up = false; store.put = async () => { throw new Error('存满了'); };
  await assert.rejects(a.edit({ uid: a.uidOf(id), id, path: '稿.txt' }, '新的'), /存满了/);
});

test('屏幕上还是旧稿时存着的换成了电脑新稿，接着写：两份都留着，不盖掉电脑上的', async t => {
  const { open, id, file, read, ask } = await setup(t), a = open(mem());
  await a.refresh();
  const uid = a.uidOf(id), d = { uid, id, path: '稿.txt' };
  await writeFile(file, '原稿。电脑加的一段。');
  await a.refresh();
  await a.edit(d, '原稿。手机加的。', '原稿'); await a.flush();
  assert.equal(await read(), '原稿。电脑加的一段。');
  assert.equal((await ask('/api/sync')).conflicts.length, 1);
});

test('取稿子的工夫里又交过一次：取回来的旧稿不盖新的', async t => {
  const { open, id, read, ask } = await setup(t);
  let gate = null;
  const store = mem(), a = open(store, { get: async p => { const j = await ask(p); if (gate && p === '/api/offline/docs') await gate; return j; } });
  await a.refresh();
  const uid = a.uidOf(id), d = { uid, id, path: '稿.txt' };
  let go; gate = new Promise(r => { go = r; });
  const late = a.refresh();
  await a.edit(d, '新写的', '原稿'); await a.flush();
  go(); await late;
  assert.equal(a.doc(uid, '稿.txt').text, '新写的');
  assert.equal(await read(), '新写的');
});

test('写不进设备：稿子标着没存进、过会儿自己再写；要发的话撤掉，重发不会变两条', async t => {
  const { net, open, id } = await setup(t);
  const store = mem(), put = store.put, a = open(store, { retryMs: 5 });
  await a.refresh();
  const uid = a.uidOf(id), d = { uid, id, path: '稿.txt' };
  net.up = false; store.put = async () => { throw new Error('满了'); };
  await assert.rejects(a.edit(d, '写了很多', '原稿'));
  assert.equal(a.doc(uid, '稿.txt').unsaved, true);
  await assert.rejects(a.say({ id, uid, text: '一句' }));
  assert.equal(a.messages(id).length, 0);
  store.put = put;
  for (let i = 0; i < 200 && a.doc(uid, '稿.txt').unsaved; i++) await new Promise(r => setTimeout(r, 5));
  assert.equal(JSON.parse(store.data.get(`doc:${uid}|稿.txt`)).text, '写了很多');
});

test('两个窗口共用一份：另一个窗口离线写的，这个窗口连上后照样交，不被电脑版盖掉', async t => {
  const { net, open, id, read } = await setup(t);
  const data = new Map(), a = open({ ...mem(data), shared: true }), b = open({ ...mem(data), shared: true });
  await a.refresh(); await b.ready; await b.refresh();
  const uid = a.uidOf(id);
  net.up = false; await b.edit({ uid, id, path: '稿.txt' }, '第二个窗口写的', '原稿'); await b.flush(); net.up = true;
  await a.refresh();
  assert.equal(a.waiting().length, 1);
  await a.flush();
  assert.equal(await read(), '第二个窗口写的');
});

test('太长的稿子不挡别的对话；改短了照样交上', async t => {
  const { box, open, id, read } = await setup(t), a = open(mem());
  const two = await box.tree.add({ name: '乙', template: 'film' }), file2 = path.join((await box.tree.find(two)).dir, '稿.txt');
  await writeFile(file2, '乙稿'); await a.refresh();
  const uid = a.uidOf(id), uid2 = a.uidOf(two);
  await a.edit({ uid, id, path: '稿.txt' }, '长'.repeat(800000), '原稿');
  await a.edit({ uid: uid2, id: two, path: '稿.txt' }, '乙改了', '乙稿'); await a.flush();
  assert.equal(await readFile(file2, 'utf8'), '乙改了');
  assert.match(a.doc(uid, '稿.txt').error, /太长/);
  await a.edit({ uid, id, path: '稿.txt' }, '改短了'); await a.flush();
  assert.equal(await read(), '改短了');
});

test('离线新建的：上级没了就建到最上层并说一声；模板没了说原因、不反复重交；对话归档了稿子还找得到', async t => {
  const { box, net, open, id, ask } = await setup(t), said = [], a = open(mem(), { onOrphan: n => said.push(n) });
  await a.refresh(); net.up = false;
  await a.newChat({ name: '孩子', parent: { id: 'x', uid: 'gone-uid-1' } });
  const c = await a.newChat({ name: '没模板', template: 'nope' });
  net.up = true; await a.flush();
  assert.ok((await ask('/api/tree')).nodes.some(n => n.name === '孩子' && !n.parent));
  assert.deepEqual(said, ['孩子']);
  assert.equal(a.waiting().find(x => x.uid === c.uid).state, 'stop');
  assert.equal(a.failed, false);
  const uid = a.uidOf(id);
  net.up = false; await a.edit({ uid, id, path: '稿.txt' }, '归档前写的', '原稿'); net.up = true;
  await box.tree.remove(id); await a.flush();
  assert.equal(a.docs().find(d => d.uid === uid).state, 'lost');
  assert.equal(a.uidOf(localId(uid)), uid);
});

test('安卓：记下是哪台电脑，写和删都带上；老版 App 不认的照旧能存', async () => {
  const calls = [], make = old => nativeStore(async (m, p) => { calls.push([m, p?.host]); if (m === 'outbox.host') { if (old) throw new Error('unknown'); return 'pc1'; } return m === 'outbox.all' ? {} : true; });
  for (const [old, want] of [[false, 'pc1'], [true, '']]) {
    calls.length = 0;
    const s = make(old);
    await s.all(); await s.put('k', 1); await s.del('k');
    assert.deepEqual(calls.slice(2), [['outbox.put', want], ['outbox.del', want]]);
  }
  const java = await readFile(path.join(plat, 'android/src/local/catbox/workbench/MainActivity.java'), 'utf8');
  for (const m of ['put', 'del']) assert.match(java, new RegExp(`case "outbox\\.${m}": try \\{ Outbox\\.same\\(`));
});

test('正在交的那句拿不回来：标着正在发、drop 回 false；交完就没了', async t => {
  const { open, id } = await setup(t), a = open(mem(), { post: async (p, b) => { mid = a.messages(id).map(m => m.going); got = await a.drop(a.messages(id)[0].key); return { results: b.ops.map(o => ({ opId: o.opId, status: 'done' })) }; } });
  let mid = null, got = null;
  await a.ready; await a.say({ id, text: '发吧' }); await a.flush();
  assert.deepEqual([mid, got, a.messages(id).length], [[true], false, 0]);
});

test('离线新建没建成的能整段删掉：连它的稿子和话；别的对话的不动', async t => {
  const { net, open, id } = await setup(t), a = open(mem());
  await a.refresh(); net.up = false;
  const c = await a.newChat({ name: '没模板', template: 'nope', docs: [{ path: '稿.txt', name: '稿' }] });
  await a.edit({ uid: c.uid, id: c.id, path: '稿.txt' }, '写了一点', '');
  await a.say({ id: c.id, uid: c.uid, text: '开工' }); await a.say({ id, text: '别的话' });
  net.up = true; await a.flush();
  assert.ok(a.chats()[0].error);
  await a.dropChat(c.uid);
  assert.deepEqual([a.chats().length, a.messages(c.id).length, a.docs(c.uid).length], [0, 0, 0]);
});

test('离线新建落地时先报 onMoved 再删本地条目，不留空窗期', async t => {
  const { net, open } = await setup(t);
  const events = [], base = mem();
  const store = {
    ...base,
    async del(k) {
      if (k.startsWith('chat:')) events.push(['del', k]);
      return base.del(k);
    },
  };
  const a = open(store, { onMoved: m => events.push(['moved', m]) });
  await a.refresh();
  net.up = false;
  const n = await a.newChat({ name: '无空窗新片', parent: null, template: 'film' });
  net.up = true;
  await a.flush();
  assert.equal(events.length, 2);
  assert.equal(events[0][0], 'moved');
  assert.ok(events[0][1][n.id], '先登记 localId -> 正式编号');
  assert.deepEqual(events[1], ['del', `chat:${n.uid}`]);
});

test('多文稿经重载（按主键字典序读出）后仍保持模板声明顺序，兼容无 order 旧记录', async t => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-outbox-order-')), home = path.join(top, 'home'), chats = path.join(top, 'chats'), tpl = path.join(top, 'templates', 'multi');
  for (const d of [home, chats, tpl]) await mkdir(d, { recursive: true });
  await writeFile(path.join(home, 'roots.json'), '[]');
  const spec = [{ path: 'script.txt', name: '口播稿' }, { path: 'outline.txt', name: '大纲' }, { path: 'a-notes.txt', name: '备注' }];
  await writeFile(path.join(tpl, 'template.json'), JSON.stringify({ name: '多稿', offline: { docs: spec } }));
  const box = createCatbox({ home, selfDir: plat, chatsDir: chats, catboxDir: path.join(chats, '猫窝'), templatesDir: path.dirname(tpl), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${box.server.address().port}`;
  t.after(async () => { box.server.closeAllConnections?.(); box.server.close(); await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
  const id = await box.tree.add({ name: '多稿片', template: 'multi' }), dir = (await box.tree.find(id)).dir;
  for (const d of spec) await writeFile(path.join(dir, d.path), `内容:${d.name}`);
  // 模拟 IndexedDB：all() 始终按主键字典序返回
  const sortedMem = (data = new Map()) => ({
    data,
    all: async () => Object.fromEntries([...data].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, v]) => [k, JSON.parse(v)])),
    put: async (k, v) => { data.set(k, JSON.stringify(v)); },
    del: async k => { data.delete(k); },
  });
  const ask = async (p, init) => { const r = await fetch(base + p, init), j = await r.json(); if (!r.ok) throw Object.assign(new Error(j.error), { status: r.status }); return j; };
  const open = store => createOutbox({ store, get: p => ask(p), post: (p, b) => ask(p, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' }, body: JSON.stringify(b) }) });

  const store = sortedMem(), a = open(store);
  await a.refresh();
  const uid = a.uidOf(id);
  const made = await a.newChat({ name: '离线多稿', parent: null, template: 'multi', docs: spec });

  // 模拟关闭重开：按主键字典序从存储恢复
  const b = open(sortedMem(store.data));
  await b.ready;
  assert.deepEqual(b.docs(uid).map(d => d.path), ['script.txt', 'outline.txt', 'a-notes.txt']);
  assert.deepEqual(b.docs(made.uid).map(d => d.path), ['script.txt', 'outline.txt', 'a-notes.txt']);

  // 兼容无 order 字段的旧记录：有 order 的在前，无 order 的按原序兜底
  const legacyData = new Map([
    ['doc:old|z.txt', JSON.stringify({ uid: 'old', id: 'old', path: 'z.txt', name: 'Z', base: { text: '', hash: '' }, text: '', at: 0 })],
    ['doc:old|a.txt', JSON.stringify({ uid: 'old', id: 'old', path: 'a.txt', name: 'A', base: { text: '', hash: '' }, text: '', at: 0 })],
    ['doc:old|m.txt', JSON.stringify({ uid: 'old', id: 'old', path: 'm.txt', name: 'M', order: 0, base: { text: '', hash: '' }, text: '', at: 0 })],
  ]);
  const c = open(sortedMem(legacyData));
  await c.ready;
  assert.deepEqual(c.docs('old').map(d => d.path), ['m.txt', 'a.txt', 'z.txt']);
});

test('离线新建：把发起它的那段一起交上去，最上层的新对话沿用那段的 Agent 和模型', async t => {
  const { box, open, id, ask } = await setup(t), from = { id, uid: await box.tree.uidFor(id) }, ops = [];
  const post = (p, b) => { ops.push(...b.ops); return ask(p, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' }, body: JSON.stringify(b) }); };
  await box.chats.setAgent(id, 'claude');
  await box.chats.setTune(id, 'claude', { model: 'haiku', effort: 'low' });
  const want = await box.chats.ownTunes(id), a = open(mem(), { post });
  await a.newChat({ name: '路上想到的', from }); await a.flush();
  assert.deepEqual(ops.find(o => o.type === 'chat.create').from, from);
  const made = (await box.tree.nodes()).find(n => n.name === '路上想到的');
  assert.deepEqual(await box.chats.ownTunes(made.id), want);
});
