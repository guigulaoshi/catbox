// 换模型/换 Agent 不终止正在运行的对话 + 切换提示条 UI + 额度用完后换模型立刻自动继续
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createAgentHost } from '../lib/agent/host.mjs';
import { createSwitch } from '../lib/agent/switch.mjs';
import { createAgents } from '../lib/agent/agents.mjs';
import { createChats } from '../core/chats.mjs';
import { chatPageServer, openBrowser } from './_browser.mjs';

const until = async (check, what) => { for (const end = Date.now() + 10000; !check(); await new Promise(r => setImmediate(r))) if (Date.now() > end) assert.fail(`等不到：${what}`); };
const browser = await openBrowser();
test.after(() => browser?.close());

test('同 Agent 正在运行时换模型：不打断当前轮，推送等待切换提示，轮末再切并清掉提示', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-sw-same-'));
  const boots = [];
  const driver = (opts, emit) => {
    const rec = { opts, emit, closed: false };
    boots.push(rec);
    return { kind: 'claude', id: () => 'nat-1', async start() {}, async history() { return []; }, send() { emit({ t: 'turn', phase: 'run' }); }, answer() { return false; }, interrupt() {}, close() { rec.closed = true; } };
  };
  const host = createAgentHost({ runtimeDir: top, drivers: { claude: driver }, version: async () => '', tune: { holdMs: 25 } });
  try {
    const s = await host.open('v', { cwd: top, spec: { agent: 'claude' } });
    s.send('先做第一件事');
    assert.equal(s.phase, 'run');
    const seen = [];
    const off = s.listen(m => { if (m.op === 'switching') seen.push(m.switching); });
    assert.equal(s.retune({ model: 'sonnet', effort: 'high', label: 'Sonnet，强度高' }), true);
    assert.equal(boots[0].closed, false, '正在运行时绝不终止当前驱动');
    assert.deepEqual(s.snapshot().switching, { label: 'Sonnet，强度高', state: 'wait', reason: 'run' }, '推送等待本轮结束提示');
    assert.ok(s.snapshot().items.some(x => x.k === 'note' && /将在本轮结束后换成 Sonnet，强度高/.test(x.text)));
    // 本轮结束才真正切到新模型并清空切换提示
    boots[0].emit({ t: 'turn', phase: 'done' });
    await until(() => boots.length === 2 && s.snapshot().switching === null, '轮末重起好、切换提示清掉');
    assert.equal(boots[0].closed, true);
    assert.equal(boots.length, 2);
    assert.equal(boots[1].opts.model, 'sonnet');
    assert.equal(s.snapshot().switching, null, '切完后清掉切换提示');
    assert.ok(seen.some(x => x?.state === 'switching'), '重起过程中推送「切换中」状态');
    off();
  } finally {
    host.closeAll();
    await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 });
  }
});

