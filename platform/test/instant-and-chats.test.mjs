// 对话秒开缓存、后台预热排队、目录搬家自动续接与换 Agent 交接链路测试
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, readdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createTerm } from '../lib/term/service.mjs';
import { createSession } from '../lib/agent/session.mjs';
import { secsToEtime } from '../lib/os.mjs';
import { ensureClaudeResume } from '../lib/agent/drivers/claude.mjs';
import { logDirName } from '../lib/agent/transcript.mjs';
import { createTree } from '../core/tree.mjs';
import { createChats as createTalks, earlier } from '../core/chats.mjs';
import { createSwitch } from '../lib/agent/switch.mjs';
import { createAgents } from '../lib/agent/agents.mjs';
import { until } from './_until.mjs';


// 读 SSE 流前 n 条 data 消息
async function readSse(url, headers, count = 1, timeoutMs = 20000) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  const out = [];
  try {
    const r = await fetch(url, { headers, signal: ac.signal });
    const reader = r.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    while (out.length < count) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      // 只解析收完整的（以空行结尾的）几段，最后半截留到下次
      const parts = buf.split('\n\n');
      buf = parts.pop();
      for (const chunk of parts) {
        const line = chunk.split('\n').find(l => l.startsWith('data: '));
        if (line) out.push(JSON.parse(line.slice(6)));
      }
      if (out.length >= count) break;
    }
  } catch (e) {
    if (e.name !== 'AbortError') throw e;
    assert.fail(`等不到：${url} 的 ${count} 条推送，只收到 ${out.length} 条`);
  } finally {
    clearTimeout(timer);
    ac.abort();
  }
  return out;
}

test('秒开缓存：重开带缓存对话在驱动冷启动前毫秒级返回并先出历史，预热期发消息自动排队送达', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-instant-')), run = path.join(top, 'run');
  // 命令行起好没有由测试放行：放行前就回得来，才是没等它
  let booted = Promise.resolve(), letBoot = () => {};
  const sent = [];
  const historyItems = [
    { k: 'me', text: '上次聊到哪了' },
    { k: 'ai', text: '做到秒开优化了' },
  ];
  const slowDriver = (opts, emit) => ({
    kind: 'acp',
    id: () => opts.resume || 'nat-11111111',
    async start() {
      await booted;
      emit({ t: 'id', id: opts.resume || 'nat-11111111' });
    },
    async history() { return historyItems; },
    send(text) {
      sent.push(text);
      emit({ t: 'ai', text: `收到：${text}` });
      emit({ t: 'turn', phase: 'done' });
    },
    interrupt() {},
    close() {},
  });
  const svc = await createTerm({
    port: 0, runtimeDir: run,
    resolve: async () => ({ cwd: top, spec: { agent: 'antigravity', resume: 'nat-11111111' } }),
    drivers: { antigravity: slowDriver },
  });
  const base = `http://127.0.0.1:${svc.port}`;
  const auth = { Authorization: `Bearer ${svc.token}`, 'Content-Type': 'application/json' };
  try {
    // 1. 首次打开：加载权威历史并落盘缓存
    const r1 = await fetch(`${base}/api/open?id=catbox`, { method: 'POST', headers: auth, body: JSON.stringify({ page: 'chat' }) });
    assert.equal(r1.status, 200);
    await fetch(`${base}/api/close?id=catbox`, { method: 'POST', headers: auth, body: '{}' });

    // 2. 底层 CLI 还没起好：用 bg:true 打开照样马上回，且 SSE 首包即含历史
    booted = new Promise(r => { letBoot = r; });
    const r2 = await fetch(`${base}/api/open?id=catbox`, { method: 'POST', headers: auth, body: JSON.stringify({ page: 'chat', bg: true }), signal: AbortSignal.timeout(10000) });
    const j2 = await r2.json();
    assert.equal(r2.status, 200);
    assert.equal(j2.warming, true);
    assert.equal(j2.cached, 2);

    const first = await readSse(`${base}/api/agent/stream?id=catbox`, { Authorization: `Bearer ${svc.token}` }, 1);
    assert.equal(first[0].op, 'reset');
    assert.equal(first[0].warming, true);
    assert.deepEqual(first[0].items.map(x => x.text), ['上次聊到哪了', '做到秒开优化了']);

    // 3. 趁着还在预热（warming=true）立刻发一句话：应马上被接收并排队，等冷启动完自动送出
    const rSend = await fetch(`${base}/api/agent/send?id=catbox`, { method: 'POST', headers: auth, body: JSON.stringify({ text: '趁热打铁' }) });
    assert.equal(rSend.status, 200);
    assert.deepEqual(sent, [], '驱动还没起完时先排队');
    letBoot();

    await until(() => sent.length > 0, '驱动起完后送出排队的那句');
    assert.deepEqual(sent, ['趁热打铁'], '驱动起完后自动送达排队消息');
    const snap = await (await fetch(`${base}/api/agent/snapshot?id=catbox`, { headers: { Authorization: `Bearer ${svc.token}` } })).json();
    assert.ok(snap.items.some(x => x.k === 'me' && x.text === '趁热打铁'));
    assert.ok(snap.items.some(x => x.k === 'ai' && x.text === '收到：趁热打铁'));

    // 4. clearCache=true 关闭后再开，不应读到旧缓存
    await fetch(`${base}/api/close?id=catbox`, { method: 'POST', headers: auth, body: JSON.stringify({ clearCache: true }) });
    const r3 = await fetch(`${base}/api/open?id=catbox`, { method: 'POST', headers: auth, body: JSON.stringify({ page: 'chat', bg: true }) });
    const j3 = await r3.json();
    assert.equal(j3.cached, 0);
  } finally {
    letBoot();
    await svc.close();
  }
});

