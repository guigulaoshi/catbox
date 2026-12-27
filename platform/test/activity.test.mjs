// 统一后台忙单一事实来源（core/activity.mjs）：claim / release 一次登记，左栏 busyChats、对话底条 itemsFor 与详情 detailFor 同步生效
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createActivity } from '../core/activity.mjs';
import { createCatbox } from '../server.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

test('activity 单一事实来源：claim / release 同步驱动 busyChats、itemsFor、detailFor 与 onChange', async () => {
  let changes = 0;
  let clock = 10000;
  const act = createActivity({
    cluster: { snapshot: async () => ({ nodes: [] }) },
    liveTests: () => ({}),
    locks: () => [],
    onChange: () => { changes++; },
    now: () => clock,
  });

  assert.equal((await act.busyChats()).size, 0, '初始无后台忙对话');
  assert.deepEqual(await act.itemsFor('catbox'), [], '初始无等待条目');

  act.claim('btn:push', { chat: 'catbox', kind: 'job', name: '后台任务', task: '推送远端', at: clock });
  assert.equal(changes, 1, 'claim 立刻触发变更通知');
  assert.equal((await act.busyChats()).has('catbox'), true, '左栏后台忙立刻包含 catbox');

  const items = await act.itemsFor('catbox');
  assert.equal(items.length, 1);
  assert.equal(items[0].task, '推送远端');

  clock += 5000;
  const detail = await act.detailFor('catbox');
  assert.equal(detail.length, 1);
  assert.equal(detail[0].elapsedMs, 5000, '详情准确计算已运行耗时');

  act.release('btn:push');
  assert.equal(changes, 2, 'release 立刻触发变更通知');
  assert.equal((await act.busyChats()).has('catbox'), false, 'release 后左栏后台忙立刻清除');
  assert.deepEqual(await act.itemsFor('catbox'), [], 'release 后等待条目立刻清空');
});

test('busyChats skip：等别人空下来的后台任务不把自己的登记算成忙（防更新 Agent 自己等自己）', async () => {
  const act = createActivity({ cluster: { snapshot: async () => ({ nodes: [] }) } });
  act.claim('btn:update-antigravity', { chat: 'catbox', task: '更新 Antigravity' });
  assert.equal((await act.busyChats([])).has('catbox'), true, '不跳过时仍算忙');
  assert.equal((await act.busyChats([], { skip: ['btn:update-antigravity'] })).has('catbox'), false, '跳过自己的登记后不算忙');
  assert.equal((await act.busyChats(null, { skip: ['btn:update-antigravity'] })).has('catbox'), false, '走缓存分支同样跳过');
  act.claim('btn:push', { chat: 'catbox', task: '推送远端' });
  assert.equal((await act.busyChats([], { skip: ['btn:update-antigravity'] })).has('catbox'), true, '同一对话别的后台任务照样算忙');
});

test('更新 Agent 等空闲时跳过自己这次任务的登记', async () => {
  const { readFile } = await import('node:fs/promises');
  const src = await readFile(path.join(plat, 'server.mjs'), 'utf8');
  const body = src.slice(src.indexOf('async function agentUpdateReady'), src.indexOf('const maintenance = createMaintenance'));
  assert.match(body, /busyOrWaiting\(\{ skip: \[`btn:update-\$\{agent\}`\] \}\)/);
});

test('清扫临时进程（runs.sweep）调用 busyOrWaiting 正确 await activity.busyChats，不报 is not iterable', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'cb-act-sweep-'));
  const home = path.join(top, 'home');
  const chats = path.join(top, 'chats');
  await mkdir(home, { recursive: true });
  await mkdir(chats, { recursive: true });
  await writeFile(path.join(home, 'roots.json'), '[]');
  const box = createCatbox({ home, selfDir: plat, chatsDir: chats, catboxDir: path.join(chats, '猫窝'), agentOptions: { models: async () => ({}) } });
  try {
    box.activity.claim('btn:push', { chat: 'catbox', kind: 'job', name: '后台任务', task: '推送远端' });
    await box.runs.sweep();
    assert.equal((await box.activity.busyChats([])).has('catbox'), true, '传入实时 nodes 仍包含 claimed 任务');
  } finally {
    box.server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});
