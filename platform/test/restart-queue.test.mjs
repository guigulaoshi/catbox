// 对话服务停的时候正在干活、还排着几件：重新打开后先接着做手头这件，排着的照样一条一轮，各自的回话认得清；意外停了（没来得及收尾）也接得上
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { CRASH_NOTE, createAgentHost } from '../lib/agent/host.mjs';
import { createRelay } from '../core/relay.mjs';
import { resumeText } from '../core/bg-resume.mjs';
import { goOnText, isGoOn, LIMIT_BACK, LIMIT_TRY, limitMoved, switchedTo, WAKE } from '../lib/agent/go-on.mjs';
import { RESTARTED } from '../lib/start-plan.mjs';
import { createSession } from '../lib/agent/session.mjs';
import { turnReply } from '../lib/agent/turn-reply.mjs';

const until = async (ok, what, ms = 5000) => { for (const end = Date.now() + ms; !ok();) { if (Date.now() > end) assert.fail(`等不到：${what}`); await new Promise(r => setImmediate(r)); } };
// 到下一毫秒：前后两轮的时刻分得开
const nextMs = async () => { for (const t = Date.now(); Date.now() === t;) await new Promise(r => setImmediate(r)); };
async function rig(t, kind = 'claude') {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-rq-')), sent = []; let emit = null; const hosts = [];
  const gates = [];
  t.after(async () => { for (const go of gates) go(); for (const h of hosts) { h.closeAll(); await h.flush(); } await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); });
  const drivers = { claude: (o, e) => { emit = e; return { kind, id: () => 'n1', async start() { me.starts++; if (me.gate) await me.gate; if (me.fail) throw new Error('起不来'); }, async history() { return []; }, answer: () => false, interrupt() {}, close() {}, send(x) { sent.push(x.split('【用户这次说的】\n').pop()); e({ t: 'turn', phase: 'run' }); } }; } };
  const host = () => { const h = createAgentHost({ runtimeDir: path.join(top, 'run'), archiveDir: path.join(top, 'archive'), drivers, version: () => '' }); hosts.push(h); return h; };
  const say = async text => { await nextMs(); emit({ t: 'ai', text, key: text }); emit({ t: 'turn', phase: 'done' }); await nextMs(); };
  const me = { top, host, sent, say, starts: 0, fail: false, gate: null, gates, emit: e => emit(e), where: { cwd: top, spec: { agent: 'claude', resume: 'n1', tune: {} } } };
  return me;
}

test('重启前排着两件派活、用户还插了一句：先接着做（带上插的话），再一条一轮；每件的回话各是各的', async t => {
  const r = await rig(t), h = r.host(), s = await h.open('a', r.where);
  s.send('【跨对话消息 #1】一', { by: 'platform' });
  s.send('【跨对话消息 #2】二', { by: 'platform' });
  s.send('【跨对话消息 #3】三', { by: 'platform' });
  s.send('用中文');
  r.emit({ t: 'ai', text: '一做到一半', key: 'x' });
  h.shutdown(); await h.flush();
  r.sent.length = 0;
  const h2 = r.host();
  assert.deepEqual(h2.pendingInterrupted(), ['a']);
  const s2 = await h2.open('a', r.where), items = () => s2.snapshot().items, got = n => turnReply(items(), `【跨对话消息 #${n}】`);
  await until(() => r.sent.length === 1, '接着做');
  assert.deepEqual(r.sent, ['接着做。\n\n用中文']);
  assert.deepEqual([got(1).ended, got(2).queued, got(3).queued], [false, true, true]);
  await r.say('一做完了'); await until(() => r.sent.length === 2, '轮到二');
  await r.say('二做完了'); await until(() => r.sent.length === 3, '轮到三');
  await r.say('三做完了');
  assert.deepEqual(r.sent.slice(1), ['【跨对话消息 #2】二', '【跨对话消息 #3】三']);
  assert.deepEqual([1, 2, 3].map(n => [got(n).ended, got(n).reply]), [[true, '一做完了'], [true, '二做完了'], [true, '三做完了']]);
  assert.equal(items().filter(x => x.k === 'me' && x.text.includes('#2')).length, 1, '不重复画');
});

