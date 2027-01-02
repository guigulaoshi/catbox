// 按对话记的东西落盘用 uid：补 uid、认出手工拷贝、坏了认回来；老记录换过去、旧的留一份；归档后新建同名的不沾、恢复回来还在；用量说得出归档的是谁
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCatbox } from '../server.mjs';
import { createLocks } from '../core/locks.mjs';
import { createUidBook, isUid, keepOld } from '../core/uid-book.mjs';
import { createAgentHost } from '../lib/agent/host.mjs';
import { createChatFiles } from '../lib/agent/chat-files.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const read = async f => JSON.parse(await readFile(f, 'utf8')), put = async (f, v) => { await mkdir(path.dirname(f), { recursive: true }); await writeFile(f, typeof v === 'string' ? v : JSON.stringify(v)); };
async function world(t) {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-uid-')), home = path.join(top, 'home'), chatsDir = path.join(top, 'chats'); await mkdir(home); await mkdir(chatsDir);
  const boxes = [];
  const start = async () => {
    const box = createCatbox({ home, selfDir: plat, catboxDir: path.join(top, 'nest'), chatsDir, agentOptions: { models: async () => ({}) } }); boxes.push(box);
    await new Promise(r => box.server.listen(0, '127.0.0.1', r)); const base = `http://127.0.0.1:${box.server.address().port}`;
    const post = async (p, b) => { const r = await fetch(base + p, { method: 'POST', headers: { 'X-Catbox': '1', 'Content-Type': 'application/json' }, body: JSON.stringify(b) }); return { status: r.status, ...await r.json() }; }, get = p => fetch(base + p).then(r => r.json());
    return { box, post, get };
  };
  t.after(async () => { for (const b of boxes) { b.tokens.close(); b.server.closeAllConnections?.(); b.server.close(); } await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });
  return { top, home, chatsDir, start };
}
const U = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

test('换编号：读进来是现在的编号，写出去是 uid；老记录顺手换；清单里没有的原样带着；埋掉的下回写时去掉', async () => {
  let nodes = [{ id: 'a', uid: U(1) }, { id: 'b.c', uid: U(2) }, { id: 'catbox' }];
  const u = createUidBook({ nodes: async () => nodes, ms: 0 }), K = { keys: true };
  const book = await u.decode({ a: 1, [U(2)]: 2, [U(9)]: 9, catbox: 3 }, K); assert.deepEqual({ ...Object.fromEntries(Object.entries(book)) }, { catbox: 3, a: 1, 'b.c': 2 });
  assert.deepEqual(await u.encode(book, K), { [U(9)]: 9, [U(1)]: 1, [U(2)]: 2, catbox: 3 });
  const disk = await u.encode(book, K); nodes = [{ id: 'z', uid: U(1) }, { id: 'a', uid: U(3) }]; const later = await u.decode(disk, K); assert.deepEqual([later.z, later.a], [1, undefined], '改名以后跟着走，占了旧编号的新对话不沾');
  assert.deepEqual(await u.decode({ [U(3)]: '新的', a: '老的' }, K), { a: '新的' }, '又有新的又有老的：留新的');
  assert.deepEqual(await u.decode([{ from: U(3), to: 'z', deep: [{ to: U(8) }] }], { fields: ['from', 'to'] }), [{ from: 'a', to: 'z', deep: [{ to: U(8) }] }]);
  u.bury([U(9)]); assert.equal(U(9) in await u.encode(book, K), false);
});

test('恢复归档：占过同一个编号、刚归档掉的那段还在上一回的清单里，也不认成它', async () => {
  let nodes = [{ id: 'a', uid: U(2) }]; const u = createUidBook({ nodes: async () => nodes, ms: 0 }), K = { keys: true };
  await u.names(); nodes = []; u.expect([['a', U(1)]]);
  assert.deepEqual(await u.encode({ a: 1 }, K), { [U(1)]: 1 }); assert.deepEqual({ ...await u.decode({ [U(1)]: 1, [U(2)]: 2 }, K) }.a, 1);
  nodes = [{ id: 'a', uid: U(1) }]; assert.deepEqual(await u.encode({ a: 1 }, K), { [U(1)]: 1 });
});

