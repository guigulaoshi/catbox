// 对话页起来时的历史以本地对话记录（平台档案，上次清空之后的）为准，取最近 FILL 条；
// Agent 自己的记录只补档案最后一条之后、带时间、内容又没有的。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createArchive } from '../lib/agent/archive.mjs';
import { createAgents } from '../lib/agent/agents.mjs';
import { createSession, FILL } from '../lib/agent/session.mjs';
import { createSwitch } from '../lib/agent/switch.mjs';
import { createChats } from '../core/chats.mjs';
import { createTree } from '../core/tree.mjs';

const T0 = Date.parse('2026-12-14T10:00:00Z');
const said = (n, from = 0) => Array.from({ length: n }, (_, i) => ({ k: i % 2 ? 'ai' : 'me', text: `第 ${from + i} 句`, at: T0 + (from + i) * 60e3 }));

test('档案取最近几条：按时间排、只要清空之后的、去掉档案自己的字段', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-fill-'));
  try {
    const a = createArchive({ dir: top });
    await a.append('x', said(300), { agent: 'claude', native: 'n1' });
    const all = await a.recent('x', { limit: 50 });
    assert.equal(all.length, 50);
    assert.equal(all.at(-1).text, '第 299 句');
    assert.ok(all.every((x, i) => !i || x.at > all[i - 1].at), '按时间排');
    assert.deepEqual(Object.keys(all[0]).sort(), ['at', 'k', 'text']);
    const after = await a.recent('x', { since: T0 + 280 * 60e3, limit: 50 });
    assert.equal(after.length, 19, '清空之后的才要');
  } finally { await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 }); }
});

test('历史以本地记录为准：取档案最近 FILL 条，Agent 记录里档案已有的不重复，档案之后的补上', async () => {
  const driver = (opts, emit) => ({ kind: 'claude', id: () => 'n1', async start() {}, async history() { return said(4, 296); }, send() {}, answer() { return false; }, interrupt() {}, close() {} });
  const earlier = said(300);
  const s = createSession({ id: 'x', agent: 'claude', options: { cwd: '/tmp', resume: 'n1', earlier }, drivers: { claude: driver }, log: () => {} });
  await s.start();
  const items = s.snapshot().items;
  assert.equal(items.length, FILL, `补到 ${FILL} 条`);
  assert.equal(items.at(-1).text, '第 299 句');
  assert.equal(new Set(items.map(x => x.text)).size, items.length, '没有重复');
  s.close();
  // 清空过：档案里只剩清空之后的，就只补那几条
  const s2 = createSession({ id: 'y', agent: 'claude', options: { cwd: '/tmp', resume: 'n1', earlier: said(10, 286) }, drivers: { claude: driver }, log: () => {} });
  await s2.start();
  assert.equal(s2.snapshot().items.length, 14);
  s2.close();
  // Agent 记录再长也以档案为准（Agent 记录里更早的不替换档案）
  const long = (opts, emit) => ({ ...driver(opts, emit), async history() { return said(FILL + 10, 100); } });
  const s3 = createSession({ id: 'z', agent: 'claude', options: { cwd: '/tmp', resume: 'n1', earlier }, drivers: { claude: long }, log: () => {} });
  await s3.start();
  assert.equal(s3.snapshot().items[0].text, `第 ${300 - FILL} 句`);
  s3.close();
  // 档案之后在 CatBox 外头接着聊过的（Agent 记录里更晚、带时间）：补在后面
  const later = (opts, emit) => ({ ...driver(opts, emit), async history() { return said(6, 298); } });
  const s4 = createSession({ id: 'w', agent: 'claude', options: { cwd: '/tmp', resume: 'n1', earlier }, drivers: { claude: later }, log: () => {} });
  await s4.start();
  assert.deepEqual(s4.snapshot().items.slice(-4).map(x => x.text), ['第 300 句', '第 301 句', '第 302 句', '第 303 句']);
  assert.equal(s4.snapshot().items.at(-1).text, '第 303 句');
  assert.equal(new Set(s4.snapshot().items.map(x => x.text)).size, s4.snapshot().items.length, '没有重复');
  s4.close();
});