test('秒开缓存边界：新开对话（无 resume）不误读旧会话缓存；缓存里未回答的 ask 标记为已结束', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-cache-edge-')), run = path.join(top, 'run');
  let resumeId = 'old-11111111';
  const driver = (opts, emit) => ({
    kind: 'claude',
    id: () => opts.resume || 'new-22222222',
    async start() { emit({ t: 'id', id: opts.resume || 'new-22222222' }); },
    async history() { return opts.resume ? [{ k: 'me', text: '旧话' }, { k: 'ask', id: 'a1', kind: 'permission', title: '权限', done: false }] : []; },
    send() {}, interrupt() {}, close() {},
  });
  const svc = await createTerm({
    port: 0, runtimeDir: run,
    resolve: async () => ({ cwd: top, spec: { agent: 'claude', ...(resumeId ? { resume: resumeId } : {}) } }),
    drivers: { claude: driver },
  });
  const base = `http://127.0.0.1:${svc.port}`;
  const auth = { Authorization: `Bearer ${svc.token}`, 'Content-Type': 'application/json' };
  try {
    await fetch(`${base}/api/open?id=p1`, { method: 'POST', headers: auth, body: JSON.stringify({ page: 'chat' }) });
    await fetch(`${base}/api/close?id=p1`, { method: 'POST', headers: auth, body: '{}' });

    // 同会话恢复：命中缓存，但旧 ask 卡片自动置 done=true
    const s = createSession({ id: 'x', agent: 'claude', drivers: { claude: driver }, cachedItems: [{ k: 'ask', id: 'a1', done: false }] });
    assert.equal(s.snapshot().items[0].done, true);

    // 模拟 reset（无 resume）：即使缓存文件还在也不复用旧会话缓存
    resumeId = '';
    const r2 = await fetch(`${base}/api/open?id=p1`, { method: 'POST', headers: auth, body: JSON.stringify({ page: 'chat', bg: true }) });
    const j2 = await r2.json();
    assert.equal(j2.cached, 0);
  } finally {
    await svc.close();
  }
});

test('会话容错：续接旧会话报目录不存在（ENOENT）时自动降级新开一段', async () => {
  const seen = [];
  const driver = opts => ({
    kind: 'acp',
    id: () => opts.resume || 'fresh-99999999',
    async start() {
      seen.push(opts.resume || '');
      if (opts.resume) throw new Error('ENOENT: no such file or directory, chdir /old/gone');
    },
    async history() { return []; },
    send() {}, interrupt() {}, close() {},
  });
  // 原来那段说过话（平台档案里有），接不上就要提
  const s = createSession({ id: 'catbox', agent: 'antigravity', options: { cwd: '/new/path', resume: 'stale-11111111', earlier: [{ k: 'me', text: '之前说的', at: 1 }] }, drivers: { antigravity: driver }, log: () => {} });
  await s.start();
  assert.deepEqual(seen, ['stale-11111111', '']);
  assert.equal(s.phase, 'idle');
  assert.ok(s.snapshot().items.some(x => x.k === 'note' && /新开了一段/.test(x.text)));
  s.close();
});

test('会话容错：接不上旧会话、新开的还没编号时，报给宿主把旧编号划掉', async () => {
  const natives = [];
  const driver = opts => ({
    kind: 'claude',
    id: () => opts.resume || '',
    async start() { if (opts.resume) throw new Error('No conversation found with session ID: ' + opts.resume); },
    async history() { return []; },
    send() {}, interrupt() {}, close() {},
  });
  const s = createSession({ id: 'catbox', agent: 'claude', options: { cwd: '/x', resume: 'stale-11111111' }, drivers: { claude: driver }, onNative: n => natives.push(n), log: () => {} });
  await s.start();
  assert.deepEqual(natives, [''], '报了空编号');
  s.close();
});

test('交接过来还没说过话：热重载不去接不存在的编号，接不上时吐的 error_during_execution 也不进对话', async () => {
  const boots = [];
  const driver = (opts, emit) => {
    boots.push({ ...opts });
    return {
      kind: 'claude',
      id: () => opts.resume || opts.sessionId || '',
      async start() {
        // 像 claude --resume 一个没有记录的编号：先吐一条出错的结果，再退出
        if (opts.resume) { emit({ t: 'turn', phase: 'error', error: 'error_during_execution' }); throw new Error('No conversation found with session ID: ' + opts.resume); }
      },
      async history() { return []; },
      send() { emit({ t: 'turn', phase: 'run' }); }, interrupt() {}, close() {},
    };
  };
  const handed = [{ k: 'me', text: '别家 Agent 时说的话' }, { k: 'ai', text: '别家 Agent 的回答' }];
  const s = createSession({ id: 'life.reading', agent: 'claude', options: { cwd: '/tmp', sessionId: 'pre-9444b0b9' }, cachedItems: handed, drivers: { claude: driver }, log: () => {} });
  await s.start();
  s.reload('技能目录更新');
  s.send('第一句');
  // 重起完才把排着的那句送下去（送下去驱动就报在干活）
  await until(() => boots.length >= 2 && s.phase === 'run', '重载后重起完、送出第一句');
  assert.equal(boots[1].resume || '', '', '没在这个 Agent 底下说过话，不该拿预分配的编号去 --resume');
  assert.equal(boots[1].sessionId, 'pre-9444b0b9');

  // 真接不上的情形（比如原来就记着一个已没了的编号）：降级新开，原始错误不进对话
  const s2 = createSession({ id: 'x', agent: 'claude', options: { cwd: '/tmp', resume: 'gone-11111111' }, drivers: { claude: driver }, log: () => {} });
  await s2.start();
  s2.reload('技能目录更新');
  s2.send('接着说');
  await until(() => s2.phase === 'run', '重载后重起完、送出那句');
  const notes = s2.snapshot().items.filter(x => x.k === 'note').map(x => x.text);
  assert.ok(!notes.some(t => /error_during_execution|出错/.test(t)), notes.join(' / '));
  assert.notEqual(s2.phase, 'gone');
  assert.equal(boots.at(-1).resume || '', '', '找不到过一次的编号，重载时不再去接');
  s.close(); s2.close();
});

