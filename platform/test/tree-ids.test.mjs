// 对话编号：会当文件名用，只差大小写的算重名；一级一级接起来总长有限，建得出来的都打得开
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createTree, idOk } from '../core/tree.mjs';

const rig = async t => {
  const top = await mkdtemp(path.join(tmpdir(), 'tree-ids-')), chatsDir = path.join(top, 'chats');
  await mkdir(path.join(chatsDir, '猫窝'), { recursive: true });
  t.after(() => rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  return createTree({ home: path.join(top, 'home'), chatsDir, self: { id: 'catbox', dir: path.join(chatsDir, '猫窝'), name: '猫窝' } });
};

test('只差大小写的两段：编号错开，上级、下级、挪过去都一样；不顶掉猫窝自己', async t => {
  const tree = await rig(t), low = async () => (await tree.nodes()).map(n => n.id.toLowerCase());
  const a = await tree.add({ name: 'Notes' }), b = await tree.add({ name: 'notes' });
  assert.deepEqual([a, b], ['Notes', 'notes-2']);
  const x = await tree.add({ parent: a, name: 'Draft' }), y = await tree.add({ parent: a, name: 'draft' });
  assert.deepEqual([x, y], ['Notes.Draft', 'Notes.draft-2']);
  await tree.add({ parent: b, name: 'DRAFT' });
  assert.equal((await tree.move({ id: x, parent: b })).id, 'notes-2.Draft-2');
  const ids = await low(); assert.equal(new Set(ids).size, ids.length, ids.join(' '));
  assert.notEqual((await tree.add({ name: 'CatBox' })).toLowerCase(), 'catbox');
});

test('名字很长一级套一级：编号截短，每一段都合规、找得到；实在放不下的当场说，不建半截', async t => {
  const tree = await rig(t); let up = '', made = 0;
  for (let i = 0; i < 8; i++) {
    const id = await tree.add({ parent: up, name: '很长的名字'.repeat(12) }).catch(e => { assert.match(e.message, /层数太深/); return ''; });
    if (!id) break;
    assert.ok(idOk(id), `${id.length}`); assert.ok(await tree.find(id)); up = id; made++;
  }
  assert.ok(made >= 3, `只建了 ${made} 级`);
  // 挪过去以后太长的不挪
  const long = await tree.add({ name: 'b'.repeat(60) }), kid = await tree.add({ parent: long, name: 'c'.repeat(60) });
  await assert.rejects(tree.move({ id: long, parent: up }), /层数太深/); assert.ok(await tree.find(kid));
});

test('名字正好顶满又重名：建的、挪过去的编号都合规，列得出来、打得开', async t => {
  const tree = await rig(t), long = 'd'.repeat(60), up = await tree.add({ name: '上级' });
  const ids = [await tree.add({ name: long }), await tree.add({ name: long }), await tree.add({ parent: up, name: long }), await tree.add({ parent: up, name: long })];
  ids.push((await tree.move({ id: ids[0], parent: up })).id);
  for (const id of ids.slice(1)) { assert.ok(idOk(id), `${id.length} ${id}`); assert.ok(await tree.find(id), id); }
  assert.equal(new Set(ids).size, 5);
  // 目录名就很长、编号又撞上的（拷贝了文件夹）
  const dir = (await tree.find(up)).dir;
  for (const d of ['e'.repeat(60), `${'e'.repeat(59)}f`]) { await mkdir(path.join(dir, d, '.catbox'), { recursive: true }); await writeFile(path.join(dir, d, '.catbox', 'chat.json'), JSON.stringify({ id: 'e'.repeat(60), name: d })); }
  tree.invalidate?.(); const mine = (await tree.nodes()).filter(n => n.parent === up); assert.ok(mine.every(n => idOk(n.id)), mine.map(n => n.id).join('\n'));
});

test('目录里已经有只差大小写的两段：后一段换个编号，两段都挂着、以后也不变', async t => {
  const tree = await rig(t), up = await tree.add({ name: '上级' }), dir = (await tree.find(up)).dir;
  for (const [d, id] of [['one', 'Kid'], ['two', 'kid']]) { await mkdir(path.join(dir, d, '.catbox'), { recursive: true }); await writeFile(path.join(dir, d, '.catbox', 'chat.json'), JSON.stringify({ id, name: d })); }
  tree.invalidate?.();
  const kids = async () => (await tree.nodes()).filter(n => n.parent === up).map(n => [n.name, n.id]);
  let got; for (const end = Date.now() + 5000; (got = await kids()).length < 2;) { assert.ok(Date.now() < end, '没挂上'); await new Promise(r => setTimeout(r, 20)); }
  assert.equal(new Set(got.map(x => x[1].toLowerCase())).size, 2, JSON.stringify(got)); assert.deepEqual(await kids(), got);
});
