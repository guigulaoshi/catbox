// 同一台电脑装了第二套猫窝时的模板服务端口（lib/portable.mjs 的 svcOffset）：
// 模板 template.json 写默认端口，加载时整体平移；平移后用不了的端口，页面换成说明页。
// 端口上听着的是别套猫窝的服务时不连：先看它回应里的 X-Catbox-Set，没带的看进程的工作目录是不是另一套的对话目录。
import { existsSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { svcOffset } from '../lib/portable.mjs';
import { cwdMap, descendants, portPids, processRows } from '../lib/os.mjs';

const LOCAL = /(https?:\/\/(?:127\.0\.0\.1|localhost):)(\d+)/g;

// 这一套里默认端口 base 实际用哪个；用不了时 why：range 超出范围、clash 撞上猫窝自己的端口、offset 变量写错了
export function svcMap(base, env = process.env) {
  let off;
  try { off = svcOffset(env); } catch { return { port: 0, why: 'offset' }; }
  const port = base + off;
  if (!off) return { port, why: '' };
  if (port < 1024 || port > 65535) return { port, why: 'range' };
  const own = [4500, 4501, 4502, env.CATBOX_PORT, env.CATBOX_CHAT_PORT, env.CATBOX_SITE_PORT].map(Number);
  return { port, why: own.includes(port) ? 'clash' : '' };
}
export const portErrorUrl = ({ port, why }) => `/raw/catbox/tabs/wait/index.html?why=${why}&port=${port}`;

// 模板清单里的端口照这一套平移：页面地址、busy 地址、services 的 port 和启动命令里的 --port
export function shiftTemplate(config, env = process.env) {
  const bad = [];
  const at = base => { const r = svcMap(Number(base), env); if (r.why && !bad.some(x => x.port === r.port && x.why === r.why)) bad.push(r); return r; };
  const url = u => String(u).replace(LOCAL, (_, head, p) => `${head}${at(p).port}`);
  const out = { ...config };
  if (Array.isArray(config.tabs)) out.tabs = config.tabs.map(t => {
    if (!t?.url) return t;
    const broken = [...String(t.url).matchAll(LOCAL)].map(m => at(m[2])).find(r => r.why);
    return { ...t, url: broken ? portErrorUrl(broken) : url(t.url) };
  });
  if (typeof config.busy === 'string') out.busy = [...config.busy.matchAll(LOCAL)].some(m => at(m[2]).why) ? '' : url(config.busy);
  if (Array.isArray(config.services)) out.services = config.services.map(s => {
    if (!s?.port) return s;
    const r = at(s.port);
    if (r.why) return { ...s, port: 0, command: '' };
    const command = typeof s.command === 'string' ? s.command.replace(/(--port[= ])(\d+)/g, (all, flag, p) => (Number(p) === Number(s.port) ? `${flag}${r.port}` : all)) : s.command;
    return { ...s, port: r.port, ...(command === undefined ? {} : { command }) };
  });
  return { config: out, bad };
}

const real = p => { try { return realpathSync.native(p); } catch { return path.resolve(p); } };
const under = (dir, root) => dir === root || dir.startsWith(root.endsWith(path.sep) ? root : root + path.sep);
// 目录自己或上级是不是一段对话的目录
function inChat(dir) {
  for (let d = dir; ; d = path.dirname(d)) {
    if (existsSync(path.join(d, '.catbox', 'chat.json'))) return true;
    if (path.dirname(d) === d) return false;
  }
}

// foreign(端口)：上面听着的是别套猫窝的服务。认不出是谁的（别的程序、查不到进程）不算，照旧。
// tag 这一套的标识；dirs() 这一套的对话目录；booked() 这一套起过、还记着的进程号
export function createSvcOwner({ tag, dirs, booked = async () => [], fetchImpl = fetch, pidsOf = portPids, cwds = cwdMap, rows = processRows, now = Date.now, ttl = 5000 }) {
  const cache = new Map();
  async function look(port) {
    let said;
    try {
      const r = await fetchImpl(`http://127.0.0.1:${port}/__catbox`, { method: 'HEAD', redirect: 'manual', signal: AbortSignal.timeout(1500) });
      said = r.headers.get('x-catbox-set');
    } catch (e) { if (e?.cause?.code === 'ECONNREFUSED') return null; }
    if (said) return said !== tag;
    const pids = await pidsOf(port).catch(() => []);
    if (!pids.length) return null;
    const mine = await booked();
    if (mine.length) {
      const table = await rows(), family = new Set(mine.flatMap(p => [p, ...descendants(table, p)]));
      if (pids.some(p => family.has(p))) return false;
    }
    const where = [...(await cwds(pids).catch(() => new Map())).values()].filter(Boolean).map(real);
    if (!where.length) return false;
    const own = (await dirs()).map(real);
    return !where.some(w => own.some(d => under(w, d))) && where.some(inChat);
  }
  async function foreign(port) {
    port = Number(port) || 0;
    if (!port) return false;
    const hit = cache.get(port);
    if (hit && now() - hit.at < ttl) return hit.is;
    const is = await look(port).catch(() => false);
    // 没人听的不记：刚起来那一下要当场认
    if (is === null) { cache.delete(port); return false; }
    cache.set(port, { at: now(), is });
    return is;
  }
  return { foreign, forget: port => cache.delete(Number(port)) };
}
