// Markdown 渲染：「技能」页的文档和「关于」页（README）共用，用 marked（web/vendor/marked.umd.js，MIT；对话页也用这一份），按 GitHub 的写法（表格、任务列表、列表里缩进的代码块……）。
// 不放行原始 HTML（照字面显示）；img 把图片地址换成能打开的（相对项目目录的走 /raw）。链接带 data-href，页面自己决定怎么打开。
import '../../web/tables.js';
import '../../web/math.js';
import '../../web/vendor/marked-katex-extension.umd.js';
import '../../web/vendor/marked.umd.js';
const { Marked } = globalThis.marked;

export const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
function safeHtml(text) {
  const clean = String(text || '').replace(/<!--[\s\S]*?-->/g, '');
  if (!clean.trim()) return '';
  return clean.replace(/<[^>]*>|[^<]+|</g, part => {
    if (/^<br\s*\/?>$/i.test(part)) return '<br>';
    if (/^<\/?(?:sup|sub|kbd|del|s|mark)>$/i.test(part)) return part.toLowerCase();
    return esc(part);
  });
}
function balanceInlineTags(html) {
  const re = /<(\/?)(sup|sub|kbd|del|s|mark)>|<\/(?:p|td|th|li|blockquote|h[1-6]|div|tr|table|ul|ol|pre)>/gi;
  const matches = [...String(html || '').matchAll(re)];
  if (!matches.length) return html;
  const open = [], drop = new Set();
  let inlineIdx = 0;
  for (const m of matches) {
    const [, slash, tag] = m;
    if (!tag) {
      for (const [, idx] of open) drop.add(idx);
      open.length = 0;
      continue;
    }
    const i = inlineIdx++;
    if (!slash) { open.push([tag.toLowerCase(), i]); continue; }
    const low = tag.toLowerCase();
    let k = open.length - 1;
    while (k >= 0 && open[k][0] !== low) k--;
    if (k < 0) drop.add(i);
    else { for (let j = open.length - 1; j > k; j--) drop.add(open[j][1]); open.length = k; }
  }
  for (const [, idx] of open) drop.add(idx);
  if (!drop.size) return html;
  let idx = 0;
  return html.replace(/<\/?(?:sup|sub|kbd|del|s|mark)>/gi, m => (drop.has(idx++) ? esc(m) : m));
}
export const safeHref = h => {
  // 浏览器认网址时会去掉里面的 Tab、换行（java⇥script: 照样是 javascript:），判断前先照它的样子去掉
  const s = String(h || '').replace(/[\u0000-\u0020\u007f]+/g, c => (/^ +$/.test(c) ? c : '')).trim();
  if (!s) return '';
  if (/^[a-z][a-z0-9+.-]*:/i.test(s) && !/^(?:https?|mailto|tel|file):/i.test(s)) return '';
  return s;
};
function parseAttrs(raw) {
  const out = {};
  for (const m of String(raw || '').matchAll(/\b([a-zA-Z][a-zA-Z0-9-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
    out[m[1].toLowerCase()] = m[2] ?? m[3] ?? '';
  }
  return out;
}
function renderGithubHtml(text, img) {
  const s = String(text || '').trim();
  const h1 = s.match(/^<h1\b[^>]*>\s*<img\s+([^>]+?)\/?\s*>\s*([^<]+?)\s*<\/h1>$/i);
  if (h1) {
    const a = parseAttrs(h1[1]);
    const u = a.src ? safeHref(img(a.src)) : '';
    const w = /^\d{1,3}$/.test(a.width || '') ? Number(a.width) : 0;
    const logo = u ? `<img class="gh-logo" src="${esc(u)}" alt="${esc(a.alt || '')}"${w ? ` width="${w}"` : ''}>` : '';
    return `<h1 class="gh-title">${logo}<span>${esc(h1[2].trim())}</span></h1>\n`;
  }
  const pic = s.match(/^<picture\b[^>]*>([\s\S]*?)<\/picture>$/i);
  if (pic) {
    let darkSrc = '', lightSrc = '', alt = '';
    for (const m of pic[1].matchAll(/<source\s+([^>]+?)\/?\s*>/gi)) {
      const a = parseAttrs(m[1]);
      if (/prefers-color-scheme\s*:\s*dark/i.test(a.media || '') && a.srcset) darkSrc = a.srcset.trim().split(/\s+/)[0];
    }
    const imgM = pic[1].match(/<img\s+([^>]+?)\/?\s*>/i);
    if (imgM) {
      const a = parseAttrs(imgM[1]);
      lightSrc = a.src || '';
      alt = a.alt || '';
    }
    const lightUrl = lightSrc ? safeHref(img(lightSrc)) : '';
    const darkUrl = darkSrc ? safeHref(img(darkSrc)) : '';
    if (lightUrl) {
      return `<figure class="gh-pic"><img class="gh-shot" src="${esc(lightUrl)}" data-light="${esc(lightUrl)}"${darkUrl ? ` data-dark="${esc(darkUrl)}"` : ''} alt="${esc(alt)}" loading="lazy"></figure>\n`;
    }
  }
  return safeHtml(text);
}
// 标题的锚点照 GitHub 的算法（小写、去标点、空格换 -，重名的后面加 -1、-2），README 里的目录链接 [安装](#安装) 才点得到；
// id 前面加 md-，不跟页面自己的元素撞
export const slug = text => String(text).trim().toLowerCase().replace(/[^\p{L}\p{M}\p{N}\p{Pc} -]/gu, '').replace(/ /g, '-');
const plainText = html => html.replace(/<[^>]*>/g, '').replace(/&(amp|lt|gt|quot|#39);/g, (_, e) => ({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" }[e]));
const make = (img = src => src, { github = false } = {}) => { const used = new Map(); return new Marked({
  gfm: true,
  extensions: globalThis.catboxMath.extensions,   // 公式
  renderer: {
    table(t) { return globalThis.catboxTables.html(this, t); },
    heading({ tokens, depth }) {
      const inner = this.parser.parseInline(tokens);
      if (!github) return `<h${depth}>${inner}</h${depth}>\n`;
      const base = slug(plainText(inner)), n = used.get(base) || 0;
      used.set(base, n + 1);
      return `<h${depth} id="md-${esc(n ? `${base}-${n}` : base)}">${inner}</h${depth}>\n`;
    },
    html({ text }) { return github ? renderGithubHtml(text, img) : safeHtml(text); },
    image({ href, title, text }) {
      const u = safeHref(img(href));
      return u ? `<img src="${esc(u)}" alt="${esc(text)}"${title ? ` title="${esc(title)}"` : ''} loading="lazy">` : esc(text || '');
    },
    link({ href, title, tokens }) {
      const label = this.parser.parseInline(tokens);
      const u = safeHref(href);
      return u ? `<a href="${esc(u)}" data-href="${esc(u)}"${title ? ` title="${esc(title)}"` : ''}>${label}</a>` : label;
    },
  },
}); };
const plain = make();
export const md = (src, img, opts) => balanceInlineTags((img || opts?.github ? make(img || (x => x), opts) : plain).parse(String(src || '')));
export const inline = src => balanceInlineTags(plain.parseInline(String(src || '')));
export function splitFragment(href) {
  const cut = href.indexOf('#');
  return cut < 0 ? [href, ''] : [href.slice(0, cut), href.slice(cut + 1)];
}

// 文档里点了链接：网址、邮件、电话开新窗口（外壳和安卓 App 接过去交给系统），页内目录滚到那个标题；别的（指着本机文件的）交给 open(地址, 链接)
export function followLink(e, open) {
  const a = e.target.closest?.('a[data-href]'), href = a?.dataset.href || '';
  if (!a) return;
  e.preventDefault();
  if (/^(?:https?|mailto|tel):/i.test(href)) { window.open(href, '_blank', 'noopener'); return; }
  if (href.startsWith('#')) { toHeading(href.slice(1), e.currentTarget); return; }
  open?.(href, a);
}
export function toHeading(hash, root = document) {
  let h = hash; try { h = decodeURIComponent(hash); } catch { /* 原样 */ }
  const find = id => {
    if (root && root !== document && root.querySelectorAll) {
      for (const el of root.querySelectorAll('[id]')) if (el.id === id) return el;
    }
    return document.getElementById(id);
  };
  (find(`md-${h}`) || find(`md-${slug(h)}`))?.scrollIntoView({ block: 'start' });
}

const OUTSIDE_URL = /^(?:[a-z][a-z0-9+.-]*:|\/|#)/i;
export const fileImgUrl = baseDir => src => {
  const s = String(src || '');
  if (!s || OUTSIDE_URL.test(s) || !baseDir) return s;
  const abs = resolveRel(baseDir, s);
  return abs ? `/api/file/read?raw=1&path=${encodeURIComponent(abs)}` : s;
};

// Markdown 里的链接、图片地址 → 本机绝对路径（相对的照这份文件所在的目录算）
export function resolveRel(baseDir, href) {
  if (!href) return '';
  if (/^file:\/\//i.test(href)) {
    const clean = href.replace(/^file:\/\//i, '').replace(/^\/([a-zA-Z]:\/)/, '$1');
    try { return decodeURIComponent(clean); } catch { return clean; }
  }
  if (href.startsWith('/') || /^[a-zA-Z]:[\\/]/.test(href)) return href;
  // Markdown 里的相对路径常是编码过的（空格、中文）：先解开再拼，解不开的照原样
  let [rel, hash] = splitFragment(href);
  try { rel = decodeURIComponent(rel); } catch { /* 原样 */ }
  const normBase = String(baseDir || '').replace(/\\/g, '/');
  const winDrive = /^([a-zA-Z]:)\/?(.*)$/.exec(normBase);
  const prefix = winDrive ? `${winDrive[1]}/` : '/';
  const parts = (winDrive ? winDrive[2] : normBase).split('/').filter(Boolean);
  for (const seg of rel.replace(/\\/g, '/').split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') parts.pop();
    else parts.push(seg);
  }
  return prefix + parts.join('/') + (hash ? `#${hash}` : '');
}
