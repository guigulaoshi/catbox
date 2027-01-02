// 换模型/换 Agent 不终止正在运行的对话 + 切换提示条 UI + 额度用完后换模型立刻自动继续
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import http from 'node:http';
import path from 'node:path';
import { createAgentHost } from '../lib/agent/host.mjs';
import { createSwitch } from '../lib/agent/switch.mjs';
import { createTermProxy } from '../lib/term-proxy.mjs';
import { createAgents } from '../lib/agent/agents.mjs';
import { createChats } from '../core/chats.mjs';
import { mcpMatcher } from '../core/mcp-servers.mjs';
import { pagesOf } from '../lib/agent/new-pages.mjs';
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

    // 4. 英文界面：替它说的是英文
    curLimit = { at: Date.now(), resetAt: Date.now() + 60000 };
    const en = createSwitch({ agents, chat, store, dir: top, wait: 0, holdMs: 20, limits, lang: async () => 'en' });
    await en.choose('v', { agent: 'claude', model: 'sonnet', effort: 'high' });
    assert.match(sent[2], /^Switched to Claude Sonnet.* \(high effort\)\. Continue the unfinished work\.$/);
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
    assert.deepEqual(switchingEvents.at(-1), { clear: true }, '失败后必须清除 switching 状态');
  } finally {
    await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 });
  }
});

test('跨 Agent 闲着时秒切延迟启动：不提前起新进程，下一次发真实消息时连交接稿一起发出并收尾', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-sw-lazy-'));
  const node = { id: 'v', name: 'V', dir: top, parent: '' };
  const tree = { nodes: async () => [node], find: async id => (id === 'v' ? node : null), trail: async () => [node] };
  const agents = createAgents({ store: { read: async () => ({}), write: async () => {} }, models: async () => ({}), has: () => true });
  const talks = createChats({ file: path.join(top, 'chats.json'), tree, agents });
  const boots = { claude: [], codex: [] }, sent = { claude: [], codex: [] };
  const makeDriver = name => (opts, emit) => {
    const rec = { opts, emit, closed: false };
    boots[name].push(rec);
    return {
      kind: name,
      id: () => `${name}-nat-${boots[name].length}`,
      async start() {},
      async history() { return []; },
      send(text) { sent[name].push(text); emit({ t: 'turn', phase: 'run' }); },
      answer() { return false; },
      interrupt() {},
      close() { rec.closed = true; },
    };
  };
  let handoffDoneCalls = 0;
  const host = createAgentHost({
    runtimeDir: top,
    drivers: { claude: makeDriver('claude'), codex: makeDriver('codex') },
    version: async () => '',
    onNative: (id, agent, native, cwd) => talks.setNative(id, agent, native, cwd),
    onHandoffDone: async (id, agent, native, cwd) => {
      if (native) await talks.setNative(id, agent, native, cwd);
      await talks.doneHandoff(id);
      handoffDoneCalls++;
    },
    tune: { holdMs: 25 },
  });
  const chat = {
    term: async (what, o = {}) => {
      if (what === 'sessions') return { ok: true, json: async () => ({ sessions: host.list() }) };
      if (what === 'agent/snapshot') {
        const s = host.get(o.id);
        return s ? { ok: true, json: async () => ({ agent: s.agent, native: s.native(), items: s.snapshot().items }) } : { ok: false };
      }
      if (what === 'close') {
        if (!o.body?.dry) host.close(o.id);
        return { ok: true, json: async () => ({ held: false }) };
      }
      if (what === 'agent/switching') return { ok: true, json: async () => ({ ok: true }) };
      return { ok: false, json: async () => ({}) };
    },
    ensure: async (id, _take, { bg = false, lazy = false } = {}) => {
      const where = await talks.resolve(id);
      const s = await host.open(id, where, { background: bg, lazy });
      return { ok: true, kind: 'chat', warming: !!s.warming, lazy: !!s.asleep };
    },
  };
  try {
    await talks.setAgent('v', 'claude');
    const s1 = await host.open('v', await talks.resolve('v'));
    s1.send('先聊一句');
    boots.claude[0].emit({ t: 'delta', text: '收到' });
    boots.claude[0].emit({ t: 'turn', phase: 'done' });
    assert.equal(boots.claude.length, 1);
    assert.equal(boots.codex.length, 0);

    const sw = createSwitch({ agents, chat, store: talks, dir: top, wait: 0, holdMs: 20 });
    const res = await sw.move('v', 'codex');
    assert.equal(res.moved, true);
    assert.equal(res.lazy, true, '闲着时跨 Agent 切换走延迟待命');
    assert.equal(boots.claude[0].closed, true, '旧 Agent 进程立刻收掉');
    assert.equal(boots.codex.length, 0, '切换本身绝不提前冷启动新 Agent 进程');
    assert.equal(handoffDoneCalls, 0, '未发新消息前交接稿保留未收尾');
    const s2 = host.get('v');
    assert.equal(s2.agent, 'codex');
    assert.equal(s2.asleep, true);
    assert.equal(s2.phase, 'idle');
    assert.ok((await talks.handoffOf('v'))?.file, '未发消息前 chats.json 保留交接稿');

    // 下一次发真实消息时才启动新 Agent，并把交接稿与新消息一起发出
    assert.equal(s2.send('现在接着修 bug'), true);
    await until(() => sent.codex.length === 1 && handoffDoneCalls === 1, '新 Agent 启动并收到交接稿+新消息');
    assert.equal(boots.codex.length, 1);
    assert.match(sent.codex[0], /先读交接稿/, '第一句附带交接稿');
    assert.match(sent.codex[0], /现在接着修 bug/, '第一句附带用户新消息');
    assert.equal(await talks.handoffOf('v'), null, '送出交接稿后自动收尾清掉 handoff');

    // 第二条消息不再重复附带交接稿
    boots.codex[0].emit({ t: 'turn', phase: 'done' });
    s2.send('第二句正常对话');
    await until(() => sent.codex.length === 2, '第二句发出');
    assert.equal(sent.codex[1], '第二句正常对话');
  } finally {
    host.closeAll();
    await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 });
  }
});

