// 按对话记的东西，落盘一律用 chat.json 里不变的 uid，不用编号：移动、改名不用改，新建同名的不沾旧的，归档再恢复还认得。
// 程序里照旧用编号：读进来换成现在的编号，写出去换回 uid。看着像 uid 的就是换过的，不是的是老记录，写的时候顺手换，不用标版本。
// 清单里这会儿没有的（归档了、外置盘没插）不丢：读的时候放一边（REST），写的时候原样带回去。
import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import { CHAT_MODELS, PINS } from './personal.mjs';
import { HIDDEN_MODELS, HIDDEN_PINS } from './private-list.mjs';
import { readJson, renameRetrySync, writeJson } from '../lib/agent/jsonfile.mjs';

const UID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
// 从一本换出来的新一本：放一边的那些跟着走
export const carry = (to, from) => { if (from?.[REST]) to[REST] = { ...from[REST], ...to[REST] }; return to; };
export const isUid = s => typeof s === 'string' && UID.test(s);
export const REST = Symbol('清单里这会儿没有的');
const plain = v => !!v && typeof v === 'object' && !Array.isArray(v);

// nodes：左栏清单；ms：对照表最多用多久再重取
export function createUidBook({ nodes = async () => [], ms = 1000, now = Date.now } = {}) {
  let made = null, at = 0;
  // 刚从清单里走了的（归档、删掉）：半分钟里照旧认得编号，好让各处按编号收拾它；编号已经给了新的一段就不认
  const ghosts = new Map(), GHOST_MS = 30e3;
  let last = new Map();
  // 彻底删掉的：放一边的那些里有它的，下回写的时候去掉
  const buried = new Set(), bury = list => { for (const u of list) if (u) buried.add(u); };
  // 正要放回清单的（恢复归档）：目录还没放好，先认下这几个编号是谁的；占过同一个编号、刚走的让开
  // 上一回列出来的、还在列的那一回里可能还有占着这个编号的那段（刚归档），一并让开，不然它晚一步又被当成「刚走的」认回来
  const claims = new Map();
  const expect = pairs => { for (const [id, uid] of pairs) if (uid) { claims.set(id, { uid, at: now() }); ghosts.set(uid, { id, at: now() }); } made = null; };
  async function names({ fresh = false } = {}) {
    if (!fresh && made && now() - at < ms) return made;
    at = now();
    const job = made = Promise.resolve(nodes()).then(all => {
      const uid = new Map(), id = new Map();
      for (const n of all) if (n.uid && !id.has(n.uid)) { uid.set(n.id, n.uid); id.set(n.uid, n.id); }
      for (const [u, x] of last) if (!id.has(u)) ghosts.set(u, { id: x, at: now() });
      last = id;
      for (const [x, c] of claims) if (id.has(c.uid) || now() - c.at > GHOST_MS) claims.delete(x);
      for (const [u, g] of ghosts) if (id.has(u) || now() - g.at > GHOST_MS || (claims.has(g.id) && claims.get(g.id).uid !== u)) ghosts.delete(u);
      const left = new Map([...ghosts].filter(([, g]) => !uid.has(g.id)).map(([u, g]) => [g.id, u])), was = new Map([...left].map(([x, u]) => [u, x]));
      // key：存盘用的；id：现在的编号，没有这段的回 ''。没有 uid 的（猫窝自己、只读目录）两头都是编号
      return { key: x => uid.get(x) || left.get(x) || x, id: k => id.get(k) || was.get(k) || (isUid(k) ? '' : k), has: x => uid.has(x) };
    });
    job.catch(() => { if (made === job) made = null; });
    return job;
  }
  // 编号里可能刚建的、刚改名的：认不出就重取一次
  const namesFor = async ids => { const n = await names(); return ids.some(x => x && !isUid(x) && !n.has(x)) ? names({ fresh: true }) : n; };

  // spec：{ keys: true } 最外层的键是编号；keys 给函数的是 键 → [编号, 剩下的]（像「编号/任务」）；fields：哪些字段的值是编号（多深都找）
  const cut = (spec, k) => (typeof spec.keys === 'function' ? spec.keys(k) : [k, '']);
  const deep = (v, fields, f) => (Array.isArray(v) ? v.map(x => deep(x, fields, f)) : plain(v) ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fields.has(k) && typeof x === 'string' ? f(x) : deep(x, fields, f)])) : v);
  const idsIn = (v, spec, fields, out = []) => {
    if (spec.keys && plain(v)) for (const k of Object.keys(v)) { const c = cut(spec, k); if (c) out.push(c[0]); }
    if (spec.items && Array.isArray(v)) out.push(...v.filter(x => typeof x === 'string'));
    if (fields.size) deep(v, fields, x => (out.push(x), x));
    return out;
  };
  // inside：哪几项的值是按编号记的一本
  const each = async (v, spec, f) => { const out = { ...v }; for (const k of spec.inside) if (plain(out[k])) out[k] = await f(out[k], { keys: true }); return out; };
  async function decode(raw, spec = {}) {
    if (spec.inside) return plain(raw) ? each(raw, spec, decode) : raw;
    const fields = new Set(spec.fields || []), n = await namesFor(idsIn(raw, spec, fields));
    const v = fields.size ? deep(raw, fields, x => n.id(x) || x) : raw;
    if (spec.items && Array.isArray(v)) return v.map(x => n.id(x) || x);
    if (!spec.keys || !plain(v)) return v;
    const out = {}, rest = {};
    // 换过的先来：同一段既有新的又有没换的（退回旧版用过一阵），留新的
    for (const [k, x] of Object.entries(v).sort(([a], [b]) => isUid((cut(spec, b) || [''])[0]) - isUid((cut(spec, a) || [''])[0]))) {
      const c = cut(spec, k);
      if (!c) { out[k] = x; continue; }
      const id = n.id(c[0]);
      if (!id) rest[k] = x; else if (!Object.hasOwn(out, id + c[1])) out[id + c[1]] = x;
    }
    if (Object.keys(rest).length) out[REST] = rest;
    return out;
  }
  async function encode(value, spec = {}) {
    if (spec.inside) return plain(value) ? each(value, spec, encode) : value;
    const fields = new Set(spec.fields || []), n = await namesFor(idsIn(value, spec, fields));
    const v = fields.size ? deep(value, fields, n.key) : value;
    if (spec.items && Array.isArray(v)) return v.map(n.key);
    if (!spec.keys || !plain(v)) return v;
    const out = Object.fromEntries(Object.entries(value[REST] || {}).filter(([k]) => { const u = (cut(spec, k) || [''])[0]; return !buried.has(u) || !!n.id(u); }));
    for (const [k, x] of Object.entries(v)) { const c = cut(spec, k); out[c ? n.key(c[0]) + c[1] : k] = x; }
    return out;
  }
  // 一份 JSON 文件的读写，用法跟 readJson、writeJson 一样
  const io = spec => ({ read: async (file, fallback) => { const j = await readJson(file, null); return j == null ? fallback : decode(j, spec); }, write: async (file, v, opts) => writeJson(file, await encode(v, spec), opts) });
  // 内存里的一本（键是编号）：对话归档走了的放一边，新建同名的不沾；恢复回来的捡回来。pairs：[[编号, uid]]
  const park = (book, pairs) => { for (const [id, uid] of pairs) if (uid && uid !== id && Object.hasOwn(book, id)) { (book[REST] ||= {})[uid] = book[id]; delete book[id]; } return book; };
  const revive = async book => { if (!book[REST]) return book; const n = await names({ fresh: true }); for (const [k, v] of Object.entries(book[REST])) { const id = n.id(k); if (id && !Object.hasOwn(book, id)) { book[id] = v; delete book[REST][k]; } } return book; };
  return { names, expect, decode, encode, io, park, revive, bury };
}

