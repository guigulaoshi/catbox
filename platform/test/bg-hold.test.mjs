// 对话在后台还等着东西（后台命令、Monitor、定好的回来时间……）时，平台不收、不重起它底下的 Agent：
// 收了 Agent 进程，它在后台起的命令会被它自己一起收掉。每一种平台发起的收法都在这里过一遍：
// 热重载（闲着 / 正在干活）、换模型强度（闲着 / 轮末）、闲置回收、换 Agent 和换模型时的收掉重开、重启对话服务前的忙碌检查。
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAgentHost } from '../lib/agent/host.mjs';
import { createSwitch } from '../lib/agent/switch.mjs';

const plat = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOLD = 40;
// 时间由测试拨：setTimeout 和 Date 换成假的（t.mock），一格一格往前拨，每格让到点的回调和后面接着的几步走完
function clock(t) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  const settle = async () => { for (let i = 0; i < 5; i++) await new Promise(r => setImmediate(r)); };
  return async ms => { await settle(); for (let i = 0; i < ms; i += 5) { t.mock.timers.tick(5); await settle(); } };
}

// 一个宿主、一段 claude 对话；waiting 决定这段在不在后台等着，asked 数平台问过几次：断言「没收」之前先确认它真问过
async function setup(t) {
  const pass = clock(t);
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-bghold-'));
  const boots = [];
  const driver = (opts, emit) => {
    const rec = { opts, emit, closed: false };
    boots.push(rec);
    return { kind: 'claude', id: () => 'nat-1', async start() {}, async history() { return []; }, send() { emit({ t: 'turn', phase: 'run' }); }, answer() { return false; }, interrupt() {}, close() { rec.closed = true; } };
  };
  const state = { waiting: false, asked: 0 };
  const host = createAgentHost({ runtimeDir: top, drivers: { claude: driver }, version: async () => '', stillWaiting: async () => { state.asked++; return state.waiting; }, tune: { holdMs: HOLD } });
  const s = await host.open('v', { cwd: top, spec: { agent: 'claude' } });
  // 起好以后说过一句（接着原来那段要有说过的话）
  s.send('上传一下'); boots[0].emit({ t: 'turn', phase: 'done' });
  const done = async () => { host.closeAll(); t.mock.timers.reset(); await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 }); };
  // 后台在等着的时候拨过去一段时间：确实又问过，才算「问了还是不收」
  const held = async ms => { const before = state.asked; await pass(ms); assert.ok(state.asked > before, '这段时间里问过后台还在不在等'); };
  return { host, s, boots, state, pass, held, done };
}

test('热重载：闲着但后台在等的不收，后台等完了再重起', async t => {
  const { host, boots, state, pass, held, done } = await setup(t);
  try {
    state.waiting = true;
    host.reloadAll({ reason: '技能目录更新' });
    await held(HOLD * 3);
    assert.equal(boots[0].closed, false, '后台还在等：Agent 进程不收');
    state.waiting = false;
    await pass(HOLD * 3);
    assert.equal(boots[0].closed, true, '后台等完了：收掉旧的');
    assert.equal(boots.length, 2, '重起接着原来那段');
    assert.equal(boots[1].opts.resume, 'nat-1');
  } finally { await done(); }
});

test('热重载：正在干活时来的，这一轮里起了后台命令，轮末也不重起', async t => {
  const { host, s, boots, state, pass, held, done } = await setup(t);
  try {
    s.send('后台跑个上传');
    assert.deepEqual(host.reloadAll({ reason: '技能目录更新' }), { count: 1, ids: ['v'], deferred: ['v'] });
    state.waiting = true;
    boots[0].emit({ t: 'turn', phase: 'done' });
    await held(HOLD * 3);
    assert.equal(boots[0].closed, false, '轮末后台在等：不重起');
    state.waiting = false;
    await pass(HOLD * 3);
    assert.equal(boots[0].closed, true);
    assert.equal(boots.length, 2);
  } finally { await done(); }
});

test('换模型强度（含额度用完自动换）：闲着时后台在等不重起；轮末换的也一样', async t => {
  const { s, boots, state, pass, held, done } = await setup(t);
  try {
    state.waiting = true;
    assert.equal(s.retune({ model: 'opus', effort: 'high' }), true);
    await held(HOLD * 3);
    assert.equal(boots[0].closed, false, '闲着、后台在等：不重起');
    state.waiting = false;
    await pass(HOLD * 3);
    assert.equal(boots.length, 2, '后台等完了换过去');
    assert.equal(boots[1].opts.model, 'opus');
    // 干活时换的：轮末后台在等，也先不重起
    s.send('再跑一个'); s.retune({ model: 'sonnet', effort: '' });
    state.waiting = true;
    boots[1].emit({ t: 'turn', phase: 'done' });
    await held(HOLD * 3);
    assert.equal(boots[1].closed, false, '轮末后台在等：不重起');
    state.waiting = false;
    await pass(HOLD * 3);
    assert.equal(boots.length, 3);
    assert.equal(boots[2].opts.model, 'sonnet');
  } finally { await done(); }
});

