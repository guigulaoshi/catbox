// 离线补交：分诊每种情况、断在半路重交、三份快照、采用与撤回、路径与版本把关
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCatbox } from '../server.mjs';
import { createSync, hashOf, PROTO } from '../core/sync.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
let n = 0;
const oid = () => `op-${String(++n).padStart(8, '0')}`;
const base = text => ({ hash: hashOf(text), text });

async function setup(t) {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-sync-')), home = path.join(top, 'home'), chats = path.join(top, 'chats'), tpl = path.join(top, 'templates', 'film');
  for (const d of [home, chats, tpl]) await mkdir(d, { recursive: true });
  await writeFile(path.join(home, 'roots.json'), '[]');
  await writeFile(path.join(tpl, 'template.json'), JSON.stringify({ name: '片子', offline: { docs: [{ path: 'project/稿.txt', name: '稿', also: ['旧稿.txt'] }, { path: '../外面.txt' }] } }));
  const make = () => createCatbox({ home, selfDir: plat, chatsDir: chats, catboxDir: path.join(chats, '猫窝'), templatesDir: path.dirname(tpl), agentOptions: { models: async () => ({}) } });
  const box = make();
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const at = `http://127.0.0.1:${box.server.address().port}`;
  t.after(async () => { box.server.closeAllConnections?.(); box.server.close(); await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
  const post = async (p, body) => { const r = await fetch(at + p, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' }, body: JSON.stringify(body) }); return { code: r.status, ...await r.json() }; };
  const get = p => fetch(at + p).then(r => r.json());
  const push = async (...ops) => (await post('/api/sync/push', { proto: PROTO, ops })).results;
  const id = await box.tree.add({ name: '甲', template: 'film' });
  const uid = await box.tree.uidFor(id), file = path.join((await box.tree.find(id)).dir, 'project', '稿.txt');
  const put = (text, from, more = {}) => ({ opId: oid(), type: 'doc.put', chat: { id, uid }, path: 'project/稿.txt', base: base(from), text, ...more });
  const write = async text => { await mkdir(path.dirname(file), { recursive: true }); await writeFile(file, text); };
  return { top, home, box, post, get, push, id, uid, file, put, write, read: () => readFile(file, 'utf8') };
}

test('没分叉的直接落地：新稿、快进、内容相同、只有电脑改过', async t => {
  const { push, put, write, read } = await setup(t);
  assert.equal((await push(put('第一稿', '')))[0].how, 'new');
  assert.equal(await read(), '第一稿');
  assert.equal((await push(put('第二稿', '第一稿')))[0].how, 'fast');
  assert.equal(await read(), '第二稿');
  assert.equal((await push(put('第二稿', '第一稿')))[0].how, 'same');
  await write('电脑改的');
  const [r] = await push(put('第二稿', '第二稿'));
  assert.deepEqual([r.how, r.hash], ['kept', hashOf('电脑改的')]);
  assert.equal(await read(), '电脑改的');
});

test('两边都改过：三份都留着，正本一字不变；采用后能撤回', async t => {
  const { push, put, write, read, get, post, id } = await setup(t);
  await write('电脑版');
  const [r] = await push(put('手机版', '原稿'));
  assert.equal(r.status, 'conflict');
  assert.equal(await read(), '电脑版');
  const { conflicts } = await get('/api/sync');
  assert.equal(conflicts.length, 1);
  const q = `/api/sync?chat=${encodeURIComponent(id)}&id=${r.conflict}`, d = await get(q);
  assert.deepEqual([d.base, d.server, d.client], ['原稿', '电脑版', '手机版']);
  // 看过以后电脑版又变了：不写
  await write('电脑版二');
  assert.equal((await post('/api/sync/resolve', { chat: id, id: r.conflict, use: 'client', hash: d.hash })).code, 409);
  assert.equal(await read(), '电脑版二');
  const now = await get(q);
  assert.equal((await post('/api/sync/resolve', { chat: id, id: r.conflict, use: 'text', text: '合好的', hash: now.hash })).code, 200);
  assert.equal(await read(), '合好的');
  assert.equal((await get('/api/sync')).conflicts.length, 0);
  assert.equal((await post('/api/sync/undo', { chat: id, id: r.conflict })).code, 200);
  assert.equal(await read(), '电脑版二');
  assert.equal((await get('/api/sync')).conflicts.length, 1);
});

test('两边各写了一篇新稿也算两边都改过；同一台设备接着改，还是那一条', async t => {
  const { push, put, write, get } = await setup(t);
  await write('电脑新写的');
  const [a] = await push(put('手机新写的', ''));
  const [b] = await push(put('手机又改了', '手机新写的'));
  assert.deepEqual([a.status, b.status, b.conflict], ['conflict', 'conflict', a.conflict]);
  assert.equal((await get('/api/sync')).conflicts.length, 1);
});

test('重交不重做：同一编号回上次的结果；新对话建好了没记下就断，再交不建第二个', async t => {
  const { home, box, push, put, read, write } = await setup(t);
  const op = put('一', '');
  await push(op); await write('后来改的');
  assert.equal((await push(op))[0].how, 'new');
  assert.equal(await read(), '后来改的');
  const uid = 'uid-12345678', make = { opId: oid(), type: 'chat.create', chat: { id: `local-${uid}`, uid }, name: '飞机上写的', template: 'film' };
  const [r] = await push(make, { opId: oid(), type: 'doc.put', chat: { id: `local-${uid}`, uid }, path: 'project/稿.txt', base: base(''), text: '开头' });
  assert.equal(r.status, 'done');
  await rm(path.join(home, 'sync', 'inbox', `${make.opId}.json`));
  assert.equal((await push(make))[0].id, r.id);
  assert.equal((await box.tree.nodes()).filter(x => x.name === '飞机上写的').length, 1);
  assert.equal(await readFile(path.join((await box.tree.find(r.id)).dir, 'project', '稿.txt'), 'utf8'), '开头');
});

test('对话重名另建一段；对话移动过照样找得到；没了的原件留着', async t => {
  const { home, box, push, put, id } = await setup(t);
  const uid = 'uid-aaaaaaaa';
  const [r] = await push({ opId: oid(), type: 'chat.create', chat: { uid }, name: '甲', template: 'film' });
  assert.equal(r.status, 'done'); assert.notEqual(r.id, id);
  const up = await box.tree.add({ name: '上级' });
  const moved = await box.tree.move({ id, parent: up });
  assert.equal((await push(put('移动后写的', '')))[0].how, 'new');
  assert.equal(await readFile(path.join((await box.tree.find(moved.id)).dir, 'project', '稿.txt'), 'utf8'), '移动后写的');
  const op = put('写给没了的', '', { chat: { id, uid: 'uid-gone0000' } });
  assert.equal((await push(op))[0].status, 'lost');
  assert.equal(JSON.parse(await readFile(path.join(home, 'sync', 'inbox', `${op.opId}.json`), 'utf8')).op.text, '写给没了的');
});

test('消息：文稿有冲突先扣住；对话有了新进展先问；对话服务没起来就下次再交', async t => {
  const { push, put, write, get, post, id, uid } = await setup(t);
  const say = more => ({ opId: oid(), type: 'message.send', chat: { id, uid }, text: '改短一点', after: Date.now(), ...more });
  assert.equal((await push(say()))[0].status, 'retry');
  await write('电脑版');
  const op = say(), [c, m] = await push(put('手机版', '原稿'), op);
  assert.deepEqual([c.status, m.status], ['conflict', 'held']);
  const { hash } = await get(`/api/sync?chat=${encodeURIComponent(id)}&id=${c.conflict}`);
  await post('/api/sync/resolve', { chat: id, id: c.conflict, use: 'client', hash });
  assert.equal((await push(op))[0].status, 'retry', '冲突处理完就不再扣着');
});

test('把关：没声明的文件、经软链跑到外面、原稿对不上、旧版页面、别的电脑，都不写', async t => {
  const { top, push, put, post, file } = await setup(t);
  for (const p of ['AGENTS.md', '../外面.txt', '.catbox/chat.json']) assert.equal((await push(put('x', '', { path: p })))[0].status, 'bad');
  assert.equal((await push(put('x', '', { base: { hash: hashOf('a'), text: 'b' } })))[0].status, 'bad');
  assert.equal((await post('/api/sync/push', { proto: 0, ops: [] })).code, 426);
  assert.equal((await post('/api/sync/push', { proto: PROTO, computer: '别的', ops: [] })).code, 409);
  await mkdir(path.join(top, 'out'));
  // Windows 上用目录联接，不要管理员权限
  await symlink(path.join(top, 'out'), path.dirname(file), 'junction');
  assert.equal((await push(put('x', '')))[0].status, 'bad');
  assert.deepEqual(await readdir(path.join(top, 'out')), []);
});

test('预存清单：带稿子和指纹，另有一份的认存在的那份；无痕对话不给', async t => {
  const { box, get, id } = await setup(t);
  await box.tree.add({ name: '密', template: 'film', hidden: true });
  await writeFile(path.join((await box.tree.find(id)).dir, '旧稿.txt'), '以前写的');
  const { chats } = await get('/api/offline/docs');
  assert.deepEqual(chats.map(c => c.name), ['甲']);
  assert.deepEqual(chats[0].docs, [{ path: '旧稿.txt', name: '稿', text: '以前写的', hash: hashOf('以前写的') }]);
  assert.ok(existsSync((await box.tree.find(id)).dir));
});

test('看过以后离线版又变了：采用不写、让人看新的；照旧离线版合的稿子不收', async t => {
  const { push, put, write, read, post, get, id } = await setup(t);
  await write('电脑版'); await push(put('手机版', '原稿'));
  const [c] = (await get('/api/sync')).conflicts, seen = await get(`/api/sync?chat=${encodeURIComponent(id)}&id=${c.id}`);
  await push(put('手机版又写了一段', '手机版'));
  for (const use of ['server', 'text']) assert.equal((await post('/api/sync/resolve', { chat: id, id: c.id, use, text: '合好的', hash: seen.hash, clientHash: seen.clientHash })).code, 409);
  assert.equal(await read(), '电脑版');
  assert.equal((await post('/api/sync/merged', { chat: id, id: c.id, of: seen.clientHash, notes: [] })).code, 409);
  const now = await get(`/api/sync?chat=${encodeURIComponent(id)}&id=${c.id}`);
  assert.equal((await post('/api/sync/resolve', { chat: id, id: c.id, use: 'client', hash: now.hash, clientHash: now.clientHash })).code, 200);
  assert.equal(await read(), '手机版又写了一段');
});

test('接着改到一半断了再交：还是那一条，不另开；Windows 换行的稿子照样拼得好、换行不变', async t => {
  const { home, push, put, write, get, id } = await setup(t);
  await write('电脑版'); await push(put('手机版', '原稿'));
  const op = put('手机版二', '手机版'); await push(op);
  const f = path.join(home, 'sync', 'inbox', `${op.opId}.json`), alt = await readFile(f, 'utf8').catch(() => null);
  if (alt) { const { result, ...rec } = JSON.parse(alt); await writeFile(f, JSON.stringify(rec)); }
  assert.ok(alt, '原件在');
  await push(op);
  assert.equal((await get('/api/sync')).conflicts.length, 1);
});

test('换行不一样也能就地拼好', async t => {
  const { push, put, write, get, id } = await setup(t);
  await write('甲。\r\n乙改了。\r\n丙。\r\n');
  const [r] = await push(put('甲改了。\n乙。\n丙。\n', '甲。\r\n乙。\r\n丙。\r\n'));
  const d = await get(`/api/sync?chat=${encodeURIComponent(id)}&id=${r.conflict}`);
  assert.equal(d.merged, '甲改了。\r\n乙改了。\r\n丙。\r\n');
});

test('收拾：交完很久的原件只留结果，重交还认得；没处理完的不动；报错不带本机路径', async t => {
  const { home, box, push, put, write, uid, file, get } = await setup(t);
  await write('一'); const op = put('二', '一'); await push(op);
  await write('三'); const [c] = await push(put('四', '零'));
  const f = path.join(home, 'sync', 'inbox', `${op.opId}.json`), rec = JSON.parse(await readFile(f, 'utf8'));
  await writeFile(f, JSON.stringify({ ...rec, at: Date.now() - 20 * 86400e3 }));
  await box.sync.tidy();
  assert.equal(JSON.parse(await readFile(f, 'utf8')).op.text, undefined);
  assert.equal((await push(op))[0].how, 'fast');
  assert.equal((await get('/api/sync')).conflicts[0].id, c.conflict);
  if (process.platform !== 'win32') {
    const { chmod } = await import('node:fs/promises'), dir = path.dirname(file);
    await chmod(dir, 0o500);
    try { const [r] = await push(put('五', '三')); assert.equal(r.status, 'retry'); assert.doesNotMatch(r.error, /[\\/]|EACCES/); } finally { await chmod(dir, 0o755); }
  }
});

test('无痕对话：交上来的话不留正文（这个目录进快照）；彻底删除时以前留下的一起清', async t => {
  const s = await setup(t), inbox = path.join(s.home, 'sync', 'inbox');
  const h = (await s.post('/api/tree/add', { name: '悄悄', hidden: true })).id, uid = await s.box.tree.uidFor(h);
  const op = { opId: oid(), type: 'message.send', chat: { id: h, uid }, text: '只有我知道的话', after: 0 };
  await s.push(op);
  const kept = await readFile(path.join(inbox, `${op.opId}.json`), 'utf8');
  assert.doesNotMatch(kept, /只有我知道/); assert.match(kept, /"result"/);
  await writeFile(path.join(inbox, 'op-old-0001.json'), JSON.stringify({ op, at: 1, result: { status: 'ask' } }));
  const mine = s.put('别人的稿', ''); await s.push(mine);
  assert.equal((await s.post('/api/tree/remove', { id: h })).purged, true);
  const left = await readdir(inbox);
  assert.ok(!left.includes('op-old-0001.json')); assert.ok(left.includes(`${mine.opId}.json`), '别的对话的不动');
});

test('排队的几句都要先问：点了发送的只发那一句；断网前那句答完了不算新进展，别人又说过话、正等着回答的才算', async () => {
  const { createSync } = await import('../core/sync.mjs'), top = await mkdtemp(path.join(tmpdir(), 'catbox-sync-ask-')), node = { id: 'a', uid: 'uid-aaaa1', dir: top, name: 'a' };
  const said = [], sync = createSync({ dataDir: top, tree: { nodes: async () => [node] }, docsFor: async () => [], create: async () => '', say: async (id, text) => { said.push(text); return true; }, itemsAfter: async () => true });
  const op = (text, more) => ({ opId: oid(), type: 'message.send', chat: { id: 'a', uid: node.uid }, text, after: 1, ...more });
  try {
    const { results } = await sync.push({ proto: PROTO, ops: [op('一', { sure: true }), op('二')] });
    assert.deepEqual([results.map(r => r.status), said], [['done', 'ask'], ['一']]);
  } finally { await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
  const src = await readFile(path.join(plat, 'server.mjs'), 'utf8'), body = /itemsAfter: (async \(n, at, mine = \[\]\) => \{.*?\}),\n/.exec(src)[1];
  const after = (phase, items, mine = []) => new Function('relay', 'mine', `return (${body})({ id: 'a' }, 100, mine)`)({ read: async () => ({ phase, items }) }, mine);
  assert.equal(await after('done', [{ k: 'me', at: 90 }, { k: 'ai', at: 120 }]), false);
  assert.equal(await after('done', [{ k: 'me', at: 110 }, { k: 'ai', at: 120 }]), true);
  assert.equal(await after('ask', [{ k: 'me', at: 90 }]), true);
  assert.equal(await after('ask', [{ k: 'me', at: 110, mid: 'say-own-0001' }], ['say-own-0001']), false, '这一句自己其实送到了：不问，照编号认掉');
  assert.equal(await after('done', [{ k: 'me', at: 110, mid: 'say-sib-0001' }], ['say-own-0001', 'say-sib-0001']), false, '同一页刚发成的上一句不算别人说的');
  assert.equal(await after('done', [{ k: 'me', at: 110, mid: 'say-other-01' }], ['say-own-0001']), true);
});

test('直接发时送到了、回音丢了：带原编号补交，对话里只有一句、Agent 只听见一遍；对话收掉重开后再交也一样', async () => {
  const { createSession } = await import('../lib/agent/session.mjs'), { createOutbox } = await import('../web/outbox.js');
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-sync-mid-')), node = { id: 'a', uid: 'uid-aaaa1', dir: top, name: 'a' }, heard = [];
  const driver = () => ({ kind: 'claude', id: () => 'n1', async start() {}, async history() { return []; }, send(t) { heard.push(t); return true; }, answer() { return false; }, interrupt() {}, close() {} });
  const open = async earlier => { const s = createSession({ id: 'a', agent: 'claude', options: { cwd: top, resume: 'n1', earlier }, drivers: { claude: driver }, log: () => {} }); await s.start(); return s; };
  let s = await open([{ k: 'ai', text: '你好', at: 1 }]);
  const src = await readFile(path.join(plat, 'server.mjs'), 'utf8');
  const read = async () => ({ phase: s.phase, items: s.snapshot().items });
  const itemsAfter = new Function('relay', `return ${/itemsAfter: (async \(n, at, mine = \[\]\) => \{.*?\}),\n/.exec(src)[1]}`)({ read });
  const rows = new Map(), store = { all: async () => Object.fromEntries(rows), put: async (k, v) => { rows.set(k, v); }, del: async k => { rows.delete(k); } };
  let sync = null;
  const make = dir => createSync({ dataDir: dir, tree: { nodes: async () => [node] }, docsFor: async () => [], create: async () => '', say: async (id, text, mid) => s.send(text, { mid }), itemsAfter });
  const box = createOutbox({ store, get: async () => ({}), post: async (p, b) => JSON.parse(JSON.stringify(await sync.push(b))) });
  const mine = () => s.snapshot().items.filter(x => x.k === 'me' && x.text === '只说一遍').length;
  try {
    assert.equal(s.send('只说一遍', { mid: 'say-lost-0001' }), true);
    sync = make(path.join(top, 'one'));
    await box.say({ id: 'a', uid: node.uid, text: '只说一遍', after: 1, opId: 'say-lost-0001' }); await box.flush();
    assert.deepEqual([box.waiting().length, mine(), heard.length], [0, 1, 1]);
    // 收掉重开（从对话记录接上），电脑上的补交记录也没有了：还是认得出
    const kept = s.snapshot().items; s.close(); s = await open(kept); sync = make(path.join(top, 'two'));
    await box.say({ id: 'a', uid: node.uid, text: '只说一遍', after: 1, opId: 'say-lost-0001' }); await box.flush();
    assert.deepEqual([box.waiting().length, mine(), heard.length], [0, 1, 1]);
    // 真没送到的才补上
    await box.say({ id: 'a', uid: node.uid, text: '这句没送到', after: Date.now(), opId: 'say-lost-0002' }); await box.flush();
    assert.deepEqual([box.waiting().length, heard.filter(t => t.includes('这句没送到')).length], [0, 1]);
  } finally { s.close(); await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
});

test('撤回：已算好的合并稿仍对得上原稿时保留 review 状态，不对或没合并稿时退回 open', async t => {
  const { push, put, write, read, get, post, id } = await setup(t);
  await write('甲。\n乙改了。\n丙。\n');
  const [r] = await push(put('甲改了。\n乙。\n丙。\n', '甲。\n乙。\n丙。\n'));
  const q = `/api/sync?chat=${encodeURIComponent(id)}&id=${r.conflict}`;
  const d1 = await get(q);
  assert.equal(d1.state, 'review');
  assert.equal(d1.merged, '甲改了。\n乙改了。\n丙。\n');
  // 采用合并稿后撤回：恢复电脑原稿，合并稿仍对得上，保持 review
  assert.equal((await post('/api/sync/resolve', { chat: id, id: r.conflict, use: 'merged', hash: d1.hash, mergedHash: d1.mergedHash })).code, 200);
  assert.equal(await read(), '甲改了。\n乙改了。\n丙。\n');
  assert.equal((await post('/api/sync/undo', { chat: id, id: r.conflict })).code, 200);
  assert.equal(await read(), '甲。\n乙改了。\n丙。\n');
  const d2 = await get(q);
  assert.equal(d2.state, 'review');
  assert.equal(d2.merged, '甲改了。\n乙改了。\n丙。\n');
  // 电脑上又改过（mergedFor 过期）再采用并撤回：退回 open
  await write('甲。\n乙又改了。\n丙。\n');
  const d3 = await get(q);
  assert.equal((await post('/api/sync/resolve', { chat: id, id: r.conflict, use: 'client', hash: d3.hash })).code, 200);
  assert.equal((await post('/api/sync/undo', { chat: id, id: r.conflict })).code, 200);
  assert.equal((await get(q)).state, 'open');
});

test('叫不动 Agent、状态又改不回去（对话正好没了、盘写不进去）：记一行日志，不留没人接的错误把主服务带崩', async t => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-sync-late-')), dir = path.join(top, '甲');
  t.after(() => rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  await mkdir(path.join(dir, 'project'), { recursive: true });
  await writeFile(path.join(dir, 'project', '稿.txt'), '电脑版');
  let free, bad = false, went; const sent = new Promise(r => { went = r; });
  const said = new Promise(r => t.mock.method(console, 'error', m => r(String(m))));
  const sync = createSync({ dataDir: top, tree: { nodes: async () => [{ id: 'jia', uid: 'uid-1', dir }] }, docsFor: async () => [{ path: 'project/稿.txt', paths: ['project/稿.txt'], name: '稿' }],
    quietMs: 0, askAgent: () => new Promise(r => { free = () => r(false); went(); }), emit: () => { if (bad) throw new Error('写不进去'); } });
  const { results } = await sync.push({ proto: PROTO, ops: [{ opId: oid(), type: 'doc.put', chat: { id: 'jia', uid: 'uid-1' }, path: 'project/稿.txt', base: base('原稿'), text: '手机版' }] });
  assert.equal(results[0].status, 'conflict');
  await sent; bad = true; free();
  assert.match(await said, /没改回去：写不进去/);
});

test('两边都改过、还在接着写：停笔了才派一次合稿，带的是最后那份；重启过没派出去的看到就补上；用户点重新合马上派', async t => {
  const { createHash } = await import('node:crypto'), hash = x => createHash('sha256').update(x).digest('hex');
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-quiet-')), dir = path.join(top, 'jia'); t.after(() => rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
  await mkdir(dir, { recursive: true }); await writeFile(path.join(dir, '稿.txt'), '电脑上改成了这样。');
  const node = { id: 'jia', uid: 'uid-1', dir }, asked = [];
  const make = quietMs => createSync({ dataDir: top, tree: { nodes: async () => [node], find: async () => node }, docsFor: async () => [{ path: '稿.txt', paths: ['稿.txt'], name: '稿' }], create: async () => '', say: async () => true, itemsAfter: async () => false, quietMs, askAgent: async (_n, text) => { asked.push(text); return true; } });
  const until = async f => { for (const end = Date.now() + 5000; !(await f());) { assert.ok(Date.now() < end, '等不到'); await new Promise(r => setTimeout(r, 20)); } };
  const slow = make(3600e3), base = { text: '原来是这样。', hash: hash('原来是这样。') };
  let last = base;
  for (let i = 0; i < 6; i++) { const text = `离线改成另一样${'啊'.repeat(i)}。`; const { results } = await slow.push({ proto: 1, ops: [{ opId: `op-000000${i}`, type: 'doc.put', chat: { uid: 'uid-1' }, path: '稿.txt', text, base: last }] }); assert.equal(results[0].status, 'conflict'); last = { text, hash: hash(text) }; }
  assert.equal(asked.length, 0, '还在写，一次都不派');
  // 主服务重启：换一个，看到没派的就补
  const quick = make(0); await quick.list();
  await until(() => asked.length === 1);
  assert.match(asked[0], new RegExp(last.hash), '带的是最后那份');
  const id = (await quick.list())[0].id;
  await quick.remerge({ chat: 'jia', id });
  assert.equal(asked.length, 2, '自己点的马上派');
});
