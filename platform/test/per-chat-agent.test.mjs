// 没有全局默认 Agent：用哪个 Agent、模型、强度只记在各段对话上（core/chats.mjs、lib/agent/switch.mjs）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createTree } from '../core/tree.mjs';
import { createChats } from '../core/chats.mjs';
import { createAgents } from '../lib/agent/agents.mjs';
import { createSwitch } from '../lib/agent/switch.mjs';
import { createTerm } from '../lib/term/service.mjs';
import { readJson, writeJson } from '../lib/agent/jsonfile.mjs';
const jsonStore = file => ({ read: fallback => readJson(file, fallback), write: value => writeJson(file, value) });

async function world({ cfg = null, book = null, loggedIn = async () => true } = {}) {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-per-chat-')), home = path.join(top, 'home'), nest = path.join(top, 'nest');
  const dirs = { a: path.join(top, 'a'), b: path.join(top, 'b') };
  for (const d of [home, nest, ...Object.values(dirs)]) await mkdir(d, { recursive: true });
  await writeFile(path.join(home, 'roots.json'), JSON.stringify(Object.entries(dirs).map(([id, dir]) => ({ id, dir }))));
  if (cfg) await writeFile(path.join(home, 'agents.json'), JSON.stringify(cfg));
  if (book) await writeFile(path.join(home, 'chats.json'), JSON.stringify(book));
  const tree = createTree({ home, self: { id: 'catbox', dir: nest, name: '猫窝' }, chatsDir: path.join(top, 'chats') });
  const agents = createAgents({ store: jsonStore(path.join(home, 'agents.json')), workDir: home, has: () => true, models: async () => ({ codex: [{ id: 'gpt-x', name: 'GPT X', efforts: ['low', 'high'] }], antigravity: [] }) });
  const make = () => createChats({ file: path.join(home, 'chats.json'), tree, agents, loggedIn, home: top });
  const chats = make();
  const add = async (parent, name, from = '') => { const id = await tree.add({ parent, name, fresh: x => chats.markAdopted(x) }); await chats.born(id, { from }); return id; };
  const read = async file => JSON.parse(await readFile(path.join(home, file), 'utf8'));
  const done = () => rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 });
  return { top, home, tree, agents, chats, make, add, read, done };
}
const reply = j => ({ ok: true, status: 200, json: async () => j });
const quiet = { term: async api => reply(api === 'sessions' ? { sessions: [] } : {}), ensure: async () => ({ ok: true }), logFor: async () => null };
const pick = async (chats, id) => { const agent = await chats.ownAgent(id); return [agent, (await chats.ownTunes(id))[agent]?.model || '']; };

test('换一段的 Agent、模型只改这一段，没打开过的别的对话也不跟着变', async () => {
  const w = await world({ book: {} });
  try {
    await w.chats.born('catbox');
    await w.chats.setAgent('a', 'claude');
    const sw = createSwitch({ agents: w.agents, chat: quiet, store: w.chats, dir: path.join(w.home, 'handoffs'), wait: 0, usage: { forModel: async () => [] } });
    await sw.choose('a', { agent: 'codex', model: 'gpt-x', effort: 'high' });
    assert.deepEqual(await pick(w.chats, 'a'), ['codex', 'gpt-x']);
    const b = await pick(w.chats, 'b');
    assert.notEqual(b[0], 'codex', '换之前就定下来了');
    assert.equal(b[1], '');
    const cfg = await w.read('agents.json');
    assert.equal(cfg.current, undefined, '不写全局当前 Agent');
    assert.equal(cfg.tune, undefined, '不写全局模型强度');
    await w.agents.save({ current: 'codex', tune: { codex: { model: 'gpt-x' } } });
    assert.deepEqual([(await w.read('agents.json')).current, (await w.read('agents.json')).tune], [undefined, undefined], '设置接口也不收');
  } finally { await w.done(); }
});

test('目标起不来：这一段退回原来的 Agent 和模型，别的对话不动，之后新建的沿用原来的', async () => {
  const w = await world({ book: {} });
  try {
    await w.chats.born('catbox');
    await w.chats.setAgent('a', 'claude');
    await w.chats.setTune('a', 'claude', { model: 'opus', effort: 'high' });
    for (const fail of [
      { ensure: async () => ({ ok: false, status: 502, error: '起不来' }) },
      // 界面先接上、后台才发现起不来
      { ensure: async (_id, _take, o) => (o?.bg ? { ok: true, warming: true } : { ok: false, status: 502, error: '起不来' }) },
    ]) {
      const notes = [];
      const chat = { ...quiet, ...fail, term: async (api, o) => { if (api === 'agent/note') notes.push(o.body.text); return quiet.term(api); } };
      const sw = createSwitch({ agents: w.agents, chat, store: w.chats, dir: path.join(w.home, 'handoffs'), wait: 0, usage: { forModel: async () => [] } });
      await assert.rejects(() => sw.choose('a', { agent: 'codex', model: 'gpt-x', effort: 'low' }), /起不来/);
      assert.deepEqual(await pick(w.chats, 'a'), ['claude', 'opus']);
      assert.equal((await w.read('chats.json')).a.handoff, null);
      assert.match(notes.join(), /没启动起来/);
    }
    const id = await w.add('a', '下级');
    assert.deepEqual(await pick(w.chats, id), ['claude', 'opus']);
  } finally { await w.done(); }
});

