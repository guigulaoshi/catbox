// 额度用完自动接着做：各家驱动认出「几点恢复」、各家报错原话认成「额度用完」、不知道几点恢复时半小时一试，
// 以及整条链路（对话停下 → 对话服务报给主服务 → 主服务到点 → 往对话里说「接着做」）用假 Agent 真走一遍 HTTP
import assert from 'node:assert/strict';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createLimits } from '../core/limits.mjs';
import { createClaudeDriver } from '../lib/agent/drivers/claude.mjs';
import { createCodexDriver } from '../lib/agent/drivers/codex.mjs';
import { errorKind, explainError } from '../lib/agent/plain.mjs';
import { createTerm } from '../lib/term/service.mjs';
import { exitLine, spawnLines } from '../lib/agent/proc.mjs';
import { fakeCommand } from './_fake.mjs';

const sleep = ms => new Promise(r => setTimeout(r, ms));
const until = async (ok, ms = 5000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await ok()) return true; await sleep(30); } return false; };

// 写一个假命令行：读 stdin 一行一条 JSON，按 reply(消息) 回
async function fakeBin(dir, name, reply) {
  return fakeCommand(dir, name, `const reply = ${reply.toString()};
const out = m => process.stdout.write(JSON.stringify(m) + '\\n');
let buf = '';
process.stdin.on('data', d => { buf += d; let i; while ((i = buf.indexOf('\\n')) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); if (l.trim()) for (const m of reply(JSON.parse(l)) || []) out(m); } });`);
}

test('额度：Claude 驱动从 rate_limit_event 认出几点恢复，额度用完那一轮报出错', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'catbox-fake-claude-'));
  const reset = Math.floor(Date.now() / 1000) + 3600;
  const bin = await fakeBin(dir, 'claude', `m => {
    if (m.type === 'control_request' && m.request.subtype === 'initialize') return [{ type: 'control_response', response: { request_id: m.request_id, subtype: 'success' } }];
    if (m.type === 'user') return [
      { type: 'rate_limit_event', rate_limit_info: { status: 'allowed_warning', resetsAt: ${reset} } },
      { type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: ${reset} } },
      { type: 'result', subtype: 'success', is_error: true, result: "You've hit your usage limit · resets 3pm (America/Los_Angeles)" },
    ];
  }`);
  const got = [];
  const d = createClaudeDriver({ cwd: dir, bin }, e => got.push(e));
  try {
    await d.start();
    d.send('干活');
    assert.ok(await until(() => got.some(e => e.t === 'turn' && e.phase === 'error')), '这一轮报出错');
    const limits = got.filter(e => e.t === 'limit');
    assert.deepEqual(limits.map(e => e.resetAt), [reset * 1000, reset * 1000], '每条不是 allowed 的都记下几点恢复');
    const err = got.find(e => e.t === 'turn' && e.phase === 'error').error;
    assert.equal(errorKind(err), 'limit');
  } finally { d.close(); await rm(dir, { recursive: true, force: true }); }
});

