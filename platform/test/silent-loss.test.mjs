// 不许静悄悄丢的那些：「每步先问」对各家都真的问；附件写不进去不崩；对话服务重启认得出；读不了的文件不当成空的写回去；
// 额度恢复后没发出去接着试；授权没撤成不说撤了；定时任务的结果不误记
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DRIVERS, createSession } from '../lib/agent/session.mjs';
import { createCodexDriver } from '../lib/agent/drivers/codex.mjs';
import { createTerm } from '../lib/term/service.mjs';
import { createBgResume, genOf } from '../core/bg-resume.mjs';
import { createLimits } from '../core/limits.mjs';
import { createGoogleAuth } from '../core/google-auth.mjs';
import { createSchedules } from '../core/schedules.mjs';
import { createDev } from '../core/dev.mjs';
import { shellArgv } from '../lib/os.mjs';
import { fakeCommand } from './_fake.mjs';
import { until } from './_until.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const temp = async t => { const d = await mkdtemp(path.join(tmpdir(), 'silent-')); t.after(() => rm(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })); return d; };
// 权限位拦不住的（Windows、root）测不了「读不了」
const noChmod = process.platform === 'win32' || process.getuid?.() === 0 ? '这里改权限拦不住读写' : false;

test('每步先问：ACP 各家（Antigravity、Goose、登记的）开着就出权限卡，按用户选的回；关着才自动放行', async t => {
  const dir = await temp(t);
  for (const [agent, on] of [['antigravity', true], ['goose', true], ['antigravity', false]]) {
    const log = path.join(dir, `${agent}-${on}.jsonl`), asked = Promise.withResolvers(), over = Promise.withResolvers();
    const d = DRIVERS[agent]({ cwd: dir, bin: process.execPath, args: [path.join(here, 'fixtures', 'fake-acp.mjs')], env: { ...process.env, FAKE_ACP_LOG: log }, askBeforeAct: on }, e => {
      if (e.t === 'ask') asked.resolve(e.ask);
      if (e.t === 'turn' && e.phase === 'done') over.resolve();
    });
    try {
      await d.start();
      d.send('干活');
      if (on) {
        const ask = await asked.promise;
        assert.equal(ask.kind, 'permission', agent);
        d.answer(ask.id, { option: ask.options.at(-1).id });
      }
      await over.promise;
    } finally { d.close(); }
  }
});

test('每步先问：Codex 跑命令、改文件、要权限出正常的卡，允许和拒绝都照协议回', async t => {
  const dir = await temp(t);
  const bin = await fakeCommand(dir, 'fake-codex.mjs', `import readline from 'node:readline';
const out = o => process.stdout.write(JSON.stringify(o) + '\\n');
const asks = [['item/commandExecution/requestApproval', { command: 'rm -rf build' }], ['item/fileChange/requestApproval', { reason: '改配置' }], ['execCommandApproval', { command: ['ls', '-l'] }], ['item/permissions/requestApproval', { permissions: { network: { enabled: true } } }]];
let n = 0; const got = [];
const next = () => { if (n < asks.length) out({ id: 'ask' + n, method: asks[n][0], params: asks[n][1] }); else { out({ method: 'item/completed', params: { item: { type: 'agentMessage', text: JSON.stringify(got) } } }); out({ method: 'turn/completed', params: { turn: { id: 'T' } } }); } };
readline.createInterface({ input: process.stdin }).on('line', l => {
  const m = JSON.parse(l);
  if (String(m.id).startsWith('ask')) { got.push(m.result ?? m.error); n++; next(); return; }
  if (m.method === 'initialize') out({ id: m.id, result: {} });
  else if (m.method === 'thread/start') out({ id: m.id, result: { thread: { id: 'th', turns: [] } } });
  else if (m.method === 'turn/start') { out({ id: m.id, result: { turn: { id: 'T' } } }); next(); }
});`);
  const run = async option => {
    const over = Promise.withResolvers(), cards = [];
    const d = createCodexDriver({ cwd: dir, bin, askBeforeAct: true }, e => {
      if (e.t === 'ask') { cards.push(e.ask); d.answer(e.ask.id, { option }); }
      if (e.t === 'ai') over.resolve(JSON.parse(e.text));
    });
    try { await d.start(); d.send('干活'); return { got: await over.promise, cards }; } finally { d.close(); }
  };
  const yes = await run('allow');
  assert.deepEqual(yes.got, [{ decision: 'accept' }, { decision: 'accept' }, { decision: 'approved' }, { permissions: { network: { enabled: true } }, scope: 'turn' }]);
  assert.deepEqual(yes.cards.map(c => [c.kind, c.title]), [['permission', '跑命令'], ['permission', '改文件'], ['permission', '跑命令'], ['permission', '要更多权限']]);
  assert.match(yes.cards[0].text, /rm -rf build/);
  assert.deepEqual((await run('deny')).got, [{ decision: 'decline' }, { decision: 'decline' }, { decision: 'denied' }, { permissions: {}, scope: 'turn' }]);
});

