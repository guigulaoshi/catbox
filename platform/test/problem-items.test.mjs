// 平台自己发现的问题记进「任务」页：默认不叫 Agent，用户点了「让 Agent 排查」才发；设置里开了「出错自动排查」才自动发
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createDev } from '../core/dev.mjs';
import { createCrashGuard } from '../core/crash-guard.mjs';
import { createCatbox } from '../server.mjs';

const plat = path.dirname(import.meta.dirname);
async function desk(t) {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-problem-')), dir = path.join(top, 'demo');
  await mkdir(dir, { recursive: true });
  t.after(() => rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  const sent = [];
  const chat = { ensure: async () => ({ ok: true, kind: 'chat' }), term: async (p, o) => { if (p === 'agent/send') sent.push([o.id, o.body.text]); return { ok: true, json: async () => ({ sessions: [] }) }; } };
  const dev = createDev({ home: path.join(top, 'home'), selfDir: top, tree: { nodes: async () => [{ id: 'demo', name: 'demo', dir }] }, chat, todoFile: path.join(top, 'self.json') });
  const list = async () => JSON.parse(await readFile(path.join(dir, '.catbox', 'todos.json'), 'utf8')).items;
  return { dev, sent, list };
}

test('问题记成待议：同一件没处理的只留一条；忽略当场了结，不叫 Agent', async t => {
  const { dev, sent, list } = await desk(t);
  assert.equal(await dev.fileProblem({ id: 'demo', title: '服务坏了', text: '⚠️ 第一次' }), true);
  await dev.fileProblem({ id: 'demo', title: '服务坏了', text: '⚠️ 第二次' });
  let [it, ...rest] = await list();
  assert.equal(rest.length, 0);
  assert.deepEqual([it.kind, it.text, it.problem, it.options.map(o => o.label)], ['triage', '⚠️ 第二次', { title: '服务坏了', times: 2 }, ['让 Agent 排查', '忽略']]);
  assert.equal((await dev.replyTriage({ id: 'demo', itemId: it.id, pick: 'B', pickLabel: '忽略' })).status, 200);
  [it] = await list();
  assert.deepEqual([it.status, it.kind, it.problem, it.options], ['done', undefined, undefined, undefined]);
  assert.deepEqual(sent, []);
  await dev.fileProblem({ id: 'demo', title: '服务坏了', text: '⚠️ 又来' });
  assert.equal((await list()).length, 2, '了结过的不翻旧账，另记一条');
  assert.equal(await dev.fileProblem({ id: 'none', title: 'x', text: 'y' }), false, '没有这段对话：交回去另找地方记');
});

test('问题后来自己好了：没动过的那条算完成，别的不动，不叫 Agent', async t => {
  const { dev, sent, list } = await desk(t);
  for (const title of ['更新没成', '别的坏了']) await dev.fileProblem({ id: 'demo', title, text: `⚠️ ${title}` });
  assert.equal(await dev.settleProblem({ id: 'demo', titles: ['更新没成'] }), true);
  assert.deepEqual((await list()).map(x => [x.text, x.status, x.kind]).sort(), [['⚠️ 别的坏了', 'todo', 'triage'], ['⚠️ 更新没成', 'done', undefined]].sort());
  assert.equal(await dev.settleProblem({ id: 'demo', titles: ['更新没成'] }), false, '没有要了结的');
  assert.deepEqual(sent, []);
});

test('点「让 Agent 排查」才发进对话，一次', async t => {
  const { dev, sent, list } = await desk(t);
  await dev.fileProblem({ id: 'demo', title: '服务坏了', text: '⚠️ 起不来\n日志：x.log', ask: '查清根因' });
  assert.doesNotMatch((await list())[0].text, /查清根因/);
  const [{ id }] = await list(), pick = () => dev.replyTriage({ id: 'demo', itemId: id, pick: 'A', pickLabel: '让 Agent 排查' });
  assert.equal((await pick()).status, 200);
  assert.equal((await list())[0].status, 'doing');
  assert.doesNotMatch((await list())[0].text, /查清根因/, '内部 ask 不污染展示用的 it.text');
  assert.equal(sent.length, 1);
  assert.match(sent[0][1], /⚠️ 起不来\n日志：x\.log\n\n查清根因/);
  assert.equal((await pick()).already, true);
  assert.equal(sent.length, 1);
});

test('外壳报来连着崩：默认只记进猫窝的「任务」；自动排查默认关、只认明确打开', async t => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-crash-')), home = path.join(top, 'home'), chats = path.join(top, 'chats'), nest = path.join(chats, '猫窝');
  await mkdir(home, { recursive: true }); await mkdir(nest, { recursive: true }); await writeFile(path.join(home, 'roots.json'), '[]');
  const box = createCatbox({ home, selfDir: plat, chatsDir: chats, catboxDir: nest, agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  t.after(async () => { box.server.closeAllConnections?.(); box.server.close(); await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); });
  const post = async (p, body) => (await fetch(`http://127.0.0.1:${box.server.address().port}${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' }, body: JSON.stringify(body) })).json();
  const get = async p => (await fetch(`http://127.0.0.1:${box.server.address().port}${p}`)).json();
  assert.equal((await get('/api/agents')).autoCheck, false, '默认关');
  const r = await post('/api/system/crash', { kind: 'main-server', label: '主服务', detail: '端口中断', logFile: '/tmp/main.log', logTail: 'boom' });
  assert.deepEqual([r.sent, r.filed], ['', 'catbox']);
  const [it] = (await get('/api/dev/todos?id=catbox')).todos;
  assert.match(it.text, /主服务 异常退出[\s\S]*日志：\/tmp\/main\.log[\s\S]*boom/);
  assert.equal((await post('/api/agents', { autoCheck: 'yes' })).autoCheck, false, '只认 true');
  assert.equal((await post('/api/agents', { autoCheck: true })).autoCheck, true);
});

test('报崩溃的话跟界面语言走', async () => {
  const got = [], guard = createCrashGuard({ alerts: { report: async p => { got.push(p); return { sent: '', filed: 'catbox' }; } }, lang: async () => 'en' });
  await guard.report({ kind: 'x', label: 'Main', detail: 'port 4500 dropped', code: 1, logFile: 'main.log' });
  assert.doesNotMatch(got[0].text + got[0].title + got[0].ask, /[\u4e00-\u9fff]/);
  assert.match(got[0].text, /Log: main\.log/);
});

test('Agent 自己开工的待办标成进行中：记下谁在做，再点执行不会重复发', async t => {
  const { dev, sent, list } = await desk(t);
  const [it] = await dev.mutateTodo({ id: 'demo', action: 'add', text: '整理目录' });
  await dev.mutateTodo({ id: 'demo', from: 'demo', action: 'status', itemId: it.id, status: 'doing' });
  assert.deepEqual([(await list())[0].status, (await list())[0].runBy], ['doing', 'demo']);
  const again = await dev.runTodos({ id: 'demo', itemIds: [it.id] });
  assert.deepEqual([again.status, again.error], [400, '选的待办已经在做了']);
  assert.deepEqual(sent, []);
  await dev.mutateTodo({ id: 'demo', action: 'status', itemId: it.id, status: 'todo' });
  assert.equal((await list())[0].runBy, undefined);
  assert.equal((await dev.runTodos({ id: 'demo', itemIds: [it.id] })).status, 200);
  assert.equal(sent.length, 1);
});