test('起来时：没有 uid 的补上（含归档的），手工拷出来的换新的、原来的不动；chat.json 坏了照对照表认回来', async t => {
  const w = await world(t);
  await put(path.join(w.chatsDir, '甲', '.catbox', 'chat.json'), { id: 'jia', name: '甲' });
  await put(path.join(w.home, 'roots.json'), [{ id: 'jia', dir: path.join(w.chatsDir, '甲') }]);
  let s = await w.start(); await s.box.settlePrivate(); const uid = (await s.box.tree.find('jia')).uid; assert.ok(isUid(uid)); assert.deepEqual(Object.keys(await read(path.join(w.home, 'uids.json'))).includes(uid), true);
  // 在访达里把整个文件夹拷成它的下级
  await cp(path.join(w.chatsDir, '甲'), path.join(w.top, 'copy'), { recursive: true }); await cp(path.join(w.top, 'copy'), path.join(w.chatsDir, '甲', '拷贝'), { recursive: true });
  await s.box.settlePrivate(); const all = await s.box.tree.nodes(), copy = all.find(n => n.parent === 'jia'); assert.equal(all.find(n => n.id === 'jia').uid, uid); assert.ok(isUid(copy.uid) && copy.uid !== uid, '拷来的发新的');
  await writeFile(path.join(w.chatsDir, '甲', '.catbox', 'chat.json'), '{坏了'); assert.equal((await s.box.tree.find('jia')).uid, uid, '坏了也认得'); await s.box.settlePrivate(); assert.equal(await readFile(path.join(w.chatsDir, '甲', '.catbox', 'chat.json'), 'utf8'), '{坏了', '坏的不去盖');
});

test('起来以后才建的也马上记进对照表：手工拷一份、原来的又改过名，重启后 uid 还是原来那段的', async t => {
  const w = await world(t); let s = await w.start(); await s.box.settlePrivate(); const { id } = await s.post('/api/tree/add', { name: '小' }), n = await s.box.tree.find(id), copy = path.join(w.chatsDir, '0小的拷贝');
  assert.equal(Object.keys(await read(path.join(w.home, 'uids.json'))).includes(n.uid), true); await cp(n.dir, copy, { recursive: true }); await s.post('/api/tree/location', { id, on: true });
  await writeFile(path.join(w.home, 'roots.json'), JSON.stringify([{ id: 'copy', dir: copy }, { id, dir: n.dir }])); s = await w.start(); await s.box.settlePrivate(); const all = await s.box.tree.nodes(); assert.equal(all.find(x => x.dir === n.dir).uid, n.uid); assert.notEqual(all.find(x => x.dir === copy).uid, n.uid);
});