test('Codex / ACP 历史不带时间戳时，往前补档案不贴出双份重复消息', async () => {
  const full = said(10, 0);
  // 模拟 Codex / ACP 重放：和档案尾部 4 条内容相同但没有 at 字段
  const noTs = full.slice(-4).map(({ k, text }) => ({ k, text }));
  const driver = (opts, emit) => ({ kind: 'acp', id: () => 'a1', async start() {}, async history() { return noTs; }, send() {}, answer() { return false; }, interrupt() {}, close() {} });
  const s = createSession({ id: 'acp-dedup', agent: 'antigravity', options: { cwd: '/tmp', resume: 'a1', earlier: full }, drivers: { antigravity: driver }, log: () => {} });
  await s.start();
  const items = s.snapshot().items;
  assert.equal(items.length, 10, '合并后仍是 10 条，不能贴成 14 条');
  assert.deepEqual(items.map(x => x.text), full.map(x => x.text));
  s.close();
});

test('跨 Agent 对话重启/清缓存后仍保住完整历史；会话丢失与搬家不算 /clear；ensure 失败不丢 handoff', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-histguard-')), home = path.join(top, 'home');
  const self = path.join(top, 'self'), proj = path.join(top, 'proj'), handoffs = path.join(home, 'handoffs');
  try {
    await mkdir(home, { recursive: true }); await mkdir(self, { recursive: true }); await mkdir(proj, { recursive: true });
    await writeFile(path.join(home, 'roots.json'), JSON.stringify([{ id: 'proj', dir: proj }]));
    const tree = createTree({ home, self: { id: 'catbox', dir: self, name: '平台' } });
    let storeData = null;
    const agents = createAgents({ store: { read: async f => storeData ?? f, write: async v => { storeData = v; } }, workDir: home, models: async () => ({}), has: () => true });
    const chats = createChats({ file: path.join(home, 'chats.json'), tree, agents });

    // 1. 会话丢失（lost）或换新编号都不应推进 clearedAt
    await chats.setNative('proj', 'claude', 'aaaaaaaa-1111', proj);
    await chats.setNative('proj', 'claude', '', proj); // lost: true
    assert.equal((await chats.resolve('proj')).spec.clearedAt, 0, '会话丢失不算 /clear');
    await chats.setNative('proj', 'claude', 'bbbbbbbb-2222', proj);
    await chats.setNative('proj', 'claude', 'cccccccc-3333', `${proj}-moved`); // movedFrom
    assert.equal((await chats.resolve('proj')).spec.clearedAt, 0, '目录搬家不算 /clear');

    // 2. 换 Agent 时若 ensure 失败，不能提前删掉 handoff
    let failEnsure = true;
    const reply = (status, j) => ({ ok: status < 300, status, json: async () => j });
    const chat = {
      term: async api => {
        if (api === 'sessions') return reply(200, { sessions: [{ id: 'proj', kind: 'chat', native: 'cccccccc-3333', phase: 'done', queued: [] }] });
        if (api === 'agent/snapshot') return reply(200, { agent: 'claude', items: [{ k: 'me', text: '测试', at: Date.now() }] });
        return reply(200, {});
      },
      ensure: async () => (failEnsure ? { ok: false, status: 500, error: '起不来' } : { ok: true, kind: 'chat' }),
      logFor: async () => null,
    };
    const sw = createSwitch({ agents, chat, store: chats, dir: handoffs, wait: 1 });
    await assert.rejects(() => sw.move('proj', 'codex'), /起不来/);
    const kept = (await chats.resolve('proj')).spec;
    assert.deepEqual([kept.agent, kept.handoff || ''], ['claude', ''], '目标起不来：照旧用原来的 Agent，交接稿作废');

    // 3. ensure 成功后 doneHandoff 记进 trail；之后重开/重启对话服务时 keepHistory 仍为 true
    failEnsure = false;
    await sw.move('proj', 'codex');
    const afterRestart = await chats.resolve('proj');
    assert.equal(afterRestart.spec.keepHistory, true, '换过 Agent 的对话重启后仍保住跨 Agent 历史');

    // 缓存丢失时，keepHistory: true 应回退到平台跨 Agent 档案（earlier）而不是残缺的单家 old
    const crossArchive = said(6, 0);
    const partialSingle = [{ k: 'me', text: '单家旧历史', at: T0 - 999e3 }];
    const drv = (opts, emit) => ({ kind: 'codex', id: () => 'x1', async start() {}, async history() { return partialSingle; }, send() {}, answer() { return false; }, interrupt() {}, close() {} });
    const s = createSession({ id: 'proj', agent: 'codex', cachedItems: [], options: { cwd: proj, resume: 'x1', keepHistory: true, earlier: crossArchive }, drivers: { codex: drv }, log: () => {} });
    await s.start();
    assert.deepEqual(s.snapshot().items.map(x => x.text), crossArchive.map(x => x.text), '无缓存时用跨 Agent 档案而非单家旧历史');
    s.close();

    // 4. 真正 /clear（reset）之后，clearedAt 生效且 keepHistory 恢复为 false
    await chats.reset('proj');
    const afterClear = await chats.resolve('proj');
    assert.ok(afterClear.spec.clearedAt > 0, '真正 /clear 记下 clearedAt');
    assert.ok(!afterClear.spec.keepHistory, '/clear 后不再继承旧跨 Agent 历史');

    // 5. 主动 close() 后，底层进程迟到的 exit（退出码 143）绝不能再写进对话条目或覆盖缓存
    let lateEmit = null;
    let persistedAfterClose = 0;
    const lateDrv = (opts, emit) => { lateEmit = emit; return { kind: 'claude', id: () => 'c1', async start() {}, async history() { return [{ k: 'me', text: 'hi', at: T0 }]; }, send() {}, answer() { return false; }, interrupt() {}, close() {} }; };
    const s2 = createSession({ id: 'late-exit', agent: 'claude', options: { cwd: proj }, drivers: { claude: lateDrv }, onItems: () => { persistedAfterClose++; }, log: () => {} });
    await s2.start();
    s2.close();
    const afterClose = persistedAfterClose;
    // 存盘是 400ms 防抖：换成手动时钟，迟到的 exit 之后把时钟拨过防抖，有排着的存盘就一定已经跑了
    test.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
    try {
      lateEmit({ t: 'exit', error: '退出码 143' });
      test.mock.timers.tick(1000);
    } finally { test.mock.timers.reset(); }
    assert.ok(!s2.snapshot().items.some(x => /退出码 143/.test(x.text || '')), '主动关闭后不把退出码 143 塞进条目');
    assert.equal(persistedAfterClose, afterClose, '主动关闭后迟到的 exit 不触发缓存覆写');
  } finally {
    await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 });
  }
});

