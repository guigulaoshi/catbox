// 最上层的无痕对话：条目（名字、路径、置顶）记在运行目录、不进快照；左栏顺序、改名、移动、归档、删除照常；老数据起来时搬一次，断在哪一步都不丢
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { mergeList, saveList, splitList } from '../core/private-list.mjs';
import { cleanConfig } from '../core/agent-config.mjs';
import { excludedClaudeMemorySlugs, hiddenDirs } from '../core/snapshot-plan.mjs';
import { createCatbox } from '../server.mjs';
import { leak } from '../lib/isolate.mjs';

const put = (f, v) => { mkdirSync(path.dirname(f), { recursive: true }); writeFileSync(f, typeof v === 'string' ? v : JSON.stringify(v)); };
const json = f => JSON.parse(readFileSync(f, 'utf8'));
const ids = l => l.map(x => x.id).join('');

test('拆开再合上顺序不变；前面那条没了排最后；两边都有时只留一条', () => {
  for (const s of ['', 'a', 'H', 'aHbIJc', 'HabI', 'HIab', 'abHI']) {
    const list = [...s].map(id => ({ id, dir: `/${id}` })), { open, secret } = splitList(list, x => /[A-Z]/.test(x.id));
    assert.doesNotMatch(JSON.stringify(open), /[A-Z]/);
    assert.deepEqual(mergeList(open, secret), list, s);
  }
  assert.equal(ids(mergeList([{ id: 'a' }], [{ id: 'H', after: 'x' }])), 'aH');
  assert.equal(ids(mergeList([{ id: 'a' }, { id: 'H' }, { id: 'b' }], [{ id: 'H', after: 'a' }])), 'aHb');
  assert.equal(ids(mergeList([{ id: 'H', dir: '/new' }], [{ id: 'H', dir: '/old', after: '' }])), 'HH', '编号撞了、目录不同的是两段');
});

test('存到一半断了：不管断在哪一步，条目都还在', async () => {
  const start = { open: [{ id: 'a' }, { id: 'x' }, { id: 'b' }], secret: [{ id: 'y', after: 'b' }] };   // x 变成无痕，y 不再是无痕
  for (let dieAt = 0; dieAt < 4; dieAt++) {
    const disk = structuredClone(start); let n = 0;
    const w = k => async v => { if (n++ === dieAt) throw new Error('断电'); disk[k] = v; };
    await saveList({ list: mergeList(disk.open, disk.secret), isSecret: x => x.id === 'x', secretWas: disk.secret, writeOpen: w('open'), writeSecret: w('secret') }).catch(() => {});
    assert.deepEqual(ids(mergeList(disk.open, disk.secret)).split('').sort(), ['a', 'b', 'x', 'y'], `断在第 ${dieAt} 步`);
    if (dieAt === 3) assert.deepEqual(disk, { open: [{ id: 'a' }, { id: 'b' }, { id: 'y' }], secret: [{ id: 'x', after: 'a' }] });
  }
});