test('目录搬家优先原地续接：保留旧会话编号尝试续接，成功则更新目录，真换新会话时才归档进 past', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-move-')), home = path.join(top, 'home');
  const self = path.join(top, 'self'), dirA = path.join(top, 'old-proj'), dirB = path.join(top, 'new-proj');
  await mkdir(home, { recursive: true }); await mkdir(self, { recursive: true }); await mkdir(dirA, { recursive: true }); await mkdir(dirB, { recursive: true });
  await writeFile(path.join(home, 'roots.json'), JSON.stringify([{ id: 'proj', dir: dirA }]));
  const tree = createTree({ home, self: { id: 'catbox', dir: self, name: '平台' } });
  const fakeAgents = { first: async () => ({ id: 'antigravity', sure: true }), shell: async want => ({ id: want || 'antigravity', tune: {}, start: 'agy', resume: '' }) };
  const talks = createTalks({ file: path.join(home, 'talks.json'), tree, agents: fakeAgents });

  assert.equal(await talks.setNative('proj', 'antigravity', 'aaaa1111-2222', dirA), true);
  assert.equal((await talks.resolve('proj')).spec.resume, 'aaaa1111-2222');

  // 项目搬家到 dirB：resolve 仍保留旧 resume，交给驱动优先续接，不强行清空历史
  await writeFile(path.join(home, 'roots.json'), JSON.stringify([{ id: 'proj', dir: dirB }]));
  const w = await talks.resolve('proj');
  assert.equal(w.cwd, dirB);
  assert.equal(w.spec.resume, 'aaaa1111-2222');

  // 续接成功：setNative 报回原会话编号和新目录，仅更新 nativeDirs，不记入 past
  assert.equal(await talks.setNative('proj', 'antigravity', 'aaaa1111-2222', dirB), true);
  let book = await talks.all();
  assert.equal(book.proj.nativeDirs.antigravity, dirB);
  assert.equal(book.proj.past, undefined);

  // 若项目再搬回 dirA 且驱动真接不上降级开了新会话：setNative 报新编号时才把旧编号归档进 past
  await writeFile(path.join(home, 'roots.json'), JSON.stringify([{ id: 'proj', dir: dirA }]));
  assert.equal(await talks.setNative('proj', 'antigravity', 'bbbb3333-4444', dirA), true);
  book = await talks.all();
  assert.equal(book.proj.natives.antigravity, 'bbbb3333-4444');
  assert.equal(book.proj.past.length, 1);
  assert.equal(book.proj.past[0].natives.antigravity, 'aaaa1111-2222');
  assert.equal(book.proj.past[0].movedFrom, dirB);
  assert.equal(book.proj.past[0].movedTo, dirA);
});

test('Claude 跨目录续接：ensureClaudeResume 自动将旧目录会话文件软链到新目录', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-claude-move-'));
  const dirA = path.join(top, 'old-proj'), dirB = path.join(top, 'new-proj'), root = path.join(top, 'claude-projects');
  await mkdir(dirA, { recursive: true }); await mkdir(dirB, { recursive: true });
  const oldLogDir = path.join(root, logDirName(await realpath(dirA)));
  await mkdir(oldLogDir, { recursive: true });
  const sid = '11112222-3333-4444-5555-666677778888';
  const oldFile = path.join(oldLogDir, `${sid}.jsonl`);
  await writeFile(oldFile, '{"type":"user","message":{"content":"hello"}}\n');

  const linked = await ensureClaudeResume(sid, dirB, root);
  const expected = path.join(root, logDirName(await realpath(dirB)), `${sid}.jsonl`);
  assert.equal(linked, expected);
  assert.equal((await stat(expected)).isFile(), true);
  assert.equal(await readFile(expected, 'utf8'), '{"type":"user","message":{"content":"hello"}}\n');
});

test('新建的对话目录不接同一路径上以前的会话（归档后再建同名对话是空的）；登记已有目录照样接上', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-fresh-')), home = path.join(top, 'home'), fakeHome = path.join(top, 'user');
  const self = path.join(top, 'self'), up = path.join(top, 'up');
  await mkdir(home, { recursive: true }); await mkdir(self, { recursive: true }); await mkdir(up, { recursive: true });
  await writeFile(path.join(home, 'roots.json'), JSON.stringify([{ id: 'up', dir: up }]));
  const tree = createTree({ home, self: { id: 'catbox', dir: self, name: '平台' } });
  const fakeAgents = { first: async () => ({ id: 'claude', sure: true }), shell: async want => ({ id: want || 'claude', tune: {}, start: 'claude', resume: 'claude -r' }) };
  const talks = createTalks({ file: path.join(home, 'talks.json'), tree, agents: fakeAgents, home: fakeHome });
  // 同一路径上有一段旧 Claude 会话（就是归档掉的那段对话留在 Claude 自己那边的记录）
  const oldSession = async (dir, sid) => {
    const logs = path.join(fakeHome, '.claude', 'projects', dir.replace(/[^A-Za-z0-9]/g, '-'));
    await mkdir(logs, { recursive: true });
    await writeFile(path.join(logs, `${sid}.jsonl`), JSON.stringify({ type: 'user', cwd: dir }) + '\n');
  };
  const add = j => tree.add({ parent: 'up', ...j, fresh: x => talks.markAdopted(x) });

  await oldSession(path.join(up, '新对话'), 'aaaaaaaa-1111-2222-3333-444444444444');
  const fresh = await add({ name: '新对话' });
  assert.equal((await talks.resolve(fresh)).spec.resume || '', '', '新建的目录不该接回旧会话');
  assert.equal((await talks.all())[fresh]?.natives, undefined);

  // 用户把已有的目录登记成对话：以前在命令行里聊过的那段照样接上
  const had = path.join(up, '老目录');
  await mkdir(had, { recursive: true });
  await oldSession(had, 'bbbbbbbb-1111-2222-3333-444444444444');
  const kept = await add({ name: '老目录', dir: had });
  assert.equal((await talks.resolve(kept)).spec.resume, 'bbbbbbbb-1111-2222-3333-444444444444');
});