test('跨 Agent 正在运行时换模型：不打断当前轮也不提前写残缺交接稿，轮末读完整对话再切过去', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-sw-move-'));
  let running = true, curAgent = 'claude', handoffFile = '', closed = 0;
  const items = [{ k: 'me', text: '帮我改下测试' }];
  const switchingEvents = [];
  const ensured = [];
  const chat = {
    term: async (what, o = {}) => {
      if (what === 'sessions') return { ok: true, json: async () => ({ sessions: [{ id: 'v', kind: 'chat', agent: curAgent, phase: running ? 'run' : 'done' }] }) };
      if (what === 'close') {
        assert.equal(o.body?.whenFree, true);
        assert.equal(o.body?.whenIdle, true, '跨 Agent 始终带 whenIdle');
        if (running) return { ok: true, json: async () => ({ held: true, reason: 'run' }) };
        if (o.body?.dry) return { ok: true, json: async () => ({ held: false }) };
        closed++;
        return { ok: true, json: async () => ({}) };
      }
      if (what === 'agent/snapshot') return { ok: true, json: async () => ({ agent: curAgent, native: 'nat-1', items: items.slice() }) };
      if (what === 'agent/switching') { switchingEvents.push(o.body); return { ok: true, json: async () => ({ ok: true }) }; }
      return { ok: false, json: async () => ({}) };
    },
    ensure: async id => { ensured.push(id); return { ok: true }; },
  };
  const agents = {
    names: async () => [{ id: 'claude', name: 'Claude' }, { id: 'codex', name: 'Codex' }],
    choices: async a => ({ models: a === 'claude' ? [{ id: 'opus', name: 'Opus', efforts: ['high'] }] : [{ id: 'gpt-5.4', name: 'GPT-5.4', efforts: ['high'] }], efforts: ['high'] }),
    shell: async a => ({ id: a || curAgent, tune: { model: (a || curAgent) === 'claude' ? 'opus' : 'gpt-5.4', effort: 'high' } }),
    save: async () => {},
  };
  const store = {
    find: async () => ({ id: 'v', title: '测试对话' }),
    resolve: async () => ({ cwd: top }),
    ownAgent: async () => curAgent,
    ownTunes: async () => ({}),
    setAgent: async (_id, a) => { curAgent = a; },
    setTune: async () => {},
    parkedOf: async () => ({}),
    setHandoff: async (_id, h) => { handoffFile = h.file; },
    doneHandoff: async () => {},
  };
  try {
    const sw = createSwitch({ agents, chat, store, dir: top, wait: 0, holdMs: 30 });
    const res = await sw.choose('v', { agent: 'codex', model: 'gpt-5.4', effort: 'high' });
    assert.equal(res.held, true, '运行中切换返回 held');
    assert.equal(res.reason, 'run');
    assert.equal(closed, 0, '绝不提前关闭正在运行的对话');
    assert.equal(handoffFile, '', '未结束前不写残缺交接稿');
    assert.equal(curAgent, 'claude', '未结束前不切 Agent');
    // 当前轮完成并产出最终回复
    items.push({ k: 'ai', text: '这是本轮最后的完整结论' });
    running = false;
    await until(() => ensured.length, '隔一会儿再问，切过去开起来');
    assert.equal(curAgent, 'codex', '本轮结束后自动切到新 Agent');
    assert.equal(closed, 1);
    assert.deepEqual(ensured, ['v']);
    assert.ok(handoffFile, '本轮结束后才写交接稿');
    const txt = await readFile(handoffFile, 'utf8');
    assert.match(txt, /这是本轮最后的完整结论/, '交接稿包含本轮结束后的最新回复');
    assert.ok(switchingEvents.some(e => e.state === 'switching'), '真正切换时发出 switching 状态');
  } finally {
    await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 });
  }
});

test('额度/流量用完停止后手动换模型：同 Agent 与跨 Agent 均立刻自动继续，并清掉等恢复定时器；仅改强度不重复触发', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-sw-limit-'));
  let curAgent = 'claude', curModel = 'opus', curLimit = { at: Date.now() - 1000, resetAt: Date.now() + 60000 };
  const sent = [], cleared = [], retuned = [];
  const chat = {
    term: async (what, o = {}) => {
      if (what === 'sessions') return { ok: true, json: async () => ({ sessions: [{ id: 'v', kind: 'chat', agent: curAgent, phase: 'error', limit: curLimit }] }) };
      if (what === 'agent/retune') { retuned.push(o.body); return { ok: true, json: async () => ({}) }; }
      if (what === 'agent/send') { sent.push(o.body.text); curLimit = null; return { ok: true, json: async () => ({}) }; }
      if (what === 'agent/snapshot') return { ok: true, json: async () => ({ agent: curAgent, native: 'nat-1', items: [{ k: 'me', text: '写完文档' }] }) };
      if (what === 'close') return { ok: true, json: async () => ({ held: false }) };
      return { ok: true, json: async () => ({}) };
    },
    ensure: async () => ({ ok: true }),
  };
  const agents = {
    names: async () => [{ id: 'claude', name: 'Claude' }, { id: 'codex', name: 'Codex' }],
    choices: async a => ({ models: a === 'claude' ? [{ id: 'opus', name: 'Opus', efforts: ['high', 'medium'] }, { id: 'sonnet', name: 'Sonnet', efforts: ['high'] }] : [{ id: 'gpt-5.4', name: 'GPT-5.4', efforts: ['high'] }], efforts: ['high'] }),
    shell: async a => ({ id: a || curAgent, tune: { model: curModel, effort: 'high' } }),
    save: async () => {},
  };
  const store = {
    find: async () => ({ id: 'v', title: '测试' }),
    resolve: async () => ({ cwd: top }),
    ownAgent: async () => curAgent,
    ownTunes: async () => ({ [curAgent]: { model: curModel, effort: 'high' } }),
    setAgent: async (_id, a) => { curAgent = a; },
    setTune: async (_id, _a, t) => { curModel = t.model; },
    parkedOf: async () => ({}),
    setHandoff: async () => {},
    doneHandoff: async () => {},
  };
  const limits = { isLimited: async () => !!curLimit, clear: async id => { cleared.push(id); } };
  try {
    const sw = createSwitch({ agents, chat, store, dir: top, wait: 0, holdMs: 20, limits });
    // 1. 同一没额度的模型只改强度：不重复触发自动续跑
    const r0 = await sw.choose('v', { agent: 'claude', model: 'opus', effort: 'medium' });
    assert.equal(r0.resumed, false);
    assert.equal(sent.length, 0);

    // 2. 同 Agent 换到另一个模型（opus → sonnet）：立刻自动继续执行
    const r1 = await sw.choose('v', { agent: 'claude', model: 'sonnet', effort: 'high' });
    assert.equal(r1.resumed, true);
    assert.equal(retuned.length, 2);
    assert.equal(sent.length, 1);
    assert.match(sent[0], /已换成 Claude Sonnet.*接着刚才没做完的事继续做/);
    assert.deepEqual(cleared, ['v']);

    // 3. 再次因额度用完停止，跨 Agent 换模型（claude → codex）：交接完立刻自动继续执行
    curLimit = { at: Date.now(), resetAt: Date.now() + 60000 };
    const r2 = await sw.choose('v', { agent: 'codex', model: 'gpt-5.4', effort: 'high' });
    assert.equal(r2.moved, true);
    assert.equal(r2.resumed, true);
    assert.equal(sent.length, 2);
    assert.match(sent[1], /已换成 Codex GPT-5\.4.*接着刚才没做完的事继续做/);
    assert.deepEqual(cleared, ['v', 'v']);
  } finally {
    await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 });
  }
});