test('额度：Claude 换了说法也认得——照 rate_limit_event rejected 或回话的 error 记号标 kind，别的出错不标', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'catbox-fake-claude-kind-'));
  const reset = Math.floor(Date.now() / 1000) + 3600;
  // 三句话各走一种：只有 rejected、只有回话记号、普通出错（上一轮的记号不带到下一轮）
  const bin = await fakeBin(dir, 'claude', `m => {
    if (m.type === 'control_request' && m.request.subtype === 'initialize') return [{ type: 'control_response', response: { request_id: m.request_id, subtype: 'success' } }];
    if (m.type !== 'user') return;
    const text = JSON.stringify(m);
    const bad = { type: 'result', subtype: 'success', is_error: true, result: '今天先到这儿吧（一句从没见过的写法）' };
    if (text.includes('一')) return [{ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', rateLimitType: 'five_hour', resetsAt: ${reset} } }, bad];
    if (text.includes('二')) return [{ type: 'assistant', error: 'rate_limit', message: { content: [{ type: 'text', text: '今天先到这儿吧' }] } }, bad];
    return [{ type: 'rate_limit_event', rate_limit_info: { status: 'allowed_warning', resetsAt: ${reset} } }, { type: 'result', subtype: 'error_during_execution', is_error: true, result: '' }];
  }`);
  const got = [];
  const d = createClaudeDriver({ cwd: dir, bin }, e => got.push(e));
  const turns = () => got.filter(e => e.t === 'turn' && e.phase === 'error');
  try {
    await d.start();
    for (const [i, say] of ['一', '二', '三'].entries()) { d.send(say); assert.ok(await until(() => turns().length === i + 1), `第 ${i + 1} 轮报出错`); }
    assert.deepEqual(turns().map(e => e.kind || ''), ['limit', 'limit', ''], '前两轮照记号认成额度用完，第三轮只是快满了又普通出错，不算');
    assert.equal(errorKind(turns()[0].error), '', '这句原话本身认不出，全靠记号');
    // 带 error: rate_limit 的那条回话，正文是英文报错原话，不该当正常气泡发出去（额度用完由 result 转成一句中文）
    assert.equal(got.some(e => e.t === 'ai'), false, '被额度拦下的回话正文不当 AI 气泡');
  } finally { d.close(); await rm(dir, { recursive: true, force: true }); }
});

test('额度：Codex 驱动从 rateLimits 用满的窗口认出几点恢复，没满的不算', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'catbox-fake-codex-'));
  const reset = Math.floor(Date.now() / 1000) + 7200;
  const bin = await fakeBin(dir, 'codex', `m => {
    if (m.method === 'initialize') return [{ id: m.id, result: {} }];
    if (m.method === 'thread/start') return [{ id: m.id, result: { thread: { id: 'th1', turns: [] } } }];
    if (m.method === 'turn/start') {
      const err = { message: "You've hit your usage limit. Upgrade to Pro or try again at 3:05 PM.", codexErrorInfo: 'usageLimitExceeded' };
      return [
        { id: m.id, result: { turn: { id: 'tu1' } } },
        { method: 'account/rateLimits/updated', params: { rateLimits: { primary: { usedPercent: 40, resetsAt: ${reset - 100} } } } },
        { method: 'account/rateLimits/updated', params: { rateLimits: { primary: { usedPercent: 40, resetsAt: ${reset - 100} }, secondary: { usedPercent: 100, resetsAt: ${reset} } } } },
        { method: 'error', params: { error: err, willRetry: false } },
        { method: 'turn/completed', params: { turn: { id: 'tu1', error: err } } },
      ];
    }
  }`);
  const got = [];
  const d = createCodexDriver({ cwd: dir, bin }, e => got.push(e));
  try {
    await d.start();
    d.send('干活');
    assert.ok(await until(() => got.some(e => e.t === 'turn' && e.phase === 'error')), '这一轮报出错');
    assert.deepEqual(got.filter(e => e.t === 'limit').map(e => e.resetAt), [reset * 1000], '只有用满的那个窗口算');
    assert.equal(errorKind(got.find(e => e.t === 'err').text), 'limit');
    assert.equal(errorKind(got.find(e => e.t === 'turn' && e.phase === 'error').error), 'limit');
    assert.equal(got.find(e => e.t === 'err').kind, 'limit', '照错误代号标 kind，不靠原话');
    assert.equal(got.find(e => e.t === 'turn' && e.phase === 'error').kind, 'limit');
  } finally { d.close(); await rm(dir, { recursive: true, force: true }); }
});

