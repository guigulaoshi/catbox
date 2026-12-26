// Mac 上重启服务交给开着的外壳来起（权限归 CatBox）：外壳在就由它起一次；不在、卡住、放久了的条子都不误起
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { askDesk, openDesk } from '../lib/start-desk.mjs';
import { serviceEnv } from '../lib/start-plan.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

test('外壳在：条子被收走、起一次；外壳收摊以后、没有外壳时由自己起', async () => {
  const home = await mkdtemp(path.join(tmpdir(), 'catbox-desk-'));
  await mkdir(path.join(home, 'run'));
  let started = 0;
  const alive = pid => pid === process.pid;
  try {
    assert.equal(await askDesk({ home, alive }), false, '没有外壳');
    const close = openDesk({ home, start: () => { started++; }, everyMs: 10 });
    assert.equal(await askDesk({ home, alive }), true);
    assert.equal(started, 1);
    assert.equal(await askDesk({ home, alive: () => false }), false, '报到过、进程已经没了');
    close();
    assert.equal(existsSync(path.join(home, 'run', 'shell-desk.json')), false);
    assert.equal(await askDesk({ home, alive }), false);
    // 外壳卡住：等一会儿没人收，条子拿回来自己起
    await writeFile(path.join(home, 'run', 'shell-desk.json'), JSON.stringify({ pid: process.pid }));
    assert.equal(await askDesk({ home, alive, waitMs: 50 }), false);
    assert.equal(existsSync(path.join(home, 'run', 'start-request.json')), false);
    // 以前没人理的旧条子：打开外壳时不当真
    await writeFile(path.join(home, 'run', 'start-request.json'), JSON.stringify({ at: Date.now() - 60000 }));
    openDesk({ home, start: () => { started++; }, everyMs: 1e6 })();
    assert.equal(started, 1);
  } finally { await rm(home, { recursive: true, force: true }); }
});

test('外壳起的带着记号、不传给服务；start.mjs 只在 Mac 上找外壳', async () => {
  assert.equal(serviceEnv({ CATBOX_FROM_SHELL: '1', A: '1' }).CATBOX_FROM_SHELL, undefined);
  assert.match(await readFile(path.join(plat, 'app', 'os-shell.mjs'), 'utf8'), /CATBOX_FROM_SHELL: '1'/);
  assert.match(await readFile(path.join(plat, 'bin', 'start.mjs'), 'utf8'), /IS_MAC && process\.env\.CATBOX_FROM_SHELL !== '1'[^\n]*askDesk/);
});