test('起来后第一句：按本地记录把上次回复之后没人回的话、交接稿位置附在前面，只附一次，对话页上还是原话', async () => {
  const got = [];
  const driver = () => ({ kind: 'claude', id: () => 'n2', async start() {}, async history() { return []; }, send(t) { got.push(t); }, answer() { return false; }, interrupt() {}, close() {} });
  // 本地记录：上一家（Antigravity）回过一次，之后用户又说了两句，它停下、退出了
  const earlier = [
    { k: 'me', text: '先修离线', at: T0 }, { k: 'ai', text: '修好了', at: T0 + 1e3 },
    { k: 'me', text: '底下的时间不对', at: T0 + 2e3 }, { k: 'tools', list: ['跑命令'], at: T0 + 3e3 },
    { k: 'me', text: '给所有模板加概览页', at: T0 + 4e3 }, { k: 'note', text: '已停下', at: T0 + 5e3 }, { k: 'note', text: 'Agent 退出了', at: T0 + 6e3 },
  ];
  const s = createSession({ id: 'h', agent: 'claude', options: { cwd: '/tmp', earlier, keepHistory: true, handoff: '先读交接稿 /tmp/x.md' }, drivers: { claude: driver }, log: () => {} });
  await s.start();
  s.send('继续');
  assert.match(got[0], /先读交接稿 \/tmp\/x\.md/);
  assert.match(got[0], /1\. 底下的时间不对\n2\. 给所有模板加概览页/);
  assert.match(got[0], /【用户这次说的】\n继续$/);
  assert.ok(!got[0].includes('先修离线'), '回过的不再补');
  assert.equal(s.snapshot().items.at(-1).text, '继续', '对话页上是原话');
  s.send('再看看');
  assert.equal(got[1], '再看看', '只附一次');
  s.close();
  // 上次都回过、接着同一段（它自己的记录里有）：原话照发
  const plain = [];
  const s2 = createSession({ id: 'h2', agent: 'claude', options: { cwd: '/tmp', earlier: earlier.slice(0, 2), resume: 'n2' }, drivers: { claude: () => ({ ...driver(), async history() { return earlier.slice(0, 2); }, send(t) { plain.push(t); } }) }, log: () => {} });
  await s2.start();
  s2.send('你好');
  assert.deepEqual(plain, ['你好']);
  s2.close();
  // 接上去却是新的一段（Agent 自己的记录是空的）、也没有交接稿：它不记得前面，把最近的往来附上，不然它会当成新对话
  const fresh = [];
  const s4 = createSession({ id: 'h4', agent: 'claude', options: { cwd: '/tmp', earlier: earlier.slice(0, 2), resume: 'n2' }, drivers: { claude: () => ({ ...driver(), send(t) { fresh.push(t); } }) }, log: () => {} });
  await s4.start();
  s4.send('接着做。');
  assert.match(fresh[0], /新开的一段/);
  assert.match(fresh[0], /用户：先修离线\n\n你：修好了/);
  assert.match(fresh[0], /【用户这次说的】\n接着做。$/);
  s4.close();
  // 接着同一段、它自己的记录里有那句（被打断的那一轮它收到过）：不再补，免得把那件事再做一遍
  const again = [];
  const heard = [{ k: 'me', text: '底下的时间不对' }, { k: 'me', text: '【平台补充】…\n\n【用户这次说的】\n给所有模板加概览页' }];
  const s3 = createSession({ id: 'h3', agent: 'claude', options: { cwd: '/tmp', earlier, resume: 'n2' }, drivers: { claude: () => ({ ...driver(), async history() { return heard; }, send(t) { again.push(t); } }) }, log: () => {} });
  await s3.start();
  s3.send('接着做。');
  assert.deepEqual(again, ['接着做。'], '它收到过的不补');
  s3.close();
});

