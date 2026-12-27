// 挪进废纸篓：同名的换名字，看过没有之后别处刚挪进来同名的也不盖、不报错
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { moveToTrash, trashDir } from '../lib/trash.mjs';

test('废纸篓里同一秒挪进好几份同名的：各占一个名字；测试里不落到用户的废纸篓', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-trash-')), bin = path.join(top, 'Trash'), now = new Date();
  const made = async n => { const d = path.join(top, String(n), '甲'); await mkdir(d, { recursive: true }); await writeFile(path.join(d, 'x'), String(n)); return d; };
  try {
    const to = [];
    for (const n of [1, 2, 3, 4]) to.push(await moveToTrash(await made(n), bin, { now }));
    assert.deepEqual(await Promise.all(to.map(d => readFile(path.join(d, 'x'), 'utf8'))), ['1', '2', '3', '4']);
    // 几个进程同时看中一个名字：挪的时候才发现已经有了
    const all = await Promise.all((await Promise.all([5, 6, 7, 8].map(made))).map(d => moveToTrash(d, bin, { now })));
    assert.equal(new Set(all).size, 4);
    if (process.env.CATBOX_TEST) assert.equal(trashDir(), process.env.CATBOX_TRASH);
  } finally { await rm(top, { recursive: true, force: true }); }
});