test('延迟切换未发消息前切回原 Agent：清掉未发交接稿续接原会话', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-sw-back-'));
  const node = { id: 'v', name: 'V', dir: top, parent: '' };
  const tree = { nodes: async () => [node], find: async id => (id === 'v' ? node : null), trail: async () => [node] };
  const agents = createAgents({ store: { read: async () => ({}), write: async () => {} }, models: async () => ({}), has: () => true });
  const talks = createChats({ file: path.join(top, 'chats.json'), tree, agents });
  const ok = body => ({ ok: true, json: async () => body });
  const chat = {
    term: async what => ok(what === 'sessions' ? { sessions: [{ id: 'v', kind: 'chat', agent: await talks.ownAgent('v'), phase: 'idle' }] } : what === 'agent/snapshot' ? { agent: await talks.ownAgent('v'), native: '11111111-1111-1111-1111-111111111111', items: [{ k: 'me', text: 'hi' }, { k: 'ai', text: 'yo' }] } : {}),
    ensure: async () => ({ ok: true, lazy: true }),
  };
  try {
    await talks.setAgent('v', 'claude');
    await talks.setNative('v', 'claude', '11111111-1111-1111-1111-111111111111', top);
    const sw = createSwitch({ agents, chat, store: talks, dir: top, wait: 0, holdMs: 20 });
    await sw.move('v', 'codex');
    assert.ok(await talks.handoffOf('v'), '切到 Codex 时写好交接稿');
    await sw.move('v', 'claude');
    assert.equal(await talks.handoffOf('v'), null, '未发消息就切回 Claude 时清掉未发交接稿');
    const { spec } = await talks.resolve('v');
    assert.equal(spec.agent, 'claude');
    assert.equal(spec.resume, '11111111-1111-1111-1111-111111111111', '续接原来的 Claude 会话');
  } finally {
    await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 });
  }
});

