// ACP 驱动（Antigravity、Goose 等走它）：用假的 ACP 进程测新开、接上一段（重放历史）、接不上就新开、发话、自动放行权限、换模型
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ACP_BG_DEFAULTS, createAcpDriver, parseAcpReset } from '../lib/agent/drivers/acp.mjs';
import { once } from '../lib/agent/acp-once.mjs';
import { createCodexDriver } from '../lib/agent/drivers/codex.mjs';
import { fakeCommand } from './_fake.mjs';
import { until } from './_until.mjs';

const fake = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'fake-acp.mjs');

async function drive(opts) {
  const dir = await mkdtemp(path.join(tmpdir(), 'acp-')), logFile = path.join(dir, 'calls.jsonl'), evs = [], held = [];
  const d = createAcpDriver({ cwd: dir, bin: process.execPath, args: [fake], env: { ...process.env, FAKE_ACP_LOG: logFile }, ...opts(dir) }, e => { evs.push(e); if (e.t === 'alive') held.push(d.steps().length); });
  const calls = async () => (await readFile(logFile, 'utf8').catch(() => '')).trim().split('\n').filter(Boolean).map(l => JSON.parse(l));
  return { d, evs, held, calls, dir, done: async () => { d.close(); await rm(dir, { recursive: true, force: true }); } };
}

test('ACP：没有旧的就新开一段、报编号；发话时带上上下文、自动放行权限、收到回答', async () => {
  const t = await drive(() => ({ model: 'gemini-x', effort: 'high', notes: '【上下文】' }));
  try {
    await t.d.start();
    assert.equal(t.d.id(), 'new-1');
    assert.ok(t.evs.some(e => e.t === 'id' && e.id === 'new-1'));
    t.d.send('你好');
    await until(() => t.evs.some(e => e.t === 'turn' && e.phase === 'done'));
    assert.equal(t.evs.filter(e => e.t === 'ai').map(e => e.text).join(''), '好的，做完了');
    assert.deepEqual(t.evs.filter(e => e.t === 'tool').map(e => e.label), ['读文件', '写文件']);
    const calls = await t.calls();
    assert.equal(calls.find(c => c.method === 'session/set_model').params.modelId, 'gemini-x-high', '模型名拼档位');
    assert.equal(calls.find(c => c.method === 'session/prompt').params.prompt[0].text, '【上下文】\n\n你好', '第一句前面带上上下文');
    t.d.send('再来');
    await until(() => t.evs.filter(e => e.t === 'turn' && e.phase === 'done').length === 2);
    assert.equal((await t.calls()).filter(c => c.method === 'session/prompt')[1].params.prompt[0].text, '再来', '只带一次');
  } finally { await t.done(); }
});

test('ACP：接上一段时把历史重放成条目；last 按目录找最近那段', async () => {
  const t = await drive(() => ({ last: true }));
  try {
    await t.d.start();
    assert.equal(t.d.id(), 'old-1', '按目录（网址编码的也认）找到的');
    assert.deepEqual(await t.d.history(), [{ k: 'me', text: '以前问的' }, { k: 'ai', text: '以前答的' }]);
    assert.equal(t.evs.filter(e => e.t === 'ai').length, 0, '重放的不当成新回答发出去');
  } finally { await t.done(); }
});

test('ACP：要接的那段找不到了：告诉一声、新开一段', async () => {
  const t = await drive(() => ({ resume: 'gone-1', notes: '【规则说明】' }));
  try {
    await t.d.start();
    assert.ok(t.evs.some(e => e.t === 'fresh' && /gone-1/.test(e.text)));
    assert.equal(t.d.id(), 'new-1');
    assert.deepEqual(await t.d.history(), []);
    // session/load 失败回退 session/new：新会话首句仍应带平台说明 notes
    t.d.send('回退后第一句');
    await until(() => t.evs.some(e => e.t === 'turn' && e.phase === 'done'));
    assert.equal((await t.calls()).find(c => c.method === 'session/prompt').params.prompt[0].text, '【规则说明】\n\n回退后第一句', '回退 session/new 后首句应带 notes');
  } finally { await t.done(); }
});

