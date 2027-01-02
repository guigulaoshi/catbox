// 归档：归档的对话（连同下级对话）先进这里，左栏底下「归档」能看、能恢复；30 天后从本地删掉，但留一条记录（gone），标清备份里有没有，
// 点「从备份取回」从快照里把目录取回归档（重新算 30 天），再「恢复到原处」。
// 个人数据目录 archived/：每归档一次一个子目录 <tid>/（对话目录挪进去），index.json 记着删了什么、原来在哪、清单里那一条、对话记录（talks.json 里的那几条）。
// 目录在哪只认 <归档目录>/<tid>/<目录名>，不认记下的绝对路径（归档目录搬过家，记下的就不对了）。
// GET /api/trash → { days, items: [{ tid, id, name, at, until, moved, gone, from }] }
// POST /api/trash/restore { tid } → 放回去；POST /api/trash/purge { tid } → 马上从本地删掉、留记录；已经只剩记录的再 purge 就把记录也拿掉
// POST /api/trash/check { tid } → 删之前查备份里有没有：{ state: 'full' | 'old' | 'none' | 'unset' | 'unknown' | '', at? }（见 look）
// POST /api/trash/fetch { tid } → 只剩记录的从备份取回（后台跑，GET 里看 fetching / fetchError）
import { dropAgentFiles, nativeIds } from './agent-files.mjs';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, readdir, rm, rmdir } from 'node:fs/promises';
import path from 'node:path';
import { readJson, readJsonStrict, writeJson } from '../lib/agent/jsonfile.mjs';
import { sameId } from './tree.mjs';

export const TRASH_DAYS = 30;

