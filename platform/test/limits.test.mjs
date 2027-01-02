import test from 'node:test';
import assert from 'node:assert/strict';
import { onLimitOf } from '../lib/agent/agents.mjs';
import { createLimits } from '../core/limits.mjs';
import { until } from './_until.mjs';

test('额度用完时的设置：默认等恢复，备用模型只收 Agent:模型 且去重', () => {
  assert.deepEqual(onLimitOf({}), { mode: 'wait', fallbacks: [] });
  assert.deepEqual(onLimitOf({ onLimit: { mode: 'bogus' } }).mode, 'wait');
  assert.deepEqual(onLimitOf({ onLimit: { mode: 'switch', fallbacks: ['codex:gpt-5', 'codex:gpt-5', 'bad', 3] } }), { mode: 'switch', fallbacks: ['codex:gpt-5'] });
});

function rig({ mode, fallbacks = [], sessions, quota = {}, lang }) {
  const sent = [], moved = [], tuned = [], retuned = [];
  const ok = body => ({ ok: true, json: async () => body });
  const chat = {
    term: async (api, o = {}) => {
      if (api === 'sessions') return ok({ sessions });
      if (api === 'agent/send') { sent.push([o.id, o.body.text]); return ok({}); }
      if (api === 'agent/retune') { retuned.push([o.id, o.body.model]); return ok({}); }
      return null;
    },
    ensure: async () => ({ ok: true }),
  };
  const catalog = [
    { agent: 'claude', group: 'Claude', model: 'opus', name: 'Opus' },
    { agent: 'claude', group: 'Claude', model: 'sonnet', name: 'Sonnet' },
    { agent: 'codex', group: 'Codex', model: 'gpt-5', name: 'GPT-5', efforts: ['low', 'high'] },
  ];
  const switcher = {
    usage: { forModel: async (a, m) => [{ left: quota[`${a}:${m}`] ?? 50 }] },
    current: async () => ({ agent: 'claude', model: 'opus' }),
    catalog: async () => catalog,
    move: async (id, to) => { moved.push([id, to]); },
    retune: async () => {},
  };
  const store = { setTune: async (id, agent, t) => { tuned.push([id, agent, t.model, t.effort]); } };
  const limits = createLimits({ chat, agents: { onLimit: async () => ({ mode, fallbacks }) }, switcher, store, lang, log: () => {} });
  return { limits, sent, moved, tuned, retuned };
}

test('额度用完：换备用模型时跳过没额度的、按顺序交给下一个有额度的，同一停只处理一次', async () => {
  const sessions = [{ id: 'p1', phase: 'error', limit: { at: Date.now(), resetAt: 0 } }];
  const r = rig({ mode: 'switch', fallbacks: ['claude:opus', 'claude:sonnet', 'codex:gpt-5|low'], sessions, quota: { 'claude:sonnet': 0 } });
  await r.limits.check();
  assert.deepEqual(r.tuned, [['p1', 'codex', 'gpt-5', 'low']], '带上勾的强度');
  assert.deepEqual(r.moved, [['p1', 'codex']]);
  assert.match(r.sent[0][1], /Claude Opus额度用完了，换成 Codex GPT-5 接着做/);
  await r.limits.check();
  assert.equal(r.moved.length, 1, '同一次停下不重复换');
  r.limits.stop();
});

test('额度用完换备用模型：英文界面替它说的是英文', async () => {
  const r = rig({ mode: 'switch', fallbacks: ['codex:gpt-5|low'], sessions: [{ id: 'p1', phase: 'error', limit: { at: Date.now(), resetAt: 0 } }], quota: { 'claude:opus': 0 }, lang: async () => 'en' });
  await r.limits.check(); r.limits.stop();
  assert.equal(r.sent[0][1], 'Claude Opus ran out of usage, so this chat moved to Codex GPT-5. Continue the unfinished work.');
});