test('ACP：session/load 成功接回旧会话后不再重复注入平台说明 notes（Issue #29）', async () => {
  const t = await drive(() => ({ resume: 'old-1', notes: '【平台说明：不要重复注入】' }));
  try {
    await t.d.start();
    assert.equal(t.d.id(), 'old-1');
    t.d.send('继续干活');
    await until(() => t.evs.some(e => e.t === 'turn' && e.phase === 'done'));
    assert.equal((await t.calls()).find(c => c.method === 'session/prompt').params.prompt[0].text, '继续干活', 'session/load 接回旧会话不应重复拼入 notes');
  } finally { await t.done(); }
});

test('ACP：session/load 返回后迟到的历史重放一律吸收，即使紧接着立刻发话（如重启自动「接着做。」）也不会一条条刷成实时消息', async () => {
  const t = await drive(() => ({ resume: 'late-1', loadDrainMs: 500 }));
  try {
    await t.d.start();
    // start() 返回时迟到的重放已经到齐、记进了历史：拿这个当「该来的都来过了」，不靠再等一会
    assert.ok((await t.d.history()).some(h => /昨天的旧回答/.test(h.text || '')), '迟到的重放在 start() 里就收进历史');
    const leaked = t.evs.filter(e => e.t === 'me' || e.t === 'ai' || e.t === 'tool');
    assert.deepEqual(leaked, [], '没发 session/prompt 时迟到的 session/update 绝不能发成实时条目');
  } finally { await t.done(); }

  const t2 = await drive(() => ({ resume: 'late-1', loadDrainMs: 500 }));
  try {
    await t2.d.start();
    // 模拟重启恢复：start() 刚结束立刻 send('接着做。')，迟到的旧历史重放必须在 start() 内已排干，不能漏进本轮实时输出
    t2.d.send('接着做。');
    await until(() => t2.evs.some(e => e.t === 'turn' && e.phase === 'done'));
    const aiText = t2.evs.filter(e => e.t === 'ai').map(e => e.text).join('');
    const tools = t2.evs.filter(e => e.t === 'tool').map(e => e.label);
    assert.equal(aiText, '本轮新回复', '只包含本轮新回复，不混入昨天的旧回答');
    assert.deepEqual(tools, ['本轮工具'], '只包含本轮新工具，不混入昨天的旧工具');
  } finally { await t2.done(); }
});

test('ACP：思考和工具进度通知在干活时发出 alive 防误判卡住；额度用尽解析恢复时间并标 kind=limit', async () => {
  const t = await drive(() => ({}));
  try {
    await t.d.start();
    t.d.send('思考一下');
    await until(() => t.evs.some(e => e.t === 'turn' && e.phase === 'done'));
    assert.ok(t.evs.filter(e => e.t === 'alive').length >= 2, 'agent_thought_chunk 和 tool_call_update 都发了 alive');
    assert.equal(t.held.at(-1), 1, '没完的工具算手头没完的步');
    assert.deepEqual(t.d.steps(), [], '这一轮完了就清空');

    t.evs.length = 0;
    t.d.send('TRIGGER_LIMIT_ISO');
    await until(() => t.evs.some(e => e.t === 'turn' && e.phase === 'error'));
    const lim1 = t.evs.find(e => e.t === 'limit');
    const err1 = t.evs.find(e => e.t === 'turn' && e.phase === 'error');
    assert.equal(lim1?.resetAt, Date.parse('2099-01-01T12:00:00Z'));
    assert.equal(err1?.kind, 'limit');

    t.evs.length = 0;
    const before = Date.now();
    t.d.send('TRIGGER_LIMIT_REL');
    await until(() => t.evs.some(e => e.t === 'turn' && e.phase === 'error'));
    const lim2 = t.evs.find(e => e.t === 'limit');
    const err2 = t.evs.find(e => e.t === 'turn' && e.phase === 'error');
    assert.ok(lim2 && lim2.resetAt >= before + 920e3 && lim2.resetAt <= before + 940e3, '解析相对时间 15m30s');
    assert.equal(err2?.kind, 'limit');

    assert.equal(parseAcpReset('quotaResetDelay: "1h2m3s"', 1000), 1000 + 3723e3);
    // 前面先出现一处不带数字的「in」，不能把后面真说的时长挡掉
    assert.equal(parseAcpReset('Quota exceeded in this project, try again in 30s', 1000), 1000 + 30e3);
    // 恢复时间写成 Unix 秒、毫秒，或「将在 YYYY-MM-DD HH:mm:ss UTC+8 重置」
    assert.equal(parseAcpReset('{"statusCode":429,"resetAt":1797790410}', 1000), 1797790410000);
    assert.equal(parseAcpReset('"reset_at": 1797790410000', 1000), 1797790410000);
    assert.equal(parseAcpReset('429 您的使用量已超出频率限制，将在 2026-12-21 02:13:30 UTC+8 重置', 1000), Date.parse('2026-12-20T18:13:30Z'));
    assert.equal(parseAcpReset('resets at 2026-12-21 2:13 GMT-07:00', 1000), Date.parse('2026-12-21T09:13:00Z'));
    assert.equal(parseAcpReset('429 额度已用尽，请购买加量包', 1000), 0, '没说几点恢复');
  } finally { await t.done(); }
});

