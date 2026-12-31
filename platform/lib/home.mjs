// 运行数据目录（CATBOX_HOME）默认放哪，全平台只在这里算一次。
// platform/ 的上一层是整套 CatBox 根目录；在工作树（<根>/.worktrees/<名>/platform）里时归回主目录，跟主目录共用一份运行数据；
// 根目录下有 runtime/ 就用它，没有（单独拿 platform 出去跑）才用 ~/.catbox。
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const own = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function catboxRoot(plat = own) {
  const p = path.resolve(plat);
  if (path.basename(p) !== 'platform') return '';
  let root = path.dirname(p);
  if (path.basename(path.dirname(root)) === '.worktrees') root = path.dirname(path.dirname(root));
  return root;
}

export function defaultHome(plat = own) {
  const root = catboxRoot(plat);
  return root && existsSync(path.join(root, 'runtime')) ? path.join(root, 'runtime') : path.join(homedir(), '.catbox');
}

export const homeDir = (plat = own) => process.env.CATBOX_HOME || defaultHome(plat);

// 数据目录写不写得进：写得进给 ''，写不进给一句照着能做的话（装和起服务前先问，别让人看 EACCES 的堆栈）
export function homeProblem(dir, T = zh => zh) {
  try {
    mkdirSync(dir, { recursive: true });
    const probe = path.join(dir, `.write-${process.pid}`);
    writeFileSync(probe, ''); rmSync(probe);
    return '';
  } catch (e) {
    const why = { EACCES: T('没有写权限', 'no write permission'), EPERM: T('系统不让写', 'blocked by the system'), EROFS: T('是只读的盘', 'read-only disk'), ENOSPC: T('磁盘满了', 'disk full'), ENOTDIR: T('路径上有个同名文件', 'a file with that name is in the way') }[e.code] || e.code || e.message;
    return T(`数据目录 ${dir} 写不进去（${why}）：把 CatBox 整个文件夹放到自己的用户目录下（别直接在安装镜像、只读盘里跑），确认这个文件夹归当前用户、磁盘没满，再跑一遍`,
      `Cannot write to the data folder ${dir} (${why}). Put the whole CatBox folder inside your own user folder (do not run it from the installer image or a read-only disk), make sure the folder belongs to the current user and the disk is not full, then run this again`);
  }
}

// 给人看的路径：开头是家目录的换成 ~（只换开头整段；/private/tmp/… 这种中间碰巧含着家目录的不换）
export function tildify(p, home = homedir()) {
  const s = String(p || ''), h = String(home || '').replace(/[\\/]+$/, '');
  if (!h) return s;
  return s === h ? '~' : s.startsWith(h + '/') || s.startsWith(h + '\\') ? `~${s.slice(h.length)}` : s;
}