test('Agent 重放的历史没有时间、还重复：本地记录有就不掺进来，不会按现在的时间再记一遍', async () => {
  const earlier = said(10, 0);
  const replay = [...earlier, ...earlier.slice(-3)].map(({ k, text }) => ({ k, text }));   // ACP 重放：不带时间、末尾重复
  const driver = () => ({ kind: 'acp', id: () => 'a2', async start() {}, async history() { return replay; }, send() {}, answer() { return false; }, interrupt() {}, close() {} });
  const s = createSession({ id: 'r', agent: 'antigravity', options: { cwd: '/tmp', earlier, resume: 'a2' }, drivers: { antigravity: driver }, log: () => {} });
  await s.start();
  const items = s.snapshot().items;
  assert.deepEqual(items.map(x => x.text), earlier.map(x => x.text));
  assert.ok(items.every(x => x.at), '条条都带原来的时间');
  s.close();
});

test('档案里的条目后来变了（提问答完了）：重开读回来一条只要最后那版，不一条变几条；没答完的旧提问不让新起的对话卡在「问你问题」', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-fill-ask-'));
  try {
    const a = createArchive({ dir: top });
    const ask = { k: 'ask', kind: 'question', questions: [{ q: '换哪个？' }], at: T0 + 5e3 };
    await a.append('x', [...said(2), { ...ask, done: false }], { agent: 'claude', native: 'n1' });
    await a.append('x', [...said(2), { ...ask, done: true }, { k: 'ai', text: '好', at: T0 + 9e3 }], { agent: 'claude', native: 'n1' });
    const back = await a.recent('x', { limit: 50 });
    assert.equal(back.filter(x => x.k === 'ask').length, 1, '提问只一条');
    assert.equal(back.find(x => x.k === 'ask').done, true, '是答完的那版');
    // 档案里只记到没答完（答之前进程就没了）：新起的对话不停在「问你问题」
    const driver = () => ({ kind: 'claude', id: () => 'n1', async start() {}, async history() { return []; }, send() {}, answer() { return false; }, interrupt() {}, close() {} });
    const s = createSession({ id: 'x', agent: 'claude', options: { cwd: '/tmp', resume: 'n1', earlier: [...said(2), { ...ask, done: false }] }, drivers: { claude: driver }, log: () => {} });
    await s.start();
    assert.notEqual(s.phase, 'ask');
    s.close();
  } finally { await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 }); }
});