test('earlier()：Codex 会话匹配中文空格目录并按日期倒序命中最新一段', async () => {
  const fakeHome = await mkdtemp(path.join(tmpdir(), 'catbox-earlier-'));
  const targetDir = '/tmp/我的 项目/视频 1';
  const d1 = path.join(fakeHome, '.codex/sessions/2026/12/09');
  const d2 = path.join(fakeHome, '.codex/sessions/2026/12/10');
  await mkdir(d1, { recursive: true }); await mkdir(d2, { recursive: true });
  await writeFile(path.join(d1, 'rollout-1-11111111-1111-1111-1111-111111111111.jsonl'), JSON.stringify({ payload: { cwd: targetDir } }) + '\n');
  await writeFile(path.join(d2, 'rollout-2-22222222-2222-2222-2222-222222222222.jsonl'), JSON.stringify({ payload: { cwd: targetDir } }) + '\n');
  const got = await earlier(targetDir, { home: fakeHome, days: 365 });
  assert.equal(got?.agent, 'codex');
  assert.equal(got?.native, '22222222-2222-2222-2222-222222222222');
});

test('一句没聊过就换 Agent：不写交接稿、没有要带去的话；档案读不出来的照旧写', async t => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-blank-')), home = path.join(top, 'home'), proj = path.join(top, 'proj'); t.after(() => rm(top, { recursive: true, force: true }));
  await mkdir(path.join(top, 'self'), { recursive: true }); await mkdir(home); await mkdir(proj); await writeFile(path.join(home, 'roots.json'), JSON.stringify([{ id: 'proj', dir: proj }]));
  let data = null; const tree = createTree({ home, self: { id: 'catbox', dir: path.join(top, 'self'), name: '平台' } }), agents = createAgents({ store: { read: async f => data ?? f, write: async v => { data = v; } }, workDir: home, models: async () => ({}), has: () => true });
  const talks = createTalks({ file: path.join(home, 'talks.json'), tree, agents }), handoffs = path.join(home, 'handoffs'), reply = (status, j) => ({ ok: status < 300, status, json: async () => j });
  let snap = reply(200, { agent: 'claude', native: 'aaaaaaaa-1111', items: [] });
  const chat = { term: async api => (api === 'sessions' ? reply(200, { sessions: [{ id: 'proj', kind: 'chat', phase: 'idle' }] }) : api === 'agent/snapshot' ? snap : reply(200, {})), ensure: async () => ({ ok: true, kind: 'chat' }), logFor: async () => null };
  const sw = createSwitch({ agents, chat, store: talks, dir: handoffs, wait: 1 });
  assert.equal((await sw.move('proj', 'codex')).agent, 'codex'); assert.equal(existsSync(handoffs), false);
  snap = reply(404, {}); await sw.move('proj', 'claude'); assert.equal(existsSync(handoffs), false, '建好从没打开过的也算没聊过');
  // 用户叫停以后再换：交接稿和带过去的那句都写明别自己接着做
  snap = reply(200, { agent: 'claude', native: 'aaaaaaaa-1111', phase: 'done', items: [{ k: 'me', text: '跑一遍长任务', at: 1, endAt: 2, broke: 'stop' }, { k: 'note', text: '已停下', at: 2 }] });
  await sw.move('proj', 'codex');
  const stopped = (await readdir(handoffs)).find(f => /^handoff-\d+\.md$/.test(f)), said = await readFile(path.join(handoffs, stopped), 'utf8');
  assert.match(said, /用户自己叫停的/); assert.doesNotMatch(said, /没做完的接着做完/);
  await rm(handoffs, { recursive: true, force: true }); await talks.setHandoff('proj', null); await sw.move('proj', 'claude'); await rm(handoffs, { recursive: true, force: true }); await talks.setHandoff('proj', null);
  snap = reply(500, {}); await sw.move('proj', 'codex'); assert.equal((await readdir(handoffs)).length, 1, '读不出来的不当成没聊过');
});

