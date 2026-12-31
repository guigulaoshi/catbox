// 对话服务运行目录里按对话存的几份：额度用完的记号、被打断的记号、正在干活的记号（对话服务意外停了，下次起来靠它知道断在哪几段）、用对话还是终端、新开了还一句没说过的那段（Agent 自己可能没落盘，接不上不算丢）。
// 按对话的 uid 存（移动、改名不变，新建同名的不沾旧的），记录里带着 uid；问不到 uid 的按编号存。
// 没带 uid 的（老记录、问不到时记的）：问得到了就换到 uid 名下，两边都有的留后写的（wrote）；
// 认不出是哪段的，用户自己选的（用对话还是终端）留着，额度和打断的记号拿掉——以后同名的新对话接过去会替它「接着做」
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const FILES = { limits: 'limits.json', cut: 'interrupted.json', run: 'running.json', modes: 'agent-modes.json', blank: 'blank-threads.json' };
const read = (dir, name) => { try { const j = JSON.parse(readFileSync(path.join(dir, FILES[name]), 'utf8')); return j && typeof j === 'object' && !Array.isArray(j) ? j : {}; } catch { return {}; } };
const write = (dir, name, book) => { try { mkdirSync(dir, { recursive: true }); writeFileSync(path.join(dir, FILES[name]), JSON.stringify(book)); } catch (e) { console.error(`${FILES[name]} 写不了：${e.message}`); } };
const asRec = v => (typeof v === 'string' ? { mode: v } : v);

// 彻底删掉的对话：记录一起删（ids 只对没带 uid 的老记录）
export function dropChats(dir, { ids = [], uids = [] } = {}) {
  for (const name of Object.keys(FILES)) {
    const book = read(dir, name), out = Object.keys(book).filter(k => uids.includes(k) || (ids.includes(k) && !book[k]?.uid));
    if (!out.length) continue;
    for (const k of out) delete book[k];
    write(dir, name, book);
  }
}

// uidOf(编号)：对话的 uid；没有这段对话回空，问不到抛错
export function createChatFiles(dir, { uidOf = null, now = Date.now } = {}) {
  let settled = !uidOf, settling = null;
  const known = new Map();   // 编号 → 最近一次问到的 uid：一时问不到照它，对话挪走、清空、删掉时忘掉
  // found：编号 → uid，认不出的是空
  function adopt(found) {
    for (const name of Object.keys(FILES)) {
      const book = read(dir, name), old = Object.keys(book).filter(k => !book[k]?.uid && found.has(k) && (found.get(k) || name !== 'modes'));
      if (!old.length) continue;
      for (const k of old) {
        const v = book[k], uid = found.get(k);
        delete book[k];
        if (!uid || !v || (book[uid] && !(v.wrote > (book[uid].wrote || 0)))) continue;
        if (v.none) delete book[uid]; else book[uid] = { ...asRec(v), uid };
      }
      write(dir, name, book);
    }
  }
  async function settle() {
    const found = new Map(), ids = new Set(Object.keys(FILES).flatMap(name => Object.entries(read(dir, name)).filter(([, v]) => !v?.uid).map(([k]) => k)));
    // 有一条问不到不耽误别的，它自己的下回打开时再换
    for (const k of ids) try { found.set(k, await uidOf(k)); } catch { /* 留着 */ }
    adopt(found);
    settled = true;
  }
  // 这个编号现在是哪一段：{ id, uid }
  async function who(id) {
    if (!uidOf) return { id, uid: '' };
    let uid;
    try { uid = await uidOf(id); } catch { return { id, uid: known.get(id) || '' }; }
    if (uid) known.set(id, uid); else known.delete(id);
    if (!settled) await (settling ||= settle().finally(() => { settling = null; }));
    if (uid) adopt(new Map([[id, uid]]));
    return { id, uid };
  }
  const get = (name, { id, uid }) => { const v = asRec(read(dir, name)[uid || id]); return v && !v.none ? v : null; };
  // 值给空就是拿掉。不知道 uid 时拿掉的也记一笔（none），换到 uid 名下时把那边的一起拿掉
  function set(name, { id, uid }, v) {
    const book = read(dir, name), key = uid || id;
    if (!v && !Object.hasOwn(book, key) && (uid || !uidOf)) return;
    if (!uidOf) { if (v) book[key] = v; else delete book[key]; }
    else if (v) book[key] = { ...asRec(v), wrote: now(), ...(uid ? { uid } : {}) };
    else if (uid) delete book[key];
    else book[key] = { none: true, wrote: now() };
    write(dir, name, book);
  }
  const drop = x => { for (const id of x.ids || []) known.delete(id); dropChats(dir, x); };
  return { who, get, set, entries: name => Object.entries(read(dir, name)), drop, forget: id => known.delete(id) };
}