test('新建沿用：下级沿用上级，最上层沿用发起它的那段，之后上级换了不跟着变', async () => {
  const w = await world({ book: {} });
  try {
    await w.chats.setAgent('a', 'codex');
    await w.chats.setTune('a', 'codex', { model: 'gpt-x', effort: 'high' });
    await w.chats.setAgent('b', 'claude');
    const under = await w.add('a', '下级', 'b');
    assert.deepEqual(await pick(w.chats, under), ['codex', 'gpt-x'], '从某段下新建的沿用上级');
    const top = await w.add('', '另起', 'a');
    assert.deepEqual(await pick(w.chats, top), ['codex', 'gpt-x'], '最上层的沿用发起它的那段');
    await w.chats.setAgent('a', 'antigravity');
    assert.equal(await w.chats.ownAgent(under), 'codex');
    assert.equal(await w.chats.ownAgent(top), 'codex');
    assert.equal((await w.chats.resolve(under)).spec.tune.effort, 'high');
  } finally { await w.done(); }
});

test('全新安装：用第一个可用且已登录的；一家都没登录时先不记下', async () => {
  const signed = new Set();
  const w = await world({ loggedIn: async id => signed.has(id) });
  try {
    await w.chats.ownAgent('a');
    assert.equal((await w.read('chats.json').catch(() => ({}))).a?.agent, undefined);
    signed.add('codex');
    assert.equal(await w.chats.ownAgent('a'), 'codex');
    assert.equal((await w.read('chats.json')).a.agent, 'codex');
    signed.add('claude');
    assert.equal(await w.chats.ownAgent('b'), 'codex', '沿用猫窝的，不重新挑');
  } finally { await w.done(); }
});

test('老数据：没记 Agent 的对话按原来的当前值补上，只补缺的、可重复跑、原记录不丢', async () => {
  const native = 'aaaaaaaa-1111';
  const w = await world({
    cfg: { current: 'codex', tune: { codex: { model: 'gpt-x', effort: 'high' }, claude: { model: 'opus', effort: 'low' } } },
    book: { a: { natives: { codex: native }, image: 'codex' }, b: { agent: 'claude', tunes: { claude: { model: 'sonnet', effort: '' } } }, gone: { natives: { claude: 'bbbbbbbb-2222' } } },
  });
  try {
    await w.chats.settle();
    let book = await w.read('chats.json');
    assert.equal(book.a.agent, 'codex');
    assert.deepEqual(book.a.tunes.codex, { model: 'gpt-x', effort: 'high' });
    assert.deepEqual([book.a.natives.codex, book.a.image], [native, 'codex']);
    assert.deepEqual([book.b.agent, book.b.tunes.claude.model, book.b.tunes.codex.model], ['claude', 'sonnet', 'gpt-x'], '自己记过的不盖');
    assert.equal(book.catbox.agent, 'codex', '一直没开过的也补上');
    assert.equal(book.gone.agent, 'codex');
    const cfg = await w.read('agents.json');
    assert.deepEqual([cfg.perChat, cfg.current, cfg.tune.claude.model], [true, 'codex', 'opus'], '原来的设置留在文件里');
    await writeFile(path.join(w.home, 'agents.json'), JSON.stringify({ ...cfg, current: 'claude' }));
    await w.make().settle();
    assert.deepEqual(await w.read('chats.json'), book, '再跑一次什么都不改');
  } finally { await w.done(); }
});

test('替某段对话跑一次性的活：用那段的 Agent、模型和强度', async () => {
  const ran = [];
  const agents = createAgents({ store: { read: async () => ({}) }, has: () => true, models: async () => ({}), runner: async command => { ran.push(command); return ''; } });
  await agents.ask('x', { agent: 'codex', tune: { model: 'gpt-x', effort: 'high' } });
  assert.match(ran[0], /^codex exec .*-m gpt-x -c model_reasoning_effort=high/);
});

test('界面接上以后 Agent 还在起：不是界面的打开要等它真起来，起不来回错', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-boot-')), gate = Promise.withResolvers();
  const driver = () => ({ kind: 'codex', id: () => '', start: () => gate.promise, async history() { return []; }, send() {}, answer() { return false; }, interrupt() {}, close() {} });
  const svc = await createTerm({ port: 0, runtimeDir: path.join(top, 'run'), resolve: async () => ({ cwd: top, spec: { agent: 'codex' } }), drivers: { codex: driver } });
  const open = bg => fetch(`http://127.0.0.1:${svc.port}/api/open?id=a`, { method: 'POST', headers: { Authorization: `Bearer ${svc.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ page: 'chat', bg }) });
  try {
    const first = await (await open(true)).json();
    assert.equal(first.warming, true);
    const waiting = open(false);
    // 界面那种照样马上回
    assert.equal((await open(true)).status, 200);
    gate.reject(new Error('起不来'));
    assert.equal((await waiting).status, 502);
  } finally { svc.close(); await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 }); }
});