// marks：跟着对话走的左栏标记（隐藏、置顶）：归档时 take(ids) 拿走记在这一条里，恢复时 give(记下的) 放回去；新建的同名对话不沾旧的
export function createRecycle({ home = '', closeTalk = null, agentHome = undefined, ownsAgents = true, dir = path.join(home, 'archived'), tree, talks, marks = null, wipe = null, leaving = null, away = null, returning = null, returned = null, pull = null, saved = null, backup = null, days = TRASH_DAYS, now = Date.now, every = 6 * 3600e3, alerts = null, log = line => console.error(line) }) {
  const file = path.join(dir, 'index.json');
  const ttl = days * 86400e3;
  let queue = Promise.resolve(), timer = null;
  const read = async () => { const j = await readJson(file, []); return Array.isArray(j) ? j : []; };
  const readIndex = () => readJsonStrict(file, [], { check: Array.isArray });
  // 改索引排着队来，不互相盖；索引文件损坏时拒绝覆写清空
  const change = fn => (queue = queue.catch(() => {}).then(async () => {
    const list = await readIndex();
    const out = await fn(list);
    await mkdir(dir, { recursive: true });
    await writeJson(file, list);
    return out;
  }));
  // 归档的目录现在在哪：<归档目录>/<tid>/<原目录名>（记下的绝对路径只取目录名）
  const here = e => (e?.trashed ? path.join(dir, e.tid, path.basename(e.trashed)) : '');
  // 整个 CatBox 目录挪过、或换电脑恢复过：记下的原处按对话总目录（归档目录往上两层）换到现在的位置
  const moveHome = e => {
    const was = e.trashed ? path.dirname(path.dirname(e.trashed)) : '';
    if (!was || path.resolve(was) === path.resolve(dir) || path.basename(was) !== 'archived' || path.basename(path.dirname(was)) !== '.catbox') return e;
    const oldTop = path.resolve(was, '..', '..'), top = path.resolve(dir, '..', '..');
    const at = p => { if (typeof p !== 'string' || !path.isAbsolute(p)) return p; const rel = path.relative(oldTop, p); return rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel) ? p : path.join(top, rel); };
    const undo = e.undo && { ...e.undo, ...(e.undo.file ? { file: at(e.undo.file) } : {}), ...(e.undo.item?.dir ? { item: { ...e.undo.item, dir: at(e.undo.item.dir) } } : {}) };
    return { ...e, from: at(e.from), undo };
  };
  // 这一条的上级编号；归档它以后上级也归档了的，现在占着那个编号的是另一段
  const upOf = e => (e.id.includes('.') ? e.id.slice(0, e.id.lastIndexOf('.')) : '');
  const upArchived = (list, e) => list.some(x => x !== e && !x.gone && x.at >= e.at && (x.ids || [x.id]).includes(upOf(e)));
  const jobs = new Map();
  const active = new Set();
  const busyMessage = '正在处理这条归档，请稍后再试';
  async function withEntry(tid, fn) {
    if (active.has(tid)) throw new Error(busyMessage);
    active.add(tid);
    try { return await fn(); }
    finally { active.delete(tid); }
  }

  // 归档不了的先说：调用方要在收掉开着的对话之前查
  async function check(id) {
    const all = await tree.nodes(), n = all.find(x => x.id === id);
    if (!n) throw new Error('没有这段对话');
    if (n.hidden) return n;
    // 归档会记索引、留目录：下面有无痕对话的先不归档，不替用户彻底删
    if (all.some(x => x.id.startsWith(`${id}.`) && x.hidden)) throw new Error('下面有无痕对话，先彻底删除它或移到别处，再归档这一段');
    await readIndex();   // 索引坏了先别动目录：挪走了又记不上，两边都看不到它
    return n;
  }
  async function put(id) {
    const n = await check(id);
    await leaving?.();   // 按 uid 记着东西的各处先认一遍编号，挪走以后还收拾得到
    // 无痕模式对话：不进归档回收站、不留索引记录，立刻彻底删除目录、会话、标记与本机上传/交接/定时残留
    if (n.hidden) {
      // 先收掉它开着的 Agent（占着目录，Windows 上删不掉），记下各家的会话编号；目录真删掉了才清别的
      const under = (await tree.nodes()).filter(x => x.id === id || x.id.startsWith(`${id}.`)), book = await Promise.resolve(talks.all?.()).catch(() => ({})) || {}, natives = [];
      for (const x of under) { await closeTalk?.(x.id).catch(() => {}); natives.push(...await nativeIds(book[x.id], x.dir)); }
      const res = await tree.remove(id, { purge: true });
      // 整个拷来的目录带着原对话的编号：留下的对话（和归档里的）还用着的编号不删
      const gone = new Set(under.map(x => x.id)), used = new Set();
      for (const x of await tree.nodes()) if (!gone.has(x.id)) for (const v of await nativeIds(book[x.id], x.dir)) used.add(v);
      for (const [k, b] of Object.entries(book)) if (!gone.has(k)) for (const v of await nativeIds(b)) used.add(v);
      for (const e of await read()) for (const b of Object.values(e.talks || {})) for (const v of await nativeIds(b)) used.add(v);
      if (ownsAgents) await dropAgentFiles(natives.filter(v => !used.has(v)), { home: agentHome }).catch(e => console.error(`清 Agent 会话记录没清完：${e.message}`));
      await talks.forget(res.ids);
      await marks?.take(res.ids).catch(() => null);
      await wipe?.(under.map(x => x.id), under.map(x => x.uid || ''));
      if (home) {
        const safeChild = (base, name) => {
          const s = String(name || '');
          if (!s || s === '.' || s === '..' || s.includes('/') || s.includes('\\') || s.includes('\0')) return '';
          const root = path.resolve(base), target = path.resolve(root, s);
          return target.startsWith(root + path.sep) ? target : '';
        };
        for (const cid of [...res.ids, ...under.map(x => x.uid).filter(Boolean)]) {
          const safe = String(cid).replace(/[^\p{L}\p{N}_.-]+/gu, '_');
          for (const sub of ['uploads', 'handoffs', 'schedules']) {
            const base = path.join(home, sub);
            for (const key of new Set([cid, safe])) {
              const target = safeChild(base, key);
              if (target) await rm(target, { recursive: true, force: true }).catch(() => {});
            }
          }
        }
      }
      return { ...res, purged: true };
    }
    const tid = `${now().toString(36)}-${randomBytes(3).toString('hex')}`;
    const book = await talks.all();
    // 不变的编号归档前补上：恢复回来认得出是这一段（设备上另存的草稿靠它放回去）
    const uid = await tree.uidFor(id).catch(() => '');
    const pairs = (await tree.nodes()).filter(x => x.id === id || x.id.startsWith(`${id}.`)).map(x => [x.id, x.uid || '']);
    // 没挪成（只读、磁盘满）的不在归档里留空目录
    const res = await tree.remove(id, { into: path.join(dir, tid) }).catch(async e => { await rmdir(path.join(dir, tid)).catch(() => {}); throw e; });
    const kept = Object.fromEntries(res.ids.filter(x => book[x]).map(x => [x, book[x]]));
    const marked = (await marks?.take(res.ids).catch(() => null)) || null;
    try { await change(list => { list.push({ tid, id, ...(uid ? { uid } : {}), name: n.name, at: now(), ids: res.ids, from: res.from || '', trashed: res.trashed || '', undo: res.undo || null, talks: kept, ...(marked ? { marks: marked } : {}) }); }); } catch (e) {
      // 记不上就放回去，当没归档过
      await tree.restore({ id, trashed: res.trashed || '', from: res.from || '', undo: res.undo || null });
      if (marked) await marks?.give(marked).catch(() => {});
      throw e;
    }
    await talks.forget(res.ids);
    await away?.(pairs)?.catch?.(e => console.error(`归档后收拾记录：${e.message}`));   // 按对话记的留痕、已读放一边，恢复回来还在
    return { ...res, tid };
  }
  // 上级换了编号、挪了目录（map：旧编号 → 新编号；dirs：{ from, to }）：归档里它下级的编号、原处、清单位置跟着改，恢复时回到它现在的下面。
  // 备份里还是老位置：第一次改之前的原处留在 was，从备份取回时用
  async function remap(map, dirs = null) {
    const keyOf = id => { for (let up = id; up.includes('.');) { up = up.slice(0, up.lastIndexOf('.')); if (map[up]) return up; } return ''; };
    const hits = list => list.filter(e => keyOf(e.id) && !upArchived(list, e));
    if (!hits(await readIndex()).length) return;
    const at = p => { if (!dirs || typeof p !== 'string' || !path.isAbsolute(p)) return p; const rel = path.relative(dirs.from, p); return rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel) ? p : path.join(dirs.to, rel); };
    await change(list => {
      for (const e of hits(list)) {
        const k = keyOf(e.id), to = id => (id === k || id.startsWith(`${k}.`) ? map[k] + id.slice(k.length) : id);
        e.id = to(e.id);
        e.ids = (e.ids || []).map(to);
        if (e.talks) e.talks = Object.fromEntries(Object.entries(e.talks).map(([id, v]) => [to(id), v]));
        if (e.marks?.pinned) e.marks.pinned = e.marks.pinned.map(to);
        if (at(e.from) !== e.from) { e.was ||= e.from; e.from = at(e.from); }
        if (e.undo?.file) e.undo.file = at(e.undo.file);
        if (e.undo?.item?.dir) e.undo.item.dir = at(e.undo.item.dir);
      }
    });
  }
  const restore = tid => withEntry(tid, async () => {
    const list = await readIndex(), e = list.find(x => x.tid === tid);
    if (!e) throw new Error('归档里没有这一条');
    if (e.gone) throw new Error('本地已经删了，先从备份取回');
    const ids = (await tree.nodes()).map(x => x.id);
    if (ids.some(x => sameId(x, e.id))) throw new Error('原来的位置上已经有一段同名的新对话了，把那段归档后才能恢复这一段');
    // 上级也归档了：先放回下级会建出一个空的上级目录，下级挂不上列表、上级也再恢复不了
    const upId = upOf(e);
    if (upId && upArchived(list, e)) throw new Error('上级对话也在归档里，先恢复上级');
    if (upId && !ids.includes(upId)) {
      throw new Error(list.some(x => !x.gone && (x.ids || [x.id]).includes(upId)) ? '上级对话也在归档里，先恢复上级' : '上级对话已经不在了');
    }
    // 会话记录先放：放不上时目录还没动，能再试。左栏里这会儿还没有它，先说清编号是哪个 uid 的（刚归档的同名新对话占过这个编号）
    await returning?.([...await uids([e])]);
    const addedTalks = await talks.putBack(e.talks);
    try { await tree.restore({ ...moveHome(e), trashed: here(e) }); } catch (err) {
      const rollback = Array.isArray(addedTalks) ? addedTalks : Object.keys(e.talks || {});
      if (rollback.length) await talks.forget(rollback).catch(() => {});
      throw err;
    }
    if (e.marks) await marks?.give(e.marks).catch(() => {});
    await returned?.(moveHome(e).from)?.catch?.(err => console.error(`恢复后收拾记录：${err.message}`));
    await change(l => { const i = l.findIndex(x => x.tid === tid); if (i >= 0) l.splice(i, 1); });
    if (e.trashed) await rm(path.join(dir, tid), { recursive: true, force: true }).catch(() => {});
    return { id: e.id, ids: e.ids };
  });
  // 从本地删掉：挪进来过的只留一条记录（标 gone，saved 记着删的时候备份里有没有；清单里那一条、左栏标记和用哪个 Agent、模型、强度留着，取回后还能放回原处、照旧用；会话编号不留）；
  // 没挪过目录的（外部目录或共用目录）或已经只剩记录的，整条拿掉
  const forget = (l, e, seen = null) => {
    if (e.gone || !e.trashed) { l.splice(l.indexOf(e), 1); return; }
    e.gone = now();
    const own = Object.entries(e.talks || {}).map(([id, v]) => [id, Object.fromEntries(['agent', 'tunes', 'image'].filter(k => v?.[k]).map(k => [k, v[k]]))]).filter(([, v]) => Object.keys(v).length);
    if (own.length) e.talks = Object.fromEntries(own); else delete e.talks;
    if (seen?.state) e.saved = seen.state; else delete e.saved;
  };
  // 取回和查备份用的候选路径：归档里现在的位置、归档目录改名前的位置、记下的位置；对话原来的位置只认归档以前拍的
  const places = e => ({ dest: here(e), cands: [here(e), path.join(path.dirname(dir), 'trash', e.tid, path.basename(e.trashed)), e.trashed], original: e.was || e.from, originalBefore: Number.parseInt(e.tid.split('-')[0], 36) || e.at });
  // 备份里有没有这一条：full 归档以后拍到过、不缺；old 只有归档以前拍的；none 没备份过；unset 没设备份；unknown 没查成；'' 平台不管（整机备份、没挪过目录的）
  async function look(e) {
    const kind = await backupKind();
    if (!e || e.gone || !e.trashed || !saved || kind === 'timemachine') return { state: '' };
    if (kind === 'none') return { state: 'unset' };
    const { dest, cands, original, originalBefore } = places(e);
    try {
      const got = await saved(dest, cands.slice(1), { original, originalBefore, uid: e.uid || '' });
      return got.at ? { state: got.whole ? 'full' : 'old', at: +new Date(got.at) } : { state: 'none' };
    } catch (err) { log(`归档：没查成备份里有没有「${e.name}」：${err.message}`); return { state: 'unknown' }; }
  }
  const looked = new Map();   // 刚给用户看过的结果，紧跟着删的不再查一遍
  // 从备份取回：候选路径依次是归档里现在的位置、归档目录改名前的位置、记下的位置、对话原来的位置；取回后重新算 30 天
  const fetchBack = tid => withEntry(tid, async () => {
    if (!pull) throw new Error('这里取不了备份');
    const e = (await readIndex()).find(x => x.tid === tid);
    if (!e) throw new Error('归档里没有这一条');
    if (!e.gone) throw new Error('本地还在，不用取回');
    if (!e.trashed) throw new Error('这一条没有目录可取');
    const { dest, cands, original, originalBefore } = places(e);
    await rm(path.join(dir, tid), { recursive: true, force: true });
    const got = await pull(dest, cands, { original, originalBefore });
    await change(l => { const x = l.find(y => y.tid === tid); if (x) { delete x.gone; delete x.saved; x.at = now(); x.fetched = now(); } });
    if (got?.refill) await alerts?.report({ key: `refill:${tid}`, title: '取回的设置要重新填密钥', text: `「${e.name}」从备份取回来了。备份里不带密钥，下面几处现在写着 REMOVED-FROM-BACKUP，恢复到原处以后要重新填：\n${got.refill}`,
      en: { title: 'Restored settings need their keys again', text: `"${e.name}" was restored from the backup. Backups do not contain keys: the places below now say REMOVED-FROM-BACKUP and must be filled in again after you put them back:\n${got.refill}` } }).catch(() => {});
    return { ok: true };
  });
  function startFetch(tid) {
    if (jobs.get(tid)?.running) return;
    const job = { running: true, error: '' };
    jobs.set(tid, job);
    fetchBack(tid).then(() => jobs.delete(tid), err => { job.running = false; job.error = err.message || String(err); });
  }
  const expired = e => !e.gone && now() - e.at > ttl;
  const purge = (tid, { onlyExpired = false } = {}) => withEntry(tid, async () => {
    // 查备份要连到存放处，可能要一会儿：在排队改索引之前查，不挡别的归档
    const was = (await readIndex()).find(e => e.tid === tid), had = looked.get(tid);
    looked.delete(tid);
    const seen = !was || was.gone || (onlyExpired && !expired(was)) ? null : had && now() - had.when < 10 * 60e3 ? had : await look(was);
    return change(async list => {
      const entry = list.find(e => e.tid === tid);
      if (onlyExpired && (!entry || !expired(entry))) return null;
      if (!entry) throw new Error('归档里没有这一条');
      await rm(path.join(dir, tid), { recursive: true, force: true });
      forget(list, entry, seen);
      jobs.delete(tid);
      return { ok: true };
    });
  });
  // 过期的从本地删掉，留记录
  async function sweep() {
    const gone = [], stuck = [];
    for (const e of (await readIndex()).filter(expired)) {
      if (active.has(e.tid)) continue;
      // 一条删不掉不挡后面的
      try { if (await purge(e.tid, { onlyExpired: true })) gone.push(e); } catch (error) { stuck.push({ e, error }); }
    }
    if (stuck.length) {
      const list = stuck.map(({ e, error }) => `${e.name}（${path.join(dir, e.tid)}）：${error.message}`).join('\n');
      log(`归档：过期的没删掉\n${list}`);
      await alerts?.report({ key: 'archive-sweep', title: '归档清理没做完', text: `⚠️ 过期的归档有 ${stuck.length} 条没能从本地删掉，下次还会再试。\n${list}\n请查是不是权限不够或正被别的程序占着。`,
        en: { title: 'Cleaning up the archive did not finish', text: `⚠️ ${stuck.length} expired archive items could not be deleted from this computer. CatBox will try again next time.\n${list}\nCheck whether permissions are missing or another program is using them.` } }).catch(() => {});
    }
    if (gone.length) log(`归档：过期从本地删掉 ${gone.map(x => x.name).join('、')}`);
    return gone.length;
  }
  // 备份设在哪（'drive' | 'folder' | 'timemachine' | 'none'，问不出是 ''）：没设、或靠整机备份的，这里取不回来
  const backupKind = async () => (backup ? String(await backup().catch(() => '') || '') : '');
  const reachable = kind => kind !== 'none' && kind !== 'timemachine';
  const items = async () => { const kind = await backupKind(); return (await read()).sort((a, b) => b.at - a.at).map(e => ({ tid: e.tid, id: e.id, ...(e.uid ? { uid: e.uid } : {}), name: e.name, at: e.at, until: e.at + ttl, moved: !!e.trashed, gone: e.gone || 0, from: e.from || '', count: e.ids?.length || 1, canFetch: !!(pull && e.gone && e.trashed && reachable(kind) && e.saved !== 'none'), ...(e.gone && e.saved ? { saved: e.saved } : {}), ...(e.gone && !reachable(kind) ? { backup: kind } : {}), ...(jobs.has(e.tid) ? { fetching: jobs.get(e.tid).running, fetchError: jobs.get(e.tid).error } : {}) })); };

  // 归档里各段（连下级）的 编号 → uid；没有 uid 的补上，恢复回来、用量记账都认得是哪段。同一个编号归档过几回的认最近那回
  async function uids(only = null) {
    const out = new Map();
    const walk = async (d, id, known) => {
      const file = path.join(d, '.catbox', 'chat.json'), meta = await readJson(file, null);
      if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return;
      let uid = typeof meta.uid === 'string' && meta.uid;
      if (!uid) { uid = known || randomUUID(); await writeJson(file, { ...meta, uid }, { pretty: true, mode: 0o644 }).catch(() => { uid = ''; }); }
      if (uid && !out.has(id)) out.set(id, uid);
      for (const sub of await readdir(d, { withFileTypes: true }).catch(() => [])) {
        if (!sub.isDirectory() || sub.name.startsWith('.') || sub.name === 'node_modules') continue;
        const kid = path.join(d, sub.name), m = await readJson(path.join(kid, '.catbox', 'chat.json'), null);
        if (m) { await walk(kid, `${id}.${m.id || sub.name}`, ''); continue; }
        // 下级放在一个子目录里的（模板的 childrenIn）再往里看一层
        for (const g of await readdir(kid, { withFileTypes: true }).catch(() => [])) if (g.isDirectory() && !g.name.startsWith('.')) { const gd = path.join(kid, g.name), gm = await readJson(path.join(gd, '.catbox', 'chat.json'), null); if (gm) await walk(gd, `${id}.${gm.id || g.name}`, ''); }
      }
    };
    for (const e of only || (await read()).sort((a, b) => b.at - a.at)) if (e.trashed && !e.gone) await walk(here(e), e.id, e.uid || ''); else if (e.uid && !out.has(e.id)) out.set(e.id, e.uid);
    return out;
  }
  async function handle({ req, url, send, body }) {
    const p = url.pathname;
    if (!p.startsWith('/api/trash')) return false;
    const fail = e => send(400, { error: e.message || String(e) });
    if (req.method === 'GET' && p === '/api/trash') { send(200, { days, items: await items() }); return true; }
    if (req.method === 'POST' && p === '/api/trash/check') {
      const tid = String((await body()).tid || ''), e = (await read()).find(x => x.tid === tid);
      if (!e) { send(400, { error: '归档里没有这一条' }); return true; }
      const got = await look(e);
      looked.set(tid, { ...got, when: now() });
      send(200, got);
      return true;
    }
    if (req.method === 'POST' && p === '/api/trash/restore') { try { send(200, await restore(String((await body()).tid || ''))); } catch (e) { fail(e); } return true; }
    if (req.method === 'POST' && p === '/api/trash/fetch') {
      const tid = String((await body()).tid || '');
      const e = (await read()).find(x => x.tid === tid);
      if (!e) { send(400, { error: '归档里没有这一条' }); return true; }
      if (!pull || !reachable(await backupKind())) { send(400, { error: '这里取不了备份' }); return true; }
      if (!e.gone) { send(400, { error: '本地还在，不用取回' }); return true; }
      if (active.has(tid) && !jobs.get(tid)?.running) { send(400, { error: busyMessage }); return true; }
      startFetch(tid);
      send(200, { ok: true, fetching: true });
      return true;
    }
    if (req.method === 'POST' && p === '/api/trash/purge') { try { send(200, await purge(String((await body()).tid || ''))); } catch (e) { fail(e); } return true; }
    return false;
  }
  return {
    uids,
    check, put, restore, remap, purge, sweep, items, handle, dir, fetchBack,
    start() { if (!timer) { const run = () => void sweep().catch(e => log(`归档清理出错：${e.message}`)); run(); timer = setInterval(run, every); timer.unref?.(); } },
    stop() { clearInterval(timer); timer = null; },
  };
}
