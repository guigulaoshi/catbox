// 彻底删除：用户自己指定的外部目录只从列表摘出、里面的文件一个不动；CatBox 自己建的（对话总目录里的、外部上级下面新建或自动认出来的）照删
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createTree } from '../core/tree.mjs';

const put = (f, v = 'x') => { mkdirSync(path.dirname(f), { recursive: true }); writeFileSync(f, typeof v === 'string' ? v : JSON.stringify(v)); };
function world(t) {
  const top = mkdtempSync(path.join(tmpdir(), 'purge-out-')), chats = path.join(top, 'chats'), home = path.join(top, 'home'), self = path.join(top, 'self');
  for (const d of [chats, home, self]) mkdirSync(d, { recursive: true });
  t.after(() => rmSync(top, { recursive: true, force: true }));
  const make = () => createTree({ home, chatsDir: chats, self: { id: 'catbox', dir: self, name: '猫窝' }, trash: path.join(top, 'trash') });
  const tree = make(), mine = path.join(top, 'my repo'); put(path.join(mine, '代码.txt'), '我的');
  return { top, chats, tree, mine, make, purge: id => tree.remove(id, { purge: true }), find: id => tree.find(id), fate: async id => { const all = await tree.nodes(); return tree.dirFate(all.find(n => n.id === id), all); }, ids: async () => (await tree.nodes()).map(n => n.id).filter(x => x !== 'catbox') };
}
const file = d => path.join(d, '内容.txt');

test('总目录里的照删；自己指定的外部目录只摘出，目录和文件都在', async t => {
  const w = world(t), a = await w.tree.add({ name: '甲', hidden: true }), b = await w.tree.add({ name: '乙', dir: w.mine, hidden: true });
  const aDir = (await w.find(a)).dir;
  assert.deepEqual([await w.fate(a), await w.fate(b)], [{}, { outside: true }]);
  assert.equal((await w.purge(a)).kept, undefined); assert.ok(!existsSync(aDir));
  assert.equal((await w.purge(b)).kept, true);
  assert.equal(readFileSync(path.join(w.mine, '代码.txt'), 'utf8'), '我的');
  assert.deepEqual(await w.ids(), []);
});

test('外部上级下面：新建的、分了组的、自动认出来的无痕下级照删；自己指定目录的只摘出，摘了不会自己挂回来', async t => {
  const w = world(t), up = await w.tree.add({ name: '仓库', dir: w.mine });
  const plain = await w.tree.add({ parent: up, name: '新建', hidden: true }), grouped = await w.tree.add({ parent: up, name: '分组', group: '草稿', hidden: true });
  put(path.join(w.mine, '认出来', '.catbox', 'chat.json'), { id: 'found', hidden: true }); put(file(path.join(w.mine, '认出来')));
  const own = path.join(w.mine, '我自己的'); put(file(own));
  const given = await w.tree.add({ parent: up, name: '指定', dir: own, hidden: true });
  for (const id of [plain, grouped, `${up}.found`]) {
    const { dir } = await w.find(id); put(file(dir));
    assert.deepEqual(await w.fate(id), {}, id);
    await w.purge(id); assert.ok(!existsSync(dir), id);
  }
  assert.deepEqual(await w.fate(given), { outside: true });
  assert.equal((await w.purge(given)).kept, true);
  assert.ok(existsSync(file(own)));
  assert.deepEqual(await w.ids(), [up], '摘出去就不在列表里了');
  assert.deepEqual((await w.make().nodes()).map(n => n.id), ['catbox', up], '重启也不挂回来');
  const again = await w.tree.add({ parent: up, name: '指定', dir: own, hidden: true });
  assert.ok((await w.ids()).includes(again)); assert.equal(JSON.parse(readFileSync(path.join(own, '.catbox', 'chat.json'), 'utf8')).unlisted, undefined, '再加回来就去掉那一笔');
  assert.ok(existsSync(path.join(w.mine, '代码.txt')));
});

test('删自己指定的外部无痕上级：它的目录留着，里面 CatBox 建的下级照删，下级里自己指定的留着，软链只删链接', async t => {
  const w = world(t), up = await w.tree.add({ name: '仓库', dir: w.mine, hidden: true });
  const kid = await w.tree.add({ parent: up, name: '下级' }), deep = await w.tree.add({ parent: kid, name: '再下级' });
  const far = path.join(w.top, 'far'); put(file(far));
  await w.tree.add({ parent: up, name: '远处', dir: far });
  const real = path.join(w.top, 'real'); put(path.join(real, '.catbox', 'chat.json'), { id: 'ln' }); put(file(real));
  const kidDir = (await w.find(kid)).dir, deepDir = (await w.find(deep)).dir; put(file(deepDir));
  assert.deepEqual(await w.fate(up), { outside: true, inner: true });
  let linked = false; try { symlinkSync(real, path.join(w.mine, '链接'), 'junction'); linked = true; } catch { /* 建不了链接的系统跳过这一项 */ }
  if (linked) await w.tree.add({ parent: up, name: '链接', dir: path.join(w.mine, '链接') });
  await w.purge(up);
  assert.ok(!existsSync(kidDir) && !existsSync(deepDir));
  assert.ok(existsSync(path.join(w.mine, '代码.txt')) && existsSync(file(far)) && existsSync(file(real)));
  assert.deepEqual(await w.ids(), []);
});