test('老的按编号记的几份换成 uid，换之前留一份；归档了新建同名的不沾旧的；恢复回来还在', async t => {
  const w = await world(t), at = Date.now();
  await put(path.join(w.chatsDir, '甲', '.catbox', 'chat.json'), { id: 'jia', name: '甲' }); await put(path.join(w.home, 'roots.json'), [{ id: 'jia', dir: path.join(w.chatsDir, '甲') }]);
  await put(path.join(w.chatsDir, '甲', '.catbox', 'schedules.json'), [{ id: 'x', name: '每天', when: '0 3 * * *', command: 'true' }]);
  await put(path.join(w.home, 'seen.json'), { jia: 5 }); await put(path.join(w.home, 'notices.json'), { marks: { jia: { at, text: '有事' } }, done: {}, pending: [] }); await put(path.join(w.home, 'pins.json'), { ids: ['jia'] });
  await put(path.join(w.home, 'schedules', 'state.json'), { 'jia/x': { history: [{ at: 1, end: 2, ok: true, summary: '结论', log: 'l1' }] } }); await put(path.join(w.home, 'schedules', 'jia', 'x', 'l1.log'), '日志');
  await put(path.join(w.home, 'chats.json'), { jia: { natives: { claude: U(7) }, at: 1 } });
  const { box, post, get } = await w.start(); await box.settlePrivate(); const uid = (await box.tree.find('jia')).uid, node = async id => (await get('/api/tree')).nodes.find(n => n.id === id);
  assert.deepEqual((await readdir(path.join(w.home, 'before-uid'))).sort(), ['chats.json', 'notices.json', 'pins.json', 'seen.json', 'state.json']); assert.deepEqual(await read(path.join(w.home, 'before-uid', 'seen.json')), { jia: 5 });
  assert.equal((await node('jia')).phase, 'done'); await post('/api/chat/seen', { id: 'jia', at: 9 }); assert.deepEqual(await read(path.join(w.home, 'seen.json')), { [uid]: 9 });
  await box.notices.mark('jia', '又有事'); assert.deepEqual(Object.keys((await read(path.join(w.home, 'notices.json'))).marks), [uid]);
  assert.equal((await box.schedules.log('jia', 'x', 'l1')).text, '日志'); assert.deepEqual((await readdir(path.join(w.home, 'schedules'))).sort(), ['state.json', uid].sort());
  await box.chats.setNative('jia', 'claude', U(8), ''); assert.deepEqual(Object.keys(await read(path.join(w.home, 'chats.json'))), [uid]);

  assert.equal((await post('/api/tree/remove', { id: 'jia' })).status, 200); const tid = (await get('/api/trash')).items[0].tid;
  const again = await post('/api/tree/add', { name: '甲', id: 'jia' }); assert.equal(again.id, 'jia'); assert.notEqual((await box.tree.find('jia')).uid, uid);
  const fresh = await node('jia'); assert.deepEqual([fresh.phase, fresh.seenAt, fresh.pinned || false], ['', 0, false], '新建同名的干干净净'); assert.equal((await box.chats.all()).jia?.natives, undefined); assert.equal((await box.schedules.list('jia'))[0]?.history?.length || 0, 0);
  assert.equal((await post('/api/tree/remove', { id: 'jia' })).status, 200);

  assert.equal((await post('/api/trash/restore', { tid })).status, 200); assert.equal((await box.tree.find('jia')).uid, uid);
  const back = await node('jia'); assert.deepEqual([back.phase, back.seenAt, back.pinned], ['done', 9, true], '恢复回来都还在'); assert.equal((await box.chats.all()).jia.natives.claude, U(8));
});

test('用量按 uid 记：老的换过去总量不变，改名归到新名字；归档的说得出原来叫什么，归在原来的上级下面', async t => {
  const w = await world(t), { box, post } = await w.start(); const a = (await post('/api/tree/add', { name: '甲' })).id, k = (await post('/api/tree/add', { name: '小', parent: a })).id, uid = (await box.tree.find(k)).uid;
  await box.tokens.summary(); const { DatabaseSync } = await import('node:sqlite'), db = new DatabaseSync(box.tokens.dbFile), rows = () => { const d = new DatabaseSync(box.tokens.dbFile); try { return d.prepare('SELECT DISTINCT talk_id FROM token_daily').all().map(r => r.talk_id); } finally { d.close(); } };
  db.prepare("INSERT INTO token_sources (source_key, talk_id, agent, native_id, file_path, input_tokens, output_tokens, total_tokens, turns, updated_at) VALUES (?, ?, 'codex', 'n', '', 100, 50, 150, 2, 1)").run(`${k}|codex|n`, k);
  db.prepare("INSERT INTO token_daily (day, talk_id, agent, input_tokens, output_tokens, total_tokens, turns, updated_at) VALUES ('2026-01-02', ?, 'codex', 100, 50, 150, 2, 1)").run(k); db.close();
  let s = await box.tokens.scan(true); assert.deepEqual(rows(), [uid]); assert.deepEqual([s.byId[k].own.total, s.byId[a].tree.total, s.grandTotal.total], [150, 150, 150]);
  const mv = await post('/api/tree/move', { id: k, parent: '' }), { id } = mv; assert.equal(mv.status, 200, JSON.stringify(mv)); s = await box.tokens.scan(true); assert.equal(s.byId[id].own.total, 150); assert.equal(s.byId[a].tree.total, 0); assert.deepEqual(rows(), [uid], '库里没动');
  await post('/api/tree/remove', { id }); s = await box.tokens.scan(true); assert.deepEqual([s.grandTotal.total, Object.keys(s.daily[0].byTalk)], [150, [id]]);
});