test('换 Agent 交接（switch.mjs）：Claude → Codex 写交接稿，换回 Claude 不复接旧会话而是在当前目录新开一段并带完整往来', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-switch-')), home = path.join(top, 'home');
  const self = path.join(top, 'self'), proj = path.join(top, 'proj'), handoffs = path.join(home, 'handoffs');
  await mkdir(home, { recursive: true }); await mkdir(self, { recursive: true }); await mkdir(proj, { recursive: true });
  await writeFile(path.join(home, 'roots.json'), JSON.stringify([{ id: 'proj', dir: proj }]));
  const tree = createTree({ home, self: { id: 'catbox', dir: self, name: '平台' } });
  let storeData = null;
  const agents = createAgents({
    store: { read: async f => storeData ?? f, write: async v => { storeData = v; } },
    workDir: home,
    models: async () => ({}),
    has: () => true,
  });
  const talks = createTalks({ file: path.join(home, 'talks.json'), tree, agents });
  await talks.setNative('proj', 'claude', 'cccccccc-1111', proj);

  const items = [
    { k: 'me', text: '把登录修一下', at: Date.now() - 5000 },
    { k: 'ai', text: '已经改好了 auth.mjs', at: Date.now() - 4000 },
  ];
  const opened = [];
  const reply = (status, j) => ({ ok: status < 300, status, json: async () => j });
  const chat = {
    term: async (api, { id } = {}) => {
      if (api === 'sessions') return reply(200, { sessions: [{ id: 'proj', kind: 'chat', phase: 'idle', native: 'cccccccc-1111' }] });
      if (api === 'agent/snapshot') return reply(200, { agent: 'claude', native: 'cccccccc-1111', items });
      if (api === 'close') return reply(200, {});
      return reply(404, {});
    },
    ensure: async id => { opened.push(id); return { ok: true, kind: 'chat' }; },
    logFor: async () => null,
  };
  const sw = createSwitch({ agents, chat, store: talks, dir: handoffs, wait: 1 });

  const r1 = await sw.move('proj', 'codex');
  assert.deepEqual(r1, { agent: 'codex', moved: true });
  assert.deepEqual(opened, ['proj']);
  const park1 = await talks.parkedOf('proj');
  assert.deepEqual(park1.parked, {}, '跨 Agent 切换不再停放旧会话');
  assert.equal(park1.trail.length, 1);
  const handoffBody = await readFile(park1.trail[0].file, 'utf8');
  assert.match(handoffBody, /把登录修一下/);
  assert.match(handoffBody, /auth\.mjs/);

  // Codex 记下新会话编号后再换回 Claude：不再复接旧的 cccccccc-1111，在当前目录新开一段并带上完整往来
  await talks.setNative('proj', 'codex', 'dddddddd-2222', proj);
  items.push({ k: 'me', text: '顺手补了单测', at: Date.now() + 1000 });
  const r2 = await sw.move('proj', 'claude');
  assert.deepEqual(r2, { agent: 'claude', moved: true });
  const resolved = await talks.resolve('proj');
  assert.notEqual(resolved.spec.resume, 'cccccccc-1111', '不再复接旧停放会话');
  assert.ok(resolved.spec.resume, '为新开一段分配了全新会话编号');
  assert.equal(resolved.spec.clearedAt, 0, '换回先前用过的 Agent 时仍可向前翻历史');
  const park2 = await talks.parkedOf('proj');
  const handoffBody2 = await readFile(park2.trail.at(-1).file, 'utf8');
  assert.match(handoffBody2, /把登录修一下/, '新交接稿包含完整近期往来');
  assert.match(handoffBody2, /顺手补了单测/);
});

test('旧的清空记录仍能挡住旧消息，之后归档的会话编号不改变清空时间', async () => {
  const { clearedOf } = await import('../core/chats.mjs');
  const past = [{ at: 100, trail: [] }, { at: 200, natives: { codex: 'old-codex' } }];
  assert.equal(clearedOf({ past }), 100);
  assert.equal(clearedOf({ past, clearedAt: 150 }), 150);
});

test('在跑的这一轮记下开始时间（刷新页面计时接着数）；停下时再按一次直接收掉', async t => {
  let stops = 0;
  const driver = (opts, emit) => ({
    kind: 'claude', id: () => 'sid-1', async start() {}, async history() { return []; },
    send() { emit({ t: 'turn', phase: 'run' }); }, interrupt() { stops++; }, close() {},
  });
  // 「隔一会儿再按」按 Date.now() 算：换成手动的钟，拨过去代替真等
  test.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  t.after(() => test.mock.timers.reset());
  const s = createSession({ id: 'stopper', agent: 'claude', options: { cwd: '/tmp' }, drivers: { claude: driver }, log: () => {} });
  await s.start();
  assert.equal(s.snapshot().runAt, 0);
  const before = Date.now();
  s.send('干活');
  const snap = s.snapshot();
  assert.ok(snap.runAt >= before && snap.runAt <= Date.now(), '开始跑时记下时间');
  assert.equal(snap.stopping, false);
  s.interrupt();
  assert.equal(stops, 1);
  assert.equal(s.snapshot().stopping, true, '按了停，大家都看得见在停');
  assert.equal(s.snapshot().runAt, snap.runAt, '在停时开始时间不变');
  s.interrupt();
  assert.notEqual(s.phase, 'gone', '紧接着连点不算第二次');
  test.mock.timers.tick(1600);
  s.interrupt();
  assert.equal(s.phase, 'gone', '隔一会儿再按：当场收掉');
});

test('在等一步本来就跑很久的命令：不算没动静；没在等的照常提示', async t => {
  // 看有没有动静靠定时器隔一会儿看一眼、按 Date.now() 累计：换成手动的钟和定时器，拨 700ms 代替真等
  test.mock.timers.enable({ apis: ['Date', 'setInterval'], now: Date.now() });
  t.after(() => test.mock.timers.reset());
  const t0 = Date.now(), mk = wait => (opts, emit) => ({
    kind: 'claude', id: () => 'sid-w', async start() {}, async history() { return []; },
    send() { emit({ t: 'turn', phase: 'run' }); emit({ t: 'tool', label: '跑命令 sleep' }); }, steps: () => [{ at: t0, ms: wait }], interrupt() {}, close() {},
  });
  const waiting = createSession({ id: 'w1', agent: 'claude', options: { cwd: '/tmp' }, drivers: { claude: mk(600000) }, stillMs: 200, log: () => {} });
  const plain = createSession({ id: 'w2', agent: 'claude', options: { cwd: '/tmp' }, drivers: { claude: mk(0) }, stillMs: 200, log: () => {} });
  await waiting.start(); await plain.start();
  waiting.send('等'); plain.send('等');
  for (let i = 0; i < 14; i++) test.mock.timers.tick(50);   // 一格一格拨（每 50ms 看一眼）
  try {
    assert.equal(waiting.snapshot().stuck, false, '长命令的期限之内不算卡住');
    assert.equal(plain.snapshot().stuck, true, '没在等的照常提示');
  } finally { waiting.close(); plain.close(); }
});

