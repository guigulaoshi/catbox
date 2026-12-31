// 存储扫描跟着服务关：关掉主服务时正在数的（du、brew、各项目的 inventory 命令、问 Hugging Face）一起停，不留残留进程，也不把数了一半的存下
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInventory } from '../core/inventory.mjs';
import { alive } from '../lib/os.mjs';
import { until } from './_until.mjs';
import { createCatbox } from '../server.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

test('存储扫描：close() 后正在跑的项目命令被收掉、扫描马上结束、不写 inventory.json', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'inv-close-'));
  const home = path.join(top, 'home'), proj = path.join(top, 'proj'), mark = path.join(top, 'started');
  await mkdir(home, { recursive: true }); await mkdir(proj, { recursive: true });
  // 项目自己补的 inventory 命令：先留个记号，再一直不退（关掉时应被收掉）
  const cmd = `"${process.execPath}" -e "require('fs').writeFileSync(process.argv[1], String(process.pid)); setInterval(() => {}, 1000)" "${mark}"`;
  const tree = { nodes: async () => [{ id: 'p', name: '项目', dir: proj, inventory: cmd }] };
  const inv = createInventory({ home, tree, toolsDir: path.join(top, 'tools'), trash: path.join(top, 'trash') });
  try {
    const scan = inv.count();
    // 等那个命令真的起来并把 pid 写完（文件刚创建时内容可能还是空串，Number('') === 0 会误查当前进程组）
    const pid = await until(async () => (existsSync(mark) ? Number((await readFile(mark, 'utf8')).trim()) : 0), '项目的 inventory 命令起来');
    inv.close();
    await scan;
    assert.equal(existsSync(path.join(home, 'inventory.json')), false, '数了一半的不存');
    await until(() => !alive(pid), '项目的 inventory 命令被收掉');
  } finally { inv.close(); await rm(top, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }); }
});

test('主服务关闭时停下存储扫描', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'inv-server-'));
  const home = path.join(top, 'home'), proj = path.join(top, 'proj'), mark = path.join(top, 'started');
  await mkdir(home, { recursive: true }); await mkdir(proj, { recursive: true });
  const cmd = `"${process.execPath.replace(/\\/g, '/')}" -e "require('fs').writeFileSync(process.argv[1], String(process.pid)); setInterval(() => {}, 1000)" "${mark.replace(/\\/g, '/')}"`;
  await writeFile(path.join(proj, 'catbox.json'), JSON.stringify({ name: '项目', inventory: cmd }));
  await writeFile(path.join(home, 'roots.json'), JSON.stringify([{ id: 'p', dir: proj }]));
  const box = createCatbox({ home, selfDir: plat, catboxDir: path.join(top, 'nest'), toolsDir: path.join(top, 'tools'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  let pid = 0;
  try {
    await fetch(`http://127.0.0.1:${box.server.address().port}/api/inventory`);
    pid = await until(async () => (existsSync(mark) ? Number((await readFile(mark, 'utf8')).trim()) : 0), '项目的 inventory 命令起来', 60000);
    box.server.closeAllConnections();
    box.server.close();
    await until(() => !alive(pid), '关掉主服务后命令被收掉');
  } finally {
    if (box.server.listening) { box.server.closeAllConnections(); box.server.close(); }
    if (pid && alive(pid)) process.kill(pid, 'SIGKILL');
    await rm(top, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});

test('存储扫描失败时不发 onChange 事件，避免只读接口触发刷新循环', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'inv-fail-'));
  const home = path.join(top, 'home');
  await mkdir(home, { recursive: true });
  let changes = 0;
  const inv = createInventory({
    home,
    tree: { nodes: async () => { throw new Error('boom'); } },
    toolsDir: path.join(top, 'tools'),
    trash: path.join(top, 'trash'),
    onChange: () => { changes++; },
  });
  try {
    await assert.rejects(() => inv.count(), /boom/);
    assert.equal(changes, 0, '失败的扫描不应触发 onChange');
  } finally {
    inv.close();
    await rm(top, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});
