// swarm it!：在待办关联的对话下面开 n 段子对话（跟它同一个 Agent 和模型），把选中的待办平均分给它们去做
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCatbox } from '../server.mjs';
import { swarmMax } from '../core/dev.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const item = (id, text, extra = {}) => ({ id, text, status: 'todo', done: false, images: [], at: Date.now(), ...extra });

test('这台机器能扛几段：核数和内存（每段 2 GB）取小，至少 1', () => {
  assert.equal(swarmMax({ cpus: 10, mem: 16 * 2 ** 30 }), 8);
  assert.equal(swarmMax({ cpus: 4, mem: 64 * 2 ** 30 }), 4);
  assert.equal(swarmMax({ cpus: 8, mem: 2 ** 30 }), 1);
});

test('swarm it!：开子对话、平均分、跟父对话同一个模型、段数不超过上限', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-swarm-'));
  const home = path.join(top, 'runtime'), nest = path.join(top, 'chats', '猫窝'), file = path.join(nest, '.catbox', 'todos.json');
  await mkdir(home, { recursive: true });
  await mkdir(path.join(nest, '.catbox'), { recursive: true });
  const items = [item('t_1', '一'), item('t_2', '二'), item('t_3', '三'), item('t_4', '四'), item('t_5', '五'), item('t_x', '要拍板', { kind: 'triage' })];
  await writeFile(file, JSON.stringify({ items }));
  const box = createCatbox({ home, selfDir: plat, catboxDir: nest, agentOptions: { models: async () => ({}), has: () => true }, devOptions: { swarmCap: () => 3 } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${box.server.address().port}`;
  const post = (u, b) => fetch(base + u, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' }, body: JSON.stringify(b) }).then(r => r.json());
  try {
    await box.talks.setAgent('catbox', 'codex');
    await box.talks.setTune('catbox', 'codex', { model: 'm-test', effort: 'high' });
    assert.deepEqual(await fetch(base + '/api/dev/swarm').then(r => r.json()), { max: 3 });
    // 要 5 段，上限 3；待议那条不算
    const r = await post('/api/dev/todos/swarm', { id: 'catbox', items: [...items.map(x => ({ owner: 'catbox', id: x.id }))], n: 5 });
    assert.equal(r.parent, 'catbox', '都在猫窝的待办，子对话开在猫窝下面');
    assert.equal(r.chats.length, 3, '段数不超过机器上限');
    const nodes = await box.tree.nodes();
    const kids = r.chats.map(id => nodes.find(x => x.id === id));
    assert.deepEqual(kids.map(x => x.parent), ['catbox', 'catbox', 'catbox']);
    assert.deepEqual(kids.map(x => x.name), ['并行 1', '并行 2', '并行 3']);
    for (const id of r.chats) {
      assert.equal(await box.talks.ownAgent(id), 'codex', '子对话用父对话的 Agent');
      assert.equal((await box.talks.ownTunes(id)).codex?.model, 'm-test', '子对话用父对话的模型');
    }
    const book = JSON.parse(await readFile(file, 'utf8')).items;
    const per = new Map();
    for (const x of book.filter(x => x.kind !== 'triage')) per.set(x.target, (per.get(x.target) || 0) + 1);
    assert.deepEqual([...per.keys()].sort(), [...r.chats].sort(), '每条都分给了一段子对话');
    assert.deepEqual([...per.values()].sort(), [1, 2, 2], '平均分，差不超过一条');
    assert.equal(book.find(x => x.id === 't_x').target, undefined, '待议的不动');
    // 再来一次：编号接着往后排
    await writeFile(file, JSON.stringify({ items: [item('t_6', '六'), item('t_7', '七')] }));
    const r2 = await post('/api/dev/todos/swarm', { id: 'catbox', items: [{ owner: 'catbox', id: 't_6' }, { owner: 'catbox', id: 't_7' }], n: 2 });
    const nodes2 = await box.tree.nodes();
    assert.deepEqual(r2.chats.map(id => nodes2.find(x => x.id === id).name), ['并行 4', '并行 5']);
    // 没选可执行的：报错，不开对话
    const r3 = await post('/api/dev/todos/swarm', { id: 'catbox', items: [], n: 2 });
    assert.ok(r3.error);
    // 并发 swarm 同一批待办：只有一个成功开子对话，另一个返回 400 不留空子对话
    await writeFile(file, JSON.stringify({ items: [item('t_8', '八'), item('t_9', '九')] }));
    const beforeCount = (await box.tree.nodes()).filter(x => x.parent === 'catbox').length;
    const reqSwarm = () => fetch(base + '/api/dev/todos/swarm', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' }, body: JSON.stringify({ id: 'catbox', items: [{ owner: 'catbox', id: 't_8' }, { owner: 'catbox', id: 't_9' }], n: 2 }) }).then(async res => ({ status: res.status, body: await res.json() }));
    const [c1, c2] = await Promise.all([reqSwarm(), reqSwarm()]);
    const rejected = [c1, c2].filter(x => x.status === 400);
    assert.equal(rejected.length, 1, '并发请求中后到的直接 400 拒绝');
    assert.equal((await box.tree.nodes()).filter(x => x.parent === 'catbox').length, beforeCount + 2, '只建了一组 2 个子对话，没留空子对话');

    // mutateTodo status=doing 校验：待议抛 400，已被别的对话 doing 抛 409
    await writeFile(file, JSON.stringify({ items: [item('t_tri', '待拍板', { kind: 'triage' }), item('t_do', '普通活')] }));
    const rTri = await fetch(base + '/api/dev/todos', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' }, body: JSON.stringify({ id: 'catbox', from: 'catbox', action: 'status', itemId: 't_tri', status: 'doing' }) });
    assert.equal(rTri.status, 400);
    const otherKid = r.chats[0];
    const rOk = await fetch(base + '/api/dev/todos', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' }, body: JSON.stringify({ id: 'catbox', from: 'catbox', action: 'status', itemId: 't_do', status: 'doing' }) });
    assert.equal(rOk.status, 200);
    const rConflict = await fetch(base + '/api/dev/todos', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' }, body: JSON.stringify({ id: 'catbox', from: otherKid, action: 'status', itemId: 't_do', status: 'doing' }) });
    assert.equal(rConflict.status, 409);
  } finally {
    box.server.closeAllConnections?.(); box.server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