test('闲置回收：没人看着、闲久了，后台在等的也不收；后台刚结束留唤醒观察期，期满未唤醒才收', async t => {
  const { host, boots, state, pass, held, done } = await setup(t);
  try {
    state.waiting = true;
    await pass(5);
    await host.sweep(0);
    assert.equal(boots[0].closed, false, '后台在等：不收');
    assert.ok(host.get('v'));
    state.waiting = false;
    await host.sweep(0);
    assert.equal(boots[0].closed, false, '后台刚结束：留唤醒观察期不抢先收');
    await pass(HOLD + 15);
    await host.sweep(0);
    assert.equal(boots[0].closed, true, '观察期满未唤醒：收');
  } finally { await done(); }
});

test('热重载：后台任务刚结束、观察期内 Agent 自主唤醒继续干活，不抢先杀进程，等唤醒轮彻底做完再重载', async t => {
  const { host, boots, state, pass, held, done } = await setup(t);
  try {
    state.waiting = true;
    host.reloadAll({ reason: '技能同步' });
    await held(HOLD + 10);
    assert.equal(boots[0].closed, false, '后台在跑：挂起');
    // 后台任务刚结束，触发观察期；观察期内 Agent 收到后台完成通知自主唤醒（无新用户发话，直接 emit turn run）
    state.waiting = false;
    await pass(HOLD + 10);
    assert.equal(boots[0].closed, false, '后台刚结束仍在唤醒观察期：不抢先重起');
    boots[0].emit({ t: 'turn', phase: 'run' });
    await pass(HOLD * 3);
    assert.equal(boots[0].closed, false, '自主唤醒正在干活：绝不打断');
    // 唤醒轮干完且过完观察期才无感重载
    boots[0].emit({ t: 'turn', phase: 'done' });
    await pass(HOLD * 3);
    assert.equal(boots[0].closed, true, '唤醒轮干完且彻底安静后才重起');
    assert.equal(boots.length, 2);
  } finally { await done(); }
});

test('换 Agent、换模型时的收掉重开：正在干活或后台在等都不收，等完了再换过去', async t => {
  const { host, state, pass, done } = await setup(t);
  try {
    state.waiting = true;
    assert.equal(await host.holdForBackground('v'), 'bg', '后台在等：对话服务不收');
    assert.ok(host.get('v').snapshot().items.some(x => x.k === 'note' && /后台还有任务在跑/.test(x.text)), '对话里说一句在等后台');
    state.waiting = false;
    assert.equal(await host.holdForBackground('v'), 'bg', '后台刚结束：先留唤醒观察期');
    await pass(HOLD + 15);
    assert.equal(await host.holdForBackground('v'), false, '观察期满未唤醒：允许收');
    // 前台正在干活：带 idle 时不收，绝不半路掐断正在运行的对话
    host.get('v').send('简介改个名');
    assert.equal(host.get('v').phase, 'run');
    assert.equal(await host.holdForBackground('v', { idle: true, label: 'Codex · GPT-5.4' }), 'run', '前台在干活：先不收');
    assert.deepEqual(host.get('v').snapshot().switching, { label: 'Codex · GPT-5.4', state: 'wait', reason: 'run', external: true }, '推送等待切换提示给前端');
    assert.ok(host.get('v').snapshot().items.some(x => x.k === 'note' && /正在干活，本轮结束后换成 Codex · GPT-5\.4/.test(x.text)), '对话里写明本轮结束后切换');
  } finally { await done(); }
  // 换的那一头（switch）：无论头一回还是再试都带 whenIdle，关不掉就隔一会再试，关掉了才照新设置开起来
  let held = 2, closes = 0;
  const ensured = [], tunes = [], idles = [];
  const chat = {
    term: async (what, o) => { if (what !== 'close') return null; closes++; idles.push(!!o.body?.whenIdle); assert.equal(o.body?.whenFree, true, '平台自己收要带 whenFree'); const j = { held: held-- > 0, reason: 'bg' }; return { ok: true, json: async () => j }; },
    ensure: async (id, ...rest) => { ensured.push(id); return { ok: true }; },
  };
  const agents = { shell: async () => ({ id: 'claude' }), choices: async () => ({ models: [] }), names: async () => [{ id: 'claude', name: 'Claude' }] };
  const store = { find: async () => ({ id: 'v' }), ownAgent: async () => '', ownTunes: async () => ({}), setTune: async (id, a, t) => { tunes.push(t); }, doneHandoff: async () => {} };
  const later = clock(t);
  const sw = createSwitch({ agents, chat, store, dir: tmpdir(), wait: 0, holdMs: HOLD });
  await sw.retune('v', { model: 'opus', effort: '' });
  assert.deepEqual(tunes, [{ model: 'opus', effort: '' }], '新设置当场记下');
  assert.deepEqual(ensured, [], '后台在等：还没换过去');
  await later(HOLD * 5);
  assert.equal(closes, 3, '隔一会再试，直到关得掉');
  assert.deepEqual(idles, [true, true, true], '换模型始终带 whenIdle，不打断正在运行的对话');
  assert.deepEqual(ensured, ['v'], '关掉以后照新设置开起来');
});