test('对话服务意外停了：下次起来知道断在哪、接着做；接着做时又断了只说一声，不来回崩', async t => {
  const r = await rig(t);
  let h = r.host(), s = await h.open('a', r.where);
  s.send('长任务'); s.send('【跨对话消息 #9】九', { by: 'platform' }); await until(() => h.busy(), '在干');
  await until(() => { const x = r.host(); x.recoverCrash(); return x.pendingInterrupted().length === 1; }, '记下了正在干活');
  r.sent.length = 0;   // 没走 shutdown 就没了
  await h.flush(); h = r.host(); s = await h.open('a', r.where);
  await until(() => r.sent.length === 1, '接着做');
  assert.equal(r.sent[0], '接着做。');
  assert.ok(s.snapshot().items.some(x => x.text === CRASH_NOTE));
  assert.equal(turnReply(s.snapshot().items, '【跨对话消息 #9】').queued, true, '排着的还排着，不丢');
  const cut = () => { try { return JSON.parse(readFileSync(path.join(r.top, 'run', 'interrupted.json'), 'utf8')).a; } catch { return null; } };
  await until(() => { r.host().recoverCrash(); return cut(); }, '又断了');
  assert.match(cut().text, /又意外停了/); assert.equal(cut().go, '', '不再自己接着做');
  // 再打开：不自己接着做，手头的和排着的都写明没做，等结果的不干等
  r.sent.length = 0; s = await r.host().open('a', r.where);
  assert.deepEqual([r.sent, s.phase], [[], 'idle']);
  const nine = turnReply(s.snapshot().items, '【跨对话消息 #9】'); assert.deepEqual([nine.ended, nine.broke], [true, 'error']);
  assert.ok(s.snapshot().items.find(x => x.text.startsWith('【跨对话消息 #9】')).unsent);
});

test('正停在提问上时重启：重新打开后接着做，那张卡片不再等回答；无痕对话同样接得上', async t => {
  for (const secret of [false, true]) {
    const r = await rig(t), where = { ...r.where, secret }, h = r.host(), s = await h.open('a', where);
    s.send('删旧文件'); r.emit({ t: 'ask', ask: { id: 'q1', kind: 'question', title: '删哪些？', options: [{ id: 'a', label: '全部' }] } });
    assert.equal(s.phase, 'ask');
    s.send('【跨对话消息 #5】五', { by: 'platform' });
    h.shutdown(); await h.flush(); r.sent.length = 0;
    const s2 = await r.host().open('a', where);
    await until(() => r.sent.length === 1, '接着做');
    assert.equal(r.sent[0], '接着做。');
    assert.equal(s2.phase, 'run', '不停在旧卡片上');
    assert.ok(s2.snapshot().items.filter(x => x.k === 'ask').every(x => x.done));
    await r.say('重新问过了'); await until(() => r.sent.length === 2, '轮到排着的'); assert.equal(r.sent[1], '【跨对话消息 #5】五');
  }
});

test('重启后「接着做」不把转派的跳数归零', async t => {
  const r = await rig(t), items = [{ k: 'me', by: 'platform', text: '【跨对话消息 #ab 来自「甲」（id: a）】（第 3 跳）\n干活', at: 1 }, { k: 'me', by: 'platform', text: '接着做。', at: 2 }];
  const ok = j => ({ ok: true, status: 200, json: async () => j }), nodes = ['b', 'c'].map(id => ({ id, name: id, dir: r.top }));
  const chat = { ensure: async () => ({ ok: true, kind: 'chat' }), term: async api => (api === 'sessions' ? ok({ sessions: [{ id: 'b', phase: 'run' }] }) : ok({ items })) };
  const relay = createRelay({ home: r.top, tree: { nodes: async () => nodes, find: async id => nodes.find(n => n.id === id) }, talks: { all: async () => ({}) }, chat, notify: () => {}, pollMs: 5 });
  try { await assert.rejects(() => relay.send({ from: 'b', to: 'c', text: '再派' }), /超过最大跳数/); } finally { relay.stopAll(); }
});