test('ACP：后台任务完成后自主唤醒（无新 session/prompt）能自动标 run、吐出工具和回复，说完再回到 done', async () => {
  assert.ok(ACP_BG_DEFAULTS.bgThinkMs >= 60000, '自主唤醒思考期默认等待至少 60 秒，避免思考中途误判结束被热重载强杀');
  assert.ok(ACP_BG_DEFAULTS.bgToolMs >= 180000, '自主唤醒工具执行期默认等待至少 3 分钟');
  const t = await drive(() => ({ bgQuietMs: 80, bgThinkMs: 300, bgToolMs: 500 }));
  try {
    await t.d.start();
    t.d.send('TRIGGER_BG_WAKE');
    // 第一轮（启动后台任务）先正常结束
    await until(() => t.evs.filter(e => e.t === 'turn' && e.phase === 'done').length === 1);
    // 后台任务完成后自主唤醒：应该发出第二轮 run → tool + ai → 第二轮 done
    await until(() => t.evs.filter(e => e.t === 'turn' && e.phase === 'done').length === 2, '自主唤醒那一轮也收尾');
    const turns = t.evs.filter(e => e.t === 'turn').map(e => e.phase);
    assert.deepEqual(turns, ['run', 'done', 'run', 'done'], '自主唤醒前后都要正确切到 run 和 done');
    assert.ok(t.evs.some(e => e.t === 'tool' && e.label === '收尾命令'), '自主唤醒期间的工具不能被丢弃');
    assert.ok(t.evs.some(e => e.t === 'ai' && e.text === '后台全部跑完了'), '自主唤醒期间的回复不能被丢弃');
  } finally { await t.done(); }
});

