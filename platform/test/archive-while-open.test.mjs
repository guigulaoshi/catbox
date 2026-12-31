// 归档时正好有人在打开那段对话：打开的那头得到「没有这个对话」，不报错、不把原处的目录又建出来；归档随时恢复得回来
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCatbox } from '../server.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

async function box(t) {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-arc-')), chats = path.join(top, 'chats');
  await mkdir(path.join(top, 'home'), { recursive: true }); await mkdir(chats); await writeFile(path.join(top, 'home', 'roots.json'), '[]');
  const b = createCatbox({ home: path.join(top, 'home'), selfDir: plat, chatsDir: chats, catboxDir: path.join(chats, '猫窝'), templatesDir: path.join(top, 'tpl'), agentOptions: { models: async () => ({}), has: () => true } });
  await new Promise(r => b.server.listen(0, '127.0.0.1', r));
  t.after(async () => { b.server.closeAllConnections?.(); await new Promise(r => b.server.close(r)); await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); });
  const base = `http://127.0.0.1:${b.server.address().port}`, get = p => fetch(base + p);
  const post = async (p, body) => { const r = await fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' }, body: JSON.stringify(body) }); return { status: r.status, ...await r.json() }; };
  const dirOf = async id => (await (await get('/api/tree')).json()).nodes.find(n => n.id === id)?.dir;
  return { get, post, chats, dirOf };
}

test('一边归档一边不停地打开：只有 200 和 404，原处不留目录，都恢复得回来', async t => {
  const b = await box(t);
  for (let n = 0; n < 8; n++) {
    const { id } = await b.post('/api/tree/add', { name: `段${n}` }), dir = path.join(b.chats, `段${n}`), codes = new Set(); assert.ok(existsSync(dir));
    let on = true;
    const loops = [0, 1, 2].map(async () => { while (on) { const r = await b.get(`/api/chat/resolve?id=${encodeURIComponent(id)}`); codes.add(r.status); await r.arrayBuffer(); } });
    const gone = await b.post('/api/tree/remove', { id }); assert.equal(gone.status, 200, JSON.stringify(gone));
    for (let i = 0; i < 6; i++) await (await b.get(`/api/chat/resolve?id=${encodeURIComponent(id)}`)).arrayBuffer();
    on = false; await Promise.all(loops);
    assert.deepEqual([...codes].filter(c => c !== 200 && c !== 404), [], `第 ${n} 轮`); assert.equal(existsSync(dir), false, `第 ${n} 轮：原处又有了目录`);
    const back = await b.post('/api/trash/restore', { tid: gone.tid }); assert.equal(back.status, 200, JSON.stringify(back)); assert.ok(existsSync(path.join(dir, '.catbox', 'chat.json')));
  }
});

test('原处只剩空架子的照样恢复；里面有文件的不碰、说清楚', async t => {
  const b = await box(t), { id } = await b.post('/api/tree/add', { name: '留着' }), dir = path.join(b.chats, '留着'), gone = await b.post('/api/tree/remove', { id });
  await mkdir(path.join(dir, '.claude', 'skills'), { recursive: true }); await symlink(plat, path.join(dir, '.claude', 'skills', 'x'), 'junction');
  await writeFile(path.join(dir, '我的.txt'), 'x');
  const no = await b.post('/api/trash/restore', { tid: gone.tid }); assert.notEqual(no.status, 200); assert.ok(existsSync(path.join(dir, '我的.txt')));
  await rm(path.join(dir, '我的.txt'));
  assert.equal((await b.post('/api/trash/restore', { tid: gone.tid })).status, 200); assert.ok(existsSync(path.join(dir, '.catbox', 'chat.json'))); assert.ok(existsSync(path.join(plat, 'server.mjs')), '链接指着的东西没动');
});