test('附件：写不进去回一句话、服务还在；传到一半断了不留半截。重启对话服务认得出换了一个', async t => {
  const dir = await temp(t), up = path.join(dir, 'up'), run = path.join(dir, 'run');
  await mkdir(up);
  const say = console.error; console.error = () => {}; t.after(() => { console.error = say; });
  const boot = () => createTerm({ port: 0, runtimeDir: run, uploadDir: () => up, resolve: async () => ({ cwd: dir, spec: { agent: 'fake' } }), drivers: { fake: () => ({ kind: 'acp', id: () => 'n1', async start() {}, async history() { return []; }, send() {}, interrupt() {}, close() {} }) } });
  const info = async () => JSON.parse(await readFile(path.join(run, 'term.json'), 'utf8'));
  const enter = async () => assert.equal((await fetch(`http://127.0.0.1:${term.port}/api/open?id=a`, { method: 'POST', headers: { Authorization: `Bearer ${term.token}` }, body: '{"page":"chat"}' })).status, 200);
  let term = await boot();
  try {
    await enter();
    const first = await info();
    const post = (n, cut) => new Promise(done => {
      const q = http.request({ host: '127.0.0.1', port: term.port, path: '/api/file?id=a', method: 'POST', headers: { Authorization: `Bearer ${term.token}`, 'Content-Type': 'application/octet-stream', 'X-File-Name': 'a.bin', 'Content-Length': n * 65536 } }, r => { let b = ''; r.on('data', d => { b += d; }); r.on('end', () => done([r.statusCode, b])); });
      q.on('error', () => done([0, '']));
      for (let i = 0; i < (cut || n); i++) q.write(Buffer.alloc(65536));
      if (cut) q.once('drain', () => q.destroy()); else q.end();
    });
    const alive = async () => (await fetch(`http://127.0.0.1:${term.port}/api/sessions`, { headers: { Authorization: `Bearer ${term.token}` } })).ok;
    if (!noChmod) {
      await chmod(up, 0o500);
      const [status, text] = await post(8);
      await chmod(up, 0o700);
      if (status) { assert.equal(status, 500); assert.match(text, /没存上/); }
      assert.equal(await alive(), true);
    }
    const seen = await readdir(up);
    await post(400, 40);
    await until(async () => (await alive(), (await readdir(up)).length <= seen.length), '传一半断掉的文件收掉');
    assert.equal((await post(2))[0], 200);
    await term.close();
    term = await boot();
    const second = await info();
    assert.equal(second.token, first.token, '口令不换');
    assert.notEqual(genOf(second.boot), genOf(first.boot));
  } finally { await term.close(); }
});