test('Codex：干活期间的推理/命令输出增量通知发出 alive，避免长步骤误判卡住', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'codex-alive-'));
  const fakeBin = path.join(dir, 'fake-codex.mjs');
  await writeFile(fakeBin, `
    import readline from 'node:readline';
    const send = m => process.stdout.write(JSON.stringify(m) + '\\n');
    readline.createInterface({ input: process.stdin }).on('line', line => {
      const m = JSON.parse(line);
      if (m.method === 'initialize') return send({ id: m.id, result: {} });
      if (m.method === 'thread/start') return send({ id: m.id, result: { thread: { id: 'th-1', turns: [] } } });
      if (m.method === 'turn/start') {
        send({ id: m.id, result: { turn: { id: 'turn-1' } } });
        send({ method: 'turn/started', params: { threadId: 'th-1', turn: { id: 'turn-1' } } });
        send({ method: 'item/reasoning/delta', params: { threadId: 'th-1', delta: 'thinking' } });
        send({ method: 'item/commandExecution/outputDelta', params: { threadId: 'th-1', delta: 'running...' } });
        send({ method: 'turn/completed', params: { threadId: 'th-1', turn: { id: 'turn-1' } } });
      }
    });
  `, 'utf8');
  const evs = [];
  // 直接通过假可执行包装测试（codex 驱动固定传 ['app-server', ...]）
  const wrap = await fakeCommand(dir, 'codex-wrap', `require(${JSON.stringify(fakeBin)});`);
  const d2 = createCodexDriver({ cwd: dir, bin: wrap }, e => evs.push(e));
  try {
    await d2.start();
    d2.send('跑一下');
    await until(() => evs.some(e => e.t === 'turn' && e.phase === 'done'));
    assert.ok(evs.filter(e => e.t === 'alive').length >= 2, '推理与命令输出增量都发了 alive');
  } finally {
    d2.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('ACP：要接的旧会话绑定在旧目录（项目搬家/改名）时，不强行 session/load，直接新开一段并报新编号', async () => {
  const t = await drive(() => ({ resume: 'other' }));
  try {
    await t.d.start();
    assert.equal(t.d.id(), 'new-1', '换成新开的会话编号');
    assert.ok(t.evs.some(e => e.t === 'fresh' && /旧目录/.test(e.text)), '发出 fresh 事件说明绑定在旧目录');
    assert.ok(t.evs.some(e => e.t === 'id' && e.id === 'new-1'), '报出新会话编号给宿主更新');
    const calls = await t.calls();
    assert.equal(calls.some(c => c.method === 'session/load'), false, '不调 session/load 复用绑定了旧目录的会话');
    assert.equal(calls.some(c => c.method === 'session/new'), true, '走 session/new 在当前新目录开新会话');
  } finally { await t.done(); }
});

test('ACP：挂后台任务后 session/prompt 迟迟不返回时，静默 promptSettleMs 后自动结算 done，后续追发消息畅通不卡死', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'acp-settle-'));
  const fakeBin = path.join(dir, 'fake-acp-hang.mjs');
  await writeFile(fakeBin, `
    import readline from 'node:readline';
    const send = m => process.stdout.write(JSON.stringify(m) + '\\n');
    let firstId = null;
    readline.createInterface({ input: process.stdin }).on('line', line => {
      const m = JSON.parse(line);
      if (m.method === 'initialize') return send({ id: m.id, result: {} });
      if (m.method === 'session/new') return send({ id: m.id, result: { sessionId: 'hang-1' } });
      if (m.method === 'session/prompt') {
        const text = m.params?.prompt?.[0]?.text || '';
        if (text === '第一句') {
          firstId = m.id;
          // 模拟挂起后台命令后吐出回复，但 session/prompt 故意不返回 response
          send({ method: 'session/update', params: { sessionId: 'hang-1', update: { sessionUpdate: 'tool_call', toolCallId: 'tc-1', title: 'run_command' } } });
          send({ method: 'session/update', params: { sessionId: 'hang-1', update: { sessionUpdate: 'tool_call_update', toolCallId: 'tc-1', status: 'completed' } } });
          send({ method: 'session/update', params: { sessionId: 'hang-1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '已在后台跑着' } } } });
          return;
        }
        // 第二句正常回复并把第一句迟到的 response 也吐回来，验证绝不干扰第二句
        send({ method: 'session/update', params: { sessionId: 'hang-1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '收到第二句' } } } });
        if (firstId != null) { send({ id: firstId, result: { stopReason: 'end_turn' } }); firstId = null; }
        send({ id: m.id, result: { stopReason: 'end_turn' } });
      }
    });
  `, 'utf8');
  const wrap = await fakeCommand(dir, 'acp-hang-wrap', `require(${JSON.stringify(fakeBin)});`);
  const evs = [];
  const d = createAcpDriver({ cwd: dir, bin: wrap, promptSettleMs: 120 }, e => evs.push(e));
  try {
    await d.start();
    d.send('第一句');
    await until(() => evs.some(e => e.t === 'turn' && e.phase === 'done'));
    assert.ok(evs.some(e => e.t === 'ai' && e.text === '已在后台跑着'), '第一句回复完整收到');
    d.send('第二句');
    await until(() => evs.filter(e => e.t === 'turn' && e.phase === 'done').length >= 2);
    assert.ok(evs.some(e => e.t === 'ai' && e.text === '收到第二句'), '第一句自动结算后，第二句立即畅通送达并收到回复');
  } finally {
    d.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('ACP：静默提前结算以后，原来那一轮迟到的出错、拒绝照样报，迟到的做完不重复报', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'acp-late-'));
  // 先回半句就不出声；测试写一个文件放行，它才回这一轮的结果
  const js = `
    const fs = require('node:fs'), rl = require('node:readline');
    const send = m => process.stdout.write(JSON.stringify(m) + '\\n');
    const say = text => send({ method: 'session/update', params: { sessionId: 's', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } } });
    rl.createInterface({ input: process.stdin }).on('line', line => {
      const m = JSON.parse(line);
      if (m.method === 'initialize') return send({ id: m.id, result: {} });
      if (m.method === 'session/new') return send({ id: m.id, result: { sessionId: 's' } });
      if (m.method !== 'session/prompt') return;
      const how = m.params.prompt[0].text;
      say('半句');
      const t = setInterval(() => {
        if (!fs.existsSync(${JSON.stringify(path.join(dir, 'go-'))} + how)) return;
        clearInterval(t);
        if (how === 'limit') return send({ id: m.id, error: { code: 1, message: 'RESOURCE_EXHAUSTED, resets in 2h' } });
        if (how === 'once') say('，说完了');
        send({ id: m.id, result: { stopReason: how === 'refusal' ? 'refusal' : 'end_turn' } });
        send({ method: 'mark/' + how, params: {} });
      }, 5);
    });`;
  const bin = await fakeCommand(dir, 'late', js), go = how => writeFile(path.join(dir, `go-${how}`), '');
  try {
    for (const [how, want] of [['limit', 'error:limit'], ['refusal', 'error:'], ['ok', '']]) {
      const evs = [], d = createAcpDriver({ cwd: dir, bin, promptSettleMs: 30 }, e => evs.push(e));
      const turns = () => evs.filter(e => e.t === 'turn').map(e => `${e.phase}${e.phase === 'error' ? `:${e.kind || ''}` : ''}`);
      try {
        await d.start(); d.send(how);
        await until(() => turns().includes('done'));
        await go(how);
        if (want) await until(() => turns().at(-1) === want); else await until(() => evs.some(e => e.t === 'log' && /mark\/ok/.test(e.text)));
        assert.deepEqual(turns(), ['run', 'done', ...(want ? [want] : [])], how);
        if (how === 'limit') assert.ok(evs.some(e => e.t === 'limit' && e.resetAt > Date.now()), '记下恢复时间');
      } finally { d.close(); }
    }
  } finally { await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
});