test('换模型后底下重起，却落到了新的一段（它自己的记录是空的）：下一句前附上最近的往来', async () => {
  const got = [];
  let boots = 0;
  const earlier = [{ k: 'me', text: '把测试跑完', at: T0 }, { k: 'ai', text: '跑到第二项了', at: T0 + 1e3 }];
  const driver = () => {
    const n = ++boots;
    return { kind: 'claude', id: () => `n${n}`, async start() {}, async history() { return n === 1 ? earlier : []; }, send(t) { got.push(t); }, answer() { return false; }, interrupt() {}, close() {} };
  };
  const s = createSession({ id: 'sw', agent: 'claude', options: { cwd: '/tmp', earlier, resume: 'n1' }, drivers: { claude: driver }, log: () => {} });
  await s.start();
  s.retune({ model: 'sonnet', effort: 'low' });
  assert.equal(boots, 1, '闲着换模型不提前重起');
  s.send('接着做。');
  for (const end = Date.now() + 5000; !(boots === 2 && got.length === 1);) { if (Date.now() > end) assert.fail('等不到：底下重起完'); await new Promise(r => setTimeout(r, 5)); }
  assert.equal(boots, 2, '发下一句时底下重起了');
  assert.match(got[0], /新开的一段/);
  assert.match(got[0], /你：跑到第二项了/);
  s.close();
});

test('按停停下的重开后只有一行「已停下」：Agent 自己记的那次打断不再补一行；后来在外头打断的照补', async () => {
  const earlier = [{ k: 'me', text: '跑十遍', at: T0 }, { k: 'ai', text: '好', at: T0 + 1000 }, { k: 'note', text: '已停下', at: T0 + 9000 }];
  const open = async history => {
    const driver = () => ({ kind: 'claude', id: () => 'n1', async start() {}, async history() { return history; }, send() {}, answer() { return false; }, interrupt() {}, close() {} });
    const s = createSession({ id: 'x', agent: 'claude', options: { cwd: '/tmp', resume: 'n1', earlier }, drivers: { claude: driver }, log: () => {} });
    await s.start(); const notes = s.snapshot().items.filter(x => x.k === 'note').map(x => x.text); s.close(); return notes;
  };
  assert.deepEqual(await open([{ k: 'note', text: '已打断', at: T0 + 8900 }]), ['已停下']);
  assert.deepEqual(await open([{ k: 'note', text: '已打断', at: T0 + 8900 }, { k: 'me', text: '外头说的', at: T0 + 60e3 }, { k: 'note', text: '已打断', at: T0 + 70e3 }]), ['已停下', '已打断']);
});
