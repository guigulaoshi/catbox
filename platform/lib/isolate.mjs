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

// 试用版、测试起的服务：数据目录整个没了（测试被掐断、临时目录删了）就自己退，不留一个没人管的占着端口
export function quitWhenGone(home, { every = 20000, exists = existsSync, quit = () => process.exit(0) } = {}) {
  let gone = 0;
  const t = setInterval(() => { gone = exists(home) ? 0 : gone + 1; if (gone >= 2) { clearInterval(t); quit(); } }, every);
  t.unref?.();
  return t;
}
// 试用版、测试起的主服务：一小时没人用（没有页面开着、没人请求，也没有对话在干活）就自己退。
// 走 staging.mjs 起的记在对话名下由平台收；直接起的、测试掐断留下的没人登记，靠这个。自家对话服务来问的、看在不在的不算有人用
const NOT_USE = /^\/api\/(?:ping|busy|chat\/(?:waiting|resolve|uid|location|native))(?:[?/]|$)/;
export function quitWhenIdle(server, { idleMs = 3600e3, every = 60e3, now = Date.now, busy = async () => false, quit = () => process.exit(0) } = {}) {
  let open = 0, last = now(), asking = false;
  server.on('request', (req, res) => {
    if (NOT_USE.test(req.url || '') && !/Mozilla/.test(req.headers['user-agent'] || '')) return;
    open++; last = now();
    res.once('close', () => { open--; last = now(); });
  });
  const t = setInterval(async () => {
    if (asking || open || now() - last < idleMs) return;
    asking = true;
    try { if (await busy()) last = now(); else if (!open && now() - last >= idleMs) { clearInterval(t); quit(); } }
    catch { last = now(); }   // 问不出来：过一轮再看
    finally { asking = false; }
  }, every);
  t.unref?.();
  return t;
}
// 试用版的对话服务：主服务不在了（退了、被收了）几分钟，自己也退；单独重启主服务那一会儿不算
export function quitWithMain(main, { every = 30e3, times = 6, quit = () => process.exit(0) } = {}) {
  let gone = 0;
  const t = setInterval(async () => {
    const up = await fetch(`${main}/api/ping`, { signal: AbortSignal.timeout(5000) }).then(() => true, e => e?.name === 'TimeoutError');   // 忙得没答上来不算不在
    gone = up ? 0 : gone + 1;
    if (gone >= times) { clearInterval(t); quit(); }
  }, every);
  t.unref?.();
  return t;
}
