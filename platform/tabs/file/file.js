import { fileImgUrl, md, resolveRel, toHeading } from '../context/md.js';

const $ = id => document.getElementById(id);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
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

const params = new URLSearchParams(location.search);
let curPath = params.get('path') || '';


function renderCode(text, ext, lines) {
  let shown = text;
  if (ext === '.json' && !lines) {
    try { shown = JSON.stringify(JSON.parse(text), null, 2); } catch { /* keep raw */ }
  }
  const wrap = el('div', 'codewrap'); wrap.translate = false;
  const table = el('table', 'codeview');
  const tbody = document.createElement('tbody');
  const rows = shown.split('\n');
  let firstHi = null;
  for (let i = 0; i < rows.length; i++) {
    const num = i + 1;
    const tr = document.createElement('tr');
    if (lines && num >= lines[0] && num <= lines[1]) {
      tr.className = 'hi';
      if (!firstHi) firstHi = tr;
    }
    tr.append(el('td', 'ln', String(num)), el('td', 'src', rows[i]));
    tbody.append(tr);
  }
  table.append(tbody);
  wrap.append(table);
  if (firstHi) requestAnimationFrame(() => firstHi.scrollIntoView({ block: 'center' }));
  return wrap;
}

// 网页只在系统浏览器里开（core/out-pages.mjs）：交给外壳；没有外壳时自己开新标签页
const IS_PAGE = p => /\.html?$/i.test(p.replace(/#.*$/, '')) && !/#L\d+(?:-L?\d+)?$/i.test(p);
function openOut(p, out = true) {
  if (window.parent !== window) window.parent.postMessage({ catbox: 'popup', out, title: p.split(/[\\/]/).pop(), url: `/raw/catbox/tabs/file/index.html?path=${encodeURIComponent(p)}` }, '*');
  else window.open(`/api/page/go?path=${encodeURIComponent(p)}`, '_blank', 'noopener');
}
$('out').onclick = () => openOut(curPath.replace(/#L\d+(?:-L?\d+)?$/i, ''));

async function openFile(filePath) {
  curPath = filePath;
  $('out').hidden = true;
  const cleanDisplay = filePath.replace(/#.*$/, '');
  $('path').textContent = cleanDisplay;
  $('path').title = cleanDisplay;
  const box = $('body');
  box.className = '';
  // 换文件：先转圈，不留着上一份或空白
  box.replaceChildren(el('div', 'cb-loading cb-page'));
  let res;
  try {
    res = await fetch(`/api/file/read?path=${encodeURIComponent(filePath)}`, { cache: 'no-store' });
  } catch {
    if (curPath !== filePath) return;
    box.replaceChildren(el('div', 'blank', '没连上，稍后再试'));
    return;
  }
  const j = await res.json().catch(() => null);
  if (curPath !== filePath) return;
  if (res.status === 404 || (j && j.exists === false)) {
    box.replaceChildren(el('div', 'blank', '找不到这个文件'));
    return;
  }
  if (res.status === 403) { box.replaceChildren(el('div', 'blank', '读不了这个文件：没有权限，或正被别的程序占着')); return; }
  // 没读到（连不上）不算「没有这个文件」
  if (!res.ok || !j) { box.replaceChildren(el('div', 'blank', '没连上，稍后再试')); return; }
  $('path').textContent = j.path;
  $('path').title = j.path;
  $('out').hidden = !/^\.html?$/.test(j.ext || '');
  if (j.kind === 'image') {
    const wrap = el('div', 'picwrap');
    const img = document.createElement('img');
    img.src = j.rawUrl; img.alt = j.name;
    img.onerror = () => { if (curPath === filePath) box.replaceChildren(el('div', 'blank', '这张图打不开')); };
    wrap.append(img);
    box.replaceChildren(wrap);
    return;
  }
  if (j.kind === 'pdf') {
    box.className = 'full';
    const wrap = el('div', 'pdfwrap');
    const f = document.createElement('iframe');
    f.src = j.rawUrl; f.title = j.name;
    wrap.append(f);
    box.replaceChildren(wrap);
    return;
  }
  if (j.kind === 'dir') { box.replaceChildren(el('div', 'blank', '这是一个文件夹，到「系统 › 文件」里看')); return; }
  if (j.kind === 'audio' || j.kind === 'video') {
    const wrap = el('div', 'picwrap'), m = document.createElement(j.kind);
    m.controls = true; m.preload = 'metadata'; m.playsInline = true; m.src = j.rawUrl;
    m.onerror = () => { if (curPath === filePath) box.replaceChildren(el('div', 'blank', '这个格式浏览器放不了')); };
    wrap.append(m); box.replaceChildren(wrap);
    return;
  }
  if (j.kind === 'binary') {
    box.replaceChildren(el('div', 'blank', '暂不支持预览此文件类型'));
    return;
  }
  const nodes = [];
  if (j.truncated) nodes.push(el('div', 'notice', '仅显示前 512 KB'));
  if (j.kind === 'markdown') {
    const m = el('div', 'md'); m.translate = false;
    m.innerHTML = md(j.text, fileImgUrl(j.dir || ''), { github: true });
    syncShots(m);
    for (const a of m.querySelectorAll('a[href]')) {
      const h = a.getAttribute('href') || '';
      if (/^(?:https?|mailto|tel):/i.test(h)) {
        if (/^tel:/i.test(h)) a.target = '_top';
        else { a.target = '_blank'; a.rel = 'noopener'; }
      } else if (h.startsWith('#')) {
        // 页内目录：滚到那个标题（标题的锚点带 md- 前缀）
        a.onclick = e => {
          e.preventDefault();
          toHeading(h.slice(1), m);
        };
      } else {
        a.onclick = e => {
          e.preventDefault();
          const next = resolveRel(j.dir || '', h);
          if (next && IS_PAGE(next)) openOut(next, false);   // 是不是对话目录里的由外壳判断
          else if (next) void openFile(next);
        };
      }
    }
    nodes.push(m);
  } else {
    box.className = 'full';
    nodes.push(renderCode(j.text, j.ext, j.lines));
  }
  box.replaceChildren(...nodes);
  const hashAt = filePath.lastIndexOf('#');
  if (j.kind === 'markdown' && hashAt >= 0 && !j.path.endsWith(filePath.slice(hashAt))) {
    toHeading(filePath.slice(hashAt + 1), box);
  }
}

let copied = 0;
$('copy').onclick = async () => {
  const txt = $('path').textContent || curPath;
  if (!txt) return;
  try {
    await navigator.clipboard.writeText(txt);
    const btn = $('copy');
    btn.dataset.was ??= btn.textContent;   // 连点时不把「已复制」当成原来的字
    btn.textContent = window.catboxT ? window.catboxT('已复制') : '已复制';
    clearTimeout(copied);
    copied = setTimeout(() => { btn.textContent = btn.dataset.was; }, 1200);
  } catch { /* ignore */ }
};

if (curPath) void openFile(curPath);
else $('body').replaceChildren(el('div', 'blank', '找不到这个文件'));
