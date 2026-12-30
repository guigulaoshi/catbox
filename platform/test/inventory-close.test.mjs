// 存储扫描跟着服务关：关掉主服务时正在数的（du、brew、各项目的 inventory 命令、问 Hugging Face）一起停，不留残留进程，也不把数了一半的存下
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInventory } from '../core/inventory.mjs';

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
    let pid = 0;
    while (!(pid > 0)) {
      if (existsSync(mark)) pid = Number((await readFile(mark, 'utf8')).trim());
      if (!(pid > 0)) await new Promise(r => setImmediate(r));
    }
    inv.close();
    await scan;
    assert.equal(existsSync(path.join(home, 'inventory.json')), false, '数了一半的不存');
    let alive = true;
    // 等它退出（条件）；5 秒还在就是没收掉
    for (const end = Date.now() + 5000; alive && Date.now() < end;) { try { process.kill(pid, 0); await new Promise(r => setTimeout(r, 20)); } catch { alive = false; } }
    assert.equal(alive, false, '项目的 inventory 命令被收掉了');
  } finally { inv.close(); await rm(top, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }); }
});

test('主服务关闭时停下存储扫描', async () => {
  const src = await readFile(path.join(plat, 'server.mjs'), 'utf8');
  assert.match(src, /const cleanup = \(\) => \{[^}]*inventory\.close\?\.\(\)/);
  assert.match(src, /server\.close = \(\.\.\.a\) => \{ cleanup\(\);/);
  assert.match(src, /server\.once\('close', cleanup\)/);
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
