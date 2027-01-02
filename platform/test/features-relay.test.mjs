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
import { createSession } from '../lib/agent/session.mjs';
import { createAgents } from '../lib/agent/agents.mjs';
import { until } from './_until.mjs';

const platRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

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
    assert.match(note, /安全与协作底线/, '每段对话开场都带着安全底线');
    assert.match(note, /派发成功后结束本轮/, '派出去就收工，不干等'); assert.match(note, /没修好以前[^。]*不附反馈块/, '没修好不附反馈块');
    assert.match(note, /语言标 catbox-issue/, '默认叫它附反馈块');
    // 设置里关了「提示提交问题」：不叫它附反馈块
    const quiet = await createTalks({ file: path.join(home, 'talks-quiet.json'), tree, agents, issueCard: async () => false }).notes('catbox');
    assert.doesNotMatch(quiet, /语言标 catbox-issue/);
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
    await assert.rejects(() => relay.send({ from: 'catbox', to: 'media', text: 'hi', wait: true }), /正在忙/, '要当场等结果的才说忙');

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
    { key: 'a', k: 'me', text: '归档前说的', at: 1797500000000, mid: 'say-old-0001' },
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
    assert.equal(got.items[0].mid, 'say-old-0001', '带着编号：离线补交认得出已经送到的');
  } finally { await rm(top, { recursive: true, force: true }); }
});

test('跨对话：本轮回复后紧接着进入下一条用户消息且处于 run 时，截断在本轮内不串取后续回复', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-turn-slice-'));
  const home = path.join(top, 'home'), media = path.join(top, 'media');
  await mkdir(home, { recursive: true });
  await mkdir(path.join(media, '.catbox'), { recursive: true });
  await writeFile(path.join(media, '.catbox', 'chat.json'), JSON.stringify({ id: 'media', name: '自媒体' }));
  await writeFile(path.join(home, 'roots.json'), JSON.stringify([{ id: 'media', dir: media }]));
  const tree = createTree({ home, self: { id: 'catbox', dir: platRoot, name: '猫窝' } });
  const agents = createAgents({ store: { read: async () => ({}), write: async () => {} }, models: async () => ({}) });
  const talks = createTalks({ file: path.join(home, 'talks.json'), tree, agents });

  // 对方回完本轮后立刻又收到下一条用户消息并处于 run，仍应截取本轮回复不串台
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
  const looked = async () => { const n = looks + 2; await until(() => looks >= n, '又来看过'); };
  return { s, chat, looked, emit: e => emit(e) };
}
const oneChat = async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-cut-in-')), nodes = ['a', 'b'].map(id => ({ id, name: id, dir: path.join(top, id) }));
  await mkdir(path.join(top, 'b', '.catbox'), { recursive: true });
  return { top, nodes, tree: { nodes: async () => nodes, find: async id => nodes.find(n => n.id === id) || null } };
};

test('跨对话接力：甲派乙、乙又派丙，等丙的结果回到乙、乙说完最后的结论才送回甲', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-chain-')), ids = ['a', 'b', 'c'], live = {};
  const tree = { nodes: async () => ids.map(id => ({ id, name: id, dir: top })) };
  for (const id of ids) live[id] = await liveChat(id);
  const ok = body => ({ ok: true, status: 200, json: async () => body });
  const chat = { ensure: async () => ({ ok: true, kind: 'chat' }), term: async (api, o = {}) => (api === 'sessions' ? ok({ sessions: ids.map(id => ({ id, phase: live[id].s.phase })) }) : live[o.id].chat.term(api, o)) };
  const relay = createRelay({ home: top, tree, talks: { all: async () => ({}) }, chat, notify: () => {}, pollMs: 5 });
  const heard = id => live[id].s.snapshot().items.filter(x => x.k === 'me').map(x => x.text), say = (id, text) => { live[id].emit({ t: 'ai', text, key: text }); live[id].emit({ t: 'turn', phase: 'done' }); };
  try {
    await relay.send({ from: 'a', to: 'b', text: '查一下' });
    await relay.send({ from: 'b', to: 'c', text: '你去查' });
    say('b', '已派给丙，等回传');
    await live.b.looked(); await live.b.looked();
    assert.equal(heard('a').length, 0, '「已派出去」不当结果送回去');
    say('c', '查到了：42');
    await until(() => heard('b').some(t => t.includes('查到了：42')), '丙的结果回到乙');
    await live.b.looked(); assert.equal(heard('a').length, 0, '乙还没说完');
    say('b', '结论是 42');
    await until(() => heard('a').length === 1, '结论送回甲');
    assert.match(heard('a')[0], /结论是 42/); assert.doesNotMatch(heard('a')[0], /等回传/);
  } finally { relay.stopAll(); for (const id of ids) live[id].s.close(); await rm(top, { recursive: true, force: true }); }
});

