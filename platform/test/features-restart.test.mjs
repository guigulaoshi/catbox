// 服务重启保护与断线恢复
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { execFile, spawn } from 'node:child_process';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAgentHost, CUT_NOTE } from '../lib/agent/host.mjs';
import { until } from './_until.mjs';
import { chatPageServer, openBrowser } from './_browser.mjs';

const browser = await openBrowser();
test.after(() => browser?.close());

const platRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

test('服务重启保护与断线恢复：shutdown 落盘中断记号、重启后打开时提示一次并自动接着做、代理瞬时 502/503 标记', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-restart-'));
  try {
    const sent = [];
    const mk = () => (opts, emit) => ({
      kind: 'acp',
      id: () => opts.resume || 'nat-r1',
      async start() {},
      async history() { return [{ k: 'me', text: '旧对话' }, { k: 'ai', text: '旧回复' }]; },
      send(text) { sent.push(text); emit({ t: 'turn', phase: 'run' }); },
      answer() { return false; },
      interrupt() {},
      close() {},
    });

    // 1. 第一代 host：busy1 正在 run，idle1 处于空闲；调用 shutdown 后只给 busy1 落盘并广播 closed
    const host1 = createAgentHost({ runtimeDir: top, drivers: { antigravity: mk() }, version: async () => '' });
    const sBusy = await host1.open('media.demo', { cwd: top, spec: { agent: 'antigravity', resume: 'nat-r1' } });
    await host1.open('life.idle', { cwd: top, spec: { agent: 'antigravity', resume: 'nat-r2' } });
    sBusy.send('正在跑工具的任务');
    assert.equal(sBusy.phase, 'run');

    const events = [];
    const off = sBusy.listen(ev => events.push(ev));
    const cut = host1.shutdown();
    off();
    assert.deepEqual(cut, ['media.demo'], '只应标记 run/ask 中的会话');
    assert.ok(events.some(e => e.op === 'put' && e.item?.k === 'note' && e.item.text.includes('这一轮被打断')));
    assert.ok(events.some(e => e.op === 'phase' && e.phase === 'gone' && e.closed === true));

    // 2. 第二代 host（模拟进程重启后）：只有 media.demo 等着接着做；重开时带出中断提示并自动发「接着做」；再次重开不重复；life.idle 无此提示
    const host2 = createAgentHost({ runtimeDir: top, drivers: { antigravity: mk() }, version: async () => '' });
    assert.deepEqual(host2.pendingInterrupted(), ['media.demo']);
    sent.length = 0;
    const sReopen = await host2.open('media.demo', { cwd: top, spec: { agent: 'antigravity', resume: 'nat-r1' } });
    await until(() => sent.length, '重开后自动接着做');
    assert.ok(sReopen.snapshot().items.some(x => x.k === 'note' && x.text === CUT_NOTE), '重启后重开应展示中断提示');
    assert.equal(sent.length, 1);
    assert.match(sent[0], /可能只做了一半.*别再做一遍/, '先提醒看做到哪了');
    assert.equal(sent[0].split('【用户这次说的】\n').pop(), '接着做。', '重开后自动接着做');
    assert.deepEqual(host2.pendingInterrupted(), [], '接过了就不再等');
    const sIdleReopen = await host2.open('life.idle', { cwd: top, spec: { agent: 'antigravity', resume: 'nat-r2' } });
    assert.equal(sIdleReopen.snapshot().items.some(x => x.k === 'note' && x.text.includes('中断')), false, '空闲会话不应误报中断');
    host2.close('media.demo');
    const sThird = await host2.open('media.demo', { cwd: top, spec: { agent: 'antigravity', resume: 'nat-r1' } });
    assert.equal(sThird.snapshot().items.some(x => x.k === 'note' && x.text === CUT_NOTE), false, '中断提示消费一次后不应重复出现');
    host2.closeAll();

    // 3. term-proxy 瞬时 503/502 返回 JSON { proxy: true }，避免 chat.js 误判为永久失败停下重试
    const { createTermProxy } = await import('../lib/term-proxy.mjs');
    const runProxyCase = async termInfo => {
      const proxy = createTermProxy({ termInfo });
      const srv = http.createServer((req, res) => proxy(req, res, new URL(req.url, 'http://127.0.0.1')));
      await new Promise(r => srv.listen(0, '127.0.0.1', r));
      try {
        const res = await fetch(`http://127.0.0.1:${srv.address().port}/term/api/open?id=catbox`, { method: 'POST', body: '{}' });
        return { status: res.status, body: await res.json() };
      } finally {
        await new Promise(r => srv.close(r));
      }
    };
    const r503 = await runProxyCase(async () => null);
    assert.equal(r503.status, 503);
    assert.equal(r503.body.proxy, true);
    const r502 = await runProxyCase(async () => ({ port: 1, token: 'abc' }));
    assert.equal(r502.status, 502);
    assert.equal(r502.body.proxy, true);
    // 浏览器整页打开对话页时不露原始 JSON：给自己重试的等待页
    {
      const proxy = createTermProxy({ termInfo: async () => null });
      const srv = http.createServer((req, res) => proxy(req, res, new URL(req.url, 'http://127.0.0.1')));
      await new Promise(r => srv.listen(0, '127.0.0.1', r));
      try {
        const res = await fetch(`http://127.0.0.1:${srv.address().port}/term/chat?id=catbox`, { headers: { Accept: 'text/html,application/xhtml+xml' } });
        const html = await res.text();
        assert.equal(res.status, 503);
        assert.match(res.headers.get('content-type'), /text\/html/);
        assert.doesNotMatch(html, /"error"|proxy/, '不露原始 JSON');
        assert.match(html, /对话服务正在启动/);
      } finally { await new Promise(r => srv.close(r)); }
    }

  } finally {
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('收工先请对话服务自己退：只认运行目录里的口令，它走了 askChatQuit 回 true；没口令、不对的口令不让退', async () => {
  const { createTerm } = await import('../lib/term/service.mjs');
  const { askChatQuit } = await import('../core/down-plan.mjs');
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-quit-'));
  const run = path.join(top, 'run');
  let quit = 0, term = null;
  try {
    term = await createTerm({ port: 0, runtimeDir: run, onQuit: () => { quit++; term.server?.close?.(); } });
    const port = term.port, info = JSON.parse(await readFile(path.join(run, 'term.json'), 'utf8'));
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/quit`, { method: 'POST' })).status, 403, '没口令不行');
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/quit`, { method: 'POST', headers: { Cookie: `catbox_term=${info.token}` } })).status, 403, '网页 Cookie 不行，只认口令');
    let up = true;
    const ok = await askChatQuit({ home: top, port, waitMs: 2000, isUp: async () => { if (quit) up = false; return up; } });
    assert.equal(ok, true);
    assert.equal(quit, 1, '收到了退出');
    assert.equal(await askChatQuit({ home: path.join(top, 'nope'), port, isUp: async () => true }), false, '没有 term.json 就不问');
  } finally { term?.close?.(); await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 }); }
});