test('意外停了：用户排着的那句也接得上；手头那件的回话不串到排着的上面', async t => {
  const r = await rig(t, 'acp'), h = r.host(), s = await h.open('a', r.where), mark = n => `【跨对话消息 #${n}】`;
  s.send(`${mark(1)}一`, { by: 'platform' }); s.send('用户补的'); s.send(`${mark(9)}九`, { by: 'platform' });
  r.emit({ t: 'ai', text: '一做到一半', key: 'k' });
  await until(() => { try { return JSON.parse(readFileSync(path.join(r.top, 'run', 'running.json'), 'utf8')).a.rest.length === 2; } catch { return false; } }, '排着的跟着存了');
  await h.flush(); r.sent.length = 0;
  const h2 = r.host(); h2.recoverCrash(); const s2 = await h2.open('a', r.where), got = n => turnReply(s2.snapshot().items, mark(n));
  await until(() => r.sent.length === 1, '接着做'); assert.equal(r.sent[0], '接着做。\n\n用户补的');
  await r.say('一做完了'); await until(() => r.sent.length === 2, '轮到九'); await r.say('九做完了');
  assert.deepEqual([got(1).reply, got(1).ended, got(9).reply], ['一做完了', true, '九做完了']);
});

test('Agent 自己退出、停不下来被收掉：排着的不丢，重新打开接着送；手头那件记成没做完', async t => {
  for (const how of ['exit', 'reopen']) {
    const r = await rig(t, 'acp'), h = r.host(), s = await h.open('a', r.where), nine = '【跨对话消息 #9】九';
    s.send('手头的'); s.send(nine, { by: 'platform' }); r.sent.length = 0;
    if (how === 'exit') r.emit({ t: 'exit', error: '崩了' }); else s.restart();
    await until(() => r.sent.length === 1, `${how}：接着送`);
    assert.equal(r.sent[0], nine); await r.say('九做完了');
    const items = h.get('a').snapshot().items; assert.equal(turnReply(items, '【跨对话消息 #9】').reply, '九做完了');
    assert.equal(items.find(x => x.text === '手头的').broke, how === 'exit' ? 'error' : 'stop');
    assert.equal(items.filter(x => x.text === nine).length, 1);
  }
});

test('平台收掉的、清空过的：下次起来不自己「接着做」；没起成的留着，下回打开再接', async t => {
  const r = await rig(t), h = r.host(), s = await h.open('a', r.where);
  s.send('长任务'); await until(() => existsSync(path.join(r.top, 'run', 'running.json')), '记下在干');
  h.close('a', { clear: true }); await h.flush();
  let h2 = r.host(); h2.recoverCrash(); assert.deepEqual(h2.pendingInterrupted(), []);
  // 打断以后、打开之前清空过
  const s2 = await h2.open('a', r.where); s2.send('再来'); h2.shutdown(); await h2.flush(); r.sent.length = 0;
  h2 = r.host(); const s3 = await h2.open('a', { ...r.where, spec: { ...r.where.spec, clearedAt: Date.now() + 1 } }); assert.deepEqual([r.sent, s3.phase], [[], 'idle']);
  s3.send('又一件'); h2.shutdown(); await h2.flush(); r.sent.length = 0; r.fail = true;
  h2 = r.host(); await assert.rejects(h2.open('a', r.where)); assert.deepEqual(h2.pendingInterrupted(), ['a']);
  r.fail = false; await h2.open('a', r.where); await until(() => r.sent.length === 1, '接着做'); assert.equal(r.sent[0], '接着做。');
});

test('换 Agent 后待命的那段，重启留下的话照样送', async t => {
  const r = await rig(t), h = r.host(), s = await h.open('a', r.where);
  s.send('干活'); s.send('【跨对话消息 #2】二', { by: 'platform' });
  h.shutdown(); await h.flush(); r.sent.length = 0;
  const h2 = r.host(); await h2.open('a', r.where, { lazy: true }); await until(() => r.sent.length === 1, '送了');
});

test('额度恢复、换了模型、后台的活停了：平台替它说的都不把跳数归零；用户自己说的从头数', () => {
  for (const x of [LIMIT_BACK, LIMIT_TRY, WAKE, switchedTo('某模型 · 高'), limitMoved('甲 大号', '乙 小号'), limitMoved('', '乙 小号'), resumeText([{ kind: 'job', name: 'x', task: 'y' }]), '接着做。']) assert.ok(isGoOn(x), x);
  for (const x of [...[LIMIT_BACK, LIMIT_TRY, WAKE, RESTARTED, '接着做。'].map(x => goOnText(x, true)), switchedTo('Some 5.5 (high effort)', true), limitMoved('A Big', 'B 1.5', true), limitMoved('', 'B', true), resumeText([{ kind: 'job', name: '后台命令', task: 'y' }, { kind: 'wake', task: '09:30' }], true)]) { assert.ok(isGoOn(x), x); assert.doesNotMatch(x, /[一-鿿]/); }
  for (const x of ['每天看一遍', 'Continue the work that was interrupted. And more', 'Switched to dark mode',  '接着做。再加一条', '【跨对话消息 #1 来自「甲」（id: a）】（第 3 跳）\n干活']) assert.ok(!isGoOn(x), x);
});

