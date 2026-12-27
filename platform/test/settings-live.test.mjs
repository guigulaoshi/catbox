// 用户挪过的配置目录要认；开着的对话要跟着设置走（语言、每步先问、上下文窗口）：不打断正在回的那一轮，下一句按新的
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { agentEnv } from '../lib/agent/proc.mjs';
import { useProbe } from '../lib/login-env.mjs';
import { sessionEnv } from '../lib/term/service.mjs';
import { claudeDir, claudeJson, codexDir } from '../lib/agent/dirs.mjs';
import { claudeDefaultModel, createAgents } from '../lib/agent/agents.mjs';
import { claudeLog } from '../lib/agent/drivers/claude.mjs';
import { createSession } from '../lib/agent/session.mjs';
import { snapshotPaths } from '../core/snapshot-plan.mjs';
import { createTheme } from '../core/theme.mjs';
import { createCodexDriver } from '../lib/agent/drivers/codex.mjs';
import { fakeCommand } from './_fake.mjs';

const sleep = ms => new Promise(r => setTimeout(r, ms));
const until = async (ok, ms = 3000) => { const end = Date.now() + ms; while (Date.now() < end) { if (ok()) return true; await sleep(10); } return false; };

test('起 Agent 时用户的配置目录照样带上，会话变量照旧去掉', t => {
  useProbe(() => true); t.after(() => useProbe());   // 有订阅登录
  const base = { PATH: '/usr/bin', CLAUDE_CONFIG_DIR: '/x/claude', CLAUDE_CODE_GIT_BASH_PATH: '/x/bash', CODEX_HOME: '/x/codex', CLAUDE_CODE_SESSION_ID: 's', CLAUDE_PID: '1', ANTHROPIC_API_KEY: 'k', CLAUDECODE: '1' };
  for (const env of [agentEnv(base), sessionEnv(base)]) {
    assert.deepEqual([env.CLAUDE_CONFIG_DIR, env.CLAUDE_CODE_GIT_BASH_PATH, env.CODEX_HOME], ['/x/claude', '/x/bash', '/x/codex']);
    for (const k of ['CLAUDE_CODE_SESSION_ID', 'CLAUDE_PID', 'ANTHROPIC_API_KEY', 'CLAUDECODE']) assert.equal(env[k], undefined, k);
  }
});

test('记录、设置、备份都到挪过去的配置目录里找；传了别的主目录时不认环境变量', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'catbox-dirs-'));
  const had = [process.env.CLAUDE_CONFIG_DIR, process.env.CODEX_HOME];
  process.env.CLAUDE_CONFIG_DIR = path.join(dir, 'cc'); process.env.CODEX_HOME = path.join(dir, 'cx');
  try {
    const id = '11111111-2222-3333-4444-555555555555';
    await mkdir(path.join(dir, 'cc', 'projects', 'p', 'memory'), { recursive: true });
    await mkdir(path.join(dir, 'cx'), { recursive: true });
    await writeFile(path.join(dir, 'cc', 'projects', 'p', `${id}.jsonl`), '{}\n');
    await writeFile(path.join(dir, 'cc', 'settings.json'), '{"model":"haiku"}');
    await writeFile(path.join(dir, 'cc', '.claude.json'), '{}');
    await writeFile(path.join(dir, 'cx', 'config.toml'), '');
    assert.equal(await claudeLog(id, dir), path.join(dir, 'cc', 'projects', 'p', `${id}.jsonl`));
    assert.equal(claudeDefaultModel(), 'haiku');
    const got = snapshotPaths({ root: path.join(dir, 'root'), home: homedir() });
    for (const f of [['cc', '.claude.json'], ['cc', 'projects', 'p', 'memory'], ['cx', 'config.toml']]) assert.ok(got.includes(path.join(dir, ...f)), f.join('/'));
    const other = path.join(dir, 'home');
    assert.equal(claudeDir(other), path.join(other, '.claude'));
    assert.equal(claudeJson(other), path.join(other, '.claude.json'));
    assert.equal(codexDir(other), path.join(other, '.codex'));
  } finally {
    for (const [k, v] of [['CLAUDE_CONFIG_DIR', had[0]], ['CODEX_HOME', had[1]]]) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    await rm(dir, { recursive: true, force: true });
  }
});

// 假驱动：记下每次起的时候带了什么、收到了什么话；一轮什么时候完由测试说
function fakeDrivers() {
  const boots = [];
  const make = (o, emit) => {
    const d = { o: { ...o }, sent: [], closed: false, kind: 'claude', id: () => 'native-1', start: async () => {}, history: async () => [{ k: 'me', text: '以前的' }], send: t => { d.sent.push(t); emit({ t: 'turn', phase: 'run' }); }, done: () => emit({ t: 'turn', phase: 'done' }), interrupt: () => {}, close: () => { d.closed = true; emit({ t: 'exit', error: '' }); } };
    boots.push(d);
    return d;
  };
  return { boots, drivers: { claude: make } };
}
const open = async extra => {
  const f = fakeDrivers(), now = { notes: '回中文', tune: { askBeforeAct: false, window: 0 } };
  const s = createSession({ id: 't', agent: 'claude', drivers: f.drivers, options: { cwd: tmpdir(), notes: '回中文' }, refresh: async () => now, log: () => {}, ...extra });
  await s.start();
  return { s, now, ...f };
};