test('对话页切换提示条 UI：等待切换、切换中与收起状态显示正确，英文模式无残留中文', { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  let pushEv = null;
  const srv = await chatPageServer(async (req, res, p) => {
    if (p === '/api/chat/list') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ chats: [{ id: 'k', name: 'k' }] })); }
    if (p === '/term/api/open') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{"kind":"chat"}'); }
    if (p === '/term/api/agent/stream') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(`data: ${JSON.stringify({ op: 'reset', items: [{ k: 'me', text: 'hi' }], phase: 'run', runAt: Date.now(), switching: { label: 'Codex GPT-5.4', state: 'wait', reason: 'run' }, now: Date.now() })}\n\n`);
      pushEv = m => res.write(`data: ${JSON.stringify(m)}\n\n`);
      return;
    }
  });
  const page = await browser.newPage({ viewport: { width: 1000, height: 800 } });
  try {
    await page.goto(`${srv.base}/term/chat?id=k&lang=zh`);
    await page.waitForFunction(() => !document.getElementById('switching').hidden);
    const t1 = await page.textContent('#switching');
    assert.match(t1, /等待切换.*本轮结束后换成 Codex GPT-5\.4/);
    pushEv({ op: 'switching', switching: { label: 'Codex GPT-5.4', state: 'switching' } });
    await page.waitForFunction(() => /切换中/.test(document.getElementById('switching').textContent));
    const t2 = await page.textContent('#switching');
    assert.match(t2, /切换中.*正在切换到 Codex GPT-5\.4/);
    pushEv({ op: 'switching', switching: null });
    await page.waitForFunction(() => document.getElementById('switching').hidden);

    // 英文模式无残留中文
    await page.goto(`${srv.base}/term/chat?id=k&lang=en`);
    await page.waitForFunction(() => !document.getElementById('switching').hidden);
    const en = await page.textContent('#switching');
    assert.equal(/[\u4e00-\u9fff]/.test(en), false, `英文切换提示残留中文：${en}`);
    assert.match(en, /Codex GPT-5\.4/);
  } finally { await page.close(); srv.close(); }
});

