// 「系统 › 文档 › 简介」：这段对话的模板是什么（一句介绍）、有哪些页（一页一行）、专属的下级模板（一个一行，列出它的页）、
// 本级文档（设计文档与对话的 AGENTS.md / .catbox/docs/）与文件视图；猫窝另有兼容总表（技能与工具移至「开发 › 依赖」）。
// 文件一变外壳转发 context 事件、对话增删改名发 chats，原地重画（记住展开状态和正在看的文件）。
const $ = id => document.getElementById(id);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
import { createDocSize } from './size.js';
import { fileImgUrl, followLink, md, resolveRel, splitFragment, toHeading } from './md.js';
const id = new URLSearchParams(location.search).get('id') || 'catbox';
const isDark = () => {
  const cs = getComputedStyle(document.documentElement).colorScheme || '';
  if (cs === 'dark') return true;
  if (cs === 'light') return false;
  return matchMedia('(prefers-color-scheme: dark)').matches;
};
function syncShots(root = document) {
  const dark = isDark();
  for (const img of root.querySelectorAll('img.gh-shot[data-light]')) {
    const want = (dark && img.dataset.dark) ? img.dataset.dark : img.dataset.light;
    if (want && img.getAttribute('src') !== want) img.setAttribute('src', want);
  }
}
new BroadcastChannel('catbox-theme').onmessage = () => {
  const link = $('theme');
  link.onload = () => syncShots();
  link.href = `/theme.css?t=${Date.now()}`;
};
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => syncShots());
window.addEventListener('load', () => syncShots());