test('正在回时换了语言和每步先问：这一轮不打断，下一句等重起好了按新的送', async () => {
  const { s, now, boots } = await open();
  try {
    s.send('第一句');
    Object.assign(now, { notes: '回英文', tune: { askBeforeAct: true, window: 300000 } });
    s.reload('界面语言换了', { tell: 'reply in English' });
    s.send('第二句');
    assert.equal(boots.length, 1);
    assert.deepEqual(boots[0].sent, ['第一句']);
    assert.equal(boots[0].closed, false);
    boots[0].done();
    assert.ok(await until(() => boots[1]?.sent.length), '重起后送到新的那个');
    assert.equal(boots[1].o.notes, '回英文');
    assert.equal(boots[1].o.askBeforeAct, true);
    assert.equal(boots[1].o.window, 300000);
    assert.equal(boots[1].o.resume, 'native-1', '接着原来那段');
    assert.equal(boots[1].sent[0], '【平台补充】\nreply in English\n\n【用户这次说的】\n第二句');
    assert.notEqual(s.phase, 'gone');
  } finally { s.close(); }
});

test('后台还等着、重起不了：下一句照样带上换语言那句', async () => {
  let asked = 0;
  const { s, boots } = await open({ bgBusy: async () => { asked++; return true; }, holdMs: 60000 });
  try {
    s.send('第一句'); boots[0].done();
    s.reload('界面语言换了', { tell: 'reply in English' });
    assert.ok(await until(() => asked), '问过后台了');
    s.send('第二句');
    assert.equal(boots.length, 1);
    assert.match(boots[0].sent[1], /reply in English[\s\S]*第二句/);
  } finally { s.close(); }
});

test('闲着时换设置：下次说话才起，带新的系统说明', async () => {
  const { s, now, boots } = await open();
  try {
    now.notes = '回英文';
    s.reload('界面语言换了');
    assert.equal(boots.length, 1);
    s.send('你好');
    assert.ok(await until(() => boots[1]?.sent.length));
    assert.equal(boots[1].o.notes, '回英文');
  } finally { s.close(); }
});

test('只有语言、每步先问、上下文窗口真改了才叫开着的对话跟上', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'catbox-set-'));
  try {
    let book = null, changed = 0;
    const agents = createAgents({ store: { read: async d => book ?? d, write: async v => { book = v; } }, has: () => true, models: async () => ({}), onSessionChange: () => changed++ });
    await agents.save({ current: 'codex' });
    assert.equal(changed, 0);
    await agents.save({ askBeforeAct: true });
    await agents.save({ askBeforeAct: true });
    await agents.save({ window: 300000 });
    assert.equal(changed, 2);
    const langs = [];
    const theme = createTheme({ dataDir: dir, root: dir, onLang: l => langs.push(l) });
    const post = body => theme.handle({ req: { method: 'POST' }, res: {}, url: new URL('http://x/api/theme'), send: () => {}, body: async () => body });
    await post({ lang: 'en' }); await post({ mode: 'dark' }); await post({ lang: 'en' }); await post({ lang: 'zh' });
    assert.deepEqual(langs, ['en', 'zh']);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

// Codex 接回原来那段时不认新的开发者说明：变了的要另补一条
const CODEX = `import { appendFileSync } from 'node:fs';
let buf = '';
process.stdin.on('data', d => { buf += d; let i; while ((i = buf.indexOf('\\n')) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); if (!l.trim()) continue; const m = JSON.parse(l);
  if (m.id == null) continue;
  if (m.method === 'thread/inject_items') appendFileSync('injected.log', m.params.items[0].content[0].text + '\\u0000');
  process.stdout.write(JSON.stringify({ id: m.id, result: m.method.startsWith('thread/') ? { thread: { id: 'th-1' } } : {} }) + '\\n');
} });`;

test('接回 Codex 的会话：说明变了补一条新的，没变不重复补', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'catbox-codex-notes-'));
  try {
    const bin = await fakeCommand(dir, 'codex', CODEX), book = new Map();
    const run = async (notes, resume) => { const d = createCodexDriver({ cwd: dir, bin, notes, resume, noteBook: { get: k => book.get(k), set: (k, v) => book.set(k, v) } }, () => {}); await d.start(); d.close(); };
    const injected = async () => (await readFile(path.join(dir, 'injected.log'), 'utf8').catch(() => '')).split('\0').filter(Boolean);
    await run('回中文', '');
    await run('回中文', 'th-1');
    assert.equal((await injected()).length, 0);
    await run('回英文', 'th-1');
    await run('回英文', 'th-1');
    assert.equal((await injected()).length, 1);
    assert.match((await injected())[0], /回英文/);
    await run('回中文', 'th-1');
    assert.equal((await injected()).length, 2);
  } finally { await rm(dir, { recursive: true, force: true, maxRetries: 3 }); }
});
