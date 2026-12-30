// 审核第三步「审代码」补齐的回归测试：about/readme 试用版隔离、并发 open/limits 串行、Windows 跨平台与 review-tests 监听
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

test('并发：createLimits 多次并发写盘串行化，不互相覆盖', async () => {
  const limSrc = await readFile(path.join(plat, 'core/limits.mjs'), 'utf8');
  assert.match(limSrc, /saving\s*=\s*saving\.then\(/, 'createLimits.save() 必须串行链式写入');
  const top = await mkdtemp(path.join(tmpdir(), 'cb-limits-race-'));
  const file = path.join(top, 'limit-waits.json');
  const nowAt = Date.now();
  const lim = createLimits({
    file,
    chat: {
      term: async p => (p === 'sessions' ? { ok: true, json: async () => ({ sessions: [
        { id: 'a', agent: 'claude', limit: { at: nowAt, resetAt: nowAt + 120e3 } },
        { id: 'b', agent: 'claude', limit: { at: nowAt, resetAt: nowAt + 120e3 } },
      ] }) } : { ok: true }),
      ensure: async () => {},
    },
    agents: { onLimit: async () => 'wait', quotaPolicy: async () => ({ onLimit: 'wait' }) },
    now: () => nowAt,
  });
  try {
    // check 里每段都等记号落盘（mark → save）才往下走，返回时文件已经写好
    await lim.check();
    const saved = JSON.parse(await readFile(file, 'utf8'));
    assert.ok(saved.a && saved.b, '两次限额记录应同时保留在 limit-waits.json');
    lim.stop();
  } finally {
    await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 }); // 关掉的会话还在往 chat-cache 落盘：删目录撞上就重试
  }
});

test('静态守卫：review-tests 监听、templateDir、os.homedir 脱敏、session.swap gone 守卫与 Windows 跨平台', async () => {
  const devSrc = await readFile(path.join(plat, 'core/dev.mjs'), 'utf8');
  assert.match(devSrc, /review-tests/, 'dev.mjs 文件监听包含 review-tests.json');
  assert.match(devSrc, /\[n\.dir,\s*n\.templateDir\]/, 'resolveTestSpec 使用 n.templateDir 而非废弃的 n.skillDir');
  assert.match(devSrc, /os\.homedir\(\)/, 'integrations 路径脱敏使用 os.homedir()');
  const sessSrc = await readFile(path.join(plat, 'lib/agent/session.mjs'), 'utf8');
  assert.match(sessSrc, /if \(phase === 'gone'\) \{ swapping = null; driver\?\.close\(\); return; \}/, 'swap 收尾守卫 phase === gone');
  const wtSrc = await readFile(path.join(plat, 'bin/worktree-done.mjs'), 'utf8');
  assert.match(wtSrc, /replace\(\/\\\\\/g,\s*'\/'\)/, 'worktree-done inside() 规范化反斜杠');
  const snapSrc = await readFile(path.join(plat, 'bin/snapshot.mjs'), 'utf8');
  assert.match(snapSrc, /if \(!listed\.length\)/, 'snapshot drill 防止空列表 0===0 假阳性');
  const schedSrc = await readFile(path.join(plat, 'core/schedules.mjs'), 'utf8');
  assert.match(schedSrc, /withExitCode/, 'schedules 使用跨平台 withExitCode');
  const osSrc = await readFile(path.join(plat, 'lib/os.mjs'), 'utf8');
  assert.match(osSrc, /ERRORLEVEL/, 'withExitCode 兼容 Windows cmd.exe');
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
