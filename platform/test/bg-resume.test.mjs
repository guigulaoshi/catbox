// 重启后接着做后台的活：只在后台等着的对话（后台命令、子 Agent、定好的回来时间），对话服务换了就叫它接着做；
// 只重启主服务（对话服务没换）不叫；发不出去的下一圈再发；一天以前的不管；跨对话等回话的不算（那边自己会接着做）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createBgResume, createTierWatchdog, genOf, ownWaits, resumeText, tierWatchdogText } from '../core/bg-resume.mjs';
import { createWaiting, waitingOf } from '../core/waiting.mjs';
import { keepWaits } from '../lib/start-plan.mjs';

async function rig() {
  const dir = await mkdtemp(path.join(tmpdir(), 'bg-resume-'));
  const st = { gen: 'tokA', waiting: {}, sent: [], fail: new Set(), t: Date.parse('2026-12-16T10:00:00Z') };
  const r = createBgResume({
    file: path.join(dir, 'bg-waiting.json'),
    gen: async () => genOf(st.gen),
    waitingAll: async () => st.waiting,
    send: async (id, text) => { if (st.fail.has(id)) return false; st.sent.push([id, text]); return true; },
    now: () => st.t,
  });
  return { r, st, dir, file: path.join(dir, 'bg-waiting.json') };
}