async function world(t) {
  const top = mkdtempSync(path.join(tmpdir(), 'private-list-')), chats = path.join(top, 'chats'), home = path.join(top, 'runtime'), data = path.join(chats, '.catbox'), at = id => path.join(chats, id);
  for (const id of ['a', 'b', 'c']) put(path.join(at(id), '.catbox', 'chat.json'), { id, name: `普通${id}` });
  put(path.join(at('s'), '.catbox', 'chat.json'), { id: 's', name: '秘密甲', hidden: true }); put(path.join(at('s'), '.catbox-nobackup'), '');
  const out = path.join(top, 'outside'); put(path.join(out, '.catbox', 'chat.json'), { id: 'o', name: '秘密乙', hidden: true }); put(path.join(out, '.catbox-nobackup'), ''); put(path.join(out, '自己的.txt'), 'x');
  put(path.join(data, 'roots.json'), [{ id: 'a', dir: at('a') }, { id: 's', dir: at('s'), name: '秘密甲' }, { id: 'b', dir: at('b') }, { id: 'o', dir: out, name: '秘密乙' }]);
  put(path.join(data, 'pins.json'), { ids: ['b', 's'] });
  mkdirSync(home, { recursive: true });
  const box = createCatbox({ home, dataDir: data, chatsDir: chats, templatesDir: path.join(top, 'templates'), agentOptions: { models: async () => ({}) }, ownsAgents: false });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${box.server.address().port}`;
  t.after(async () => { box.server.closeAllConnections?.(); await new Promise(r => box.server.close(r)); rmSync(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
  return { top, chats, home, data, out, at, box,
    post: async (u, b) => { const r = await fetch(base + u, { method: 'POST', headers: { 'X-Catbox': '1', 'Content-Type': 'application/json' }, body: JSON.stringify(b) }); const j = await r.json(); assert.equal(r.status, 200, `${u} ${JSON.stringify(j)}`); return j; },
    order: async () => (await box.tree.nodes()).filter(n => !n.parent && n.id !== 'catbox').map(n => n.id),
    pins: async () => (await (await fetch(`${base}/api/tree`)).json()).nodes.filter(n => n.pinned).map(n => n.id),
    // 个人数据目录里（会进快照的）一个字都不露
    clean: () => { for (const f of ['roots.json', 'pins.json', 'archived/index.json']) if (existsSync(path.join(data, f))) assert.doesNotMatch(readFileSync(path.join(data, f), 'utf8'), /秘密|outside|"s"|"o"|私/, f); } };
}

test('老条目起来时搬走，可重复跑；之后新建、改名、排序、移动、置顶、归档、彻底删除都照常，进快照的清单里不露', async t => {
  const w = await world(t);
  await w.box.settlePrivate(); w.clean();
  const secret = path.join(w.home, 'hidden-roots.json'), was = readFileSync(secret, 'utf8');
  assert.deepEqual(json(secret).map(x => [x.id, x.after, x.name]), [['s', 'a', '秘密甲'], ['o', 'b', '秘密乙']]);
  await w.box.settlePrivate(); assert.equal(readFileSync(secret, 'utf8'), was, '再跑一次不变');
  assert.deepEqual(await w.order(), ['a', 's', 'b', 'o'], '左栏顺序不变');
  assert.deepEqual((await w.pins()).sort(), ['b', 's'], '置顶还在');
  const { id } = await w.post('/api/tree/add', { name: '私下说', hidden: true }); w.clean();
  await w.post('/api/tree/rename', { id: 's', name: '秘密丙' }); w.clean();
  assert.equal((await w.box.tree.find('s')).name, '秘密丙');
  await w.post('/api/tree/move', { id: 'o', beforeId: 'a' }); w.clean();
  assert.deepEqual(await w.order(), ['o', 'a', 's', 'b', id]);
  await w.post('/api/tree/pin', { id, on: true }); w.clean();
  // 移进普通对话下面再移出来：还是无痕，条目还在运行目录
  const inA = (await w.post('/api/tree/move', { id: 's', parent: 'a' })).id;
  assert.ok(!json(secret).some(x => x.id === 's'));
  assert.equal((await w.post('/api/tree/move', { id: inA, parent: '', beforeId: 'b' })).id, 's'); w.clean();
  assert.deepEqual(await w.order(), ['o', 'a', 's', 'b', id]);
  // 归档、恢复普通的不动无痕的
  const { tid } = await w.post('/api/tree/remove', { id: 'b' }); w.clean();
  assert.deepEqual(await w.order(), ['o', 'a', 's', id]);
  await w.post('/api/trash/restore', { tid }); w.clean();
  assert.deepEqual([...await w.order()].sort(), ['a', 'b', id, 'o', 's'].sort());
  for (const x of ['s', id, 'o']) await w.post('/api/tree/remove', { id: x });
  assert.deepEqual([(await w.order()).sort(), json(secret), existsSync(w.at('s')), existsSync(path.join(w.out, '自己的.txt'))], [['a', 'b'], [], false, true]);
  assert.deepEqual(json(path.join(w.home, 'hidden-pins.json')).ids, []);
});

test('外置盘没插：无痕条目不会漏回进快照的清单；试用版隔离也认这份清单；坏了不拿空的盖掉', async t => {
  const w = await world(t);
  await w.box.settlePrivate();
  renameSync(w.out, `${w.out}-拔了`);
  await w.box.tree.rename('a', '新名'); w.clean();
  assert.ok((await w.order()).includes('o'));
  assert.ok(excludedClaudeMemorySlugs({ root: w.top }).size && hiddenDirs({ root: w.top }).includes(w.out));
  assert.match(leak({ prod: [w.out], home: w.home, dataDir: path.join(w.top, '别处') }), /「o」/);
  writeFileSync(path.join(w.home, 'hidden-roots.json'), '[坏');
  assert.deepEqual(await w.order(), ['a', 'b'], '普通的照列');
  await assert.rejects(w.box.tree.rename('a', '再改'), /坏了/);
  assert.equal(readFileSync(path.join(w.home, 'hidden-roots.json'), 'utf8'), '[坏');
});

test('各家 Agent 设置里按目录记的条目：无痕对话的拿掉，别的一字不动，不算要重填的密钥', () => {
  const j = cleanConfig(JSON.stringify({ projects: { '/x/秘密': { a: 1 }, '/x/秘密/里面': {}, '/x/秘密2': { b: 1 } }, repos: { r: ['/x/秘密', '/x/好'] } }), 'a.json', ['/x/秘密']);
  assert.deepEqual([JSON.parse(j.text), j.gone], [{ projects: { '/x/秘密2': { b: 1 } }, repos: { r: ['/x/好'] } }, []]);
  const src = 'a = 1\n[projects."/x/秘密"]\ntrust_level = "trusted"\n\n[projects."/x/秘密2"]\ntrust_level = "trusted"\n[paths]\n"/x/秘密/b" = "z"\nc = { env = { K = "v" } }\n';
  const t = cleanConfig(src, 'a.toml', ['/x/秘密']);
  assert.equal(t.text, 'a = 1\n[projects."/x/秘密2"]\ntrust_level = "trusted"\n[paths]\n\nc = { env = { K = "REMOVED-FROM-BACKUP" } }\n');
  assert.deepEqual(t.gone, ['paths › c › env › K']);
  assert.equal(cleanConfig(src, 'a.toml', ['/y']).text, src.replace('"v"', '"REMOVED-FROM-BACKUP"'));
});

test('退回旧版时新建的跟无痕的撞了编号：升回来两段都在，普通的换个编号', async t => {
  const { createTree } = await import('../core/tree.mjs');
  const top = mkdtempSync(path.join(tmpdir(), 'private-clash-')), chats = path.join(top, 'chats'), home = path.join(top, 'runtime'), rootsFile = path.join(chats, '.catbox', 'roots.json');
  t.after(() => rmSync(top, { recursive: true, force: true }));
  const make = () => createTree({ home, rootsFile, chatsDir: chats, self: { id: 'catbox', dir: path.join(top, 'self'), name: '猫窝' } });
  const id = await make().add({ name: '笔记', hidden: true }), dir = path.join(chats, '笔记 2');
  put(path.join(dir, '.catbox', 'chat.json'), { id }); put(rootsFile, [{ id, dir }]);
  const tree = make(); await tree.settleRoots();
  const got = (await tree.nodes()).filter(n => n.id !== 'catbox');
  assert.deepEqual(got.map(n => [n.id, path.basename(n.dir), !!n.hidden]).sort(), [[id, '笔记', true], [`${id}-2`, '笔记 2', false]]);
  await tree.rename(`${id}-2`, '改名'); assert.equal((await tree.nodes()).length, 3);
});

test('下级里的无痕对话：上级的清单和排序不露；老数据自动搬、可重复跑；排序、改名、移动、归档恢复、彻底删除照常；外部仓库里的也对', async t => {
  const { createTree } = await import('../core/tree.mjs');
  const top = mkdtempSync(path.join(tmpdir(), 'private-kids-')), chats = path.join(top, 'chats'), home = path.join(top, 'runtime'), repo = path.join(top, 'repo'), far = path.join(top, '秘密远处');
  t.after(() => rmSync(top, { recursive: true, force: true }));
  put(path.join(repo, '.git', 'HEAD'), 'x'); put(path.join(far, '自己的.txt'), 'x');
  for (const up of [path.join(chats, 'up'), repo]) {
    const id = up === repo ? 'repo' : 'up';
    put(path.join(up, '.catbox', 'chat.json'), { id, order: ['b', '秘密一', '早删的秘密', 'a'] });
    for (const k of ['a', 'b']) put(path.join(up, k, '.catbox', 'chat.json'), { id: k });
    put(path.join(up, '秘密一', '.catbox', 'chat.json'), { id: '秘密一', hidden: true });
  }
  put(path.join(far, '.catbox', 'chat.json'), { id: 'far', hidden: true });
  put(path.join(repo, 'catbox.json'), { note: '用户的', children: [{ id: 'a', dir: 'a', group: 'g' }, { id: '秘密远', name: '秘密远', dir: far }, { id: 'b', dir: 'b' }] });
  const rootsFile = path.join(chats, '.catbox', 'roots.json'), book = path.join(home, 'hidden-children.json'); put(rootsFile, [{ id: 'up', dir: path.join(chats, 'up') }, { id: 'repo', dir: repo }, { id: 'big', dir: path.join(chats, 'big') }]); put(path.join(chats, 'big', '.catbox', 'chat.json'), { id: 'big' });
  const make = () => createTree({ home, rootsFile, chatsDir: chats, trash: path.join(top, 'trash'), self: { id: 'catbox', dir: path.join(chats, '猫窝'), name: '猫窝' } });
  let tree = make();
  const kids = async up => (await tree.nodes()).filter(n => n.parent === up).map(n => n.id.slice(up.length + 1));
  const clean = () => { for (const d of [path.join(chats, 'up'), repo]) for (const f of ['catbox.json', '.catbox/chat.json']) if (existsSync(path.join(d, f))) assert.doesNotMatch(readFileSync(path.join(d, f), 'utf8'), /秘密/, `${d}/${f}`); };
  const before = [await kids('up'), await kids('repo')];
  await tree.settleRoots(); clean();
  assert.deepEqual([await kids('up'), await kids('repo')], before, '顺序不变');
  const was = readFileSync(book, 'utf8'); await tree.settleRoots(); assert.equal(readFileSync(book, 'utf8'), was, '再跑一次不变');
  assert.equal(json(path.join(repo, 'catbox.json')).note, '用户的');
  assert.ok(hiddenDirs({ root: top, chatsDir: chats, runDir: home }).includes(far), '快照照样认得出外部的无痕下级');
  tree = make(); assert.deepEqual([await kids('up'), await kids('repo')], before, '重启照旧');
  // 排序、改名
  await tree.move({ id: 'repo.秘密远', parent: 'repo', beforeId: 'repo.b' }); clean();
  assert.deepEqual((await kids('repo')).slice(0, 2), ['秘密远', 'b']);
  await tree.rename('repo.秘密远', '秘密新名'); clean(); assert.equal((await tree.find('repo.秘密远')).name, '秘密新名');
  // 新建：分了组的、自己指定目录的
  const g = await tree.add({ parent: 'up', name: '秘密分组', group: '草稿', hidden: true }); clean(); assert.equal((await tree.find(g)).group, '草稿');
  assert.ok(!existsSync(path.join(chats, 'up', 'catbox.json')), '只有无痕的不建空清单');
  // 上级改名、挪走：下面的还在，且 hidden-children.json 中的 rec.dir 同步更新为新路径
  const nested = await tree.add({ parent: 'up', name: '子容器' });
  await tree.add({ parent: nested, name: '嵌套秘密', group: '内', hidden: true });
  await tree.move({ id: 'up', parent: 'big' });
  assert.ok((await kids('big.up')).includes('秘密一') && (await tree.find(`big.${g}`)).group === '草稿');
  const movedUp = await tree.find('big.up'), movedNested = await tree.find(`big.${nested}`);
  assert.equal(path.resolve(json(book)[movedUp.uid].dir), path.resolve(movedUp.dir), '搬家后上级的 rec.dir 同步更新');
  assert.equal(path.resolve(json(book)[movedNested.uid].dir), path.resolve(movedNested.dir), '搬家后嵌套子节点的 rec.dir 同步更新');
  await tree.move({ id: 'big.up', parent: '' }); clean();
  assert.equal(path.resolve(json(book)[(await tree.find('up')).uid].dir), path.resolve((await tree.find('up')).dir), '搬回后 rec.dir 同步更新');
  await tree.remove(nested, { purge: true });
  // 移到别的上级、移回来
  await tree.move({ id: 'up.秘密一', parent: '' }); assert.doesNotMatch(readFileSync(rootsFile, 'utf8'), /秘密/); assert.ok(json(book)[(await tree.find('up')).uid].order.every(x => x.id !== '秘密一'));
  await tree.move({ id: '秘密一', parent: 'up', beforeId: 'up.a' }); clean(); assert.ok((await kids('up')).indexOf('秘密一') < (await kids('up')).indexOf('a'));
  // 普通的归档再恢复
  const { undo, from, trashed } = await tree.remove('repo.b'); clean();
  await tree.restore({ id: 'repo.b', trashed, from, undo }); clean(); assert.ok((await kids('repo')).includes('b') && (await kids('repo')).includes('秘密远'));
  // 整个拷出来的目录不带走无痕下级
  const { cpSync } = await import('node:fs'); cpSync(repo, path.join(chats, '拷贝'), { recursive: true });
  await tree.add({ name: '拷贝', dir: path.join(chats, '拷贝') }); assert.ok(!(await tree.nodes()).some(n => n.id.startsWith('拷贝.') && n.dir === far)); assert.ok((await kids('repo')).includes('秘密远'));
  // 清单坏了：不拿空的盖掉
  const good = readFileSync(book, 'utf8'); writeFileSync(book, '{坏'); assert.ok((await kids('repo')).includes('a'));
  await assert.rejects(tree.add({ parent: 'repo', name: 'x', group: 'g' }), /坏了/); assert.equal(readFileSync(book, 'utf8'), '{坏'); writeFileSync(book, good);
  // 彻底删除：一点不剩；自己指定的目录留着
  for (const id of ['repo.秘密远', 'repo.秘密一', 'up.秘密一', g]) await tree.remove(id, { purge: true });
  clean(); assert.ok(existsSync(path.join(far, '自己的.txt'))); assert.doesNotMatch(readFileSync(book, 'utf8').replaceAll('早删的秘密', ''), /秘密/);
});

test('退回旧版时在上级下面新建的跟无痕下级撞了编号：升回来两段都在', async t => {
  const { createTree } = await import('../core/tree.mjs');
  const top = mkdtempSync(path.join(tmpdir(), 'private-kid-clash-')), chats = path.join(top, 'chats'), up = path.join(chats, 'up'), out = path.join(top, 'out');
  t.after(() => rmSync(top, { recursive: true, force: true }));
  put(path.join(up, '.catbox', 'chat.json'), { id: 'up' }); put(path.join(chats, '.catbox', 'roots.json'), [{ id: 'up', dir: up }]);
  const make = () => createTree({ home: path.join(top, 'runtime'), rootsFile: path.join(chats, '.catbox', 'roots.json'), chatsDir: chats, self: { id: 'catbox', dir: path.join(chats, '猫窝'), name: '猫窝' } });
  await make().add({ parent: 'up', name: 'x', group: 'g', hidden: true });
  put(path.join(out, '.catbox', 'chat.json'), { id: 'x' }); put(path.join(up, 'catbox.json'), { children: [{ id: 'x', dir: out }] });
  const tree = make(); await tree.settleRoots();
  assert.deepEqual((await tree.nodes()).filter(n => n.parent === 'up').map(n => [n.id, !!n.hidden]).sort(), [['up.x', true], ['up.x-2', false]]);
});