test('额度：各家额度用完的原话都认成「额度用完」，一时太忙的不算', () => {
  const limit = [
    "You've hit your usage limit · resets 3pm (America/Los_Angeles)",           // Claude
    'Claude AI usage limit reached|1765000000',                                  // Claude 老版
    "You've hit your 5-hour limit · resets 9:30am (America/Los_Angeles)",        // Claude 新写法：带是哪个窗口
    "You've hit your weekly limit · resets Dec 17 at 6pm (America/Los_Angeles)",
    "You've hit your Opus weekly limit · resets Dec 17 at 6pm",
    "You've hit your usage limit. Upgrade to Pro or try again at 3:05 PM.",      // Codex
    'stream error: {"codexErrorInfo":"usageLimitExceeded"}',                     // Codex 只给代号
    'insufficient_quota: You exceeded your current quota',                       // OpenAI 接口
    'RESOURCE_EXHAUSTED: Quota exceeded for quota metric',                       // Antigravity / Gemini
    'You have exhausted your capacity on this model. Your quota will reset after 2h5m.', // Gemini 命令行
    'Credit balance is too low',                                                 // 按量付费没钱了
  ];
  for (const s of limit) assert.equal(errorKind(s), 'limit', s);
  for (const s of ['429 Too Many Requests', 'Overloaded', 'API Error: 529']) assert.equal(errorKind(s), 'busy', s);
});

test('额度：不知道几点恢复的，半小时后试一次；恢复时间已经过了的，一分钟后就接着做', async () => {
  const t0 = 1_800_000_000_000;
  const sessions = [{ id: 'p1', phase: 'error', limit: { at: t0 - 1000, resetAt: 0 } }];
  const dir = await mkdtemp(path.join(tmpdir(), 'catbox-limits-retry-'));
  const file = path.join(dir, 'limit-waits.json');
  const chat = { term: async api => (api === 'sessions' ? { ok: true, json: async () => ({ sessions }) } : null), ensure: async () => ({ ok: true }) };
  const limits = createLimits({ chat, agents: { onLimit: async () => ({ mode: 'wait', fallbacks: [] }) }, switcher: {}, store: {}, file, now: () => t0, log: () => {} });
  try {
    await limits.check();
    assert.equal(JSON.parse(await readFile(file, 'utf8')).p1.due, t0 + 30 * 60e3);
    // 恢复时间已经过了（比如主服务晚来看）：不再干等半小时，一分钟后就接着做
    sessions[0] = { id: 'p2', phase: 'error', limit: { at: t0 - 9000, resetAt: t0 - 5000 } };
    await limits.check();
    assert.equal(JSON.parse(await readFile(file, 'utf8')).p2.due, t0 + 60e3);
  } finally { limits.stop(); await rm(dir, { recursive: true, force: true }); }
});

