// 测试不许碰这台电脑上真的猫窝外壳：它的数据目录（日志、登录空间）和装好的 App。
// blockRealShell：每个测试进程最先载的 _tmp.mjs 里装上，往那几处写一律当场报错；报错被代码自己吞掉的，这个文件照样算没过。
// fakeUser：要拿临时目录当用户目录的用例用它，几个系统认用户目录的变量一起换（只换 HOME，Windows 上照旧认 %APPDATA%，写进真的那份）。
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const userEnv = top => ({
  HOME: top, USERPROFILE: top, APPDATA: path.join(top, 'AppData', 'Roaming'), LOCALAPPDATA: path.join(top, 'AppData', 'Local'),
  XDG_CONFIG_HOME: path.join(top, '.config'), XDG_DATA_HOME: path.join(top, '.local', 'share'),
});
// 换上，回一个还原的函数
export function fakeUser(top, env = process.env) {
  const want = userEnv(top), was = Object.fromEntries(Object.keys(want).map(k => [k, env[k]]));
  Object.assign(env, want);
  return () => { for (const [k, v] of Object.entries(was)) if (v === undefined) delete env[k]; else env[k] = v; };
}

const fold = p => (process.platform === 'linux' ? p : p.toLowerCase());
const inside = (dir, p) => { const r = path.relative(fold(dir), fold(p)); return r === '' || (r !== '..' && !r.startsWith(`..${path.sep}`) && !path.isAbsolute(r)); };
// 用户目录问系统要，不看 HOME（用例起的子进程可能已经换过）；三个系统的位置都算，哪台上都拦得住。变量指到别处的（公司电脑常见）也算，指进临时目录的是用例自己换的。
// CATBOX_TEST_REAL_HOME：测这道拦截自己时拿别的目录当真的用户目录
export function realShellDirs(env = process.env, temps = [os.tmpdir(), env.CATBOX_TEST_TMP]) {
  let home = env.CATBOX_TEST_REAL_HOME;
  if (!home) try { home = os.userInfo().homedir; } catch { home = os.homedir(); }
  const mine = p => p && !temps.some(t => t && inside(t, p));
  const u = userEnv(home), roots = k => [u[k], ...(mine(env[k]) ? [env[k]] : [])];
  return [...new Set([
    path.join(home, 'Library', 'Application Support', 'CatBox'), path.join(home, 'Applications', 'CatBox.app'),
    ...roots('APPDATA').map(d => path.join(d, 'CatBox')), ...roots('LOCALAPPDATA').map(d => path.join(d, 'Programs', 'CatBox')), ...roots('XDG_CONFIG_HOME').map(d => path.join(d, 'CatBox')),
  ])];
}

// 第几个参数是要写的地方
const WRITES = { writeFile: [0], appendFile: [0], mkdir: [0], rm: [0], rmdir: [0], unlink: [0], truncate: [0], utimes: [0], chmod: [0], rename: [0, 1], copyFile: [1], cp: [1], symlink: [1], link: [1] };
export function blockRealShell(dirs = realShellDirs()) {
  const hits = [];
  const check = (name, at) => {
    const p = at instanceof URL ? fileURLToPath(at) : typeof at === 'string' ? path.resolve(at) : '';
    if (!p || !dirs.some(d => inside(d, p))) return;
    hits.push(p);
    throw new Error(`测试不许写这台电脑真的猫窝外壳目录：${name} ${p}（用例里用 test/_userdirs.mjs 的 fakeUser 换成临时目录）`);
  };
  const wrap = (box, key, guard) => {
    const real = box[key];
    if (typeof real !== 'function') return;
    // 异步的照样回拒绝的 Promise，不当场抛
    box[key] = box === fsp ? async function guarded(...a) { guard(a); return real.apply(this, a); } : function guarded(...a) { guard(a); return real.apply(this, a); };
  };
  for (const [name, spots] of Object.entries(WRITES)) for (const [box, key] of [[fsp, name], [fs, name], [fs, `${name}Sync`]]) wrap(box, key, a => spots.forEach(i => check(name, a[i])));
  const reads = f => f == null || typeof f === 'function' || f === 'r' || f === 'rs' || (typeof f === 'number' && !(f & (fs.constants.O_WRONLY | fs.constants.O_RDWR | fs.constants.O_CREAT | fs.constants.O_TRUNC)));
  for (const [box, key] of [[fsp, 'open'], [fs, 'open'], [fs, 'openSync']]) wrap(box, key, a => { if (!reads(a[1])) check('open', a[0]); });
  wrap(fs, 'createWriteStream', a => check('createWriteStream', a[0]));
  process.on('exit', () => {
    if (!hits.length) return;
    console.error(`✖ 这个进程往真的猫窝外壳目录写过（已拦下）：${[...new Set(hits)].join('、')}`);
    process.exitCode ||= 1;
  });
  return hits;
}
