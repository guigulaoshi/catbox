// 这台设备被移除、或访问密码换过被退出以后：把这台电脑来源下存着的对话清掉，没发出去的话、没交的稿子、草稿和不含对话内容的设置留着（逐样见 docs/offline.md「设备被移除以后」）。
// 只认电脑明确说的（/api/devices/auth-mode 的 why：拿着的旧凭据在它的「已移除」记录里）；断网、出错、换了电脑、没说原因的一律不清。
// 清之前先做记号（缓存 catbox-wiped 和 localStorage 同名一条）：清到一半关掉的，下次打开接着清；记号在，离线缓存（web/sw.js）就不存也不拿存着的。
// 重新连上、真取到列表了才撤记号（settle）。外壳、登录页（没配对也要拿得到）和离线时的说明页都用它，清几遍都一样。
import { androidBridge, nativeCall, nativeCaps, nativeSync } from '/android-bridge.js';
import { createOutbox, idbStore, nativeStore } from '/outbox.js';

export const MARK = 'catbox-wiped';
const CACHE = 'catbox-offline-v1';
// localStorage / sessionStorage 里留下的，没列的都清。草稿一类的键名里带 draft 或 rescue 就留，新加的照此起名；新加不含对话内容的设置登记在这里
const KEEP = [
  /draft/i, /rescue/i,
  /^cupcat\.cues\./,                     // 预览上写好没存上的批注
  /^catbox\.wechat\.newContact:/,        // 填到一半的联系人
  /^catbox\.(?:lang|tone|enter|sayH|wide|widths|showHidden|tips|tip\..*|skipArchiveConfirm|tokens\.mode|cueGuide)$/,
  /^catbox-(?:wiped|offline|settings-tab|window-last)$/,
  /^vibecut(?:-keys|-track-heads|\.(?:layout|left3|side3|side|bottom))$/, /^recorder-/, /^mobile-audio-/,
  /^cupcat(?:-places|-settings-tab|-db-nav|-tools-side|-calendar|-lives-(?:left|mid)|-edit-(?:left|mid)|\.mirror|\.studio\.columns)$/, /^health\.tab$/, /^pm-set$/,
];
export const keeps = key => KEEP.some(r => r.test(key));

// 电脑怎么说：'removed' 移除了、'password' 换了密码；'' 它没说（不清）；null 没问到（过会儿再问）
export async function outWhy() {
  try {
    const r = await fetch('/api/devices/auth-mode?probe=1', { cache: 'no-store', signal: AbortSignal.timeout(8000) });
    if (r.status >= 500) return null;
    const why = r.ok ? (await r.json())?.why : '';
    return ['removed', 'password'].includes(why) ? why : '';
  } catch { return null; }
}

const readMark = () => { try { return JSON.parse(localStorage.getItem(MARK) || 'null'); } catch { return null; } };
// 做过记号没撤：{ at, done }。localStorage 那条没写进去的看缓存那边
export async function wiped() {
  const m = readMark();
  if (m) return m;
  try { const r = await (await caches.has(MARK) ? (await caches.open(MARK)).match('/__catbox-wiped') : null); return r ? { at: Number(await r.text()) || 0, done: false } : null; } catch { return null; }
}
async function mark(done) {
  const at = readMark()?.at || Date.now();
  try { localStorage.setItem(MARK, JSON.stringify({ at, done })); } catch { /* 存不了：靠缓存那份 */ }
  try { await (await caches.open(MARK)).put('/__catbox-wiped', new Response(String(at))); } catch { /* 没有缓存可用：也就没有离线缓存 */ }
}

