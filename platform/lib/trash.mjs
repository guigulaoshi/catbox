// 挪进废纸篓。废纸篓是整台电脑共用的：同名的（含同一秒里别处刚挪进去的）挨个换名字，不盖掉、不报错
import { mkdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { renameRetry } from './agent/jsonfile.mjs';

// CATBOX_TRASH：自动测试换成这一轮的临时目录，不往用户的废纸篓里堆
export const trashDir = () => process.env.CATBOX_TRASH || path.join(homedir(), '.Trash');

const taken = p => stat(p).then(() => true, () => false);

export async function moveToTrash(src, dir = trashDir(), { name = path.basename(src), now = new Date(), rename = renameRetry } = {}) {
  await mkdir(dir, { recursive: true });
  const stamped = `${name} ${now.toISOString().slice(0, 19).replace(/[T:]/g, '-')}`;
  for (let i = 0; ; i++) {
    const to = path.join(dir, i === 0 ? name : i === 1 ? stamped : `${stamped} ${i}`);
    if (await taken(to)) continue;
    try { await rename(src, to); return to; }
    // 看过没有、挪的时候已经有了：换下一个名字（各系统报的错误码不一样，Windows 是 EPERM，看结果不看码）
    catch (e) { if (i > 99 || !await taken(to)) throw e; }
  }
}