// 一段对话、几个模型，时间自己拨：left 是各模型的额度窗口（没写的查不到），cur 是这会儿用的
async function board(t, { fallbacks, mode = 'switch', left = {}, cur = 'claude:opus' }) {
  const { mkdtemp, rm } = await import('node:fs/promises'), { tmpdir } = await import('node:os'), path = (await import('node:path')).default;
  const dir = await mkdtemp(path.join(tmpdir(), 'catbox-backups-')), names = { 'claude:opus': 'Claude Opus', 'codex:gpt': 'Codex GPT', 'agy:gem': 'Agy Gem' };
  const b = { now: 1_800_000_000_000, left, cur, mode, fallbacks, log: [], session: { id: 'p1', phase: 'error', limit: null } };
  const ok = body => ({ ok: true, json: async () => body });
  const chat = { ensure: async () => null, term: async (api, o = {}) => (api === 'sessions' ? ok({ sessions: [b.session] }) : api === 'agent/send' ? (b.log.push([b.cur, o.body.text]), b.session.limit = null, b.session.phase = 'run', ok({})) : null) };
  const switcher = {
    usage: { forModel: async (a, m) => (b.left[`${a}:${m}`] ? [b.left[`${a}:${m}`]] : []) },
    current: async () => { const [agent, model] = b.cur.split(':'); return { agent, model }; },
    catalog: async () => Object.entries(names).map(([k, n]) => ({ agent: k.split(':')[0], model: k.split(':')[1], group: n.split(' ')[0], name: n.split(' ')[1], efforts: [] })),
    move: async (_id, to, o) => { b.cur = `${to}:${o.model}`; },
  };
  let limits = null;
  // 每走一步都当主服务刚重启：记着的全靠落盘的那份，到点的马上做
  b.step = async (ms = 0) => { limits?.stop(); b.now += ms; limits = createLimits({ chat, agents: { onLimit: async () => ({ mode: b.mode, fallbacks: b.fallbacks }) }, switcher, store: { setTune: async () => {} }, file: path.join(dir, 'w.json'), now: () => b.now, log: () => {}, gap: 1 }); const n = b.log.length; await limits.resume(); return { said: async () => { await until(() => b.log.length > n, '接着做'); return b.log.at(-1); }, quiet: () => assert.equal(b.log.length, n) }; };
  b.hit = (resetIn = 0) => { b.session.limit = { at: b.now, resetAt: resetIn ? b.now + resetIn : 0 }; b.session.phase = 'error'; };
  t.after(async () => { limits?.stop(); await rm(dir, { recursive: true, force: true }); });
  return b;
}
const MIN = 60e3, HOUR = 60 * MIN;

test('换备用模型，都没额度：等着，列表里哪个先恢复就用哪个；同时恢复的照先后', async t => {
  const b = await board(t, { fallbacks: ['codex:gpt', 'agy:gem'] }), out = h => ({ left: 0, resetAt: b.now + h * HOUR });
  b.left = { 'claude:opus': out(5), 'codex:gpt': out(3), 'agy:gem': out(1) };
  b.hit(5 * HOUR);
  (await b.step()).quiet();
  (await b.step(30 * MIN)).quiet();
  // 排后面的先恢复：就用它，不等前面的
  b.left['agy:gem'] = { left: 100, resetAt: 0 };
  const [who, text] = await (await b.step(31 * MIN)).said();
  assert.equal(who, 'agy:gem'); assert.match(text, /Claude Opus额度用完了，换成 Agy Gem/);
  // 它也用完了；这回两个一起恢复：照列表的先后
  b.left['agy:gem'] = { left: 0, resetAt: b.now + HOUR }; b.hit(HOUR);
  (await b.step()).quiet();
  b.left['codex:gpt'] = b.left['agy:gem'] = { left: 100, resetAt: 0 };
  assert.equal((await (await b.step(2 * HOUR)).said())[0], 'codex:gpt');
});