// 一次性的活等它自己说完：先说半句、要个权限再停下不出声，拨过很久也不拿半句当结果
test('ACP：一次性的活不提前结算', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'acp-once-')), heard = path.join(dir, 'heard'), go = path.join(dir, 'go');
  // heard：放行权限的回话到了，说明它前面那半句驱动也收到了
  const bin = await fakeCommand(dir, 'once', `
    const fs = require('node:fs'), send = m => process.stdout.write(JSON.stringify(m) + '\\n');
    const say = text => send({ method: 'session/update', params: { sessionId: 's', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } } });
    let turn;
    require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
      const m = JSON.parse(line);
      if (m.method === 'initialize') return send({ id: m.id, result: {} });
      if (m.method === 'session/new') return send({ id: m.id, result: { sessionId: 's' } });
      if (m.method === 'session/prompt') { turn = m.id; say('半句'); return send({ id: 99, method: 'session/request_permission', params: { sessionId: 's', toolCall: { title: 'x' }, options: [{ optionId: 'y', kind: 'allow_once' }] } }); }
      if (m.id !== 99) return;
      fs.writeFileSync(${JSON.stringify(heard)}, '');
      const timer = setInterval(() => { if (!fs.existsSync(${JSON.stringify(go)})) return; clearInterval(timer); say('，说完了'); send({ id: turn, result: { stopReason: 'end_turn' } }); }, 5);
    });`);
  try {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const job = once({ bin, args: [], cwd: dir, prompt: 'x', timeoutMs: 1e9 });
    // 定时器换成了假的，这里只能一轮轮让事件循环走
    for (const end = Date.now() + 20000; !existsSync(heard);) { assert.ok(Date.now() < end, '等不到：假 Agent 收到放行'); await new Promise(r => setImmediate(r)); }
    t.mock.timers.tick(3600e3);
    await writeFile(go, '');
    assert.equal(await job, '半句，说完了');
  } finally {
    t.mock.timers.reset();
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});
