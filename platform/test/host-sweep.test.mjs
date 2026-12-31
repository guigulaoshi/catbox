// 收闲着的对话：没人看着、闲够了才收；后台还等着东西（后台命令、Monitor……）的不收，问不到当它在等
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createAgentHost } from '../lib/agent/host.mjs';
import { IDLE_MS } from '../lib/term/service.mjs';

test('收闲着的对话：后台还在等的不收', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-sweep-'));
  const closed = [];
  const mk = (opts) => ({ kind: 'claude', id: () => '', async start() {}, async history() { return []; }, send() {}, answer() { return false; }, interrupt() {}, close() { closed.push(opts.cwd); } });
  const host = createAgentHost({ runtimeDir: top, drivers: { claude: mk }, version: async () => '' });
  // 闲了多久按 Date.now() 算：只换掉钟（定时器照真的走），拨钟代替真等
  mock.timers.enable({ apis: ['Date'], now: Date.now() });
  try {
    for (const id of ['等着', '闲着', '问不到']) await host.open(id, { cwd: path.join(top, id), spec: { agent: 'claude' } });
    mock.timers.tick(5);
    await host.sweep(1, async id => { if (id === '问不到') throw new Error('主服务没起来'); return id === '等着'; });
    const left = host.list().map(s => s.id).sort();
    assert.deepEqual(left, ['等着', '问不到'].sort());
  } finally { mock.timers.reset(); host.closeAll(); await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 }); }
});

test('收闲着的对话：一口气点开很多段，没人看着的最多留 3 个热着，先收最早闲下来的；后台还在等的不收', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-sweep-'));
  const mk = () => ({ kind: 'claude', id: () => '', async start() {}, async history() { return []; }, send() {}, answer() { return false; }, interrupt() {}, close() {} });
  const host = createAgentHost({ runtimeDir: top, drivers: { claude: mk }, version: async () => '' });
  mock.timers.enable({ apis: ['Date'], now: Date.now() });
  try {
    const ids = Array.from({ length: 8 }, (_, i) => `第${i + 1}段`);
    for (const id of ids) { await host.open(id, { cwd: path.join(top, id), spec: { agent: 'claude' } }); mock.timers.tick(3); }
    // 都还没闲够 10 分钟，只按段数收；第 2 段后台还在等东西
    await host.sweep(IDLE_MS, async id => id === '第2段');
    const left = host.list().map(s => s.id).sort();
    assert.deepEqual(left, ['第2段', ...ids.slice(-3)].sort(), '留最近的 3 段和后台在等的');
    // 差几秒不到 10 分钟的留着，过了 10 分钟的收掉
    const hot = () => host.list().filter(s => s.id !== '第2段').length;
    mock.timers.tick(10 * 60000 - 5000); await host.sweep(IDLE_MS, async id => id === '第2段'); assert.equal(hot(), 3);
    mock.timers.tick(10000); await host.sweep(IDLE_MS, async id => id === '第2段'); assert.equal(hot(), 0);
  } finally { mock.timers.reset(); host.closeAll(); await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 }); }
});

test('本地模型对话：离开页面后台还在等的不收，等完了才收', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-sweep-local-'));
  const closed = [];
  const mk = () => ({ kind: 'acp', id: () => '', async start() {}, async history() { return []; }, send() {}, answer() { return false; }, interrupt() {}, close() { closed.push(1); } });
  let waiting = true, asked = () => {};
  const probe = () => new Promise((r, rej) => {
    // scheduleLeaveClose 内部定时器调用了 unref()，高负载时需保活事件循环直到 stillWaiting 被调用
    const keep = setTimeout(() => rej(new Error('等待 stillWaiting 超时')), 5000);
    asked = () => { clearTimeout(keep); r(); };
  });
  const host = createAgentHost({ runtimeDir: top, drivers: { goose: mk }, version: async () => '', ensureLocal: async () => {}, unloadLocal: async () => {}, localLeaveMs: 0, tune: { bgSettleMs: 0 }, stillWaiting: async () => { asked(); return waiting; } });
  // 接上对话页再断开：走「离开几秒就收」那条路
  const leave = async () => {
    let gone;
    const req = { method: 'GET', on: (_, fn) => { gone = fn; } };
    const res = { writeHead() {}, write() {}, end() {} };
    await host.handle({ req, res, url: new URL('http://x/api/agent/stream'), id: '本地', send() {}, readBody: async () => '' });
    const done = probe();
    gone();
    await done;
  };
  mock.timers.enable({ apis: ['Date'], now: Date.now() });
  try {
    await host.open('本地', { cwd: top, spec: { agent: 'goose' } });
    await leave();
    assert.equal(host.list().length, 1, '后台在等：离开不收');
    mock.timers.tick(5);
    await host.sweep(IDLE_MS);
    assert.equal(host.list().length, 1, '后台在等：定时清扫也不收');
    waiting = false;
    await host.sweep(IDLE_MS);
    assert.equal(host.list().length, 0, '等完了就收');
    assert.equal(closed.length, 1);
  } finally { mock.timers.reset(); host.closeAll(); await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 }); }
});