test('列表命令列出来的外部目录不是 CatBox 建的：彻底删除不动它；别的对话还在用的目录也不动', async t => {
  const w = world(t), listed = path.join(w.top, 'listed'); put(file(listed));
  put(path.join(w.mine, 'list.mjs'), `console.log(JSON.stringify([{ id: 'x', name: '列出来的', dir: ${JSON.stringify(listed)} }]))`);
  put(path.join(w.mine, 'catbox.json'), { list: `"${process.execPath}" list.mjs` });
  const up = await w.tree.add({ name: '仓库', dir: w.mine, hidden: true });
  assert.ok((await w.ids()).includes(`${up}.x`));
  assert.deepEqual(await w.fate(`${up}.x`), { outside: true });
  await w.purge(up); assert.ok(existsSync(file(listed)));
  const a = await w.tree.add({ name: '共用', hidden: true }), dir = (await w.find(a)).dir;
  put(path.join(w.chats, '别的', '.catbox', 'chat.json'), { id: 'o' });
  await w.tree.add({ name: '里面', dir: path.join(dir, '里面') });
  await w.purge(a); assert.ok(existsSync(path.join(dir, '里面')));
});

test('归档：普通对话自己指定的外部目录不动、摘了不挂回来，恢复照常', async t => {
  const w = world(t), up = await w.tree.add({ name: '仓库', dir: w.mine }), own = path.join(w.mine, '自己的'); put(file(own));
  const id = await w.tree.add({ parent: up, name: '指定', dir: own, template: '' });
  await w.tree.writeChat(own, { uid: 'u1' });
  const { undo, from, trashed } = await w.tree.remove(id);
  assert.equal(trashed, ''); assert.ok(existsSync(file(own))); assert.deepEqual(await w.ids(), [up]);
  await w.tree.restore({ id, trashed, from, undo });
  assert.deepEqual(await w.ids(), [up, id]);
  const made = await w.tree.add({ parent: up, name: '分组的', group: '草稿' }), dir = (await w.find(made)).dir;
  assert.deepEqual(await w.fate(made), {});
  assert.ok((await w.tree.remove(made)).trashed); assert.ok(!existsSync(dir));
});

// 有链接、写法不同时也认得是同一个目录
const link = (to, at) => { mkdirSync(path.dirname(at), { recursive: true }); try { symlinkSync(to, at, 'junction'); return true; } catch { return false; } };

test('上级自动认出来的，跟用户另外指定的其实是同一个目录（软链、大小写不同）或包着它：不删', async t => {
  const w = world(t), up = await w.tree.add({ name: '仓库', dir: w.mine });
  const kid = path.join(w.mine, 'kid'); put(path.join(kid, '.catbox', 'chat.json'), { id: 'kid', hidden: true }); put(file(kid)); put(file(path.join(kid, 'sub')));
  const alias = path.join(w.top, 'alias');
  if (link(w.mine, alias)) {
    const same = await w.tree.add({ name: '同一个', dir: path.join(alias, 'kid', 'sub'), hidden: true });
    assert.deepEqual(await w.fate(`${up}.kid`), { outside: true });
    assert.equal((await w.purge(`${up}.kid`)).kept, true); assert.ok(existsSync(file(path.join(kid, 'sub'))));
    await w.purge(same);
  }
  if (existsSync(path.join(w.mine, 'KID'))) {
    const other = await w.tree.add({ name: '大小写', dir: path.join(w.mine, 'KID', 'sub'), hidden: true });
    assert.equal((await w.purge(`${up}.kid`)).kept, true); assert.ok(existsSync(file(path.join(kid, 'sub'))));
    await w.purge(other);
  }
});

test('CatBox 建的外部下级里套着用户自己指定的目录：删下级时绕开它', async t => {
  const w = world(t), up = await w.tree.add({ name: '仓库', dir: w.mine }), kid = await w.tree.add({ parent: up, name: '下级', hidden: true });
  const dir = (await w.find(kid)).dir, own = path.join(dir, '深', '我的'); put(file(dir)); put(file(own)); put(file(path.join(dir, '深', '别的')));
  await w.tree.add({ parent: kid, name: '指定', dir: own });
  assert.deepEqual(await w.fate(kid), { outside: true, inner: true });
  await w.purge(kid);
  assert.ok(existsSync(file(own)) && !existsSync(file(dir)) && !existsSync(path.join(dir, '深', '别的')) && !existsSync(path.join(dir, '.catbox')));
  assert.deepEqual(await w.ids(), [up]);
});

test('最上层自己指定的目录摘出后，不被装着它的上级自动认回来（再删就成了真删）', async t => {
  const w = world(t), own = path.join(w.mine, '我的'); put(file(own));
  const top = await w.tree.add({ name: '我的', dir: own, hidden: true }), up = await w.tree.add({ name: '仓库', dir: w.mine });
  assert.equal((await w.purge(top)).kept, true);
  assert.deepEqual(await w.ids(), [up]); assert.ok(existsSync(file(own)));
  await w.tree.add({ name: '我的', dir: own, hidden: true }); assert.equal((await w.ids()).length, 2);
});

test('对话总目录里隔着软链、其实在外面的自己指定的目录：不删；名字对上一个已有东西的外部目录：接着用、删时留着', async t => {
  const w = world(t), far = path.join(w.top, 'far'); put(file(path.join(far, 'x')));
  if (link(far, path.join(w.chats, 'ln'))) {
    const id = await w.tree.add({ name: '隔着', dir: path.join(w.chats, 'ln', 'x'), hidden: true });
    assert.deepEqual(await w.fate(id), { outside: true });
    await w.purge(id); assert.ok(existsSync(file(path.join(far, 'x'))));
  }
  const up = await w.tree.add({ name: '仓库', dir: w.mine }), docs = path.join(w.mine, 'docs'); put(file(docs));
  const id = await w.tree.add({ parent: up, name: 'docs', hidden: true });
  assert.equal((await w.find(id)).dir, docs);
  assert.deepEqual(await w.fate(id), { outside: true });
  await w.purge(id); assert.ok(existsSync(file(docs))); assert.deepEqual(await w.ids(), [up]);
});
