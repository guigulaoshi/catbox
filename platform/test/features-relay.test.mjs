// 跨对话通信（relay.mjs）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createTree } from '../core/tree.mjs';
import { createChats as createTalks } from '../core/chats.mjs';
import { createRelay } from '../core/relay.mjs';
import { createDev } from '../core/dev.mjs';
import { createSession } from '../lib/agent/session.mjs';
import { createAgents } from '../lib/agent/agents.mjs';

const platRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const until = async (ok, what, ms = 10000) => { for (const end = Date.now() + ms; !(await ok());) { if (Date.now() > end) assert.fail(`等不到：${what}`); await new Promise(r => setTimeout(r, 10)); } };

test('跨 Session 原生通信（relay.mjs）：按名寻址、休眠只读、同步等回复、异步回传与防循环保护', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-relay-'));
  const home = path.join(top, 'home');
  const projLife = path.join(top, 'life');
  const projTrip = path.join(projLife, 'seaside');
  const projMedia = path.join(top, 'media');
  await mkdir(path.join(home, 'run', 'chat-cache'), { recursive: true });
  await mkdir(projTrip, { recursive: true });
  await mkdir(projMedia, { recursive: true });

  await writeFile(path.join(home, 'roots.json'), JSON.stringify([
    { id: 'life', dir: projLife },
    { id: 'media', dir: projMedia },
  ]));
  await writeFile(path.join(projLife, 'catbox.json'), JSON.stringify({
    name: '生活',
    children: [{ id: 'seaside', name: '海边旅游', dir: 'seaside' }],
  }));
  await writeFile(path.join(projMedia, 'catbox.json'), JSON.stringify({ name: '自媒体' }));
  // 给休眠的「自媒体」放一份本地聊天缓存
  await writeFile(path.join(home, 'run', 'chat-cache', 'media.json'), JSON.stringify({
    v: 1, agent: 'codex', native: 'abc12345', items: [{ k: 'me', text: '旧问题' }, { k: 'ai', text: '视频已导出' }],
  }));

  const tree = createTree({ home, self: { id: 'catbox', dir: platRoot, name: '猫窝' } });
  const agents = createAgents({ store: { read: async () => ({}), write: async () => {} }, models: async () => ({}) });
  const talks = createTalks({ file: path.join(home, 'talks.json'), tree, agents });

  // 模拟对话服务（4501）：支持唤醒、发消息、状态流转与快照
  const state = new Map();
  const woken = [], sentLog = [], notices = [];
  const jsonRes = (status, data) => ({ ok: status >= 200 && status < 300, status, json: async () => data });
  const chat = {
    async ensure(id) {
      woken.push(id);
      if (!state.has(id)) state.set(id, { id, agent: id === 'life.seaside' ? 'claude' : 'antigravity', phase: 'idle', items: [] });
      return { ok: true, kind: 'chat' };
    },
    async term(api, { id = '', body } = {}) {
      if (api === 'sessions') return jsonRes(200, { sessions: [...state.values()].map(s => ({ id: s.id, agent: s.agent, phase: s.phase })) });
      if (api === 'agent/snapshot') {
        const s = state.get(id);
        return s ? jsonRes(200, { agent: s.agent, items: s.items.slice() }) : jsonRes(404, { error: '未打开' });
      }
      if (api === 'agent/send') {
        const s = state.get(id);
        if (!s) return jsonRes(404, {});
        sentLog.push({ id, text: body.text });
        s.items.push({ k: 'me', text: body.text, at: Date.now() });
        if (id === 'life.seaside') {
          s.phase = 'run';
          setTimeout(() => {
            s.items.push({ k: 'ai', text: '预算已调至 300 美元\n已同步更新行程表。', at: Date.now() });
            s.phase = 'done';
          }, 40);
        } else if (id === 'media') {
          s.phase = 'run';
          setTimeout(() => {
            s.items.push({ k: 'ai', text: '正在等后台任务完成……', at: Date.now() });
          }, 20);
          setTimeout(() => {
            s.items.push({ k: 'ai', text: '剪辑完成，共 3 分 20 秒', at: Date.now() });
            s.phase = 'done';
          }, 55);
        }
        return jsonRes(200, {});
      }
      return jsonRes(404, {});
    },
  };

  const relay = createRelay({ home, tree, talks, chat, pollMs: 15, notify: (t, m) => notices.push({ t, m }) });
  try {
    // 1. notes() 自动注入跨对话协作说明
    const note = await talks.notes('catbox');
    assert.match(note, /\/api\/chat\/send/);
    assert.match(note, /\/api\/chat\/read/);
    assert.match(note, /派发成功后结束本轮/);
    assert.match(note, /安全与协作底线/);
    assert.match(note, /catbox-issue/);
    // 反馈的先后：能在本地修的先修，没修好不附；三种情况直接附
    assert.match(note, /先在本地修，修好了再反馈/);
    assert.match(note, /没修好以前只说问题和进展，不附反馈块/);
    assert.match(note, /没有仓库可改；试过了修不了；缺的是功能/);
    // 设置里关了「提示提交问题」：先在本地修的规矩还在，只是不附反馈块
    const quiet = await createTalks({ file: path.join(home, 'talks-quiet.json'), tree, agents, issueCard: async () => false }).notes('catbox');
    assert.match(quiet, /先在本地修.*修根因，临时绕过不算修好/); assert.match(quiet, /不附 catbox-issue 反馈块/); assert.doesNotMatch(quiet, /语言标 catbox-issue/);
    for (const f of ['AGENTS.md', 'platform/oss/root/AGENTS.md']) { const text = await readFile(new URL(`../../${f}`, import.meta.url), 'utf8').catch(() => null); if (text) assert.match(text, /CatBox 自身的问题先修再反馈/, f); }
    assert.match(note, /api\/schedules\/save/);
    assert.match(note, /kind: "triage"/);
    assert.match(note, /\$\{CATBOX_API:-/);

    // 2. 只读休眠对话（读本地 chat-cache，不唤醒进程）
    const peek = await relay.read('自媒体', 5);
    assert.equal(peek.id, 'media');
    assert.equal(peek.live, false);
    assert.equal(peek.items.at(-1).text, '视频已导出');
    assert.equal(woken.includes('media'), false, '只读不应唤醒休眠对话');

    // 3. 同步派发（按中文名寻址、唤醒目标、等待并拿到完整回复）
    const syncRes = await relay.send({ from: 'catbox', to: '海边旅游', text: '把酒店预算调到 300 美元', wait: true, timeoutSec: 5 });
    assert.equal(syncRes.ok, true);
    assert.equal(syncRes.done, true);
    assert.equal(syncRes.id, 'life.seaside');
    assert.equal(syncRes.firstLine, '预算已调至 300 美元');
    assert.match(syncRes.reply, /已同步更新行程表/);

    // 4. 默认异步派发 + 回传（不传 wait/callback 即默认异步、不阻塞发起方）；验证回传只取最后一条最终回答、忽略中途过渡提示
    state.set('catbox', { id: 'catbox', agent: 'antigravity', phase: 'run', items: [] });
    const asyncRes = await relay.send({ from: 'catbox', to: '自媒体', text: '把最新视频剪出来' });
    assert.equal(asyncRes.ok, true);
    assert.equal(asyncRes.started, true);
    assert.equal(asyncRes.callback, true);
    // 模拟发起方结束后回收，结果到达时由平台唤醒。
    state.delete('catbox');
    await until(() => state.get('catbox')?.items.some(x => x.k === 'me' && x.text.includes('剪辑完成')), '回收后的发起方仍能收到回传');
    assert.ok(woken.includes('catbox'));
    const delivered = state.get('catbox').items.find(x => x.text.includes('【跨对话回复'));
    assert.ok(delivered && delivered.text.includes('剪辑完成'), '异步完成后应自动回传给发起方');
    assert.equal(delivered.text.includes('正在等后台任务完成'), false, '回传不应混入中途过渡提示');
    await until(() => notices.some(n => n.m.includes('剪辑完成')), '异步完成后触发通知');

    // 5. 防自发、防死循环跳数、目标 ask/run 拦截
    await assert.rejects(() => relay.send({ from: 'catbox', to: 'catbox', text: 'hi' }), /不能给自己发/);
    // 发起方编号写错（Agent 打错字）：要回话的当场说清楚，不悄悄发出去、回话没处送；不要回话的（callback: false）可以写个名字当落款
    await assert.rejects(() => relay.send({ from: '不存在的对话', to: 'media', text: 'hi' }), /没有找到发消息的对话「不存在的对话」/);
    await assert.rejects(() => relay.send({ from: 'catbox', to: 'media', text: 'hi', hops: 3 }), /超过最大跳数/);
    state.get('media').phase = 'ask';
    await assert.rejects(() => relay.send({ from: 'catbox', to: 'media', text: 'hi' }), /等待用户确认|等用户确认/);
    state.get('media').phase = 'run';
    await assert.rejects(() => relay.send({ from: 'catbox', to: 'media', text: 'hi' }), /正在忙/);

    // 6. 列表与派发历史
    const all = await relay.list();
    assert.ok(all.some(x => x.id === 'life.seaside' && x.name === '海边旅游'));
    // 这段用的 Agent 和给它选的模型强度也给出来：模板服务替这段对话叫 Agent 时照它
    await talks.setAgent('media', 'codex');
    await talks.setTune('media', 'codex', { model: 'gpt-x', effort: 'high' });
    state.delete('media');
    const media = (await relay.list()).find(x => x.id === 'media');
    assert.deepEqual([media.agent, media.model, media.effort], ['codex', 'gpt-x', 'high']);
    assert.equal(relay.relays().length, 2);

  } finally {
    relay.stopAll();
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('跨对话读记录：对话没开着、运行目录里也没缓存（刚从归档恢复）时，从对话自己目录的档案里读最近的', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-relay-hist-'));
  const home = path.join(top, 'home'), life = path.join(top, 'life');
  await mkdir(path.join(life, '.catbox', 'history', '2026-12'), { recursive: true });
  await writeFile(path.join(life, '.catbox', 'chat.json'), JSON.stringify({ id: 'life', name: '生活' }));
  await writeFile(path.join(life, '.catbox', 'history', '2026-12', 'talk.jsonl'), [
    { key: 'a', k: 'me', text: '归档前说的', at: 1797500000000 },
    { key: 'b', k: 'ai', text: '归档前答的', at: 1797500001000 },
  ].map(x => JSON.stringify(x)).join('\n') + '\n');
  await mkdir(home, { recursive: true });
  await writeFile(path.join(home, 'roots.json'), JSON.stringify([{ id: 'life', dir: life }]));
  const tree = createTree({ home, self: { id: 'catbox', dir: platRoot, name: '猫窝' } });
  const agents = createAgents({ store: { read: async () => ({}), write: async () => {} }, models: async () => ({}) });
  const talks = createTalks({ file: path.join(home, 'talks.json'), tree, agents });
  const chat = { async ensure() { return { ok: true }; }, async term() { return { ok: false, status: 404, json: async () => ({}) }; } };
  const relay = createRelay({ home, tree, talks, chat, notify: () => {} });
  try {
    const got = await relay.read('life', 8);
    assert.deepEqual(got.items.map(x => x.text), ['归档前说的', '归档前答的']);
    assert.equal(got.live, false);
  } finally { await rm(top, { recursive: true, force: true }); }
});

test('跨对话与待议讨论：本轮回复后紧接着进入下一条用户消息且处于 run 时，截断在本轮内不串取后续回复', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-turn-slice-'));
  const home = path.join(top, 'home'), nest = path.join(top, 'catbox'), media = path.join(top, 'media');
  await mkdir(home, { recursive: true });
  await mkdir(path.join(nest, '.catbox'), { recursive: true });
  await mkdir(path.join(media, '.catbox'), { recursive: true });
  await writeFile(path.join(media, '.catbox', 'chat.json'), JSON.stringify({ id: 'media', name: '自媒体' }));
  await writeFile(path.join(home, 'roots.json'), JSON.stringify([{ id: 'media', dir: media }]));
  await writeFile(path.join(nest, '.catbox', 'todos.json'), JSON.stringify({ items: [
    { id: 't_orphan', kind: 'triage', status: 'todo', at: Date.now(), text: '四个孤儿目录要不要删？', options: [{ key: 'A', label: '删', rec: true }, { key: 'B', label: '留' }] },
  ] }));
  const tree = createTree({ home, self: { id: 'catbox', dir: platRoot, name: '猫窝' } });
  const agents = createAgents({ store: { read: async () => ({}), write: async () => {} }, models: async () => ({}) });
  const talks = createTalks({ file: path.join(home, 'talks.json'), tree, agents });

  // 1. 待议讨论：发完带 mark 的消息并拿到 JSON 拍板后，紧接着又进来另一条用户消息且会话仍在 run
  let triageItems = [], sentTriage = false;
  const devChat = {
    async ensure() { return { ok: true, kind: 'chat' }; },
    async term(api, opts = {}) {
      if (api === 'sessions') return { ok: true, json: async () => ({ sessions: [{ id: 'catbox', phase: sentTriage ? 'run' : 'idle' }] }) };
      if (api === 'agent/send') {
        sentTriage = true;
        const text = String(opts.body?.text || '');
        triageItems = [
          { k: 'me', text, at: 1, endAt: 3 },
          { k: 'ai', at: 2, text: '已拍板。\n```json\n{"decided":true,"reply":"已拍板删除","todoText":"删除四个孤儿目录并查明成因"}\n```' },
          { k: 'me', at: 4, text: '【执行待办（共 1 项）】另一条毫不相干的待办' },
          { k: 'ai', at: 5, text: '已收到另一条无关待办，正在处理中' },
        ];
        return { ok: true, json: async () => ({ ok: true }) };
      }
      if (api === 'agent/snapshot') return { ok: true, json: async () => ({ items: triageItems }) };
      return { ok: false, status: 404, json: async () => ({}) };
    },
  };
  const dev = createDev({ home, selfDir: platRoot, catboxDir: nest, tree, chat: devChat, talks, triagePollMs: 10, triageWaitMaxMs: 2000 });
  let replyStatus = 0;
  await dev.handle({
    req: { method: 'POST', headers: { 'x-catbox': '1' } },
    url: new URL('http://127.0.0.1/api/dev/todos/reply'),
    body: async () => ({ id: 'catbox', itemId: 't_orphan', target: 'catbox', text: '删除并查出成因' }),
    send: s => { replyStatus = s; },
  });
  assert.equal(replyStatus, 200);
  await until(async () => {
    const data = JSON.parse(await readFile(path.join(nest, '.catbox', 'todos.json'), 'utf8'));
    return data.items[0]?.kind !== 'triage';
  }, '待议讨论应在下一轮无关消息进来时仍正确截取本轮 JSON 并转成待办', 2000);
  const saved = JSON.parse(await readFile(path.join(nest, '.catbox', 'todos.json'), 'utf8')).items[0];
  assert.equal(saved.text, '删除四个孤儿目录并查明成因');
  assert.equal(saved.thread.at(-1).text, '已拍板删除');

  // 2. 跨对话协作：对方回完本轮后立刻又收到下一条用户消息并处于 run，仍应截取本轮回复不串台
  let mediaItems = [];
  const relayChat = {
    async ensure() { return { ok: true, kind: 'chat' }; },
    async term(api, opts = {}) {
      if (api === 'sessions') return { ok: true, json: async () => ({ sessions: [{ id: 'media', phase: 'run' }] }) };
      if (api === 'agent/send') {
        const text = String(opts.body?.text || '');
        mediaItems = [
          { k: 'me', text, at: 1, endAt: 3 },
          { k: 'ai', at: 2, text: '本轮跨对话任务已完成' },
          { k: 'me', at: 4, text: '用户随后发来的另一条无关消息' },
          { k: 'ai', at: 5, text: '这是下一轮毫不相干的回复' },
        ];
        return { ok: true, json: async () => ({ ok: true }) };
      }
      if (api === 'agent/snapshot') return { ok: true, json: async () => ({ items: mediaItems }) };
      return { ok: false, status: 404, json: async () => ({}) };
    },
  };
  const relay = createRelay({ home, tree, talks, chat: relayChat, notify: () => {}, pollMs: 10 });
  try {
    const got = await relay.send({ from: 'catbox', to: 'media', text: '请处理', force: true, wait: true, timeoutSec: 2 });
    assert.equal(got.ok, true);
    assert.equal(got.done, true);
    assert.equal(got.reply, '本轮跨对话任务已完成');
  } finally {
    relay.stopAll();
    await rm(top, { recursive: true, force: true });
  }
});

// 真会话配假驱动：phase 和条目都由会话自己记
async function liveChat(id) {
  let emit;
  const s = createSession({ id, agent: 'claude', log: () => {}, options: {}, drivers: { claude: (_o, e) => { emit = e; return { kind: 'claude', id: () => 'n1', async start() {}, async history() { return []; }, answer: () => false, interrupt() {}, close() {}, send() { e({ t: 'turn', phase: 'run' }); } }; } } });
  await s.start();
  let looks = 0;
  const ok = body => ({ ok: true, status: 200, json: async () => body });
  const chat = {
    ensure: async () => ({ ok: true, kind: 'chat' }),
    async term(api, o = {}) {
      if (api === 'sessions') return ok({ sessions: [{ id, phase: s.phase }] });
      if (api === 'agent/send') return s.send(o.body.text, { by: 'platform' }) ? ok({}) : { ok: false, status: 409 };
      if (api === 'agent/snapshot') { looks++; return ok(structuredClone(s.snapshot())); }
      return { ok: false, status: 404, json: async () => ({}) };
    },
  };
  // 又来看过两回（头一回可能是改之前就在路上的），还没收尾就是在接着等
  const looked = async () => { const n = looks + 2; await until(() => looks >= n, '又来看过', 5000); };
  return { s, chat, looked, emit: e => emit(e) };
}
const oneChat = async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-cut-in-')), nodes = ['a', 'b'].map(id => ({ id, name: id, dir: path.join(top, id) }));
  await mkdir(path.join(top, 'b', '.catbox'), { recursive: true });
  return { top, nodes, tree: { nodes: async () => nodes, find: async id => nodes.find(n => n.id === id) || null } };
};

