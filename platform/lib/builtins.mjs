// 自包含桌面版：模板和技能的目录在应用外面（~/CatBox/templates、~/CatBox/skills），用户自己加的升级不丢。
// 应用自带的一个个链进去：同名时用户自己那份优先（真目录、指到别处的链接都不动）；上一版应用留下的旧链接换成现在这版的，自带里已经没有的收掉。
import { lstat, mkdir, readdir, readlink, rm, symlink } from 'node:fs/promises';
import path from 'node:path';
import { IS_WIN } from './portable.mjs';

// 自带的那份放在应用包里，路径都以 catbox/templates、catbox/skills 结尾：凭这个认出链接是不是我们以前链的
const ours = (link, kind) => new RegExp(`[\\\\/]catbox[\\\\/]${kind}[\\\\/][^\\\\/]+[\\\\/]?$`).test(link);

export async function linkBuiltins(from, to, kind = path.basename(to)) {
  await mkdir(to, { recursive: true });
  const names = (await readdir(from, { withFileTypes: true }).catch(() => [])).filter(e => e.isDirectory() && !e.name.startsWith('.')).map(e => e.name);
  if (!names.length) return { linked: [], own: [] };   // 自带的读不到：什么都不动
  const linked = [], own = [];
  const drop = p => rm(p, { recursive: false, force: true }).catch(() => rm(p, { recursive: true, force: true }));
  for (const e of await readdir(to, { withFileTypes: true })) {
    if (!e.isSymbolicLink() || names.includes(e.name)) continue;
    const at = path.join(to, e.name);
    if (ours(await readlink(at).catch(() => ''), kind)) await drop(at);
  }
  for (const name of names) {
    const at = path.join(to, name), want = path.join(from, name), st = await lstat(at).catch(() => null);
    if (st) {
      const link = st.isSymbolicLink() ? await readlink(at).catch(() => '') : '';
      if (link && path.resolve(link) === path.resolve(want)) { linked.push(name); continue; }
      if (!link || !ours(link, kind)) { own.push(name); continue; }
      await drop(at);
    }
    await symlink(want, at, IS_WIN ? 'junction' : 'dir');
    linked.push(name);
  }
  return { linked, own };
}
