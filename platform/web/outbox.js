// 待交箱：没网时写的稿子、新建的对话、要发的话先存在这台设备上，连上电脑再交（电脑端 core/sync.mjs）。
// 只由外壳开一份，框里的页面经 window.top.catboxOutbox 用。写进存储才算存好；电脑回了结果才移出。
// 存两类：doc（每篇能离线改的稿子一条，平时就是预存的那份）、chat / msg（离线新建的对话、写好待发的话）
export const PROTO = 1;
const hex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
export const hashOf = async text => hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : hex(crypto.getRandomValues(new Uint8Array(16))));
export const localId = uid => `local-${uid}`;

// 浏览器里存 IndexedDB：一条记录一行
export function idbStore(name = 'catbox-outbox') {
  const db = new Promise((ok, no) => { const r = indexedDB.open(name, 1); r.onupgradeneeded = () => r.result.createObjectStore('rows'); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
  const run = async (mode, fn) => { const tx = (await db).transaction('rows', mode, { durability: 'strict' }), out = fn(tx.objectStore('rows')); return new Promise((ok, no) => { tx.oncomplete = () => ok(out.result); tx.onerror = tx.onabort = () => no(tx.error); }); };
  return {
    shared: true,   // 同一个浏览器的几个窗口用的是同一份
    async all() { const [k, v] = await Promise.all([run('readonly', s => s.getAllKeys()), run('readonly', s => s.getAll())]); return Object.fromEntries(k.map((x, i) => [x, v[i]])); },
    put: (k, v) => run('readwrite', s => s.put(v, k)),
    del: k => run('readwrite', s => s.delete(k)),
  };
}
// 安卓 App 里存进 App 自己的目录，按电脑分：同一台电脑换个地址连，存着的还在
export function nativeStore(call) {
  let host = '';
  return {
    // 先认是哪台电脑再读；老版 App 没有 outbox.host，照旧
    async all() { host = await call('outbox.host').then(x => (typeof x === 'string' ? x : ''), () => ''); const r = await call('outbox.all'); return Object.fromEntries(Object.entries(r || {}).map(([k, v]) => [k, JSON.parse(v)])); },
    async put(k, v) { if (!await call('outbox.put', { key: k, value: JSON.stringify(v), host })) throw new Error('没写进手机'); },
    async del(k) { if (!await call('outbox.del', { key: k, host })) throw new Error('没写进手机'); },
  };
}

// post(地址, 内容)、get(地址)：回解析好的 JSON；连不上、出错就抛（status 是 HTTP 状态）
export function createOutbox({ store, get, post, now = Date.now, onChange = () => {}, onMoved = () => {}, onOrphan = () => {}, retryMs = 5000 }) {
  let rows = {}, computer = '', flushing = null, again = false, stale = false, failed = false, retry = null;
  const channel = store.shared && 'BroadcastChannel' in globalThis && globalThis.window ? new BroadcastChannel('catbox-outbox') : null;
  if (channel) channel.onmessage = () => void reread().then(onChange, () => {});
  const ready = store.all().then(all => { rows = all; onChange(); });
  // 同一条记录的写排着队，内存和存储一起改。没写进去的：稿子留在内存里、标 unsaved、过会儿再写；对话和消息撤掉，免得用户重发时变两条
  let line = Promise.resolve();
  const write = (k, v) => {
    const was = rows[k];
    if (v) { v = { ...v }; delete v.unsaved; rows[k] = v; } else delete rows[k];
    const run = line.catch(() => {}).then(() => (v ? store.put(k, v) : store.del(k)));
    line = run;
    return run.then(() => { channel?.postMessage(1); }, e => {
      if (v && rows[k] === v) {
        if (k.startsWith('doc:')) { rows[k] = { ...v, unsaved: true }; again_(); } else if (was) rows[k] = was; else delete rows[k];
      }
      throw e;
    }).finally(onChange);
  };
  function again_() { if (retry) return; retry = setTimeout(() => { retry = null; for (const [k, v] of Object.entries(rows)) if (v.unsaved) write(k, v).catch(() => {}); }, retryMs); retry.unref?.(); }
  // 别的窗口可能写过：交之前、取之前重读一遍存着的。读的工夫里这边又改了的、没写进去的，以这边为准；一样的不换，好认出变没变
  async function reread() {
    await line.catch(() => {});
    const was = { ...rows }, all = await store.all(), next = {};
    for (const k of new Set([...Object.keys(all), ...Object.keys(rows)])) {
      if (rows[k] !== was[k] || rows[k]?.unsaved) { if (rows[k]) next[k] = rows[k]; continue; }
      if (all[k]) next[k] = rows[k] && JSON.stringify(rows[k]) === JSON.stringify(all[k]) ? rows[k] : all[k];
    }
    rows = next;
  }
  const docKey = (uid, path) => `doc:${uid}|${path}`;
  const of = type => Object.entries(rows).filter(([k]) => k.startsWith(`${type}:`)).map(([key, v]) => ({ ...v, key }));
  const dirty = d => (d?.base ? d.text !== d.base.text : false) || !!d?.sent;
  const byOrder = (a, b) => {
    const ao = Number.isInteger(a.order), bo = Number.isInteger(b.order);
    if (ao && bo) return a.order - b.order;
    if (ao !== bo) return ao ? -1 : 1;
    return 0;
  };
  const docs = uid => of('doc').filter(d => uid === undefined || d.uid === uid).sort(byOrder);
  const doc = (uid, path) => { const d = rows[docKey(uid, path)]; return d ? { ...d, dirty: dirty(d) } : null; };
  // 对话的 uid：先认编号，再认离线新建的
  const uidOf = id => of('doc').find(d => d.id === id || localId(d.uid) === id)?.uid || of('chat').find(c => localId(c.uid) === id)?.uid || '';

  // 改一篇：没存过的要带上动笔前的原稿 from。存进设备才算完
  async function edit({ uid, id, path, name = '', chatName = '', order }, text, from) {
    await ready;
    const key = docKey(uid, path), had = rows[key];
    if (!had && typeof from !== 'string') throw new Error('没有原稿');
    // 动笔时屏幕上的是 from：存着的那份这期间换成了电脑上的新稿、自己又没有没交的，就得从 from 算起，不然电脑上新写的会被当成要删掉的
    const fresh = typeof from === 'string' ? { text: from, hash: await hashOf(from) } : null, cur = rows[key];
    const base = cur && !(fresh && !dirty(cur) && !cur.conflict && from !== cur.text) ? cur.base : fresh;
    await write(key, { uid, id, path, name, chatName, ...(Number.isInteger(order) ? { order } : {}), ...cur, base, text, at: now(), error: '', state: '' });
    void flush();
  }
  // 电脑上的现稿到了：没有没交的改动、也没在等合并，才换成它
  async function adopt(d, text, hash) {
    await ready;
    hash ||= await hashOf(text);
    const key = docKey(d.uid, d.path), had = rows[key];
    if (had && (dirty(had) || had.conflict)) return false;
    const order = Number.isInteger(d.order) ? d.order : had?.order;
    if (had?.base.hash === hash && had.id === d.id && had.chatName === d.chatName && had.name === (d.name || '') && had.order === order) return true;
    await write(key, { uid: d.uid, id: d.id, path: d.path, name: d.name || '', chatName: d.chatName || '', ...(order !== undefined ? { order } : {}), base: { text, hash }, text, at: had?.at || 0 });
    return true;
  }
  async function newChat({ name, parent = null, from = null, template = '', docs: list = [] }) {
    await ready;
    const uid = uuid(), id = localId(uid), base = { text: '', hash: await hashOf('') };
    await write(`chat:${uid}`, { uid, opId: uuid(), name, parent, from, template, at: now() });
    for (const [order, d] of list.entries()) await write(docKey(uid, d.path), { uid, id, path: d.path, name: d.name, chatName: name, order, base, text: '', at: now() });
    void flush();
    return { id, uid };
  }
  // opId：直接发过、没等到回音的那句带着原来的编号来，电脑收过就不说第二遍；mine：同一页刚发成的几句的编号
  async function say({ id, uid = uidOf(id), text, after = 0, opId = uuid(), mine = [] }) {
    await ready;
    await write(`msg:${opId}`, { opId, id, uid, text, after, ...(mine.length ? { mine } : {}), at: now() });
    void flush();
    return opId;
  }
  const gave = [];   // 这一页刚补交成的几句：后面补交的不把它们当成别人说的
  const going = new Set();   // 这一刻正在交的消息或新建对话
  const sure = async opId => { await ready; const k = `msg:${opId}`; if (rows[k]) { await write(k, { ...rows[k], sure: true, state: '' }); void flush(); } };
  // 正在交的那几条拿不回来了：回 false
  const drop = async key => { await ready; if (going.has(rows[key]?.opId)) return false; await write(key, null); return true; };
  // 离线新建、还没交上去的整段不要了：连它的稿子和话
  async function dropChat(uid) {
    await ready;
    if (going.has(rows[`chat:${uid}`]?.opId)) return false;
    for (const x of [...of('msg'), ...of('doc'), ...of('chat')]) if (x.uid === uid || (!x.uid && x.id === localId(uid))) await write(x.key, null);
    return true;
  }
  // 这台设备被电脑移除了（web/wipe.js）：预存的稿子清掉，改过没交的、离线新建还没交的那段的留着，话和新建的对话本来就是没交的
  async function forget() {
    await ready;
    if (store.shared) await reread();
    for (const { key } of of('doc')) { const d = rows[key]; if (d && !d.unsaved && !dirty(d) && !of('chat').some(c => c.uid === d.uid)) await write(key, null); }
  }
  const byAt = (a, b) => a.at - b.at;
  const waiting = () => [...of('chat').sort(byAt), ...of('doc').filter(dirty).sort(byAt), ...of('msg').sort(byAt)];

  const who = op => op.chat.uid || op.chat.id;
  async function round() {
    await ready; await line.catch(() => {});
    if (store.shared) await reread();
    const ops = [], where = new Map(), held = new Set();
    // 电脑说内容不对的（太长之类）：没改过就不再交，也不占别人的位置；同一段对话后面的等着它
    const bad = x => { if (x.state !== 'bad') return false; held.add(x.uid || x.id); return true; };
    for (const c of of('chat').sort(byAt)) { if (bad(c)) continue; ops.push({ opId: c.opId, type: 'chat.create', chat: { id: localId(c.uid), uid: c.uid }, name: c.name, parent: c.parent, from: c.from, template: c.template }); where.set(c.opId, c.key); }
    for (const d of of('doc').filter(dirty).sort(byAt)) {
      if (bad(d)) continue;
      // 正在交的那份定住：没回音就原样再交，之后又改的等下一轮
      if (!rows[d.key]) continue;
      if (!d.sent) { d.sent = { opId: uuid(), base: d.base, text: d.text }; await write(d.key, { ...rows[d.key], sent: d.sent }); }
      ops.push({ opId: d.sent.opId, type: 'doc.put', chat: { id: d.id, uid: d.uid }, path: d.path, base: d.sent.base, text: d.sent.text });
      where.set(d.sent.opId, d.key);
    }
    for (const m of of('msg').sort(byAt)) { if (bad(m)) continue; ops.push({ opId: m.opId, type: 'message.send', chat: { id: m.id, uid: m.uid }, text: m.text, after: m.after, ...(m.mine || gave.length ? { mine: [...(m.mine || []), ...gave] } : {}), ...(m.sure ? { sure: true } : {}) }); where.set(m.opId, m.key); }
    // 一次别交太多：长稿一批几篇。一轮把每一批都交到，前面交不上的不挡后面别的对话
    let moved = false, stuck = false;
    while (ops.length) {
      const batch = [];
      let size = 0;
      while (ops.length) {
        const op = ops[0];
        if (held.has(who(op))) { ops.shift(); stuck = true; continue; }
        size += (op.text?.length || 0) + (op.base?.text.length || 0) + 500;
        if (batch.length && (size > 2e6 || batch.length >= 100)) break;
        batch.push(ops.shift());
      }
      if (!batch.length) break;
      for (const op of batch) if (op.type === 'message.send' || op.type === 'chat.create') going.add(op.opId);
      if (going.size) onChange();
      try {
        const { results } = await post('/api/sync/push', { proto: PROTO, computer, ops: batch });
        for (const op of batch) if (['retry', 'stop', 'lost', 'bad', 'wait'].includes(results.find(r => r.opId === op.opId)?.status)) held.add(who(op));
        const got = await settle(results, where);
        moved ||= got.moved; stuck ||= got.stuck;
      } finally { going.clear(); }
    }
    return moved && (!stuck || waiting().length > 0);
  }
  async function settle(results, where) {
    let moved = false, stuck = false;
    for (const r of results) {
      const key = where.get(r.opId), v = rows[key];
      if (!v) continue;
      if (r.status === 'done' || r.status === 'conflict') {
        if (key.startsWith('chat:')) {
          for (const x of [...of('doc'), ...of('msg')].filter(x => x.uid === v.uid || (!x.uid && x.id === localId(v.uid)))) { const { key: k, ...row } = x; await write(k, { ...row, id: r.id, ...(k.startsWith('doc:') ? { chatName: r.name } : {}) }); }
          for (const x of of('chat').filter(x => x.parent?.uid === v.uid)) { const { key: k, ...row } = x; await write(k, { ...row, parent: { id: r.id, uid: v.uid } }); }
          onMoved({ [localId(v.uid)]: r.id }, r.name);
          await write(key, null);
          if (r.orphan) onOrphan(r.name);
        } else if (key.startsWith('msg:')) { gave.push(r.opId); gave.splice(0, gave.length - 20); await write(key, null); }
        else {
          const cur = rows[key], { sent, ...rest } = cur || {};
          if (!sent) continue;
          await write(key, { ...rest, base: { text: sent.text, hash: r.how === 'kept' ? sent.base.hash : r.hash }, conflict: r.status === 'conflict' ? r.conflict : '', error: '' });
        }
        moved = true;
      } else {
        const cur = rows[key];
        if (!cur) continue;
        const state = { held: 'held', ask: 'ask', lost: 'lost', bad: 'bad', wait: 'wait', stop: 'stop' }[r.status] || 'retry', { sent, ...row } = cur;
        // 内容不对的不再拿这份交：改过以后重新交新的
        if (v.state !== state || v.error !== (r.error || '')) await write(key, { ...row, ...(sent && state !== 'bad' ? { sent } : {}), state, error: r.error || '' });
        stuck = true;
      }
    }
    return { moved, stuck };
  }
  // 交一轮，有进展就接着交；正在交时又改了，交完再来一轮
  function flush() {
    if (flushing) { again = true; return flushing; }
    const once = store.shared && globalThis.navigator?.locks ? fn => navigator.locks.request('catbox-outbox', fn) : fn => fn();   // 同一时刻只有一个窗口在交
    flushing = once(async () => {
      try { for (let i = 0; i < 20; i++) { again = false; if (!await round() && !again) break; } stale = false; failed = waiting().some(x => x.state === 'retry'); }
      catch (e) { failed = true; stale = e.status === 426; if (!e.status) return; console.warn('待交箱', e.message); }
      finally { flushing = null; onChange(); }
    });
    return flushing;
  }
  // 连着时：取能离线改的稿子预存下来，合并完的换成电脑上的，已经没了的（没有没交的改动）清掉
  async function refresh() {
    await ready;
    if (store.shared) await reread();
    // 取的工夫里这边改过、交过的，取回来的那份已经旧了：不动它，下次再说
    const was = { ...rows }, same = key => rows[key] === was[key];
    const [j, { conflicts }] = await Promise.all([get('/api/offline/docs'), get('/api/sync')]);
    computer = j.computer || '';
    const open = new Set(conflicts.map(c => c.id)), seen = new Set();
    for (const d of of('doc').filter(d => d.conflict && !open.has(d.conflict) && same(d.key))) { const { key, ...row } = d; await write(key, { ...row, conflict: '' }); was[key] = rows[key]; }
    for (const c of j.chats) for (const [order, d] of c.docs.entries()) { seen.add(docKey(c.uid, d.path)); if (same(docKey(c.uid, d.path))) await adopt({ uid: c.uid, id: c.id, path: d.path, name: d.name, chatName: c.name, order }, d.text, d.hash); }
    for (const d of of('doc')) if (!seen.has(d.key) && !dirty(d) && !d.conflict && same(d.key)) await write(d.key, null);
    return conflicts;
  }
  return { offline: false, ready, docs, doc, uidOf, edit, adopt, newChat, say, sure, drop, dropChat, forget, flush, refresh, waiting, chats: () => of('chat').sort(byAt), messages: id => of('msg').filter(m => m.id === id || (m.uid && localId(m.uid) === id)).sort(byAt).map(m => ({ ...m, going: going.has(m.opId) })), get stale() { return stale; }, get failed() { return failed; } };
}