test('换备用模型，都没额度：原来那个先恢复就接着用它，不换', async t => {
  const b = await board(t, { fallbacks: ['codex:gpt'] });
  b.left = { 'claude:opus': { left: 0, resetAt: b.now + HOUR }, 'codex:gpt': { left: 0, resetAt: b.now + 9 * HOUR } };
  b.hit(HOUR); (await b.step()).quiet();
  b.left['claude:opus'] = { left: 100, resetAt: 0 };
  const [who, text] = await (await b.step(62 * MIN)).said();
  assert.equal(who, 'claude:opus'); assert.match(text, /额度应该恢复了/);
});

test('换备用模型：查不到额度的两个都撞上了，不来回换；知道几点恢复的到点才用', async t => {
  const b = await board(t, { fallbacks: ['codex:gpt'] });
  b.hit(2 * HOUR); assert.equal((await (await b.step()).said())[0], 'codex:gpt');
  b.now += MIN; b.hit(4 * HOUR); (await b.step()).quiet();
  (await b.step(HOUR)).quiet();
  assert.equal((await (await b.step(62 * MIN)).said())[0], 'claude:opus');
});

test('本来在等恢复，改成「换备用模型」马上看列表；改回来照等恢复重新等', async t => {
  const b = await board(t, { mode: 'wait', fallbacks: ['codex:gpt'] });
  b.left = { 'codex:gpt': { left: 0, resetAt: b.now + 9 * HOUR } };
  b.hit(5 * HOUR); (await b.step()).quiet();
  b.mode = 'switch'; (await b.step(MIN)).quiet();
  b.mode = 'wait'; (await b.step(11 * MIN)).quiet();
  b.mode = 'switch'; b.left = {};
  assert.equal((await (await b.step(MIN)).said())[0], 'codex:gpt');
});

test('额度用完：同一家换模型当场换；选了停下的什么都不做', async () => {
  const sessions = [{ id: 'p1', phase: 'error', limit: { at: Date.now(), resetAt: 0 } }];
  const a = rig({ mode: 'switch', fallbacks: ['claude:sonnet'], sessions });
  await a.limits.check();
  assert.deepEqual(a.retuned, [['p1', 'sonnet']]);
  assert.equal(a.moved.length, 0);
  a.limits.stop();
  const b = rig({ mode: 'stop', sessions });
  await b.limits.check();
  assert.equal(b.sent.length + b.moved.length + b.tuned.length, 0);
  b.limits.stop();
});

test('额度用完：排上续跑以后改成「停下不动」，到点不发', async () => {
  const at = Date.now();
  let mode = 'wait', due = null;
  const sent = [], sessions = [{ id: 'p1', phase: 'error', limit: { at, resetAt: 0 } }];
  const real = global.setTimeout;
  const chat = { term: async (api, o = {}) => (api === 'sessions' ? { ok: true, json: async () => ({ sessions }) } : api === 'agent/send' ? (sent.push(o.id), { ok: true, json: async () => ({}) }) : null), ensure: async () => ({ ok: true }) };
  const limits = createLimits({ chat, agents: { onLimit: async () => ({ mode, fallbacks: [] }) }, switcher: {}, store: {}, log: () => {} });
  global.setTimeout = (fn, ms) => (ms > 60e3 ? (due = fn, { unref() {} }) : real(fn, ms));
  try { await limits.check(); } finally { global.setTimeout = real; }
  assert.ok(due, '先照默认排上了');
  mode = 'stop';
  await due();
  assert.deepEqual(sent, []);
  limits.stop();
});

