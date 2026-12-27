// 每段对话选的 Agent、模型强度：拆到个人数据目录随快照走，无痕的留在运行目录；会话编号不跟着走；换电脑、退回旧版再升回来都不丢
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createChats } from '../core/chats.mjs';
import { BACKED_UP, CHAT_MODELS } from '../core/personal.mjs';

const json = f => JSON.parse(readFileSync(f, 'utf8'));
const put = (f, v) => { mkdirSync(path.dirname(f), { recursive: true }); writeFileSync(f, typeof v === 'string' ? v : JSON.stringify(v)); };
function world(t) {
  const top = mkdtempSync(path.join(tmpdir(), 'chat-models-')); t.after(() => rmSync(top, { recursive: true, force: true }));
  const nodes = [{ id: 'catbox' }, { id: 'a' }, { id: 'b' }, { id: '秘密', hidden: true }].map(n => ({ name: n.id, parent: '', dir: path.join(top, n.id), ...n }));
  for (const n of nodes) mkdirSync(n.dir, { recursive: true });
  const tree = { nodes: async () => nodes, find: async id => nodes.find(n => n.id === id) || null, trail: async id => nodes.filter(n => n.id === id) };
  const installed = [{ id: 'claude' }, { id: 'codex' }], agents = { names: async () => installed, first: async () => ({ id: 'claude', sure: true }), shell: async id => ({ id, start: id, tune: {} }) };
  const at = home => ({ file: path.join(top, home, 'chats.json'), modelsFile: path.join(top, 'data', CHAT_MODELS), hiddenModelsFile: path.join(top, home, 'hidden-chat-models.json') });
  const make = (home = 'rt') => createChats({ ...at(home), tree, agents, home: path.join(top, 'user') });
  return { top, nodes, installed, make, ...at('rt') };
}
const N = '11111111-2222-3333-4444-555555555555';
const old = () => ({ catbox: { agent: 'claude' }, a: { agent: 'codex', tunes: { codex: { model: 'm1', effort: 'high' } }, image: 'codex', natives: { codex: N }, at: 1 }, b: { agent: 'claude', adopted: true }, 秘密: { agent: 'codex', natives: { codex: N } } });

test('老数据起来时拆开、可重复跑；进快照的那份没有会话编号也没有无痕的；换电脑后各段还是原来的 Agent 和模型', async t => {
  const w = world(t); put(w.file, old());
  await w.make().settle();
  assert.ok(BACKED_UP.includes(CHAT_MODELS));
  assert.deepEqual(json(w.modelsFile), { catbox: { agent: 'claude' }, a: { agent: 'codex', tunes: { codex: { model: 'm1', effort: 'high' } }, image: 'codex' }, b: { agent: 'claude' } });
  assert.deepEqual(json(w.hiddenModelsFile), { 秘密: { agent: 'codex' } });
  assert.equal(json(w.file).a.natives.codex, N);
  const was = [w.file, w.modelsFile, w.hiddenModelsFile].map(f => readFileSync(f, 'utf8'));
  await w.make().settle(); assert.deepEqual([w.file, w.modelsFile, w.hiddenModelsFile].map(f => readFileSync(f, 'utf8')), was, '再跑一次不变');
  // 换了电脑：只有个人数据那份
  const c = w.make('新电脑');
  assert.equal(await c.ownAgent('a'), 'codex'); assert.deepEqual(await c.ownTunes('a'), { codex: { model: 'm1', effort: 'high' } }); assert.equal(await c.ownImage('a'), 'codex');
  await c.setNative('a', 'codex', N); assert.equal(await c.ownAgent('a'), 'codex');
  // 那台没装这家：临时用第一个可用的，记录不改，装回来照旧
  w.installed.pop(); assert.equal(await c.ownAgent('a'), 'claude'); assert.equal(json(w.modelsFile).a.agent, 'codex'); w.installed.push({ id: 'codex' }); assert.equal(await c.ownAgent('a'), 'codex');
  // 那台已经用过、又把备份放回来：照备份的
  await c.setAgent('b', 'codex'); put(w.modelsFile, { ...json(w.modelsFile), b: { agent: 'claude' } }); assert.equal(await w.make('新电脑').ownAgent('b'), 'claude');
});

test('退回旧版：旧版读得到选的；旧版改过的升回来照旧版的，没改的照原来', async t => {
  const w = world(t); put(w.file, old());
  const c = w.make(); await c.settle(); await c.setAgent('b', 'codex');
  const book = json(w.file); assert.equal(book.b.agent, 'codex', '旧版只认这个文件');
  book.a = { ...book.a, agent: 'claude', at: 9 };                       // 旧版换了 Agent
  book.b = { agent: 'claude', clearedAt: 5, past: [], at: 5 };           // 旧版换了又清空（不认得的键没了）
  put(w.file, book);
  const back = w.make(); assert.deepEqual([await back.ownAgent('a'), await back.ownAgent('b'), await back.ownAgent('秘密')], ['claude', 'claude', 'codex']);
  await back.settle(); assert.deepEqual([json(w.modelsFile).a.agent, json(w.modelsFile).b.agent], ['claude', 'claude']);
  await back.setAgent('a', 'codex'); assert.equal(await w.make().ownAgent('a'), 'codex');
});

test('改名搬家、变无痕、归档恢复、清空、删除都跟着；写到一半断电不丢；坏了不盖掉、会话编号照记', async t => {
  const w = world(t); put(w.file, old());
  const c = w.make(); await c.settle();
  w.nodes[2].id = '秘密乙'; w.nodes[2].hidden = true; await c.remap({ b: '秘密乙' });
  assert.ok(!/秘密/.test(readFileSync(w.modelsFile, 'utf8')) && !json(w.modelsFile).b); assert.equal(json(w.hiddenModelsFile).秘密乙.agent, 'claude');
  await c.reset('a'); assert.equal(await c.ownAgent('a'), 'codex');
  const rec = (await c.all()).a, node = w.nodes.splice(1, 1)[0]; assert.ok(!('kept' in rec));
  await c.forget(['a']); assert.ok(!json(w.modelsFile).a);
  await c.putBack({ a: rec }); assert.equal(json(w.modelsFile).a.agent, 'codex', '目录还没放回去也进普通那份'); w.nodes.push(node);
  // 新的写好了、chats.json 还没写就断电
  put(w.modelsFile, { ...json(w.modelsFile), a: { agent: 'claude' } }); assert.equal(await w.make().ownAgent('a'), 'claude');
  await c.setAgent('a', 'codex'); put(w.modelsFile, '{坏');
  assert.equal(await c.ownAgent('a'), 'codex', '坏了照 chats.json 里那份');
  await c.setNative('a', 'claude', N); assert.equal(json(w.file).a.natives.claude, N);
  await assert.rejects(c.setAgent('a', 'claude'), /损坏/); assert.equal(readFileSync(w.modelsFile, 'utf8'), '{坏');
  await c.forget(['秘密']).catch(() => {}); assert.ok(existsSync(w.hiddenModelsFile));
});