test('同 Agent 闲着时换模型：不立刻重起底层进程，下次发消息再按新模型起', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-sw-same-idle-'));
  const boots = [], sent = [];
  const driver = (opts, emit) => {
    const rec = { opts, emit, closed: false };
    boots.push(rec);
    return { kind: 'codex', id: () => 'nat-1', async start() {}, async history() { return []; }, send(t) { sent.push(t); emit({ t: 'turn', phase: 'run' }); }, answer() { return false; }, interrupt() {}, close() { rec.closed = true; } };
  };
  const host = createAgentHost({ runtimeDir: top, drivers: { codex: driver }, version: async () => '', tune: { holdMs: 25 } });
  try {
    const s = await host.open('v', { cwd: top, spec: { agent: 'codex', tune: { model: 'gpt-5.3' } } });
    assert.equal(boots.length, 1);
    assert.equal(s.retune({ model: 'gpt-5.4', effort: 'high', label: 'GPT-5.4' }), true);
    await until(() => boots[0].closed && s.asleep, '闲着时先收掉旧进程待命');
    assert.equal(boots.length, 1, '换模型时不提前起新进程');
    assert.equal(s.snapshot().switching, null, '不弹切换中提示条');
    s.send('用新模型回答');
    await until(() => boots.length === 2 && sent.length === 1, '下次发消息时按新模型启动并发送');
    assert.equal(boots[1].opts.model, 'gpt-5.4');
    assert.equal(boots[1].opts.effort, 'high');
    assert.equal(sent[0], '用新模型回答');
  } finally {
    host.closeAll();
    await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 });
  }
});

test('同 Agent 闲着换模型时异步查 bgBusy 空窗内发消息：不发给旧模型，直接切到新模型发出', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-sw-bgwin-'));
  const boots = [], sent = [];
  const bgGate = Promise.withResolvers();
  const driver = (opts, emit) => {
    const rec = { opts, emit, closed: false };
    boots.push(rec);
    return { kind: 'codex', id: () => 'nat-1', async start() {}, async history() { return []; }, send(t) { sent.push(`${opts.model}:${t}`); emit({ t: 'turn', phase: 'run' }); }, answer() { return false; }, interrupt() {}, close() { rec.closed = true; } };
  };
  const host = createAgentHost({ runtimeDir: top, drivers: { codex: driver }, stillWaiting: () => bgGate.promise, version: async () => '', tune: { holdMs: 25 } });
  try {
    const s = await host.open('v', { cwd: top, spec: { agent: 'codex', tune: { model: 'old-m' } } });
    s.retune({ model: 'new-m', effort: 'high', label: 'New' });
    // 在 stillWaiting 返回前立刻发消息
    assert.equal(s.send('紧跟换模型的话'), true);
    assert.deepEqual(sent, [], 'bgBusy 问完前绝不发给旧模型');
    bgGate.resolve(false);
    await until(() => sent.length === 1, '直接起新模型并送出');
    assert.deepEqual(sent, ['new-m:紧跟换模型的话']);
  } finally {
    host.closeAll();
    await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 });
  }
});

test('Windows 下 MCP 进程匹配支持 npx.cmd -y / npm.cmd exec 及大小写路径，new-pages 拦截越界与 UNC 路径', async () => {
  const match = mcpMatcher([
    { command: 'npx', args: ['-y', '@scope/mcp-srv'] },
    { command: 'C:\\Tools\\Python.exe', args: ['srv.py'] },
  ], { win: true });
  assert.equal(match('C:\\nvm\\npx.cmd -y @scope/mcp-srv'), true);
  assert.equal(match('C:\\nvm\\npm.cmd exec @scope/mcp-srv'), true);
  assert.equal(match('c:/tools/python.exe srv.py'), true);

  const top = await mkdtemp(path.join(tmpdir(), 'catbox-pages-sec-'));
  try {
    await mkdir(path.join(top, '.catbox'), { recursive: true });
    await writeFile(path.join(top, 'ok.html'), '<h1>ok</h1>');
    await writeFile(path.join(top, '.catbox', 'chat.json'), JSON.stringify({
      tabs: [
        { name: '正常页', file: 'ok.html' },
        { name: '越界页', file: '../etc/passwd' },
        { name: '远程共享', file: '\\\\attacker\\share\\a.html' },
      ],
    }));
    assert.deepEqual(pagesOf(top), ['正常页']);
    const file = path.join(top, '.catbox', 'chat.json');
    await writeFile(file, `\uFEFF${await readFile(file, 'utf8')}`);
    assert.deepEqual(pagesOf(top), ['正常页'], '开头带 BOM 的照认');
  } finally {
    await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 });
  }
});