test('旧的只留一回，过了期清空，再来不重留', async t => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-keep-')); t.after(() => rm(top, { recursive: true, force: true })); const f = path.join(top, 'a.json'), d = path.join(top, 'old');
  assert.equal(keepOld([f], d), false, '没有老东西不建'); await writeFile(f, '1'); assert.equal(keepOld([f], d), true); await writeFile(f, '2'); assert.equal(keepOld([f], d), false); assert.equal(await readFile(path.join(d, 'a.json'), 'utf8'), '1');
  keepOld([f], d, { now: () => Date.now() + 61 * 864e5 }); assert.deepEqual(await readdir(d), []); assert.equal(keepOld([f], d), false);
});

test('待办指定「在哪做」盘上记 uid：改名、移动不用改文件；那段归档了当没指定，恢复回来还认得', async t => {
  const w = await world(t), { box, post, get } = await w.start(); const a = (await post('/api/tree/add', { name: '甲' })).id, b = (await post('/api/tree/add', { name: '乙' })).id;
  const na = await box.tree.find(a), nb = await box.tree.find(b), file = path.join(na.dir, '.catbox', 'todos.json');
  assert.equal((await post('/api/dev/todos', { id: a, action: 'add', text: '做一件事', target: b })).status, 200);
  const target = async () => (await get(`/api/dev/todos?id=${encodeURIComponent(a)}`)).todos[0].target, disk = async () => (await read(file)).items[0].target;
  assert.deepEqual([await disk(), await target()], [nb.uid, b]);
  const moved = (await post('/api/tree/move', { id: b, parent: a })).id; assert.notEqual(moved, b); assert.deepEqual([await disk(), await target()], [nb.uid, moved]);
  await post('/api/tree/remove', { id: moved }); assert.equal(await disk(), nb.uid);
  await post('/api/dev/todos', { id: a, action: 'add', text: '又一件' }); assert.ok((await read(file)).items.some(x => x.target === nb.uid), '改别的条目不丢');
  await post('/api/trash/restore', { tid: (await get('/api/trash')).items[0].tid }); assert.ok((await get(`/api/dev/todos?id=${encodeURIComponent(a)}`)).todos.some(x => x.target === moved));
});

test('占着设备的对话换了编号：占用跟着走', async () => {
  const locks = createLocks({}); assert.equal((await locks.take({ name: 'phone', chat: 'a', what: '验收', hold: true })).ok, true);
  await locks.take({ name: 'phone', chat: 'b', what: '排队' }); locks.remap({ a: 'x.a', b: 'x.b' });
  assert.deepEqual([locks.list()[0].holder.chat, locks.waits()[0].chat], ['x.a', 'x.b']); locks.close();
});

test('问 uid 不跟移动排队；目录这会儿不在的照对照表回', async t => {
  const w = await world(t), s = await w.start(); await s.box.settlePrivate(); const a = (await s.post('/api/tree/add', { name: '甲' })).id, b = (await s.post('/api/tree/add', { name: '乙' })).id, nb = await s.box.tree.find(b);
  let go, began; const hold = new Promise(r => { go = r; }), started = new Promise(r => { began = r; }), moving = s.box.tree.move({ id: a, parent: b, beforeMove: async () => { began(); await hold; } }).catch(() => {});
  await started; assert.equal(await s.box.tree.uidFor(b), nb.uid, '那边还没挪完也答得上'); go(); await moving;
  await rm(nb.dir, { recursive: true, force: true }); assert.equal(await s.box.tree.uidFor(b), nb.uid);
});

