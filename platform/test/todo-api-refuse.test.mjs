// 待办接口：什么都没改的请求不回成功（空内容、不认识的操作和状态、不存在的那条）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createDev } from '../core/dev.mjs';

test('待办接口挡下什么都改不了的请求', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), '待办 接口-')), chat = path.join(dir, 'life');
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(path.join(chat, '.catbox'), { recursive: true });
  await writeFile(path.join(chat, '.catbox', 'todos.json'), JSON.stringify({ items: [{ id: 't_a', text: '甲', status: 'todo' }] }));
  const node = { id: 'life', name: '生活', dir: chat };
  const dev = createDev({ home: path.join(dir, 'home'), selfDir: dir, tree: { nodes: async () => [node], node: async id => (id === 'life' ? node : null) }, chat: {} });
  const post = async b => {
    let got;
    await dev.handle({ req: { method: 'POST', headers: {} }, url: new URL('http://x/api/dev/todos'), send: (status, j) => { got = { status, ...j }; }, body: async () => ({ id: 'life', ...b }) });
    return got;
  };
  for (const bad of [{ action: 'add' }, { action: 'add', text: '  ' }, { action: 'ad', text: '乙' }, {}, { action: 'status', itemId: 't_a', status: 'finished' }, { action: 'status', itemId: 't_none', status: 'done' }, { action: 'edit', itemId: 't_none', text: '乙' }]) {
    const r = await post(bad);
    assert.ok(r.status >= 400 && r.error, JSON.stringify(bad));
  }
  assert.equal((await post({ action: 'edit', itemId: 't_a', images: [] })).status, 200, '只改配图不用带内容');
  const ok = await post({ action: 'status', itemId: 't_a', status: 'done' });
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.todos.map(x => [x.id, x.status]), [['t_a', 'done']]);
});