test('对话页切换 Agent 与紧接着发消息无竞态：发消息严格等切换落定后再送出', { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const events = [];
  const srv = await chatPageServer(async (req, res, p) => {
    if (p === '/api/chat/list') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ chats: [{ id: 'k', name: 'k' }] })); }
    if (p === '/term/api/open') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{"kind":"chat"}'); }
    if (p === '/term/api/agent/send') {
      let raw = ''; for await (const c of req) raw += c;
      events.push({ type: 'send', text: JSON.parse(raw).text });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end('{}');
    }
    if (p === '/term/api/agent/stream') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(`data: ${JSON.stringify({ op: 'reset', items: [], phase: 'idle', now: Date.now() })}\n\n`);
      return;
    }
  });
  const page = await browser.newPage({ viewport: { width: 1000, height: 800 } });
  try {
    await page.goto(`${srv.base}/term/chat.css`);
    await page.setContent(`<iframe id="f" src="${srv.base}/term/chat?id=k&lang=zh" style="width:900px;height:700px"></iframe>`);
    for (let i = 0; i < 100 && !page.frames().some(x => x.url().includes('/term/chat?')); i++) await page.waitForTimeout(20);
    const frame = page.frames().find(x => x.url().includes('/term/chat?'));
    await frame.waitForFunction(() => !!document.getElementById('text'));
    const tuneMsg = {
      catbox: 'tune',
      agent: 'claude', model: 'opus', effort: 'high',
      tunes: { claude: { model: 'opus', effort: 'high' }, codex: { model: 'gpt-5.4', effort: 'high' } },
      models: [
        { agent: 'claude', group: 'Claude', model: 'opus', name: 'Opus', efforts: ['high'] },
        { agent: 'codex', group: 'Codex', model: 'gpt-5.4', name: 'GPT-5.4', efforts: ['high'] },
      ],
    };
    await page.evaluate(m => {
      window.__picks = [];
      window.addEventListener('message', e => { if (e.data?.catbox === 'pick') window.__picks.push(e.data); });
      document.getElementById('f').contentWindow.postMessage(m, '*');
    }, tuneMsg);
    await frame.waitForFunction(() => document.getElementById('vendor')?.value === 'claude');
    // 触发切换并紧接着发消息：在 tune 回传前绝不发出 /api/agent/send
    await frame.evaluate(() => {
      choose({ agent: 'codex', model: 'gpt-5.4', effort: 'high' });
      const ta = document.getElementById('text');
      ta.value = '紧接着发的新消息';
      submit();
    });
    await page.waitForFunction(() => window.__picks.length === 1);
    assert.equal(events.length, 0, '切换未落定前不抢先发出新消息');
    const bar = () => frame.evaluate(() => { const b = document.getElementById('switching'); return { hidden: b.hidden, text: b.textContent, spin: !!b.querySelector('.cb-loading'), locked: document.getElementById('model-btn').disabled }; });
    assert.deepEqual(await bar(), { hidden: false, text: '切换中正在换成 Codex GPT-5.4 · 高', spin: true, locked: true }, '一点就转圈、说在换成谁，按钮先锁着');
    // 外壳完成切换并回传 tune
    events.push({ type: 'tune-back' });
    await page.evaluate(m => {
      document.getElementById('f').contentWindow.postMessage({ ...m, agent: 'codex', model: 'gpt-5.4', effort: 'high', picked: true, pickSeq: window.__picks[0].pickSeq }, '*');
    }, tuneMsg);
    await frame.waitForFunction(() => !document.getElementById('model-btn').disabled);
    assert.deepEqual(await bar(), { hidden: false, text: '换好了下一句起用 Codex GPT-5.4 · 高', spin: false, locked: false }, '电脑一答复就说换好了、按钮放开');
    await until(() => events.length === 2, '切换落定后立刻发出新消息');
    assert.deepEqual(events, [{ type: 'tune-back' }, { type: 'send', text: '紧接着发的新消息' }]);
  } finally { await page.close(); srv.close(); }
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