test('额度：整条链路——对话因额度停下，对话服务报给主服务，到点主服务往这段对话里说「接着做」', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-limits-e2e-'));
  const heard = [];
  // 假 Agent：第一句话就额度用完（带几点恢复），之后的话照收
  const fake = (_o, emit) => ({
    kind: 'claude', id: () => 'n1',
    async start() {}, async history() { return []; },
    send(text) {
      heard.push(text);
      emit({ t: 'turn', phase: 'run' });
      if (heard.length === 1) { emit({ t: 'limit', resetAt: Date.now() + 300 }); emit({ t: 'turn', phase: 'error', error: "You've hit your usage limit" }); }
      else { emit({ t: 'ai', text: '好，接着做' }); emit({ t: 'turn', phase: 'done' }); }
    },
    interrupt() {}, close() {},
  });
  // 主服务这头：只挂额度这一块；对话服务那头：真的对话服务，onLimit 照 chat-server.mjs 的写法报过来
  let limits = null, svc = null;
  const main = createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    void limits.handle({ req, url, send: (code, body) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); } }).then(done => { if (!done) { res.writeHead(404); res.end(); } });
  });
  await new Promise(r => main.listen(0, '127.0.0.1', r));
  const mainUrl = `http://127.0.0.1:${main.address().port}`;
  let hits = 0;
  try {
    svc = await createTerm({
      port: 0, runtimeDir: path.join(top, 'run'),
      resolve: async () => ({ cwd: top, spec: { agent: 'claude' } }),
      drivers: { claude: fake },
      onLimit: (id, limit) => { hits++; return fetch(`${mainUrl}/api/limits/hit`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, ...limit }) }).catch(() => {}); },
    });
    // 主服务找对话服务的写法照 server.mjs 的 term()
    const term = (api, { method = 'GET', id, body } = {}) => fetch(`http://127.0.0.1:${svc.port}/api/${api}${id ? `?id=${encodeURIComponent(id)}` : ''}`, { method, headers: { Authorization: `Bearer ${svc.token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const chat = { term, async ensure(id) { const r = await term('open', { method: 'POST', id, body: { page: 'chat' } }); return { ok: r.ok }; } };
    limits = createLimits({ chat, agents: { onLimit: async () => ({ mode: 'wait', fallbacks: [] }) }, switcher: {}, store: {}, file: path.join(top, 'limit-waits.json'), after: 50, log: () => {} });

    await chat.ensure('p1');
    const r = await term('agent/send', { method: 'POST', id: 'p1', body: { text: '干活' } });
    assert.equal(r.status, 200);
    assert.ok(await until(() => hits === 1), '对话服务报给主服务');
    assert.ok(await until(() => heard.length === 2, 8000), '到点主服务往对话里说了接着做');
    assert.match(heard[1], /额度应该恢复了/);
    const s = (await (await term('sessions')).json()).sessions.find(x => x.id === 'p1');
    assert.equal(s.limit, null, '接着做以后停下的记号清掉');
    // 再催只会来自又对一遍时把这次停下当新的、重新定时：主动对一遍，落盘的到点时间还是 0（没再定），也没再报
    const due = async () => JSON.parse(await readFile(path.join(top, 'limit-waits.json'), 'utf8')).p1.due;
    assert.ok(await until(async () => (await due()) === 0), '发出去了就把到点时间清掉');
    await limits.check();
    assert.equal(await due(), 0, '同一次停下不再定时');
    assert.equal(hits, 1);
    assert.equal(heard.length, 2, '同一次停下只催一回');
  } finally {
    limits?.stop();
    await svc?.close();
    await new Promise(r => main.close(r));
    await rm(top, { recursive: true, force: true, maxRetries: 3 });
  }
});

test('没登录：Claude 的英文报错原话不当回复发，按记号说成「还没登录」并给登录钮', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'catbox-fake-claude-auth-'));
  const bin = await fakeBin(dir, 'claude', `m => {
    if (m.type === 'control_request' && m.request.subtype === 'initialize') return [{ type: 'control_response', response: { request_id: m.request_id, subtype: 'success' } }];
    if (m.type !== 'user') return;
    const raw = 'Not logged in · Please run /login';
    return [{ type: 'assistant', error: 'authentication_failed', message: { content: [{ type: 'text', text: raw }] } }, { type: 'result', subtype: 'success', is_error: true, result: raw }];
  }`);
  const got = [];
  const d = createClaudeDriver({ cwd: dir, bin }, e => got.push(e));
  try {
    await d.start();
    d.send('你好');
    assert.ok(await until(() => got.some(e => e.t === 'turn' && e.phase === 'error')));
    const bad = got.find(e => e.t === 'turn' && e.phase === 'error');
    assert.equal(bad.kind, 'auth');
    assert.equal(got.some(e => e.t === 'ai'), false, '英文报错原话不当 AI 气泡');
    assert.equal(explainError(bad.error, { agent: 'Claude', kind: bad.kind }), 'Claude 还没登录，需要先登录');
    assert.equal(explainError('401 oauth token has expired', { agent: 'Claude' }), 'Claude 登录过期了，需要重新登录');
    // Codex 从没登录过时的原话：不带「not logged in」，也不能说成过期
    assert.equal(explainError('unexpected status 401 Unauthorized: Missing bearer or basic authentication in header', { agent: 'Codex' }), 'Codex 还没登录，需要先登录');
  } finally { d.close(); await rm(dir, { recursive: true, force: true }); }
});

test('我们自己收掉的 Agent：就算它以退出码 1 走（Windows 强停），也记成平台收掉、不进日志页的错误', async () => {
  const child = "process.on('SIGTERM', () => process.exit(1)); process.stdin.resume(); console.log(JSON.stringify({ up: 1 }));";
  const done = Promise.withResolvers(), up = Promise.withResolvers();
  const proc = spawnLines(process.execPath, ['-e', child], { onMessage: () => up.resolve(), onExit: done.resolve });
  await up.promise;
  proc.kill();
  assert.match(exitLine(await done.promise), /信号 SIGTERM/);
});