test('同一毫秒说的几句，时刻不重样：重启后靠它认是哪一句', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const s = createSession({ id: 'x', agent: 'claude', log: () => {}, options: {}, drivers: { claude: () => ({ kind: 'acp', id: () => 'n', async start() {}, async history() { return []; }, answer: () => false, interrupt() {}, close() {}, send() {} }) } });
  await s.start(); for (const x of ['一', '一', '二']) s.send(x);
  const at = s.snapshot().items.filter(x => x.k === 'me').map(x => x.at); assert.equal(new Set(at).size, 3); s.close();
});

// 打开卡在半路：gate 放行才起好
const slow = r => { let go; r.gate = new Promise(ok => { go = ok; }); r.gates.push(go); return () => { r.gate = null; go(); }; };

test('接着做的那段还在打开时说了话、又断了：要接着做的、排着的、刚说的都不丢', async t => {
  const r = await rig(t, 'acp'), h = r.host(), s = await h.open('a', r.where), nine = '【跨对话消息 #9】九';
  s.send('长任务'); s.send(nine, { by: 'platform' }); h.shutdown(); await h.flush(); r.sent.length = 0;
  slow(r); const h2 = r.host(), s2 = await h2.open('a', r.where, { background: true });
  s2.send('补一句'); await h2.flush();
  const h3 = r.host(); h3.recoverCrash(); assert.deepEqual(h3.pendingInterrupted(), ['a']);
  r.gate = null; r.sent.length = 0; const s3 = await h3.open('a', r.where); await until(() => r.sent.length > 0, '接着做');
  assert.match(r.sent[0], /^接着做。/); assert.match(r.sent[0], /补一句/); assert.ok(turnReply(s3.snapshot().items, nine).queued);
});

test('只有排着的、没有在做的：打开到一半又断了，不凭空冒出「接着做」', async t => {
  const r = await rig(t, 'acp'), h = r.host(), s = await h.open('a', r.where), nine = '【跨对话消息 #9】九';
  s.send('手头的'); s.send(nine, { by: 'platform' }); r.sent.length = 0;
  slow(r); r.emit({ t: 'exit', error: '崩了' }); await until(() => h.get('a') !== s, '在重新打开');
  const h2 = r.host(); h2.recoverCrash(); r.gate = null; r.sent.length = 0;
  await h2.open('a', r.where); await until(() => r.sent.length > 0, '送了'); assert.equal(r.sent[0], nine);
});

test('Agent 退出后正要重新打开，这一段被归档、清空收掉了：不再开起来', async t => {
  const r = await rig(t, 'acp'), h = r.host(), s = await h.open('a', r.where);
  s.send('手头的'); s.send('【跨对话消息 #9】九', { by: 'platform' }); r.sent.length = 0;
  r.emit({ t: 'exit', error: '崩了' }); h.close('a', { clear: true });
  await h.flush(); for (let i = 0; i < 50; i++) await new Promise(ok => setImmediate(ok));
  assert.deepEqual([h.list(), r.sent], [[], []]);
});

test('连着断两次的也要打开一回：等结果的马上知道没做完；这回没起成，下回还标', async t => {
  const r = await rig(t, 'acp'); let h = r.host(), s = await h.open('a', r.where); const nine = '【跨对话消息 #9】九';
  s.send('长任务'); s.send(nine, { by: 'platform' });
  const run = () => { try { return JSON.parse(readFileSync(path.join(r.top, 'run', 'running.json'), 'utf8')).a; } catch { return null; } };
  await until(() => run()?.rest?.length === 1, '记下了'); await h.flush();
  h = r.host(); h.recoverCrash(); await h.open('a', r.where); await until(() => run()?.again && run().rest.length === 1, '接着做时也记着');
  const h3 = r.host(); h3.recoverCrash(); assert.deepEqual(h3.pendingInterrupted(), ['a']);
  r.fail = true; await assert.rejects(h3.open('a', r.where)); assert.deepEqual(h3.pendingInterrupted(), ['a']); r.fail = false; r.sent.length = 0;
  s = await h3.open('a', r.where); assert.equal(turnReply(s.snapshot().items, nine).broke, 'error'); assert.deepEqual([r.sent, s.phase, h3.pendingInterrupted()], [[], 'idle', []]);
});