const freePort = () => new Promise(r => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => r(port)); }); });
// 只认测试自己那个数据目录和端口的环境：调用方对话带的变量一个不留
const ownEnv = more => ({ ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('CATBOX_'))), CATBOX_STAGING: '1', ...more });
const run = (script, args, env) => new Promise(r => execFile(process.execPath, [path.join(platRoot, script), ...args], { env }, (e, out, err) => r({ code: e?.code ?? 0, text: out + err })));

test('收工：down 先请对话服务自己退，它走完自己的收尾、退出码 0', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-quit-down-'));
  const env = ownEnv({ CATBOX_HOME: top, CATBOX_DATA: top, CATBOX_CHATS: path.join(top, 'chats'), CATBOX_PORT: String(await freePort()), CATBOX_CHAT_PORT: String(await freePort()) });
  delete env.CATBOX_STAGING;
  const chat = spawn(process.execPath, [path.join(platRoot, 'chat-server.mjs')], { env, stdio: ['ignore', 'pipe', 'inherit'] });
  let said = '', gone = null;
  chat.stdout.setEncoding('utf8'); chat.stdout.on('data', d => { said += d; });
  chat.on('exit', (code, signal) => { gone = { code, signal }; });
  try {
    await until(() => said.includes('对话服务：127.0.0.1:'), '对话服务起来');
    const down = await run('bin/down.mjs', ['--own'], env);
    assert.equal(down.code, 0, down.text);
    assert.match(down.text, /对话服务：自己退了/);
    await until(() => gone, '对话服务退出');
    assert.deepEqual(gone, { code: 0, signal: null });
  } finally {
    if (!gone) { chat.kill('SIGKILL'); await until(() => gone, '对话服务退出'); }
    await rm(top, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});

test('start.mjs all：有对话在干活就不重启、退出码 1；加 --wait 说明在等谁、等着', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-all-busy-'));
  const listen = s => new Promise(r => s.listen(0, '127.0.0.1', () => r(s.address().port)));
  const reply = j => (q, r) => { r.setHeader('Content-Type', 'application/json'); r.end(JSON.stringify(j)); };
  const main = http.createServer(reply({ items: [], chats: [] })), term = http.createServer(reply({ sessions: [{ id: 'busy-one', kind: 'chat', phase: 'run' }] }));
  const ports = [await listen(main), await listen(term)];
  await mkdir(path.join(top, 'run'), { recursive: true });
  await writeFile(path.join(top, 'run', 'term.json'), JSON.stringify({ port: ports[1], token: 't' }));
  const env = ownEnv({ CATBOX_HOME: top, CATBOX_DATA: top, CATBOX_PORT: String(ports[0]), CATBOX_CHAT_PORT: String(ports[1]) });
  let waiting = null;
  try {
    const no = await run('bin/start.mjs', ['all'], env);
    assert.equal(no.code, 1, no.text);
    assert.match(no.text, /busy-one/);
    waiting = spawn(process.execPath, [path.join(platRoot, 'bin/start.mjs'), 'all', '--wait'], { env, stdio: ['ignore', 'ignore', 'pipe'] });
    let said = ''; waiting.stderr.setEncoding('utf8'); waiting.stderr.on('data', d => { said += d; });
    await until(() => said.includes('busy-one'), '--wait 说在等哪段');
    assert.equal(waiting.exitCode, null, '还在等，没退');
    assert.ok(main.listening && term.listening);
  } finally {
    if (waiting && waiting.exitCode === null) { const gone = new Promise(r => waiting.once('exit', r)); waiting.kill('SIGKILL'); await gone; }
    for (const s of [main, term]) { s.closeAllConnections(); s.close(); }
    await rm(top, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});

test('对话页：转发的暂时错误自己接着连，卡住了就停；问着话时断线盖上转圈', { skip: browser ? false : '这台机器没装 Playwright' }, async () => {
  let opens = 0, mode = 'proxy', drop = null;
  const srv = await chatPageServer(async (req, res, p) => {
    const json = (code, j) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(j)); };
    if (p === '/term/api/open') {
      opens++;
      if (mode === 'stuck') return json(503, { stuck: true, why: '起不来的原因' });
      if (mode === 'hang') return new Promise(() => {});
      return opens < 3 ? json(502, { proxy: true, error: 'raw' }) : json(200, { kind: 'chat' });
    }
    if (p === '/term/api/agent/stream') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(`data: ${JSON.stringify({ op: 'reset', items: [], phase: 'ask', now: Date.now() })}\n\n`);
      drop = () => res.end();
    }
  });
  const page = await browser.newPage();
  try {
    await page.goto(`${srv.base}/term/chat?id=demo`);
    await until(() => drop, '暂时错误之后接上了');
    assert.equal(opens, 3);
    await page.waitForFunction(() => document.getElementById('cover').hidden);
    mode = 'hang';
    drop();
    await page.waitForFunction(() => !document.getElementById('cover').hidden && document.querySelector('#cover .cb-loading'));
    // 卡住了：说明原因，拨多久都不再自己连
    mode = 'stuck'; opens = 0;
    await page.clock.install();
    await page.reload();
    await page.waitForFunction(() => document.body.innerText.includes('起不来的原因'));
    await page.clock.runFor(120000);
    assert.equal(opens, 1);
  } finally { await page.close(); srv.close(); }
});

