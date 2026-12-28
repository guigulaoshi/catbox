// 试用版、测试另起的一套不许落在正式版的数据上：数据目录、个人数据、对话目录、清单里每段对话，有一处在正式版的 runtime/ 或 chats/ 里就不让起（软链指过去的也算）。
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { catboxRoot } from './home.mjs';
import { normPathCase } from './os.mjs';

// 还没建的目录：按已有的那一段解软链
export function real(p) {
  let at = path.resolve(p), rest = '';
  for (;;) {
    try { return path.join(realpathSync.native(at), rest); } catch { /* 还没有，往上找 */ }
    const up = path.dirname(at);
    if (up === at) return path.resolve(p);
    rest = path.join(path.basename(at), rest); at = up;
  }
}
const norm = p => normPathCase(p);   // Mac、Windows 的盘不分大小写
// insideReal：两个都已经是真实路径，不再解软链
export const insideReal = (p, dir) => { const rel = path.relative(norm(dir), norm(p)); return !rel || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel)); };
export const inside = (p, dir) => insideReal(real(p), real(dir));
// 试用版里点「打印」不许真出纸：打印命令指向没人听的地址（Mac、Linux 的 lp / lpstat）
export const NO_PRINTER = { CUPS_SERVER: '127.0.0.1:9' };
export const prodDirs = plat => { const root = catboxRoot(plat); return root ? ['runtime', 'chats'].map(d => path.join(root, d)).filter(existsSync) : []; };

// 有问题的回一句话，没问题回 ''
export function leak({ prod, home, dataDir, chatsDir }) {
  const hit = p => p && prod.some(d => inside(p, d));
  for (const [what, p] of [['数据目录', home], ['个人数据目录', dataDir], ['对话目录', chatsDir]]) if (hit(p)) return `${what} ${p}`;
  // 无痕对话另记在运行目录的 hidden-roots.json
  const roots = [path.join(dataDir, 'roots.json'), path.join(home, 'hidden-roots.json')].flatMap(f => { try { const l = JSON.parse(readFileSync(f, 'utf8')); return Array.isArray(l) ? l : []; } catch { return []; } });
  const root = prod[0] ? path.dirname(prod[0]) : '';
  for (const r of roots) { const dir = r?.dir && (path.isAbsolute(r.dir) ? r.dir : path.join(root, r.dir)); if (hit(dir)) return `对话「${r.id}」${dir}`; }
  return '';
}
export function assertIsolated(got) {
  const bad = leak(got);
  if (bad) { console.error(`试用版不能用正式版的数据，没起：${bad} 在正式版里。用 node platform/bin/staging.mjs 起一套干净的。`); process.exit(78); }
}
