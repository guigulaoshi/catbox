// 整理扫描脚本在平台没开时：`catbox` 认成根节点、下级对话都扫到；不存在的节点报错，不当成「没发现问题」
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const script = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'skills', 'cleanup', 'scripts', 'scan.mjs');

test('平台没开：扫根节点带上下级对话；认不出的节点退出码 2', { skip: !existsSync(script) && '独立导出的 platform 仓库不含 cleanup 技能' }, async () => {
  const home = await mkdtemp(path.join(tmpdir(), 'catbox-scan-'));
  try {
    const chat = path.join(home, 'CatBox', 'chats', '甲'), sub = path.join(chat, '乙');
    for (const [dir, id] of [[chat, 'a'], [sub, 'a.b']]) {
      await mkdir(path.join(dir, '.catbox'), { recursive: true });
      await writeFile(path.join(dir, '.catbox', 'chat.json'), JSON.stringify({ id }));
      await writeFile(path.join(dir, 'AGENTS.md'), '# x\n');
    }
    const run = (...a) => spawnSync(process.execPath, [script, ...a], { cwd: home, encoding: 'utf8', env: { ...process.env, HOME: home, USERPROFILE: home, CATBOX_API: 'http://127.0.0.1:1' } });
    const r = run('catbox', '--json');
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(JSON.parse(r.stdout).contexts.map(c => c.id), ['a', 'a.b']);
    assert.deepEqual(JSON.parse(run(chat, '--json').stdout).contexts.map(c => c.id), ['a', 'a.b']);
    assert.equal(run('没有这段').status, 2);
  } finally { await rm(home, { recursive: true, force: true }); }
});