test('额度用完：主服务重启后照落盘的时间接着做，同一次停下不再重复处理', async () => {
  const { mkdtemp, readFile, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const path = (await import('node:path')).default;
  const dir = await mkdtemp(path.join(tmpdir(), 'catbox-limits-'));
  const file = path.join(dir, 'limit-waits.json');
  const t0 = 1_800_000_000_000;
  const sessions = [{ id: 'p1', phase: 'error', limit: { at: t0 - 1000, resetAt: t0 + 5 * 60e3 } }];
  const mk = (now, extra = {}) => {
    const r = rig({ mode: 'wait', sessions });
    const sent = [];
    const chat = { term: async (api, o = {}) => (api === 'sessions' ? { ok: true, json: async () => ({ sessions }) } : api === 'agent/send' ? (sent.push([o.id, o.body.text]), { ok: true, json: async () => ({}) }) : null), ensure: async () => ({ ok: true }) };
    return { limits: createLimits({ chat, agents: { onLimit: async () => ({ mode: 'wait', fallbacks: [] }) }, switcher: {}, store: {}, file, now: () => now, log: () => {}, ...extra }), sent, r };
  };
  try {
    const a = mk(t0);
    await a.limits.check();
    a.limits.stop();
    const saved = JSON.parse(await readFile(file, 'utf8'));
    assert.equal(saved.p1.at, t0 - 1000);
    assert.equal(saved.p1.due, t0 + 6 * 60e3, '恢复时间过后一分钟接着做，记在盘上');
    assert.equal(a.sent.length, 0, '还没到点');

    // 重启了，时间已经过了：起来马上接着做，而且不当成新的一次停下再定一回
    const b = mk(t0 + 10 * 60e3);
    await b.limits.resume();
    await until(() => b.sent.length, '重启后接着做');
    assert.deepEqual(b.sent.map(x => x[0]), ['p1']);
    assert.match(b.sent[0][1], /额度应该恢复了/);
    await until(async () => JSON.parse(await readFile(file, 'utf8')).p1.due === 0, '做过了清掉到点时间');
    assert.equal(JSON.parse(await readFile(file, 'utf8')).p1.due, 0, '做过了就不再等');
    // 再对一遍：当成新的一次停下才会重新定时（落盘 due 不再是 0）；check 返回前就已经落盘了
    await b.limits.check();
    assert.equal(JSON.parse(await readFile(file, 'utf8')).p1.due, 0, '同一次停下不再定一回');
    assert.equal(b.sent.length, 1);
    b.limits.stop();
  } finally { await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 }); }
});

test('额度用完的记号：对话里记下、报出去，再说话清掉；重开时带回来', async () => {
  const { createSession } = await import('../lib/agent/session.mjs');
  let emit = null;
  const driver = (opts, e) => { emit = e; return { kind: 'acp', id: () => 'n1', async start() {}, async history() { return []; }, send() {}, interrupt() {}, close() {} }; };
  const told = [];
  const s = createSession({ id: 'p1', agent: 'claude', drivers: { claude: driver }, onLimit: v => told.push(v), log: () => {} });
  await s.start();
  emit({ t: 'err', text: "You've hit your usage limit" });
  assert.ok(s.limit()?.at);
  assert.ok(told.at(-1)?.at, '停下时报出去');
  s.send('接着做');
  assert.equal(s.limit(), null);
  assert.equal(told.at(-1), null, '再说话清掉');
  s.close();
  const back = createSession({ id: 'p1', agent: 'claude', drivers: { claude: driver }, limit: { at: 123, resetAt: 0 }, log: () => {} });
  assert.equal(back.limit()?.at, 123, '重启后带回落盘的记号');
  back.close();
  // 驱动照 Agent 的记号标了 kind 的：原话写成什么样都认，说给你的也是人话
  const k = createSession({ id: 'p2', agent: 'claude', drivers: { claude: driver }, log: () => {} });
  await k.start();
  emit({ t: 'turn', phase: 'run' });
  emit({ t: 'turn', phase: 'error', error: '一句从没见过的写法', kind: 'limit' });
  assert.ok(k.limit()?.at, '照 kind 记下额度用完');
  assert.match(k.snapshot().items.at(-1).text, /^额度用完了/, '显示的是人话，不是原话');
  k.close();
  // 没标 kind、原话也认不出的普通出错：不算
  const n = createSession({ id: 'p3', agent: 'claude', drivers: { claude: driver }, log: () => {} });
  await n.start();
  emit({ t: 'turn', phase: 'error', error: 'error_during_execution' });
  assert.equal(n.limit(), null);
  n.close();
});