const ids = v => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
// 两种存储里不留的。同步做完：外壳一打开、还没读它们之前也先来一遍
export function wipeKeys() {
  try {
    // 草稿按编号存，编号对应哪段（uid）只留有草稿的：不在的工夫里对话被归档、改名了，草稿还认得回来
    let uids = null;
    try { uids = Object.fromEntries(Object.entries(ids(JSON.parse(localStorage.getItem('catbox.uids') || '{}'))).filter(([id]) => localStorage.getItem(`catbox-draft:${id}`))); } catch { /* 坏了就不留 */ }
    for (const k of Object.keys(localStorage)) if (!keeps(k)) localStorage.removeItem(k);
    if (uids && Object.keys(uids).length) localStorage.setItem('catbox.uids', JSON.stringify(uids));
  } catch { /* 存储用不了：本来就没存下 */ }
  try { for (const k of Object.keys(sessionStorage)) if (!keeps(k)) sessionStorage.removeItem(k); } catch { /* 同上 */ }
}
const late = (p, ms) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error('timeout')), ms))]);
// 程序自己的文件（页面、脚本、样式，地址不带参数）不含对话，留着：离线时的说明页和重新登录都用得上
export const program = href => { const u = new URL(href); return !u.search && (/^\/(?:__catbox-stamp|[\w-]+\.(?:js|css|svg|png|webmanifest))?$/.test(u.pathname) || /^\/(?:icons|vendor|raw\/catbox\/(?:web|tabs|lib\/(?:agent|term))|term)\/[\w./-]+\.(?:js|css|svg|png|html)$/.test(u.pathname) || u.pathname === '/term/chat'); };
async function wipeCache() {
  if (!('caches' in globalThis)) return;
  // 离线缓存那一层正在写的先让它停手、清掉手上攒着的；它没应（旧版、没在跑）也照样自己删一遍
  const sw = navigator.serviceWorker && (navigator.serviceWorker.controller || (await navigator.serviceWorker.getRegistration('/').catch(() => null))?.active);
  if (sw) await late(new Promise(ok => { const ch = new MessageChannel(); ch.port1.onmessage = ok; sw.postMessage({ catbox: 'wipe' }, [ch.port2]); }), 3000).catch(() => {});
  if (!await caches.has(CACHE)) return;
  const cache = await caches.open(CACHE);
  for (const k of await cache.keys()) if (!program(k.url)) await cache.delete(k);
}
// 手机预览存着的成片小段
const wipePieces = () => late(new Promise((ok, no) => { const r = indexedDB.deleteDatabase('cupcat-pieces'); r.onsuccess = ok; r.onerror = () => no(r.error); }), 5000);
const bridgeKey = () => (window.__catboxKey ? Promise.resolve() : late(new Promise(r => window.addEventListener('catbox-key', r, { once: true })), 5000));
async function openBox() {
  const native = nativeCaps()?.methods?.includes?.('outbox.all'), no = () => Promise.reject(new Error('unpaired'));
  if (native) await bridgeKey();
  const box = createOutbox({ store: native ? nativeStore(nativeCall) : idbStore(), get: no, post: no });
  await late(box.ready, 5000);
  return box;
}
const drafts = () => { try { return [localStorage, sessionStorage].some(s => Object.keys(s).some(k => /^catbox-draft:|^catbox\.write\.rescue:|^cupcat\.cues\./.test(k))); } catch { return false; } };
// 安卓 App 自己存着的：通知上的字、下到手机的小版本、「先打开存着的那份」的记号（老版本 App 没有这个方法，照旧）
async function wipeNative() {
  if (!androidBridge() || !nativeCaps()?.methods?.includes?.('host.forget')) return;
  await bridgeKey();
  if (nativeSync('host.forget', { url: `${location.origin}/` }) !== true) throw new Error('forget failed');
}

let job = null;
// 清一遍；box：外壳手上那份待交箱。回 { done 全清完了, left 还有没交的、草稿 }
export function wipe(box = null) {
  return (job ||= (async () => {
    await mark(false);
    wipeKeys();
    let left = false;
    const parts = await Promise.allSettled([
      wipeCache(), wipePieces(), wipeNative(),
      (async () => { const b = box || await openBox(); await b.forget(); left = b.waiting().length > 0; })(),
    ]);
    const done = parts.every(p => p.status === 'fulfilled');
    await mark(done);
    return { done, left: left || drafts() };
  })().finally(() => { job = null; }));
}
// 重新连上了（取到了列表；since 是去取的时候）：没清完的补清，撤记号，离线缓存接着存。做记号之前就去取的不算
export async function settle(since, box = null) {
  const m = await wiped();
  if (!m || since <= m.at) return false;
  if (!m.done) { const r = await wipe(box); if (!r?.done) return false; }
  try { localStorage.removeItem(MARK); } catch { /* 存不了的也没写进去 */ }
  try { await caches.delete(MARK); } catch { /* 同上 */ }
  return true;
}
