// 审核第三步「审代码」补齐的回归测试：about/readme 试用版隔离、并发 open/limits 串行、开发页的刷新与脱敏、重起中关掉
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createTree } from '../core/tree.mjs';
import { createSkills } from '../core/skills.mjs';
import { createLimits } from '../core/limits.mjs';
import { createAgentHost } from '../lib/agent/host.mjs';
import { createDev } from '../core/dev.mjs';
import { createSession } from '../lib/agent/session.mjs';
import { until } from './_until.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

test('安全：POST /api/about/readme 试用版不写', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'cb-readme-guard-'));
  const skills = createSkills({ root: top, selfDir: plat });
  const call = async (opts = {}) => {
    let out = null;
    await skills.handle({
      req: { method: 'POST', headers: {} },
      res: {},
      url: new URL('http://127.0.0.1/api/about/readme'),
      send: (code, body) => { out = { code, body }; },
      body: async () => ({ id: 'catbox', lang: 'zh', text: 'x' }),
      remote: !!opts.remote,
    });
    return out;
  };
  const prev = process.env.CATBOX_STAGING;
  try {
    delete process.env.CATBOX_STAGING;
    process.env.CATBOX_STAGING = '1';
    const rStage = await call({ remote: false });
    assert.equal(rStage?.code, 403);
  } finally {
    if (prev == null) delete process.env.CATBOX_STAGING; else process.env.CATBOX_STAGING = prev;
    await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 }); // 关掉的会话还在往 chat-cache 落盘：删目录撞上就重试
  }
});

test('并发：host.open() 并发打开同一对话只启动一次底层驱动，不重复拉起孤儿进程', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'cb-host-race-'));
  // 驱动起到一半扣着：等第一个起起来了再放行，两次 open 都已经发出去，第二次只能撞上正在起的那个
  let starts = 0, letGo;
  const gate = new Promise(r => { letGo = r; });
  const drivers = {
    claude: () => ({
      start: async () => { starts++; await gate; },
      send: async () => {},
      history: async () => [],
      on: () => {},
      close: () => {},
      native: () => 'sid-1',
    }),
  };
  const host = createAgentHost({
    runtimeDir: top,
    archiveDir: path.join(top, 'archive'),
    drivers,
    ensureLocal: async () => { await gate; },
  });
  try {
    const where = { cwd: top, spec: { agent: 'claude' } };
    const both = Promise.all([host.open('demo', where), host.open('demo', where)]);
    for (const end = Date.now() + 10000; starts < 1;) { if (Date.now() > end) assert.fail('等不到：底层驱动开始起'); await new Promise(r => setImmediate(r)); }
    letGo();
    const [a, b] = await both;
    assert.equal(a, b, '并发 open 应返回同一个 session 实例');
    assert.equal(starts, 1, '底层驱动只能启动一次');
    host.close('demo');
  } finally {
    await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 }); // 关掉的会话还在往 chat-cache 落盘：删目录撞上就重试
  }
});

test('并发：createLimits 同时两次改记号，盘上留的是后一次的样子', async t => {
  const top = await mkdtemp(path.join(tmpdir(), 'cb-limits-race-'));
  t.after(() => rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 }));
  const file = path.join(top, 'limit-waits.json'), now = Date.now();
  // 先写的那份大（还带着 a 的长话），后写的那份小：不排队的话大的后落盘，盖掉小的
  const wait = text => ({ id: 'x', at: now, due: 0, text });
  await writeFile(file, JSON.stringify({ a: wait('长'.repeat(4e6)), b: wait('') }));
  const lim = createLimits({ file, chat: {}, agents: {}, now: () => now });
  await Promise.all([lim.forget(['b']), lim.forget(['a'])]);
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), {});
});

test('开着的「开发」页：命令行写进优化记录，跟着刷新', async t => {
  const top = await mkdtemp(path.join(tmpdir(), 'cb-dev-watch-')), seen = [];
  let start, stop;
  createDev({ home: top, selfDir: path.join(top, 'platform'), events: { addWatcher: (a, b) => { start = a; stop = b; }, emit: x => seen.push(x), clientCount: () => 1 } });
  t.after(async () => { stop(); await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); });
  await start();
  // 监听刚挂上那一下的改动系统可能不报：隔半秒再写一次
  let wrote = 0;
  await until(async () => {
    if (Date.now() - wrote > 500) { wrote = Date.now(); await writeFile(path.join(top, 'review-tests.json'), '{"runs":[]}'); }
    return seen.includes('tests');
  }, '测试页收到刷新');
});