test('接后台的活：一段一直发不进去，不耽误记别的对话；它恢复了照样发到', async t => {
  const dir = await temp(t), st = { gen: 'A', waiting: { x: [{ kind: 'job', name: '甲' }] }, stuck: new Set(['x']), sent: [] };
  const file = path.join(dir, 'w.json');
  const r = createBgResume({ file, gen: async () => genOf(st.gen), waitingAll: async () => st.waiting, send: async id => { if (st.stuck.has(id)) return false; st.sent.push(id); return true; } });
  await r.tick();
  st.gen = 'B'; st.waiting = { y: [{ kind: 'job', name: '乙' }] };
  await r.tick();
  assert.deepEqual(Object.keys(JSON.parse(await readFile(file, 'utf8')).chats), ['y']);
  st.gen = 'C'; st.waiting = {};
  await r.tick();
  assert.deepEqual(st.sent, ['y']);
  st.stuck.clear();
  await r.tick(); await r.tick();
  assert.deepEqual(st.sent, ['y', 'x']);
});

test('待办、定时文件读不了：拒绝写，原来的一条不少', { skip: noChmod }, async t => {
  const dir = await temp(t), box = path.join(dir, '.catbox');
  await mkdir(box);
  const todos = path.join(box, 'todos.json'), sched = path.join(box, 'schedules.json');
  await writeFile(todos, JSON.stringify({ items: [{ id: 't1', text: '甲' }] }));
  await writeFile(sched, JSON.stringify([{ id: 's1', name: '甲', when: '0 4 * * *', command: 'true' }]));
  const before = [await readFile(todos, 'utf8'), await readFile(sched, 'utf8')];
  const n = { id: 'life', name: '生活', dir }, tree = { nodes: async () => [n], find: async id => (id === 'life' ? n : null) };
  const dev = createDev({ home: path.join(dir, 'home'), selfDir: path.dirname(here), tree, chat: {} });
  const s = createSchedules({ home: path.join(dir, 'home'), tree, chat: {}, notify: () => {} });
  await chmod(todos, 0); await chmod(sched, 0);
  let status = 0;
  await dev.handle({ req: { method: 'POST', headers: {} }, url: new URL('http://x/api/dev/todos'), send: c => { status = c; }, body: async () => ({ id: 'life', from: 'life', action: 'add', text: '乙' }) }).catch(() => { status = 500; });
  assert.notEqual(status, 200);
  await assert.rejects(s.save('life', { name: '乙', when: '0 5 * * *', command: 'true' }), /暂时读不了/);
  await chmod(todos, 0o600); await chmod(sched, 0o600);
  assert.deepEqual([await readFile(todos, 'utf8'), await readFile(sched, 'utf8')], before);
});

test('额度恢复后没发进去：隔一阵接着试，三次不行报一次，能发了就发到', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const sessions = [{ id: 'p', phase: 'error', limit: { at: 1, resetAt: 0 } }], sent = [], reports = [];
  let down = true, clock = 1_800_000_000_000;
  const limits = createLimits({
    chat: { ensure: async () => ({ ok: true }), term: async (api, o) => (api === 'sessions' ? { ok: true, json: async () => ({ sessions }) } : down ? { ok: false } : (sent.push(o.body.text), { ok: true })) },
    agents: { onLimit: async () => ({ mode: 'wait', fallbacks: [] }) }, switcher: {}, store: {}, now: () => clock, log: () => {}, gap: 0, alerts: { report: async m => { reports.push(m); } },
  });
  // 一点点拨钟，中间让排着的事做完
  const pass = async ms => { for (let i = 0; i < 40; i++) { clock += ms / 40; t.mock.timers.tick(ms / 40); for (let k = 0; k < 40; k++) await Promise.resolve(); await new Promise(r => setImmediate(r)); } };
  await limits.check();
  for (let i = 0; i < 12 && !reports.length; i++) await pass(10 * 60e3);
  assert.equal(reports.length, 1);
  assert.equal(sent.length, 0);
  assert.equal(await limits.isLimited('p'), true);
  down = false;
  for (let i = 0; i < 6 && !sent.length; i++) await pass(10 * 60e3);
  assert.equal(sent.length, 1);
  assert.equal(reports.length, 1);
  limits.stop();
});