test('跨 Agent 切换 reopen 返回 409 失败时：自动回滚原 Agent 与模型强度，并清除 switching 状态', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-sw-fail-'));
  let curAgent = 'claude';
  const tunes = { claude: { model: 'opus', effort: 'high' } };
  let handoff = null;
  const switchingEvents = [];
  const chat = {
    term: async (what, o = {}) => {
      if (what === 'sessions') return { ok: true, json: async () => ({ sessions: [{ id: 'v', kind: 'chat', agent: curAgent, phase: 'done' }] }) };
      if (what === 'close') return { ok: true, json: async () => ({ held: false }) };
      if (what === 'agent/snapshot') return { ok: true, json: async () => ({ agent: curAgent, native: 'nat-1', items: [{ k: 'me', text: '继续' }] }) };
      if (what === 'agent/switching') { switchingEvents.push(o.body); return { ok: true, json: async () => ({ ok: true }) }; }
      return { ok: false, json: async () => ({}) };
    },
    ensure: async () => ({ ok: false, status: 409, error: '目标 Agent 不可用' }),
  };
  const agents = {
    names: async () => [{ id: 'claude', name: 'Claude' }, { id: 'codex', name: 'Codex' }],
    choices: async a => ({ models: a === 'claude' ? [{ id: 'opus', name: 'Opus', efforts: ['high'] }] : [{ id: 'gpt-5.4', name: 'GPT-5.4', efforts: ['high'] }], efforts: ['high'] }),
    shell: async a => {
      const id = a || curAgent;
      return { id, tune: tunes[id] || { model: id === 'claude' ? 'opus' : 'gpt-5.4', effort: 'high' } };
    },
    save: async () => {},
  };
  const store = {
    find: async () => ({ id: 'v', title: '测试对话' }),
    resolve: async () => ({ cwd: top }),
    ownAgent: async () => curAgent,
    ownTunes: async () => ({ ...tunes }),
    setAgent: async (_id, a) => { curAgent = a; },
    setTune: async (_id, a, t) => { tunes[a] = { ...t }; },
    parkedOf: async () => ({}),
    setHandoff: async (_id, h) => { handoff = h; },
    doneHandoff: async () => { handoff = null; },
  };
  try {
    const sw = createSwitch({ agents, chat, store, dir: top, wait: 0, holdMs: 30 });
    await assert.rejects(
      () => sw.move('v', 'codex', { model: 'gpt-5.4', effort: 'high' }),
      /目标 Agent 不可用/,
    );
    assert.equal(curAgent, 'claude', '失败后回滚为原 Agent');
    assert.deepEqual(tunes.claude, { model: 'opus', effort: 'high' }, '原 Agent 的模型与强度保持不变');
    assert.equal(handoff, null, '失败后清除残留交接稿标记');
    assert.ok(switchingEvents.some(e => e.state === 'switching'), '切换开始时曾推送 switching 状态');
    assert.deepEqual(switchingEvents.at(-1), { clear: true }, '失败后必须清除 switching 状态');
  } finally {
    await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 });
  }
});

test('同 Agent 延后重开失败恢复旧模型，过时的失败不会影响随后确认的选择', async () => {
  for (const replace of [false, true]) {
    const original = { model: 'opus', effort: 'high' };
    let tune = original, attempts = 0;
    const oldEnsure = Promise.withResolvers(), retryStarted = Promise.withResolvers(), notes = [];
    const agents = {
      names: async () => [{ id: 'claude', name: 'Claude' }],
      choices: async () => ({ models: ['opus', 'sonnet', 'haiku'].map(id => ({ id, name: id, efforts: ['high'] })) }),
      shell: async agent => ({ id: agent || 'claude', tune: agent ? tune : original }),
      save: async () => {},
    };
    const store = {
      find: async () => ({ id: 'v' }), ownAgent: async () => 'claude', ownTunes: async () => ({ claude: tune }),
      setTune: async (_id, _agent, value) => { tune = value; },
    };
    const response = body => ({ ok: true, json: async () => body });
    const chat = {
      term: async (action, opts) => {
        if (action === 'sessions') return response({ sessions: [] });
        if (action === 'close') return response({ held: attempts++ === 0, reason: 'bg' });
        if (action === 'agent/switching') notes.push(opts.body);
        return { ok: false };
      },
      ensure: async () => {
        if (attempts > 2) return { ok: true };
        retryStarted.resolve();
        return oldEnsure.promise;
      },
    };
    const sw = createSwitch({ agents, chat, store, dir: tmpdir(), wait: 0, holdMs: 1 });
    const queued = await sw.retune('v', { model: 'sonnet', effort: 'high' });
    assert.equal(queued.held, true);
    await until(() => attempts === 2, '等待回调开始重开');
    await retryStarted.promise;
    if (replace) await sw.choose('v', { agent: 'claude', model: 'haiku', effort: 'high' });
    oldEnsure.resolve({ ok: false, status: 409, error: '目标模型启动失败' });
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(tune, replace ? { model: 'haiku', effort: 'high' } : original);
    assert.deepEqual(notes, replace ? [] : [{ clear: true }]);
  }
});

