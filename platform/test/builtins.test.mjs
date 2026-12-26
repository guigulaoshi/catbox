// 自包含桌面版：自带的模板和技能链到应用外面，用户自己那份优先，升级换链接、不碰用户的
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { linkBuiltins } from '../lib/builtins.mjs';
import { snapshotPaths } from '../core/snapshot-plan.mjs';
import { IS_WIN } from '../lib/os.mjs';

test('链进去、同名用户的优先、升级后换成新的、自带没了的收掉、应用包读不到时什么都不动', async () => {
  const top = await realpath(await mkdtemp(path.join(tmpdir(), 'catbox-builtin-'))), to = path.join(top, 'CatBox', 'templates');
  const app = v => path.join(top, v, 'catbox', 'templates'), put = async (dir, name, text) => { await mkdir(path.join(dir, name), { recursive: true }); await writeFile(path.join(dir, name, 'template.json'), text); };
  const see = name => readFile(path.join(to, name, 'template.json'), 'utf8');
  try {
    await put(app('v1'), 'a', 'a1'); await put(app('v1'), 'b', 'b1'); await put(app('v1'), 'old', 'x');
    await put(to, 'b', '我的'); await put(path.join(top, 'else'), 'c', '别处'); await symlink(path.join(top, 'else', 'c'), path.join(to, 'c'), IS_WIN ? 'junction' : 'dir');
    assert.deepEqual(await linkBuiltins(app('v1'), to), { linked: ['a', 'old'], own: ['b'] });
    assert.deepEqual([await see('a'), await see('b')], ['a1', '我的']);
    await rm(path.join(top, 'v1'), { recursive: true });
    await put(app('v2'), 'a', 'a2'); await put(app('v2'), 'b', 'b2'); await put(app('v2'), 'c', 'c2');
    await linkBuiltins(app('v2'), to);
    assert.deepEqual([await see('a'), await see('b'), await see('c')], ['a2', '我的', '别处']);
    assert.deepEqual((await readdir(to)).sort(), ['a', 'b', 'c']);
    await linkBuiltins(app('没有'), to);
    assert.equal(await see('a'), 'a2');
    // 删掉自己那份：换回自带的
    await rm(path.join(to, 'b'), { recursive: true }); await linkBuiltins(app('v2'), to);
    assert.equal(await see('b'), 'b2');
    assert.equal(await readFile(path.join(app('v2'), 'a', 'template.json'), 'utf8'), 'a2', '收链接不删应用里的');
    assert.ok(snapshotPaths({ root: path.join(top, 'v2', 'catbox'), home: top, chatsDir: path.join(top, 'CatBox', 'chats'), extra: [to] }).includes(to), '自己加的进快照');
  } finally { await rm(top, { recursive: true, force: true }); }
});