// 换 Agent 的假平台：收旧会话那一步由测试放行
const markRig = async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'catbox-mark-'));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 }));
  const r = { dir, agent: 'claude', tunes: {}, moves: [], notes: [], closes: 0, fail: '', gate: Promise.withResolvers(), file: path.join(dir, 'pending.json') };
  const store = {
    find: async id => (id === 'v' ? { id } : null), ownAgent: async () => r.agent, ownTunes: async () => r.tunes,
    setAgent: async (_, a) => { if (r.fail) throw new Error(r.fail); r.agent = a; r.moves.push(a); }, setTune: async (_, a, v) => { r.tunes[a] = v; }, setHandoff: async () => {}, doneHandoff: async () => {},
  };
  const agents = { names: async () => ['claude', 'codex', 'antigravity'].map(id => ({ id, name: id })), choices: async id => ({ models: [{ id: `${id}-m`, name: `${id}-m`, efforts: ['high'] }] }), shell: async id => ({ id, tune: r.tunes[id] || {} }) };
  const reply = j => ({ ok: true, status: 200, json: async () => j });
  const chat = { ensure: async () => (r.ensure ? r.ensure() : { ok: true, lazy: true }), term: async (api, o = {}) => {
    if (api === 'close') { r.closes++; await r.gate.promise; return reply({ held: !!r.held, reason: 'run' }); }
    if (api === 'agent/note') r.notes.push(o.body.text);
    return reply({ sessions: [] });
  } };
  r.make = () => createSwitch({ agents, chat, store, dir: path.join(dir, 'h'), wait: 0, holdMs: 5, pendingFile: r.file, usage: { forModel: async () => [] } });
  r.pick = async (sw, agent) => { let out; await sw.handle({ req: { method: 'POST' }, url: new URL('http://x/api/chat/model'), body: async () => ({ id: 'v', agent, model: `${agent}-m`, effort: 'high' }), send: (s, b) => { out = [s, b]; } }); return out; };
  r.shown = async sw => { let out; await sw.handle({ req: { method: 'GET' }, url: new URL('http://x/api/chat/model?id=v'), body: async () => ({}), send: (_, b) => { out = b.agent; } }); return out; };
  r.saved = async () => JSON.parse(await readFile(r.file, 'utf8').catch(() => '{}'));
  return r;
};

test('页面选 Agent：记下就答复，不等收旧会话；显示马上是新的，真换完才放后面的话过去；连着改只换到最后选的', async t => {
  const r = await markRig(t), sw = r.make();
  assert.deepEqual(await r.pick(sw, 'codex'), [200, { agent: 'codex', model: 'codex-m', effort: 'high', marked: true }], '旧会话还没收掉就答复了');
  assert.equal(r.agent, 'claude'); assert.equal(await r.shown(sw), 'codex', '重开页面、别的设备上看到的也是新选的');
  assert.equal((await r.saved()).v.to, 'codex', '记在盘上');
  let through = false; const later = sw.settled('v').then(() => { through = true; });
  await until(() => r.closes === 1, '后面开始收旧会话');
  assert.equal((await r.pick(sw, 'antigravity'))[0], 200); assert.equal((await r.pick(sw, 'codex'))[0], 200); assert.equal((await r.pick(sw, 'antigravity'))[0], 200);
  assert.equal(await r.shown(sw), 'antigravity'); assert.equal(through, false, '还没换过去，后面的话先等着');
  r.gate.resolve(); await later;
  assert.equal(r.agent, 'antigravity'); assert.deepEqual(r.moves, ['codex', 'antigravity'], '中间改掉的不白换');
  assert.deepEqual(r.tunes.antigravity, { model: 'antigravity-m', effort: 'high' }); assert.deepEqual(await r.saved(), {}, '换好了记号收掉');
  assert.equal((await r.pick(sw, 'nope'))[0], 400);
});

test('页面选好以后主服务就重启了：起来接着换过去', async t => {
  const r = await markRig(t), before = r.make();
  await r.pick(before, 'codex'); await until(() => r.closes === 1, '旧的那次停在半路');
  const saved = await r.saved(), gate = r.gate; r.gate = Promise.withResolvers(); r.gate.resolve();
  await writeFile(r.file, JSON.stringify(saved));
  const after = r.make(); await after.resume(); await after.settled('v');
  assert.equal(r.agent, 'codex'); assert.deepEqual(r.tunes.codex, { model: 'codex-m', effort: 'high' });
  before.forget(['v']); gate.resolve();
});