test('额度用完、不知道几点恢复：去试一下不说「恢复了」，试了还没恢复间隔翻倍；前面报过的恢复时间没到就照它等', async () => {
  let t = 1_800_000_000_000;
  const sessions = [];
  const sent = [];
  const chat = { term: async (api, o = {}) => (api === 'sessions' ? { ok: true, json: async () => ({ sessions }) } : api === 'agent/send' ? (sent.push(o.body.text), { ok: true, json: async () => ({}) }) : null), ensure: async () => ({ ok: true }) };
  const due = [];
  const realSet = globalThis.setTimeout;
  // 定时器只记下几点到、不真等：到点由测试手动触发
  const fired = [];
  globalThis.setTimeout = (fn, ms) => { if (ms >= 60e3) { due.push(t + ms); fired.push(fn); return { unref() {} }; } return realSet(fn, ms); };
  try {
    const limits = createLimits({ chat, agents: { onLimit: async () => ({ mode: 'wait', fallbacks: [] }) }, switcher: {}, store: {}, now: () => t, log: () => {} });
    const hit = async resetAt => { sessions.splice(0, 9, { id: 'p1', phase: 'error', limit: { at: t, resetAt } }); await limits.check(); };
    const fire = async () => { t = due.at(-1); await fired.at(-1)(); };
    await hit(0);
    assert.equal(due.at(-1) - t, 30 * 60e3, '先等半小时');
    await fire();
    assert.match(sent.at(-1), /^试一下额度恢复了没有/);
    assert.doesNotMatch(sent.at(-1), /应该恢复了/);
    t += 5000; await hit(0);
    assert.equal(due.at(-1) - t, 60 * 60e3, '试了还没恢复：一小时');
    await fire(); t += 5000; await hit(0);
    assert.equal(due.at(-1) - t, 120 * 60e3, '再翻倍');
    for (let i = 0; i < 6; i++) { await fire(); t += 5000; await hit(0); }
    assert.equal(due.at(-1) - t, 8 * 3600e3, '最长 8 小时');
    // 报了恢复时间：照它等，到点说「应该恢复了」；之后又撞上但没说时间，前面那个还没到就照它
    await fire(); t += 5000;
    const reset = t + 3 * 3600e3;
    await hit(reset);
    assert.equal(due.at(-1), reset + 60e3);
    t += 60e3; await hit(0);
    assert.equal(due.at(-1), reset + 60e3, '前面报过的恢复时间没到，照它等');
    await fire();
    assert.match(sent.at(-1), /额度应该恢复了/);
    limits.stop();
  } finally { globalThis.setTimeout = realSet; }
});

test('额度用完换同一家的备用模型：当场换不了、收掉重开的，那句由换的一边带着，不先发给旧模型', async () => {
  for (const got of [{ held: true }, { said: true }, {}]) {
    const sent = [], said = [], saved = [], at = Date.now();
    const ok = body => ({ ok: true, json: async () => body });
    const chat = { ensure: async () => ({ ok: true }), term: async (api, o = {}) => { if (api === 'sessions') return ok({ sessions: [{ id: 'p', phase: 'error', limit: { at } }] }); if (api === 'agent/retune') return { ok: false }; sent.push(o.body.text); return ok({}); } };
    const switcher = { usage: { forModel: async () => [] }, current: async () => ({ agent: 'claude', model: 'a' }), catalog: async () => ['a', 'b'].map(m => ({ agent: 'claude', group: 'Claude', model: m, name: m })), retune: async (id, want, o) => { said.push(o?.say); return got; } };
    const l = createLimits({ chat, switcher, agents: { onLimit: async () => ({ mode: 'switch', fallbacks: ['claude:b'] }) }, store: { setTune: async (...args) => saved.push(args) }, log: () => {} });
    await l.check(); l.stop();
    assert.match(said[0] || '', /换成 Claude b 接着做/);
    assert.equal(saved.length, 0, '要重开时由切换器保存，仍能取得原模型');
    assert.equal(sent.length, got.held || got.said ? 0 : 1);
  }
});