test('没动静时再看进程：手头这一步起的命令还在跑不算卡住，跑完了还没动静才提示；不边写边报的放宽一倍', async t => {
  test.mock.timers.enable({ apis: ['Date', 'setInterval'], now: Date.now() });
  t.after(() => test.mock.timers.reset());
  const row = (pid, ppid, etime) => ({ pid, ppid, etime, cmd: 'x' }), t0 = Date.now();
  const etime = born => { const s = Math.round((Date.now() - born) / 1000); return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`; };
  let asked = 0, cmd = true;
  const mk = (more = {}) => (_o, emit) => ({ kind: 'x', id: () => 'sid', async start() {}, async history() { return []; }, send() { emit({ t: 'turn', phase: 'run' }); emit({ t: 'tool', label: '跑命令' }); }, interrupt() {}, close() {}, ...more });
  const rows = async () => { asked++; return [row(10, 1, etime(t0 - 600000)), row(11, 10, etime(t0 - 590000)), ...(cmd ? [row(12, 10, etime(t0))] : [])]; };   // 11 是开场就起的服务，12 是这一步的命令
  const open = async driver => { const s = createSession({ id: 'w', agent: 'claude', options: { cwd: '/tmp' }, drivers: { claude: driver }, stillMs: 300000, rows, log: () => {} }); await s.start(); s.send('干活'); return s; };
  const run = await open(mk({ pid: () => 10, steps: () => [{ at: t0, ms: 0 }] })), slow = await open(mk({ sparse: true }));
  const pass = async ms => { for (let n = 0; n < ms; n += 15000) { test.mock.timers.tick(15000); await new Promise(r => setImmediate(r)); } };
  try {
    await pass(420000);
    assert.ok(asked > 0);
    assert.equal(run.snapshot().stuck, false, '命令还在跑');
    assert.equal(slow.snapshot().stuck, false, '不边写边报的 10 分钟才算');
    cmd = false;
    await pass(240000);
    assert.equal(run.snapshot().stuck, true, '命令没了、还没动静');
    assert.equal(slow.snapshot().stuck, true);
  } finally { run.close(); slow.close(); }
});

// 手动的钟跑一段对话：procs 是 Agent 底下的进程 [{ pid, from }]，steps 是手头没完的步；script(第几毫秒, emit) 中途说点什么。回第几分钟报的卡住（没报是 0）和日志
async function stuckAt(t, { procs = [], steps = [], sparse = false, script = () => {}, sleepAt = -1, sleepMs = 0, max = 20 }) {
  test.mock.timers.enable({ apis: ['Date', 'setInterval'], now: Date.now() });
  const t0 = Date.now(), logs = [], born = ms => secsToEtime((Date.now() - t0 - ms) / 1000);
  let emit;
  const driver = (_o, e) => { emit = e; return { kind: 'x', sparse, id: () => 'sid', pid: () => 10, steps: () => steps.map(x => ({ at: t0 + x.at, ms: x.ms || 0 })), async start() {}, async history() { return []; }, send() { e({ t: 'turn', phase: 'run' }); }, interrupt() {}, close() {} }; };
  const rows = async () => [{ pid: 10, ppid: 1, etime: born(-1000), cmd: 'agent' }, ...procs.map(p => ({ pid: p.pid, ppid: 10, etime: born(p.from), cmd: 'x' }))];
  const s = createSession({ id: 'k', agent: 'claude', options: { cwd: '/tmp' }, drivers: { claude: driver }, rows, log: l => logs.push(l) });
  try {
    await s.start(); s.send('干活');
    for (let ms = 0; ms < max * 60000; ms += 15000) {
      script(ms, emit);
      if (ms === sleepAt) test.mock.timers.setTime(Date.now() + sleepMs);   // 睡着：钟往前跳，定时器没跑
      test.mock.timers.tick(15000); await new Promise(r => setImmediate(r));
      if (s.snapshot().stuck) return { at: (ms + 15000) / 60000, logs };
    }
    return { at: 0, logs };
  } finally { s.close(); test.mock.timers.reset(); }
}
test('刚起好就发话、然后真卡死：跟着一起起来的服务、放到后台的都不算在跑，5 分钟就提示', async t => {
  assert.equal((await stuckAt(t, { procs: [{ pid: 11, from: -500 }, { pid: 12, from: 100 }] })).at, 5, '手头没有没完的步');
  assert.equal((await stuckAt(t, { procs: [{ pid: 11, from: 100 }, { pid: 12, from: 20000 }], steps: [{ at: 30000 }] })).at, 5, '这一步之前就起了的');
});
test('命令自己出过声再安静下来、电脑中间睡过：还在跑就不算卡住；最多认半小时', async t => {
  const cmd = { procs: [{ pid: 12, from: 1000 }], steps: [{ at: 500 }] };
  assert.equal((await stuckAt(t, { ...cmd, script: (ms, emit) => { if (ms === 60000) emit({ t: 'alive' }); } })).at, 0, '吐过输出的');
  assert.equal((await stuckAt(t, { ...cmd, sleepAt: 240000, sleepMs: 40 * 60000 })).at, 0, '睡着的时间不算');
  const long = await stuckAt(t, { ...cmd, max: 40 });
  assert.ok(long.at > 30 && long.at <= 31.5, `半小时后才提示：${long.at}`);
});
test('日志写实际等了多久', async t => {
  const r = await stuckAt(t, { sparse: true });
  assert.equal(r.at, 10);
  assert.match(r.logs.at(-1), / 10 分钟没动静/);
});

test('换 Agent 后不立刻自动发消息（交接稿放进 notes，等用户下次说话带去）；一轮结束（done/error/idle）清空排着的话', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-swapgo-')), home = path.join(top, 'home');
  const self = path.join(top, 'self'), proj = path.join(top, 'proj'), handoffs = path.join(home, 'handoffs');
  await mkdir(home, { recursive: true }); await mkdir(self, { recursive: true }); await mkdir(proj, { recursive: true });
  await writeFile(path.join(home, 'roots.json'), JSON.stringify([{ id: 'proj', dir: proj }]));
  const tree = createTree({ home, self: { id: 'catbox', dir: self, name: '平台' } });
  let storeData = null;
  const agents = createAgents({ store: { read: async f => storeData ?? f, write: async v => { storeData = v; } }, workDir: home, models: async () => ({}), has: () => true });
  const talks = createTalks({ file: path.join(home, 'talks.json'), tree, agents });
  let now = { phase: 'run', queued: ['再加一个按钮'] };
  const firsts = [];
  const notesList = [];
  const reply = (status, j) => ({ ok: status < 300, status, json: async () => j });
  const chat = {
    term: async api => {
      if (api === 'sessions') return reply(200, { sessions: [{ id: 'proj', kind: 'chat', native: '', ...now }] });
      if (api === 'agent/snapshot') return reply(200, { agent: 'claude', items: [{ k: 'me', text: '改登录', at: Date.now() }] });
      return reply(200, {});
    },
    // 新会话开起来那一刻按交接记录算出的启动参数：prompt 应为空（不替用户立刻发），交接提示词单独给（handoff），等下次说话时附在前面
    ensure: async id => {
      const r = await talks.resolve(id);
      firsts.push(r.spec?.prompt || '');
      notesList.push(r.spec?.handoff || '');
      return { ok: true, kind: 'chat' };
    },
    logFor: async () => null,
  };
  const sw = createSwitch({ agents, chat, store: talks, dir: handoffs, wait: 1 });
  await sw.move('proj', 'codex');
  now = { phase: 'ask', queued: [] };
  await sw.move('proj', 'claude');
  now = { phase: 'done', queued: [] };
  await sw.move('proj', 'codex');
  assert.deepEqual(firsts, ['', '', ''], '换 Agent 时无论原状态是什么，都不立刻替用户发消息');
  assert.ok(notesList.every(n => n.includes('交接稿')), '交接提示词单独给，等用户下一次说话附在前面带给新 Agent');
  assert.equal((await talks.resolve('proj')).spec?.prompt || '', '', '交接用完就清掉，以后重开不再替用户说话');

  // 会话忙的时候发的话排着，queued() 读得到；真实驱动结束一轮发 done 或 error 时必须清空，不能攒成僵尸消息
  let say = null;
  const driver = (opts, emit) => { say = emit; return { kind: 'claude', id: () => 'sid-q', async start() {}, async history() { return []; }, send() { emit({ t: 'turn', phase: 'run' }); }, interrupt() {}, close() {} }; };
  const s = createSession({ id: 'q', agent: 'claude', options: { cwd: '/tmp' }, drivers: { claude: driver }, log: () => {} });
  await s.start();
  s.send('先做这个');
  s.send('再做那个');
  assert.deepEqual(s.queued(), ['再做那个']);
  say({ t: 'turn', phase: 'done' });
  assert.deepEqual(s.queued(), [], '一轮正常结束（done）必须清空 waiting');
  s.send('第二轮');
  s.send('第二轮插话');
  assert.deepEqual(s.queued(), ['第二轮插话']);
  say({ t: 'turn', phase: 'error', error: 'boom' });
  assert.deepEqual(s.queued(), [], '一轮出错结束（error）也必须清空 waiting');
  s.close();
});

test('接不上原来那段：一句都没说过的不提「接不上」；说过话的照样提', async () => {
  const driver = (opts, emit) => ({
    kind: 'codex', id: () => 'n1',
    async start() { if (opts.resume) emit({ t: 'fresh', text: 'no rollout found' }); emit({ t: 'id', id: 'n1' }); },
    async history() { return []; },
    send() {}, interrupt() {}, close() {},
  });
  const notes = async earlier => {
    const s = createSession({ id: 'x', agent: 'codex', drivers: { codex: driver }, options: { resume: 'old-1', earlier }, log: () => {} });
    await s.start();
    const out = s.snapshot().items.filter(i => i.k === 'note').map(i => i.text);
    s.close({ persist: false });
    return out;
  };
  assert.deepEqual(await notes([]), [], '没说过话：不提');
  assert.ok((await notes([{ k: 'me', text: '你好', at: 1 }])).some(t => /接不上/.test(t)), '说过话：照样提');
});

test('发话期会话/轨迹失效（如 ACP session/load 乐观成功、session/prompt 才报 trajectory not found）：自动清旧编号、新开一段、带摘要重发，不露原始错误', async () => {
  const boots = [], sent = [], natives = [];
  const driver = (opts, emit) => {
    const id = opts.resume || 'fresh-new-0001';
    boots.push(opts.resume || '');
    return {
      kind: 'acp',
      id: () => id,
      async start() { if (!opts.resume) emit({ t: 'id', id }); },
      async history() { return []; },
      send(text) {
        sent.push({ id, text });
        emit({ t: 'turn', phase: 'run' });
        if (opts.resume) {
          queueMicrotask(() => emit({ t: 'turn', phase: 'error', error: `Failed to send user message: not_found: trajectory not found: ${opts.resume}: not found` }));
        } else {
          queueMicrotask(() => { emit({ t: 'ai', text: '已在新会话里接上继续做' }); emit({ t: 'turn', phase: 'done' }); });
        }
      },
      interrupt() {}, close() {},
    };
  };
  const earlier = [
    { k: 'me', text: '之前做的事', at: 1 },
    { k: 'ai', text: '之前做到这里了', at: 2 },
  ];
  const s = createSession({
    id: 'media.demo',
    agent: 'antigravity',
    options: { cwd: '/tmp', resume: '052e4b48-dead', earlier, handoff: '先读交接稿 /tmp/h.md' },
    drivers: { antigravity: driver },
    onNative: n => natives.push(n),
    log: () => {},
  });
  await s.start();
  s.send('接着刚才没做完的事继续做');
  await until(() => s.phase === 'done', '自动新开并收到新会话回复');
  assert.deepEqual(boots, ['052e4b48-dead', ''], '先尝试旧编号，失效后自动以空 resume 新开');
  assert.deepEqual(natives, ['', 'fresh-new-0001'], '先清掉旧编号，再记下新编号');
  assert.equal(sent.length, 2, '原句自动重发给新会话');
  assert.equal(sent[1].id, 'fresh-new-0001');
  assert.match(sent[1].text, /先读交接稿 \/tmp\/h\.md/, '保留交接稿');
  assert.match(sent[1].text, /之前做到这里了/, '附上本地最近往来摘要');
  assert.equal(sent[1].text.match(/接着刚才没做完的事继续做/g)?.length, 1, '刚发的那句不重复拼两遍');
  const notes = s.snapshot().items.filter(x => x.k === 'note').map(x => x.text);
  assert.ok(notes.some(t => /已失效.*自动新开/.test(t)), '给用户温和中文提示');
  assert.ok(!notes.some(t => /trajectory not found|Failed to send/i.test(t)), '不暴露原始英文报错');
  assert.ok(s.snapshot().items.some(x => x.k === 'ai' && x.text === '已在新会话里接上继续做'));
  s.close({ persist: false });
});

test('发话期会话失效防死循环：新开后仍报 trajectory not found 时最多重试一次，并转成中文提示', async () => {
  let bootCount = 0;
  const driver = (opts, emit) => {
    bootCount++;
    return {
      kind: 'acp',
      id: () => opts.resume || `new-${bootCount}`,
      async start() {},
      async history() { return []; },
      send() {
        emit({ t: 'turn', phase: 'run' });
        queueMicrotask(() => emit({ t: 'turn', phase: 'error', error: 'Failed to send user message: not_found: trajectory not found: x: not found' }));
      },
      interrupt() {}, close() {},
    };
  };
  const s = createSession({ id: 'x', agent: 'antigravity', options: { cwd: '/tmp', resume: 'dead-1' }, drivers: { antigravity: driver }, log: () => {} });
  await s.start();
  s.send('你好');
  await until(() => s.phase === 'error', '重试一次仍失败后停在 error');
  assert.equal(bootCount, 2, '只自动恢复一次，不死循环');
  const notes = s.snapshot().items.filter(x => x.k === 'note').map(x => x.text);
  assert.ok(!notes.some(t => /trajectory not found|Failed to send/i.test(t)), '兜底也不露原始英文错');
  assert.ok(notes.some(t => /找不到了/.test(t)), '翻译成中文提示');
  s.close({ persist: false });
});

test('发话期不把工具报错 ENOENT 误判成会话丢失', async () => {
  let bootCount = 0;
  const driver = (opts, emit) => {
    bootCount++;
    return {
      kind: 'acp',
      id: () => 'live-1',
      async start() {},
      async history() { return []; },
      send() {
        emit({ t: 'turn', phase: 'run' });
        queueMicrotask(() => emit({ t: 'turn', phase: 'error', error: 'ENOENT: no such file or directory, open /tmp/missing.txt' }));
      },
      interrupt() {}, close() {},
    };
  };
  const s = createSession({ id: 'x', agent: 'antigravity', options: { cwd: '/tmp', resume: 'live-1' }, drivers: { antigravity: driver }, log: () => {} });
  await s.start();
  s.send('读个文件');
  await until(() => s.phase === 'error', '按普通出错结束');
  assert.equal(bootCount, 1, '没有误触发会话重开');
  s.close({ persist: false });
});

test('setNative 清空失效会话编号时同步清掉同编号的停放记录（parked）', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-park-lost-')), home = path.join(top, 'home'), self = path.join(top, 'self'), dir = path.join(top, 'proj');
  await mkdir(home, { recursive: true }); await mkdir(self, { recursive: true }); await mkdir(dir, { recursive: true });
  await writeFile(path.join(home, 'roots.json'), JSON.stringify([{ id: 'proj', dir }]));
  const tree = createTree({ home, self: { id: 'catbox', dir: self, name: '平台' } });
  const fakeAgents = { first: async () => ({ id: 'antigravity', sure: true }), shell: async want => ({ id: want || 'antigravity', tune: {}, start: 'agy', resume: '' }) };
  const file = path.join(home, 'talks.json');
  await writeFile(file, JSON.stringify({ proj: { agent: 'antigravity', natives: { antigravity: 'dead-1111' }, parked: { antigravity: { id: 'dead-1111', at: 1 } } } }));
  const talks = createTalks({ file, tree, agents: fakeAgents });
  assert.equal(await talks.setNative('proj', 'antigravity', ''), true);
  const park = await talks.parkedOf('proj');
  assert.equal(park.parked?.antigravity, undefined, '失效的停放编号已清掉');
  assert.equal((await talks.resolve('proj')).spec.resume, undefined, '不会再拿失效编号去 resume');
  await rm(top, { recursive: true, force: true });
});