test('对话服务按对话存的几份：一时问不到 uid 时读写还是同一条；没问到过的先按编号记，问到了留后写的；编号挪走就不再照旧的认', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'catbox-chat-files-')); t.after(() => rm(dir, { recursive: true, force: true }));
  let uids = { a: U(1), b: U(2) }, down = false; const uidOf = async id => { if (down) throw new Error('没答上来'); return uids[id] || ''; }, modes = () => read(path.join(dir, 'agent-modes.json'));
  const h = createAgentHost({ runtimeDir: dir, uidOf }); await h.setMode('a', 'term');
  down = true; assert.equal(await h.modeOf('a'), 'term'); await h.setMode('a', 'chat'); assert.deepEqual(Object.keys(await modes()), [U(1)]);
  down = false; assert.equal(await h.modeOf('a'), 'chat', '问不到时改的也算数');
  // 挪走时收掉：编号让给别的对话以后不沾
  h.close('a', { clear: true }); down = true; await h.setMode('a', 'term'); down = false; uids = { a: U(3), b: U(2) };
  assert.equal(await h.modeOf('a'), 'term'); assert.equal((await modes())[U(1)].mode, 'chat');

  let at = 1; const f = createChatFiles(dir, { uidOf, now: () => at++ }), b = await f.who('b'); f.set('limits', b, { at: 1 }); f.set('modes', b, 'term');
  const g = createChatFiles(dir, { uidOf, now: () => at++ }); down = true; const lost = await g.who('b'); assert.equal(lost.uid, ''); g.set('limits', lost, null); g.set('modes', lost, 'chat'); assert.equal(g.get('limits', lost), null);
  down = false; const again = await g.who('b'); assert.deepEqual([g.get('limits', again), g.get('modes', again).mode], [null, 'chat'], '拿掉的、改掉的都换过去，不留旧的'); assert.equal('b' in await modes(), false);
});

test('没带 uid 的老记录：有一条问不到不耽误别的；认不出是哪段的，选的方式留着等认出来，额度记号拿掉', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'catbox-chat-files-')); t.after(() => rm(dir, { recursive: true, force: true }));
  await put(path.join(dir, 'agent-modes.json'), { ok: 'term', usb: 'term', bad: 'term' }); await put(path.join(dir, 'limits.json'), { ok: { at: 5 }, usb: { at: 5 } });
  const uids = { ok: U(1), usb: '', bad: null }, f = createChatFiles(dir, { uidOf: async id => { if (uids[id] === null) throw new Error('没答上来'); return uids[id]; } });
  assert.equal(f.get('modes', await f.who('ok')).mode, 'term'); assert.deepEqual(await read(path.join(dir, 'agent-modes.json')), { usb: 'term', bad: 'term', [U(1)]: { mode: 'term', uid: U(1) } }); assert.deepEqual(await read(path.join(dir, 'limits.json')), { [U(1)]: { at: 5, uid: U(1) } });
  Object.assign(uids, { usb: U(2), bad: U(3) }); for (const id of ['usb', 'bad']) assert.equal(f.get('modes', await f.who(id)).mode, 'term', `${id} 后来认出来了`);
});

test('对话已经删了，别的设备晚到的「看过了」不再把它写回已读表', async t => {
  const w = await world(t), s = await w.start(); await s.box.settlePrivate();
  const { id } = await s.post('/api/tree/add', { name: '小' }), file = path.join(w.home, 'seen.json'), { uid } = await s.box.tree.find(id);
  assert.equal((await s.post('/api/chat/seen', { id, at: 9 })).status, 200); assert.equal((await read(file))[uid], 9);
  for (const gone of ['meiyou', '../x']) await s.post('/api/chat/seen', { id: gone, at: 10 });
  assert.deepEqual(await read(file), { [uid]: 9 });
});