// 换成按 uid 记的那几份在哪；留下的旧份放哪
export const oldBooks = (home, dataDir) => [...['notices.json', 'seen.json', 'alerts.json', 'alerts-pending.json', 'chats.json', 'relays-open.json', 'pending-moves.json', 'bg-waiting.json', 'button-jobs.json', HIDDEN_PINS, HIDDEN_MODELS, 'catbox.sqlite3', 'catbox.sqlite3-wal'].map(f => path.join(home, f)), path.join(home, 'limit-waits.json'), ...['limits.json', 'interrupted.json', 'agent-modes.json'].map(f => path.join(home, 'run', f)), path.join(home, 'schedules', 'state.json'), path.join(dataDir, PINS), path.join(dataDir, CHAT_MODELS)];
export const oldBooksDir = home => path.join(home, 'before-uid');
// 退回不认 uid 的旧版：把旧份放回原处（服务先停好）。放完旧份拿掉，下回再升上来重新留。没有旧份回 false
export function putOldBack(home, dataDir) {
  const dir = oldBooksDir(home);
  if (!existsSync(dir) || !readdirSync(dir).length) return false;
  // 现在这份先留一份在 before-back/：旧份是升级那天的，后来的只有这里还有。留不下的那份不盖；一份放不了不耽误别的
  const now = path.join(home, 'before-back'), bad = [];
  rmSync(now, { recursive: true, force: true }); mkdirSync(now, { recursive: true });
  const files = oldBooks(home, dataDir), old = f => existsSync(path.join(dir, path.basename(f)));
  for (const f of files) try { if (existsSync(f)) copyFileSync(f, path.join(now, path.basename(f))); } catch { bad.push(path.basename(f)); }
  for (const f of files) try {
    if (!old(f) || bad.includes(path.basename(f))) continue;
    if (path.basename(f) === 'catbox.sqlite3') for (const x of ['-wal', '-shm']) rmSync(f + x, { force: true });
    mkdirSync(path.dirname(f), { recursive: true }); copyFileSync(path.join(dir, path.basename(f)), f);
  } catch { bad.push(path.basename(f)); }
  if (bad.length) throw new Error(`没放回去：${bad.join('、')}`);   // 旧份留着，修好能再放
  for (const x of ['catbox.sqlite3-wal', 'catbox.sqlite3-shm']) if (!old(x)) rmSync(path.join(home, x), { force: true });
  rmSync(dir, { recursive: true, force: true });
  return true;
}
// 换成按 uid 记之前，把旧的各留一份在 dir（退回旧版时拷回去）。留过的不再留，days 天后删掉。主服务起来时、谁都还没写以前调，所以是同步的
export function keepOld(files, dir, { days = 60, now = Date.now } = {}) {
  try {
    if (existsSync(dir)) { if (readdirSync(dir).length && now() - statSync(dir).mtimeMs > days * 864e5) { rmSync(dir, { recursive: true, force: true }); mkdirSync(dir); } return false; }
    const here = files.filter(f => existsSync(f));
    if (!here.length) return false;
    const half = `${dir}.part`;
    rmSync(half, { recursive: true, force: true }); mkdirSync(half, { recursive: true, mode: 0o700 });
    for (const f of here) copyFileSync(f, path.join(half, path.basename(f)));
    renameRetrySync(half, dir);
    return true;
  } catch (e) { console.error(`旧记录没留成：${e.message}`); return false; }
}