const EMPTY = { template: {}, tabs: [], subs: [], manage: false, readme: null };
let levels = [], view = EMPTY, openDoc = null, readmeLang = '', readmeAnchor = '', editingReadme = false;
const TABS = ['about', 'rules', 'files', 'size'], { catboxKeep } = window;
let fileScopes = [], designDocs = [], curTab = catboxKeep.get('tab', TABS) || (TABS.includes(new URLSearchParams(location.search).get('view')) ? new URLSearchParams(location.search).get('view') : 'about');
let curScope = catboxKeep.get('scope') || '', curPath = catboxKeep.get('path') || '';
const openState = new Map();
const docName = rel => rel.replace(/\.(md|markdown|txt)$/i, '');
function openPopupPage(title, url) {
  if (window.parent && window.parent !== window) window.parent.postMessage({ catbox: 'popup', title, url }, '*');
  else window.open(url, '_blank', 'noopener');
}
// code：只看代码（文件列表里点的）；不带的，对话目录里的网页由外壳交给系统浏览器
const openFilePopup = (title, absPath, { code = false } = {}) => openPopupPage(title, `/raw/catbox/tabs/file/index.html?path=${encodeURIComponent(absPath)}${code ? '&code=1' : ''}`);
// 相对链接照写着它的那份文件所在的目录算，在整个 App 上弹出来看；接口给的目录把主目录缩成了 ~，用时换回来
let homeDir = '';
async function openRel(dir, href, a) {
  if (/^~[\\/]/.test(dir)) {
    homeDir ||= await fetch('/api/tree').then(r => (r.ok ? r.json() : null)).then(j => j?.home || '').catch(() => '');
    if (!homeDir) return;
    dir = homeDir + dir.slice(1);
  }
  openFilePopup(a.textContent?.trim() || href, resolveRel(dir, href));
}
const dirOf = p => String(p || '').replace(/[\\/][^\\/]*$/, '');
const chatDirOf = level => dirOf(level.path).replace(/[\\/]\.catbox$/, '');
// 入口里的链接：指向本级 docs/ 的在页内打开，别的见 followLink
function wireLinks(box, level) {
  // 反引号里写的 docs/ 路径，本级真有这份文档的也能点
  for (const c of box.querySelectorAll('code')) {
    const rel = c.textContent.replace(/^\.?\/?(\.catbox\/)?docs\//, '');
    if (rel !== c.textContent && level.docs.some(d => d.rel === rel)) { c.classList.add('doclink'); c.onclick = () => void showDoc(level.index, rel); }
  }
  box.addEventListener('click', e => followLink(e, (href, a) => {
    const [file, hash] = splitFragment(href);
    let rel = file.replace(/^\.?\/?(\.catbox\/)?docs\//, '');
    try { rel = decodeURIComponent(rel); } catch { /* 原样 */ }
    if (level.docs.some(d => d.rel === rel)) void showDoc(level.index, rel, hash);
    else void openRel(chatDirOf(level), href, a);
  }));
}
function chips(label, files, onOpen) {
  const box = el('div', 'docs');
  box.append(el('span', 'docs-k', label));
  for (const f of files) { const c = el('button', 'chip', docName(f)); c.type = 'button'; c.translate = false; c.onclick = () => onOpen(f); box.append(c); }
  return box;
}
// 「技能」页的卡片一律默认收起，点开过的在这一页里记住
function card(key, open, summary, body, mark) {
  const d = el('details', 'level');
  if (mark) d.dataset.key = mark;
  d.open = openState.has(key) ? openState.get(key) : open;
  d.ontoggle = () => openState.set(key, d.open);
  const sum = el('summary'); sum.append(...summary);
  d.append(sum, body);
  return d;
}
function drawDesignDocs() {
  const box = $('design-docs');
  if (!box) return;
  box.textContent = '';
  box.hidden = !designDocs.length;
  if (!designDocs.length) return;
  box.append(el('span', 'docs-k', '设计文档'));
  for (const d of designDocs) {
    const c = el('button', 'chip', d.label || d.name);
    c.type = 'button'; c.translate = false; c.title = d.showPath || d.path;
    c.onclick = () => openFilePopup(d.label || d.name, d.path);
    box.append(c);
  }
}
function drawLevels() {
  const box = $('levels');
  box.textContent = '';
  for (const lv of levels.filter(l => l.own || id === 'catbox')) {
    const name = el('span', 'lv-name', lv.name); name.title = lv.name; if ((lv.id && lv.id !== 'catbox') || (lv.name !== '全部对话' && lv.name !== '猫窝')) name.translate = false;
    // 放不下时省掉前面、露着最后几层（各级都叫 AGENTS.md，分得出是哪一级的是后面那段）
    const p = el('span', 'lv-path tail'), pb = document.createElement('bdi'); pb.textContent = lv.path; p.append(pb); p.translate = false; p.title = lv.path;
    const body = el('div', 'lv-body');
    if (lv.exists && lv.text.trim()) { const m = el('div', 'md'); m.translate = false; m.innerHTML = md(lv.text, fileImgUrl(lv.dir || ''), { github: true }); syncShots(m); wireLinks(m, lv); body.append(m); }
    else body.append(el('div', 'empty', '暂无'));
    if (lv.docs.length) body.append(chips('文档', lv.docs.map(d => d.rel), rel => void showDoc(lv.index, rel)));
    box.append(card(`lv:${lv.index}`, false, [name, p], body));
  }
}
const mono = (t, cls = 'lv-path') => { const e = el('span', cls, t); e.translate = false; return e; };
const icon = src => { const i = el('img', 'ic'); i.alt = ''; if (src) i.src = src; else i.hidden = true; return i; };
// 系统页签每段对话都有，介绍里也列上（只有猫窝有「设置」）
const SYSTEM_MANAGE = { name: '系统', description: '设置、待办、任务、Token、开发、文档' };
const SYSTEM_CHAT = { name: '系统', description: '待办、任务、Token、开发、文档' };
// 上面：有 GitHub 同款 README（猫窝、自媒体、旅游等）时直接按 GitHub 排版渲染（含深浅色切换配图），否则显示精简模板头
function drawReadme() {
  const wrap = $('readme-wrap'), box = $('readme'), editBox = $('readme-edit');
  const r = view.readme;
  // 正在改：别的事件引起的重画、这次没读到，都不动编辑框
  if (editingReadme && !editBox.hidden) return;
  if (!r?.text) {
    editingReadme = false;
    wrap.hidden = true;
    box.textContent = '';
    $('head').hidden = false;
    return;
  }
  $('head').hidden = true;
  wrap.hidden = false;
  $('readme-file').textContent = r.file || 'README.md';
  const zhBtn = $('readme-zh'), enBtn = $('readme-en'), editBtn = $('readme-edit-btn');
  const dual = Boolean(r.hasZh && r.hasEn);
  zhBtn.hidden = !dual;
  enBtn.hidden = !dual;
  zhBtn.classList.toggle('active', r.lang === 'zh');
  enBtn.classList.toggle('active', r.lang === 'en');
  // 改过没存的，丢掉前先问一句
  const mayDrop = () => !editingReadme || $('readme-ta').value === r.text || confirm('改过的还没存，不要了？');
  function switchReadme(lang, hash = '') {
    showEdit(false);
    readmeLang = lang;
    readmeAnchor = hash;
    void load();
  }
  zhBtn.onclick = () => { if (r.lang !== 'zh' && mayDrop()) switchReadme('zh'); };
  enBtn.onclick = () => { if (r.lang !== 'en' && mayDrop()) switchReadme('en'); };

  const showEdit = on => {
    editingReadme = on;
    editBox.hidden = !on;
    box.hidden = on;
    editBtn.hidden = on;
    $('readme-err').textContent = '';
    if (on) {
      const ta = $('readme-ta');
      ta.value = r.text;
      ta.focus();
    }
  };
  editBtn.onclick = () => showEdit(true);
  $('readme-cancel').onclick = () => { showEdit(false); drawReadme(); };
  const doSave = async () => {
    const saveBtn = $('readme-save'), errEl = $('readme-err'), ta = $('readme-ta');
    const text = ta.value;
    if (!text.trim()) { errEl.textContent = window.catboxT?.('内容不能为空') || '内容不能为空'; return; }
    saveBtn.disabled = true;
    errEl.textContent = '';
    try {
      const res = await fetch('/api/about/readme', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' },
        body: JSON.stringify({ id, lang: r.lang, text, baseHash: r.hash }),
      });
      const j = await res.json().catch(() => ({}));
      if (res.status === 409) void load();   // 别处改过：新的先取来，点取消就看得到
      if (!res.ok || !j?.ok) throw new Error(window.catboxErr ? window.catboxErr(res.status, j?.error, '没存上，稍后再试') : (j?.error || '没存上，稍后再试'));
      view.readme = j.readme;
      showEdit(false);
      drawReadme();
    } catch (e) {
      errEl.textContent = e?.message || '没存上，稍后再试';
    } finally {
      saveBtn.disabled = false;
    }
  };
  $('readme-save').onclick = doSave;
  $('readme-ta').onkeydown = e => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') { e.preventDefault(); void doSave(); }
    else if (e.key === 'Escape' && !(e.isComposing || e.keyCode === 229)) { e.preventDefault(); if (mayDrop()) showEdit(false); }
  };

  showEdit(editingReadme);
  const outside = u => /^([a-z][a-z0-9+.-]*:|\/|#)/i.test(u);
  const imgUrl = src => (outside(src) ? src : `/api/about/asset?id=${encodeURIComponent(id)}&path=${encodeURIComponent(src.replace(/^\.\//, ''))}`);
  box.innerHTML = md(r.text, imgUrl, { github: true });
  syncShots(box);
  if (readmeAnchor && r.lang === readmeLang) {
    toHeading(readmeAnchor, box);
    readmeAnchor = '';
  }
  box.onclick = e => followLink(e, (href, a) => {
    const [clean0, hash] = splitFragment(href), clean = clean0.replace(/^\.\//, '');
    // 指着自己这份 README 的锚点：滚到那个标题
    if (!clean || (hash && clean === String(r.file || '').split(/[\\/]/).pop())) {
      toHeading(hash, box);
      return;
    }
    if (clean === 'README.md' && r.hasEn) { switchReadme('en', hash); return; }
    if (clean === 'README.zh.md' && r.hasZh) { switchReadme('zh', hash); return; }
    if (r.dir && clean) openFilePopup(a.textContent?.trim() || clean, resolveRel(r.dir, String(href).replace(/^\/+/, '')));
  });
}
function drawHead() {
  const box = $('head');
  box.textContent = '';
  const t = view.template;
  const top = el('div', 'about-top');
  // 模板名、介绍、页面名和说明跟着界面语言换（template.json 的 en）；空对话的名字是用户自己起的，不换
  const nm = el('b', 'about-name', t.name || ''); nm.title = t.name || ''; if (!t.id) nm.translate = false;
  top.append(icon(t.icon), nm);
  if (t.id && !view.manage) { const tag = el('span', 'tag', '模板'); top.append(tag); }
  else if (!t.id) top.append(el('span', 'tag', '空对话'));
  if (t.missing) top.append(el('span', 'tag bad', '没装'));
  box.append(top);
  if (t.dir) box.append(mono(t.dir, 'about-path'));
  if (t.description) { const d = el('p', 'about-desc', t.description); if (!t.id) d.translate = false; box.append(d); }
}
// 页：这段对话的每一页一行，写干什么用
function drawTabs() {
  const box = $('tabs');
  box.textContent = '';
  for (const x of [...view.tabs, view.manage ? SYSTEM_MANAGE : SYSTEM_CHAT]) {
    const r = el('div', 'row');
    const nm = el('b', 'row-name', x.name);
    const d = el('span', 'row-desc', x.description || '');
    r.append(nm, d);
    box.append(r);
  }
}
// 下级模板：只挂在这个模板下面的（猫窝：能直接建的），一个一行，后面写它的页
function drawSubs() {
  const box = $('subs'), head = $('subs-head');
  box.textContent = '';
  box.hidden = head.hidden = !view.subs.length;
  for (const x of view.subs) {
    const r = el('div', 'row');
    const nm = el('b', 'row-name', x.name);
    const pages = el('span', 'row-desc');
    x.tabs.forEach((p, i) => { if (i) pages.append(window.catboxLang === 'en' ? ', ' : '、'); pages.append(el('span', '', p)); });
    r.append(icon(x.icon), nm, pages);
    box.append(r);
  }
}
function showText(name, text, onLink, baseDir = '') {
  $('doc-name').textContent = name;
  const body = $('doc-body');
  body.innerHTML = md(text, fileImgUrl(baseDir), { github: true });
  syncShots(body);
  body.onclick = e => followLink(e, onLink);
  $('list').hidden = true; $('doc').hidden = false;
}
const closeDoc = () => { openDoc = null; $('doc').hidden = true; $('list').hidden = false; };
async function showDoc(level, rel, hash = '') {
  const different = openDoc?.level !== level || openDoc?.rel !== rel;
  const request = { level, rel, hash };
  openDoc = request;
  // 新打开一份：先切到文档视图转圈，再去读（重读开着的那份不闪）
  if (different) {
    $('doc-name').textContent = rel.split('/').pop();
    $('doc-body').onclick = null;
    $('doc-body').replaceChildren(el('div', 'cb-loading cb-page'));
    $('list').hidden = true; $('doc').hidden = false;
    scrollTo(0, 0);
  }
  const j = await fetch(`/api/context/doc?${new URLSearchParams({ id, level: String(level), path: rel })}`).then(r => (r.ok || r.status === 404 ? r.json() : null)).catch(() => null);
  if (openDoc !== request) return;
  if (!j || j.error) {
    // 正看着的：没连上就留着，文件没了的回列表；新打开的说一声、能重试
    if (!$('doc-body').querySelector('.cb-loading, .load-fail')) { if (j) closeDoc(); return; }
    const box = el('div', 'empty load-fail'), again = el('button', 'btn sm', '重试'); again.type = 'button'; box.translate = true;   // 正文区整块不翻译，这句是界面的字
    again.onclick = () => { $('doc-body').replaceChildren(el('div', 'cb-loading cb-page')); void showDoc(level, rel, hash); };
    box.append(el('span', '', window.catboxErr?.(404, j?.error, '没连上，稍后再试') || '没连上，稍后再试'), ' ', again);
    $('doc-body').replaceChildren(box);
    return;
  }
  // 同级的另一份文档在页内换过去，别的文件弹出来看
  const lv = levels.find(l => l.index === level), at = dirOf(`/${j.rel}`);
  showText(j.rel, j.text, (href, a) => {
    const [file, target] = splitFragment(href);
    const to = resolveRel(at, file).slice(1);
    if (lv?.docs.some(d => d.rel === to)) void showDoc(level, to, target);
    else if (lv) void openRel(`${chatDirOf(lv)}/.catbox/docs${at}`, href, a);
  }, j.dir || '');
  if (hash) toHeading(hash, $('doc-body'));
  request.hash = '';
}
$('back').onclick = closeDoc;

// 兼容：GET /api/compat。只在猫窝那层画两张总表；独立异步加载，不阻塞首屏简介
let compat = null, compatState = 'idle', compatSeq = 0;
const STATUS_NAME = { ok: '能用', warn: '能用有坑', untested: '没测', no: '不行' };
const badge = (status, label, title = '') => { const b = el('span', `cb ${status}`, label); if (title) b.title = title; return b; };
async function loadCompat() {
  const seq = ++compatSeq;
  if (!compat) { compatState = 'wait'; drawCompat(); }
  const cp = await fetch('/api/compat').then(r => (r.ok ? r.json() : null)).catch(() => null);
  if (seq !== compatSeq) return;
  if (cp) { compat = cp; compatState = 'ok'; }
  else if (!compat) compatState = 'fail';
  drawCompat();
}
function drawCompat() {
  const box = $('compat'), head = $('compat-head');
  box.textContent = '';
  if (!view.manage) { box.hidden = head.hidden = true; return; }
  if (compatState === 'wait' && !compat) {
    box.hidden = head.hidden = false;
    box.replaceChildren(el('div', 'cb-loading'));
    return;
  }
  const list = compat?.templates || [];
  const show = list.length > 0;
  box.hidden = head.hidden = !show;
  if (!show) return;
  // 模板 × 各家 App
  const t1 = el('table', 'cbt grid');
  const h1 = el('tr'); h1.append(el('th', '', '模板'));
  for (const h of compat.hosts) { const th = el('th', '', h.name); th.translate = false; h1.append(th); }
  t1.append(h1);
  for (const a of list) {
    const tr = el('tr'); const nm = el('td', '', a.name); nm.translate = false; tr.append(nm);
    for (const h of a.hosts) { const td = el('td'); const b = badge(h.status, STATUS_NAME[h.status], [h.tested, h.issues].filter(Boolean).join(' · ')); td.append(b); tr.append(td); }
    t1.append(tr);
  }
  const w1 = el('div', 'cbwrap'); w1.append(t1);
  // 各家命令行 × 能力
  const caps = Object.entries(compat.caps || {});
  const t2 = el('table', 'cbt grid');
  const h2 = el('tr'); h2.append(el('th', '', 'Agent'), el('th', '', '状态'));
  for (const [, name] of caps) h2.append(el('th', '', name));
  t2.append(h2);
  for (const a of compat.agents) {
    const tr = el('tr'); const nm = el('td', '', a.name); nm.translate = false; if (a.notes) nm.title = a.notes; tr.append(nm);
    const st = el('td'); st.append(badge(a.status, STATUS_NAME[a.status] || a.status, a.tested || '')); tr.append(st);
    for (const [k] of caps) { const v = a.caps?.[k]; tr.append(el('td', `cap ${v === true ? 'y' : v === 'partial' ? 'p' : v === false ? 'n' : 'u'}`, v === true ? '✓' : v === 'partial' ? '部分' : v === false ? '—' : '')); }
    t2.append(tr);
  }
  const w2 = el('div', 'cbwrap'); w2.append(t2);
  const notes = el('div', 'cbnotes');
  for (const a of compat.agents) if (a.notes) { const n = el('div'); const b = el('b', '', a.name); b.translate = false; const tx = el('span', '', a.notes); tx.translate = false; n.append(b, tx); notes.append(n); }
  w2.append(notes);
  const pad = w => { const b = el('div', 'lv-body'); b.append(w); return b; };
  box.append(card('cp:apps', false, [el('span', 'lv-name', '模板在各家 App 里')], pad(w1)), card('cp:agents', false, [el('span', 'lv-name', '猫窝接各家 Agent')], pad(w2)));
}

const DIR_SVG = '<svg class="fic dir" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6.5A1.5 1.5 0 0 1 4.5 5h4.3l2 2H19.5A1.5 1.5 0 0 1 21 8.5v9A1.5 1.5 0 0 1 19.5 19h-15A1.5 1.5 0 0 1 3 17.5z"/></svg>';
const FILE_SVG = '<svg class="fic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><path d="M14 3v6h6"/></svg>';
const fmtSize = n => {
  n = Number(n) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)} KB`;
  if (n < 1024 ** 3) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
};
const fmtDate = ms => {
  const d = new Date(Number(ms) || 0);
  if (!+d) return '';
  return `${d.getMonth() + 1}/${String(d.getDate()).padStart(2, '0')}`;
};
function syncSubtabFade() {
  const bar = $('subtabs');
  if (!bar) return;
  const max = bar.scrollWidth - bar.clientWidth;
  const left = bar.scrollLeft > 1;
  const right = max - bar.scrollLeft > 1;
  const fade = left && right ? 'both' : left ? 'left' : right ? 'right' : '';
  if (fade) bar.dataset.fade = fade;
  else bar.removeAttribute('data-fade');
}
$('subtabs')?.addEventListener('scroll', syncSubtabFade, { passive: true });
if ($('subtabs') && typeof ResizeObserver !== 'undefined') new ResizeObserver(syncSubtabFade).observe($('subtabs'));
if ($('subtabs') && typeof MutationObserver !== 'undefined') {
  new MutationObserver(syncSubtabFade).observe($('subtabs'), { childList: true, subtree: true, characterData: true });
}
function syncSubtabs() {
  for (const b of document.querySelectorAll('#subtabs button')) {
    b.setAttribute('aria-selected', String(b.dataset.tab === curTab));
  }
  $('pane-about').hidden = curTab !== 'about';
  $('pane-files').hidden = curTab !== 'files';
  $('pane-rules').hidden = curTab !== 'rules';
  $('pane-size').hidden = curTab !== 'size';
  syncSubtabFade();
}
// 「大小」：文档多大、怎么变、该不该瘦（size.js）。头一次打开转圈，以后切回来先看到上回的、后台重读
const size = createDocSize({ scopeId: id, isIncognito: new URLSearchParams(location.search).get('hidden') === '1', container: () => (curTab === 'size' ? $('pane-size') : null),
  offline: retry => { const box = el('div', 'empty'), again = el('button', 'btn sm', '重试'); again.type = 'button'; again.onclick = () => { box.replaceWith(el('div', 'cb-loading cb-page')); retry(); }; box.append(el('span', '', '没连上，稍后再试'), ' ', again); return box; } });
function loadSize() { if (!$('pane-size').childElementCount) $('pane-size').append(el('div', 'cb-loading cb-page')); void size.render(); }
// 「规范」：这段对话的 Agent 读到的规范，按继承顺序一级一级列；每份折起来，点开看全文；搜的时候只留对得上的、自动展开
let rules = null, rulesState = 'wait';
const RULE_KIND = { agents: '规矩', template: '模板说明', skill: '做法' };
async function loadRules() {
  const j = await fetch(`/api/context/rules?id=${encodeURIComponent(id)}`).then(r => (r.ok ? r.json() : null)).catch(() => null);
  rules = Array.isArray(j?.rules) ? j.rules : rules;
  rulesState = j ? 'ok' : (rules ? 'ok' : 'fail');
  drawRules();
}
function drawRules() {
  const box = $('rules-list');
  if (rulesState === 'wait') { box.replaceChildren(el('div', 'cb-loading cb-page')); return; }
  if (rulesState === 'fail') { const f = el('div', 'empty', '没连上，稍后再试'); box.replaceChildren(f); return; }
  const q = $('rules-q').value.trim().toLowerCase();
  const shown = rules.filter(r => !q || r.text.toLowerCase().includes(q) || r.name.toLowerCase().includes(q));
  box.textContent = '';
  if (!shown.length) { box.append(el('div', 'empty', q ? '没有对上的规范' : '暂无')); return; }
  let level = null;
  for (const [i, r] of shown.entries()) {
    if (r.level !== level) { level = r.level; const h = el('h2', 'sec', r.level); if (!['总目录', '全部对话', '猫窝', '技能'].includes(r.level)) h.translate = false; box.append(h); }
    const kind = el('span', 'rule-kind', RULE_KIND[r.kind] || ''), name = mono(r.name, 'lv-name'), p = el('span', 'lv-path tail'), pb = document.createElement('bdi');
    pb.textContent = r.path; p.append(pb); p.translate = false; p.title = r.path;
    const body = el('div', 'lv-body'), m = el('div', 'md'); m.translate = false; m.innerHTML = md(r.text, fileImgUrl(r.dir || ''), { github: true }); syncShots(m); m.onclick = e => followLink(e, (href, a) => void openRel(dirOf(r.path), href, a)); body.append(m);
    const d = card(`rule:${r.path}:${r.kind}`, false, [kind, name, p], body, `rule-${i}`);
    if (q) d.open = true;
    box.append(d);
  }
}
$('rules-q').oninput = () => drawRules();
function drawScopePills() {
  const box = $('file-scopes');
  box.textContent = '';
  if (!fileScopes.length) return;
  if (!fileScopes.some(s => s.key === curScope)) {
    curScope = (fileScopes.find(s => s.exists) || fileScopes[0]).key;
    curPath = '';
  }
  for (const s of fileScopes) {
    const b = el('button', 'pill', s.name);
    b.type = 'button'; b.setAttribute('role', 'tab'); b.dataset.scope = s.key;
    b.setAttribute('aria-selected', String(s.key === curScope));
    b.title = s.path;
    b.onclick = () => { if (curScope === s.key && !curPath) return; curScope = s.key; curPath = ''; drawScopePills(); void loadFiles(); };
    box.append(b);
  }
}
function drawCrumbs(rootLabel, relPath) {
  const box = $('file-crumbs');
  box.textContent = '';
  const rootBtn = el('button', 'crumb', rootLabel || '/');
  rootBtn.type = 'button';
  rootBtn.onclick = () => { curPath = ''; void loadFiles(); };
  box.append(rootBtn);
  const segs = String(relPath || '').split('/').filter(Boolean);
  let acc = '';
  for (const seg of segs) {
    acc = acc ? `${acc}/${seg}` : seg;
    const target = acc;
    box.append(el('span', 'csep', '/'));
    const b = el('button', 'crumb', seg);
    b.type = 'button';
    b.onclick = () => { curPath = target; void loadFiles(); };
    box.append(b);
  }
}
let fileSeq = 0, filesShown = '';
// scopesState：wait 还没读完目录清单（转圈）、ok 读到了、fail 没读到（说没连上，不说「暂无文件」）
let scopesState = 'wait';
const filesFail = () => el('div', 'empty', '没连上，稍后再试');
async function loadFiles() {
  const seq = ++fileSeq;
  if (curScope) { catboxKeep.set('scope', curScope); catboxKeep.set('path', curPath); }
  const list = $('file-list');
  if (scopesState === 'wait') { $('file-crumbs').textContent = ''; list.replaceChildren(el('div', 'cb-loading cb-page')); filesShown = ''; return; }
  const sc = fileScopes.find(s => s.key === curScope);
  if (!sc) { $('file-crumbs').textContent = ''; list.replaceChildren(scopesState === 'fail' ? filesFail() : el('div', 'empty', '暂无文件')); filesShown = ''; return; }
  drawCrumbs(sc.path, curPath);
  if (!sc.exists) { list.replaceChildren(el('div', 'empty', '暂无文件')); filesShown = ''; return; }
  // 换了目录才转圈；同一目录收到事件重读时留着现在的，不闪
  const key = `${curScope}\n${curPath}`;
  if (key !== filesShown) list.replaceChildren(el('div', 'cb-loading cb-page'));
  const qs = new URLSearchParams({ id, scope: curScope, ...(curPath ? { path: curPath } : {}) });
  const r = await fetch(`/api/files?${qs}`, { cache: 'no-store' }).catch(() => null), j = r?.ok ? await r.json().catch(() => null) : null;
  if (seq !== fileSeq) return;
  if (r?.status === 404 && curPath) { curPath = ''; return loadFiles(); }   // 记着的目录没有了：回最上面
  if (!j || !Array.isArray(j.entries)) { list.replaceChildren(filesFail()); filesShown = ''; return; }
  filesShown = key;
  drawCrumbs(j.root || sc.path, j.path || '');
  if (!j.entries.length) { list.replaceChildren(el('div', 'empty', '空目录')); return; }
  list.textContent = '';
  for (const it of j.entries) {
    const row = el('button', 'frow');
    row.type = 'button';
    row.insertAdjacentHTML('beforeend', it.dir ? DIR_SVG : FILE_SVG);
    const nm = el('span', 'fname', it.name); nm.translate = false; nm.title = it.name;
    const meta = el('span', 'fmeta'); meta.translate = false;
    if (it.dir) meta.append(el('span', 'fchev', '›'));
    else meta.append(el('span', '', fmtSize(it.size)), el('span', '', fmtDate(it.at)));
    row.append(nm, meta);
    row.onclick = () => {
      if (it.dir) { curPath = it.rel; void loadFiles(); }
      else openFilePopup(it.name, it.abs, { code: true });
    };
    list.append(row);
  }
  if (j.more > 0) list.append(el('div', 'empty', `还有 ${j.more} 个没列出`));
}
for (const b of document.querySelectorAll('#subtabs button')) {
  b.onclick = () => {
    curTab = b.dataset.tab; catboxKeep.set('tab', curTab);
    syncSubtabs();
    if (curTab === 'files') { if (scopesState === 'fail') { scopesState = 'wait'; void load(); } drawScopePills(); void loadFiles(); }
    if (curTab === 'rules' && !rules) void loadRules();
    if (curTab === 'size') loadSize();
  };
}

let loading = false, loadAgain = false, loadedOnce = false, scopesSeq = 0;
async function load() {
  if (loading) { loadAgain = true; return; }
  loading = true;
  try {
    const wantLang = readmeLang || (window.catboxLang === 'en' ? 'en' : 'zh');
    const sSeq = ++scopesSeq;
    const scopesP = fetch(`/api/files/scopes?id=${encodeURIComponent(id)}`).then(r => (r.ok ? r.json() : null)).catch(() => null);
    const [c, k] = await Promise.all([
      fetch(`/api/context?id=${encodeURIComponent(id)}`).then(r => (r.ok ? r.json() : null)).catch(() => null),
      fetch(`/api/skills/about?id=${encodeURIComponent(id)}&lang=${wantLang}`).then(r => (r.ok ? r.json() : null)).catch(() => null),
    ]);
    // 没读到（服务出错、断了一下）：画过的留着；头一次就说没连上、能重试，不画成空对话
    if (!k || !c) {
      if (loadedOnce) return;
      scopesSeq++;
      const again = el('button', 'btn sm', '重试'); again.type = 'button';
      again.onclick = () => { $('head').replaceChildren(el('div', 'cb-loading cb-page')); void load(); };
      $('head').hidden = false; $('head').replaceChildren(el('p', 'empty', '没连上，稍后再试'), again);
      scopesState = 'fail';
      // 只剩没内容的小标题不留着；地址里指定了「规范」「文件」的照样切过去
      $('pane-about').classList.add('failed');
      syncSubtabs();
      void loadFiles();
      if (curTab === 'rules') void loadRules();
      return;
    }
    loadedOnce = true;
    $('pane-about').classList.remove('failed');
    levels = Array.isArray(c?.levels) ? c.levels : [];
    view = k && k.template ? k : EMPTY;
    syncSubtabs();
    drawHead(); drawReadme(); drawTabs(); drawSubs(); drawDesignDocs(); drawLevels();
    if (view.manage) void loadCompat();
    else { compatSeq++; compatState = 'idle'; drawCompat(); }
    void scopesP.then(fs => {
      if (sSeq !== scopesSeq) return;
      fileScopes = Array.isArray(fs?.scopes) ? fs.scopes : [];
      scopesState = fs ? 'ok' : 'fail';
      designDocs = Array.isArray(fs?.designDocs) ? fs.designDocs : [];
      drawDesignDocs();
      drawScopePills();
      if (curTab === 'files') void loadFiles();
    });
    if (rules || curTab === 'rules') void loadRules();
    if (openDoc) await showDoc(openDoc.level, openDoc.rel, openDoc.hash);
  } finally {
    loading = false;
    if (loadAgain) { loadAgain = false; void load(); }
  }
}
const onEvent = () => { void load(); if (curTab === 'size') loadSize(); };
if (curTab === 'size') { syncSubtabs(); loadSize(); }
if ('BroadcastChannel' in window && window.parent !== window) new BroadcastChannel('catbox-events').addEventListener('message', e => { if (['context', 'skills', 'chats'].includes(e.data?.topic)) onEvent(); });
else if (typeof EventSource !== 'undefined') { const es = new EventSource('/api/events'); es.addEventListener('context', onEvent); es.addEventListener('skills', onEvent); es.addEventListener('tree', onEvent); }
await load();