test('跨对话接力：丙先做完、乙这一轮还没完，结果排在乙那里：照样等乙看完再说的结论，不拿「已经派出去了」当结果', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-chain-')), ids = ['a', 'b', 'c'], live = {}; let clock = Date.now();
  const tree = { nodes: async () => ids.map(id => ({ id, name: id, dir: top })) };
  for (const id of ids) live[id] = await liveChat(id);
  const ok = body => ({ ok: true, status: 200, json: async () => body });
  const chat = { ensure: async () => ({ ok: true, kind: 'chat' }), term: async (api, o = {}) => (api === 'sessions' ? ok({ sessions: ids.map(id => ({ id, phase: live[id].s.phase })) }) : live[o.id].chat.term(api, o)) };
  const relay = createRelay({ home: top, tree, talks: { all: async () => ({}) }, chat, notify: () => {}, pollMs: 5, now: () => clock });
  const mes = id => live[id].s.snapshot().items.filter(x => x.k === 'me');
  try {
    await relay.send({ from: 'a', to: 'b', text: '查一下' }); await relay.send({ from: 'b', to: 'c', text: '你去查' });
    live.c.emit({ t: 'ai', text: '查到了：42', key: 'c' }); live.c.emit({ t: 'turn', phase: 'done' });
    // 送回乙之前先等它空闲、等满一分钟才排在它那一轮后面。那段等什么时候开始不由测试定：每看一次拨一秒
    await until(() => { clock += 1e3; return mes('b').some(x => x.queued && x.text.includes('42')); }, '丙的结果排在乙那里');
    live.b.emit({ t: 'ai', text: '已派给丙，等回传', key: 'b1' }); live.b.emit({ t: 'turn', phase: 'done' });
    await live.b.looked(); await live.b.looked(); assert.equal(mes('a').length, 0, '过渡话不当结果');
    live.b.emit({ t: 'ai', text: '结论是 42', key: 'b2' }); live.b.emit({ t: 'turn', phase: 'done' });
    await until(() => mes('a').length === 1, '结论送回甲'); assert.match(mes('a')[0].text, /结论是 42/);
  } finally { relay.stopAll(); for (const id of ids) live[id].s.close(); await rm(top, { recursive: true, force: true }); }
});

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

test('跨对话：对方被停下、出错，照实说没做完，不拿停之前的半截话当结果', async () => {
  for (const [end, say] of [['stop', /被停下了，没做完；对方最后说到：我先跑这三条/], ['error', /额度|出错|boom/]]) {
    const { top, tree } = await oneChat(), c = await liveChat('b');
    const relay = createRelay({ home: top, tree, talks: { all: async () => ({}) }, chat: c.chat, notify: () => {}, pollMs: 5 });
    try {
      const sending = relay.send({ from: 'a', to: 'b', text: '干活', wait: true, timeoutSec: 60 });
      await until(() => c.s.phase === 'run', '派进去了');
      c.emit({ t: 'ai', text: '我先跑这三条', key: '1' });
      if (end === 'stop') { c.s.interrupt(); c.emit({ t: 'turn', phase: 'done' }); } else c.emit({ t: 'turn', phase: 'error', error: 'boom' });
      const got = await sending;
      assert.deepEqual([got.ok, got.reply], [false, ''], end);
      assert.match(got.error, say);
    } finally { relay.stopAll(); c.s.close(); await rm(top, { recursive: true, force: true }); }
  }
});