test('撤 Google 授权：等的工夫新加的钥匙还在；没撤成就留着、说没撤成', async t => {
  const dir = await temp(t), file = path.join(dir, 'tokens.json');
  const drive = 'https://www.googleapis.com/auth/drive';
  const put = () => writeFile(file, JSON.stringify([{ refresh_token: 'old', scope: drive }]));
  const keys = async () => JSON.parse(await readFile(file, 'utf8')).map(x => x.refresh_token);
  let reply;
  const g = createGoogleAuth({ dir, fetch: (...a) => reply(...a) });
  await put();
  reply = async () => { throw new Error('断网'); };
  await assert.rejects(g.revoke('drive'), /没撤掉/);
  assert.deepEqual(await keys(), ['old']);
  reply = async () => { await g.add({ refresh_token: 'new', scope: 'https://www.googleapis.com/auth/other' }); return new Response('', { status: 200 }); };
  await g.revoke('drive');
  assert.deepEqual(await keys(), ['new']);
});

test('定时：退出码文件是空的不算成功；对话还在打开时不算做完', async t => {
  const dir = await temp(t), n = { id: 'life', name: '生活', dir: path.join(dir, 'life') }, tree = { nodes: async () => [n], find: async id => (id === 'life' ? n : null) };
  await mkdir(n.dir);
  const gate = Promise.withResolvers(), home = path.join(dir, 'home');
  const chat = { ensure: async () => { await gate.promise; return { ok: true, kind: 'chat' }; }, term: async what => (what === 'agent/send' ? { ok: true, json: async () => ({}) } : { ok: false, status: 404, json: async () => ({}) }) };
  let later = 0;
  const s = createSchedules({ home, tree, chat, shell: shellArgv({ login: false }), notify: () => {}, now: () => Date.now() + later });
  const state = async key => JSON.parse(await readFile(path.join(home, 'schedules', 'state.json'), 'utf8'))[key];
  await s.save('life', { name: 'say', when: '0 4 * * *', prompt: '看看' });
  const going = s.start('life', 'say');
  await until(async () => (await state('life/say').catch(() => null))?.run, '这一轮记上了');
  assert.deepEqual(await s.check(), []);
  gate.resolve(); await going;
  assert.deepEqual(await s.check(), [], '对话刚没了（对话服务在重启）：先等一会儿');
  later = 4 * 60e3;
  assert.equal((await s.check()).length, 1, '一直没回来：照常收');

  const flag = path.join(dir, 'go');
  await s.save('life', { name: 'cmd', when: '0 4 * * *', command: `until [ -e "${flag.replace(/\\/g, '/')}" ]; do sleep 0.05; done; exit 3` });
  await s.start('life', 'cmd');
  const { run } = await state('life/cmd');
  await writeFile(path.join(home, 'schedules', 'life', 'cmd', `${run.log}.code`), '');
  assert.deepEqual(await s.check(), [], '空的退出码：还在跑');
  await writeFile(flag, '');
  await until(async () => (await s.check()).length, '命令跑完收进记录');
  assert.equal((await state('life/cmd')).history[0].ok, false);
});

test('换配置在等后台时：用户排着的话先送，不跟着等', async () => {
  const said = [];
  let emit;
  const s = createSession({ id: 'p', agent: 'claude', log: () => {}, bgBusy: async () => true, holdMs: 3600e3, drivers: { claude: (_o, e) => { emit = e; return { kind: 'acp', id: () => 'n', async start() {}, async history() { return []; }, send: x => { said.push(x); e({ t: 'turn', phase: 'run' }); }, interrupt() {}, close() {} }; } } });
  await s.start?.();
  s.send('第一句');
  await until(() => said.length === 1, '第一句送出');
  s.send('第二句');
  s.reload?.('技能变了');
  emit({ t: 'turn', phase: 'done' });
  await until(() => said.length === 2, '排着的那句送出');
  assert.match(said[1], /第二句/);
  s.close?.();
});