test('跨对话：干到一半用户插一句，这一轮没完接着等；完了以后的下一轮不算进来', async () => {
  const { top, tree } = await oneChat(), c = await liveChat('b');
  const relay = createRelay({ home: top, tree, talks: { all: async () => ({}) }, chat: c.chat, notify: () => {}, pollMs: 5 });
  try {
    let got = null;
    const sending = relay.send({ from: 'a', to: 'b', text: '干活', wait: true, timeoutSec: 60 }).then(r => { got = r; });
    await until(() => c.s.phase === 'run', '派进去了');
    c.emit({ t: 'ai', text: '我先看一下', key: '1' });
    c.s.send('顺便用中文');
    await c.looked();
    assert.equal(got, null, '插话不算这一轮完了');
    c.emit({ t: 'ai', text: '最终结论', key: '2' });
    c.emit({ t: 'turn', phase: 'done' });
    c.s.send('换一件事');   // 还没来看就开了下一轮
    await sending;
    assert.deepEqual([got.ok, got.done, got.reply], [true, true, '最终结论']);
  } finally { relay.stopAll(); c.s.close(); await rm(top, { recursive: true, force: true }); }
});

test('待议讨论：想到一半用户插一句，等这一轮真完了才照最后那句定', async () => {
  const { top, tree, nodes } = await oneChat(), c = await liveChat('b'), file = path.join(nodes[1].dir, '.catbox', 'todos.json');
  await writeFile(file, JSON.stringify({ items: [{ id: 't1', kind: 'triage', status: 'todo', at: 1, text: '要不要删？', options: [{ key: 'A', label: '删' }, { key: 'B', label: '留' }] }] }));
  const dev = createDev({ home: top, selfDir: platRoot, catboxDir: path.join(top, 'a'), tree, chat: c.chat, triagePollMs: 5, triageWaitMaxMs: 60000 });
  const item = async () => JSON.parse(await readFile(file, 'utf8')).items[0];
  try {
    const r = await dev.replyTriage({ id: 'b', itemId: 't1', text: '讲讲' });
    assert.equal(r.pending, true);
    c.emit({ t: 'ai', text: '我先查一下', key: '1' });
    c.s.send('查仔细点');
    await c.looked();
    assert.equal((await item()).thread.length, 1, '半截话不写回去');
    c.emit({ t: 'ai', text: '```json\n{"decided":true,"reply":"好","todoText":"删掉"}\n```', key: '2' });
    c.emit({ t: 'turn', phase: 'done' });
    c.s.send('别的事');
    await until(async () => (await item()).kind !== 'triage', '转成待办', 5000);
    assert.equal((await item()).text, '删掉');
  } finally { c.s.close(); await rm(top, { recursive: true, force: true }); }
});