test('跨对话：对方干到一半对话服务重启（会话暂时没了），接着等，不当场报失败；一直没回来才算', async () => {
  const { top, tree } = await oneChat(), c = await liveChat('b'); let away = false;
  const term = async (api, o) => (away && api !== 'agent/send' ? (api === 'sessions' ? { ok: true, status: 200, json: async () => ({ sessions: [] }) } : { ok: false, status: 404, json: async () => ({}) }) : c.chat.term(api, o));
  const mk = goneMs => createRelay({ home: top, tree, talks: { all: async () => ({}) }, chat: { ...c.chat, term }, notify: () => {}, pollMs: 5, goneMs });
  const relay = mk(60e3), quick = mk(20);
  try {
    let got = null;
    const sending = relay.send({ from: 'a', to: 'b', text: '干活', wait: true, timeoutSec: 60 }).then(r => { got = r; });
    await until(() => c.s.phase === 'run', '派进去了');
    c.emit({ t: 'ai', text: '我先看看', key: '1' });
    away = true;
    const lost = await quick.send({ from: 'a', to: 'b', text: '另一件', wait: true, timeoutSec: 60, force: true });
    assert.equal(lost.ok, false, '等够了还没回来：照实说');
    assert.equal(got, null, '还没等够：接着等');
    away = false;
    c.emit({ t: 'ai', text: '最后的结果', key: '2' }); c.emit({ t: 'turn', phase: 'done' });
    await sending;
    assert.deepEqual([got.ok, got.reply], [true, '最后的结果']);
  } finally { relay.stopAll(); quick.stopAll(); c.s.close(); await rm(top, { recursive: true, force: true }); }
});

test('用户在模板页面上提交的（page）：不写成跨对话派活、不回传，给 Agent 的说明另放；只能发给自己下面的对话；跳数照样接着数', async () => {
  const home = await mkdtemp(path.join(tmpdir(), 'catbox-relay-page-')), sent = [], live = [], items = [];
  const nodes = [['media', ''], ['media.clip', 'media'], ['life', '']].map(([id, parent]) => ({ id, parent, name: id, dir: home, uid: id }));
  const ok = data => ({ ok: true, status: 200, json: async () => data });
  const relay = createRelay({ home, tree: { nodes: async () => nodes }, talks: { all: async () => ({}) }, pollMs: 5, chat: {
    ensure: async () => ({ ok: true, kind: 'chat' }),
    term: async (api, { body } = {}) => { if (api === 'agent/send') sent.push(body.text); return ok(api === 'sessions' ? { sessions: live } : { items }); },
  } });
  try {
    const r = await relay.send({ from: 'media', to: 'media.clip', page: '剪辑', text: '[00:01.0] 慢一点\n\n【给 Agent 的说明】\n工程在 project/剪辑.otio' });
    assert.equal(r.callback, false);
    assert.equal(sent[0], '【用户在「剪辑」页提交】\n[00:01.0] 慢一点\n\n【给 Agent 的说明】\n工程在 project/剪辑.otio');
    await assert.rejects(relay.send({ from: 'media', to: 'life', page: '剪辑', text: 'x' }), /下面的对话/);
    await assert.rejects(relay.send({ from: '', to: 'life', page: '剪辑', text: 'x' }), /下面的对话/);
    assert.equal(relay.isOpen('media.clip'), false);
    live.push({ id: 'media', phase: 'run' });
    items.push({ k: 'me', text: '【跨对话消息 #ab 来自「别的」】（第 2 跳）\n做事' });
    await relay.send({ from: 'media', to: 'media.clip', page: '剪辑', text: 'x' });
    assert.match(sent[1], /^【用户在「剪辑」页提交】（第 2 跳）\nx$/);
    items.splice(0, 1, { k: 'me', text: '【用户在「剪辑」页提交】（第 3 跳）\nx' });
    await assert.rejects(relay.send({ from: 'media', to: 'life', text: 'x' }), /最大跳数/, '不能借它把跳数洗掉');
  } finally { relay.stopAll(); await rm(home, { recursive: true, force: true }); }
});