test('接着做的那段打开时又派来一件、没起成：下回打开各是各的一轮', async t => {
  const r = await rig(t, 'acp'), h = r.host(), s = await h.open('a', r.where), two = '【跨对话消息 #2】二';
  s.send('长任务'); h.shutdown(); await h.flush(); r.sent.length = 0;
  const up = slow(r), h2 = r.host(), s2 = await h2.open('a', r.where, { background: true });
  s2.send(two, { by: 'platform' }); r.fail = true; up(); await until(() => h2.get('a') !== s2, '没起成'); await h2.flush(); r.fail = false;
  const s3 = await h2.open('a', r.where); await until(() => r.sent.length === 1, '接着做'); await r.say('长任务做完');
  await until(() => r.sent.length === 2, '轮到二'); assert.deepEqual(r.sent, ['接着做。', two]); await r.say('二做完'); assert.equal(turnReply(s3.snapshot().items, two).reply, '二做完');
});

// 一件派活已经在排、上一轮刚完，用户这时插一句（Claude 直接交给命令行）：排着的派活和插的话在两个清单里，谁也不含谁
for (const how of ['shutdown', 'exit']) test(`排着的派活和用户插的话并存时${how === 'exit' ? ' Agent 退出' : '重启'}：两样都不丢，派活仍单独一轮`, async t => {
  const r = await rig(t), h = r.host(), s = await h.open('a', r.where), mark = n => `【跨对话消息 #${n}】`;
  s.send('手头的'); s.send(`${mark(1)}一`, { by: 'platform' }); s.send(`${mark(2)}二`, { by: 'platform' });
  await r.say('手头的做完了'); await until(() => r.sent.at(-1) === `${mark(1)}一`, '轮到一');
  s.send('用中文'); assert.deepEqual(s.queued(), [`${mark(2)}二`, '用中文']);
  r.sent.length = 0;
  let live = h;
  if (how === 'exit') r.emit({ t: 'exit', error: '崩了' });
  else { h.shutdown(); await h.flush(); r.sent.length = 0; live = r.host(); await live.open('a', r.where); }
  await until(() => r.sent.length >= 1, '接着送');
  const got = n => turnReply(live.get('a').snapshot().items, mark(n));
  for (let i = 0; i < 4 && !r.sent.includes(`${mark(2)}二`); i++) { assert.ok(!got(2).ended, '二还没轮到，不算做完'); const n = r.sent.length; await r.say(`第 ${i} 轮`); await until(() => r.sent.length > n, '下一轮'); }
  assert.ok(r.sent.includes(`${mark(2)}二`), JSON.stringify(r.sent)); assert.ok(r.sent.some(x => x.includes('用中文')));
  await r.say('二做完了'); assert.equal(got(2).reply, '二做完了');
});

test('起不来时刚说的话留着：叫醒待命的、普通打开的都一样，下回打开就送，不自己反复开', async t => {
  for (const how of ['wake', 'open']) {
    const r = await rig(t), h = r.host(), two = '【跨对话消息 #2】二'; let s;
    if (how === 'wake') { s = await h.open('a', r.where, { lazy: true }); r.fail = true; s.send(two, { by: 'platform' }); await until(() => s.phase === 'gone', '起不来'); }
    else { const up = slow(r); s = await h.open('a', r.where, { background: true }); s.send(two, { by: 'platform' }); r.fail = true; up(); await until(() => h.get('a') !== s, '没起成'); }
    await h.flush(); for (let i = 0; i < 50; i++) await new Promise(ok => setImmediate(ok));
    assert.deepEqual([r.sent, h.pendingInterrupted()], [[], ['a']], how);
    assert.equal(r.starts, 1, `${how}：起不来只试一次`);
    r.fail = false; const s2 = await h.open('a', r.where); await until(() => r.sent.length === 1, `${how}：下回打开就送`);
    assert.equal(r.sent[0], two); await r.say('二做完了');
    assert.equal(turnReply(s2.snapshot().items, '【跨对话消息 #2】').reply, '二做完了'); assert.equal(s2.snapshot().items.filter(x => x.text === two).length, 1);
  }
});