test('页面选好以后没换成：对话里说一声，显示回到原来的；正在回复时记着，等这一轮结束再换', async t => {
  const r = await markRig(t), sw = r.make(); r.gate.resolve();
  r.fail = '写不进去'; assert.equal((await r.pick(sw, 'codex'))[0], 200); await sw.settled('v');
  assert.equal(await r.shown(sw), 'claude'); assert.deepEqual(r.notes, ['没换成 codex codex-m（写不进去），这段照旧用原来的。']); assert.deepEqual(await r.saved(), {});
  r.fail = ''; r.held = true; await r.pick(sw, 'codex'); await sw.settled('v');
  assert.equal(r.agent, 'claude', '不打断正在回的这一轮'); assert.equal(await r.shown(sw), 'codex'); assert.equal((await r.saved()).v.to, 'codex');
  r.held = false; await until(() => r.agent === 'codex', '这一轮结束换过去');
});

test('等这一轮结束再换的：真动手换的那一会儿也要等，不落到旧的那家；这时没换成，对话里也说一声', async t => {
  const r = await markRig(t), sw = r.make(); r.gate.resolve();
  r.held = true; await r.pick(sw, 'codex'); await sw.settled('v');
  let through = false; r.gate = Promise.withResolvers(); r.held = false; const n = r.closes;
  await until(() => r.closes > n, '再来收旧会话');
  const later = sw.settled('v').then(() => { through = true; }); await new Promise(ok => setImmediate(ok));
  assert.deepEqual([r.agent, through], ['claude', false], '正在换：后面的话先等着');
  r.gate.resolve(); await later; assert.equal(r.agent, 'codex');
  r.held = true; await r.pick(sw, 'antigravity'); await sw.settled('v'); r.fail = '写不进去'; r.held = false;
  await until(() => r.notes.length === 2, '说了一声'); assert.equal(r.notes[0], '换成 codex codex-m，强度高', '换成的那次也留一句'); assert.match(r.notes[1], /^没换成 antigravity antigravity-m.*写不进去/);
  await sw.settled('v'); assert.equal(r.agent, 'codex'); assert.equal(await r.shown(sw), 'codex');
});

test('轮到换的时候卡住，用户改选了别的并换好：前一趟迟到的失败不再说「照旧用原来的」', async t => {
  const r = await markRig(t), sw = r.make(); r.gate.resolve();
  r.held = true; await r.pick(sw, 'codex'); await sw.settled('v');
  let opening = false; const stuck = Promise.withResolvers(); r.ensure = () => { opening = true; return stuck.promise; }; r.held = false;
  await until(() => opening, '正换到 codex、卡在打开那一步');
  r.ensure = async () => ({ ok: true, lazy: true });
  await r.pick(sw, 'antigravity'); await until(() => r.agent === 'antigravity' && r.notes.length >= 1, '改选的换好了并留了通知');
  stuck.reject(new Error('连接断了'));
  for (let i = 0; i < 20; i++) await new Promise(ok => setImmediate(ok));
  assert.deepEqual(r.notes, ['换成 antigravity antigravity-m，强度高']); assert.equal(r.agent, 'antigravity');
});

test('对话页的请求经过平台：刚说好换 Agent 的，发话和打开等换好再转过去，别的照走', async t => {
  const got = [], back = http.createServer((q, s) => { got.push(q.url); q.resume(); q.on('end', () => s.end('{}')); });
  await new Promise(r => back.listen(0, '127.0.0.1', r));
  const gate = Promise.withResolvers(), proxy = createTermProxy({ termInfo: async () => ({ port: back.address().port, token: 'x' }), settled: id => (id === 'v' ? gate.promise : Promise.resolve()) });
  const front = http.createServer((q, s) => proxy(q, s, new URL(q.url, 'http://x')));
  await new Promise(r => front.listen(0, '127.0.0.1', r));
  t.after(() => { for (const s of [front, back]) { s.closeAllConnections(); s.close(); } });
  const post = p => fetch(`http://127.0.0.1:${front.address().port}${p}`, { method: 'POST', body: '{"text":"话"}' });
  const held = [post('/term/api/agent/send?id=v'), post('/term/api/open?id=v')];
  await post('/term/api/agent/send?id=w'); await post('/term/api/agent/stop?id=v');
  assert.deepEqual(got, ['/api/agent/send?id=w', '/api/agent/stop?id=v']);
  gate.resolve(); assert.deepEqual((await Promise.all(held)).map(x => x.status), [200, 200]); assert.equal(got.length, 4);
});
