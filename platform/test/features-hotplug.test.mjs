// 热插拔与自动刷新：MCP/技能变动续接、监控过滤、静态界面刷新
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCatbox } from '../server.mjs';
import { createHotplug, extractCodexMcp } from '../core/hotplug.mjs';
import { createSession } from '../lib/agent/session.mjs';
import { createAgentHost } from '../lib/agent/host.mjs';

const platRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const until = async (ok, what, ms = 10000) => { for (const end = Date.now() + ms; !(await ok());) { if (Date.now() > end) assert.fail(`等不到：${what}`); await new Promise(r => setTimeout(r, 5)); } };

test('MCP/技能热插拔（session.reload 与 host.reloadAll）：空闲即刻无感续接、忙时延后到本轮结束', async () => {
  const boots = [];
  const sent = [];
  const makeFakeDriver = (opts, emit) => {
    const rec = { opts, closed: false, emit, id: opts.resume || `nat-${boots.length + 1}` };
    boots.push(rec);
    return {
      kind: 'acp',
      id: () => rec.id,
      async start() {},
      async history() { return [{ k: 'me', text: '之前的消息' }, { k: 'ai', text: '之前的回复' }]; },
      send(text) { sent.push({ boot: boots.indexOf(rec), text }); emit({ t: 'turn', phase: 'run' }); },
      answer() { return false; },
      interrupt() {},
      close() { rec.closed = true; },
    };
  };

  // 1. 空闲会话立刻无感重载：保留历史条目、续接原 native ID、不重发旧 prompt
  const s = createSession({
    id: 'life.seaside',
    agent: 'antigravity',
    options: { cwd: '/tmp', resume: 'sess-001', prompt: '不要重发这条' },
    drivers: { antigravity: makeFakeDriver },
    log: () => {},
  });
  await s.start();
  // start() 发出了初始 prompt，让这一轮先结束
  boots[0].emit({ t: 'ai', text: '收到' });
  boots[0].emit({ t: 'turn', phase: 'done' });
  assert.equal(s.phase, 'done');
  const countBefore = s.snapshot().items.length;

  const r1 = s.reload('browser MCP 同步');
  assert.deepEqual(r1, { ok: true, deferred: false, asleep: true });
  // 没有后台要问（bgBusy 没给）：reload 当场就收掉、睡下，返回时已经定了
  assert.equal(boots[0].closed, true, '闲着的会话：旧驱动当场收掉');
  assert.equal(boots.length, 1, '闲着的会话不该马上起新驱动（没人用的 Agent 不提前起）');
  assert.equal(s.native(), 'sess-001');
  // 再来一次配置更新：还睡着，不重复收、不起
  assert.deepEqual(s.reload('又更新了'), { ok: true, deferred: false, asleep: true });
  assert.equal(boots.length, 1);
  // 旧驱动迟到的退出不算这一段没了
  boots[0].emit({ t: 'exit' });
  assert.notEqual(s.phase, 'gone');
  assert.equal(s.snapshot().items.length, countBefore, '重载不应清空或重复对话记录');

  // 2. 下次说话才起，接着原来那段，这句交给新驱动
  s.send('查一下票价');
  assert.equal(s.phase, 'run');
  await until(() => sent.some(x => x.boot === 1), '新驱动起好、收到叫醒它的那句');
  assert.equal(boots.length, 2, '说话时才起新驱动');
  assert.equal(boots[1].opts.resume, 'sess-001', '新驱动应续接原 native ID');
  assert.equal(boots[1].opts.prompt, '', '重载不应重发初始 prompt');
  assert.ok(sent.some(x => x.boot === 1 && x.text === '查一下票价'), '叫醒它的那句交给新驱动');

  // 3. 忙碌中（phase === run）不打断，延后到本轮结束后自动重载，且排队消息走新驱动
  const r2 = s.reload('MCP 更新');
  assert.deepEqual(r2, { ok: true, deferred: true });
  assert.equal(boots.length, 2, '干活中途不应打断当前驱动');
  // 用户在干活中又发了一句，应排队等重载完由新驱动处理
  s.send('顺便看下停车场');
  boots[1].emit({ t: 'ai', text: '票价 45 加元' });
  boots[1].emit({ t: 'turn', phase: 'done' });
  await until(() => sent.some(x => x.boot === 2), '延后的重载起好新驱动、送出排着的那句');
  assert.equal(boots.length, 3, '本轮完成后应自动触发延后的重载');
  assert.equal(boots[1].closed, true);
  assert.equal(boots[2].opts.resume, 'sess-001');
  assert.ok(sent.some(x => x.boot === 2 && x.text.includes('停车场')), '排队消息应交给重载后的新驱动');
  s.close();

  // 3. host.reloadAll 按 agent 精准过滤
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-host-reload-'));
  try {
    const hostBoots = [];
    const mk = name => (opts, emit) => {
      const rec = { name, opts, emit, closed: false };
      hostBoots.push(rec);
      return { kind: name, id: () => `${name}-1`, async start() {}, async history() { return []; }, send() {}, answer() { return false; }, interrupt() {}, close() { rec.closed = true; } };
    };
    const host = createAgentHost({ runtimeDir: top, drivers: { claude: mk('claude'), codex: mk('codex') }, version: async () => '' });
    await host.open('p1', { cwd: top, spec: { agent: 'claude' } });
    await host.open('p2', { cwd: top, spec: { agent: 'codex' } });
    const resClaude = host.reloadAll({ agent: 'claude', reason: 'claude MCP 更新' });
    assert.deepEqual(resClaude, { count: 1, ids: ['p1'], deferred: [] });
    // 平台的会话先问后台还等不等（异步），问完才收：等到收掉
    await until(() => hostBoots.find(x => x.name === 'claude').closed, 'claude 会话的进程收掉');
    assert.equal(hostBoots.find(x => x.name === 'claude').closed, true, '闲着的 claude 会话：进程收掉');
    assert.equal(hostBoots.filter(x => x.name === 'claude').length, 1, '闲着的不提前起');
    assert.equal(hostBoots.find(x => x.name === 'codex').closed, false, '不应误重载 codex 会话');
    host.get('p1').send('醒醒');
    await until(() => hostBoots.filter(x => x.name === 'claude').length === 2, '说话时再起 claude');
    assert.equal(hostBoots.filter(x => x.name === 'claude').length, 2, '说话时再起');
    host.closeAll();
  } finally {
    // 关掉后对话缓存可能还在往 chat-cache 里落盘，删目录会撞上 ENOTEMPTY：让 rm 等一下重试
    await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 });
  }
});
test('MCP/技能热插拔监控（hotplug.mjs）：精准过滤无关写入、三家独立触发与 HTTP 接口鉴权', async () => {
  // 纯函数测试：Codex TOML 仅提取 [mcp_servers.*]
  const sampleToml = [
    'model = "gpt-5.4"',
    '[projects."/tmp/a"]',
    'trust_level = "trusted"',
    '[mcp_servers.browser]',
    'command = "/tools/run.sh"',
    '[mcp_servers.browser.env]',
    'FOO = "1"',
    '[features]',
    'shell_snapshot = true',
  ].join('\n');
  const extracted = extractCodexMcp(sampleToml);
  assert.match(extracted, /\[mcp_servers\.browser\]/);
  assert.match(extracted, /FOO = "1"/);
  assert.equal(extracted.includes('gpt-5.4'), false);
  assert.equal(extracted.includes('shell_snapshot'), false);

  const top = await mkdtemp(path.join(tmpdir(), 'catbox-hotplug-'));
  const fakeHome = path.join(top, 'home');
  const skillsDir = path.join(top, 'skills');
  await mkdir(path.join(fakeHome, '.codex'), { recursive: true });
  await mkdir(path.join(fakeHome, '.gemini', 'config'), { recursive: true });
  await mkdir(path.join(skillsDir, 'demo'), { recursive: true });
  await writeFile(path.join(fakeHome, '.claude.json'), JSON.stringify({ mcpServers: {}, projects: { '/a': { lastCost: 1 } } }));
  await writeFile(path.join(fakeHome, '.codex', 'config.toml'), 'model = "gpt-5.4"\n');
  await writeFile(path.join(fakeHome, '.gemini', 'config', 'mcp_config.json'), JSON.stringify({ mcpServers: {} }));
  await writeFile(path.join(skillsDir, 'demo', 'SKILL.md'), '---\nname: demo\n---\n');

  const calls = [];
  const chat = {
    async term(api, { body } = {}) {
      calls.push({ api, body });
      return { ok: true, status: 200, json: async () => ({ ok: true, count: 1, ids: ['catbox'], deferred: [] }) };
    },
  };
  const skillEvents = [];
  const hp = createHotplug({ homeDir: fakeHome, skillsDir, chat, onSkillsChange: r => skillEvents.push(r), log: () => {} });
  // 监控按 (mtime, size) 认文件动没动：每次写完把 mtime 往后拨一秒，保证认得出「动了」（不靠真等时间走）
  let stamp = Math.floor(Date.now() / 1000);
  const put = async (file, text) => { await writeFile(file, text); stamp += 1; await utimes(file, stamp, stamp); };

  try {
    // 1. 首次建立基线，不触发重载
    assert.deepEqual((await hp.tick()).changed, []);
    assert.equal(calls.length, 0);

    // 2. ~/.claude.json 写入无关字段（如对话耗时/缓存）——零误触发
    await put(path.join(fakeHome, '.claude.json'), JSON.stringify({ mcpServers: {}, projects: { '/a': { lastCost: 99, history: ['hi'] } } }));
    assert.deepEqual((await hp.tick()).changed, []);
    assert.equal(calls.length, 0, 'Claude 非 MCP 字段改动不应触发重载');

    // 3. ~/.claude.json 新增 mcpServers ——仅重载 claude
    await put(path.join(fakeHome, '.claude.json'), JSON.stringify({ mcpServers: { browser: { command: '/run.sh' } }, projects: { '/a': { lastCost: 99 } } }));
    assert.deepEqual((await hp.tick()).changed, ['claude']);
    assert.equal(calls.at(-1).body.agent, 'claude');

    // 4. ~/.codex/config.toml 改非 MCP 字段不触发，新增 [mcp_servers.browser] 仅重载 codex
    await put(path.join(fakeHome, '.codex', 'config.toml'), 'model = "gpt-5.5"\n');
    assert.deepEqual((await hp.tick()).changed, []);
    await put(path.join(fakeHome, '.codex', 'config.toml'), 'model = "gpt-5.5"\n[mcp_servers.browser]\ncommand = "/run.sh"\n');
    assert.deepEqual((await hp.tick()).changed, ['codex']);
    assert.equal(calls.at(-1).body.agent, 'codex');

    // 5. ~/.gemini/config/mcp_config.json 改动 ——仅重载 antigravity
    await put(path.join(fakeHome, '.gemini', 'config', 'mcp_config.json'), JSON.stringify({ mcpServers: { browser: { command: '/run.sh' } } }));
    assert.deepEqual((await hp.tick()).changed, ['antigravity']);
    assert.equal(calls.at(-1).body.agent, 'antigravity');

    // 6. 技能目录新增技能 ——重载全部 Agent（agent: ''）
    await mkdir(path.join(skillsDir, 'new-skill'), { recursive: true });
    await writeFile(path.join(skillsDir, 'new-skill', 'SKILL.md'), '---\nname: new-skill\n---\n');
    const skTick = await hp.tick();
    assert.ok(skTick.changed.includes('skills'));
    assert.equal(calls.at(-1).body.agent, '');
    assert.deepEqual(skillEvents, ['技能目录更新'], '磁盘技能目录更新应触发 onSkillsChange 推送 SSE');

    // 6b. browser-extension-token 更新 ——同样自动重载全部 Agent
    const tokenFile = path.join(top, 'browser-extension-token');
    const hpTok = createHotplug({ homeDir: fakeHome, skillsDir, tokenFile, chat, log: () => {} });
    assert.deepEqual((await hpTok.tick()).changed, []);
    await writeFile(tokenFile, 'tok-secret-123\n');
    assert.ok((await hpTok.tick()).changed.includes('skills'));
    assert.equal(calls.at(-1).body.agent, '');
    hpTok.stop();

    // 7. 主服务 HTTP 接口 POST /api/talk/reload 鉴权（缺 X-Catbox 拒 403，带标记转发）
    const boxHome = path.join(top, 'box-home');
    await mkdir(path.join(boxHome, 'run'), { recursive: true });
    await writeFile(path.join(boxHome, 'run', 'term.json'), JSON.stringify({ port: 4599, token: 'deadbeef' }));
    const forwarded = [];
    const box = createCatbox({
      home: boxHome,
      selfDir: platRoot,
      skillsDir,
      agentOptions: { models: async () => ({}) },
      fetchImpl: async (url, init) => {
        forwarded.push({ url, method: init?.method, body: JSON.parse(init?.body || '{}') });
        return { ok: true, status: 200, json: async () => ({ ok: true, count: 2, ids: ['catbox', 'life.seaside'], deferred: ['catbox'] }) };
      },
    });
    await new Promise(r => box.server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${box.server.address().port}`;
    try {
      const denied = await fetch(`${base}/api/talk/reload`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      assert.equal(denied.status, 403, '缺少 X-Catbox 头应返回 403');
      const okRes = await fetch(`${base}/api/talk/reload`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' },
        body: JSON.stringify({ agent: 'antigravity', reason: '单测热重载' }),
      });
      assert.equal(okRes.status, 200);
      const j = await okRes.json();
      assert.equal(j.ok, true);
      assert.equal(j.count, 2);
      assert.deepEqual(j.deferred, ['catbox']);
      assert.match(forwarded.at(-1).url, /\/api\/reload$/);
      assert.equal(forwarded.at(-1).body.agent, 'antigravity');
    } finally {
      await new Promise(r => box.server.close(r));
    }
  } finally {
    hp.stop();
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
test('项目静态界面与图标自动刷新（ui-watch.mjs）：产物与图标变动自动递增时间戳、POST /api/ui/reload 显式触发与鉴权', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-uiwatch-'));
  const home = path.join(top, 'home');
  const proj = path.join(top, 'trip');
  await mkdir(path.join(proj, 'site', 'dist'), { recursive: true });
  await mkdir(home, { recursive: true });

  await writeFile(path.join(proj, 'icon.svg'), '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"/></svg>');
  await writeFile(path.join(proj, 'site', 'dist', 'index.html'), '<!doctype html><html><body>v1</body></html>');
  await writeFile(path.join(proj, 'site', 'dist', 'app.js'), 'console.log("v1");');
  // 时间戳取文件 mtime：起头的几份拨回一小时前，后面一改 mtime 一定更新（不靠真等时间走）
  const hourAgo = Date.now() / 1000 - 3600;
  for (const f of ['icon.svg', 'site/dist/index.html', 'site/dist/app.js']) await utimes(path.join(proj, f), hourAgo, hourAgo);
  await writeFile(path.join(proj, 'catbox.json'), JSON.stringify({
    name: '海边测试',
    icon: 'icon.svg',
    tabs: [
      { id: 'plan', name: '行程', file: 'site/dist/index.html' },
      { name: '动态页', url: 'http://127.0.0.1:3999/' },
    ],
  }));
  await writeFile(path.join(home, 'roots.json'), JSON.stringify([{ id: 'trip', dir: proj }]));

  const box = createCatbox({ home, selfDir: platRoot, agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${box.server.address().port}`;
  try {
    const getNode = async () => (await fetch(`${base}/api/tree`).then(r => r.json())).nodes.find(n => n.id === 'trip');
    const n1 = await getNode();
    assert.ok(n1.iconStamp > 0, '应返回图标时间戳');
    assert.ok(n1.uiStamps['行程'] > 0, '静态 file 页签应返回产物时间戳');

    // 1. 仅修改静态产物同目录的 app.js（不改 index.html）→ 清理缓存后 uiStamps 自动递增
    await writeFile(path.join(proj, 'site', 'dist', 'app.js'), 'console.log("v2");');
    box.uiWatch.invalidate();
    const n2 = await getNode();
    assert.ok(n2.uiStamps['行程'] > n1.uiStamps['行程'], '产物资源变动应自动递增 uiStamps');

    // 2. 更新 icon.svg → iconStamp 自动递增
    await writeFile(path.join(proj, 'icon.svg'), '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10"/></svg>');
    box.uiWatch.invalidate();
    const n3 = await getNode();
    assert.ok(n3.iconStamp > n1.iconStamp, '图标文件变动应自动递增 iconStamp');

    // 3. POST /api/ui/reload 鉴权（缺 X-Catbox 拒 403；未知项目 404；按中文名触发同时刷新静态与动态页签）
    const denied = await fetch(`${base}/api/ui/reload`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(denied.status, 403);
    const notFound = await fetch(`${base}/api/ui/reload`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' }, body: JSON.stringify({ id: '不存在' }) });
    assert.equal(notFound.status, 404);
    const okRes = await fetch(`${base}/api/ui/reload`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' }, body: JSON.stringify({ id: '海边测试' }) });
    assert.equal(okRes.status, 200);
    const rj = await okRes.json();
    assert.equal(rj.ok, true);
    assert.equal(rj.id, 'trip');
    const n4 = await getNode();
    assert.ok(n4.uiStamps['行程'] >= rj.stamp, '显式刷新应递增静态页签时间戳');
    assert.ok(n4.uiStamps['动态页'] >= rj.stamp, '显式刷新应支持动态 URL 页签');
    assert.ok(n4.iconStamp >= rj.stamp, '显式刷新应递增图标时间戳');
    // 只刷一页：tab 写页编号
    const one = await fetch(`${base}/api/ui/reload`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' }, body: JSON.stringify({ id: 'trip', tab: 'plan' }) }).then(r => r.json());
    const n5 = await getNode();
    assert.ok(n5.uiStamps['行程'] >= one.stamp, 'tab 写页编号只刷这一页');
    assert.ok(n5.uiStamps['动态页'] < one.stamp, '别的页不跟着刷');

    // 全部重载（不带 id）：页面都换新，图标文件没变就还是原来的版本，设备上存着的图标不用重下
    const all = await fetch(`${base}/api/ui/reload`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' }, body: '{}' }).then(r => r.json());
    const n6 = await getNode();
    assert.ok(n6.uiStamps['行程'] >= all.stamp && n6.uiStamps['动态页'] >= all.stamp, '全部重载：页面都换新');
    assert.equal(n6.iconStamp, n5.iconStamp, '全部重载不算图标换了');

    // 4. 外壳契约检查：防抖刷新、跳过 busy 与 keep 页签
    const shellJs = await readFile(path.join(platRoot, 'web/shell.js'), 'utf8');
    assert.match(shellJs, /function syncUiStamps\(/);
    assert.match(shellJs, /function scheduleUiReload\(/);
    assert.match(shellJs, /busyList\.includes\(node\.name\)/, '右栏自动刷新应跳过 busy 项目');
  } finally {
    await new Promise(r => box.server.close(r));
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('热插拔：重载没成就不记新基线，下一轮接着试，成了才算', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-hotplug-retry-'));
  const file = path.join(top, '.claude.json');
  await writeFile(file, JSON.stringify({ mcpServers: {} }));
  let ok = false, calls = 0;
  const chat = { term: async () => { calls++; return { ok, status: ok ? 200 : 503, json: async () => ({ count: 0, ids: [] }) }; } };
  const hp = createHotplug({ homeDir: top, skillsDir: path.join(top, 'skills'), chat, log: () => {} });
  try {
    await hp.tick();
    await writeFile(file, JSON.stringify({ mcpServers: { a: { command: '/x.sh' } } }));
    await utimes(file, 2e9, 2e9);
    assert.deepEqual((await hp.tick()).changed, ['claude']);
    ok = true;
    assert.deepEqual((await hp.tick()).changed, ['claude'], '上次没成，这轮接着试');
    assert.deepEqual((await hp.tick()).changed, []);
    assert.equal(calls, 2);
  } finally { await rm(top, { recursive: true, force: true }); }
});