test('跨 Agent 切换（handed = true）进行中调用 forget 后不再执行 doneHandoff 与 sayAfterLimit', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-sw-forget-'));
  const ensureGate = Promise.withResolvers(), ensureStarted = Promise.withResolvers();
  let curAgent = 'claude', doneHandoffCalled = 0, sent = 0, usageChanged = 0;
  const chat = {
    term: async (what) => {
      if (what === 'sessions') return { ok: true, json: async () => ({ sessions: [{ id: 'v', kind: 'chat', agent: curAgent, phase: 'done' }] }) };
      if (what === 'close') return { ok: true, json: async () => ({ held: false }) };
      if (what === 'agent/snapshot') return { ok: true, json: async () => ({ agent: curAgent, native: 'n1', items: [{ k: 'me', text: 'hi' }] }) };
      if (what === 'agent/send') { sent++; return { ok: true, json: async () => ({ ok: true }) }; }
      if (what === 'agent/switching') return { ok: true, json: async () => ({ ok: true }) };
      return { ok: false, json: async () => ({}) };
    },
    ensure: async () => { ensureStarted.resolve(); return ensureGate.promise; },
  };
  const agents = {
    names: async () => [{ id: 'claude', name: 'Claude' }, { id: 'codex', name: 'Codex' }],
    choices: async () => ({ models: [], efforts: [] }),
    shell: async a => ({ id: a || curAgent, tune: { model: '', effort: '' } }),
    save: async () => {},
  };
  const store = {
    find: async () => ({ id: 'v', title: '测试' }),
    resolve: async () => ({ cwd: top }),
    ownAgent: async () => curAgent,
    ownTunes: async () => ({}),
    setAgent: async (_id, a) => { curAgent = a; },
    setTune: async () => {},
    setHandoff: async () => {},
    doneHandoff: async () => { doneHandoffCalled++; },
  };
  try {
    const sw = createSwitch({ agents, chat, store, dir: top, wait: 0, holdMs: 20, onUsageChange: () => { usageChanged++; } });
    const moving = sw.move('v', 'codex', { say: '继续' });
    await ensureStarted.promise;
    sw.forget(['v']);
    ensureGate.resolve({ ok: true });
    await moving;
    assert.equal(doneHandoffCalled, 0, 'forget 后不再清理交接稿');
    assert.equal(sent, 0, 'forget 后不再继续发续跑消息');
    assert.equal(usageChanged, 0, 'forget 后不再触发用量刷新');
  } finally {
    await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 });
  }
});

test('换 Agent 途中又改了强度：交接照样收尾，以后打开接着新 Agent 的那段，不每次重新交接', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-sw-retune-')), node = { id: 'v', name: 'V', dir: top, parent: '' };
  const tree = { nodes: async () => [node], find: async id => (id === 'v' ? node : null), trail: async () => [node] };
  const agents = createAgents({ store: { read: async () => ({}), write: async () => {} }, models: async () => ({}), has: () => true });
  const talks = createChats({ file: path.join(top, 'chats.json'), tree, agents });
  const up = Promise.withResolvers(), started = Promise.withResolvers(), ok = body => ({ ok: true, json: async () => body });
  let opens = 0;
  const chat = {
    term: async what => ok(what === 'sessions' ? { sessions: [{ id: 'v', kind: 'chat', agent: 'claude', phase: 'done' }] } : what === 'agent/snapshot' ? { agent: 'claude', native: 'n1', items: [{ k: 'me', text: 'hi' }, { k: 'ai', text: 'yo' }] } : {}),
    ensure: async () => { if (!opens++) { started.resolve(); await up.promise; } return { ok: true }; },
  };
  try {
    await talks.setAgent('v', 'claude');
    const sw = createSwitch({ agents, chat, store: talks, dir: top, wait: 0, holdMs: 20 });
    const moving = sw.move('v', 'codex');
    await started.promise;
    await sw.retune('v', { model: '', effort: 'high' });
    up.resolve(); await moving;
    const native = '11111111-1111-1111-1111-111111111111';
    await talks.setNative('v', 'codex', native, top);
    const { spec } = await talks.resolve('v');
    assert.deepEqual([spec.agent, spec.resume, spec.handoff], ['codex', native, undefined]);
  } finally { await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 }); }
});