test('模板目录里带 scripts.test 的 package.json：这段对话的「开发」页认得出能跑测试', async t => {
  const top = await mkdtemp(path.join(tmpdir(), 'cb-dev-tpl-')), dir = path.join(top, 'chat'), templateDir = path.join(top, 'tpl');
  t.after(() => rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
  for (const d of [dir, templateDir]) await mkdir(d);
  await writeFile(path.join(templateDir, 'package.json'), '{"scripts":{"test":"node --test"}}');
  const dev = createDev({ home: path.join(top, 'home'), selfDir: path.join(top, 'platform'), tree: { nodes: async () => [{ id: 'x', name: 'x', dir, templateDir }] } });
  let got;
  await dev.handle({ req: { method: 'GET', headers: {} }, res: {}, url: new URL('http://x/api/dev?id=x'), send: (_, j) => { got = j; }, body: async () => ({}) });
  assert.deepEqual([got.tests.configured, got.tests.command], [true, 'npm test']);
});

test('设置页的备份位置：用户目录写成 ~，不露用户名', async t => {
  const top = await mkdtemp(path.join(tmpdir(), 'cb-dev-home-')), was = [process.env.HOME, process.env.USERPROFILE];
  t.after(async () => {
    for (const [k, v] of [['HOME', was[0]], ['USERPROFILE', was[1]]]) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });
  process.env.HOME = process.env.USERPROFILE = top;
  await mkdir(path.join(top, '盘'));
  await writeFile(path.join(top, 'backup.json'), JSON.stringify({ kind: 'folder', folder: path.join(top, '盘') }));
  const dev = createDev({ home: top, selfDir: path.join(top, 'platform') });
  let got;
  await dev.handle({ req: { method: 'GET', headers: {} }, res: {}, url: new URL('http://x/api/dev/integrations'), send: (_, j) => { got = j; }, body: async () => ({}) });
  assert.equal(got.backup.folder, `~${path.sep}盘`);
});

test('换配置重起到一半这段对话关了：刚起好的那个也收掉', async () => {
  const boots = [];
  let up;
  const gate = new Promise(r => { up = r; });
  const s = createSession({ id: 'x', agent: 'claude', options: {}, log: () => {}, drivers: { claude: () => {
    const d = { closed: false }, n = boots.push(d);
    return Object.assign(d, { kind: 'claude', id: () => 'n1', start: async () => { if (n === 2) await gate; }, history: async () => [], answer: () => false, send() {}, interrupt() {}, close() { d.closed = true; } });
  } } });
  await s.start();
  s.reload('配置换了');
  s.send('接着');
  await until(() => boots.length === 2, '开始重起');
  s.close();
  boots[1].closed = false;   // 关的那一下收过了：看起好以后还收不收
  up();
  await until(() => boots[1].closed, '起好的那个收掉');
});

test('存 README：动笔后别处改过的不盖掉，回 409；带现在这份的 hash 存得上；不带的照旧能存', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'cb-readme-base-')), file = path.join(top, 'README.md');
  const skills = createSkills({ root: top, selfDir: top, tree: { nodes: async () => [{ id: 'catbox', dir: top }] } });
  const call = async (method, body = null) => {
    let out;
    await skills.handle({ req: { method, headers: {} }, res: {}, url: new URL('http://127.0.0.1/api/about/readme?id=catbox&lang=en'), send: (code, j) => { out = { code, j }; }, body: async () => ({ id: 'catbox', lang: 'en', ...body }) });
    return out;
  };
  try {
    await writeFile(file, '# 一');
    const { j: { readme } } = await call('GET');
    await writeFile(file, '# 别处改的');
    const no = await call('POST', { text: '# 我改的', baseHash: readme.hash });
    assert.equal(no.code, 409);
    assert.equal(await readFile(file, 'utf8'), '# 别处改的');
    const ok = await call('POST', { text: '# 二', baseHash: (await call('GET')).j.readme.hash });
    assert.equal(ok.code, 200);
    assert.equal((await call('POST', { text: '# 三', baseHash: ok.j.readme.hash })).code, 200, '存完接着改接着存');
    assert.equal((await call('POST', { text: '# 旧页面存的' })).code, 200);
    assert.equal(await readFile(file, 'utf8'), '# 旧页面存的');
  } finally { await rm(top, { recursive: true, force: true }); }
});
