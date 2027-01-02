// 记「这份测试碰过哪些文件」（core/test-plan.mjs 的 touchedFiles 收）：用 --import 预先载入，一行一条追加进 CATBOX_TOUCH_LOG：
//   路径            读过的文件（页面文件、源码当文字读的、说明、清单），改了哪行都算碰到
//   D 目录          列过的目录：里面添了、删了文件算碰到（带「 *」的是连下级一起列）
//   G               问过 git 有哪些文件：哪里添了、删了都算碰到
//   M 进程号 路径    载入过的脚本：平常按覆盖率（NODE_V8_COVERAGE）真跑到的行算；进程是被强杀的、没写出覆盖率，就整份算
import cp from 'node:child_process';
import fs from 'node:fs';
import { registerHooks, syncBuiltinESMExports } from 'node:module';
import { fileURLToPath } from 'node:url';

const log = process.env.CATBOX_TOUCH_LOG, root = process.env.CATBOX_TOUCH_ROOT || '';
if (log) {
  const seen = new Set(), append = fs.appendFileSync;
  const line = s => { if (seen.has(s)) return; seen.add(s); try { append(log, `${s}\n`); } catch { /* 记不下不影响测试 */ } };
  const str = p => { try { return typeof p === 'string' ? p : p instanceof URL ? fileURLToPath(p) : ''; } catch { return ''; } };
  const ours = s => !!s && (!root || s.startsWith(root)) && !/[\\/](?:node_modules|\.git)[\\/]/.test(s);
  const wrap = (obj, names, note) => { for (const name of names) { const orig = obj[name]; if (orig) obj[name] = new Proxy(orig, { apply(f, self, a) { try { note(...a); } catch { /* 同上 */ } return Reflect.apply(f, self, a); } }); } };   // 用 Proxy：原来带着的（promisify 的专用版本）都还在
  let loading = '';   // Node 自己载入脚本也走读文件：那一下不算「当文字读」
  const read = p => { const s = str(p); if (s && s === loading) return; if (ours(s) && /\.[a-z0-9]+$|[\\/][\w-]+$/i.test(s)) line(s); };
  const dir = (p, o) => { const s = str(p); if (ours(s)) line(`D ${s}${o?.recursive ? ' *' : ''}`); };
  wrap(fs, ['readFileSync', 'readFile', 'createReadStream'], read); wrap(fs.promises, ['readFile', 'open'], read);
  wrap(fs, ['readdirSync', 'readdir'], dir); wrap(fs.promises, ['readdir'], dir);
  const git = (cmd, args) => { if (/(^|[\\/])git(\.exe)?$/.test(String(cmd)) && Array.isArray(args) && args.some(x => x === 'ls-files' || x === 'grep' || x === 'ls-tree')) line('G'); };
  wrap(cp, ['execFile', 'execFileSync', 'spawn', 'spawnSync'], git);
  syncBuiltinESMExports();
  registerHooks({ load(url, ctx, next) { if (url.startsWith('file:')) { const s = str(new URL(url)); if (ours(s)) line(`M ${process.pid} ${s}`); const was = loading; loading = s; try { return next(url, ctx); } finally { loading = was; } } return next(url, ctx); } });
}