test('在对话里重启：起的服务不带调用方变量；发起重启的那段恢复时说已经重启好、不再「接着做」，别的段照常接着做', async () => {
  const { markRestartBy, serviceEnv, RESTARTED } = await import('../lib/start-plan.mjs');
  const { agentEnv } = await import('../lib/agent/proc.mjs');
  const env = serviceEnv({ PATH: '/bin', CATBOX_HOME: '/h', CATBOX_START_OUT: '1', CATBOX_EDIT_ID: 'a', CATBOX_EDIT_DIR: '/d', CATBOX_AGENT: 'claude', CATBOX_LOCK_HELD: 'dell' });
  assert.deepEqual(env, { PATH: '/bin', CATBOX_HOME: '/h' }, '服务环境去掉调用它的对话的变量');
  assert.equal(agentEnv({ CATBOX_START_OUT: '1' }, { CATBOX_EDIT_ID: 'x' }).CATBOX_START_OUT, undefined, 'Agent 环境也不带挪出记号');

  const top = await mkdtemp(path.join(tmpdir(), 'catbox-restart-by-'));
  try {
    const sent = [];
    const mk = () => (opts, emit) => ({
      kind: 'acp', id: () => opts.resume, async start() {}, async history() { return []; },
      send(text) { sent.push([opts.resume, text]); emit({ t: 'turn', phase: 'run' }); },
      answer() { return false; }, interrupt() {}, close() {},
    });
    assert.equal(markRestartBy({ runDir: top, env: { CATBOX_EDIT_ID: 'a.caller' }, cmd: 'main' }), false, '不停对话服务的命令不记');
    assert.equal(markRestartBy({ runDir: top, env: {}, cmd: 'restart' }), false, '不在对话里调的不记');
    assert.equal(markRestartBy({ runDir: top, env: { CATBOX_EDIT_ID: 'a.caller' }, cmd: 'restart' }), true);
    const host1 = createAgentHost({ runtimeDir: top, drivers: { antigravity: mk() }, version: async () => '' });
    (await host1.open('a.caller', { cwd: top, spec: { agent: 'antigravity', resume: 'n1' } })).send('升级并重启');
    (await host1.open('b.other', { cwd: top, spec: { agent: 'antigravity', resume: 'n2' } })).send('长任务');
    host1.shutdown();
    const host2 = createAgentHost({ runtimeDir: top, drivers: { antigravity: mk() }, version: async () => '' });
    sent.length = 0;
    await host2.open('a.caller', { cwd: top, spec: { agent: 'antigravity', resume: 'n1' } });
    await host2.open('b.other', { cwd: top, spec: { agent: 'antigravity', resume: 'n2' } });
    await until(() => sent.length >= 2, '两段都接着做');
    assert.deepEqual(Object.fromEntries(sent.map(([k, t]) => [k, t.split('【用户这次说的】\n').pop()])), { n1: RESTARTED, n2: '接着做。' });
    // 英文界面：接着做的那句是英文；对话服务照个人数据目录里的设置认语言，读不到算中文
    const { uiLang } = await import('../chat-server.mjs'), was = process.env.CATBOX_DATA;
    try {
      process.env.CATBOX_DATA = top; assert.equal(uiLang(), 'zh');
      await writeFile(path.join(top, 'theme.json'), '{"lang":"en"}'); assert.equal(uiLang(), 'en');
    } finally { if (was === undefined) delete process.env.CATBOX_DATA; else process.env.CATBOX_DATA = was; }
    host2.shutdown(); sent.length = 0;
    const host3 = createAgentHost({ runtimeDir: top, drivers: { antigravity: mk() }, version: async () => '', lang: () => 'en' });
    await host3.open('b.other', { cwd: top, spec: { agent: 'antigravity', resume: 'n2' } });
    await until(() => sent.length >= 1, '接着做');
    assert.match(sent[0][1], /Continue the work that was interrupted\.$/);
    host3.closeAll();
  } finally { await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
});

test('Agent 和终端拿到这一套主服务的地址（CATBOX_API）：另起的实例里跑脚本不打到正式版；上面传下来的不算', async () => {
  const { agentEnv } = await import('../lib/agent/proc.mjs');
  const { sessionEnv } = await import('../lib/term/service.mjs');
  for (const f of [agentEnv, sessionEnv]) {
    assert.equal(f({ CATBOX_PORT: '4620', CATBOX_API: 'http://127.0.0.1:4500' }, {}).CATBOX_API, 'http://127.0.0.1:4620', '按这一套的端口');
    assert.equal(f({}, {}).CATBOX_API, 'http://127.0.0.1:4500', '正式版');
    assert.equal(f({ CATBOX_PORT: '4620' }, {}).CATBOX_PORT, undefined, '端口变量本身照样不往下传');
  }
});

test('第二个对话服务用了同一个运行目录：不改 term.json；转发碰上口令不认的对话服务给等待页 / 暂时性错误，不露它的报错', async () => {
  const { createTerm } = await import('../lib/term/service.mjs');
  const { createTermProxy } = await import('../lib/term-proxy.mjs');
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-term-own-'));
  const run = path.join(top, 'run'), other = path.join(top, 'other');
  let a, b, c, front;
  try {
    a = await createTerm({ port: 0, runtimeDir: run });
    b = await createTerm({ port: 0, runtimeDir: run });
    const info = JSON.parse(await readFile(path.join(run, 'term.json'), 'utf8'));
    assert.equal(info.port, a.port, '先起的那个还活着：后起的不登记');
    // 原来那个收掉了：再起的照常登记
    await a.close(); a = null;
    c = await createTerm({ port: 0, runtimeDir: run });
    assert.equal(JSON.parse(await readFile(path.join(run, 'term.json'), 'utf8')).port, c.port);
    // 记着的端口上换成了别的实例（口令不同）：页面请求给等待页，接口请求回 503 且标明是转发的暂时错误
    const stranger = await createTerm({ port: 0, runtimeDir: other });
    const proxy = createTermProxy({ termInfo: async () => ({ port: stranger.port, token: c.token }) });
    front = http.createServer((req, res) => proxy(req, res, new URL(req.url, 'http://x')));
    await new Promise(r => front.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${front.address().port}`;
    const page = await fetch(`${base}/term/chat?id=x`, { headers: { Accept: 'text/html' } });
    assert.equal(page.status, 503);
    assert.match(await page.text(), /对话服务正在启动/);
    const api = await fetch(`${base}/term/api/sessions`);
    assert.equal(api.status, 503);
    assert.equal((await api.json()).proxy, true);
    await stranger.close();
  } finally {
    front?.close();
    for (const t of [a, b, c]) await t?.close?.();
    await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 });
  }
});

test('低版本 CLI 提示在同一对话重开或重启后只记 1 条，不重复刷屏', async () => {
  const { versionNote } = await import('../lib/agent/host.mjs');
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-vernote-'));
  const runDir = path.join(top, 'run'), archiveDir = path.join(top, 'archive'), chatDir = path.join(top, 'chat');
  const want = versionNote('claude', '0.0.1');
  assert.ok(want, '0.0.1 应触发低版本提示');
  const mk = () => (opts) => ({
    kind: 'claude',
    id: () => opts.resume || 'nat-v1',
    async start() {},
    async history() { return []; },
    send() {},
    answer() { return false; },
    interrupt() {},
    close() {},
  });
  let host1, host2;
  try {
    host1 = createAgentHost({ runtimeDir: runDir, archiveDir, drivers: { claude: mk() }, version: async () => '0.0.1' });
    const s1 = await host1.open('demo.ver', { cwd: chatDir, spec: { agent: 'claude', resume: 'nat-v1' } });
    await until(() => s1.snapshot().items.some(x => x.k === 'note' && x.text === want), '低版本提示');
    assert.equal(s1.snapshot().items.filter(x => x.k === 'note' && x.text === want).length, 1, '首次打开应提示 1 次');

    host1.close('demo.ver');
    await host1.flush();

    // 同一 host 重开同一对话：不再重复追加
    const s2 = await host1.open('demo.ver', { cwd: chatDir, spec: { agent: 'claude', resume: 'nat-v1' } });
    for (let i = 0; i < 5; i++) await new Promise(setImmediate);
    assert.equal(s2.snapshot().items.filter(x => x.k === 'note' && x.text === want).length, 1, '同进程重开不应重复追加');
    host1.close('demo.ver');
    await host1.flush();

    // 模拟重启（新 host）再打开同一对话：仍只保留 1 条
    let verDone = false;
    host2 = createAgentHost({ runtimeDir: runDir, archiveDir, drivers: { claude: mk() }, version: async () => { verDone = true; return '0.0.1'; } });
    const s3 = await host2.open('demo.ver', { cwd: chatDir, spec: { agent: 'claude', resume: 'nat-v1' } });
    await until(() => verDone, '查过版本');
    for (let i = 0; i < 5; i++) await new Promise(setImmediate);
    assert.equal(s3.snapshot().items.filter(x => x.k === 'note' && x.text === want).length, 1, '重启后重开也不应重复追加');
  } finally {
    host1?.closeAll();
    host2?.closeAll();
    await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 });
  }
});

test('正回着就归档：记一句这一轮没做完，恢复后再打开还看得到；空闲时收掉不记', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-archive-cut-'));
  try {
    const mk = () => (opts, emit) => ({
      kind: 'acp', id: () => opts.resume || 'nat-a1',
      async start() {}, async history() { return [{ k: 'me', text: '旧对话' }, { k: 'ai', text: '旧回复' }]; },
      send() { emit({ t: 'turn', phase: 'run' }); emit({ t: 'ai', text: '说到一半' }); },
      answer() { return false; }, interrupt() {}, close() {},
    });
    const host = () => createAgentHost({ runtimeDir: top, archiveDir: path.join(top, 'history'), drivers: { antigravity: mk() }, version: async () => '' });
    const spec = { cwd: top, spec: { agent: 'antigravity', resume: 'nat-a1' } }, note = '归档时停下了，这一轮没做完';
    const has = s => s.snapshot().items.filter(x => x.k === 'note' && x.text === note).length;
    const a = host();
    (await a.open('one', spec)).send('做件长事');
    a.close('one', { note });
    await a.flush();
    const back = await a.open('one', spec);
    assert.equal(has(back), 1);
    a.close('one', { note });
    await a.flush();
    assert.equal(has(await a.open('one', spec)), 1, '空闲时收掉不多记');
    a.closeAll();
  } finally { await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});

test('归档那样收（清缓存、带说明）：说明和最后几句照样进档案；刚答完、答的时候又发来过话的不当成空闲收掉', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-archive-keep-'));
  try {
    let out;
    const mk = () => (opts, emit) => { out = emit; return {
      kind: 'claude', id: () => opts.resume || 'nat-k1', async start() {}, async history() { return []; },
      send() { emit({ t: 'turn', phase: 'run' }); }, answer() { return false; }, interrupt() {}, close() {},
    }; };
    const host = createAgentHost({ runtimeDir: top, archiveDir: path.join(top, 'history'), drivers: { claude: mk() }, version: async () => '' });
    const spec = { cwd: top, spec: { agent: 'claude', resume: 'nat-k1' } }, note = '归档时停下了，这一轮没做完';
    const s = await host.open('one', spec);
    s.send('写长文'); s.send('顺便算个数');
    out({ t: 'turn', phase: 'done' });
    assert.equal(await host.holdForBackground('one', { idle: true, label: '' }), 'run', '命令行正要接着做排着的那句');
    s.send('最后一句');
    host.close('one', { clear: true, note });
    await host.flush(); await host.clearCache('one');
    const said = (await host.open('one', { ...spec, spec: { agent: 'claude', resume: '' } })).snapshot().items.map(x => x.text);
    assert.deepEqual(said, ['写长文', '顺便算个数', '正在干活，本轮结束后再换过去', '最后一句', note]);
    host.closeAll();
  } finally { await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});

test('新开以后一句没说过的那段接不上：安静地再开一段；说过话的照样告诉用户', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-blank-'));
  try {
    let n = 0;
    const mk = () => (opts, emit) => { let id = opts.resume; return {
      kind: 'codex', id: () => id,
      async start() { if (opts.resume) emit({ t: 'fresh', text: 'no rollout found' }); id = `t${++n}`; emit({ t: 'id', id }); },
      async history() { return []; }, send() { emit({ t: 'turn', phase: 'run' }); emit({ t: 'turn', phase: 'done' }); }, answer() { return false; }, interrupt() {}, close() {},
    }; };
    const dir = path.join(top, 'history'), host = createAgentHost({ runtimeDir: top, archiveDir: dir, drivers: { codex: mk() }, version: async () => '' });
    const { createArchive } = await import('../lib/agent/archive.mjs');
    await createArchive({ dir }).append('one', [{ k: 'me', text: '跟别家说的', at: 1000 }, { k: 'ai', text: '好', at: 1001 }], { agent: 'claude' });
    const open = resume => host.open('one', { cwd: top, spec: { agent: 'codex', resume } }), told = s => s.snapshot().items.some(x => x.k === 'note' && /新开了一段/.test(x.text));
    await open(''); host.close('one');
    const again = await open('t1');
    assert.equal(told(again), false);
    again.send('说句话'); host.close('one'); await host.flush();
    assert.equal(told(await open('t2')), true);
    host.closeAll();
  } finally { await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});

test('没有「还没说过话」记号的老数据：换到这家后一句没说过的不提接不上；说过话的、认不准的照样提', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-unsaid-'));
  try {
    const { createArchive } = await import('../lib/agent/archive.mjs');
    const mk = (opts, emit) => { let id = opts.resume; return {
      kind: 'codex', id: () => id,
      async start() { if (opts.resume) emit({ t: 'fresh', text: 'no rollout found' }); id = 'new'; emit({ t: 'id', id }); },
      async history() { return []; }, send() {}, answer() { return false; }, interrupt() {}, close() {},
    }; };
    const dir = path.join(top, 'history'), old = createArchive({ dir });
    const say = (id, at, agent, native) => old.append(id, [{ k: 'me', text: `话${at}`, at }, { k: 'ai', text: '好', at: at + 1 }], { agent, native, home: path.join(top, id) });
    await say('blank', 1000, 'claude', 'c1');
    await say('said', 1000, 'claude', 'c1'); await say('said', 2000, 'codex', 'x1');
    await say('back', 1000, 'codex', 'x1'); await say('back', 2000, 'claude', 'c1');
    await say('vague', 1000, 'codex', ''); await say('vague', 2000, 'claude', 'c1');
    await say('same', 1000, 'claude', 'c1'); await say('same', 2000, 'codex', 'x0');
    const host = createAgentHost({ runtimeDir: top, archiveDir: dir, drivers: { codex: mk }, version: async () => '' }), got = {};
    for (const id of ['blank', 'said', 'back', 'vague', 'same']) got[id] = (await host.open(id, { cwd: path.join(top, id), spec: { agent: 'codex', resume: 'x1' } })).snapshot().items.some(x => x.k === 'note' && /新开了一段/.test(x.text));
    assert.deepEqual(got, { blank: false, said: true, back: true, vague: true, same: true });
    host.closeAll(); await host.flush();
  } finally { await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});