test('重启对话服务：后台在等的对话也算忙，start.mjs all 不打断', async () => {
  const { busySessions } = await import('../lib/start-plan.mjs');
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-bghold-sh-'));
  const sessions = [{ id: 'run1', kind: 'chat', phase: 'run' }, { id: 'bg1', kind: 'chat', phase: 'done' }, { id: 'idle1', kind: 'chat', phase: 'done' }, { id: 'relay1', kind: 'chat', phase: 'done' }];
  const waiting = { bg1: [{ kind: 'job', name: '后台命令', task: '上传' }], relay1: [{ kind: 'relay', name: '别的对话' }] };
  const term = http.createServer((req, res) => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(req.headers.authorization === 'Bearer t' ? { sessions } : {})); });
  const main = http.createServer((req, res) => { const id = new URL(req.url, 'http://x').searchParams.get('id'); res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ items: waiting[id] || [] })); });
  await Promise.all([term, main].map(s => new Promise(r => s.listen(0, '127.0.0.1', r))));
  try {
    await import('node:fs/promises').then(f => f.mkdir(path.join(top, 'run'), { recursive: true }));
    await writeFile(path.join(top, 'run', 'term.json'), JSON.stringify({ port: term.address().port, token: 't' }));
    const busy = await busySessions({ home: top, port: main.address().port });
    assert.deepEqual(busy.sort(), ['bg1', 'run1'], '在干活的和后台在等的都算忙；只等别的对话回话的不算');
    assert.deepEqual(await busySessions({ home: path.join(top, 'none'), port: main.address().port }), [], '对话服务没在跑：不算忙');
    // 在对话里发起的重启：这段自己正在跑这条命令，不算忙，不然 --wait 会等自己、永远等不完
    assert.deepEqual((await busySessions({ home: top, port: main.address().port, self: 'run1' })).sort(), ['bg1'], '发起重启的对话自己不算');
  } finally {
    term.close(); main.close();
    await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 });
  }
});

test('问后台的空档里状态变了：又干上活的不收、等这一轮；取消了切换的不收，也不再写「等待切换」', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-bghold-race-'));
  let gate, busy = false;
  const driver = (o, emit) => ({ kind: 'claude', id: () => 'n', async start() {}, async history() { return []; }, send() { emit({ t: 'turn', phase: 'run' }); }, answer() { return false; }, interrupt() {}, close() {} });
  const host = createAgentHost({ runtimeDir: top, drivers: { claude: driver }, version: async () => '', stillWaiting: async () => { await gate.p; return busy; } });
  const hold = () => { let open; const p = new Promise(r => { open = r; }); gate = { p, open }; return host.holdForBackground('v', { idle: true, label: 'Codex' }); };
  try {
    const s = await host.open('v', { cwd: top, spec: { agent: 'claude' } });
    let asked = hold(); s.send('刚说的'); gate.open();
    assert.equal(await asked, 'run', '不收正在干活的');
    host.close('v');
    const s2 = await host.open('v', { cwd: top, spec: { agent: 'claude' } });
    busy = true; asked = hold();
    await host.handle({ req: { method: 'POST' }, res: {}, url: new URL('http://x/api/agent/switching'), id: 'v', send() {}, readBody: async () => Buffer.from('{"clear":true}') });
    gate.open();
    assert.equal(await asked, 'bg');
    assert.equal(s2.snapshot().switching, null, '取消了就不再冒出来');
  } finally { host.closeAll(); await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 }); }
});

test('热重载遇上已在等后台的 held：保留 label、wasBgBusy、noted 与唤醒观察期', async t => {
  const { s, boots, state, pass, held, done } = await setup(t);
  try {
    state.waiting = true;
    assert.equal(s.retune({ model: 'opus', effort: 'high', label: 'Claude Opus' }), true);
    await held(HOLD + 10);
    assert.equal(boots[0].closed, false);
    assert.equal(s.snapshot().items.filter(x => x.k === 'note' && /后台还有任务在跑/.test(x.text)).length, 1);
    // 等后台期间触发热重载：不能冲掉已有 wasBgBusy / label / noted，后台刚结束仍须走观察期
    const res = s.reload('配置更新');
    assert.deepEqual(res, { ok: true, deferred: true });
    state.waiting = false;
    await pass(HOLD + 10);
    assert.equal(boots[0].closed, false, '保留 wasBgBusy，后台刚结束仍留观察期不抢先重起');
    await pass(HOLD * 2);
    assert.equal(boots[0].closed, true, '观察期满后正常重起');
    assert.equal(boots.length, 2);
    assert.equal(boots[1].opts.model, 'opus');
    assert.equal(s.snapshot().items.filter(x => x.k === 'note' && /后台还有任务在跑/.test(x.text)).length, 1, 'noted 保留，不重复提示');
  } finally { await done(); }
});