test('对话服务重启：只在后台等着的对话收到「接着做」，写明停了什么', async () => {
  const { r, st, dir, file } = await rig();
  try {
    st.waiting = {
      'media.新品开箱': [{ kind: 'job', name: '后台命令', task: '上传备份到 Google Drive' }, { kind: 'relay', name: '记账本', task: '' }],
      'life.lisbon': [{ kind: 'wake', name: '', task: '09:30' }],
      'life.空': [{ kind: 'relay', name: '别的', task: '' }],
    };
    await r.tick();
    assert.equal(st.sent.length, 0, '对话服务没换，不发');
    // 只重启主服务：对话服务还是那一个，后台的东西还在
    await r.tick();
    assert.equal(st.sent.length, 0);
    // 对话服务重启：换了一把钥匙，新进程里还没有后台任务
    st.gen = 'tokB'; st.waiting = {};
    st.t += 60e3;
    const sent = await r.tick();
    assert.deepEqual(sent.sort(), ['life.lisbon', 'media.新品开箱']);
    const [, text] = st.sent.find(([id]) => id === 'media.新品开箱');
    assert.match(text, /重启/);
    assert.match(text, /后台命令：上传备份到 Google Drive/);
    assert.doesNotMatch(text, /记账本/, '跨对话等回话的不算');
    assert.match(st.sent.find(([id]) => id === 'life.lisbon')[1], /09:30/);
    // 发过一次就不再发
    await r.tick();
    assert.equal(st.sent.length, 2);
    assert.equal(JSON.parse(await readFile(file, 'utf8')).gen, genOf('tokB'));
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('重启前当场再记一次：上一圈之后才做完的不叫它去查；起停脚本在停主服务之前叫，旧版没这个接口、没在跑都不拦', async () => {
  const { r, st, dir } = await rig();
  const w = createWaiting({ cluster: { snapshot: async () => ({ nodes: [] }) }, keep: () => r.keep() });
  const server = createServer((req, res) => { void w.handle({ req, url: new URL(req.url, 'http://x'), send: (c, j) => { res.writeHead(c); res.end(JSON.stringify(j)); } }).then(hit => { if (!hit) { res.writeHead(404); res.end(); } }); });
  await new Promise(ok => server.listen(0, '127.0.0.1', ok));
  const { port } = server.address();
  try {
    st.waiting = { a: [{ kind: 'job', name: '后台命令', task: '合回' }], b: [{ kind: 'job', name: '后台命令', task: '导出' }] };
    await r.tick();
    delete st.waiting.a;   // 这一圈之后才做完的
    assert.equal(await keepWaits({ port }), true);
    st.gen = 'tokB'; st.waiting = {};
    assert.deepEqual(await r.tick(), ['b']);
  } finally { server.closeAllConnections?.(); await new Promise(ok => server.close(ok)); await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
  assert.equal(await keepWaits({ port }), false, '没在跑');
  const start = await readFile(new URL('../bin/start.mjs', import.meta.url), 'utf8');
  assert.match(start, /await keepWaits\(\{ port \}\);\n\s*await stop\(port\); await askChatQuit/); assert.match(start, /cmd === 'restart'\) await keepWaits/);
});

test('后台命令自己又起的 Agent 进程不另列一条；没有后台命令时照列', () => {
  const talk = id => ({ id, kind: 'talk' }), proc = (id, t) => ({ id, kind: 'agent', parent: t, talk: t, name: 'codex', task: '', phase: 'run' });
  const nodes = [talk('a'), { id: 'j1', kind: 'job', parent: 'a', talk: 'a', name: '后台命令', task: '跑测试', phase: 'run' }, proc('p11', 'a'), { id: 's9', kind: 'agent', parent: 'a', talk: 'a', name: 'Explore', task: '找', phase: 'run' }, talk('b'), proc('p12', 'b'), talk('c'), { id: 'wc', kind: 'job', parent: 'c', talk: 'c', name: '定时回来', task: '09:30 回来接着干', phase: 'wait' }, proc('p13', 'c')];
  const names = id => waitingOf(ownWaits(nodes), id).map(x => x.name || x.kind);
  assert.deepEqual([names('a'), names('b'), names('c')], [['后台命令', 'Explore'], ['codex'], ['wake', 'codex']]);
});

test('发不出去的下一圈再发，发出去的不重发；一天以前的、对话服务没起来时不管', async () => {
  const { r, st, dir } = await rig();
  try {
    st.waiting = { a: [{ kind: 'job', name: '后台命令', task: 'x' }], b: [{ kind: 'agent', name: 'Explore', task: 'y' }] };
    await r.tick();
    st.gen = 'tokB'; st.waiting = {}; st.fail.add('b');
    assert.deepEqual(await r.tick(), ['a']);
    st.fail.clear();
    assert.deepEqual(await r.tick(), ['b'], '没发出去的这圈补上');
    assert.deepEqual(await r.tick(), []);
    assert.deepEqual(st.sent.map(([id]) => id), ['a', 'b']);

    // 对话服务没起来：不动记录
    st.waiting = { c: [{ kind: 'job', name: '后台命令', task: 'z' }] };
    await r.tick();
    st.gen = '';
    assert.deepEqual(await r.tick(), []);
    // 隔了一天多才起来：不接
    st.gen = 'tokC'; st.t += 25 * 3600e3;
    assert.deepEqual(await r.tick(), []);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('英文界面：重启后、后台做完了替它说的都是英文', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'catbox-bg-en-')), sent = []; let gen = 'a', wait = { x: [{ kind: 'job', name: '后台命令', task: 'build' }] }, wakes = {}, now = 1e12;
  try {
    const r = createBgResume({ file: path.join(dir, 'w.json'), gen: async () => gen, waitingAll: async () => wait, pendingWakes: async () => wakes, lang: async () => 'en', now: () => now, send: async (id, text) => { sent.push(text); return true; } });
    await r.tick(); gen = 'b'; wait = {}; await r.tick();
    wakes = { y: { at: now } }; now += 60e3; await r.tick();
    assert.equal(sent.length, 2); assert.match(sent[0], /Background command: build/);
    for (const x of sent) assert.doesNotMatch(x, /[一-鿿]/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('resumeText：每样一行', () => {
  const t = resumeText([{ kind: 'job', name: '盯着', task: '构建日志' }, { kind: 'wake', task: '' }]);
  assert.match(t, /- 盯着：构建日志/);
  assert.match(t, /- 定好 某个时间 回来接着干/);
});

test('审核、模拟看门狗：进行中的那次如果对话停住且无后台任务满 1 分钟自动推它接着做；忙/在等/等额度/收尾/连推上限均不乱发', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'export-wd-'));
  const file = path.join(dir, 'release-tests.json');
  const st = { t: Date.parse('2026-12-18T10:00:00Z'), busy: false, waiting: false, limited: false, replies: false, sent: [] };
  const put = runs => writeFile(file, JSON.stringify({ runs }));
  const wd = createTierWatchdog({
    file, tier: { id: 'review', name: '优化', file: 'review-tests.json' },
    busy: async () => st.busy,
    waiting: async () => st.waiting,
    limited: async () => st.limited,
    replies: async () => st.replies,
    send: async (id, text) => { st.sent.push([id, text]); return true; },
    stallMs: 60e3,
    cooldownMs: 300e3,
    maxNudges: 2,
    now: () => st.t,
  });
  try {
    await put([{ at: st.t, updatedAt: st.t, chat: 'catbox.export', running: true, items: [], bugs: [], doing: ['推送档'] }]);
    // 正在忙、在等后台、等额度都不推
    st.busy = true; assert.equal(await wd.tick(), false);
    st.busy = false; st.waiting = true; assert.equal(await wd.tick(), false);
    st.waiting = false; st.limited = true; assert.equal(await wd.tick(), false);
    st.limited = false;
    // 派给别的对话的活还没回话：不算停住，等多久都不推
    st.replies = true; for (let i = 0; i < 4; i++) { assert.equal(await wd.tick(), false); st.t += 90e3; }
    st.replies = false;
    // 第一次看到停住只记时；未满 1 分钟不推
    assert.equal(await wd.tick(), false);
    st.t += 30e3; assert.equal(await wd.tick(), false);
    // 满 1 分钟：推一把
    st.t += 30e3; assert.equal(await wd.tick(), true);
    assert.equal(st.sent.length, 1);
    assert.equal(st.sent[0][0], 'catbox.export');
    assert.match(st.sent[0][1], /推送档/);
    assert.match(st.sent[0][1], /优化测试还没收尾/);
    assert.match(st.sent[0][1], /test-log\.mjs --tier review show/, '叫它按自己那一类看进度');
    // 冷却期内不连发
    st.t += 120e3; assert.equal(await wd.tick(), false);
    st.t += 120e3; assert.equal(await wd.tick(), false);
    // 冷却期过且一直停着：第 2 次推
    st.t += 120e3; assert.equal(await wd.tick(), true);
    assert.equal(st.sent.length, 2);
    // 没进展达到 maxNudges 上限：不再推
    st.t += 600e3; assert.equal(await wd.tick(), false);
    st.t += 60e3; assert.equal(await wd.tick(), false);
    assert.equal(st.sent.length, 2, '无进展不无限循环');
    // 有新进度（记了一项）后计数器重置
    await put([{ at: st.t - 1000, updatedAt: st.t, chat: 'catbox.export', running: true, items: [{ name: '甲', ok: true }], bugs: [], doing: [] }]);
    st.t += 300e3;
    assert.equal(await wd.tick(), false);
    st.t += 60e3; assert.equal(await wd.tick(), true);
    assert.equal(st.sent.length, 3, '有新进度后恢复看门');
    // finish 收尾后不再推
    await put([{ at: st.t - 2000, updatedAt: st.t, chat: 'catbox.export', items: [{ name: '甲', ok: true }], bugs: [] }]);
    st.t += 600e3; assert.equal(await wd.tick(), false);
    st.t += 60e3; assert.equal(await wd.tick(), false);
    assert.equal(st.sent.length, 3, "收尾后不再推");
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('审核、模拟看门狗：用户说了停止条件的，推它接着做时带上原话，叫它先查到没到', () => {
  const t = tierWatchdogText({ stopWhen: '额度剩一成', doing: ['新装'] }, { id: 'tester', name: '模拟', file: 'release-tests.json' });
  assert.match(t, /停止条件：额度剩一成/);
  assert.match(t, /先查到没到/);
  assert.doesNotMatch(tierWatchdogText({ doing: [] }), /停止条件/, '没说就不提');
});

test('后台任务完成但 agy acp 未自动续跑：满宽限期且空闲时自动发一句唤醒，同一完成事件不重发、忙时不打扰', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'bg-wake-'));
  const st = { t: Date.parse('2026-12-24T18:48:39Z'), wakes: {}, busy: new Set(), sent: [] };
  const r = createBgResume({
    file: path.join(dir, 'bg-waiting.json'),
    gen: async () => genOf('tokA'),
    waitingAll: async () => ({}),
    pendingWakes: async () => st.wakes,
    busy: async id => st.busy.has(id),
    send: async (id, text) => { st.sent.push([id, text]); return true; },
    wakeGraceMs: 15e3,
    now: () => st.t,
  });
  try {
    const doneAt = st.t;
    st.wakes = { catbox: { at: doneAt } };
    // 刚完成未满 15 秒宽限期：不催
    st.t += 10e3;
    assert.deepEqual(await r.tick(), []);
    // 满 15 秒但对话正在忙：不打扰
    st.t += 10e3;
    st.busy.add('catbox');
    assert.deepEqual(await r.tick(), []);
    // 空闲且满宽限期：自动唤醒
    st.busy.delete('catbox');
    assert.deepEqual(await r.tick(), ['catbox']);
    assert.equal(st.sent.length, 1);
    assert.match(st.sent[0][1], /后台任务已完成/);
    // 同一条完成事件绝不重发
    st.t += 60e3;
    assert.deepEqual(await r.tick(), []);
    assert.equal(st.sent.length, 1);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('pendingWakes：发送后立即落盘防 waitingAll 抛错导致重发，且同轮已发 resumeText 的不再重复唤醒', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'bg-wake-persist-'));
  const st = { t: Date.parse('2026-12-24T19:00:00Z'), gen: 'tokA', throwWaiting: false, wakes: {}, sent: [] };
  const r = createBgResume({
    file: path.join(dir, 'bg-waiting.json'),
    gen: async () => genOf(st.gen),
    waitingAll: async () => { if (st.throwWaiting) throw new Error('boom'); return {}; },
    pendingWakes: async () => st.wakes,
    busy: async () => false,
    send: async (id, text) => { st.sent.push([id, text]); return true; },
    wakeGraceMs: 15e3,
    now: () => st.t,
  });
  try {
    const doneAt = st.t - 20e3;
    st.wakes = { catbox: { at: doneAt } };
    st.throwWaiting = true;
    await assert.rejects(r.tick(), /boom/);
    assert.equal(st.sent.length, 1, '已发出一次唤醒');
    // 即使上次 waitingAll 抛错，wakes[catbox] 已立刻落盘，下一圈绝不重复发
    st.throwWaiting = false;
    assert.deepEqual(await r.tick(), []);
    assert.equal(st.sent.length, 1);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
