// 「写稿」：没网时也能改的稿子。改动经外壳的待交箱（web/outbox.js）先存进设备再交；两边都改过的在这里看合并稿、定用哪份
const query = new URLSearchParams(location.search), id = query.get('id') || '';
const main = document.getElementById('main');
const box = (() => { try { return window.top.catboxOutbox || null; } catch { return null; } })();
const el = (tag, cls = '', text = '') => { const e = document.createElement(tag); if (cls) e.className = cls; if (text) e.textContent = text; return e; };
const own = (tag, cls, text) => { const e = el(tag, cls, text); e.translate = false; return e; };
const btn = (text, on, cls = '') => { const b = el('button', `btn ${cls}`.trim(), text); b.type = 'button'; b.onclick = on; return b; };
const errOf = (r, j, fb = '没处理成，过会儿再试') => (window.catboxErr ? window.catboxErr(r.status, j?.error, j?.error ? '没成功，稍后再试' : fb) : (j?.error || fb));
const ask = async (path, body) => {
  const r = await fetch(path, { cache: 'no-store', signal: AbortSignal.timeout(15000), ...(body ? { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' }, body: JSON.stringify(body) } : {}) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(errOf(r, j, '没处理成，过会儿再试')), { status: r.status });
  return j;
};
let offline = false, at = '', timer = 0, shown = '', seq = 0;

// —— 写 ——
let area = null, state = null, typed = false, composing = false, firstAt = 0, lastKey = 0, from = '';   // from：框里的字是从哪份原稿改起的，跟着改动一起交给待交箱
const nowDoc = () => { const list = box.docs(box.uidOf(id)); return list.find(d => d.path === at) || list[0] || null; };
function stateText(d) {
  if (d.unsaved) return ['没存进这台设备，先别关这一页', true];
  if (d.error) return [d.error, true];
  if (d.state === 'lost') return ['原来的对话已经不在了，这份还留在这台设备上', true];
  const dirty = d.text !== d.base.text || d.sent;
  if (d.conflict) return ['电脑上也改过，停笔后到这里合成一份', false];
  if (dirty) return [offline ? '已存在这台设备上，连上电脑后自动交' : '已存在这台设备上，正在交给电脑…', false];
  return d.at ? ['已交给电脑', false] : ['可以离线写', false];
}
function drawState() { const d = nowDoc(); if (!d || !state) return; const [text, bad] = stateText(d); state.textContent = text; state.classList.toggle('bad', bad); }
// 停笔 0.3 秒存一次；一直不停手的，最多隔 1 秒也存。拼字拼到一半的不存（拼音会当成正文），拼完再存
function queueSave() {
  // 手机键盘打英文时一个词一直算在拼：停手一秒也存，不然最后那个词要等按空格才存得进去
  if (composing) { clearTimeout(timer); if (TOUCH) timer = setTimeout(save, 1000); return; }
  firstAt ||= Date.now();
  clearTimeout(timer); timer = setTimeout(save, Math.max(0, Math.min(300, 1000 - (Date.now() - firstAt))));
}
// 关页、刷新那一下来不及走完上面那条（它是异步的）：没存的先同步放一份在 localStorage，下次打开这篇时补进去
const TOUCH = matchMedia('(pointer: coarse)').matches;
// 一篇一份：别的稿子存好了不碰它；没来得及补进去的留 30 天
const RESCUE = 'catbox.write.rescue:', OLD = 30 * 86400e3, rescueKey = d => `${RESCUE}${d.key}`;
try { for (const k of Object.keys(localStorage)) if (k.startsWith('catbox.write.rescue')) { let r = null; try { r = JSON.parse(localStorage.getItem(k)); } catch { /* 坏的一起清 */ } if (r?.key && k === 'catbox.write.rescue' && !localStorage.getItem(rescueKey(r))) localStorage.setItem(rescueKey(r), JSON.stringify(r)); if (k === 'catbox.write.rescue' || !(Date.now() - r?.at < OLD)) localStorage.removeItem(k); } } catch { /* 存不了东西的浏览器 */ }
function rescue() {
  const d = nowDoc();
  if (!d || !typed || !area) return;
  try { localStorage.setItem(rescueKey(d), JSON.stringify({ key: d.key, text: area.value, from, at: Date.now() })); } catch { /* 存不下就只剩异步那条 */ }
}
function takeRescue(d) {
  let r = null;
  try { r = JSON.parse(localStorage.getItem(rescueKey(d)) || 'null'); } catch { /* 坏了就算了 */ }
  if (!r || r.key !== d.key) return;
  try { localStorage.removeItem(rescueKey(d)); } catch { /* 忽略 */ }
  if (typeof r.text !== 'string' || typeof r.from !== 'string' || r.text === d.text || !(Number(r.at) >= (Number(d.at) || 0))) return;
  area.value = r.text; from = r.from; typed = true; void save();
}
async function save() {
  clearTimeout(timer); firstAt = 0;
  const d = nowDoc();
  if (!d || !typed || !area) return;
  typed = false;
  const text = area.value;
  try { await box.edit(d, text, from); from = text; if (!typed) try { localStorage.removeItem(rescueKey(d)); } catch { /* 忽略 */ } } catch { typed = true; from = text; state.textContent = '没存进这台设备，先别关这一页'; state.classList.add('bad'); return; }
  drawState();
}
function drawWrite() {
  const d = nowDoc(), list = box.docs(box.uidOf(id));
  shown = `write:${d.key}`; at = d.path; typed = false;
  const bar = el('div', 'bar');
  state = el('span', 'state'); state.setAttribute('role', 'status');
  bar.append(state);
  if (d.state === 'lost') bar.append(btn('复制全文', async e => { const b = e.currentTarget; b.textContent = await (async () => navigator.clipboard.writeText(area.value))().then(() => '已复制', () => '没复制上'); }), gone(d));
  area = el('textarea'); area.value = d.text; from = d.text; area.translate = false; area.placeholder = window.catboxT ? window.catboxT('在这里写') : '在这里写'; area.setAttribute('aria-label', d.name || d.path);
  // 写着的时候来了要合的：等停笔再换页
  area.onblur = () => { if (nowDoc()?.conflict) void load(); };
  area.oninput = () => { typed = true; lastKey = Date.now(); try { window.top.catboxWriteHold?.(id); } catch { /* 单独打开的 */ } queueSave(); };
  area.addEventListener('compositionstart', () => { composing = true; clearTimeout(timer); });
  area.addEventListener('compositionend', () => { composing = false; if (typed) queueSave(); });
  composing = false;
  main.replaceChildren(...(list.length > 1 ? [picks(list.map(x => [x.path, x.name || x.path]), at, async k => { await save(); at = k; drawWrite(); }, true)] : []), bar, area);
  takeRescue(d);
  drawState();
}
// 对话已经不在了的那份：点两下才真删
function gone(d) {
  const b = btn('删掉这份', () => { if (b.dataset.sure) void box.drop(d.key).then(() => load(true)); else { b.dataset.sure = '1'; b.textContent = '真的删掉'; } });
  return b;
}
function picks(list, now, on, noTranslate = false) {
  const nav = el('div', 'picks'); nav.setAttribute('role', 'tablist');
  const syncFade = () => {
    const max = nav.scrollWidth - nav.clientWidth;
    const left = nav.scrollLeft > 1;
    const right = max - nav.scrollLeft > 1;
    const fade = left && right ? 'both' : left ? 'left' : right ? 'right' : '';
    if (fade) nav.dataset.fade = fade;
    else nav.removeAttribute('data-fade');
  };
  for (const [key, name] of list) { const b = el('button', '', name); if (noTranslate) b.translate = false; b.type = 'button'; b.setAttribute('role', 'tab'); b.setAttribute('aria-selected', String(key === now)); b.onclick = () => on(key); nav.append(b); }
  nav.addEventListener('scroll', syncFade, { passive: true });
  if (typeof ResizeObserver !== 'undefined') new ResizeObserver(syncFade).observe(nav);
  if (typeof MutationObserver !== 'undefined') new MutationObserver(syncFade).observe(nav, { childList: true, subtree: true, characterData: true });
  requestAnimationFrame(syncFade);
  return nav;
}
addEventListener('pagehide', () => { rescue(); void save(); });
document.addEventListener('visibilitychange', () => { if (document.hidden) { rescue(); void save(); } });

// —— 合 ——
let view = 'merged', editing = false, draft = null;   // draft：改到一半的合并稿 { id, text }，切去看别的几份时留着，定下来或取消才丢
const mayDrop = c => draft?.id !== c.id || confirm('改过的还没存，不要了？');
const SIDE = { server: '电脑版', client: '离线版', agree: '两边' };
function list(title, items, cls = '') {
  const s = el('section', cls), ul = el('ul');
  s.append(el('h2', '', title));
  const sep = document.documentElement.lang === 'en' ? ': ' : '：';
  for (const [side, text, why] of items) { const li = el('li'); if (side) li.append(el('span', '', SIDE[side]), sep); li.append(own('span', '', text)); if (why) li.append(own('span', '', document.documentElement.lang === 'en' ? ` (${why})` : `（${why}）`)); ul.append(li); }
  s.append(ul);
  return s;
}
function drawMerge(c) {
  shown = `merge:${c.id}:${c.state}:${c.hash}:${c.clientHash}:${c.merged ?? ''}`;
  area = state = null;
  const bar = el('div', 'bar'), say = el('span', 'state'); say.setAttribute('role', 'status');
  const ready = c.state === 'review' && c.merged != null && !c.old;
  say.textContent = c.old ? '电脑上的稿子又改过，要重新合一次' : ready ? '两边都改过，合好了，看过再用。现在用的还是电脑版' : c.state === 'merging' ? 'Agent 正在合，先用着电脑版' : c.state === 'asking' ? '有的地方两边说法相反，到「系统 › 待办」的待议里定' : '两边都改过，还没合';
  if (!ready && view === 'merged') view = 'client';
  const run = (path, body, after) => async e => {
    const all = main.querySelectorAll('button'); for (const b of all) b.disabled = true;
    try { const r = await ask(path, { chat: c.chat, id: c.id, ...body?.() }); if (after) draft = null; editing = false; after?.(r); await load(true); }
    catch (x) { for (const b of all) b.disabled = false; say.textContent = x.status ? x.message : '没连上电脑，连上后再定'; say.classList.add('bad'); if (x.status !== 409) return;
      if (!editing) { setTimeout(() => void load(true), 1500); return; }
      // 正在改合并稿：字留着，只把别的几份换成最新的，看过再点一次
      say.textContent = '刚又改过，你改的还在；复制出来，看过新的再定';
      const now = await ask(`/api/sync?chat=${encodeURIComponent(c.chat)}&id=${encodeURIComponent(c.id)}`).catch(() => null);
      if (now && !now.done) Object.assign(c, now); }
  };
  const use = (which, text) => run('/api/sync/resolve', () => ({ use: which, hash: c.hash, clientHash: c.clientHash, ...(which === 'merged' ? { mergedHash: c.mergedHash } : {}), ...(text ? { text: text() } : {}) }), () => { undo = { chat: c.chat, id: c.id }; try { window.parent.catboxWriteHold?.(id); } catch { /* 单独打开的 */ } });
  // 改到一半去选了现成的一份：先问一句
  const pickUse = which => { const go = use(which); return e => { if (mayDrop(c)) return go(e); }; };
  const editIn = ready ? 'merged' : 'client';
  bar.append(say);
  const nav = picks([...(ready ? [['merged', '合并稿']] : []), ['client', '离线版'], ['server', '电脑版'], ['base', '原稿']], view, k => { view = k; editing = k === editIn && draft?.id === c.id; drawMerge(c); });
  let body = own('div', 'text', view === 'merged' ? '' : c[view]);
  const acts = el('div', 'bar'), more = [];
  if (editing) {
    body = el('textarea'); body.value = draft?.id === c.id ? draft.text : c.merged ?? c.client; body.oninput = () => { draft = { id: c.id, text: body.value }; }; body.translate = false; body.setAttribute('aria-label', '合并稿');
    acts.append(btn('用改好的', use('text', () => body.value), 'main'), btn('取消', () => { if (!mayDrop(c)) return; draft = null; editing = false; drawMerge(c); }));
  } else {
    if (view === 'merged') {
      for (const t of c.trace.text) body.append(t.from ? Object.assign(el('mark', t.from), { textContent: t.text }) : t.text);
      const keys = el('div', 'keys');
      for (const [k, name] of [['server', '来自电脑版'], ['client', '来自离线版'], ['mixed', '两边合成的']]) if (c.trace.text.some(t => t.from === k)) keys.append(el('span', `key ${k}`, name));
      more.push(keys);
      if (c.missing.length) more.push(list('可能漏了', c.missing.map(m => [m.side, m.text, m.how === 'back' ? '这边删掉了，合并稿里还在' : '']), 'warn'));
      if (c.notes?.length) more.push(list('没照原样用的', c.notes.map(n => ['', n.text, n.why])));
      if (c.trace.gone.length) more.push(list('不要了的原句', c.trace.gone.map(g => [g.side, g.text])));
    }
    if (ready) acts.append(btn('采用合并稿', pickUse('merged'), 'main'));
    acts.append(btn('改一下再用', () => { editing = true; view = editIn; drawMerge(c); }), btn('用离线版', pickUse('client')), btn('用电脑版', pickUse('server')));
    // Agent 迟迟没交稿：十分钟后能重来
    if (c.state !== 'merging' || c.old || Date.now() - (c.askedAt || 0) > 600e3) acts.append(btn('重新合并', run('/api/sync/merge')));
  }
  main.replaceChildren(bar, nav, acts, ...(view === 'merged' && !editing ? more.splice(0, 1) : []), body, ...more);
}
let undo = null;
function drawDone() {
  shown = 'done';
  const p = el('div', 'empty'), again = undo && btn('撤回', async () => { try { await ask('/api/sync/undo', undo); undo = null; await load(true); } catch (e) { p.firstChild.textContent = e.status ? e.message : '没连上电脑'; } });
  p.append(el('p', '', undo ? '定下来了，电脑和手机用的是同一份' : '这里没有要写的稿子'));
  if (again) p.append(again);
  main.replaceChildren(p);
}

// 有要合的先看它；没有就写稿。正在打字、正在改合并稿时不换掉
const STILL_MS = 5000;   // 停手这么久算停笔：光标还在框里也换成合稿，手机上没有别处可点
let stillTimer = 0;
const writing = () => !!area && document.activeElement === area && document.hasFocus() && Date.now() - lastKey < STILL_MS;
async function load(force = false) {
  const n = ++seq;
  if (box) await box.ready;
  let c = null, failed = false;
  try {
    const { conflicts } = await ask('/api/sync');
    const hit = conflicts.find(x => x.chat === id);
    if (hit) c = await ask(`/api/sync?chat=${encodeURIComponent(id)}&id=${encodeURIComponent(hit.id)}`);
  } catch { failed = true; }
  if (n !== seq || (!force && editing)) return;
  if (c && !force && shown.startsWith('write:')) {
    // 还在写：先把没存的存下，停笔（离开这个框）再换成合稿
    if (typed) await save();
    if (typed || composing || writing()) { clearTimeout(stillTimer); stillTimer = setTimeout(() => void load(), STILL_MS); return drawState(); }
    if (n !== seq) return;
  }
  if (c) { if (force || shown !== `merge:${c.id}:${c.state}:${c.hash}:${c.clientHash}:${c.merged ?? ''}`) { if (!shown.startsWith(`merge:${c.id}:`)) view = 'merged'; else if (c.state === 'review' && view === 'client') view = 'merged'; drawMerge(c); } return; }
  if (undo && !offline) return drawDone();
  const d = box && nowDoc();
  if (d) {
    if (shown !== `write:${d.key}`) return drawWrite();
    if (!typed && area && document.activeElement !== area && area.value !== d.text) { area.value = d.text; from = d.text; }
    return drawState();
  }
  if (failed && !shown.startsWith('fail')) {
    shown = 'fail';
    const p = el('div', 'empty'); p.append(el('p', '', '没连上'), btn('重试', () => { shown = ''; main.replaceChildren(el('div', 'cb-loading cb-page')); void load(true); })); main.replaceChildren(p);
  } else if (!failed) drawDone();
}
// 全屏铺进挖孔区时外壳发来要让开多少（安卓上框里的 env() 恒为 0）
addEventListener('message', e => {
  if (e.source !== window.parent || e.data?.catbox !== 'safe') return;
  for (const k of ['top', 'right', 'bottom', 'left', 'exit']) document.documentElement.style.setProperty(`--safe-${k}`, `${Number(e.data[k]) || 0}px`);
});
addEventListener('message', e => {
  if (e.source !== window.parent) return;
  if (e.data?.catbox === 'offline' && offline !== !!e.data.on) { offline = !!e.data.on; if (offline) undo = null; void load(); }
  if (e.data?.catbox === 'outbox') {
    if (shown.startsWith('write:')) {
      drawState();
      const d = nowDoc();
      if (d?.conflict && !typed) { void load(); return; }
      if (d && !typed && area && document.activeElement !== area && area.value !== d.text) { area.value = d.text; from = d.text; }
    }
  }
});
if ('BroadcastChannel' in window) new BroadcastChannel('catbox-events').onmessage = e => { if (e.data?.topic === 'sync') void load(); };
void load();
