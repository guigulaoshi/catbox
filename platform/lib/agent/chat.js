// 对话页：把这一条的 Agent 对话画出来，说的话、选的选项送回去。对话在终端服务里跑（platform/agent/host.mjs），这一页只是窗口。
const params = new URLSearchParams(location.search), q = `?id=${encodeURIComponent(params.get('id') ?? '')}`;
// 嵌入 CatBox 外壳时（?mux=1）复用外壳唯一 /api/events 长连接，不再各自新开 EventSource；独立打开时照旧直连
let useMux = params.get('mux') === '1' && window.parent !== window;
let muxActive = null;
// 手机：窄的，或者触屏又很矮（手机横过来）
const isNarrowTop = () => { let w = window; try { if (window.top?.innerWidth) w = window.top; } catch { /* 跨域用自己 */ } return w.innerWidth <= 820 || (w.matchMedia?.('(pointer: coarse)').matches && w.innerHeight <= 500); };
// 回车是发送还是换行：设置里选的，没选过的触屏换行、电脑发送（web/enter.js）
const enterSends = () => window.catboxEnter?.sends() ?? !isMobileUa;
const isMobileUa = /Android|iPhone|iPod|Mobile/i.test(navigator.userAgent);
let phone = params.get('phone') === '1' || isMobileUa || isNarrowTop();
const syncPhone = () => {
  phone = params.get('phone') === '1' || isMobileUa || isNarrowTop();
  document.documentElement.toggleAttribute('data-phone', phone);
  // 手机/竖屏下会按 visualViewport.height 锁 body 高度避让软键盘；切回宽屏桌面/iPad 横屏时必须清掉残留内联高度，否则输入框会被顶出视口
  if (document.body && !phone) document.body.style.height = '';
  // 键盘上那个键跟着写成换行或发送
  document.getElementById('text')?.setAttribute('enterkeyhint', enterSends() ? 'send' : 'enter');
};
syncPhone();
try { window.top?.addEventListener('resize', syncPhone); } catch { /* 跨域忽略 */ }
const initTone = params.get('tone');
document.documentElement.dataset.mode = initTone === 'light' || initTone === 'dark' ? initTone : (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark');
// 平台换了皮肤：重新拿一次 /theme.css
const reTheme = () => { const l = document.getElementById('theme'); if (l) l.href = `/theme.css?t=${Date.now()}`; };
if ('BroadcastChannel' in window) new BroadcastChannel('catbox-theme').onmessage = reTheme;
// 外壳说现在是深是浅（跟随系统时系统变了、别的设备换了皮肤）：原地换，不用重开对话页
// 同源时外壳先改好 data-mode 再调 catboxTone，这里照样重拿一次 /theme.css（换的可能是皮肤本身）；跨源只收得到消息
window.catboxTone = t => { if (t !== 'dark' && t !== 'light') return; document.documentElement.dataset.mode = t; reTheme(); };
window.addEventListener('message', e => { if (e.source === window.parent && e.data?.catbox === 'tone' && document.documentElement.dataset.mode !== e.data.tone) window.catboxTone(e.data.tone); });
// 地址都写相对的：电脑上这一页在终端服务的根下面，手机上在局域网入口的 /term/ 下面
const post = (path, body, type = 'application/json', headers = {}, more = {}) => fetch(path + q, { method: 'POST', body: typeof body === 'string' || body instanceof Blob ? body : JSON.stringify(body || {}), headers: { 'Content-Type': type, 'X-Catbox': '1', ...headers }, ...more });
let clientLogCount = 0;
const reportClient = (kind, detail) => {
  if (params.get('hidden') === '1' || ++clientLogCount > 5) return;   // 无痕对话不报
  try {
    const text = typeof detail === 'string' ? detail : JSON.stringify(detail);
    void fetch('/api/dev/client-log', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' }, body: JSON.stringify({ kind, detail: text }), keepalive: true }).catch(() => {});
  } catch { /* 忽略 */ }
};
window.addEventListener('error', e => reportClient('chat-error', `${params.get('id') || ''} ${e.message || ''} ${e.filename || ''}:${e.lineno || 0}`));
window.addEventListener('unhandledrejection', e => reportClient('chat-reject', `${params.get('id') || ''} ${String(e.reason?.stack || e.reason || '').slice(0, 500)}`));
const $ = id => document.getElementById(id);
// 这个项目里能用的技能（外壳经 postMessage 给，打「/」时列；画用户消息里的技能标签也用）
let slashSkills = [];
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

// —— Agent 回复的 Markdown：用 marked（/raw/catbox/web/vendor/marked.umd.js，和「技能」「关于」同一份），按 GitHub 的写法；原始 HTML 照字面 ——
// 对话里特别的几处：代码块套 codebox、引用块套 quotebox（都带复制）；标题一律 h3；本机图片（file:// 或绝对路径，写成图片或链接都算）经 api/agent/image 显示；
// file:// 和本机绝对路径的链接显示成文件名；整段是网址的行内代码可点；裸网址遇到中文标点、全角字符就断开；
// 编号项底下紧跟着不缩进的「- 」项当成它的子项（Agent 常这么写选项）
const esc = s => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const URL_RE = /https?:\/\/[^\s<>"'`\u3000-\u303F\uFF00-\uFFEF]+/g;
function trimUrl(raw) {
  let u = raw, tail = '';
  while (u.length > 8) {
    const last = u.slice(-1);
    if (/[.,;:!?]/.test(last)) { tail = last + tail; u = u.slice(0, -1); continue; }
    if (last === ')' && (u.match(/\(/g)?.length || 0) < (u.match(/\)/g)?.length || 0)) { tail = last + tail; u = u.slice(0, -1); continue; }
    if (last === ']' && (u.match(/\[/g)?.length || 0) < (u.match(/\]/g)?.length || 0)) { tail = last + tail; u = u.slice(0, -1); continue; }
    break;
  }
  return [u, tail];
}
// 本机绝对路径：Mac / Linux 的 /…，Windows 的 C:\… 或 C:/…（前面可以带 file://）
const ABS_PATH = String.raw`(?:file:\/\/\/?)?(?:\/|[A-Za-z]:[\\/])`;
const LOCAL_PIC = new RegExp(`^${ABS_PATH}[^\\n]+?\\.(?:png|jpe?g|webp|gif)$`, 'i');
const isLocal = href => new RegExp(`^${ABS_PATH}`).test(href);
// file:///C:/… 去掉 file:// 后是 /C:/…，Windows 上要的是 C:/…
const localPath = s => s.replace(/^file:\/\//i, '').replace(/^\/([A-Za-z]:[\\/])/, '$1');
// 本机路径里有空格（截屏文件名、「xx (2).png」）：Markdown 的链接地址里不能有空格，包上 <> 才认得，图和文件链接才出得来
const PATH_PART = String.raw`(?:[^()<>\n]|\((?:[^()<>\n]|\([^()<>\n]*\))*\))`;   // 括号里再套一层也认
const LINE_AT = String.raw`(?:(?::\d+){1,2}|#L\d+(?:-L?\d+)?)?`;   // 路径后面跟的行号
const SPACED_PATH = new RegExp(`(!?\\[[^\\]\\n]*\\]\\()(${ABS_PATH}${PATH_PART}*?\\.[A-Za-z0-9]{1,8}${LINE_AT})\\)`, 'g');
// 相对路径里有空格的（素材 一/脚本.py:3）同样包上；带引号的是链接标题，不碰
const SPACED_REL = new RegExp(`(!?\\[[^\\]\\n]*\\]\\()((?![A-Za-z][\\w+.-]*:|[/#<"'])[^()<>\\n"]*?\\.[A-Za-z0-9]{1,8}${LINE_AT})\\)`, 'g');
const decodePath = s => { try { return decodeURIComponent(s); } catch { return s; } };
// 同一个地址的图在同一页里浏览器只取一次：同名文件被盖成新的也照样给旧图。所以带上这条消息的时间，后说的消息重新取
let picAt = 0;
const picStamp = src => (/^api\/agent\/image\?/.test(src) ? `${src.replace(/&t=\d+/, '')}&t=${Date.now()}` : src);
const picHtml = (at, alt) => {
  const local = localPath(at);
  // file URL 已经编码过。先还原文件名，再编码成接口的查询参数。
  const file = /^file:\/\//i.test(at) ? decodePath(local) : local;
  return `<img class="pic" src="api/agent/image${q}&path=${encodeURIComponent(file)}${picAt ? `&t=${picAt}` : ''}" alt="${esc(alt || '')}" loading="lazy">`;
};
// 干的活那一行灰字（服务给的「跑命令 …」「看 文件名」）：前面的动作按界面语言换，后面是命令、文件名这些内容，不翻
const STEP_VERB = { 跑命令: 'Run', 看: 'Read', 读文件: 'Read', 改: 'Edit', 改文件: 'Edit', 写: 'Write', 写文件: 'Write', 找: 'Find', 搜文件: 'Find', 读网页: 'Fetch', 搜: 'Search', 搜内容: 'Search', 上网查: 'Search', 派子任务: 'Subagent', '派子 Agent': 'Subagent', 用技能: 'Skill' };
function stepLabel(node, text) {
  if (window.catboxStep) return window.catboxStep(node, text, { fallbackT: true });
  const m = /^(跑命令|读文件|改文件|写文件|搜文件|搜内容|上网查|读网页|派子任务|派子 Agent|用技能|看|改|写|找|搜) ([\s\S]*)$/.exec(text);
  const what = Object.assign(document.createElement('span'), { textContent: m ? m[2] : text, translate: false });
  if (m) node.append(window.catboxLang === 'en' ? STEP_VERB[m[1]] : m[1], ' ');
  else if (window.catboxT) what.textContent = window.catboxT(text);   // 整句是平台写的（「要更多权限」）
  node.append(what);
  return node;
}
const fileHtml = (href, label) => { const tip = decodePath(localPath(href)); return `<a class="filelink" href="#file" data-file="${esc(tip)}" title="${esc(tip)}">${label}</a>`; };
// 相对路径（./报告.md、素材/脚本.py:12）：相对对话自己的目录；点的时候才接成整条，画的时候左栏清单可能还没到
const SITE = /^(?:www\.|[\w-]+(?:\.[\w-]+)*\.(?:com|org|net|io|dev|ai|app|cn|edu|gov|me|co)(?:[/?#:]|$))/i;
const isRelFile = href => !/^(?:[a-z][\w+.-]*:|[/\\#?])/i.test(href.replace(/:\d+(?::\d+)?$/, '')) && !SITE.test(href) && (/^\.{1,2}[\\/]/.test(href) || /\.[a-z0-9]{1,8}(?:(?::\d+){1,2}|#L\d+(?:-L?\d+)?)?$/i.test(href));
const relHtml = (href, label) => { const tip = decodePath(href); return `<a class="filelink" href="#file" data-rel="${esc(tip)}" title="${esc(tip)}">${label}</a>`; };
// Windows 路径里的反斜杠：Markdown 把 \. \_ 当转义吃掉一个，得从原文取。盘符开头的一定是；相对的先照原文留着，点的时候看这台电脑是不是 Windows 再定
function rawPath(raw, href) {
  const at = String(raw || '').lastIndexOf('](');
  if (at < 0 || !raw.includes('\\', at)) return href;
  let u = raw.slice(at + 2).replace(/\)\s*$/, '').trim();
  u = u[0] === '<' ? u.slice(1).replace(/>.*$/, '') : u.replace(/\s+["'].*$/, '');
  return /^(?:file:\/\/\/?)?[A-Za-z]:\\/.test(u) || isRelFile(u) ? u : href;
}
function fullPath(rel) {
  let dir = '';
  try { dir = window.top.catboxDirOf?.(params.get('id') || '') || ''; } catch { /* 单独打开的 */ }
  if (!dir) return '';
  if (!/^[A-Za-z]:|^[\\/]{2}/.test(dir)) rel = rel.replace(/\\(?=[_.\-*()[\]#+!~&])/g, '');   // 不是 Windows：那个反斜杠是 Markdown 转义
  const out = dir.replace(/[\\/]+$/, '').split(/[\\/]/);
  for (const p of rel.split(/[\\/]/)) { if (p === '..') out.pop(); else if (p && p !== '.') out.push(p); }
  return out.join('/');
}
const linkHtml = (u, label) => `<a href="${esc(u)}" target="_blank" rel="noreferrer">${label}</a>`;
// —— 反馈问题的卡片：Agent 在回复末尾附的 catbox-issue 代码块（title / problem / fixed / log）。没写完整、认不出的照代码块显示 ——
function parseIssue(text) {
  const out = {};
  let key = '';
  for (const line of String(text || '').split('\n')) {
    const m = /^(title|problem|fixed|log)[ \t]*[:：][ \t]?(.*)$/.exec(line);
    if (m && !(m[1] in out)) { key = m[1]; out[key] = m[2]; }
    else if (key) out[key] += `\n${line}`;
    else if (line.trim()) return null;
  }
  for (const k of Object.keys(out)) out[k] = out[k].replace(/^\s*\|?[ \t]*\n|\s+$/g, '').trim();
  return out.title && out.problem ? out : null;
}
const ISSUE_BLOCK = /(^|\n)[ \t]*(`{3,}|~{3,})catbox-issue[ \t]*\n([\s\S]*?)\n[ \t]*\2[`~]*[ \t]*(?=\n|$)/g;
// 复制整条回复、认快捷回复时不带这一块
const dropIssue = text => String(text || '').replace(ISSUE_BLOCK, (all, lead, fence, inner) => (parseIssue(inner) ? lead : all)).trimEnd();
function issueHtml(it) {
  return `<div class="issuecard" data-issue="${esc(JSON.stringify(it))}"><div class="issuetext"><span class="issuelabel" translate="yes">猫窝的问题</span><span class="issuetitle">${esc(it.title.replace(/\s+/g, ' '))}</span></div><button type="button" class="issuego" translate="yes">提交问题</button></div>`;
}
function wireIssue(box) {
  box.querySelector('.issuego').onclick = () => {
    const more = encodeURIComponent(JSON.stringify({ ...JSON.parse(box.dataset.issue), chat: params.get('id') || '' }));
    openPopupPage(window.catboxT ? window.catboxT('反馈问题') : '反馈问题', `/raw/catbox/tabs/feedback/index.html#${more}`);
  };
}
function safeHtml(text) {
  const clean = String(text || '').replace(/<!--[\s\S]*?-->/g, '');
  if (!clean.trim()) return '';
  return clean.replace(/<[^>]*>|[^<]+|</g, part => {
    if (/^<br\s*\/?>$/i.test(part)) return '<br>';
    if (/^<\/?(?:sup|sub|kbd|del|s|mark)>$/i.test(part)) return part.toLowerCase();
    return esc(part);
  });
}
// 未成对闭合的 sup/sub/kbd/del/s/mark 转回字面，防止一个没关的 <s> 把整段甚至整页都划掉；跨块级闭合边界（</p>、</td> 等）自动清栈防交叉嵌套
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
const mdr = window.marked ? new window.marked.Marked({
  gfm: true, breaks: true,
  extensions: window.catboxMath?.extensions || [],   // 公式；math.js 没载入就照字面
  renderer: {
    // 原始 HTML 默认照字面；仅放行无属性 <br> 与常见无属性内联排版标签（sup/sub/kbd/del/s/mark），HTML 注释（<!-- -->）跟 GitHub 一样不显示
    html({ text }) { return safeHtml(text); },
    table(t) { return window.catboxTables ? window.catboxTables.html(this, t) : false; },   // tables.js 没载入：退回默认画法，不让整页空白
    heading({ tokens }) { return `<h3>${this.parser.parseInline(tokens)}</h3>`; },
    code({ text, lang, raw }) {
      const issue = lang === 'catbox-issue' && /\n[ \t]*(?:`{3,}|~{3,})[ \t]*$/.test(String(raw).trimEnd()) ? parseIssue(text) : null;
      const plain = `<div class="codebox"><pre><code>${esc(text)}</code></pre></div>`;
      return issue ? issueHtml(issue) : lang === 'catbox-issue' ? `<div class="issueraw">${plain}</div>` : plain;
    },
    // 引用块多半是写给别人的话：套 quotebox 带复制，复制的是去掉「> 」的原文
    blockquote({ tokens, raw }) { return `<div class="quotebox" data-copy="${esc(raw.replace(/^ {0,3}> ?/gm, '').trim())}"><blockquote>${this.parser.parse(tokens)}</blockquote></div>`; },
    codespan({ text }) {
      const t = text.trim();
      if (/^https?:\/\/\S+$/.test(t)) { const [u, tail] = trimUrl(t); if (!tail) return `<a class="codelink" href="${esc(u)}" target="_blank" rel="noreferrer"><code>${esc(u)}</code></a>`; }
      // 代码格式里写的本机图片绝对路径：照样显示成图
      if (LOCAL_PIC.test(t)) return picHtml(t, '');
      return `<code>${esc(text)}</code>`;
    },
    image({ href: href0, raw, text }) {
      const href = rawPath(raw, href0);
      if (LOCAL_PIC.test(href)) return picHtml(href, text);
      return /^https?:\/\//i.test(href) ? linkHtml(href, esc(text || href)) : esc(text || '');
    },
    link({ href: href0, raw, tokens }) {
      const href = rawPath(raw, href0);
      if (/^\[/.test(raw) && LOCAL_PIC.test(href)) return picHtml(href, raw.slice(1, raw.indexOf('](')));
      const label = this.parser.parseInline(tokens);
      if (/^file:\/\//i.test(href) || isLocal(href)) return fileHtml(href, label);
      if (/^mailto:[^\s@]+@[^\s@?]+(?:\?[^\s]*)?$/i.test(href)) return `<a href="${esc(href)}" target="_top">${label}</a>`;
      if (/^tel:\+?[\d().\s-]{3,}$/i.test(decodePath(href)) && decodePath(href).replace(/\D/g, '').length >= 3) return `<a class="tel" href="tel:${decodePath(href).replace(/[^+\d]/g, '')}" target="_top">${label}</a>`;
      if (/^\[/.test(raw) && isRelFile(href)) return relHtml(href, label);
      if (!/^https?:\/\//i.test(href) && !/^www\./i.test(raw)) return label;
      if (/^[[<]/.test(raw)) return linkHtml(href, label);
      // 裸网址：遇到中文标点、全角字符就断开，网址末尾的标点留在外面
      const cut = /[\u3000-\u303F\uFF00-\uFFEF]/.exec(raw), rest = cut ? raw.slice(cut.index) : '';
      const [u, tail] = trimUrl(cut ? raw.slice(0, cut.index) : raw);
      return linkHtml(/^www\./i.test(u) ? `http://${u}` : u, esc(u)) + esc(tail + rest);
    },
  },
}) : null;
// 编号项底下紧跟着、不缩进的「- 」项：缩进到编号项里面
// 脚注（[^id] 和底下的「[^id]: 内容」）：marked 不认，内容会整段不见；只换文里真有定义的编号，用临时占位符防 marked 认成引用链接，渲染后再还原成 [id]，不引入反斜杠，代码里的不动
// 非代码块、非行内代码里的 HTML 注释提前剥掉，免得行首注释把整行拖成 HTML Block 导致行内 Markdown 语法和脚注失效
// 代码块的边：开头几个 ` 或 ~，要同一种、不少于开头那么多、后面没别的字才算收尾。回现在在哪个代码块里（'' = 不在）
const FENCE = /^\s*(`{3,}|~{3,})(.*)$/;
const fenceAfter = (open, l) => { const m = FENCE.exec(l); if (!m) return open; if (!open) return m[1][0] === '`' && m[2].includes('`') ? '' : m[1]; return m[1][0] === open[0] && m[1].length >= open.length && !m[2].trim() ? '' : open; };
const NOTE_DEF = /^\[\^([^\]\s]+)\]:[ \t]?/;
function scanOutsideCode(str, onPlain, stripHtmlComments = false) {
  let out = '', plainStart = 0, i = 0;
  const flush = end => { if (end > plainStart) out += onPlain(str.slice(plainStart, end)); };
  while (i < str.length) {
    if (str[i] === '`') {
      let n = 1;
      while (str[i + n] === '`') n++;
      let j = i + n, close = -1;
      while (j < str.length) {
        if (str[j] === '\n' && str[j + 1] === '\n') break;
        if (str[j] === '`') {
          let m = 1;
          while (str[j + m] === '`') m++;
          if (m === n) { close = j + m; break; }
          j += m;
          continue;
        }
        j++;
      }
      if (close > 0) {
        flush(i);
        out += str.slice(i, close);
        i = plainStart = close;
        continue;
      }
      i += n;
      continue;
    }
    if (stripHtmlComments && str.startsWith('<!--', i)) {
      const end = str.indexOf('-->', i + 4);
      if (end >= 0) {
        flush(i);
        i = plainStart = end + 3;
        continue;
      }
    }
    i++;
  }
  flush(str.length);
  return out;
}
function pickMark(text) {
  let ph = '\uE000';
  while (text.includes(ph)) ph += '\uE001';
  return ph;
}
function prepareMarkdown(text) {
  const src = String(text || '').replace(/\r\n?/g, '\n');
  const segs = [];
  let fence = '', buf = [], inCode = false;
  for (const l of src.split('\n')) {
    const was = fence;
    fence = fenceAfter(fence, l);
    const code = !!(was || fence);
    if (code !== inCode) {
      if (buf.length) segs.push({ code: inCode, text: buf.join('\n') });
      buf = [];
      inCode = code;
    }
    buf.push(l);
  }
  if (buf.length) segs.push({ code: inCode, text: buf.join('\n') });
  for (const s of segs) if (!s.code) s.text = scanOutsideCode(s.text, x => x, true);
  const ids = new Set();
  for (const s of segs) {
    if (s.code) continue;
    for (const l of s.text.split('\n')) {
      const m = NOTE_DEF.exec(l);
      if (m) ids.add(m[1]);
    }
  }
  const ph = ids.size ? pickMark(src) : '';
  const subNotes = str => str.replace(/\[\^([^\]\s]+)\]/g, (all, id) => (ids.has(id) ? `${ph}[${id}${ph}]` : all));
  let pad = '';
  const body = segs.map(s => {
    if (s.code) { pad = ''; return s.text; }
    let chunk = s.text;
    if (ph) {
      chunk = chunk.split('\n').map(l => l.replace(NOTE_DEF, (all, id) => (ids.has(id) ? `${ph}[${id}${ph}] ` : all))).join('\n');
      chunk = scanOutsideCode(chunk, subNotes);
    }
    return chunk.split('\n').map(l => {
      for (const re of [SPACED_PATH, SPACED_REL]) l = l.replace(re, (all, open, href) => /\s/.test(href) ? `${open}<${href}>)` : all);
      const ol = /^\d+[.)]\s+/.exec(l);
      if (ol) { pad = ' '.repeat(ol[0].length); return l; }
      if (pad && /^[-*]\s+/.test(l)) return pad + l;
      if (!/^\s+\S/.test(l)) pad = '';
      return l;
    }).join('\n');
  }).join('\n');
  return { body, ph };
}
const md = text => {
  if (!mdr) return `<p>${esc(String(text || '')).replace(/\n/g, '<br>')}</p>`;
  const { body, ph } = prepareMarkdown(text);
  const html = balanceInlineTags(mdr.parse(body));
  return ph ? html.split(`${ph}[`).join('[').split(`${ph}]`).join(']') : html;
};

// —— 复制按钮与纯文本超链接 ——
async function copyText(str, btn, label = '复制') {
  const value = String(str ?? '');
  let ok = false;
  try {
    if (navigator.clipboard?.writeText) { await navigator.clipboard.writeText(value); ok = true; }
  } catch {}
  if (!ok) {
    const ta = document.createElement('textarea');
    ta.value = value;
    ta.style.cssText = 'position:fixed;top:-9999px;left:-9999px;opacity:0';
    document.body.append(ta);
    ta.select();
    try { ok = document.execCommand('copy'); } catch {}
    ta.remove();
  }
  if (ok && btn) {
    const T = s => (window.catboxT ? window.catboxT(s) : s);
    btn.dataset.copied = '1';
    btn.setAttribute('aria-label', T('已复制'));
    btn.title = T('已复制');
    clearTimeout(btn._t);
    btn._t = setTimeout(() => {
      delete btn.dataset.copied;
      btn.setAttribute('aria-label', T(label));
      btn.title = T(label);
    }, 1500);
  }
}
function copyBtn(getText, cls = 'copybtn', label = '复制') {
  const T = s => (window.catboxT ? window.catboxT(s) : s);
  const b = el('button', cls);
  b.type = 'button'; b.setAttribute('translate', 'yes');   // 放在不翻的回答里也是界面上的钮，提示照翻
  b.setAttribute('aria-label', T(label));
  b.title = T(label);
  b.onclick = e => { e.preventDefault(); e.stopPropagation(); void copyText(typeof getText === 'function' ? getText() : getText, b, label); };
  return b;
}
// —— 电话号码：点了直接拨 ——
// 认：+国家码开头的；北美 (905) 555-0138、905-555-0141、1-800-…（区号和局号都以 2–9 开头，要有分隔）；国内手机号（能连着写）、带区号短横的固话、400 / 800；
//     别国国内写法，0 开头、按那几种固定的分段：日本 03-1234-5678、0120-123-456，英国 020 7946 0958，法国 01 42 68 53 00，澳洲 (02) 5550 1234，韩国、台湾 02-…
// 不认：没分隔的一串数字（除国内手机号）、夹在别的数字、字母、网址、小数里的；前面紧挨着写明是订单号、单号、确认号、版本的（+ 开头的不管）
// phones:begin（test/chat-phones.test.mjs 照这两个记号取这一段）
const PHONE_RE = /(?<![\w+/.:=#@%$¥€-]|[\d)][ \t])(?:\+\d{1,3}(?:[ .-]?\(\d{1,4}\)|[ .-]?\d{1,4})(?:[ .-]?\d{2,4}){1,4}|(?:1[ .-]?)?\([2-9]\d{2}\) ?[2-9]\d{2}[ .-]\d{4}|(?:1[ .-])?[2-9]\d{2}([ .-])[2-9]\d{2}\1\d{4}|1[3-9]\d(?:\d{8}|([ -])\d{4}\2\d{4})|(?:0\d{2,3}-|\(0\d{2,3}\) ?)(?:\d{7,8}|\d{3,4}[ -]\d{4})|[48]00-(?:\d{3}-\d{4}|\d{4}-\d{3}|\d{7})|\(0[1-9]\) ?\d{4}[ -]\d{4}|0[1-9](?:([ -])\d{4}\3\d{4}|\d([ -])\d{3,4}\4\d{4}|\d\d([ -])\d{3}\5\d{3,4}|\d\d-\d\d-\d{4}|\d{3}-\d-\d{4}|\d{3} \d{3} ?\d{3}|(?: \d\d){4})|02-\d{3}-\d{4})(?![\w%/@]|[.:-]\d|[ \t]\d)/g;
// 0 开头、形状像电话的别的东西：月份加年份（05 2026 1234、05-2026-0001；东京 03、台北和首尔 02 用短横连的除外）、一个接一个数下去的两位数（01 02 03 04 05）
const NOT_LOCAL = /^(?:0[1-9] (?:19|20)\d\d |0[14-9]-(?:19|20)\d\d-)/;
const counting = s => /^\d\d(?: \d\d){4}$/.test(s) && s.split(' ').every((n, i, l) => !i || n - l[i - 1] === 1);
const NOT_PHONE = /(?:订单|单号|编号|运单|快递|确认|票号|会员|账号|卡号|流水|版本|端口|\b(?:order|booking|ref(?:erence)?|confirmation|tracking|ticket|invoice|account|member|version|port|id|no|pnr))\s*(?:号码?|码|#|no\.?|number|id|code)?\s*[.:：#是为]*\s*$/i;
function phonesIn(s) {
  const out = [];
  for (const m of String(s || '').matchAll(PHONE_RE)) {
    const digits = m[0].replace(/\D/g, ''), intl = m[0][0] === '+';
    if (digits.length > 15 || (intl && digits.length < 8)) continue;
    if (NOT_LOCAL.test(m[0]) || counting(m[0])) continue;
    if (!intl && NOT_PHONE.test(s.slice(Math.max(0, m.index - 30), m.index))) continue;
    out.push({ at: m.index, text: m[0], tel: (intl ? '+' : '') + digits });
  }
  return out;
}
const MAIL_RE = /(?<![\w.+/:@-])[\w.+-]+@(?:[a-z0-9-]+\.)+[a-z]{2,}(?![\w@/:-])/gi;
const mailsIn = s => [...String(s || '').matchAll(MAIL_RE)].map(m => ({ at: m.index, text: m[0], href: `mailto:${m[0]}` }));
// phones:end
// 画好的一块里，普通文字中的号码、邮箱换成链接；链接、代码、按钮里的不动。
// 顶层打开（_top）：旧版安卓 App 只接顶层的外部链接，框里直接打开会把对话页换成报错页；拨号不会真的换掉页面
function linkActions(root) {
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, { acceptNode: n => (n.parentElement.closest('a, code, pre, button, textarea, .math') || !/\d{2}|@/.test(n.data) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT) });
  const nodes = [];
  while (walk.nextNode()) nodes.push(walk.currentNode);
  for (const n of nodes) {
    const mails = mailsIn(n.data), hits = [...mails, ...phonesIn(n.data).filter(p => !mails.some(m => p.at < m.at + m.text.length && m.at < p.at + p.text.length))].sort((a, b) => a.at - b.at);
    if (!hits.length) continue;
    const parts = [];
    let pos = 0;
    for (const h of hits) {
      const a = el('a', 'tel', h.text);
      a.href = h.href || `tel:${h.tel}`; a.target = '_top'; a.translate = false;
      parts.push(n.data.slice(pos, h.at), a);
      pos = h.at + h.text.length;
    }
    n.replaceWith(...parts, n.data.slice(pos));
  }
}
function attachLinkCopy(root) {
  for (const a of root.querySelectorAll('a[href]')) {
    if (a.classList.contains('filelink') || a.nextElementSibling?.classList?.contains('linkcopy')) continue;
    const raw = a.getAttribute('href') || '';
    if (!/^https?:\/\//i.test(raw)) continue;
    a.after(copyBtn(() => raw, 'copybtn linkcopy', '复制链接'));
  }
}
// 每条消息的时间：今天只写几点几分，今年的带月/日，更早的带年
const pad2 = n => String(n).padStart(2, '0');
function whenOf(at) {
  const d = new Date(Number(at) || 0);
  if (!+d) return '';
  const now = new Date(), hm = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  if (d.toDateString() === now.toDateString()) return hm;
  const md = `${d.getMonth() + 1}/${d.getDate()}`;
  return d.getFullYear() === now.getFullYear() ? `${md} ${hm}` : `${d.getFullYear()}/${md} ${hm}`;
}
// 消息下面那一行：时间一直在，复制按钮悬停才出
function msgActs(at, getText) {
  const acts = el('div', 'msgacts'), w = whenOf(at);
  const t = w ? Object.assign(el('time', 'when', w), { translate: false, dateTime: new Date(Number(at)).toISOString() }) : null;
  const c = getText ? copyBtn(getText) : null;
  acts.append(...[t, c].filter(Boolean));
  return acts.childNodes.length ? acts : null;
}
function appendLinkedText(target, text) {
  const s = String(text || '');
  let pos = 0;
  URL_RE.lastIndex = 0;
  for (let m; (m = URL_RE.exec(s));) {
    if (m.index > pos) target.append(document.createTextNode(s.slice(pos, m.index)));
    const [u, tail] = trimUrl(m[0]);
    const a = el('a', '', u);
    a.href = u; a.target = '_blank'; a.rel = 'noreferrer';
    target.append(a, copyBtn(() => u, 'copybtn linkcopy', '复制链接'));
    if (tail) target.append(document.createTextNode(tail));
    pos = m.index + m[0].length;
  }
  if (pos < s.length) target.append(document.createTextNode(s.slice(pos)));
}

// —— 画条目 ——
const log = $('log');
const pendBox = document.createElement('div'); pendBox.className = 'pending';   // 刚发出去还没推回来的几句（见 addPending）
const pends = [];   // { text, at, row, ok }
let items = [], phase = 'idle', attached = [], skillPick = '';
// 刚发出去的一小会儿里，画进来的（自己那条、Agent 开头的回话）一律跟到底，免得往上翻着时发了看不见
let pinUntil = 0;
let atEnd = true, lastTop = 0;
function scrollBottom() {
  log.scrollTop = log.scrollHeight;
  lastTop = log.scrollTop;
  atEnd = true;
}
const nearBottom = () => Date.now() < pinUntil || log.scrollHeight - log.scrollTop - log.clientHeight < 80;
// 自己说的话里贴的图、PDF、文件写成「（贴了一张图/一个 PDF/一个文件：路径）」（见 submit）：画回缩略图或文件卡片，话里不再露路径
const PASTED = /（贴了(一张图|一个 PDF|一个文件)：([^）\n]+)）/g;
// 卡片上显示的名字：路径最后一段（Windows 路径是反斜杠），去掉存的时候加的「时间-随机码-」前缀，看得出是自己传的哪个
const shownName = file => { const last = String(file || '').split(/[\\/]/).pop() || String(file || ''); return origNames.get(last) || last.replace(/^\d{8}-\d{6}-[0-9a-f]{4}-/, '') || last; };
// 存盘时改过名的（空格、括号换掉了）：存盘名 → 原名，消息里带的和这一页刚传的都记在这
const origNames = new Map();
const keepOrig = (file, name) => { const last = String(file || '').split(/[\\/]/).pop(); if (last && name) origNames.set(last, String(name)); };
const fileBadge = name => { const ext = String(name || '').split('.').pop(); return ext && ext !== name && ext.length <= 5 ? ext.toUpperCase() : 'FILE'; };
// 用户消息打头的 /技能名（Codex 是 $技能名）：画成一枚技能标签
const SKILL_HEAD = /^([/$])([A-Za-z][\w.:-]*)(?:[ \t]+|\n|$)/;
function skillHead(said) {
  const m = SKILL_HEAD.exec(said);
  if (!m) return null;
  const known = slashSkills.some(x => x.name === m[2]);
  return known || (m[1] === '/' && /^[a-z][a-z0-9.:-]*$/.test(m[2])) ? { name: m[2], rest: said.slice(m[0].length).trim() } : null;
}
// 定时任务发进来的那条是给 Agent 的内部指令：气泡只写「定时任务：名字」，点开才看全文。照开头认（core/schedules.mjs 的 said），老记录、从 Agent 自己记录里恢复的都一样
const SCHEDULED = /^(?:【定时任务「([^\n]+?)」\d{1,2}月\d{1,2}日 \d{1,2}:\d\d】|\[Scheduled task "([^\n]+?)" \d{1,2}\/\d{1,2} \d{1,2}:\d\d\])/;
// 别的由平台替用户发进来的，一样收着，只写是什么事：在设置里点了的（core/dev.mjs 的更改设置、core/connections.mjs 的导入登录）、执行待办（core/dev.mjs）、合并文稿（core/sync.mjs）、出错自动排查（core/alerts.mjs，标题就是那行结论）。
// 中英文各一种开头，发的那边跟着界面语言写
const CLICKED = /^(?:【(更改设置|导入登录)】用户(?:在「[^」\n]+」)?点了「([^」\n]+)」|\[(Change settings|Import sign-in)\] The user clicked "([^"\n]+)")/;
const RUN_TODOS = /^(?:【执行待办（共 (\d+) 项）】|\[Run to-dos \((\d+)\)\])/;
const MERGING = /^(?:【平台 · 合并文稿】「([^\n]+?)」（|\[CatBox · Merge drafts\] "([^\n]+?)" \()/;
const TROUBLE = /^(?:(?:（「[^\n]+」那段对话打不开，发到这里）|\(The chat "[^\n]+" could not be opened, so this was sent here\))\n)?⚠️ ?(?:【([^\n]+?)】|\[([^\n]+?)\])/;
// 平台替它说的「接着做」（go-on.mjs 的那几句）：[开头的样子, 为什么]
const GO_ON = [
  [/^(?:对话服务已经按你刚才的命令重启好了，|The chat service has restarted as you asked; |CatBox 刚才重启了，你挂在后台的|CatBox just restarted\. These background items of yours )/, '重启好了'],
  [/^(?:额度应该恢复了，接着刚才|Usage should be available again\. Continue )/, '额度恢复了'],
  [/^(?:试一下额度恢复了没有：|Checking whether usage is available again\. )/, '试试额度恢复了没有'],
  [/^(?:已换成 [^\n]+，接着刚才没做完的事继续做。$|Switched to [^\n]+\. Continue the unfinished work\.$|[^\n]+额度用完了，换成 [^\n]+ 接着做刚才没做完的事。$|[^\n]+ ran out of usage, so this chat moved to )/, '换了模型'],
  [/^(?:后台任务已完成，结果已送达，|The background task has finished and its result has been delivered\.)/, '后台任务做完了'],
  [/^(?:接着做。$|Continue the work that was interrupted\.$)/, '刚才被打断了'],
];
// 是平台替人发的就回 { head, name }，不是回 null。by：那条记着是谁发的；「接着做。」用户自己也会打，记着是平台发的才算
function sentFor(raw, by = '') {
  const t = String(raw || '').trim();
  let m = SCHEDULED.exec(t);
  if (m) return { head: '定时任务：', name: m[1] || m[2] };
  if ((m = CLICKED.exec(t))) { const what = m[2] || m[4]; return { head: m[1] === '更改设置' || m[3] === 'Change settings' ? '更改设置：' : '导入登录：', name: what.split(' › ').at(-2) || what, word: true }; }
  if ((m = RUN_TODOS.exec(t))) return { head: '执行待办：', name: `${m[1] || m[2]} 项`, word: true };
  if ((m = MERGING.exec(t))) return { head: '合并文稿：', name: m[1] || m[2] };
  if ((m = TROUBLE.exec(t))) return { head: '出错排查：', name: m[1] || m[2] };
  const on = GO_ON.find(([re]) => re.test(t));
  if (on && (t !== '接着做。' || by === 'platform')) return { head: '接着做：', name: on[1], word: true };
  return null;
}
function schedView(row, it, { name, head, word = false }) {
  const text = String(it.text || '').trim(), box = el('div', 'sent'), b = el('details', 'bubble sched'), sum = el('summary'), who = el('span', 'schedname', name), full = el('div', 'schedfull');
  who.translate = false; full.translate = false;
  if (word) who.translate = true;
  sum.append(el('span', '', head), who);
  appendLinkedText(full, text); linkActions(full);
  b.append(sum, full); box.append(b);
  const acts = msgActs(it.at, () => text);
  if (acts) box.append(acts);
  row.append(box);
}
// 跨对话协作消息与回复（core/relay.mjs）：只改前端展示层，保留核心正文并隐藏给 Agent 看的固定系统提示语
const RELAY_HEAD = /^【跨对话(消息|回复) #([0-9a-zA-Z_-]+) 来自「([^」\n]+)」(?:（id:\s*([^）\n]+)）)?】(?:（第 (\d+) 跳）)?(?:\r?\n|$)/;
const RELAY_SYS_REQ = '对方通过 CatBox 跨对话接口发来协作请求：请直接按要求处理并给出清晰答复，不要反复追问确认；完成后第一行写一句话结论。';
const RELAY_SYS_REP = '（这是此前跨对话派发任务的回传结果；除非用户另行要求，无需再反向回复对方）';
function parseRelay(raw) {
  const text = String(raw || '').replace(/\r\n?/g, '\n').trim();
  const m = RELAY_HEAD.exec(text);
  if (!m) return null;
  const kind = m[1] === '回复' ? 'reply' : 'request';
  const tag = m[2], from = m[3], fromId = m[4] || '', hop = m[5] ? Number(m[5]) : 0;
  let rest = text.slice(m[0].length);
  const sysLine = kind === 'reply' ? RELAY_SYS_REP : RELAY_SYS_REQ;
  if (rest.startsWith(sysLine)) rest = rest.slice(sysLine.length);
  const body = rest.replace(/^\n+/, '');
  return { kind, tag, from, fromId, hop, body, raw: text };
}
function relayView(row, it, relay) {
  row.classList.add('relay', `relay-${relay.kind}`);
  const box = el('div', 'sent relay-wrap');
  const card = el('div', 'relay-card');
  const head = el('div', 'relay-head');
  const badge = el('span', 'relay-badge', relay.kind === 'reply' ? '跨对话回复' : '跨对话协作');
  const sender = el('span', 'relay-src');
  const name = el('b', 'relay-name', relay.fromId === 'catbox' && relay.from === '猫窝' && document.documentElement.lang === 'en' ? 'CatBox' : relay.from);   // 跟左栏一个叫法
  name.translate = false;
  sender.append(el('span', '', '来自'), name);
  head.append(badge, sender);
  card.append(head);
  if (relay.body) {
    const body = el('div', 'relay-body');
    body.translate = false;
    appendLinkedText(body, relay.body); linkActions(body);
    card.append(body);
  }
  box.append(card);
  const acts = msgActs(it.at, () => relay.body || relay.raw);
  if (acts) box.append(acts);
  row.append(box);
}
// 用户在模板页面上自己提交的（剪辑页的批注，core/relay.mjs 的 page）：跟自己打的一样显示，写一句从哪页来；给 Agent 的说明收着
const FROM_PAGE = /^【用户在「([^」\n]+)」页提交】(?:（第 \d+ 跳）)?\n/;
function pageView(row, it, m) {
  const [said, ...rest] = String(it.text).trim().slice(m[0].length).split('\n\n【给 Agent 的说明】\n'), note = rest.join('\n\n【给 Agent 的说明】\n');
  const box = el('div', 'sent'), b = el('div', 'bubble frompage'), src = el('div', 'page-src'), body = el('div', 'page-said');
  src.append(el('span', '', '来自'), ' ', el('span', '', m[1]));
  body.translate = false;
  appendLinkedText(body, said); linkActions(body);
  b.append(src, body);
  if (note) {
    const more = el('details', 'sched page-note'), sum = el('summary'), full = el('div', 'schedfull');
    sum.append(el('span', '', '给 Agent 的说明')); full.translate = false;
    appendLinkedText(full, note); linkActions(full);
    more.append(sum, full); b.append(more);
  }
  box.append(b);
  const acts = msgActs(it.at, () => said);
  if (acts) box.append(acts);
  row.append(box);
}
function meView(row, it) {
  const page = FROM_PAGE.exec(String(it.text || '').trim());
  if (page) return pageView(row, it, page);
  const auto = sentFor(it.text, it.by);
  if (auto) return schedView(row, it, auto);
  const relay = parseRelay(it.text);
  if (relay) return relayView(row, it, relay);
  const text = String(it.text || ''), got = [...text.matchAll(PASTED)];
  for (const [file, name] of Object.entries(it.names || {})) keepOrig(file, name);
  const whole = text.replace(PASTED, '').trim(), head = skillHead(whole), said = head ? head.rest : whole, box = el('div', 'sent');
  // 技能标签和正文排在同一行（标签打头）；只有标签没有字时单独一枚
  if (head && !said) box.append(skillTag(head.name));
  if (got.length) {
    const thumbs = el('div', 'thumbs');
    for (const [, kind, file] of got) {
      const name = shownName(file);
      const t = el('div', kind === '一张图' ? 'thumb' : 'thumb doc'); t.title = name; t.translate = false;
      if (kind === '一张图') t.append(Object.assign(el('img'), { src: `api/agent/image${q}&path=${encodeURIComponent(file)}&small=1${picAt ? `&t=${picAt}` : ''}`, alt: '', loading: 'lazy' }));
      else { t.dataset.file = file; t.style.cursor = 'pointer'; t.append(el('span', 'badge', kind === '一个 PDF' ? 'PDF' : fileBadge(name)), el('span', 'fname', name)); }
      thumbs.append(t);
    }
    box.append(thumbs);
  }
  if (said || (!got.length && !head)) {
    const b = el('div', 'bubble');
    b.translate = false;
    if (head) b.append(skillTag(head.name));
    appendLinkedText(b, said); linkActions(b);
    if (it.pics) b.append(Object.assign(el('span', '', ` 〔图 ${it.pics} 张〕`), { translate: true }));
    box.append(b);
  }
  const acts = msgActs(it.at, whole || text ? () => whole || text : null);
  if (acts) box.append(acts);
  row.append(box);
}
function view(it) {
  picAt = Math.floor(Number(it.at)) || 0;
  const row = el('div', `row ${it.k}`);
  if (it.k === 'me') { meView(row, it); if (it.queued || it.unsent) (row.querySelector('.sent') || row).append(el('small', 'waits', it.unsent ? (it.broke === 'error' ? '服务断了，这句没送到' : '停下了，这句没送到') : '排着，这一轮完了再做')); sawSent(it); }
  else if (it.k === 'ai') {
    const body = el('div', 'aibody');
    body.innerHTML = md(it.text);
    body.translate = false;
    for (const box of body.querySelectorAll('.codebox')) {
      box.append(copyBtn(() => box.querySelector('code')?.textContent || ''));
    }
    for (const box of body.querySelectorAll('.quotebox')) box.append(copyBtn(() => box.dataset.copy || ''));
    for (const box of body.querySelectorAll('.issuecard')) wireIssue(box);
    linkActions(body); attachLinkCopy(body);
    row.append(body);
    const acts = msgActs(it.at, String(it.text || '').trim() ? () => dropIssue(it.text) : null);
    if (acts) row.append(acts);
  }
  // 这一轮给右栏加了一页（session.mjs 的 tellPages）：点了切到右栏那一页
  else if (it.k === 'note' && it.page) {
    const b = el('button', 'pagelink', String(it.page)); b.type = 'button'; b.translate = false;
    b.onclick = () => window.parent.postMessage({ catbox: 'go', id: TALK, tab: String(it.page) }, '*');
    row.append(el('span', '', '新页面：'), b);
  }
  else if (it.k === 'note') {
    const raw = String(it.text ?? '');
    const text = window.catboxT ? window.catboxT(raw) : raw;
    let last = 0;
    for (const m of text.matchAll(/[：/\\]/g)) {
      const end = m.index + m[0].length;
      row.append(document.createTextNode(text.slice(last, end)), document.createElement('wbr'));
      last = end;
    }
    if (last < text.length) row.append(document.createTextNode(text.slice(last)));
    if (/登录过期|重新登录|还没登录/.test(raw)) {
      const ag = /claude/i.test(raw) ? 'claude' : /codex/i.test(raw) ? 'codex' : (tune?.agent || '');
      if ((ag === 'claude' || ag === 'codex') && authNeededBy[ag] !== false) row.append(loginBtn(ag, /还没登录/.test(raw) ? '去登录' : '重新登录'));
    }
  }
  else if (it.k === 'tools') {
    const box = el('details'), sum = el('summary');
    sum.append(stepLabel(el('span'), it.list.at(-1) || ''), ...(it.n > 1 ? [el('b', '', `等 ${it.n} 步`)] : []));
    const ol = el('ol'); for (const t of it.list) ol.append(stepLabel(el('li'), t));
    box.append(sum, ol); row.append(box);
  } else if (it.k === 'ask') askView(it, row);
  return row;
}
// 追踪输入法拼字态：监听 compositionstart/end/blur，拦截选字回车误提交（兼容 Safari keyCode 229）
function imeGuard(input) {
  let active = false;
  input.addEventListener('compositionstart', () => { active = true; });
  input.addEventListener('compositionend', () => { active = false; });
  input.addEventListener('blur', () => { active = false; });
  return e => active || !!e?.isComposing || e?.keyCode === 229;
}
// 提问卡片上选了还没发的
const askPicked = new Map();
function askView(it, row) {
  if (it.done || !it.id) {
    row.classList.add('closed');
    const how = it.skipped ? '没回答' : it.verdict === 'allowed' ? '已允许' : it.verdict === 'denied' ? '已拒绝' : '已回答';
    if (it.kind === 'permission' || it.kind === 'other') {
      if (it.title) stepLabel(row, it.title);
      else row.append(el('span', '', '要权限'));
      row.append(' · ', el('span', '', how));
    } else if (it.kind === 'plan') {
      row.textContent = `批计划 · ${it.verdict === 'allowed' ? '已批准' : it.verdict === 'denied' ? '没批准' : how}`;
    } else {
      const qt = el('span', '', (it.questions || []).map(x => x.q).join(' / '));
      qt.translate = false;
      row.append(qt, ' · ', el('span', '', how));
    }
    return;
  }
  // 提问工具的选择题：和回复下面的快捷选项一个样子——题目一行，选项是芯片（推荐的描边），后面一个「其他」框可以自己写
  if (it.kind === 'question') {
    row.classList.add('qask');
    const REC = /\s*[（(]\s*(?:推荐|recommended)\s*[)）]\s*/i;
    // 选了一半的按提问编号记着：整页重画（换技能清单、翻历史）时照原样放回
    if (!askPicked.has(it.id)) askPicked.set(it.id, { picks: it.questions.map(() => new Set()), own: it.questions.map(() => '') });
    const { picks, own } = askPicked.get(it.id);
    const one = it.questions.length === 1 && !it.questions[0].multi;
    const answerOf = n => [...picks[n], ...(own[n].trim() ? [own[n].trim()] : [])];
    const go = el('button', 'qchip qsend', '发送'); go.type = 'button';
    const syncGo = () => { go.disabled = !it.questions.every((_, n) => answerOf(n).length); };
    go.onclick = () => { if (!go.disabled) answer(it, { answers: it.questions.map((_, n) => answerOf(n)) }, go); };
    for (const [n, qq] of it.questions.entries()) {
      const box = el('div', 'q');
      const t = el('div', 'qtitle', qq.header ? `${qq.header}：${qq.q}` : qq.q); t.translate = false;
      box.append(t);
      const opts = el('div', 'qgroup');
      for (const o of qq.options) {
        const b = el('button', `qchip${REC.test(o.label) ? ' rec' : ''}`, o.label.replace(REC, '').trim());
        b.type = 'button'; b.translate = false; b.setAttribute('aria-pressed', String(picks[n].has(o.label)));
        if (o.desc) b.title = o.desc;
        b.onclick = () => {
          if (one) return answer(it, { answers: [[o.label]] }, b);
          if (!qq.multi) { picks[n].clear(); own[n] = ''; input.value = ''; }
          if (picks[n].has(o.label)) picks[n].delete(o.label); else picks[n].add(o.label);
          b.setAttribute('aria-pressed', String(picks[n].has(o.label)));
          if (!qq.multi) for (const x of opts.querySelectorAll('.qchip')) if (x !== b) x.setAttribute('aria-pressed', 'false');
          syncGo();
        };
        opts.append(b);
      }
      const input = el('input', 'qown'); input.type = 'text'; input.placeholder = window.catboxT ? window.catboxT('其他') : '其他'; input.translate = false; input.value = own[n];
      input.oninput = () => {
        own[n] = input.value;
        if (!qq.multi && input.value.trim()) { picks[n].clear(); for (const x of opts.querySelectorAll('.qchip')) x.setAttribute('aria-pressed', 'false'); }
        syncGo();
      };
      const picking = imeGuard(input);
      input.onkeydown = e => {
        if (e.key !== 'Enter' || picking(e) || !input.value.trim()) return;
        e.preventDefault();
        if (one) answer(it, { answers: [[input.value.trim()]] }, input); else go.click();
      };
      opts.append(input);
      box.append(opts);
      // 选项的说明（Agent 给的）列在芯片下面，手机上没有悬停也看得到
      const descs = qq.options.filter(o => o.desc);
      if (descs.length) {
        const d = el('div', 'qdesc'); d.translate = false;
        for (const o of descs) { const li = el('div'); li.append(el('b', '', o.label.replace(REC, '').trim()), ` ${o.desc}`); d.append(li); }
        box.append(d);
      }
      row.append(box);
    }
    if (!one) { syncGo(); row.append(go); }
    return;
  }
  const h = el('h4');
  if (it.title) stepLabel(h, it.title);
  else h.textContent = '要权限';
  row.append(h);
  // 计划是 Markdown：照回复那样排版；权限卡片里是命令原文，照字面
  if (it.text && it.kind === 'plan') {
    const body = el('div', 'ai asktext'); body.innerHTML = md(it.text); body.translate = false;
    row.append(body);
  } else if (it.text) {
    const pre = el('pre', '', it.text);
    pre.translate = false;
    row.append(pre);
  }
  const opts = el('div', 'opts');
  for (const [n, o] of (it.options || []).entries()) { const b = el('button', `opt${n === 0 ? ' main' : ''}`, o.label); b.type = 'button'; b.onclick = () => answer(it, { option: o.id }, b); opts.append(b); }
  row.append(opts);
}
// 点了还没回音的提问：{ 提问编号: { at: 点的是卡片上第几个, ok: 电脑收下了没有 } }。点的那个当场选中、带转圈，整张卡片先不能再点；中途重画照样，推回来「已回答」才换掉
const answering = new Map();
const askCtrls = node => [...node.querySelectorAll('button, input')];
function markAnswering(node, id) {
  if (!answering.has(id)) return;
  const all = askCtrls(node);
  for (const b of all) b.disabled = true;
  const hit = all[answering.get(id).at];
  if (!hit || node.querySelector('.spin')) return;
  if (hit.tagName === 'BUTTON') { hit.classList.add('answering'); hit.prepend(el('span', 'spin cb-loading inline')); } else hit.after(el('span', 'spin cb-loading inline'));
}
async function answer(it, reply, hit) {
  if (answering.has(it.id)) return;
  const card = () => log.querySelector(`[data-ask="${CSS.escape(it.id)}"]`);
  const mine = { at: card() ? askCtrls(card()).indexOf(hit) : -1, ok: false };
  answering.set(it.id, mine);
  if (card()) markAnswering(card(), it.id);
  const r = await post('api/agent/answer', { ask: it.id, reply }).catch(() => null);
  if (r?.ok) { mine.ok = true; askPicked.delete(it.id); return; }
  answering.delete(it.id);
  // 别的设备抢先答了：卡片已经是「已回答」，不说没发出去
  if (r?.status === 409 && items.some(x => x?.k === 'ask' && x.id === it.id && x.done && !x.skipped)) return;
  const node = card();
  if (node) {
    for (const b of askCtrls(node)) { b.disabled = false; b.classList.remove('answering'); }
    for (const s of node.querySelectorAll('.spin')) s.remove();
  }
  alert('没能发出去，请再试一次');
}
// 智能快捷回复：最后一条 AI 回复明确在问时才出可点的芯片，没有就不强行显示。回 [{ title, key, options: [{ label, send, rec }] }]：
// 编号列表每条自带「A」还是「B」的，是几道题（一题一行，逐行点选后一起发）；编号列表本身是几个选项的，是一道没标题的题（点了直接发）
const cutLabel = (t, n = 26) => (t.length > n ? `${t.slice(0, n - 1)}…` : t);
function titleOf(s) {
  let src = s, bold = /\*\*([^*]{1,40})\*\*/.exec(src);
  if (bold && !/\S/.test(src.slice(0, bold.index)) && /^[A-Ea-e1-9]$/.test(bold[1].replace(/[.、:：)）]+$/, '').trim())) {
    const rest = src.slice(bold.index + bold[0].length).replace(/^[：:.、)）\s]+/, '');
    if (rest) { src = rest; bold = /\*\*([^*]{1,40})\*\*/.exec(src); }
  }
  let t = (bold ? bold[1] : src.replace(/\*\*/g, '').split(/：|(?<!\d):(?!\d)/)[0]).trim();
  t = t.replace(/^(?:`([^`]+)`|"([^"]+)"|'([^']+)'|「([^」]+)」|『([^』]+)』|【([^】]+)】|\[([^\]]+)\])$/, (_, ...gs) => gs.find(Boolean) || t);
  t = t.replace(/[：:，,。.;；？?]+$/, '').trim();
  return cutLabel(t);
}
// 一题里给的几个选项：按「还是 / 或者」切成整段，去掉引号；推荐的（选项后写「（推荐）」「（我推荐）」「（推荐，理由）」或「(Recommended)」、或我推荐前者 / 后者 / 「A」 / 选项本身）标出来
const REC_MARK = /[（(]\s*(?:(?:我)?(?:更|比较)?推荐(?:这个|这条|这项|它)?|recommended)(?:\s*[，,：:—-][^）)\n]{1,24})?\s*[)）]/i;
// 提问行/收尾行里按编号推荐（如「你选哪个？（推荐 1，最省事）」「Which one? (Recommend 2)」）：仅精确匹配已提取选项的 key
const tailRecKey = (text, keys) => {
  if (!text || !keys?.size) return '';
  const m = /(?:推荐\s*(?:选\s*)?(?:第\s*)?(?:方案|选项)?\s*([A-Za-z0-9])|recommend(?:ed)?(?:\s*[:：])?\s*(?:option\s*)?([A-Za-z0-9]))(?![A-Za-z0-9])/i.exec(text);
  const k = (m?.[1] || m?.[2] || '').toUpperCase();
  return k && keys.has(k) ? k : '';
};
// 引号、括号、代码里的是引用或补充说明：判定前把里面的字盖掉（长度不变，位置对得上原文）
const QUOTED = /「[^「」]*」|『[^『』]*』|“[^“”]*”|"[^"\n]*"|`[^`\n]*`|[（(][^（()）]*[)）]|【[^】]*】/g;
const masked = s => s.replace(QUOTED, m => m[0] + '·'.repeat(Math.max(0, m.length - 2)) + m.slice(-1));
// 一行里问的每一句：从上一个句号、分号、冒号或问号之后到这个问号；引号、括号里的问号不算
function asksOf(s) {
  const m = masked(s), out = [];
  let st = 0;
  for (let i = 0; i < m.length; i++) {
    const c = m[i], nx = m[i + 1] || '';
    if (c === '？' || c === '?') {
      const t = s.slice(st, i), lead = t.length - t.trimStart().length;
      out.push({ end: i, t: t.trim(), m: m.slice(st + lead, i).trim() });
      st = i + 1;
    } else if (/[。！!：\n]/.test(c) || (/[；;]/.test(c) && !/^\s*(?:还是|或者)/.test(m.slice(i + 1))) || (c === ':' && !/\d/.test(nx)) || (c === '.' && /\s/.test(nx))) st = i + 1;
  }
  return out;
}
// 问的是「选哪个」（得明说），还是「行不行」；开放题（问哪里、什么、怎么）两样都不是
const PICK = /选哪|要哪一?[个种条套版]|哪一?[个种条套块件批步版]|哪种|哪一步|哪套|你选(?!的|了|过|定)|选一项|选一|挑一|二选一|三选一|选一下|回复?个?(?:数字|编号|序号)|(?:你|请你)?定一下|(?:决定|定好)(?:用|选|走)|(?:方案|选项)\s*[A-E1-5]\s*还是\s*(?:方案|选项)\s*[A-E1-5]|which|choose|prefer|pick/i;
const YESNO = /(?:满意|可以)不[？?]|可以吗|好吗|行吗|对吗|对不对|确认吗|继续吗|吗[？?]|要.*吗|是否|能不能|现在.*吗|[按照]这个|要我|需要.*吗|行不行|要不要|可不可以|好不好|没问题.*[吗了]?[？?]|do you want|want to|would you like|shall i|should\b.*[？?]|^(?:use|merge|send|delete|run|start|proceed|push|publish|create|deploy|commit|tag|install|update)\b.*[？?]|(?:can|could) you confirm|please confirm|ok to proceed/i;
const OPEN = /哪|什么|怎么|如何|多少|为何|\b(?:which|what|how|where|when|who|why)\b/i;
// 这一问是不是只问行不行：不是开放题、不带「还是 / 或者」、问法像确认
const isYesNo = q => !FACT.test(q.m) && !TELL_ME.test(q.m) && !OPEN.test(q.m) && !/还是|或者|\bor\b(?!\s+not)/i.test(q.m) && YESNO.test(`${q.m}?`);
// 问「对不对」的回「对 / 不对」，问「行不行」的回「可以 / 先不要」
const RIGHT = /(?:对不对|对吗|是不是|是吗)[？?]?$/;
const ynOptions = q => (RIGHT.test(q) ? ['对', '不对'] : ['可以', '先不要']).map(t => ({ label: t, send: t }));
// 问用户做过什么、是什么情况的（「是你自己改的吗」），答不了「可以」：不出按钮
const FACT = /是你.{0,20}的吗$|你(?:已经|刚才|之前|当时).{0,24}(?:了|过)吗$|^(?:那么?|现在|所以)?[你您](?!.*(?:可以|行吗|好吗|对吗|同意|要|想|希望|需要|愿意|觉得|满意|定稿)).{0,40}吗$|^(?!.*(?:要|可以|能|帮)).{0,30}(?:开通|收到|装好|登录|登上|试过|见过)(?:了|过)?吗$|^还?有.{0,10}(?:问题|别的|其他|其它|补充).{0,6}吗$|^(?:看着|听着|觉得)?(?:眼熟|熟悉|像|记得|还有印象|有印象)吗$/;
// 请用户补资料的（「方便补充一下全称吗」「能发我一张截图吗」）：要的是内容，答「可以」没用，不出按钮
const TELL_ME = /^(?!.*(?:要我|需要我|让我|帮你|替你)).{0,8}(?:方便|能不能|能否|能|可以|麻烦|请)[^，,]{0,6}(?:补充|提供|描述|告诉我|贴|说(?:一下|说|清楚)|发(?:给)?我|截(?:个|张)?图)/;
// 自问自答：题目问的是事情本身（为什么、到底能不能用、说明什么），没问用户要什么；下面没编号、没标推荐的几条是答案，不是选项。
// 几条都短得像回话（能 / 不能）的还是在问人
const SELF_Q = /为什么|为何|为啥|凭什么|怎么会|(?:出|慢|卡|错|差)在哪|原因是啥|怎么(?:修|做到|发生|坏)的|差了?多少|效果(?:怎么样|如何)|什么情况$|^why\b(?! not|n't| don't)|能不能|能否|会不会|是不是|是否|有没有|行不行|可不可以|靠不?靠谱|管不管用|有多|(?:说明|意味着|代表|发生)了?什么|是什么|怎么回事|吗$/i;
// 问原因的开头：说到你我也还是自己在答
const WHY = /^(?:所以|那么?|但是?|可是?|到底|究竟)?\s*(?:为什么|为何|为啥|怎么会|why\b(?! not|n't| don't))/i;
const ASKS_YOU = /你|您|我|要不要|需要|想要|还是|或者|要.{0,12}吗$/;
const isSelfAnswered = (raw, options) => {
  const q = asksOf(raw.replace(/\*\*/g, '')).at(-1);
  return !!q && SELF_Q.test(q.m) && (WHY.test(q.m) || !ASKS_YOU.test(q.m)) && !PICK.test(q.m) && !options.some(o => o.rec) && options.some(o => o.send.length > 8);
};
// Agent 跟自己说的下一步，不是在问用户
const SELF_TALK = /^(?:next(?: scenario)?\s*[:,]|while (?:that|waiting)\b|meanwhile\b|small check\b)|next scenario/i;
const LEAD = /^[\s，,、]*(?:另外|那么|那|接下来|下一步|然后|比如)?\s*(?:是否|要不要|是不是)?\s*(?:你?(?:需要|要|让)我|需要(?=帮|替|给)|要用|是要|是用|是|要|选|做(?!法|完|好|到|掉|进|出|成|过)|用|你选|你(?:看)?(?:更)?倾向|你打算|你觉得|你想)?\s*/;
// 选项是替用户回话：Agent 说的「帮你 / 给你 / 替你」（含常见副词前缀或短句内）换成「帮我 / 给我 / 替我」
const asUser = a => a.replace(/((?:先|顺手|直接|马上|一起|顺便)?(?:帮|给|替))你/g, '$1我');
// 「这几项要不要直接执行？」问的是列表整个做不做，不是挑一个；「全部」只在说整张列表时算，选项自己写着「全部 / 只」的是在让人挑
const BATCH_ALL = '(?:这?几[项件条个]|(?:以上|上面|下面|前面|这些)[^，,。？?]*(?:全部|都)|全部(?:一起|直接|现在)?(?:执行|处理|开工|做(?!成)))';
const BATCH_RE = new RegExp(`${BATCH_ALL}.*(?:要不要|是否|直接执行|一起做|顺手)|(?:要不要|是否).*${BATCH_ALL}`);
const isBatchConfirm = (head, texts, hasRec) => BATCH_RE.test(head) && !PICK.test(head) && !hasRec && !texts.some(t => /全部|^\**只/.test(t));
const swapYou = a => a.replace(/你(?!们)|我(?!们)/g, c => (c === '你' ? '我' : '你'));
// 「要不要拿甲或者乙去做…看看」：「或者」连的是同一件事里的两样东西，后半截不是另一个动作，整句仍是问做不做
const OR_OBJECT = q => /^.{0,6}要不要/.test(q) && !/还是/.test(q) && !/或者\s*[，,]?\s*(?:先|直接|顺手|帮|替|给|我|你|暂|不)/.test(q) && /(?:看看|试试)[？?]?$/.test(q);
const EN_LEAD = /^\s*(?:do you want (?:me )?to|would you like (?:me )?to|shall i|should i)\s+/i;
const unpaired = x => (x.match(/[（(]/g) || []).length !== (x.match(/[)）]/g) || []).length;
function altsOf(s) {
  // 「X 吗？还是 Y？」是一道题：问号后紧跟「还是 / 或者」的并成一句
  s = s.replace(/\*\*/g, '').replace(/[？?](\s*)(?=还是|或者)/g, '，$1');
  const qs = asksOf(s);
  let k = qs.length - 1;
  while (k >= 0 && !/还是|或者|\bor\b/i.test(qs[k].m)) k--;
  // 带选项的那问后面还跟着一句长的别的问题：认不准
  if (k < 0 || qs.slice(k + 1).some(q => q.m.length > 8) || OR_OBJECT(qs[k].m)) return null;
  const { t: ask, m: bare } = qs[k];
  const zh = /还是|或者/.test(bare);
  // 英文 or 只在明说让用户挑（Do you want / Would you like / Shall I / Should I 开头，或问 which）时当分隔
  if (!zh && !/(?:^|,\s*)(?:do you want|would you like|shall i|should i)\b|\bwhich\b/i.test(bare)) return null;
  const cuts = [], SEP = zh ? /还是|或者/g : /\bor\b/gi;
  for (let m; (m = SEP.exec(bare));) cuts.push([m.index, m.index + m[0].length]);
  const span = (a, b) => [ask.slice(a, b), bare.slice(a, b)];
  let parts = cuts.map(([a], i) => span(i ? cuts[i - 1][1] : 0, a)).concat([span(cuts.at(-1)[1], ask.length)]);
  // 切出来括号不配对的（括号没写全）：认不准，不出选项
  if (parts.some(([x]) => unpaired(x))) return null;
  // 第一项从它最后一个逗号（或「…是」）之后算起
  let [f, fm] = parts[0];
  const trail = /[\s，,；;]*$/.exec(fm)[0].length;
  f = f.slice(0, f.length - trail); fm = fm.slice(0, fm.length - trail);
  const comma = Math.max(fm.lastIndexOf('，'), fm.lastIndexOf(','));
  if (comma >= 0) { f = f.slice(comma + 1); fm = fm.slice(comma + 1); }
  const is = [...fm.matchAll(/(?<![但还就不总于可只也都要像算])是(?!否|不是)/g)].at(-1);
  if (is?.index > 0) { f = f.slice(is.index); fm = fm.slice(is.index); }
  parts[0] = [f, fm];
  // 「A、B 还是 C」：「还是」前那段按顿号拆开（写着「两处」「都」这类说的是一项，不拆）
  let dun = false;
  if (parts.length === 2 && fm.includes('、') && !/[两二三四几]\s*[个处条样项种件]|都|这些|这几/.test(fm)) {
    const pieces = [];
    let a = 0;
    for (let i = 0; i <= fm.length; i++) if (i === fm.length || fm[i] === '、') { pieces.push([f.slice(a, i), fm.slice(a, i)]); a = i + 1; }
    if (pieces.every(([x, xm]) => x.trim() && xm.trim().length <= 36)) { parts = [...pieces, parts[1]]; dun = true; }
  }
  // 「想用「甲」还是「乙」」：问用哪个词、两边都紧挨着引号，选项就是这两个词，引号前的半句话不带
  if (zh && !dun && parts.length === 2) {
    const x = /(?:用|叫|选|是|写成|改成)\s*[「“"]([^「」“”"]+)[」”"]\s*$/.exec(ask.slice(0, cuts[0][0])), y = /^\s*[「“"]([^「」“”"]+)[」”"]\s*([吗呢]?)\s*$/.exec(ask.slice(cuts[0][1]));
    if (x && y) parts = [[x[1], x[1]], [y[1], y[1]]];
  }
  // 「封面用红色还是蓝色」：第一项带着题干，后面那项没有同样的动词，去掉「封面用」
  if (zh && parts.length === 2) {
    const stem = /^\s*[^\s，,用选]{1,8}(用|选|改成|做成)(.{1,20})$/.exec(parts[0][0]);
    if (stem && !parts[1][0].includes(stem[1]) && parts[1][0].trim().length <= 20) parts[0] = [stem[2], stem[2]];
  }
  let alts = parts.map(([x]) => (x.replace(/[`「」“”"]/g, '').replace(EN_LEAD, '').replace(LEAD, '').replace(/[\s，,。；;]+$/, '').replace(/^.*(?:要不要|需要我?|要)((?:现在|直接|先|顺手)[^，,]+)吗$/, '$1').replace(/[吗呢]$/, '').trim())).filter(Boolean);
  // 「1 件、2 件还是 3 件」：第一项带着题干，只留跟后面几项同样的「数字+量词」
  if (alts.length > 2 && alts.slice(1).every(a => /^\d+\s*\S{0,2}$/.test(a))) alts[0] = /\d+\s*\S{0,2}$/.exec(alts[0])?.[0] || alts[0];
  if (alts.length < 2 || alts.length > (dun ? 5 : 4)) return null;
  // 切出来的仍是「哪个 / 哪些 / 哪里 / 什么 / 怎么」这类问句（如「你现在用哪个 App 或者手表？」），是在问开放题，不是给选项
  if (alts.some(a => /哪(?:几|些|里|儿|边|一?[\u4e00-\u9fff])|其中几|什么|怎么|如何|多少|谁/.test(a))) return null;
  if (/有没有/.test(alts[0]) && cuts.some(([a, b]) => bare.slice(a, b) === '或者')) return null;
  // 选项自己带「（推荐）」的：去掉标记、记下是哪个
  let rec = alts.findIndex(a => REC_MARK.test(a));
  alts = alts.map(a => a.replace(REC_MARK, '').trim());
  const tip = s.slice(qs[k].end), r = rec < 0 && /(?<![不勿别未没非])推荐\s*(前者|后者|第([一二三四五1-5])个?|[「“"]([^」”"]+)[」”"])/.exec(tip);
  if (r?.[1] === '前者') rec = 0;
  else if (r?.[1] === '后者') rec = alts.length - 1;
  else if (r?.[2]) rec = '一二三四五12345'.indexOf(r[2]) % 5;
  else if (r?.[3]) rec = alts.findIndex(a => a === r[3].trim());
  else if (rec < 0 && /(?<![不勿别未没非])推荐/.test(tip)) {
    const t = tip.replace(/\s+/g, '').replace(/[不勿别未没非]推荐/g, '');
    rec = alts.findIndex(a => t.includes(`推荐${a.replace(/\s+/g, '')}`));
  }
  return alts.map(swapYou).map((a, i) => ({ label: cutLabel(a, 30), send: a, rec: i === rec }));
}
// 只隔空格的字母（「- A 做法」）算不算选项编号：挨着的同级列表项得全带字母、从 A 起一个接一个；去掉字母剩下的都一样的，字母是词的一部分
const BULLET = /^[-*•]\s+/;
function letteredList(rows, at) {
  if (!BULLET.test(rows[at].t)) return true;
  const list = [], ind = rows[at].ind, item = r => r && r.ind === ind && BULLET.test(r.t);
  let i = at;
  for (let k = at - 1; k >= 0 && (rows[k].ind > ind || item(rows[k])); k--) if (item(rows[k])) i = k;
  for (; i < rows.length && (rows[i].ind > ind || item(rows[i])); i++) if (item(rows[i])) list.push(/^[-*•]\s+[*[\s]*(?:\d+)?([A-Ea-e])(?![A-Za-z])[\]\s]*(.*)$/.exec(rows[i].t));
  return list.length > 1 && list.every((m, n) => m && m[1].toUpperCase() === 'ABCDE'[n]) && new Set(list.map(m => m[2])).size > 1;
}
// 「1. 题：」下面挂「- A（推荐）：…」「- **B**. …」「- **1a（推荐）**：…」的写法：每道编号题一组，下面的字母子项是它的选项。
// 比选项缩进更深的行是选项的说明，比题号缩进深的别的行是题的说明，都跳过；没给选项的题是开放题，出一组只有「其他」框的（至少得有一题给了两个以上选项）。
// 题目这一段得在回复末尾（后面最多再跟两行别的话）；前一行明说「要你定的问题 / 几件事要你定」的，后面再跟附注也认
function nestedAsks(rows0) {
  const REC_OPT = '(?:[（(]\\s*(?:(?:我)?(?:更|比较)?推荐(?:这个|这条|这项|它)?|recommended)(?:\\s*[，,：:—-][^）)\\n]{1,24})?\\s*[)）])';
  const normLine = (l, lettered) => {
    // 编号题行首被加粗包住：**1. 题干？** → 1. 题干？
    const qBold = /^\*\*\s*(\d{1,2}[.、)）]\s+.+?)\s*\*\*$/.exec(l);
    if (qBold) return qBold[1];
    // 子项标识加粗：- **A（推荐）**：说明 / - **1a（推荐）**：说明
    const oKey = new RegExp(`^([-*]\\s*)?\\*\\*\\s*((?:\\d+)?[A-Ea-e])\\s*(${REC_OPT})?\\s*[.、:：)）]?\\s*\\*\\*\\s*[：:.、)）]?\\s*(.*)$`, 'i').exec(l);
    if (oKey) return `${oKey[1] || ''}${oKey[2]}${oKey[3] || ''}：${oKey[4]}`;
    // 子项整句加粗：- **A.（推荐）新增接口**：说明 / - **A（推荐）：新增接口** — 说明
    const oWhole = new RegExp(`^([-*]\\s*)?\\*\\*\\s*((?:\\d+)?[A-Ea-e])\\s*(${REC_OPT})?\\s*[.、:：)）]\\s*(${REC_OPT})?\\s*([^*]+?)\\*\\*(\\s*.*)$`, 'i').exec(l);
    if (oWhole) return `${oWhole[1] || ''}${oWhole[2]}${oWhole[3] || oWhole[4] || ''}：${oWhole[5]}${oWhole[6]}`;
    // 无冒号/句点的字母子项：- A（推荐）**做法**：… / - A（推荐）「标题」 / - B **做法**：… / - B「标题」 / - C 你来定
    const oSpace = new RegExp(`^([-*•]\\s+)((?:\\d+)?[A-Ea-e])(?:\\s*(${REC_OPT})\\s*(?=\\S)|()\\s+(?=[*「『“"0-9\\u4e00-\\u9fff])|()(?=[「『“"]))(.+)$`, 'i').exec(l);
    if (oSpace && (oSpace[3] || lettered()) && !/^[：:.、)）]/.test(oSpace[6])) return `${oSpace[1]}${oSpace[2]}${oSpace[3] || ''}：${oSpace[6]}`;
    return l;
  };
  const rows = rows0.map((r, i) => ({ ind: r.ind, t: normLine(r.t, () => letteredList(rows0, i)) }));
  const Q = /^(?:#{1,4}\s+)?(\d{1,2})[.、)）]\s+(.+)$/;
  // 半角句点后面紧跟字母数字的是文件名（单字母加扩展名），不是选项编号
  const O = new RegExp(`^(?:[-*]\\s*)?((?:\\d+)?[A-Ea-e])\\s*(${REC_OPT})?\\s*(?:[：:、)）]|\\.(?![A-Za-z0-9]))\\s*(.+)$`, 'i');
  // 收集全部编号题候选块（题干与字母选项间允许夹 1–2 行非标题/非分割线说明行），逆序优先命中含有效字母选项的块
  const isNote = r => !Q.test(r.t) && !O.test(r.t) && !/^(?:#{1,6}\s|-{3,}$|[-*•]\s)/.test(r.t);
  const blocks = [];
  for (let i = 0; i < rows.length;) {
    if (!Q.test(rows[i].t)) { i++; continue; }
    const qInd = rows[i].ind;
    let j = i + 1;
    while (j < rows.length) {
      if ((rows[j].ind === qInd && Q.test(rows[j].t)) || rows[j].ind > qInd || O.test(rows[j].t)) { j++; continue; }
      if (isNote(rows[j]) && j + 1 < rows.length && O.test(rows[j + 1].t)) { j += 1; continue; }
      if (isNote(rows[j]) && j + 2 < rows.length && isNote(rows[j + 1]) && O.test(rows[j + 2].t)) { j += 2; continue; }
      break;
    }
    blocks.push({ st: i, end: j, qInd });
    i = j;
  }
  if (!blocks.length) return null;
  const parseBlock = (block, isLast) => {
    let hi = block.st - 1;
    while (hi >= 0 && /^-{3,}$/.test(rows[hi].t)) hi--;
    const head = rows[hi]?.t || '';
    const tailCount = rows.slice(block.end).filter(r => !/^-{3,}$/.test(r.t)).length;
    const groups = [];
    let optInd = -1;
    for (let i = block.st; i < block.end; i++) {
      const { ind, t } = rows[i];
      const q = ind === block.qInd && Q.exec(t);
      if (q) { groups.push({ title: titleOf(q[2]), key: q[1], options: [], ask: /[？?]/.test(masked(q[2])), raw: q[2], optInd: -1, letterOpt: false }); optInd = -1; continue; }
      let o = O.exec(t);
      const isLetter = !!o;
      // 题本身是问句时，下面不带字母的「- **做法（推荐）**：说明」「- 做法。」也是选项：加粗的那段（没加粗取冒号前，英文冒号避开数字比例）当选项
      if (!o && groups.at(-1).ask && (optInd < 0 || ind === optInd)) {
        const b = /^[-*•]\s+(?:\*\*([^*]{1,40})\*\*|((?:[^：:*]|(?<=\d):(?=\d)){1,40}?)(?:[：]|(?<!\d):(?!\d)|[。.；;]?$))/.exec(t);
        const lbl = (b?.[1] || b?.[2] || '').replace(/[。.；;：:]+$/, '').trim();
        if (lbl) o = [t, '', REC_MARK.test(lbl) ? '（推荐）' : '', lbl.replace(REC_MARK, '').trim()];
      }
      // 选项缩进跟这题第一个选项一样；更深的是选项的说明
      if (!o || (optInd >= 0 && ind > optInd)) continue;
      if (optInd < 0) { optInd = ind; groups.at(-1).optInd = ind; }
      if (isLetter) groups.at(-1).letterOpt = true;
      const rawT = o[3].replace(/[。.；;]+$/, '').trim();
      const rec = !!o[2] || REC_MARK.test(rawT);
      const txt = rawT.replace(REC_MARK, '').replace(/^[：:，,\s]+|[：:，,\s]+$/g, '').trim() || rawT;
      const said = o[1] ? `${o[1]}：${txt}` : txt;
      groups.at(-1).options.push({ label: cutLabel(said, 30), send: said, rec });
    }
    const hasLetterAsk = groups.some(g => g.letterOpt && g.options.length >= 2) && (PICK.test(head) || groups.some(g => g.ask || g.options.some(o => o.rec)));
    if (tailCount > 2 && !TASKS.test(head) && (isLast || !hasLetterAsk)) return null;
    // 多条编号项中只有最后一条挂了与题号同缩进的字母子项、且前面编号项均无问号和子项：不视为嵌套多题，退回扁平选项提取
    if (groups.length > 1 && groups.slice(0, -1).every(g => !g.ask && !g.options.length) && groups.at(-1).letterOpt && groups.at(-1).optInd === block.qInd) return null;
    if (groups.some(g => g.options.length === 1) || !groups.some(g => g.options.length >= 2)) return null;
    // 没给选项的编号项：问行不行的出「可以 / 先不要」；非问句的纯陈述汇报项过滤掉，避免生成必填空分组卡死发送钮
    const kept = [];
    // 前面说了有事要用户定、后面叫人选的，就是在问人，不当自答
    const asked = rows.slice(0, block.st).some(r => !r.ind && TASKS.test(r.t)) || rows.slice(block.end).some(r => PICK.test(r.t));
    let told = false;
    for (const g of groups) {
      if (g.options.length) {
        if (!g.letterOpt && !asked && isSelfAnswered(g.raw, g.options)) { told = true; continue; }
        if (isBatchConfirm(g.raw, g.options.map(o => o.send.replace(/^(?:\d+)?[A-Ea-e]：/, '')), g.options.some(o => o.rec))) {
          g.options = ynOptions(g.raw);
        }
        kept.push(g);
        continue;
      }
      const asks = asksOf(g.raw.replace(/\*\*/g, ''));
      if (asks.length && asks.every(isYesNo)) {
        g.options = ynOptions(asks.at(-1).m);
        kept.push(g);
      } else if (g.ask) {
        kept.push(g);
      }
    }
    return kept.length || told ? kept.map(({ ask, raw, optInd: _, letterOpt: __, ...g }) => g) : null;
  };
  let said = 0;   // 全是自问自答的那一块到哪行为止
  for (let bi = blocks.length - 1; bi >= 0; bi--) {
    const res = parseBlock(blocks[bi], bi === blocks.length - 1);
    if (!res) continue;
    if (!res.length) { said ||= blocks[bi].end; continue; }
    // 题目分了几节、中间隔着小标题和说明：题号接着往下排的是同一批，一起给（只给最后一节的话，前面几题点不了）
    for (let k = bi - 1; k >= 0; k--) {
      const more = parseBlock(blocks[k], false);
      if (!more?.length || Number(more.at(-1).key) + 1 !== Number(res[0].key)) break;
      res.unshift(...more);
    }
    return res;
  }
  // 自问自答的不出按钮，只看它们后面还有没有在问
  return said ? findReplies(rows0.slice(said).map(r => ' '.repeat(r.ind) + r.t).join('\n')) : null;
}
// 回复结尾的参考 / 来源链接不算选项：「参考：」这一行连同后面的链接列表、末尾只放链接的行都先拿掉，再把 [字](网址) 换成字
const REF_HEAD = /^(?:#+\s*)?(?:\*\*)?(?:参考(?:资料|链接)?|来源|出处|资料|引用|相关链接|链接|sources?|references?|links?)(?:\*\*)?\s*[：:]?(?:\*\*)?$/i;
const linkOnly = l => {
  if (!/\]\((?:https?:|file:|\/|#)|https?:\/\//.test(l) || /[？?]|还是|或者/.test(l)) return false;
  const rest = l
    .replace(/^\s*(?:[-*•]\s+|\[\d+\]\s+|\d+[.)、]\s+)?/, '')
    .replace(/\[[^\]]*\]\((?:https?:|file:|\/|#)[^)]*\)/g, '')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/[\s\-–—·•|:：,，。.()（）\[\]「」"']+/g, '');
  return !rest;
};
function dropRefs(lines) {
  let end = lines.length;
  while (end > 0 && linkOnly(lines[end - 1])) end--;
  if (end > 0 && end < lines.length && REF_HEAD.test(lines[end - 1])) end--;
  return lines.slice(0, end).map(l => l.replace(/\[([^\]]+)\]\((?:https?:|file:|tel:|mailto:|sms:|geo:|\/|#)[^)]*\)/g, '$1'));
}
// 「- **A（推荐）**：说明」「**A.** 说明」「- A. 说明」「A：说明」「- [1] 说明」「- A（推荐）说明」也算编号项，统一写成「A. 说明（推荐）」
function optLine(l, lettered) {
  const m = /^(?:[-*•]\s+)?\*\*\s*([1-9]|[A-E])\s*([（(][^）)]{1,26}[)）])?\s*[.、)）:：]?\s*\*\*\s*[：:.、]?\s*(.+)$/.exec(l)
    || /^(?:[-*•]\s+)?([1-9]|[A-E])\s*([（(][^）)]{1,26}[)）])?\s*[:：]\s*(.+)$/.exec(l)
    || /^[-*•]\s+([1-9]|[A-E])()[.、)）]\s+(.+)$/.exec(l)
    || /^(?:[-*•]\s+)?([1-9]|[A-E])()[.、)）](?=[（(]\s*(?:我)?(?:推荐|recommended))(.+)$/i.exec(l)   // 「A.（推荐）…」中间没空格
    || /^(?:[-*•]\s+)?\[([1-9]|[A-E])\]()\s+(.+)$/.exec(l)
    || /^[-*•]\s+([A-E])\s*([（(]\s*(?:(?:我)?推荐|recommended)(?:\s*[，,：:—-][^）)\n]{1,24})?\s*[)）])\s*(?![：:.、)）])(\S.+)$/i.exec(l)
    || lettered() && /^[-*•]\s+([A-E])()(?:(?=[「『“"])|\s+(?=[*「『“"0-9\u4e00-\u9fff]))(\S.+)$/.exec(l);
  return m ? `${m[1]}. ${m[3]}${m[2] || ''}` : l;
}
const ENTRY = /^(?:([1-9])[.、)）]|([A-E])[.、)）])\s+(.+)$/;
// 列表前一行说的是「有几件事要你定」：下面各是一件事，不是让人挑一个
const TASKS = /几件事|几个问题|[两三四五六七八九十\d]\s*(?:件事|个问题)|要你定|要你拍板|得你来定/;
// 明说只定一件事、或几件里挑一件：下面的列表是这件事的备选
const ONE_OF = /(?:要|需要)你(?:定|拍板)的?[一1]件事|[两二三四几]件事(?:当?中|里)的?(?:任?选|挑)?一件/g;
// 「要我现在做吗：先甲，再乙？」冒号后面是说明要做什么，问的还是行不行
const ASK_COLON = /(?:^|[。！？!?]\s*)(?:那|现在)?(?:要不要|要|需要)我[^：:。？?]{0,30}吗[：:][^？?]*[？?。]?$/;
// 问完紧跟着一张「打算怎么做」的清单收尾（「要我…吗？思路是：」「要不要我把这几件一起…：」）：问的还是行不行。
// 清单里自己带问号、推荐、字母编号或「还是」的是在让人挑，不归这里
function askBeforePlan(rows) {
  let i = rows.length - 1, items = 0;
  for (; i >= 0; i--) {
    const { ind, t } = rows[i], item = /^(?:[-*•]|\d{1,2}[.、)）])\s+(.+)$/.exec(t);
    if (!item && !ind) break;
    if (/[？?]/.test(masked(t)) || REC_MARK.test(t) || /^(?:\*\*)?(?:(?:选项|方案)\s*)?[A-E][.、：:（(]|^(?:\*\*)?(?:还是|或者)/.test(item?.[1] || '')) return false;
    if (item && !ind) items++;
  }
  const head = masked((rows[i]?.t || '').replace(/\*\*/g, ''));
  if (items < 2 || !/[：:]$/.test(head)) return false;
  const q = /^(.*[？?])\s*(?:(?:我的)?(?:思路|做法|改法|步骤|打算|计划)(?:是|如下|是这样)?|(?:确认|同意|没问题|行|可以)(?:的话|后)?我(?:就|会|来|马上)?)[：:]$/.exec(head);
  if (q) { const asks = asksOf(q[1]); return (/要我|要不要我|需要我/.test(q[1]) || /(?:确认|同意|没问题|行|可以)(?:的话|后)?我/.test(head)) && asks.length > 0 && asks.every(isYesNo); }
  return /^(?:那|现在)?(?:要不要|需要)我[^？?。]*(?:一起|依次)[^？?。]*[：:]$/.test(head) && !/哪|什么|怎么|还是|或者|其中|任选|挑|选|[一1]\s*[件个项条步]/.test(head);
}
// 没别的可点时认明说的回话口令：「回「发」我就发」「说一声「收」或「收摊」，我就…」
const WORD = /(?:回复?|回我|告诉我|说一声)(?:一句|一声)?\s*(?:「([^「」]{1,6})」|“([^“”]{1,6})”|"([^"\n]{1,6})")(?:\s*(?:或者?|[/、])\s*(?:「[^「」]{1,6}」|“[^“”]{1,6}”|"[^"\n]{1,6}"))?\s*[，,]?\s*我(?:就|再|马上|立刻|去|来)/;
// 后面没接「我就…」的：「回我「好了」就行」「要发就回我一声「发」。」
const WORD_END = /(?:(?:跟我说一声|回我(?:一声)?|请回复|等你回)\s*(?:「([^「」]{1,6})」|“([^“”]{1,6})”|"([^"\n]{1,6})")\s*(?=[。（(])|(?:回复?|回我|跟我说一声)(?:一句|一声)?\s*(?:「([^「」]{1,6})」|“([^“”]{1,6})”|"([^"\n]{1,6})")\s*(?:就行|就好|即可|就可以)|(?:要|想)[^。！!；;]{0,20}(?:回我|回复)(?:一句|一声)?\s*(?:「([^「」]{1,6})」|“([^“”]{1,6})”|"([^"\n]{1,6})")\s*[。！!]?\s*$)/;
// 没有问号的邀约：「没问题的话跟我说一声，我就…」。要既说了没问题 / 满意，又说了告诉我一声、我接着做；只叫人先去做点什么（「拍完跟我说一声」）的不算
const INVITE = /(?:没(?:什么)?问题|没意见|满意|认可|同意|可以|OK)(?:的话|了|后|以后)?[，,]?\s*(?:(?:就|请|你)?(?:跟我|和我)?说一声|告诉我(?:一声)?|回(?:复)?我?一声)(?:就行)?[，,]?\s*我(?:就|再|马上|立刻|接着|继续|来|去|开始|直接)/i;
function invited(said) {
  for (const l of said.replace(/\*\*/g, '').split('\n').filter(x => x.trim()).slice(-2).reverse()) {
    const m = !/^\s*>/.test(l) && INVITE.exec(l);
    if (!m || /(?:对方|他|她|客户|群里|[不没]太?|是否|是不是)[^。，,；;]{0,8}$/.test(l.slice(0, m.index))) continue;
    return [{ title: '', key: '', options: [{ label: '没问题，继续', send: '没问题，继续' }] }];
  }
  return [];
}
function replyWord(said) {
  for (const l of said.replace(/\*\*/g, '').split('\n').filter(x => x.trim()).slice(-2).reverse()) {
    const m = !/^\s*>/.test(l) && (WORD.exec(l) || WORD_END.exec(l));
    // 等别人回的话不是给用户点的
    if (!m || /(?:对方|他|她|客户|群里)[^。，,]{0,8}$/.test(l.slice(0, m.index))) continue;
    const w = m.slice(1).find(Boolean);
    if (/^[1-9A-E]$/.test(w)) continue;   // 报的是编号，单拿出来看不懂
    return [{ title: '', key: '', options: [{ label: w, send: w }, { label: '先等等', send: '先等等' }] }];
  }
  return [];
}
// 「1. **正文**：A（推荐）照上面发；B 你说怎么改」：选项写在题目同一行的，拆成题目下面一行一个
function splitInline(l) {
  // 「封面要哪种？A. 深色　B. 浅色」：题目后面同一行挨着列的
  const row = /^(\s*(?:\d{1,2}[.、)）]\s+)?[^？?\n]{2,60}[？?])\s*(?:\*\*)?(A[.、．:：)）]\s*\S.*)$/.exec(l);
  if (row) {
    const got = row[2].split(/[\s；;，,]+(?=(?:\*\*)?[B-E][.、．:：)）]\s*\S)/).map(o => /^(?:\*\*)?([A-E])[.、．:：)）]\s*(.+?)(?:\*\*)?$/.exec(o.trim()));
    if (got.length > 1 && got.every((o, i) => o && o[1] === 'ABCDE'[i])) { const pad = /^\s*/.exec(row[1])[0]; return [row[1], ...got.map(o => `${pad}   - ${o[1]}：${o[2]}`)]; }
  }
  const m = /^(\s*)(\d{1,2}[.、)）]\s+[^；;]+?[：:？?])(?:\*\*)?\s*(A\s*(?:[（(.、：:]|\s|(?=[\u4e00-\u9fff])).+)$/.exec(l);
  if (!m || (!REC_MARK.test(m[3]) && !/[？?]$/.test(m[2]))) return [l];   // 没标推荐、题目也不是问句：是在交代事情
  const opts = m[3].split(/[；;]\s*(?=[B-E]\s*(?:[（(.、：:]|\s|[\u4e00-\u9fff]))/).map(o => /^([A-E])\s*([（(][^）)]{1,26}[)）])?\s*[.、：:]?\s*(.+)$/.exec(o.trim()));
  if (opts.length < 2 || opts.some((o, i) => !o || o[1] !== 'ABCDE'[i])) return [l];
  return [`${m[1]}${m[2]}`, ...opts.map(o => `${m[1]}   - ${o[1]}${o[2] || ''}：${o[3]}`)];
}
const BOLD_ITEM = /^(?:[-*•]\s+)?\*\*([^*]{1,30})\*\*(?:\s*[（(][^）)\n]{1,40}[)）])?\s*[：:]/;
// 按钮上不露 Markdown 记号；发出去的话也不带加粗的星号（反引号留着，对话里会排成代码）。「（**推荐**）」跟「（推荐）」一样认
function quickRepliesFor(raw) {
  // 编号项末尾写「— **recommended**」「 - 推荐」的也统一写成「（推荐）」，不然加粗的那个词会被当成选项名
  const said = String(raw || '').replace(/([（(])\s*\*\*\s*((?:我)?推荐[^*）)]*)\*\*\s*([)）])/g, '$1$2$3')
    .replace(/^(\s*(?:[-*•]|(?:\*\*)?(?:\d{1,2}|[A-Ea-e])(?:\*\*)?[.、)）])\s+.*?[^\s—–，,·-])\s*(?:—{1,2}|–|\s-|[，,·])?\s*(?:\*\*|\*|_)(?:推荐|recommended)(?:\*\*|\*|_)\s*$/gim, '$1（推荐）')
    .replace(/^(\s*(?:[-*•]|(?:\*\*)?(?:\d{1,2}|[A-Ea-e])(?:\*\*)?[.、)）])\s+.*?[^\s—–，,·-])\s*(?:—{1,2}|–|\s-)\s*(?:推荐|recommended)\s*$/gim, '$1（推荐）');
  const plain = t => t.replace(/\*\*/g, '').trim(), bare = t => plain(t).replace(/`/g, '');
  // 「选项 A（推荐）：…」「1. **方案 A（推荐）｜名称**」写成「A（推荐）：…」：字母才是编号，外层序号和加粗去掉
  const OPT = /^(\s*)(?:[-*•]\s+|\d{1,2}[.、)）]\s+)?(?:\*\*)?\s*(?:选项|方案|option)\s*([A-E])\s*([（(][^）)]*[)）])?\s*(?:\*\*)?\s*[：:.、|｜—-]+\s*(.*)$/i;
  const rows = said.split('\n').flatMap(splitInline).map(l => { const m = OPT.exec(l); return m ? `${m[1]}- ${m[2]}${m[3] || ''}：${m[4].replace(/\*\*/g, '')}` : l; });
  const found = findReplies(rows.join('\n'));
  const word = found.length ? found : replyWord(said);
  return (word.length ? word : invited(said)).map(g => ({ ...g, title: bare(g.title), options: g.options.map(o => ({ ...o, label: /[*`]/.test(o.label) ? cutLabel(bare(o.send).replace(/^选 (\w)：/, '$1. '), 30) : o.label, send: plain(o.send).replace(/^([A-E]：)\s+/, '$1') })) }));
}
function findReplies(raw) {
  const txt = String(raw || '').trim();
  if (!txt) return [];
  const raw0 = dropRefs(txt.split('\n').map(l => l.trimEnd()).filter(l => l.trim()));
  if (!raw0.length) return [];
  // 保留缩进：更深的子行是上一项的说明，收选项时跳过
  const rows = raw0.map(l => ({ ind: l.length - l.trimStart().length, t: l.trim() }));
  if (SELF_TALK.test(rows.at(-1).t)) return [];
  const nested = nestedAsks(rows);
  if (nested) return nested;
  if (askBeforePlan(rows)) return [{ title: '', key: '', options: [{ label: '可以，继续', send: '可以，继续' }, { label: '先等等', send: '先等等' }] }];
  const lines = rows.map((r, i) => ({ ind: r.ind, t: optLine(r.t, () => letteredList(rows, i)) }));
  const ASK = /[？?]|选哪|要哪一?[个种条套版]|哪一个|哪个好|哪一?种|哪一步|哪个编号|挑一版|回复?个?(?:数字|编号|序号)|选一个编号|选一项|需要你选|你选|二选一|三选一|选一下|挑一个|选\s*\*{0,2}\s*A\s*[\/、]\s*B|确认一下|(?:你|请你)?定一下|(?:决定|定好)(?:用|选|走)|(?:方案|选项)\s*[A-E1-5].{0,8}还是.{0,8}(?:方案|选项)\s*[A-E1-5]|choose|which option|prefer/i;
  // 列表后面说「回我「1」就行」「选 1 我就改」：报的是列表里的编号，也是让人挑
  const BY_KEY = /(?:回我?|回复|选)(?:一?[个句声])?\s*[「“"]?([1-9A-E])[」”"]?\s*(?:就行|就好|即可|就可以|[，,]?\s*我(?:就|再|马上|立刻|来|去))/;
  // 明说「要你定的问题 / 几件事要你定」、紧跟着编号列表的：这个列表就是要问的，后面再跟附注也认（取最后这样一段）
  let askedEnd = -1;
  for (let i = lines.length - 2; i >= 0 && askedEnd < 0; i--) {
    if (!TASKS.test(lines[i].t) || !ENTRY.test(lines[i + 1].t)) continue;
    const ind = lines[i + 1].ind;
    askedEnd = i + 1;
    for (let j = i + 2; j < lines.length && (lines[j].ind > ind || (lines[j].ind === ind && ENTRY.test(lines[j].t))); j++) if (lines[j].ind === ind) askedEnd = j;
  }
  // 「如果你给我出发地、更喜欢哪种，我可以接着细化」：说的是还能做什么，不是要人挑上面那几条
  const OFFER = /(?:如果|要是|若)你?(?![^。！？?\n]*(?:选|回复?我?\s*[「“"]?[\dA-E]))[^。！？?\n]*哪一?[种类个][^。！？?\n]*我(?:可以|能|就|再|会|来)[^。！？?\n]*/g;
  const near = lines.slice(-12).map(l => l.t.replace(OFFER, '')).join('\n');
  if (askedEnd < 0 && !ASK.test(near) && !BY_KEY.test(near)) return [];
  const lastLine = lines.at(-1).t;
  const lastAlts = altsOf(lastLine);
  // 编号列表得在回复末尾：后面最多再跟两行（通常是问话，更深的说明行不算）；隔了大段别的话的列表是在交代事情，不是在问
  const entries = [];
  let end = lines.length - 1, tail = 0;
  while (end >= 0 && !ENTRY.test(lines[end].t)) {
    if (!lines[end].ind && !/^-{3,}$/.test(lines[end].t) && ++tail > 2) { end = -1; break; }
    end--;
  }
  if (end < 0 || end < askedEnd) end = askedEnd;
  const base = end >= 0 ? lines[end].ind : 0;
  let st = end + 1, entryKind = '';
  for (let i = end; i >= 0 && entries.length < 9; i--) {
    if (lines[i].ind > base) continue;
    const m = lines[i].ind === base && ENTRY.exec(lines[i].t);
    const k = m ? (m[1] ? 'num' : 'alpha') : '';
    if (!m || (entryKind && k !== entryKind)) break;
    entryKind = k;
    entries.unshift({ key: m[1] || m[2], body: m[3] });
    st = i;
  }
  if (entries.length) {
    const before = lines[st - 1]?.t || '';
    // 前导行明说是建议用户去问第三方的问题清单，不是 Agent 在问用户
    const thirdParty = /回复对方|问对方|问清|跟对方|转达|发给对方/.test(before);
    if (!thirdParty) {
      const leadYn = /(?:需要|要不要|要|是否)我.*[：:]\s*$/.test(before.replace(/\*\*/g, ''));
      const qs = entries.map(e => {
        const plain = e.body.replace(/\*\*/g, ''), alts = altsOf(e.body), asks = asksOf(plain);
        const inheritYn = leadYn && /[？?]\s*$/.test(masked(plain)) && asks.length && asks.every(q => !OPEN.test(q.m) && !/还是|或者|\bor\b(?!\s+not)/i.test(q.m));
        const kind = alts ? 'alts' : !asks.length ? 'say' : asks.some(q => OPEN.test(q.m)) ? 'open' : (asks.every(isYesNo) || inheritYn) ? 'yn' : 'ask';
        return { e, alts, kind };
      });
      if (qs.every(q => q.alts)) return qs.map(({ e, alts }) => ({ title: titleOf(e.body), key: e.key, options: alts }));
      // 编号题各问各的：有的给选项、有的问行不行，各出一组；开放题那组跳过（跳过后至少还剩两组）
      if (qs.every(q => ['alts', 'yn', 'open'].includes(q.kind)) && qs.some(q => q.kind !== 'open')) {
        const keep = qs.filter(q => q.kind !== 'open');
        if (keep.length < qs.length && keep.length < 2 && keep.some(q => q.alts)) {
          return qs.map(({ e, alts }) => ({ title: titleOf(e.body), key: e.key, options: alts || [] }));
        }
        if (keep.length === qs.length || keep.length >= 2) {
          return keep.map(({ e, alts }) => ({ title: titleOf(e.body), key: e.key, options: alts || ynOptions(asksOf(e.body.replace(/\*\*/g, '')).at(-1).m) }));
        }
      }
      // 末行自己在给「还是 / 或者」的选项：照末行出；若全是上方方案列表的纯序号回指，则跳过让下方出带标题和推荐标的「选 N：…」
      const keySet = new Set(entries.map(e => e.key.toUpperCase()));
      const isKeyRef = !!(lastAlts && lastAlts.every(o => keySet.has(o.send.replace(/\*\*/g, '').replace(/^(?:(?:选|走|用|按|改|定)\s*)?(?:方案|选项)?\s*/i, '').trim().toUpperCase())));
      if (lastAlts && !isKeyRef && end < lines.length - 1) return [{ title: '', key: '', options: lastAlts }];
      // 把单个「X 还是 Y？」拆成两项以上编号（如「1. 换座位？ 2. 还是保持原位？」）：按方案列表提取
      if (entries.length >= 2 && entries.slice(1).some(e => /^(?:\*\*)?还是/.test(e.body.trim()))) {
        const options = entries.map(e => {
          const clean = e.body.replace(/\*\*/g, '').replace(/[？?].*$/, '').replace(REC_MARK, '').replace(/^还是\s*/, '').replace(/[。！!]+$/, '').trim();
          if (!clean || /^(?:还是)?(?:别的|其他|其它|另有)/.test(clean)) return null;
          const lbl = cutLabel(clean, 30);
          return lbl && { label: lbl, send: clean, rec: REC_MARK.test(e.body) };
        }).filter(Boolean);
        if (options.length >= 2) return [{ title: '', key: '', options }];
      }
      // 「要不要我现在直接：1. 步骤一；2. 步骤二；3. 步骤三？」（问号落在最后一项，前导行是确认问句）
      if (entries.length >= 2 && /[？?]\s*$/.test(masked(entries.at(-1).body))
        && entries.slice(0, -1).every(e => !/[？?]/.test(masked(e.body)))
        && /[：:]\s*(?:\*\*)?$/.test(before) && /要不要|要我|需要我|是否|可以.*直接/.test(before)) {
        return [{ title: '', key: '', options: [
          { label: '可以，继续', send: '可以，继续' },
          { label: '先等等', send: '先等等' },
        ] }];
      }
      // 编号的每一条都是一道题（问号结尾或叫人选）却有认不出选项的：宁可不出，也不把题当成选项让人点「选 N」
      if (entries.some(e => /[？?]\s*$/.test(masked(e.body)) || /你选/.test(e.body))) return [];
      // 列表本身是几个方案：问话得紧挨着列表（列表后那一两行、中间不隔别的句子，或列表前那一行），而且明说是「选哪个」；
      // 问「哪几条 / 哪些」不是单选；列表前说「有几件事要你定」的，各项是要定的事，不是备选
      const after = lines.slice(end + 1).filter(l => l.ind <= base).map(l => l.t).join('\n');
      const pa = PICK.exec(after);
      const batchConfirm = isBatchConfirm(before, entries.map(e => e.body), entries.some(e => REC_MARK.test(e.body)));
      const letterOpts = entries.every(e => /^[A-E]$/.test(e.key)) && /[？?]/.test(before) && !batchConfirm;
      // 前一行在问、列表里标了一个推荐的，就是让人挑
      const recOne = /[？?]\s*$/.test(before.replace(/\*\*/g, '')) && entries.filter(e => REC_MARK.test(e.body)).length === 1;
      // 前一行说只定一件事、列表里标了推荐的，同样是让人挑
      const oneOf = before.search(ONE_OF) >= 0 && entries.filter(e => REC_MARK.test(e.body)).length === 1;
      const named = /选\s*([1-9A-E])\s*还是\s*(?:选\s*)?([1-9A-E])\s*[？?]/.exec(after);
      const picked = /[两二三四2-4]个(?:方向|方案|做法|选项)(?:给你|供你)?选[：:]?\s*$|选\s*\*{0,2}\s*A\s*[\/、]\s*B/.test(before) || keySet.has(BY_KEY.exec(after)?.[1]) || isKeyRef || recOne || oneOf || (pa && !/[。！!]/.test(after.slice(0, pa.index))) || PICK.test(before) || letterOpts;
      if (entries.length >= 2 && entries.length <= 6 && picked && !/哪几|哪些/.test(`${after}\n${before}`) && !TASKS.test(before.replace(ONE_OF, ''))) {
        const tailRec = entries.some(e => REC_MARK.test(e.body)) ? '' : tailRecKey(after, keySet);
        const options = entries.filter(e => !named || named.slice(1).includes(e.key)).map(e => {
          const lbl = titleOf(e.body.replace(REC_MARK, '')).trim();
          return lbl && { label: `${e.key}. ${lbl}`, send: `选 ${e.key}：${lbl}`, rec: REC_MARK.test(e.body) || (!!tailRec && e.key.toUpperCase() === tailRec) };
        }).filter(Boolean);
        if (options.length >= 2) return [{ title: '', key: '', options }];
      }
    }
  }
  // 末行是旁白或短陈述附注（不含问号）时，允许退一行看紧挨着的问句（排除编号项和两条以上连着的无序列表，避免把多题列表末项当成唯一确认题）
  let askIdx = lines.length - 1;
  const bulletList = BULLET.test(lines.at(-2)?.t || '') && (BULLET.test(lastLine) || BULLET.test(lines.at(-3)?.t || ''));
  const asideLine = /^(?:\*?\s*[（(]?\s*(?:另|注|备注|说明|附注|PS)[：:，,\s]|注[：:])/i.test(lastLine);
  const statusUpdate = /(?:已发出|已完成|已更新|已发送|已提交|在等对方|等对方确认)/.test(lastLine);
  const prevLine = lines.at(-2)?.t || '';
  const thirdPartyAsk = /[？?][^？?]{0,60}(?:确认了再去|去问|打电话问|发给对方)/.test(prevLine);
  if (!/[？?]/.test(lastLine) && (asideLine || (lastLine.length <= 100 && !statusUpdate)) && lines.length >= 2 && /[？?]/.test(prevLine) && !ENTRY.test(prevLine) && !bulletList && !thirdPartyAsk && !(/^>/.test(prevLine) && !/^>/.test(lastLine))) askIdx = lines.length - 2;
  const askLine = lines[askIdx].t;
  // 「- **做法**：说明」并列两项以上、末行问选哪个：加粗的就是选项
  if (/你选哪|选哪个|选哪条|哪一?种|哪一步|选一项|倾向哪个|哪一?版|喜欢哪/.test(askLine)) {
    const picks = [];
    let lv = null;
    for (let i = askIdx - 1; i >= 0 && picks.length < 7; i--) {
      if (lv !== null && lines[i].ind > lv) continue;
      const m = BOLD_ITEM.exec(lines[i].t);
      if (!m) { if (lv === null && lines[i].ind > 0) continue; break; }
      if (lv === null) lv = lines[i].ind;
      else if (lines[i].ind !== lv) break;
      picks.unshift(m[1].trim());
    }
    if (picks.length >= 2 && picks.length <= 6) {
      return [{ title: '', key: '', options: picks.map(p => { const a = p.replace(REC_MARK, '').trim(); return { label: cutLabel(a, 30), send: a, rec: REC_MARK.test(p) }; }) }];
    }
  }
  const askAlts = askIdx === lines.length - 1 ? lastAlts : altsOf(askLine);
  if (askAlts) return [{ title: '', key: '', options: askAlts }];
  // 末行本身是编号列表最后一项且前面多题逻辑已跳过（如含开放题+确认题）：不能只拿末项当整条回复的唯一确认题
  if (entries.length >= 2 && end === lines.length - 1) return [];
  // 问行不行的：这一行里每一问都得是问行不行（问号后面还可以跟一句补充）；「最后确认：…？」也算确认
  const plainAsk = askLine.replace(/\*\*/g, '');
  const asks = asksOf(plainAsk);
  const finalConfirm = /^(?:(?:最后)?确认|final confirmation)\s*[：:]/i.test(plainAsk) && /[？?]\s*$/.test(masked(plainAsk)) && !OPEN.test(masked(plainAsk));
  if ((asks.length && asks.every(q => isYesNo(q) || OR_OBJECT(q.m))) || finalConfirm || ASK_COLON.test(masked(plainAsk))) {
    if (asks.length && asks.every(q => RIGHT.test(q.m))) return [{ title: '', key: '', options: ynOptions(asks.at(-1).m) }];
    return [{ title: '', key: '', options: [
      { label: '可以，继续', send: '可以，继续' },
      { label: '先等等', send: '先等等' },
    ] }];
  }
  return [];
}
const qBox = el('div', 'qreplies');
// —— 正文里就地点选：把认出来的选项对回正文里写它的那一行 ——
// 一条回复里能当选项的行：列表项（不含它下面的子列表），或段落里用换行隔开、以编号字母开头的一行。回 [{ nodes, li, key, text }]，按出现先后
const lineKey = t => /^\s*(?:选项|方案|option)?\s*\[?((?:\d{1,2})?[A-Ea-e]|\d{1,2})\]?(?=\s*(?:[（(【「『“"：:.、)）|｜—-]|\s))/i.exec(t)?.[1].toUpperCase() || '';
const bareText = t => String(t || '').replace(REC_MARK, '').replace(/[（(]\s*(?:我)?推荐[^）)]*[)）]|[（(]\s*recommended[^）)]*[)）]/gi, '').replace(/^\s*(?:选项|方案|option)?\s*\[?(?:(?:\d{1,2})?[A-Ea-e]|\d{1,2})\]?\s*(?=[（(【「『“"：:.、)）|｜—-]|\s)/i, '').replace(/[\s\p{P}\p{S}]/gu, '').toLowerCase();
function replyLines(body) {
  const out = [];
  const add = (nodes, li, n = 0) => {
    const raw = nodes.map(x => x.textContent).join('').trim();
    const explicit = /^(?:选项|方案|option)\s*([A-Ea-e])(?=\s*[（(【「『“"：:.、)）|｜—-])/i.exec(raw)?.[1].toUpperCase() || '';
    if (raw) out.push({ nodes, li, key: explicit || (li && n ? String(n) : lineKey(raw)), text: bareText(raw) });
  };
  for (const e of body.querySelectorAll('li, p')) {
    if (e.closest('blockquote, table, pre, .quotebox, .issue')) continue;
    if (e.tagName === 'LI') {
      const own = [...e.childNodes].filter(x => !/^(?:UL|OL)$/.test(x.nodeName));
      const ol = e.parentElement.tagName === 'OL' && e.parentElement;
      add(own, e, ol ? (ol.start || 1) + [...ol.children].filter(x => x.tagName === 'LI').indexOf(e) : 0);
    } else if (!e.closest('li')) {
      let line = [];
      for (const n of [...e.childNodes, null]) { if (n && n.nodeName !== 'BR') { line.push(n); continue; } if (line.length) add(line, null); line = []; }
    }
  }
  return out;
}
// 每组选项从后往前对：几个选项按先后各占一行、挨在同一个列表（段落）里，且在下一题的前面。有一个对不上、或几个选项写在一行里的，这一组不算，照旧用底下的按钮。
// 回 [Line[] | null]，跟 groups 一一对应
function placeReplies(lines, groups) {
  const out = groups.map(() => null);
  let hi = lines.length;
  for (let g = groups.length - 1; g >= 0; g--) {
    const opts = groups[g].options.map(o => { const m = /^(?:选\s*)?((?:\d{1,2})?[A-Ea-e]|\d{1,2})\s*[：:.]\s*(.*)$/s.exec(o.send); return { key: m?.[1].toUpperCase() || '', text: bareText(m ? m[2] : o.send) }; });
    if (opts.length < 2) continue;
    const got = [];
    let at = hi;
    for (let k = opts.length - 1; k >= 0; k--) {
      const { key, text } = opts[k];
      for (at--; at >= 0; at--) {
        const l = lines[at];
        if (!l.li && !l.key) continue;   // 段落里没有编号的一行是正文
        if (key ? l.key === key && (l.text.startsWith(text) || text.startsWith(l.text)) : l.text.startsWith(text)) break;
      }
      if (at < 0) break;
      got.unshift(lines[at]);
    }
    if (got.length !== opts.length || opts.some(o => !o.text)) continue;
    const home = l => (l.li ? l.li.parentElement : l.nodes[0].parentElement);
    // 选项前面没缩进的列表会各成一个 ul：同一个父级下也算挨着
    if (new Set(got.map(l => !!l.li)).size > 1 || new Set(got.map(l => (l.li ? home(l).parentElement : home(l)))).size > 1) continue;
    out[g] = got;
    hi = lines.indexOf(got[0]);
  }
  return out;
}
let qPlaced = [];   // 画在正文里的，重画前要还原：[还原函数]
const unplaceReplies = () => { for (const f of qPlaced.splice(0).reverse()) f(); };
// 一行变成能点的样子（或看得出当时选了它的样子）。回 { row, dot }：row 是整行，dot 是前面的圆点（键盘和读屏用它）
function dressLine(line, undo) {
  let row = line.li;
  if (!row) {
    row = el('span', 'qline'); line.nodes[0].before(row); row.append(...line.nodes);
    undo.push(() => row.replaceWith(...row.childNodes));
  } else if (line.key && row.parentElement.tagName === 'OL') { row.dataset.n = line.key; undo.push(() => delete row.dataset.n); }
  row.classList.add('qopt');
  undo.push(() => { row.classList.remove('qopt', 'on', 'was', 'rec'); if (!row.className) row.removeAttribute('class'); });
  return row;
}
// 答过的那条：正文里标出当时选了哪个，不能再点。said 是用户紧接着说的那句（就是我们拼好发出去的格式）
function markAnswered(node, it, said) {
  const body = node?.querySelector('.aibody'); if (!body || !said || node.dataset.answered) return;
  const groups = quickRepliesFor(dropIssue(it.text));
  if (!groups.length) return;
  const many = groups.length > 1, rows = String(said).split('\n');
  const picks = groups.map((g, gi) => g.options.findIndex(o => (many ? rows[gi] === `${g.key}. ${g.title}：${o.send}` : said === (g.title ? `${g.title}：${o.send}` : o.send))));
  if (picks.every(p => p < 0)) return;
  node.dataset.answered = '1';
  placeReplies(replyLines(body), groups).forEach((ls, gi) => { if (ls && picks[gi] >= 0) dressLine(ls[picks[gi]], []).classList.add('was'); });
}
// 几道题点到一半时重画不丢：按这条回复记住已选的
let qPicked = { text: '', picks: {}, own: {} };
function syncQuickReplies() {
  unplaceReplies();
  qBox.remove();
  qBox.textContent = '';
  if (phase === 'run' || phase === 'ask' || pends.length) return;   // 刚答过、还没推回来的不再摆出来
  const lastIdx = items.findLastIndex(x => !x?.page);   // 「新页面」那一行垫在回复后面，不挡快捷回复
  const last = lastIdx >= 0 ? items[lastIdx] : null;
  if (!last || last.k !== 'ai') return;
  const groups = quickRepliesFor(dropIssue(last.text));
  if (!groups.length) return;
  if (qPicked.text !== last.text) qPicked = { text: last.text, picks: {}, own: {} };
  const T = t => (window.catboxT ? window.catboxT(t) : t);
  const sendText = async text => {
    if (offline) { alert('离线中，连上后再发'); return; }
    // 跟输入框里发的一样：当场画出带转圈的这句，推回来再换掉
    const pend = addPending(text, Date.now());
    const r = await sayNext(() => sendSaid(text));
    if (r?.ok) return sentOk(pend);
    dropPending(pend);
    syncQuickReplies();
    alert('没能发出去，请再试一次');
  };
  const many = groups.length > 1;
  const lines = replyLines(log.children[lastIdx - shown + olderOff()]?.querySelector('.aibody') || document.createElement('div'));
  const placed = placeReplies(lines, groups), inline = placed.some(Boolean);
  // 正文里点的先选中、再按「发送」：整行都能点，误碰一下不会直接发出去。只有一题又对不上正文的，按钮照旧一点就发
  const pick = many || inline;
  qBox.classList.toggle('many', many); qBox.classList.toggle('bar', inline);
  const go = el('button', 'qchip qsend', '发送'); go.type = 'button';
  const lack = el('span', 'qlack'); lack.setAttribute('role', 'status'); lack.translate = false;
  // 每题后面一个自己写的框：写了字就算这题的答案（选中的取消），点选项则清掉框里的字
  const answer = (g, gi) => (qPicked.own[gi] || '').trim() || g.options[qPicked.picks[gi]]?.send;
  const syncGo = () => {
    const left = groups.map((g, gi) => (answer(g, gi) ? '' : g.key || String(gi + 1))).filter(Boolean);
    go.disabled = left.length > 0;
    lack.textContent = !many ? '' : left.length ? T(`还差第 ${left.join('、')} 题`) : T('都选好了');
  };
  go.onclick = () => {
    if (go.disabled) return;
    if (many) sendText(groups.map((g, gi) => `${g.key}. ${g.title}：${answer(g, gi)}`).join('\n'));
    else sendText(groups[0].title ? `${groups[0].title}：${answer(groups[0], 0)}` : answer(groups[0], 0));
  };
  for (const [gi, g] of groups.entries()) {
    const spot = placed[gi], shows = [];
    const paint = () => shows.forEach((f, oi) => f(qPicked.picks[gi] === oi));
    const choose = oi => { qPicked.picks[gi] = oi; qPicked.own[gi] = ''; own.value = ''; paint(); syncGo(); };
    const own = el('input', 'qown');
    let row = qBox;
    if (spot) {
      for (const [oi, o] of g.options.entries()) {
        const line = dressLine(spot[oi], qPlaced), dot = el('button', 'qradio');
        dot.type = 'button'; dot.setAttribute('role', 'radio'); dot.setAttribute('aria-label', g.title ? `${g.title}：${o.send}` : o.send); dot.translate = false;
        line.classList.toggle('rec', !!o.rec);
        line.prepend(dot);
        // 点链接、复制钮、图、行里别的能点的，或正在选字，都不算选它；子列表里的说明点了也算
        const tap = e => {
          if (e.target !== dot && (e.target.closest('a, button, input, summary, img, video, .codebox') || String(getSelection() || '').trim())) return;
          choose(oi);
        };
        line.addEventListener('click', tap);
        qPlaced.push(() => { line.removeEventListener('click', tap); dot.remove(); });
        shows.push(on => { line.classList.toggle('on', on); dot.setAttribute('aria-checked', String(on)); });
      }
    } else {
      row = many || g.title ? el('div', 'qgroup') : qBox;
      if (row !== qBox) {
        const t = el('span', 'qtitle', g.key ? `${g.key}. ${g.title}` : g.title); t.translate = false;
        row.append(t);
        qBox.append(row);
      }
      for (const [oi, o] of g.options.entries()) {
        const b = el('button', `qchip${o.rec ? ' rec' : ''}`, o.label);
        b.type = 'button'; b.translate = false; b.title = o.send;   // 按钮放不下省略了的，悬停看全文；点了发的就是这段全文
        b.onclick = () => (pick ? choose(oi) : sendText(g.title ? `${g.title}：${o.send}` : o.send));
        if (pick) shows.push(on => b.setAttribute('aria-pressed', String(on)));
        row.append(b);
      }
    }
    own.type = 'text'; own.placeholder = T('其他'); own.translate = false; own.value = qPicked.own[gi] || '';
    own.oninput = () => {
      qPicked.own[gi] = own.value;
      if (pick && own.value.trim()) { delete qPicked.picks[gi]; paint(); }
      syncGo();
    };
    // 框包在表单里：回车（手机输入法的「发送」「→」键也算）就是提交；一点就发的那种，框后面跟一个发送键，写了字才出来
    const ownForm = el('form', 'qownf');
    own.enterKeyHint = 'send';
    const picking = imeGuard(own);
    own.addEventListener('keydown', e => {
      if (e.key === 'Enter' && picking(e)) e.preventDefault();
    });
    ownForm.onsubmit = e => {
      e.preventDefault();
      if (picking() || !own.value.trim()) return;
      if (!pick) return sendText(g.title ? `${g.title}：${own.value.trim()}` : own.value.trim());
      go.click();
    };
    ownForm.append(own);
    if (!pick) {
      const ownGo = el('button', 'qownsend'); ownGo.type = 'submit'; ownGo.setAttribute('aria-label', '发送'); ownGo.title = '发送';
      ownGo.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 19V5M6 11l6-6 6 6"/></svg>';
      ownForm.append(ownGo);
      const sync = () => ownForm.classList.toggle('has', !!own.value.trim());
      own.addEventListener('input', sync); sync();
    }
    if (spot) {
      // 自己写的框紧跟在这题最后一个选项下面
      const lastOne = qPlaced.length && spot.at(-1), at = lastOne.li || lastOne.nodes[0].parentElement, wrap = el(lastOne.li ? 'li' : 'span', 'qownli');
      wrap.append(ownForm); at.after(wrap); qPlaced.push(() => wrap.remove());
    } else row.append(ownForm);
    paint();
  }
  syncGo();
  if (pick) { if (inline) { const bar = el('div', 'qbar'); bar.append(lack, go); qBox.append(bar); } else qBox.append(go); }
  const stick = nearBottom();
  log.append(qBox);
  if (stick) scrollBottom();
}
// 只画最近一段：一打开（或重连拿到整份）只画最后 SHOW_FIRST 条，往上滑到顶时从手上的条目里再补 SHOW_MORE 条，
// 手上的都画完了才去平台档案取更早的（loadOlder）。长对话（几百条）不再一次画满，切过来不卡。
// shown = 画出来的第一条在 items 里的序号；log 的子元素按「序号 - shown」对（最上面的 olderBox 跳过）
const SHOW_FIRST = 20, SHOW_MORE = 30;
let shown = 0;
function itemNode(i) {
  const node = view(items[i]);
  if (items[i].k === 'ai' && items[i + 1]?.k === 'me') markAnswered(node, items[i], items[i + 1].text);
  if (items[i].k === 'ask' && items[i].id) { node.dataset.ask = items[i].id; if (items[i].done) answering.delete(items[i].id); else markAnswering(node, items[i].id); }
  return node;
}
function draw(i) {
  if (i < shown) return;
  const stick = nearBottom();
  const node = itemNode(i);
  qBox.remove(); pendBox.remove();
  log.querySelector(':scope > .welcome')?.remove();
  const old = log.children[i - shown + olderOff()];
  if (old) old.replaceWith(node); else log.append(node);
  if (items[i].k === 'me' && items[i - 1]?.k === 'ai' && i > shown) { unplaceReplies(); markAnswered(node.previousElementSibling, items[i - 1], items[i].text); }
  if (pendBox.childElementCount) log.append(pendBox);
  syncQuickReplies();
  if (!syncWelcome() && stick) scrollBottom();
}
// 刚发出去、服务器还没推回来的那几句：先画在最底下（半透明、带个小转圈），推回来那条到了就换掉；网络慢时不会像没发出去
// 不占条目的位置（draw 按序号对 log 的子元素），每次画完挪回最底下
const sameSend = (a, b) => String(a || '').trim() === String(b || '').trim();
function addPending(text, at) {
  const row = el('div', 'row me sending');
  meView(row, { k: 'me', text, at });
  const acts = row.querySelector('.msgacts'); if (acts) acts.prepend(el('span', 'spin cb-loading inline')); else row.querySelector('.sent')?.append(el('span', 'spin cb-loading inline'));
  const p = { text, at, row, ok: false };
  pends.push(p); pendBox.append(row);
  qBox.remove(); log.querySelector(':scope > .welcome')?.remove();
  log.append(pendBox);
  scrollBottom();
  return p;
}
// 发一句：没回音不等于没送到，同一句再发时带原来的编号，电脑收过就不说第二遍；屏上已经出现了的，再发就是真要再说一遍
let unsure = null;
const newMid = () => `say-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
const okMids = [];   // 这一页刚发成的几句：存进待交箱的那句补交时，它们不算「对话又有了新进展」
// 没回音的（服务在重启、网络断了一下）：带着原来的编号交给待交箱，连上自动补交；其实送到了的，电脑认编号不说第二遍。
// 页面正在关、无痕对话、没有待交箱的存不了，回 false，话照旧放回输入框
async function holdUnsure(text, after) {
  const top = holder(), u = unsure;
  if (!top || !u || u.text !== text || leaving || LOCAL || noHold() || new Blob([text]).size > LONG_TEXT) return false;
  try { await top.catboxSay({ id: params.get('id') || '', text, after, opId: u.mid, mine: [...okMids] }); } catch { return false; }
  unsure = null;
  return true;
}
// 前面还有等着补交的：后说的跟着排，不抢到前面
const heldAhead = () => { const top = holder(); return !!top && !LOCAL && !noHold() && top.catboxOutbox.messages(params.get('id') || '').some(m => !['held', 'ask', 'lost', 'bad'].includes(m.state)); };
async function sendSaid(text) {
  // Agent 没在运行：先重开，真起来了再发；还是起不来的话留在框里
  if (down) { const up = new Promise(r => downWaits.push(r)); if (!stream && !joining) void join({ retry: true }); if (!(await up)) return new Response('{}', { status: 409 }); }
  await tuned();
  const mid = unsure?.text === text && !items.some(x => x?.mid === unsure.mid) ? unsure.mid : newMid();
  const sendApi = () => post('api/agent/send', { text, mid }).catch(() => null);
  let r = await sendApi();
  // 刚切完 Agent 或会话刚好被收：先打开再按同一 mid 重发一次，避免竞态 404（页面藏着或打开失败不再盲发）
  if (r?.status === 404 && !hidden()) {
    await join({ quiet: true, retry: true }).catch(() => null);
    if (!hidden() && !down) r = await sendApi();
  }
  // 还没打开完人就切走了：页面不接推送，只叫电脑把这段打开，再按同一 mid 发出去
  if (r?.status === 404 && !down) {
    const up = await post('api/open', { page: 'chat', bg: true }, 'application/json', {}, typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? { signal: AbortSignal.timeout(OPEN_TIMEOUT_MS) } : {}).catch(() => null);
    if (!up) r = null;
    else if (up.ok) r = await sendApi();
  }
  if (r?.ok) { okMids.push(mid); okMids.splice(0, okMids.length - 20); }
  unsure = !r || r.status >= 500 ? { text, mid } : null;
  // 回音丢了，但推送已经把这句带回来了：就是送到了，别把字放回框里让人再发一遍
  if (unsure && items.some(x => x?.mid === mid)) { unsure = null; return new Response('{}'); }
  return r;
}
// 几句按说的先后送：前一句有了回音才送下一句（发之前要等定位的，后说的不许抢到前面）
let sayLine = Promise.resolve();
const sayNext = fn => {
  const job = sayLine.then(fn);
  sayLine = Promise.race([job.catch(() => null), new Promise(r => setTimeout(r, 15000))]);   // 一直没回音的不挡着后面的
  return job;
};
// 电脑收下了：去掉转圈，等推回来那条换掉
function sentOk(p) { p.ok = true; p.row.classList.remove('sending'); p.row.querySelector('.spin')?.remove(); }
function dropPending(p) { const i = pends.indexOf(p); if (i >= 0) pends.splice(i, 1); p.row.remove(); if (!pends.length) pendBox.remove(); }
// 推回来一条「我」：对上的那句收掉
// 外壳问：现在换成新版对话页会不会打断人（草稿存在设备上，重载不丢字）：在打字、有正在发的、在录音或在传附件时先不换
// 只在内存里、重载就没了的：没发完的话、正在录或等着转字的音、没传上去的附件
window.catboxHolding = () => pends.length > 0 || rec?.state === 'recording' || !!micBtn.dataset.wait || voiceQ.length > 0 || voiceBad.length > 0 || attached.some(a => !a.file && !(a.bad && !a.src));
window.catboxCanReload = () => !window.catboxHolding() && !composing && !(document.activeElement === text && document.hasFocus());
function settlePending(it) { const p = pends.find(x => sameSend(x.text, it?.text)); if (p) dropPending(p); }
// 重画：同一段（第一条没变）往上翻开过的接着保留，换了一段就回到只画最后一截
let shownFirst = 0;
function drawAll() {
  const first = firstAt(), tail = Math.max(0, items.length - SHOW_FIRST);
  shown = first && first === shownFirst ? Math.min(shown, tail) : tail;
  shownFirst = first;
  log.replaceChildren(); keepOlder();
  const frag = document.createDocumentFragment();
  for (let i = shown; i < items.length; i++) frag.append(itemNode(i));
  log.append(frag);
  if (pendBox.childElementCount) log.append(pendBox);
  syncQuickReplies();
  if (syncWelcome()) { log.scrollTop = 0; lastTop = 0; atEnd = true; }
  else scrollBottom();
  fillUp();
}
// 内容没变、只是样子要跟着换（技能清单到了）：重画完停在原来看的地方
let slashNames = '';
function drawKeep() {
  const top = log.scrollTop, end = log.scrollHeight - top - log.clientHeight < 40;
  drawAll();
  if (!end) { log.scrollTop = top; lastTop = log.scrollTop; atEnd = false; }
}
// 往上补手上还没画的那几条，停在原来看的那一条上
function showMore() {
  if (shown <= 0) return false;
  const from = Math.max(0, shown - SHOW_MORE), frag = document.createDocumentFragment();
  for (let i = from; i < shown; i++) frag.append(itemNode(i));
  const h = log.scrollHeight, top = log.scrollTop;
  shown = from;
  log.insertBefore(frag, log.children[olderOff()] || null);
  keepOlder();
  log.scrollTop = top + (log.scrollHeight - h);
  lastTop = log.scrollTop;
  return true;
}
// 画出来的不够一屏（滑不动就触发不了往上取）：补到能滑为止
function fillUp() { while (shown > 0 && log.scrollHeight <= log.clientHeight + 120) showMore(); }
// —— 往上滑到顶接着取更早的：重开后对话页只带最近一段，再往前的从平台档案（/api/chat/older）一页页取，画在最上面一块里；
// 这一块不占条目的序号（draw 按序号对 log 的子元素，跳过它）。清空过、条目整个换了（第一条不是取的时候那条了）就扔掉 ——
const olderBox = el('div', 'older');
let olderItems = [], olderMore = true, olderBusy = false, olderAnchor = 0;
const olderOff = () => (olderBox.parentNode === log ? 1 : 0);
const firstAt = () => Number(items.find(x => Number(x?.at))?.at) || 0;
function keepOlder() {
  if ((olderItems.length || !olderMore) && firstAt() !== olderAnchor) { olderItems = []; olderMore = true; olderAnchor = 0; olderBox.replaceChildren(); }
  if (shown === 0 && (olderItems.length || olderBusy)) log.prepend(olderBox); else olderBox.remove();
}
async function loadOlder(limit = 50) {
  if (!TALK || olderBusy || !olderMore || shown > 0 || !talked()) return;
  const anchor = firstAt();
  const before = Number(olderItems[0]?.at) || anchor;
  if (!before) return;
  olderBusy = true;
  const spin = el('div', 'olderspin cb-loading');
  olderBox.prepend(spin); if (!olderOff()) log.prepend(olderBox);
  const j = await fetch(`/api/chat/older?id=${encodeURIComponent(TALK)}&before=${before}&limit=${limit}`).then(r => (r.ok ? r.json() : null)).catch(() => null);
  spin.remove();
  olderBusy = false;
  if (!j || firstAt() !== anchor) { keepOlder(); return; }   // 没连上下回滑到顶再取；取的时候条目整个换了就不要了
  const got = Array.isArray(j.items) ? j.items : [];
  olderMore = !!j.more && got.length > 0;
  olderAnchor = anchor;
  if (!got.length) { keepOlder(); return; }
  olderItems = [...got, ...olderItems];
  const h = log.scrollHeight, top = log.scrollTop;
  const frag = document.createDocumentFragment();
  for (const it of got) frag.append(view(it));
  olderBox.prepend(frag);
  keepOlder();
  log.scrollTop = top + (log.scrollHeight - h);   // 停在原来看的那一条上，不跳
  lastTop = log.scrollTop;
}
// 左栏搜到的那一句：翻到它、亮一下。手上没有的接着往前取，最多取四千条；取的时候又来了别的要跳的，前一个作罢
let jumpAt = null, jumped = null;
async function jumpTo(want) {
  jumpAt = want; want.since ||= Date.now();
  if (!items.length) return;   // 记录还没到（刚打开时先来一份空的）：到了再跳（connect 里的 reset）
  const same = x => x?.k === want.k && Number(x.at) === want.at;
  let node = null;
  for (let n = 0; n < 24 && jumpAt === want; n++) {
    const i = items.findIndex(same);
    if (i >= 0) { while (shown > i && showMore()); node = log.children[i - shown + olderOff()]; break; }
    const o = olderItems.findIndex(same);
    if (o >= 0) { node = [...olderBox.children].filter(c => c.classList.contains('row'))[o]; break; }
    while (showMore());
    if (olderBusy) { await new Promise(r => setTimeout(r, 60)); continue; }
    if (!olderMore || (Number(olderItems[0]?.at) || firstAt()) < want.at) break;
    await loadOlder(200);
  }
  if (jumpAt !== want) return;
  // 比手上最后一条还新：手上的是以前存的，或推送早断了。留着，等最新的到了再跳（connect 里的 reset），只多等一回
  if (!node && !want.waited && want.at > Number(items.at(-1)?.at || 0)) { want.waited = true; if (gotReset) void join({ quiet: true }); return; }
  jumpAt = null; jumped = node ? { ...want, since: 0, until: Date.now() + 3000 } : null;
  window.parent.postMessage({ catbox: 'jumped' }, '*');
  if (!node) return;
  atEnd = false;
  log.scrollTop += node.getBoundingClientRect().top - log.getBoundingClientRect().top - Math.max(20, (log.clientHeight - node.offsetHeight) / 3);
  lastTop = log.scrollTop;
  for (const x of log.querySelectorAll('.found')) x.classList.remove('found');
  void node.offsetWidth; node.classList.add('found');
}
// 贴底跟随态先于 showMore/loadOlder 更新，避免滑到顶补老记录改回 scrollTop 后错失「已离开底部」的状态
log.addEventListener('scroll', () => {
  const top = log.scrollTop;
  const close = log.scrollHeight - top - log.clientHeight < 40;
  // 只有用户真往上滑（top 变小）或原本就不在底部时才更新 atEnd：避免图片刚撑高、程序滚底排队的 scroll 事件晚到时误把跟随态翻成 false
  if (close || !atEnd || top < lastTop) atEnd = close;
  lastTop = top;
}, { passive: true });
log.addEventListener('scroll', () => { if (log.scrollTop < 120 && log.scrollHeight > log.clientHeight && !jumpAt && !showMore()) void loadOlder(); }, { passive: true });
// 有公开版的项目在空对话中显示开场内容。
const TALK = params.get('id') || '';
const HOME = TALK === 'catbox';
let welcome = null;
const talked = () => items.some(x => x && x.k !== 'note');
const welcomeJson = url => fetch(url).then(r => r.ok ? r.json() : null).catch(() => null);

async function tryWelcome(action, repo, button, status) {
  const draft = value => fillDraft(window.catboxT(value).replace('{repo}', () => repo));
  if (!Object.hasOwn(action, 'template')) {
    draft(action.prompt || action.label);
    return;
  }
  const { template } = action;
  if (template) {
    button.disabled = true;
    status.replaceChildren(el('span', 'cb-loading inline'));
    const result = await welcomeJson('/api/templates');
    if (!button.isConnected) return;
    status.replaceChildren();
    button.disabled = false;
    if (!Array.isArray(result?.templates)) {
      status.textContent = '没连上，稍后再试';
      return;
    }
    if (!result.templates.some(t => t.id === template)) {
      draft(action.install);
      return;
    }
  }
  window.parent.postMessage({ catbox: 'new-chat', template, ...(action.child ? { child: true } : {}) }, '*');
}

// 图标取不到：换成 spare，再不行就不放，不留一个破图
function welcomeLogo(src, className, spare = '') {
  const image = el('img', className);
  image.alt = '';
  image.onerror = () => { if (spare && image.getAttribute('src') !== spare) image.src = spare; else image.remove(); };
  image.src = src;
  return image;
}

function welcomeRepo(url) {
  const link = el('a', 'welcome-repo', url);
  link.href = url;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.translate = false;
  return link;
}

function welcomeSection() {
  const section = el('section', 'welcome');
  if (welcome.logo) section.append(welcomeLogo(welcome.logo, 'welcome-logo', welcome.spareLogo));
  section.append(el(welcome.detail ? 'h2' : 'p', 'welcome-intro', welcome.intro));
  if (welcome.detail) section.append(el('p', 'welcome-detail', welcome.detail));
  if (welcome.repo) section.append(welcomeRepo(welcome.repo));

  if (HOME) section.append(el('div', 'start-spot'));
  const actions = el('ul', 'welcome-actions');
  const status = el('p', 'welcome-status');
  status.setAttribute('role', 'status');
  for (const action of welcome.actions) {
    const row = el('li', 'welcome-action');
    if (action.logo) row.append(welcomeLogo(action.logo, 'welcome-action-logo'));
    const content = el('div', 'welcome-action-content');
    const button = el('button', '', action.label);
    button.type = 'button';
    button.onclick = () => void tryWelcome(action, action.repo || welcome.repo, button, status);
    content.append(button);
    if (action.description) content.append(el('p', 'welcome-description', action.description));
    if (action.repo) content.append(welcomeRepo(action.repo));
    row.append(content);
    actions.append(row);
  }
  section.append(el('p', 'welcome-label', '试试这些'), actions, status);
  return section;
}

// 第一次用的清单（core/start-steps.mjs），只在「猫窝」里：空对话时排在欢迎词下面，聊起来以后收成输入框上面的一条，点开看
const START = {
  agent: ['登录 Agent', '用你自己的账号，Claude、Codex 都行', () => { if (tune?.models?.length) openModelDialog(); else openSet('agent'); }],
  chat: ['建第一段对话', '每件事一段，各有各的资料和页面', () => window.parent.postMessage({ catbox: 'new-chat', template: '' }, '*')],
  phone: ['连上手机', '出门也能接着聊、看进度', () => openSet('conn', 'sec-devices')],
  backup: ['选备份放哪', '每小时存一份，电脑坏了也找得回', () => openSet('conn', 'sec-backup')],
};
const openSet = (tab, at = '') => window.parent.postMessage({ catbox: 'open-settings', tab, at }, '*');
var start = null, startOpen = false, startTimer = 0;
async function loadStart() {
  clearTimeout(startTimer);
  if (!HOME || LOCAL || document.hidden) return;
  const got = await welcomeJson('/api/start');
  if (got?.steps && JSON.stringify(got) !== JSON.stringify(start)) { start = got; drawStart(); }
  if (!got || got.show) startTimer = setTimeout(loadStart, 8000);   // 在别处做完一步，回来就打上勾
}
function startCard(folds) {
  const box = el('section', 'start'), head = el('div', 'start-head'), left = start.steps.filter(x => !x.done).length;
  const off = el('button', 'start-off', '不用了'); off.type = 'button';
  off.onclick = async () => {
    off.disabled = true; off.replaceChildren(el('span', 'cb-loading inline'));
    const got = await fetch('/api/start', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' }, body: '{"off":true}' }).then(r => (r.ok ? r.json() : null)).catch(() => null);
    if (got) { start = got; drawStart(); return; }
    off.disabled = false; off.textContent = '没连上，再点一次';
  };
  if (folds) {
    const more = el('button', 'start-more'); more.type = 'button'; more.setAttribute('aria-expanded', String(startOpen));
    more.append(el('span', '', '开始用猫窝'), el('small', '', `还差 ${left} 步`));
    more.onclick = () => { startOpen = !startOpen; drawStart(); };
    head.append(more, off);
  } else head.append(el('p', 'welcome-label', '先做这几步'), off);
  box.append(head);
  if (folds && !startOpen) return box;
  const list = el('ol', 'start-list');
  for (const { id, done } of start.steps) {
    const [name, why, go] = START[id] || [];
    if (!name) continue;
    const row = el('li', done ? 'done' : ''), tick = el('i', 'start-tick'), b = el(done ? 'span' : 'button', 'start-go', name);
    tick.setAttribute('role', 'img'); tick.setAttribute('aria-label', done ? '做完了' : '还没做');
    if (!done) { b.type = 'button'; b.onclick = go; }
    row.append(tick, b, el('small', '', why)); list.append(row);
  }
  box.append(list);
  return box;
}
function drawStart() {
  const bar = $('startbar'), spot = log.querySelector(':scope > .welcome .start-spot'), show = !!start?.show, inBar = show && !spot && joined && talked();
  spot?.replaceChildren(...(show ? [startCard(false)] : []));
  if (!bar) return;
  const stick = nearBottom();
  bar.hidden = !inBar;
  bar.replaceChildren(...(inBar ? [startCard(true)] : []));
  if (stick) scrollBottom();
}
if (HOME) { addEventListener('focus', () => void loadStart()); document.addEventListener('visibilitychange', () => void loadStart()); setTimeout(loadStart, 0); }

function syncWelcome() {
  const drew = placeWelcome();
  if (start) drawStart();
  text.placeholder = holdHint();
  return drew;
}
function placeWelcome() {
  const old = log.querySelector(':scope > .welcome');
  const empty = joined && !talked() && !pends.length, wait = log.querySelector(':scope > .welcome-wait');
  // 欢迎文案还在读：空对话里先转圈
  if (!empty || !welcomeBusy) wait?.remove();
  else if (!wait) log.append(el('div', 'cb-loading cb-page welcome-wait'));
  if (!welcome || !empty) { old?.remove(); return false; }
  if (!old) log.append(welcomeSection());
  return true;
}

// 读失败（断线、服务在重启）的，下次连上时再读
var welcomeBusy = false, welcomeFailed = false;
async function loadWelcome() {
  if (welcomeBusy || welcome) return;
  welcomeBusy = true; welcomeFailed = false;
  await null;   // 页面脚本头一遍跑完再画
  syncWelcome();
  try { await readWelcome(); } finally { welcomeBusy = false; syncWelcome(); }
}
async function readWelcome() {
  const [config, tree] = await Promise.all([welcomeJson('/raw/catbox/web/chat-welcome.json'), HOME ? null : welcomeJson('/api/tree')]);
  if (!config?.catbox || (!HOME && !tree?.nodes)) { welcomeFailed = true; return; }
  const node = tree?.nodes?.find(n => n.id === TALK && !n.missing);
  const key = HOME ? 'catbox' : node?.welcomeKey || node?.template;
  if (!key || !Object.hasOwn(config, key)) return;
  const project = config[key];
  welcome = {
    ...project,
    logo: node?.icon || project.logo,
    spareLogo: project.logo || '',
    actions: project.actions.map(action => {
      const recommended = config[action.project];
      return recommended ? { ...action, logo: recommended.logo, repo: recommended.repo } : action;
    }),
  };
}
if (TALK) void loadWelcome();
// 在跑的时候输入框上方一个跳动的小点 + 跑了多久
// 这一轮从什么时候开始跑：以服务那边记的为准（刷新页面、换窗口看都接着数），服务的钟和这边差多少按 now 折算
let runSince = 0, runTick = 0, runBase = 0, stopping = false;
function takeRun(m) {
  if ('runAt' in m) runBase = m.runAt ? Date.now() - Math.max(0, (m.now || Date.now()) - m.runAt) : 0;
  if (runBase) runSince = runBase;
  if ('stopping' in m) stopping = !!m.stopping;
}
const runClock = ms => { const s = Math.floor(ms / 1000); return s >= 3600 ? `${Math.floor(s / 3600)}:${String(Math.floor(s / 60) % 60).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
function fgSummary() {
  let start = 0;
  for (let i = items.length - 1; i >= 0; i--) if (items[i]?.k === 'me') { start = i + 1; break; }
  let lastStep = '', total = 0, lastKind = '', hasAi = false;
  for (let i = start; i < items.length; i++) {
    const it = items[i];
    if (!it) continue;
    lastKind = it.k || lastKind;
    if (it.k === 'tools' && Array.isArray(it.list)) {
      total += Math.max(Number(it.n) || 0, it.list.length);
      const tail = it.list.at(-1);
      if (tail) lastStep = String(tail).replace(/\s+/g, ' ').trim();
    } else if (it.k === 'ai' && String(it.text || '').trim()) hasAi = true;
  }
  if (lastKind === 'tools' && lastStep) return { step: lastStep, total, raw: true };
  if (lastKind === 'ai' && hasAi) return { text: '正在回复', raw: false };
  return { text: '思考中…', raw: false };
}
function syncWorkWhat() {
  const w = $('workwhat');
  if (!w) return;
  const s = document.documentElement.hasAttribute('data-offline') ? { text: '离线，连上后看进度', raw: false } : fgSummary();
  w.replaceChildren();
  if (s.step) {
    w.translate = true;
    if (s.total > 1) w.append(document.documentElement.lang === 'en' ? `Step ${s.total} · ` : `第 ${s.total} 步 · `);
    stepLabel(w, s.step);
  } else {
    w.translate = !s.raw;
    w.textContent = !s.raw && window.catboxT ? window.catboxT(s.text) : s.text;
  }
  const bar = $('working');
  if (bar) bar.title = w.textContent;
}
function openRunDetail(focus = '') {
  const id = params.get('id') || '';
  if (!id) return;
  const u = `/raw/catbox/tabs/dev/waiting.html?id=${encodeURIComponent(id)}${focus !== '' ? `&focus=${encodeURIComponent(String(focus))}` : ''}`;
  openPopupPage(window.catboxT ? window.catboxT('运行详情') : '运行详情', u);
}
{
  const bar = $('working');
  if (bar) {
    bar.onclick = () => openRunDetail('fg');
    bar.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openRunDetail('fg'); } };
  }
}
function syncWorking(p) {
  if (p === 'run') {
    if (!runSince) runSince = runBase || Date.now();
    syncWorkWhat();
    const show = () => { $('worktime').textContent = runClock(Date.now() - runSince); };
    show();
    if (!runTick) runTick = setInterval(show, 1000);
  } else if (p !== 'ask') { runSince = 0; runBase = 0; stopping = false; clearInterval(runTick); runTick = 0; }
}
// 输入框上方显示本对话的测试、后台命令、Monitor、子 Agent、定时回来和资源排队。
// 打开时、切回这段对话时、重连时、测试状态变动时和每一轮干完时取一次；还有在等的，隔 10 秒再看一眼，等完了这一行自己收掉。
// 一轮刚干完时后台任务可能还没记上：没看到在等的，过一会儿再看两眼（BG_RETRY）
var bgTimer = 0, bgPhase = null, bgSeq = 0;
// 测试可以先在页面上放 window.CATBOX_BG_RETRY 把间隔调短
var BG_NAME = { wake: '定时回来', lock: '等资源', restart: '等对话忙完再重启' }, BG_RETRY = Array.isArray(window.CATBOX_BG_RETRY) ? window.CATBOX_BG_RETRY : [2000, 6000];
// 在外壳里开一个盖住整个 App 的弹窗装这个页面；单独打开时开新标签
function openPopupPage(title, url) {
  if (window.parent && window.parent !== window) window.parent.postMessage({ catbox: 'popup', title, url }, '*');
  else window.open(url, '_blank', 'noopener');
}
async function loadWaiting(retry = []) {
  clearTimeout(bgTimer); bgTimer = 0;
  const box = $('bgwait'), id = params.get('id') || '';
  if (!box || !id) return;
  // 页面藏着不取，看得见了再取
  if (document.hidden || hidden()) return;
  const seq = ++bgSeq;
  const j = await fetch(`/api/chat/waiting?id=${encodeURIComponent(id)}`).then(r => (r.ok ? r.json() : null)).catch(() => null);
  if (seq !== bgSeq) return;
  // 没读到（服务正在重启、断了一下）：留着原样，过一会儿再读，不当成后台没活
  if (!j) { bgTimer = setTimeout(loadWaiting, 10000); return; }
  const list = Array.isArray(j?.items) ? j.items : [];
  box.replaceChildren();
  if (list.length) {
    const hasTest = list.some(it => it.kind === 'test');
    box.classList.toggle('testing', hasTest);
    box.classList.add('clickable');
    box.onclick = () => openRunDetail();
    box.append(el('i', 'cb-loading inline'), el('span', 'bglabel', hasTest ? '后台 · 测试中' : '后台'));
    const agents = list.map((it, idx) => ({ it, idx })).filter(x => x.it.kind === 'agent');
    let agentShown = false;
    list.forEach((it, idx) => {
      if (it.kind === 'agent') {
        if (agentShown) return;
        agentShown = true;
        const one = el('button', 'bgitem link');
        one.type = 'button';
        one.onclick = e => { e.stopPropagation(); openRunDetail(idx); };
        const countLabel = `${agents.length} 个子 Agent`;
        one.append(el('b', '', countLabel));
        const names = agents.map(a => {
          const n = String(a.it.name || '').trim(), tk = String(a.it.task || '').trim();
          return n && tk && n !== tk ? `${n} · ${tk}` : (n || tk);
        }).filter(Boolean);
        const brief = names[0] ? `${names[0]}${agents.length > 1 ? ' …' : ''}` : '';
        if (brief) { const w = el('span', '', brief); w.translate = false; one.append(w); }
        one.title = [countLabel, ...names].join(' · ');
        box.append(one);
        return;
      }
      // 资源排队可跳到占用资源的对话，其余打开对应的运行详情。
      const go = it.kind === 'lock' && it.chat
        ? e => { e.stopPropagation(); window.parent?.postMessage({ catbox: 'go', id: it.chat }, '*'); }
        : e => { e.stopPropagation(); openRunDetail(idx); };
      const one = el('button', 'bgitem link');
      one.type = 'button';
      one.onclick = go;
      // 平台自己的说法（后台命令、定时回来、提交档……）跟着界面语言换；任务内容、对话名照原样
      const kind = BG_NAME[it.kind] || it.name || '';
      if (kind) {
        const tag = el('b', '', kind);
        one.append(tag);
      }
      const rawWhat = it.kind === 'lock' ? [it.name, it.task].filter(Boolean).join(' · ') : it.task;
      const what = it.kind === 'test' && rawWhat && window.catboxT
        ? rawWhat.split('、').map(s => window.catboxT(s)).join(document.documentElement.lang === 'en' ? ', ' : '、')
        : rawWhat;
      if (what && what !== kind) { const w = el('span', '', what); w.translate = false; one.append(w); }
      one.title = [kind, what && what !== kind ? what : ''].filter(Boolean).join(' · ');
      box.append(one);
    });
    box.append(el('span', 'bgmore', '›'));
    bgTimer = setTimeout(loadWaiting, 10000);
  } else {
    box.classList.remove('testing', 'clickable');
    box.onclick = null;
    if (retry.length) bgTimer = setTimeout(() => loadWaiting(retry.slice(1)), retry[0]);
  }
  box.hidden = !list.length;
  hasBgWaiting = list.length > 0;
  syncStuckBar();
}
// 切换模型 / Agent 提示条：处于等待本轮/后台任务结束，或正在切换底层进程时显示
var serverSwitching = null, localSwitching = null;
var pickPending = false, pickSeq = 0;
var tuneWaits = [];
const clearPickPending = () => { pickPending = false; for (const r of tuneWaits.splice(0)) r(); };
// 刚点了换 Agent/模型，请求还在路上：新发的消息等切换落定后再送，杜绝切换与发消息的竞态冲突；超时后一并解锁避免卡死
const tuned = () => pickPending ? new Promise(r => {
  tuneWaits.push(r);
  setTimeout(() => {
    if (!pickPending) return;
    localSwitching = null; clearPickPending(); showSwitching();
    for (const b of [vendorBox, modelBox, $('model-btn')]) if (b) b.disabled = false;
  }, 10000);
}) : null;
// 本页刚点的：sending（电脑还没回）→ done（记下了，说一声，几秒后收起）；电脑推来的「等这一轮结束」接着显示
let doneTimer = 0, pickedAt = -Infinity;
function pickedDone() {
  pickedAt = performance.now();
  // 换一家要等这一轮说完；同一家换模型强度能不能当场用上由电脑说（要等的它会推「等这一轮结束」）
  const { label = '', cross = false } = localSwitching || {};
  localSwitching = { label, state: 'done', busy: cross && (phase === 'run' || phase === 'ask') };
  clearTimeout(doneTimer);
  doneTimer = setTimeout(() => { if (localSwitching?.state === 'done') { localSwitching = null; showSwitching(); } }, 4000);
}
function takeSwitching(sw) {
  serverSwitching = sw || null;
  if (serverSwitching?.state === 'wait' && localSwitching?.state !== 'sending') localSwitching = null;
  showSwitching();
}
// 本页已经说过换好了的：电脑在后面真起新的那几秒不再转圈
const shownSwitching = () => localSwitching || (serverSwitching?.state === 'switching' && performance.now() - pickedAt < 60000 ? null : serverSwitching);
function showSwitching(sw = shownSwitching()) {
  const box = $('switching');
  if (!box) return;
  box.replaceChildren();
  if (!sw) { box.hidden = true; return; }
  if (sw.state === 'sending' || sw.state === 'done') {
    const done = sw.state === 'done', what = el('span', 'barwhat'), lbl = el('span', '', window.catboxT ? window.catboxT(sw.label) : sw.label);
    lbl.translate = false;
    what.append(el('span', '', done && sw.busy ? '这一轮结束后换成' : done ? '下一句起用' : '正在换成'), document.createTextNode(' '), lbl);
    box.append(done ? el('i', 'okmark') : el('i', 'cb-loading inline'), el('span', 'barlabel', done ? (sw.busy ? '记下了' : '换好了') : '切换中'), what);
    box.hidden = false;
    return;
  }
  const isNow = sw.state === 'switching';
  box.append(el('i', 'cb-loading inline'), el('span', 'barlabel', isNow ? '切换中' : '等待切换'));
  const what = el('span', 'barwhat');
  const prefix = isNow ? (sw.label ? '正在切换到' : '正在切换模型…') : (sw.reason === 'bg' ? '后台任务结束后换成' : '本轮结束后换成');
  what.append(el('span', '', prefix));
  if (sw.label) { const lbl = el('span', '', window.catboxT ? window.catboxT(sw.label) : sw.label); lbl.translate = false; what.append(document.createTextNode(' '), lbl); }
  box.append(what);
  box.hidden = false;
}
let hiddenSince = 0, bgDiscTimer = 0;
const BG_DISCONNECT_MS = 30000;
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    hiddenSince = Date.now();
    // 手机息屏或切到后台超过 30 秒主动释放 SSE，避免半开 TCP 在服务端长期残留；回到前台时自动静默重连
    clearTimeout(bgDiscTimer);
    bgDiscTimer = setTimeout(() => { bgDiscTimer = 0; if (document.hidden) disconnect(); }, BG_DISCONNECT_MS);
    return;
  }
  clearTimeout(bgDiscTimer); bgDiscTimer = 0;
  if (!hidden() && bgPhase !== 'gone') void loadWaiting();
  // 手机切后台/锁屏回来，WebView 的 EventSource TCP 可能已半死不活、漏掉别端新消息：静默重连一次拉全量比对（无变化不闪烁）
  if (!hidden() && !offline && !joining && (hiddenSince > 0 || !stream)) {
    hiddenSince = 0;
    void join({ quiet: joined > 0 });
  }
});
if ('BroadcastChannel' in window) {
  const waitBus = new BroadcastChannel('catbox-events');
  let waitBusTimer = 0;
  waitBus.onmessage = e => {
    if (e.data?.topic === 'tools') void voiceInstalled();   // 切走了、熄着屏也接着转
    if (document.hidden || hidden()) return;
    const topic = e.data?.topic;
    if (topic === 'tests' || topic === 'procs') {
      clearTimeout(waitBusTimer); waitBusTimer = 0;
      void loadWaiting();
    } else if (topic === 'tree') {
      if (!waitBusTimer) waitBusTimer = setTimeout(() => { waitBusTimer = 0; if (!document.hidden && !hidden()) void loadWaiting(); }, 800);
    }
  };
}
// 点了发送，等录音转完字、附件传完就发出去
let sendAfterRec = false, sendAfterUp = false;
function setPhase(p, { checkWaiting = false } = {}) {
  // 头一回拿到状态、重连拿到整份、或者一轮干完了：看看后台还在等什么（含正在跑的测试）
  const ended = bgPhase === 'run' || bgPhase === 'ask';
  if (p !== 'gone' && (checkWaiting || (p !== 'run' && p !== 'ask' && (bgPhase === null || ended)))) {
    void loadWaiting(ended && p !== 'run' && p !== 'ask' ? BG_RETRY : []);
  }
  bgPhase = p;
  syncWorking(p);
  // 在跑的小标签占一行，出现/消失时对话框高度变了，原来在最底下就继续贴底
  const stick = log.scrollHeight - log.scrollTop - log.clientHeight < 40;
  phase = p;
  document.documentElement.dataset.phase = p;
  if (stick && !log.querySelector(':scope > .welcome')) scrollBottom();
  // 在录音或在转文字时按钮一律是发送（点了停录、等字出来一起发），不是停下
  const mb = $('mic'), voice = !!(mb?.dataset.rec || mb?.dataset.wait);
  const pend = (sendAfterRec && !!mb?.dataset.wait) || (sendAfterUp && attached.some(a => !a.file && !a.bad));
  const stop = (p === 'run' || p === 'ask') && !text.value.trim() && !attached.length && !skillPick && !voice;
  go.classList.toggle('stop', stop);
  go.classList.toggle('stopping', stop && stopping);
  go.classList.toggle('pending', pend);
  go.setAttribute('aria-label', stop ? '停' : '发送');
  syncQuickReplies();
}

// —— 接上对话：没有就开一个；断了过一会儿重新接。藏在后台的框（data-off）断开推送，免得几个框把浏览器的 6 条同源连接占满 ——
const hidden = () => { try { return !!window.frameElement?.hasAttribute('data-off'); } catch { return false; } };
const cover = $('cover'), coverText = cover.querySelector('p'), coverBtn = cover.querySelector('button');
const reconnBar = $('reconnbar');
const RECONN_SHOW_MS = 3000, SLOW_VEIL_MS = 10000, OPEN_TIMEOUT_MS = 15000, STREAM_WAIT_MS = 12000;
let veilTimer = 0, slowVeilTimer = 0, streamWaitTimer = 0, loadingVeil = false, disconnectedAt = 0, reconnBarTimer = 0;
const hasDraft = () => {
  const box = $('text');
  if ((box?.value || '').trim() || attached.length > 0 || pends.length > 0 || !!skillPick) return true;
  try { return !!readDraft(); } catch { return false; }
};
function syncReconnBar() {
  if (!reconnBar) return;
  const show = disconnectedAt > 0 && !offline && !hidden() && (Date.now() - disconnectedAt >= RECONN_SHOW_MS);
  reconnBar.hidden = !show;
}
function markDisconnect() {
  if (!disconnectedAt) disconnectedAt = Date.now();
  if (offline || hidden()) { syncReconnBar(); return; }
  const left = RECONN_SHOW_MS - (Date.now() - disconnectedAt);
  if (left <= 0) {
    clearTimeout(reconnBarTimer); reconnBarTimer = 0;
    syncReconnBar();
  } else if (!reconnBarTimer) {
    reconnBarTimer = setTimeout(() => { reconnBarTimer = 0; syncReconnBar(); }, left);
  }
}
function clearDisconnect() {
  disconnectedAt = 0;
  clearTimeout(reconnBarTimer); reconnBarTimer = 0;
  if (reconnBar) reconnBar.hidden = true;
  if (reconnBar?.dataset.rescue) { delete reconnBar.dataset.rescue; reconnBar.querySelector('button')?.remove(); const t = '对话服务连接中断，正在重连…'; reconnBar.querySelector('span').textContent = window.catboxT ? window.catboxT(t) : t; }
}
function clearVeil() { clearTimeout(veilTimer); veilTimer = 0; clearTimeout(slowVeilTimer); slowVeilTimer = 0; cover.classList.remove('slow'); }
// 等着的时候（打开、恢复、加载记录、重连）只转圈不写字：veil(WAIT)；超过 SLOW_VEIL_MS 仍未连上时在转圈下方温和提示并给重试按钮，不干转圈
const WAIT = Symbol('wait');
function armSlowVeil() {
  clearTimeout(slowVeilTimer); slowVeilTimer = 0;
  if (cover.hidden || !cover.classList.contains('wait') || offline || hidden()) return;
  slowVeilTimer = setTimeout(() => {
    slowVeilTimer = 0;
    if (cover.hidden || !cover.classList.contains('wait') || offline || hidden()) return;
    const tr = s => (window.catboxT ? window.catboxT(s) : s);
    cover.classList.add('slow');
    if (gotReset) { coverText.textContent = tr('正在打开，稍等…'); return; }   // 连着呢，是 Agent 还没起好：不说连接慢、不叫人重试
    reportClient('chat-slow-veil', { id: params.get('id') || '', phase, gotReset, joining, stream: stream?.readyState ?? -1, items: items.length, offline, hidden: hidden() });
    coverText.textContent = tr('连接较慢，正在重连…');
    coverBtn.textContent = tr('重试');
    coverBtn.hidden = false;
    coverBtn.onclick = () => { void join({ retry: true }); };
  }, SLOW_VEIL_MS);
}
function veil(t, button, act) {
  delete cover.dataset.rescue; clearVeil(); loadingVeil = false;
  const wait = t === WAIT;
  if (wait && offline) { cover.hidden = true; return; }   // 离线时等不来：不盖着转圈，字照样能写、存着的看得到
  if (!wait) clearDisconnect();
  coverText.textContent = wait ? '' : t;
  cover.hidden = false;
  cover.classList.toggle('wait', wait);
  coverBtn.hidden = !button; coverBtn.textContent = button || ''; coverBtn.onclick = act || null;
  if (wait) armSlowVeil();
}
// 电脑上一个 Agent 都没装：说清要装什么、给能直接用的命令，装好登录后自己接上
function needAgent(win) {
  const tr = s => (window.catboxT ? window.catboxT(s) : s);
  mainFails = 0;
  if (!cover.hidden && cover.dataset.rescue === 'agent') { clearVeil(); return; }   // 又查了一遍还是没有：排着要盖的转圈撤掉，说明留着
  veil(`${tr('电脑上还没有 Agent')}\n${tr('猫窝用你自己的 Claude Code、Codex 或 Antigravity 干活。在电脑的终端里装好一个、登录，这里会自己接上。比如装 Claude Code：')}`, tr('装好了，再查一次'), async () => {
    coverBtn.setAttribute('aria-busy', 'true'); coverBtn.disabled = true;
    await Promise.all([join(), new Promise(r => setTimeout(r, 600))]);   // 查得再快也看得见它查过
    coverBtn.removeAttribute('aria-busy'); coverBtn.disabled = false;
    if (!cover.hidden && cover.dataset.rescue === 'agent') coverBtn.textContent = tr('还是没找到，再查一次');
  });
  cover.dataset.rescue = 'agent';
  const cmd = win ? 'powershell -c "irm https://claude.ai/install.ps1 | iex"' : 'curl -fsSL https://claude.ai/install.sh | bash';
  const line = el('code', 'covercmd', cmd), copy = el('button', 'covercopy', tr('复制'));
  line.translate = false; copy.type = 'button'; copy.onclick = () => void copyText(cmd, copy);
  const box = el('span', 'covercmds'); box.append(line, copy); coverText.append(box);
}
// —— Agent 起不来、自己退出了：不盖住整页，顶上一条写明原因、给「重新打开」；记录看得到，字照打，底下换一家也能点。
// down：null 没事；{ why } 停在这儿等用户。点了、发了话、换了一家都会重开，起好了才收起来 ——
const downBar = $('downbar');
let down = null, downSwitch = false, downWaits = [];   // downWaits：等它起来再发的话
const downEnd = up => { for (const f of downWaits.splice(0)) f(up); };
function setDown(why) {
  down = { why: String(why || '') };
  clearDisconnect(); clearVeil(); loadingVeil = false; cover.hidden = true; syncing(false);
  drawDown(); downEnd(false);
  void fillFromArchive();
}
function clearDown(up = false) { down = null; downBar.hidden = true; downEnd(up); }
function drawDown(opening = false) {
  const why = down.why, [title, say, acts] = [downBar.querySelector('b'), downBar.querySelector('.downwhy'), downBar.querySelector('.downacts')];
  title.textContent = why ? 'Agent 没在运行' : 'Agent 退出了';
  say.textContent = why;
  downBar.querySelector('.cb-loading').hidden = !opening;
  const again = el('button', '', opening ? '正在打开' : '重新打开');
  again.type = 'button'; again.disabled = opening;
  again.onclick = () => void join({ retry: true });
  const ag = /claude/i.test(why) ? 'claude' : /codex/i.test(why) ? 'codex' : (tune?.agent || '');
  const login = !opening && /登录过期|重新登录|还没登录/.test(why) && (ag === 'claude' || ag === 'codex');
  acts.replaceChildren(...(login ? [loginBtn(ag, /还没登录/.test(why) ? '去登录' : '重新登录')] : []), again);
  downBar.hidden = false;
}
// 起不来时那一头给不出记录、这台设备上也没存过：从平台档案取最近一段画上
async function fillFromArchive() {
  if (talked() || !TALK) return;
  const j = await fetch(`/api/chat/older?id=${encodeURIComponent(TALK)}&before=${Date.now() + 1}&limit=50`).then(r => (r.ok ? r.json() : null)).catch(() => null);
  if (!down || talked() || !Array.isArray(j?.items) || !j.items.length) return;
  items = [...j.items, ...items]; itemsFrom = 0;
  drawAll();
}
function veilSoon(ms = 300, { keepDraft = false } = {}) { clearVeil(); veilTimer = setTimeout(() => { veilTimer = 0; if (keepDraft && hasDraft()) return; veil(WAIT); }, ms); }
let stream = null, joined = 0, retryTimer = 0, joinSeq = 0, joining = false;
function disconnect() {
  syncing(false);
  clearInterval(runTick); runTick = 0;
  joinSeq++; joining = false;
  clearVeil();
  clearTimeout(retryTimer); retryTimer = 0;
  clearTimeout(streamWaitTimer); streamWaitTimer = 0;
  muxActive = null;
  if (stream) { stream.close(); stream = null; }
}
const scheduleJoin = (ms, extra = {}) => { clearTimeout(retryTimer); retryTimer = setTimeout(() => { retryTimer = 0; if (!hidden()) void join(extra); }, ms); };
let mainFails = 0;
// 复制一段求助的话（lib/rescue.mjs），用户贴给平时用的命令行 Agent
async function copyRescue(btn, error) {
  const tr = s => (window.catboxT ? window.catboxT(s) : s);
  const j = await fetch(`/api/rescue?${new URLSearchParams({ problem: `对话打不开：${error}`, lang: document.documentElement.lang === 'en' ? 'en' : 'zh' })}`).then(r => r.json()).catch(() => null);
  const ok = !!j?.text && await navigator.clipboard.writeText(j.text).then(() => true, () => false);
  btn.textContent = tr(ok ? '已复制，发给你平时用的命令行 Agent' : '没复制上');
}
// 已经摆着同一句的不重画，免得按钮上的「已复制」闪掉。看得到记录、写着字的只在顶上放一条，不盖住
function rescueVeil(error) {
  const tr = s => (window.catboxT ? window.catboxT(s) : s), say = tr('对话还在，只是暂时打不开'), why = tr(error || '主服务没答上来');
  if (!items.length && !hasDraft()) {
    if (!cover.hidden && cover.dataset.rescue === why) return;
    veil(`${say}\n${why}`, tr('让 AI 来修'), () => void copyRescue(coverBtn, error));
    cover.dataset.rescue = why;
    return;
  }
  clearVeil(); cover.hidden = true;
  if (!reconnBar || reconnBar.dataset.rescue === why) return;
  const b = el('button', '', tr('让 AI 来修')); b.type = 'button'; b.onclick = () => void copyRescue(b, error);
  reconnBar.querySelector('button')?.remove(); reconnBar.append(b);
  reconnBar.querySelector('span').textContent = `${say} · ${why}`; reconnBar.dataset.rescue = why; reconnBar.hidden = false;
}
async function join(extra = {}) {
  disconnect();
  if (hidden()) return;
  if (/^local-/.test(params.get('id') || '')) { clearDisconnect(); clearVeil(); cover.hidden = true; return; }   // 电脑上还没有这一段
  // 起不来时换了一家，外壳叫接上：算用户点的重开，不受上一家连着失败的限制
  if (downSwitch) { downSwitch = false; extra = { ...extra, retry: true }; }
  const seq = joinSeq;
  joining = true;
  // 延迟 300ms 再盖遮罩：命中内存或本地缓存时秒开不闪烁
  // 已经画着存在这台设备上的记录，或输入框已有未发草稿/附件/待发项：不盖遮罩，连上了原地换成最新的
  if (down) drawDown(true);
  else if (!extra.quiet && !items.length && !hasDraft()) veilSoon(300, { keepDraft: true });
  // chat.html 初始就带着可见的 .cover.wait：即使未再调 veilSoon，只要遮罩仍可见就挂上慢加载看门狗（微任务延迟避开顶层初始化期）
  if (!cover.hidden && cover.classList.contains('wait')) queueMicrotask(() => armSlowVeil());
  syncing(true);
  // 以前接上过的多半还开着：不等「打开」回来就先接，慢网上省一个来回
  if (joined > 0 && !down && !extra.take && !extra.retry) connect(seq, extra);
  let r;
  const openSignal = typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? { signal: AbortSignal.timeout(OPEN_TIMEOUT_MS) } : {};
  try { r = await post('api/open', { page: 'chat', bg: true, ...extra }, 'application/json', {}, openSignal); } catch { if (seq === joinSeq) { joining = false; clearDown(); if (!hidden()) { markDisconnect(); scheduleJoin(2000, extra); } } return; }
  if (seq !== joinSeq || hidden()) { if (seq === joinSeq) joining = false; return; }
  if (!r.ok && stream) { stream.close(); stream = null; }
  if (!r.ok) clearDown();   // 还是起不来的下面再写上；别的情形各有各的提示
  if (r.status === 409) {
    const j = await r.json().catch(() => ({}));
    if (seq !== joinSeq || hidden()) { if (seq === joinSeq) joining = false; return; }
    joining = false;
    clearDisconnect();
    if (j.term) return location.replace(`term${location.search}`);
    return j.busy ? veil('这段对话正在 Claude 应用里', '接过来', () => join({ take: true })) : veil('', '');
  }
  // 清单里没有这段（别处归档了、旧书签）：说一声，不每两秒重开一次、一直显示「正在打开」
  if (r.status === 404 || r.status === 400) { joining = false; clearDisconnect(); return veil('这段对话已经不在了', '再试一次', () => join()); }
  // 起不来：区分对话服务重启导致的瞬时 502/503（自动重连）与 Agent 真实启动失败（停下，顶上一条写明原因、等用户点重新打开或换一家）；
  // 已经展示着本地缓存的聊天记录，或输入框里有未发草稿/附件/待发项时，不盖整屏遮罩；持续断连超 3 秒显示顶部温和提示
  if (r.status === 502) {
    const j = await r.json().catch(() => ({}));
    if (seq !== joinSeq || hidden()) { if (seq === joinSeq) joining = false; return; }
    joining = false;
    if (j.proxy || !j.error) {
      markDisconnect();
      if (!items.length && !hasDraft()) veil(WAIT);
      else if (hasDraft()) { clearVeil(); cover.hidden = true; }
      scheduleJoin(1500, extra);
      return;
    }
    return setDown(j.why || j.error);
  }
  if (r.status === 503) {
    const j = await r.json().catch(() => ({}));
    if (seq !== joinSeq || hidden()) { if (seq === joinSeq) joining = false; return; }
    joining = false;
    if (j.stuck) return setDown(j.why || '连着几次没能打开');
    if (j.noAgent) { needAgent(j.win); scheduleJoin(15000, extra); return; }   // 装好了自己接上
    // 主服务没答上来：对话还在。先自己接着试；试了一阵还不行就说清楚，给一段能发给命令行 Agent 的话，后面照样接着试
    if (j.main && ++mainFails >= 6) { clearTimeout(reconnBarTimer); rescueVeil(j.error); scheduleJoin(5000, { ...extra, quiet: true }); return; }
    markDisconnect();
    if (!items.length && !hasDraft()) veil(WAIT);
    else if (hasDraft()) { clearVeil(); cover.hidden = true; }
    scheduleJoin(1500, extra);
    return;
  }
  if (!r.ok) { joining = false; markDisconnect(); scheduleJoin(2000, extra); return; }
  joining = false; mainFails = 0;
  if (!stream) connect(seq, extra);
}
// 电脑那边整份里的第几条排在手上的头一条（推送按整份的序号说改了哪条）
let itemsFrom = 0, gotReset = false, muxMiss = 0;
const TAIL = 40;   // 接上来先要末尾这么多条，更早的手上有就留着、没有滑到顶再取
// 送来的是末尾几条、手上是以前的：从手上找到送来的头一条，从那里接上；找不到（隔太久、清空重开过）就只用送来的
function mergeTail(tail, from = 0) {
  from = Number(from) || 0;
  if (!from || !items.length) return { next: tail, at: from };
  const key = JSON.stringify(tail[0]);
  for (let i = items.length - 1; i >= 0; i--) if (items[i]?.at === tail[0]?.at && JSON.stringify(items[i]) === key) return { next: items.slice(0, i).concat(tail), at: from - i };
  return { next: tail, at: from };
}
// 记录太长，电脑裁掉最早几条后整份重发：裁掉的挪进「更早的」、屏上一条不动，翻在上面看历史的人不被带走
function keepPlace(next) {
  const head = next[0], k = head ? items.findIndex(x => x && x.at === head.at && x.k === head.k && x.text === head.text) : -1;
  if (k <= 0) return false;
  if (shown >= k) shown -= k;
  else {
    const gone = items.slice(shown, k).filter(Boolean);
    olderItems.push(...gone);
    for (const it of gone) olderBox.append(view(it));
    shown = 0;
  }
  olderAnchor = shownFirst = Number(next.find(x => Number(x?.at))?.at) || 0;
  return true;
}
// 屏上还是旧的、正在取新的：顶上一条细进度条，取到就收。没连上时外壳另有离线提示。
// 外壳刚取来的已经是最新的（aheadFresh）：接推送要不了多久就不出，拖久了才出
let syncTimer = 0, aheadFresh = (() => { try { return window.frameElement?.dataset.fresh === '1'; } catch { return false; } })();
function syncing(on) {
  clearTimeout(syncTimer);
  const bar = $('syncbar');
  if (!on) { bar.hidden = true; return; }
  syncTimer = setTimeout(() => { if (!hidden() && !offline && items.length) bar.hidden = false; }, aheadFresh ? 3000 : 150);
}
function handleStreamMessage(seq, extra, es, m) {
  if (seq !== joinSeq) return;
  try {
    if (m.op === 'reset') {
      clearTimeout(streamWaitTimer); streamWaitTimer = 0;
      clearDisconnect();
      clearVeil();
      // 接上的是已经退出的那一段：还在开的等「打开」回来接新的，不然照退出了说
      if (m.phase === 'gone') { es.close(); if (stream === es) stream = null; if (!joining) setDown(m.error); return; }
      if (down && !m.warming) clearDown(true);
      // 收下了、重连后却还在问（服务重启过）：放开让人再答
      let stale = false;
      for (const [k, v] of answering) if (v.ok) { answering.delete(k); stale ||= m.items.some(x => x?.id === k && x.k === 'ask' && !x.done); }
      const { next, at } = mergeTail(m.items, m.from);
      const same = !stale && (extra.quiet || joined > 0) && JSON.stringify(next) === JSON.stringify(items);
      const top = log.scrollTop, stay = !nearBottom() && keepPlace(next);
      items = next; itemsFrom = at; gotReset = true; muxMiss = 0; aheadFresh = false; syncing(false);
      // 重连拿到整份：服务器确认过的都在里面了；没确认的，最近几条里有同样的话也算到了
      for (const p of [...pends]) if (p.ok || items.slice(-20).some(x => x?.k === 'me' && sameSend(x.text, p.text))) dropPending(p);
      if (!same) drawAll();
      if (stay) { log.scrollTop = top; lastTop = log.scrollTop; atEnd = false; }
      keepItems();
      takeRun(m); setPhase(m.phase, { checkWaiting: true }); showStuck(!!m.stuck);
      takeSwitching(m.switching);
      // 首次加载旧会话且尚无本地缓存时，才提示「正在加载记录」；有缓存或新对话立刻展示
      if (m.warming && !m.items.length && m.hasResume && !down) { veil(WAIT); loadingVeil = true; }
      else cover.hidden = true;
      joined++;
      if (jumpAt && Date.now() - jumpAt.since > 20000) jumpAt = null;
      // 刚亮上、最新的一到整页重画了：再亮一次
      if (jumpAt) void jumpTo(jumpAt); else if (!same && jumped && Date.now() < jumped.until && !atEnd) void jumpTo({ at: jumped.at, k: jumped.k, waited: true });
      if (welcomeFailed) void loadWelcome();
      syncWelcome();
    }
    else if (m.op === 'warm') { if (!m.warming) { clearVeil(); cover.hidden = true; clearDown(true); } }
    else if (m.op === 'stuck') showStuck(m.stuck);
    else if (m.op === 'stopping') { stopping = !!m.stopping; setPhase(phase); }
    else if (m.op === 'switching') takeSwitching(m.switching);
    else if (m.op === 'put') {
      const n = m.i - itemsFrom;
      if (n < 0) return;   // 改的是手上没有的那几条
      const fresh = items[n] === undefined;
      if (fresh && m.item?.k === 'me') settlePending(m.item);
      // 自己说过的那句只是记上了哪一刻答完，看得见的没变：不重画
      const quiet = m.item?.k === 'me' && items[n]?.k === 'me' && items[n].text === m.item.text && items[n].at === m.item.at && !items[n].queued === !m.item.queued && !items[n].unsent === !m.item.unsent;   // 「排着」的标记要跟着变
      items[n] = m.item; if (!quiet) draw(n); keepItems();
      if (phase === 'run') syncWorkWhat();
      // 「正在加载记录」只在一条都没有时盖着：Agent 还在起、记录先来了（被打断的提示、你说的话）就揭开，不等它起完
      if (loadingVeil && !cover.hidden) cover.hidden = true;
      // 这一段换了模型强度（可能是在别的窗口换的）：让剪辑页重新取现在用的
      if (fresh && m.item?.k === 'note' && /^换成 /.test(m.item.text || '')) window.parent.postMessage({ catbox: 'want-tune' }, '*');
    }
    // 没了：我们关的（换 Agent、换模型强度）立刻静默重连不弹遮罩；Agent 自己退出的停下来，点了再开（不然一直重开）
    else if (m.op === 'phase') { takeRun(m); setPhase(m.phase); if (m.phase === 'gone') { showStuck(false); es.close(); if (stream === es) stream = null; if (m.closed) { const waitPick = tuned(); if (waitPick) waitPick.then(() => { if (!stream && !joining && !hidden()) scheduleJoin(20, { quiet: true }); }); else scheduleJoin(120, { quiet: true }); } else setDown(m.error); } }
  } catch (err) {
    reportClient('chat-stream-err', `${params.get('id') || ''} op=${m?.op} ${String(err?.stack || err?.message || err).slice(0, 600)}`);
    clearVeil();
    cover.hidden = true;
  }
}
function handleStreamError(seq, es) {
  if (seq !== joinSeq) return;
  es.close();
  if (stream === es) stream = null;
  if (muxActive?.es === es) muxActive = null;
  // 「打开」那一趟还没回：抢先接的没接上（这段已经收掉了），等它打开好再接
  if (joining) return;
  if (!hidden()) {
    markDisconnect();
    // 已经有消息在屏上、或输入框已有未发草稿/附件/待发项时不盖转圈遮罩，静默重连避免抖动造成断连感
    if (!items.length && !hasDraft()) { if (phase === 'run' || phase === 'ask') veilSoon(600, { keepDraft: true }); }
    scheduleJoin(1500, { quiet: joined > 0 });
  }
}
function connect(seq, extra) {
  clearTimeout(streamWaitTimer); streamWaitTimer = 0;
  let es;
  if (useMux) {
    let closed = false;
    es = {
      get readyState() { return closed ? 2 : 1; },
      close() {
        if (closed) return;
        closed = true;
        if (muxActive?.es === es) muxActive = null;
        window.parent.postMessage({ catbox: 'chat-unsub', id: TALK }, '*');
      },
    };
    muxActive = { seq, extra, es };
    window.parent.postMessage({ catbox: 'chat-sub', id: TALK, last: TAIL }, '*');
  } else {
    es = new EventSource(`api/agent/stream${q}&last=${TAIL}`);
    es.onmessage = e => {
      let m;
      try { m = JSON.parse(e.data); } catch (err) { reportClient('chat-json-err', `${err?.name} ${e.data?.length || 0}`); return; }
      handleStreamMessage(seq, extra, es, m);
    };
    es.onerror = () => handleStreamError(seq, es);
  }
  stream = es; gotReset = false;
  // 建流看门狗：若超过 STREAM_WAIT_MS 仍未收到首帧 reset（如半开连接或排队卡死），主动断开僵尸流并重连，不无限期干转圈
  streamWaitTimer = setTimeout(() => {
    streamWaitTimer = 0;
    if (seq !== joinSeq || gotReset || stream !== es || hidden() || offline) return;
    es.close();
    if (stream === es) stream = null;
    // 共用的那条可能半断了：叫外壳重开；连着两回都等不到，这一页自己直连
    if (useMux) { if (++muxMiss > 1) useMux = false; else window.parent.postMessage({ catbox: 'chat-dead', id: TALK }, '*'); }
    markDisconnect();
    scheduleJoin(1500, { quiet: joined > 0 });
  }, STREAM_WAIT_MS);
}
// 手机上切过来时外壳在做 200ms 的切栏动画，跟它同一条主线程：先露出画好的，动画走完再接推送（整份记录到了再比、再画）
let wakeTimer = 0;
function syncActive() {
  clearTimeout(wakeTimer); wakeTimer = 0;
  if (hidden()) { clearDisconnect(); disconnect(); }
  else if (!stream && !joining && !retryTimer) {
    if (phone && joined > 0) wakeTimer = setTimeout(() => { wakeTimer = 0; if (!hidden() && !stream && !joining && !retryTimer) void join({ quiet: true }); }, 260);
    else void join({ quiet: joined > 0 });
  }
  else void loadWaiting();
}
// 外壳说这段早就干完了，露出来几秒后屏上却还在跑、或停在更早的地方：推送多半悄悄断了，重接一次
let behindTimer = 0;
function catchUp(doneAt) {
  const at = Number(items.at(-1)?.at) || 0;
  if (hidden() || joining || offline || runBase > doneAt || pends.length) return;
  if (phase === 'run' || (at && at + 120000 < doneAt)) void join({ quiet: true });
}
// 外壳送来刚出的结果：先画好，切过来就是最新的。露着的也收：接上推送之前先给人看；推送其实断了没发觉的（手机网络半断），比出来旧了就重接一次
function takeAhead(d) {
  if (!Array.isArray(d.items) || !d.items.length) return;
  if (d.check || (stream && gotReset)) {
    if (!hidden() && !joining && gotReset && d.phase !== 'run' && Number(d.items.at(-1)?.at) > Number(items.at(-1)?.at || 0)) void join({ quiet: true });
    return;
  }
  aheadFresh = true;
  const { next, at } = mergeTail(d.items, d.from);
  const same = JSON.stringify(next) === JSON.stringify(items);
  if (!same) {
    items = next; itemsFrom = at;
    for (const p of [...pends]) if (p.ok || items.slice(-20).some(x => x?.k === 'me' && sameSend(x.text, p.text))) dropPending(p);
    drawAll(); keepItems();
  }
  clearVeil(); cover.hidden = true; syncing(false);
  if (d.phase && d.phase !== 'gone') { takeRun(d); setPhase(d.phase); }
}
try { if (window.frameElement) new MutationObserver(syncActive).observe(window.frameElement, { attributes: true, attributeFilter: ['data-off'] }); } catch { /* 跨域时靠外壳发消息 */ }
window.addEventListener('pagehide', () => {
  clearDisconnect();
  disconnect();
  try { window.top?.removeEventListener('resize', syncPhone); } catch { /* 跨域忽略 */ }
});
// 离线：每段对话最近的记录在这台设备上存一份（最多 12 段、每段最近 80 条）；再打开先画存着的，连上电脑换成最新的，连不上就一直显示存着的
const KEPT = 'catbox-items', KEPT_CHATS = 12, KEPT_ITEMS = 80, keptKey = `${KEPT}:${params.get('id') ?? ''}`;
let keptTimer = 0;
const litKeys = () => { try { return new Set(JSON.parse(localStorage.getItem('catbox-lit') || '[]').map(id => `${KEPT}:${id}`)); } catch { return new Set(); } };
// 往这台设备存东西：存满了先腾掉最旧的别段离线记录再存，不让离线记录挤得草稿、设置都存不进去
function store(key, value) {
  for (;;) {
    try { localStorage.setItem(key, value); return true; } catch {
      let order = []; try { order = JSON.parse(localStorage.getItem(KEPT) || '[]'); } catch { /* 坏了当没有 */ }
      const all = Object.keys(localStorage).filter(k => k.startsWith(`${KEPT}:`));
      const had = [...order, ...all].filter(k => k !== key && localStorage.getItem(k) != null), lit = litKeys(), old = had.find(k => !lit.has(k)) || had[0];
      if (!old) return false;
      localStorage.removeItem(old);
      try { localStorage.setItem(KEPT, JSON.stringify(order.filter(k => k !== old))); } catch { /* 下次再记 */ }
    }
  }
}
let incognito = new URLSearchParams(location.search).get('hidden') === '1';
function dropKept() {
  clearTimeout(keptTimer);
  try {
    localStorage.removeItem(keptKey);
    const order = JSON.parse(localStorage.getItem(KEPT) || '[]');
    if (Array.isArray(order) && order.includes(keptKey)) localStorage.setItem(KEPT, JSON.stringify(order.filter(k => k !== keptKey)));
  } catch { /* 忽略 */ }
}
function keepItems() {
  if (incognito) { dropKept(); return; }
  clearTimeout(keptTimer);
  keptTimer = setTimeout(() => {
    if (incognito) { dropKept(); return; }
    try {
      if (!store(keptKey, JSON.stringify(items.filter(Boolean).slice(-KEPT_ITEMS)))) return;
      const order = JSON.parse(localStorage.getItem(KEPT) || '[]').filter(k => k !== keptKey).concat(keptKey), lit = litKeys();
      // 还没看过的几段（外壳预取的）不算在 12 段里、不清
      const seen = order.filter(k => !lit.has(k)), extra = new Set(seen.slice(0, Math.max(0, seen.length - KEPT_CHATS)));
      for (const old of extra) localStorage.removeItem(old);
      localStorage.setItem(KEPT, JSON.stringify(order.filter(k => !extra.has(k))));
    } catch { /* 存不下就算了 */ }
  }, 800);
}
// 存着的先读出来，到文件末尾再画、再接上：画的时候要用的东西这时还没声明完
if (incognito) dropKept();
else {
  try { const kept = JSON.parse(localStorage.getItem(keptKey) || 'null'); if (Array.isArray(kept) && kept.length) items = kept; } catch { dropKept(); }   // 写坏了读不出来的才删
}

// —— 在干活却好几分钟没动静：停下（等它应答，等不到服务会收掉），或者直接重开；两样都接着原来那段 ——
// 只要检测到这个对话还有后台命令/子 Agent/测试等后台任务在跑，就不误弹「好几分钟没动静了」
const stuckBar = $('stuck');
let serverStuck = false, hasBgWaiting = false;
function syncStuckBar() {
  const show = serverStuck && !hasBgWaiting;
  stuckBar.hidden = !show;
  for (const b of stuckBar.querySelectorAll('button')) b.disabled = false;
}
function showStuck(on) {
  serverStuck = !!on;
  if (!serverStuck) { syncStuckBar(); return; }
  if (hasBgWaiting) { syncStuckBar(); return; }
  // 先立刻复查一次后台有没有正在跑的命令/子 Agent，确认真没后台任务再显示提示条（避免误报或闪烁）
  void loadWaiting().then(() => syncStuckBar(), () => syncStuckBar());
}
$('halt').onclick = async e => {
  const btn = e.currentTarget;
  btn.disabled = true;
  await askStop();
  if (!stuckBar.hidden) btn.disabled = false;
};
// 停下时它还没看到的几句放回输入框：字接回去，贴的图和文件变回上面的卡片
function putBack(list) {
  const texts = [];
  for (const t of list) {
    for (const [, kind, file] of String(t).matchAll(PASTED)) attached.push({ kind: kind === '一张图' ? 'image' : kind === '一个 PDF' ? 'pdf' : 'file', name: shownName(file), file, url: kind === '一张图' ? `api/agent/image${q}&path=${encodeURIComponent(file)}` : '' });
    const said = String(t).replace(PASTED, '').trim();
    if (said) texts.push(said);
  }
  drawPics();
  fillDraft(texts.join('\n\n'));
}
// 停下：按钮当场变成「在停」；再按一次（隔一会儿）服务那边直接收掉。服务说其实没在跑、或者这一段已经没了，就照它的改过来、重新接上
async function askStop() {
  stopping = true; setPhase(phase);
  const r = await post('api/agent/stop').catch(() => null);
  const j = r?.ok ? await r.json().catch(() => null) : null;
  if (Array.isArray(j?.back) && j.back.length) putBack(j.back);
  if (j?.phase === 'run' || j?.phase === 'ask') return;
  stopping = false;
  if (j?.phase && j.phase !== 'gone') setPhase(j.phase);
  else { setPhase('idle'); scheduleJoin(120, { quiet: true }); }
}
$('again').onclick = async e => {
  const btn = e.currentTarget;
  btn.disabled = true;
  const r = await post('api/agent/stop', { hard: true }).catch(() => null);
  if (!r?.ok) { btn.disabled = false; alert('没能重开，请再试一次'); }
};

// —— 说话 ——
const form = $('say'), text = $('text'), go = $('go'), sayDrag = $('saydrag');
// 往上翻离底部超过一屏时，输入框上方浮一个「到底部」的圆钮，点了马上回到最新
const toBottom = $('tobottom');
function syncToBottom() {
  const far = (items.length > 0 || pends.length > 0) && log.scrollHeight - log.scrollTop - log.clientHeight > log.clientHeight;
  if (far) toBottom.style.bottom = `${form.offsetHeight + 12}px`;
  toBottom.hidden = !far;
}
log.addEventListener('scroll', syncToBottom, { passive: true });
// 手机上弹出键盘、输入框变高，记录区变矮：原来停在最底下的还停在最底下，最后一句不被盖住
// 欢迎区是从头读的，不往底下带
new ResizeObserver(() => { if (atEnd && !log.querySelector(':scope > .welcome')) scrollBottom(); }).observe(log);
// 底部输入区高度变化（如 .workrow 运行条收起、附件增减、拖拽改高）时同步回到底部浮钮位置，避免浮钮悬空遮挡正文
new ResizeObserver(() => { if (!toBottom.hidden) toBottom.style.bottom = `${form.offsetHeight + 12}px`; }).observe(form);
// 回复或消息里的图片异步加载撑高记录区：原本贴底跟随时补滚到底部，往上翻看历史时不抢位置
log.addEventListener('load', e => {
  if (e.target?.tagName !== 'IMG') return;
  e.target.dataset.got = '1';   // 到了：不再占位转圈（chat.css）
  if (!atEnd || log.querySelector(':scope > .welcome')) return;
  if (log.scrollHeight - log.scrollTop - log.clientHeight > 1) scrollBottom();
}, true);
// 取不到的图：写一句，不留浏览器的裂图；离线时留着，连上了重画还会再取
log.addEventListener('error', e => {
  const img = e.target;
  if (img?.tagName !== 'IMG') return;
  img.dataset.got = '1';
  if (img.classList.contains('pic') && !offline) { const s = el('span', 'picbad', window.catboxT ? window.catboxT('这张图打不开') : '这张图打不开'); s.title = img.alt || ''; img.replaceWith(s); }
}, true);
toBottom.onclick = () => { scrollBottom(); syncToBottom(); };
new MutationObserver(() => requestAnimationFrame(syncToBottom)).observe(log, { childList: true, subtree: true });
let sayH = 0;
try { sayH = Math.max(0, Number(localStorage.getItem('catbox.sayH')) || 0); } catch { /* 存不了就算了 */ }
const sayBounds = () => ({ min: 44, max: Math.max(200, Math.round(innerHeight * 0.65)) });
const grow = () => {
  if (!phone && sayH > 0) {
    const { min, max } = sayBounds();
    form.classList.add('custom');
    text.style.height = `${Math.max(min, Math.min(max, sayH))}px`;
  } else {
    form.classList.remove('custom');
    text.style.height = 'auto';
    text.style.height = `${Math.min(text.scrollHeight, 200)}px`;
  }
  setPhase(phase);
};
text.addEventListener('input', grow);
// 输入框上边线拖着改高度，记住；双击恢复自动撑开
if (sayDrag) {
  sayDrag.addEventListener('pointerdown', e => {
    if (phone) return;
    e.preventDefault();
    sayDrag.setPointerCapture(e.pointerId);
    form.classList.add('resizing'); document.body.classList.add('resizing');
    const y0 = e.clientY, h0 = text.getBoundingClientRect().height;
    const move = ev => {
      const { min, max } = sayBounds();
      sayH = Math.max(min, Math.min(max, Math.round(h0 + (y0 - ev.clientY))));
      grow();
    };
    const up = () => {
      sayDrag.removeEventListener('pointermove', move);
      form.classList.remove('resizing'); document.body.classList.remove('resizing');
      try { if (sayH > 0) localStorage.setItem('catbox.sayH', String(sayH)); } catch { /* 存不了就算了 */ }
    };
    sayDrag.addEventListener('pointermove', move);
    sayDrag.addEventListener('pointerup', up, { once: true });
    sayDrag.addEventListener('pointercancel', up, { once: true });
  });
  sayDrag.addEventListener('dblclick', () => {
    sayH = 0;
    try { localStorage.removeItem('catbox.sayH'); } catch { /* 存不了就算了 */ }
    grow();
  });
}
window.addEventListener('resize', () => { if (!phone && sayH > 0) grow(); });
window.addEventListener('storage', e => { if (e.key === window.catboxEnter?.KEY) syncPhone(); });   // 设置页改了回车键
window.addEventListener('storage', e => { if (e.key === 'catbox.sayH') { sayH = Math.max(0, Number(e.newValue) || 0); grow(); } });
if (!phone && sayH > 0) grow();
// 没发出去的话存在这台设备上（localStorage；无痕对话只存到这次关掉为止，sessionStorage）：页面重新载入、App 关了再开、网络不好发了没回音，都放回输入框。
// 送出时先留着（sent：送出的时间），服务器确认收到才删；重新载入后对话里已经有这句了（送出之后的「我」说的）就不再放回
const draftKey = `catbox-draft:${params.get('id') ?? ''}`;
// 草稿除了字，还带着传好没发的附件和选了的技能：页面换新版、被收掉再开都放回来
const draftBox = incognito ? sessionStorage : localStorage;
if (incognito) try { const old = localStorage.getItem(draftKey); if (old && !sessionStorage.getItem(draftKey)) sessionStorage.setItem(draftKey, old); localStorage.removeItem(draftKey); } catch { /* 存不了就算了 */ }
const readDraft = () => { try { const j = JSON.parse(draftBox.getItem(draftKey) || 'null'); return j && typeof j.text === 'string' && (j.text || j.files?.length || j.skill) ? j : null; } catch { return null; } };
let draftOn = false;   // 放回来之前不存，免得空的先盖掉
const draftMore = () => { if (!draftOn) return {}; const files = attached.filter(a => a.file).map(a => ({ file: a.file, kind: a.kind, name: a.name })); const sk = ring && ring.list[ring.at]?.text === text.value && ring.list[ring.at]?.skill === skillPick ? ring.list.at(-1).skill : skillPick; return { ...(files.length ? { files } : {}), ...(sk ? { skill: sk } : {}) }; };
const saveDraft = d => { try { const v = { text: '', at: Date.now(), ...d, ...draftMore() }; if (!v.text && !v.files && !v.skill) draftBox.removeItem(draftKey); else if (incognito) draftBox.setItem(draftKey, JSON.stringify(v)); else store(draftKey, JSON.stringify(v)); } catch { /* 存不了就算了 */ } };
const syncDraft = () => { if (!draftOn) return; const d = readDraft() || { text: '', at: Date.now() }; delete d.files; delete d.skill; saveDraft(d); };
{ const d = readDraft(); if (d?.text && !text.value) { text.value = d.text; grow(); } }
// 字没变（载入时也会来一次 input）：别冲掉「送出过」那个记号
// 翻着发过的话时，存的还是没发的那句（页面重开放回的是它）
let ring = null;
text.addEventListener('input', () => { const mine = flipping() ? ring.list.at(-1).text : text.value; if ((readDraft()?.text || '') !== mine) saveDraft(mine ? { text: mine, at: Date.now() } : null); });
// 对话里出现了送出去的那句或附件：草稿删掉，输入框里还是那句/那批附件的也一并清掉（两台设备的钟差一点也认）
function sawSent(it) {
  if (it.unsent) return;   // 停下时没送到、放回输入框的那句：重画它不算发出去了
  const d = readDraft();
  if (!d) return;
  const body = String(it.text || '');
  const draftFiles = Array.isArray(d.files) ? d.files.map(f => f?.file).filter(Boolean) : [];
  const hasFiles = draftFiles.length > 0 && draftFiles.every(f => body.includes(f));
  const hasText = !!(d.sent && d.text.trim() && Number(it.at) >= d.sent - 60e3 && body.includes(d.text.trim()));
  if (!hasText && !hasFiles) return;
  // 先清掉已发出的附件、技能和文字，再清 localStorage，避免 saveDraft(null) 里的 draftMore() 把旧附件又写回去
  let picsChanged = false;
  if (draftFiles.length && attached.length) {
    const sentSet = new Set(draftFiles);
    const next = attached.filter(a => !a.file || !sentSet.has(a.file));
    if (next.length !== attached.length) { attached = next; picsChanged = true; }
  }
  if (d.skill && skillPick === d.skill) { skillPick = ''; drawChip(); }
  if (text.value === d.text) { text.value = ''; grow(); }
  if (picsChanged) drawPics();
  saveDraft(null);
}
// —— 打「/」：列内置命令和这个项目里能用的技能；选了技能在框上面变成一枚标签，送出时排在话前面；/clear 这段归档、重新开一段 ——
const BUILTIN = [{ name: 'clear', description: '清空对话，重新开一段', builtin: true, alias: ['new', 'reset'] }];
let slashSel = 0, slashList = [], slashEditing = false;
const slashMenu = el('div', 'slashmenu'); slashMenu.setAttribute('role', 'listbox'); slashMenu.hidden = true;
const chip = el('div', 'skillchip'); chip.hidden = true;
text.before(chip);
text.parentElement.append(slashMenu);
// 技能怎么点名：Codex 用 $名字，其余用 /名字
const skillLead = () => (tune?.agent === 'codex' ? '$' : '/');
function skillTag(name, onRemove) {
  const tag = el('span', 'skilltag');
  const label = el('span', '', name);
  label.translate = false;
  tag.append(el('i', '', '/'), label);
  if (onRemove) { const x = el('button', 'x'); x.type = 'button'; x.setAttribute('aria-label', '去掉技能'); x.onclick = onRemove; tag.append(x); }
  return tag;
}
function drawChip() {
  chip.replaceChildren();
  chip.hidden = !skillPick;
  if (skillPick) chip.append(skillTag(skillPick, () => { skillPick = ''; drawChip(); text.focus(); }));
  setPhase(phase);
  syncDraft();
}
const slashQuery = () => { const m = /^\/([^\s/]*)$/.exec(text.value); return m ? m[1].toLowerCase() : null; };
function slashMatches(qs) {
  const score = x => {
    const n = x.name.toLowerCase(), al = x.alias || [];
    if (!qs) return x.builtin ? 0 : x.own ? 1 : 2;
    if (n === qs || al.includes(qs)) return 0;
    if (n.startsWith(qs) || al.some(a => a.startsWith(qs))) return 1;
    if (n.includes(qs)) return 2;
    return String(x.description || '').toLowerCase().includes(qs) ? 3 : -1;
  };
  return [...BUILTIN, ...slashSkills].map(x => [score(x), x]).filter(([v]) => v >= 0).sort((a, b) => a[0] - b[0]).map(([, x]) => x);
}
function drawSlash() {
  const qs = slashQuery();
  slashList = qs == null ? [] : slashMatches(qs);
  slashMenu.hidden = !slashList.length;
  if (slashMenu.hidden) return;
  slashSel = Math.max(0, Math.min(slashSel, slashList.length - 1));
  slashMenu.replaceChildren(...slashList.map((x, i) => {
    const b = el('button', 'sitem'); b.type = 'button'; b.setAttribute('role', 'option'); b.setAttribute('aria-selected', String(i === slashSel));
    const n = el('b', '', `/${x.name}`); n.translate = false;
    const d = el('span', '', x.description || ''); if (!x.builtin) d.translate = false;
    b.append(n, d);
    b.onmousedown = e => e.preventDefault();   // 点选时输入框不失焦；拦 mousedown，不拦 pointerdown（WebKit 触屏会连点击一起吞掉）
    b.onclick = () => void pickSlash(x);
    return b;
  }));
  slashMenu.children[slashSel]?.scrollIntoView({ block: 'nearest' });
}
const hideSlash = () => { slashMenu.hidden = true; slashSel = 0; slashEditing = false; };
async function pickSlash(x) {
  if (!x) return;
  hideSlash();
  text.value = '';
  text.dispatchEvent(new Event('input'));
  if (x.builtin) {
    if ((phase === 'run' || phase === 'ask') && !(await ask('清空对话？', '正在干的会停下，这一段归档，重新开一段空白的。', '清空'))) return;
    skillPick = ''; drawChip();
    window.parent.postMessage({ catbox: 'clear' }, '*');
    return;
  }
  skillPick = x.name; drawChip(); text.focus();
}
text.addEventListener('input', () => { slashSel = 0; slashEditing = slashQuery() !== null; drawSlash(); });
text.addEventListener('blur', () => setTimeout(() => { if (document.activeElement !== text) hideSlash(); }, 120));
text.addEventListener('keydown', e => {
  if (slashEditing && !(composing || e.isComposing || e.keyCode === 229)) {
    if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); e.stopPropagation(); hideSlash(); return; }
    if (!slashMenu.hidden) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); slashSel = (slashSel + (e.key === 'ArrowDown' ? 1 : -1) + slashList.length) % slashList.length; drawSlash(); return; }
      if ((e.key === 'Enter' && !e.shiftKey) || e.key === 'Tab') { e.preventDefault(); e.stopImmediatePropagation(); void pickSlash(slashList[slashSel]); return; }
    }
  }
  if (e.key === 'Backspace' && skillPick && text.selectionStart === 0 && text.selectionEnd === 0) { e.preventDefault(); skillPick = ''; drawChip(); }
});
// 连不上电脑（外壳看心跳判定后告诉的）：输入框写「离线中，连上后再发」，点发送不发、字留在框里（草稿也存着），连上了照常发
let offline = false;
// 离线新建、还没交上去的对话（编号 local-…）：电脑上还没有它，话都先存着
const LOCAL = /^local-/.test(params.get('id') || '');
document.documentElement.toggleAttribute('data-local', LOCAL);
// 外壳有待交箱时，离线说的话存进设备、连上自动发；没有（直接打开这一页）就只留在输入框里
const holder = () => { try { return window.top.catboxOutbox && window.top.catboxSay ? window.top : null; } catch { return null; } };
const noHold = () => !!holder()?.catboxNoHold?.(params.get('id') || '');
// 输入框空着时的灰字：连着时不写
// 空白对话里提一句能做什么；说过话的、有欢迎内容的不占
const holdHint = () => (!offline && !LOCAL ? (joined && !welcome && !talked() ? '想做什么，直接说' : '') : holder() && !noHold() ? '离线中，发出的话先存着，连上自动发' : '离线中，连上后再发');
let leaving = false;
addEventListener('beforeunload', () => { leaving = true; setTimeout(() => { leaving = false; }, 2000); });
const flying = [];   // 正在发的那几句带着的附件
let laying = false;   // 正在存：连点两下、回车连按不存成两条
async function laterSay() {
  if (laying) return;
  const top = holder(), said = text.value.trim();
  if (!top || (!said && !attached.length)) { text.focus(); return; }
  if (noHold()) { alert('无痕对话的话不往设备上存，连上电脑再发'); return; }
  if (attached.length) { alert('离线中，附件还留着：连上电脑后再点发送，或拿掉附件只发文字'); return; }
  const lead = [skillPick ? `${skillLead()}${skillPick}` : '', said].filter(Boolean).join(' ');
  if (new Blob([lead]).size > LONG_TEXT) { alert('这段太长，等连上电脑再发'); return; }
  laying = true;
  try { await top.catboxSay({ id: params.get('id') || '', text: lead, after: Math.max(0, ...items.map(x => Number(x?.at) || 0)) }); }
  catch { alert('没存进这台设备，字还在输入框里'); return; }
  finally { laying = false; }
  keepSaid(lead); ring = null; text.value = ''; skillPick = ''; drawChip(); hideSlash(); grow(); saveDraft(null);
}
// 存着没发的话：等连上、等稿子合好、对话有了新进展要再问一声的，都列在输入框上面，能删
function drawHeld() {
  const top = holder(), box = $('heldsay'), list = top ? top.catboxOutbox.messages(params.get('id') || '') : [];
  const stuck = LOCAL && top?.catboxLocalError?.(params.get('id') || '');   // 这段对话自己没建成：话都等着它
  const stick = nearBottom();   // 多出几行会把记录顶上去：原来在最底下的还停在最底下
  box.hidden = !list.length;
  box.replaceChildren(...list.map(m => {
    const row = el('div', 'heldrow'), say = el('span', 'heldtext', m.text), why = el('span', 'heldwhy', m.going ? '正在发…' : m.state === 'held' ? '稿子合好以后再发' : m.state === 'ask' ? '离线以后这里又聊过，还发吗？' : m.state === 'lost' ? '原来的对话不在了' : stuck || (m.error && !offline) ? stuck || m.error : '连上电脑后自动发');
    say.translate = false;
    const act = (label, on) => { const b = el('button', '', label); b.type = 'button'; b.onclick = on; return b; };
    row.append(say, why, ...(m.going ? [] : [...(m.state === 'ask' ? [act('发送', e => { for (const b of e.target.parentElement.querySelectorAll('button')) b.disabled = true; void top.catboxOutbox.sure(m.opId); })] : []), act('不发了', async () => { if (await top.catboxOutbox.drop(m.key) === false) return; if (!text.value.trim()) { text.value = m.text; grow(); saveDraft({ text: m.text, at: Date.now() }); } })]));
    return row;
  }));
  if (stick) scrollBottom();
}
void Promise.resolve(holder()?.catboxOutbox.ready).then(drawHeld, () => {});
text.placeholder = holdHint();
setTimeout(() => { $('tunewait').hidden = true; }, 20000);   // 模型那一格：一直没取到的（外壳没给、连不上）：不永远转下去
function setChatOffline(on) {
  if (offline === !!on) return;
  offline = !!on;
  text.placeholder = holdHint();
  document.documentElement.toggleAttribute('data-offline', offline);
  if (offline && cover.classList.contains('wait')) { clearVeil(); cover.hidden = true; }
  syncReconnBar();
  syncWorkWhat();
  if (!offline && heldVoice) retryVoice();
  if (!offline) void retryBad();
  if (!offline && !hidden() && joined > 0 && !joining) void join({ quiet: true });
}
// 本机不启外壳离线心跳或短时瞬断未触发 offline=true 时，浏览器网络恢复也自动补传待传语音与附件并静默拉最新记录
window.addEventListener('online', () => {
  if (!offline && heldVoice) retryVoice();
  if (!offline) void retryBad();
  if (!offline && !hidden() && joined > 0 && !joining) void join({ quiet: true });
});
let lastSent = 0;   // 发送钮发出去马上就变成停止钮：连点两下的第二下不能把刚发的这句打断
async function submit({ allowStop = false } = {}) {
  if (offline || LOCAL) { await laterSay(); return; }
  // 还在录音或在转文字：先停下、等字出来，再连同输入框里的一起发出去
  if ((rec && rec.state === 'recording') || micBtn.dataset.wait) { sendAfterRec = true; if (rec && rec.state === 'recording') stopRec(); else setPhase(phase); return; }
  // 框里攒了一大段（几次粘贴加起来）：发不过去（服务器一条最多 1 MB），转成文字文件附上再发
  if (new Blob([text.value]).size > LONG_TEXT) { const t = text.value; text.value = ''; grow(); await upload([textFile(t)]); return submit(); }   // 补发的这次不带 allowStop：等上传时已经发出去了的话，框是空的，不能当成按了停止
  const said = text.value.trim(), held = attached.filter(a => a.file), skill = skillPick;
  // 附件还在传：记下来，传完自动发，按钮转着等
  if (attached.some(a => !a.file && !a.bad)) { sendAfterUp = true; setPhase(phase); return; }
  if (attached.some(a => a.bad && !a.src)) { alert('有附件没传上去，先把它拿掉再发'); return; }
  if (attached.some(a => a.bad)) { void retryBad(); return; }
  if (!said && !held.length && !skill) { if (allowStop && Date.now() - lastSent > 800 && (phase === 'run' || phase === 'ask')) void askStop(); return; }
  // 手动输入内置斜杠命令（如 /clear、/new、/reset）后直接点发送钮（尤其手机端）：走内置命令，不当普通消息发给 Agent
  if (!held.length && !skill && /^\/[a-z]+$/i.test(said)) {
    const cmd = said.slice(1).toLowerCase();
    const hit = BUILTIN.find(b => b.name === cmd || (b.alias || []).includes(cmd));
    if (hit) { await pickSlash(hit); return; }
  }
  // 选了技能：/名字（Codex 是 $名字）排在话前面
  const lead = [skill ? `${skillLead()}${skill}` : '', said].filter(Boolean).join(' ');
  // 贴的图、PDF、文件跟在话后面写路径：哪家 Agent 都能自己去读（命令行本身收不了图的也一样）
  const full = [lead, ...held.map(a => `（贴了${a.kind === 'image' ? '一张图' : a.kind === 'pdf' ? '一个 PDF' : '一个文件'}：${a.file}）`)].filter(Boolean).join('\n');
  const kept = attached;
  const sentFiles = held.map(a => ({ file: a.file, kind: a.kind, name: a.name }));
  const sent = lastSent = Date.now();
  keepSaid(lead); ring = null;
  flying.push(...kept);   // 没发成要放回来，预览图先留着
  followEdits(); text.value = ''; followEdits();   // 没转成的录音留着，位置跟着清空的框挪到开头，还能重试
  attached = []; drawPics(); skillPick = ''; drawChip(); hideSlash();
  saveDraft(said || sentFiles.length ? { text: said, ...(sentFiles.length ? { files: sentFiles } : {}), at: sent, sent } : null);
  pinUntil = Date.now() + 2500;
  const pend = addPending(full, sent);
  // 安卓壳里且当前对话允许同步位置时，发消息前请求高精度定位并最多等 2 秒；超时不卡住发消息，后台拿到继续上报
  let placed = null;
  try {
    const syncJob = window.parent?.catboxSyncLocation?.(true, { id: params.get('id') || '', highAccuracy: true });
    if (syncJob && typeof syncJob.then === 'function') placed = Promise.race([syncJob.catch(() => false), new Promise(resolve => setTimeout(resolve, 2000))]);
  } catch { /* 跨域或无外壳忽略 */ }
  const after = Math.max(0, ...items.map(x => Number(x?.at) || 0));
  let kept4later = false;
  const r = await sayNext(async () => {
    await placed;
    if (heldAhead()) unsure = { text: full, mid: newMid() };
    else { const got = await sendSaid(full); if (got) return got; }
    kept4later = await holdUnsure(full, after);
    return kept4later ? new Response('{}') : null;
  });
  // 服务器收下了：去掉转圈，等推回来那条换掉；没收下：这一条撤掉，话放回输入框
  if (r?.ok && !kept4later) sentOk(pend);
  else { dropPending(pend); syncWelcome(); }
  for (const a of kept) { flying.splice(flying.indexOf(a), 1); if (r?.ok && a.url.startsWith('blob:')) URL.revokeObjectURL(a.url); }
  if (r?.ok) { pinUntil = Date.now() + 2500; scrollBottom(); if (readDraft()?.sent === sent) saveDraft(null); }
  if (!r?.ok) {
    if (said) text.value = text.value.trim() ? `${said}\n${text.value}` : said;
    if (kept.length) attached = [...kept, ...attached];
    drawPics();
    if (!skillPick && skill) skillPick = skill;
    drawChip();
    saveDraft(text.value.trim() ? { text: text.value, at: Date.now(), sent } : null);
    // 电脑回了话说不行的，说出原因；没连上的（没回应）照旧只把话放回来
    if (r) { const j = await r.json().catch(() => null); alert(r.status === 404 ? '没发出去，字放回输入框了' : j?.error || '没能发出去，请再试一次'); }
    else setTimeout(() => { if (!leaving && (!said || text.value.includes(said))) alert('没发出去，字放回输入框了'); }, 300);   // 刷新、关页把请求打断的不算：弹框会卡住离开
  }   // 没回音不等于没送到：留着记号，对话里真出现了这句再清
}
form.onsubmit = e => {
  e.preventDefault();
  // 手机上弹层的「确认」正压在发送钮上：连点两下，第二下落到发送钮，不能把框里的话发出去或打断
  if (phone && e.submitter === go && Date.now() - popShut < 400) return;
  submit({ allowStop: true });
};
// 手机上点发送：别让输入框失焦。失焦会先收键盘、整页跟着跳，这一下就落空了，得点好几次。
// 焦点是 mousedown 的默认动作挪走的，拦它就够；拦 pointerdown 在 WebKit 触屏上会连点击一起吞掉
go.addEventListener('mousedown', e => { if (document.activeElement === text) e.preventDefault(); });
// 回车照设置发送或换行；Shift+回车总是换行，⌘ / Ctrl+回车总是发送。输入法拼字时的回车是选字：以 compositionstart/end 为准（Mac 应用里有的输入法不拼字时回车也报 229）
let composing = false, composedAt = 0, lastKey = { at: 0 };
text.addEventListener('compositionstart', () => { composing = true; });
text.addEventListener('compositionend', () => { composing = false; composedAt = Date.now(); });
// 拼字中途失焦或切走项目时，Chromium 有时不补发 compositionend：主动清掉，免得回车一直发不出去
text.addEventListener('blur', () => { composing = false; });
document.addEventListener('visibilitychange', () => { if (document.hidden) composing = false; });
const picking = e => composing || e.isComposing || Date.now() - composedAt < 60;
text.addEventListener('keydown', e => {
  if (composing && !e.isComposing && e.keyCode !== 229) composing = false;
  lastKey = { key: e.key, shift: e.shiftKey, at: Date.now() };
  if (e.key === 'Enter' && !e.shiftKey && (enterSends() || e.metaKey || e.ctrlKey) && !picking(e)) { e.preventDefault(); submit(); }
});
// ↑↓ 翻发过的话：↑ 往前、↓ 往回，到头接着转；没发的那句也在圈里。框里有好几行时箭头先照常挪光标，挪不动了（最上一行按 ↑、最下一行按 ↓）才翻。
// 发过的 = 这段对话里「我」说的，加上这台设备记着的（清空对话后还翻得到）；平台代发的（执行待办、报错、跨对话、换模型接着做）不算：
// 条目带 by: 'platform'（server.mjs 的 term）；从 Agent 自己的记录恢复出来的没有这个标记，按开头认
const saidKey = `catbox-said:${params.get('id') ?? ''}`, SAID_ONE = 4000, SAID_ALL = 60000;
const readSaid = () => { try { const a = JSON.parse(localStorage.getItem(saidKey) || '[]'); return (Array.isArray(a) ? a : []).map(x => (typeof x === 'string' ? { text: x, at: 0 } : x)).filter(x => typeof x?.text === 'string'); } catch { return []; } };
if (incognito) try { localStorage.removeItem(saidKey); } catch { /* 忽略 */ }
// 只记最近的，太长的不记；存不下就算了，不去挤别段对话的离线记录；无痕对话不记
const keepSaid = s => {
  if (incognito) return;
  if (!s || s.length > SAID_ONE) return;
  const prev = readSaid();
  const lastAt = prev.length ? Number(prev[prev.length - 1].at) || 0 : 0;
  const at = Math.max(Date.now(), lastAt + 1);
  const list = [...prev.filter(x => x.text !== s), { text: s, at }].slice(-50);
  while (list.length > 1 && list.reduce((n, x) => n + x.text.length, 0) > SAID_ALL) list.shift();
  try { localStorage.setItem(saidKey, JSON.stringify(list)); } catch { /* 存不了就算了 */ }
};
const BY_PLATFORM = /^(?:【(?:定时任务「|更改设置|导入登录|执行待办|待议讨论|跨对话消息|跨对话回复|推送远端|平台)|\[(?:Scheduled task "|Change settings\]|Import sign-in\]|Run to-dos \(|CatBox · )|\(The chat "[^\n]+" could not be opened|⚠️|（「[^」]+」那段对话打不开|对话服务已经按你刚才的命令重启好了|CatBox 刚才重启了|额度应该恢复了，接着|试一下额度恢复了没有|已换成 .+接着刚才没做完的事|.+额度用完了，换成 .+接着做|接着做。$|后台任务已完成，结果已送达|The chat service has restarted as you asked; |CatBox just restarted\. These background items |Usage should be available again\. Continue |Checking whether usage is available again\. |Switched to [^\n]+\. Continue the unfinished work\.$|[^\n]+ ran out of usage, so this chat moved to |The background task has finished and its result has been delivered\.|Continue the work that was interrupted\.$|这是从上一个 Agent 交接过来的对话|这段对话中间交给别的 Agent 做了一段)/;
// 每个 { text, skill }：带技能的拆成标签和正文，发的时候按现在的 Agent 重新拼
const saidOf = s => { const head = skillHead(s); return head ? { text: head.rest, skill: head.name } : { text: s, skill: '' }; };
const same = (a, b) => a.text === b.text && a.skill === b.skill;
ring = null;   // { list, at, drafts }：list 最后面几个（drafts 个）是没发的，at 是现在显示哪个
function flip(step) {
  const now = { text: text.value, skill: skillPick };
  if (!ring || !same(now, ring.list[ring.at])) {
    const local = readSaid();
    const localAt = new Map();
    for (const s of local) { const x = saidOf(s.text); localAt.set(`${x.skill}\0${x.text}`, Number(s.at) || 0); }
    const mine = items.filter(x => x?.k === 'me' && x.by !== 'platform' && !FROM_PAGE.test(String(x.text || ''))).map(x => ({ text: String(x.text || '').replace(PASTED, '').trim(), at: Number(x.at) || 0 })).filter(x => !BY_PLATFORM.test(x.text)).map(m => {
      const x = saidOf(m.text), la = localAt.get(`${x.skill}\0${x.text}`);
      // 刚发出那句经服务端落盘回推的 at 可能晚于下一句的本地发送时间，在回推窗口内保留本地发送时间以免 ↑ 翻历史顺序反转
      return la > 0 && m.at >= la && m.at - la < 120000 ? { ...m, at: la } : m;
    });
    // 翻出旧话改了几个字再翻：原来没发的那句还在圈里
    const drafts = [...(ring ? ring.list.slice(-ring.drafts).slice(-3) : []), now].filter((d, i, all) => i === all.length - 1 || ((d.text.trim() || d.skill) && !all.slice(i + 1).some(x => same(x, d))));
    const list = [];
    for (const s of [...local, ...mine].sort((a, b) => a.at - b.at).reverse()) { const x = saidOf(s.text); if ((x.text || x.skill) && ![...list, ...drafts].some(y => same(x, y))) list.unshift(x); }   // 重复的只留最近那次
    if (!list.length || step > 0) return false;   // 还没翻起来时 ↓ 不管
    ring = { list: [...list, ...drafts], at: list.length + drafts.length - 1, drafts: drafts.length };
  }
  ring.at = (ring.at + step + ring.list.length) % ring.list.length;
  const to = ring.list[ring.at];
  text.value = to.text;
  if (skillPick !== to.skill) { skillPick = to.skill; drawChip(); }
  text.selectionStart = text.selectionEnd = text.value.length;
  text.dispatchEvent(new Event('input'));
  hideSlash();
  text.scrollTop = text.scrollHeight;
  return true;
}
// 正翻着、没动过
const flipping = () => !!ring && same({ text: text.value, skill: skillPick }, ring.list[ring.at]);
// 框里的字是不是只占一行（自动折行的也算多行）
function oneLine() {
  if (text.value.includes('\n')) return false;
  const { height, minHeight } = text.style, cs = getComputedStyle(text), top = text.scrollTop;
  text.style.minHeight = '0'; text.style.height = '0';
  const h = text.scrollHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
  text.style.height = height; text.style.minHeight = minHeight; text.scrollTop = top;
  return h < (parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.5) * 1.6;
}
text.addEventListener('keydown', e => {
  if ((e.key !== 'ArrowUp' && e.key !== 'ArrowDown') || e.defaultPrevented || e.shiftKey || e.altKey || e.metaKey || e.ctrlKey || e.keyCode === 229 || picking(e)) return;
  const step = e.key === 'ArrowUp' ? -1 : 1, a = text.selectionStart, b = text.selectionEnd, end = text.value.length;
  // 正翻着、没动过：直接翻下一个；只有一行，或光标已经在最头上（↑）、最末尾（↓）：也直接翻
  if (a === b && ((flipping() && a === end) || a === (step < 0 ? 0 : end) || oneLine())) { if (flip(step)) e.preventDefault(); return; }
  // 好几行：先让光标自己走，走不动才翻（Mac 上走不动时会先跳到最头上或最末尾，再按一下就翻）
  if (a === b) setTimeout(() => { if (text.selectionStart === a && text.selectionEnd === b && text.value.length === end) flip(step); });
});
// 回车没以 keydown 报上来、却要往框里换行：一样当送出（Shift+回车照样换行；设成换行的就换行）
text.addEventListener('beforeinput', e => {
  if (e.inputType !== 'insertLineBreak' && e.inputType !== 'insertParagraph') return;
  if (picking(e) || (lastKey.shift && Date.now() - lastKey.at < 500)) return;
  if (!slashMenu.hidden) { e.preventDefault(); void pickSlash(slashList[slashSel]); return; }
  if (!enterSends()) return;
  e.preventDefault(); submit();
});
// Esc 打断，和终端里一样；先关上面盖着的（看大图、下拉面板、确认框），输入法选字时按的 Esc（取消候选）不算
document.addEventListener('keydown', e => {
  if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing || e.keyCode === 229 || composing) return;
  if (closeViewer()) return;
  if (!pop.hidden) { closePop(false); return; }
  if ($('sure').open) return;
  if (phase === 'run' || phase === 'ask') void askStop();
});
if (!phone) { if (!hidden()) text.focus(); window.addEventListener('focus', () => { if (!hidden()) text.focus(); }); }
window.visualViewport?.addEventListener('resize', () => {
  document.body.style.height = phone ? `${window.visualViewport.height}px` : '';
});

// 厂商、模型、强度：输入框下面三个下拉，旁边是这个模型还剩多少额度（5 小时、每周）。
// 剪辑页（外面那一层）告诉这一段能选哪些、现在是哪个、还剩多少；选了告诉它，由它存、交接、重开（见 web/edit.js）
// 选模型那张卡和额度圆环、额度条：和设置里「添加备用模型」共用 model-picker.js
const { EFFORT, WEEK, clock, WINDOW_MS, resetLabel, ringsOf, usageLinesOf } = window.catboxPicker;
const vendorBox = $('vendor'), modelBox = $('model'), useBox = $('usage'), drawBox = $('draw'), drawUse = $('drawuse'), under = vendorBox.parentElement;
let tune = null;
const opt = (value, label, on) => { const o = document.createElement('option'); o.value = value; o.textContent = label; o.selected = on; return o; };
const modelsOf = agent => tune.models.filter(x => x.agent === agent);
// 模型和强度：优先保留该厂商上次选过的强度，没有再回退到 high 或首个可用强度
const levelOf = (list, m, effort) => (effort && m?.efforts?.includes(effort) ? effort : (m?.efforts?.includes('high') ? 'high' : (m?.efforts?.[0] || '')));
function choicesOf(list) {
  const top = list[0], out = [];
  // 标签一律「模型 · 强度」：模型有强度就写上，没有强度选项的（本地模型）只写模型名
  const label = (m, e) => `${m.name}${e ? ` · ${EFFORT[e] || e}` : ''}`;
  if (top) {
    for (const e of ['high', 'medium']) if (top.efforts?.includes(e)) out.push([top, e, label(top, e)]);
    if (!out.length) { const e = levelOf(list, top, ''); out.push([top, e, label(top, e)]); }
  }
  for (const m of list.slice(1)) { const e = levelOf(list, m, ''); out.push([m, e, label(m, e)]); }
  return out;
}
function drawPick() {
  const agents = [...new Map(tune.models.map(x => [x.agent, x.group])).entries()];
  vendorBox.replaceChildren(...agents.map(([a, g]) => opt(a, g, a === tune.agent)));
  const list = modelsOf(tune.agent), all = choicesOf(list), key = (m, e) => `${m}|${e}`;
  // 现在用的不在这几项里（以前选的别的强度、清单里没有的模型）也列上，不悄悄改掉
  const now = key(tune.model, tune.effort || '');
  if (!all.some(([m, e]) => key(m.model, e) === now)) {
    const m = list.find(x => x.model === tune.model);
    all.push([{ model: tune.model }, tune.effort || '', `${m?.name || tune.model || '默认模型'}${tune.effort ? ` · ${EFFORT[tune.effort] || tune.effort}` : ''}`]);
  }
  modelBox.replaceChildren(...all.map(([m, e, text]) => opt(key(m.model, e), text, key(m.model, e) === now)));
}
function choose(want) {
  for (const b of [vendorBox, modelBox, $('model-btn')]) if (b) b.disabled = true;
  const picked = tune?.models?.find(x => x.agent === want.agent && x.model === want.model);
  const lbl = picked ? `${want.agent !== tune?.agent ? `${picked.group} ` : ''}${picked.name}${want.effort ? ` · ${EFFORT[want.effort] || want.effort}` : ''}` : (want.model || want.agent || '');
  pickPending = true;
  const seq = ++pickSeq;
  clearTimeout(doneTimer);
  localSwitching = { label: lbl, state: 'sending', cross: want.agent !== tune?.agent };
  showSwitching();
  // 切换模型/厂商时先展示缓存的余额，绝不清空导致用量圆环闪没
  const cached = allUsageByAgent[want.agent];
  if (cached) {
    usageBy = cached.byModel || {};
    const wins = cached.byModel?.[want.model]?.length ? cached.byModel[want.model] : (cached.windows || []);
    drawUsage(wins, !!cached.authNeeded, want.agent);
  } else waitUsage();
  downSwitch = !!down;
  window.parent.postMessage({ catbox: 'pick', ...want, pickSeq: seq }, '*');
}
// 换厂商：用最近在任意对话确认的模型和强度，没选过用第一个模型
// 换厂商要停下这一段、交接给另一家：先问一句，不换就把下拉放回去
const sure = $('sure');
// data-keys：最近一下是键盘（Tab、方向键），弹窗里的焦点框才画（chat.css；外壳 shell.js 的 watchKeys 同一个做法）
const keysAre = on => document.documentElement.toggleAttribute('data-keys', on);
keysAre(true);
document.addEventListener('pointerdown', () => keysAre(false), true);
document.addEventListener('keydown', e => { if (/^(?:Tab|Arrow|F10$|ContextMenu$)/.test(e.key)) keysAre(true); }, true);
function ask(title, text, yes = '换') {
  return new Promise(resolve => {
    if (sure.open) sure.close();
    $('sure-yes').textContent = yes;
    let settled = false;
    const finish = val => { if (settled) return; settled = true; if (sure.open) sure.close(val); resolve(val === 'yes'); };
    sure.querySelector('h3').textContent = title; sure.querySelector('p').textContent = text;
    sure.returnValue = '';
    $('sure-no').onclick = () => finish('no');
    sure.querySelector('form').onsubmit = e => { e.preventDefault(); finish(e.submitter?.value || 'yes'); };
    sure.oncancel = e => { e.preventDefault(); finish('no'); };
    sure.onclose = () => finish(sure.returnValue);
    sure.showModal();
    $('sure-yes').focus();
  });
}
vendorBox.onchange = async () => {
  const agent = vendorBox.value, list = modelsOf(agent), had = tune.tunes[agent] || {};
  const m = list.find(x => x.model === had.model) || list[0];
  if (!m) return;
  const name = m.group, busy = phase === 'run' || phase === 'ask';
  if (!(await ask(`换成 ${name}？`, `${busy ? '当前回复结束后，' : ''}这一段写好交接稿交给 ${name} 接着做。`))) { vendorBox.value = tune.agent; vendorBox.redraw(); return; }
  choose({ agent, model: m.model, effort: levelOf(list, m, had.effort) });
};
// 生图用哪家与模型：选了告诉外面那一层存（这一段自己的）；Agent 生图前去问平台
const imgAgentOf = v => String(v || '').split(':')[0];
function drawImage() {
  const t = tune.image;
  drawBox.hidden = !t?.options?.length;
  if (!t?.options?.length) return;
  const curKey = t.key || t.agent;
  const list = t.options.map(o => opt(o.key || o.agent, o.name, (o.key || o.agent) === curKey));
  if (!t.options.some(o => (o.key || o.agent) === curKey)) list.unshift(opt(curKey, t.name || t.agent, true));
  drawBox.replaceChildren(...list);
}
drawBox.onchange = () => { drawUse.replaceChildren(...imageRings(drawBox.value)); syncModelBtnTip(); window.parent.postMessage({ catbox: 'image', agent: drawBox.value }, '*'); };
modelBox.onchange = () => {
  const [model, effort] = modelBox.value.split('|');
  choose({ agent: tune.agent, model, effort });
};
// 额度：一个圆，外圈 5 小时（一道环），里面紧挨着是每周（实心扇形），圈的长短是还剩多少，颜色也是：用完红、剩一半左右黄、满的绿，中间连续变。
// 模型按钮右边画现在用的，菜单里每个模型旁边画它自己的。鼠标一停上去立刻出提示（两样各还剩多少、几点恢复），移走就没
let usageBy = {}, imageBy = {};
const imageRings = val => ringsOf(imageBy[imgAgentOf(val)]?.windows);
const authNeededBy = {};
function loginBtn(agent, label = '去登录') {
  const b = el('button', 'loginbtn', label);
  b.type = 'button';
  b.dataset.agent = agent;
  b.onclick = e => {
    e.stopPropagation();
    if (b.disabled) return;
    b.disabled = true;
    b.textContent = '请在浏览器完成登录…';
    window.parent?.postMessage({ catbox: 'login', agent }, '*');
    setTimeout(() => { if (b.isConnected && b.disabled) { b.disabled = false; b.textContent = label; } }, 15000);
  };
  return b;
}
let lastChatWins = [], lastChatAuth = false, usageWait = 0;
// 这一家的额度还没到（本机也没存过）：额度圈那里先转圈；外壳一直没送来（取额度失败）20 秒后收掉，不一直转
function waitUsage() {
  clearTimeout(usageWait);
  for (const b of [useBox, $('musage')]) b?.replaceChildren(el('span', 'cb-loading inline'));
  usageWait = setTimeout(() => { usageWait = 0; for (const b of [useBox, $('musage')]) if (b?.firstElementChild?.classList.contains('cb-loading')) b.replaceChildren(); }, 20000);
}
// 页面开着跨过了重置时间：当场按已重置重画
setInterval(() => {
  const now = Date.now();
  const chatExpired = lastChatWins.some(w => w?.resetAt && w.resetAt <= now);
  const imgExpired = Object.values(imageBy).some(x => (x?.windows || []).some(w => w?.resetAt && w.resetAt <= now));
  if (chatExpired || imgExpired) {
    allUsageByAgent = freshBook(allUsageByAgent);
    usageBy = freshBook({ x: { byModel: usageBy } }).x.byModel;
    imageBy = freshImgBook(imageBy);
    drawUsage(lastChatWins, lastChatAuth);
    dialogRender?.();
  }
}, 30000);
function syncModelBtnTip() {
  const btn = $('model-btn');
  if (!btn) return;
  for (const r of btn.querySelectorAll('.ring[data-tip], .qdot[data-tip]')) delete r.dataset.tip;
  delete btn.dataset.tip;
}
// 额度窗口过了重置时间（外壳或本页存的是旧数据）：当场按已重置显示，等新数据来再换
// 到点的窗口按已重置算；生图用完的那一条到点就是「可用」（不报剩多少）
const freshWins = ws => (Array.isArray(ws) ? ws.map(w => (w && w.resetAt && w.resetAt <= Date.now() ? { ...w, left: w.key === 'image' ? null : 100, resetAt: 0 } : w)) : ws);
const freshBook = b => Object.fromEntries(Object.entries(b || {}).map(([a, x]) => [a, { ...x, windows: freshWins(x?.windows), byModel: Object.fromEntries(Object.entries(x?.byModel || {}).map(([m, ws]) => [m, freshWins(ws)])) }]));
const freshImgBook = b => Object.fromEntries(Object.entries(b || {}).map(([a, x]) => [a, { ...x, windows: freshWins(x?.windows || []) }]));
function drawUsage(windows, authNeeded = false, agent = tune?.agent) {
  clearTimeout(usageWait); usageWait = 0;
  windows = freshWins(windows);
  lastChatWins = Array.isArray(windows) ? windows : [];
  lastChatAuth = !!authNeeded;
  if (agent) {
    authNeededBy[agent] = !!authNeeded;
    if (!authNeeded) {
      for (const b of document.querySelectorAll(`.row.note .loginbtn[data-agent="${agent}"]`)) b.remove();
    }
  }
  let loginSlot = $('login-slot');
  if (!loginSlot) {
    const mb = $('model-btn');
    if (mb) { loginSlot = el('span', 'loginslot'); loginSlot.id = 'login-slot'; mb.after(loginSlot); }
  }
  if (authNeeded && (agent === 'claude' || agent === 'codex')) {
    useBox.replaceChildren(el('span', 'logintag', '未登录'));
    if (loginSlot) { loginSlot.hidden = false; loginSlot.replaceChildren(loginBtn(agent, agent === 'claude' ? '去登录 Claude' : '去登录 Codex')); }
  } else {
    useBox.replaceChildren(...ringsOf(windows));
    if (loginSlot) { loginSlot.hidden = true; loginSlot.replaceChildren(); }
  }
  drawUse.replaceChildren(...imageRings(drawBox.value));
  syncModelBtnTip();
  const mu = $('musage');
  if (mu) {
    if (authNeeded && (agent === 'claude' || agent === 'codex')) mu.replaceChildren(el('span', 'logintag', '未登录'));
    else mu.replaceChildren(...ringsOf(windows));
  }
  tip.hidden = true;
}
const tip = el('div', 'tip'); tip.setAttribute('role', 'tooltip'); tip.hidden = true; document.body.append(tip);
document.addEventListener('pointerover', e => {
  // 只给鼠标：手机上手指一点也会发 pointerover，说明框弹出来就收不掉
  if (e.pointerType !== 'mouse') return;
  const r = e.target.closest?.('[data-tip]'); if (!r) return;
  tip.textContent = r.dataset.tip; tip.hidden = false;
  const box = r.getBoundingClientRect(), w = tip.offsetWidth;
  tip.style.left = `${Math.max(6, Math.min(box.left + box.width / 2 - w / 2, innerWidth - w - 6))}px`;
  tip.style.top = `${Math.max(6, box.top - tip.offsetHeight - 6)}px`;
});
document.addEventListener('pointerout', e => { const r = e.target.closest?.('[data-tip]'); if (r && e.relatedTarget?.closest?.('[data-tip]') !== r) tip.hidden = true; });
// 厂商、模型用自己画的菜单：<select> 留着存选项和选中的（藏起来），上面盖一个按钮，点开往上弹一列，高度用满输入框上面的空间
const pop = el('div', 'menu'); pop.setAttribute('role', 'listbox'); pop.hidden = true; document.body.append(pop);
const popback = $('popback');
let popFor = null, popShut = 0;
function closePop(back) {
  if (pop.hidden) return;
  popShut = Date.now();
  pop.hidden = true;
  pop.classList.remove('mpicker');
  pop.style.minWidth = '';
  if (popback) popback.hidden = true;
  popFor?.btn?.setAttribute?.('aria-expanded', 'false');
  if (back) popFor?.btn?.focus?.();
  popFor = null;
  dialogDraft = null;
  dialogRender = null;
}
if (popback) popback.onclick = () => closePop(false);
function openPop(sel, btn) {
  tip.hidden = true;
  if (popFor?.sel === sel) { closePop(true); return; }
  closePop(false);
  popFor = { sel, btn };
  const label = sel.getAttribute('aria-label') || '';
  pop.setAttribute('aria-label', label);
  const head = phone ? [el('div', 'menu-grip'), ...(label ? [el('div', 'menu-title', label)] : [])] : [];
  pop.replaceChildren(...head, ...[...sel.options].map(o => {
    const b = el('button', 'item'); b.type = 'button'; b.append(el('span', 'iname', o.textContent));
    if (sel === modelBox || sel === drawBox) { const rs = sel === drawBox ? imageRings(o.value) : ringsOf(usageBy[o.value.split('|')[0]]); if (rs.length) { const box = el('span', 'irings'); box.append(...rs); b.append(box); } } b.setAttribute('role', 'option'); b.setAttribute('aria-selected', String(o.selected)); b.dataset.value = o.value;
    b.onclick = () => { closePop(true); if (sel.value !== o.value) { sel.value = o.value; sel.dispatchEvent(new Event('change')); } };
    return b;
  }));
  if (phone) {
    if (popback) popback.hidden = false;
  } else {
    const r = btn.getBoundingClientRect();
    pop.style.left = `${Math.max(8, Math.min(r.left, innerWidth - 308))}px`;
    pop.style.bottom = `${innerHeight - r.top + 6}px`;
    pop.style.maxHeight = `${Math.max(120, r.top - 14)}px`;
    pop.style.minWidth = `${Math.max(r.width, 160)}px`;
  }
  pop.hidden = false; btn.setAttribute('aria-expanded', 'true');
  const on = pop.querySelector('[aria-selected="true"]') || pop.querySelector('.item');
  on?.scrollIntoView({ block: 'nearest' }); if (!phone) on?.focus();
}
// 选模型弹窗里：能点的按钮、所在的那一栏；哪一项（栏里的第几个栏、写的什么），重画后认得出
const popBtns = (box = pop) => [...box.querySelectorAll('button:not(:disabled)')].filter(b => b.offsetParent);
const colOf = b => b?.closest('.mp-col, .mp-img-opts, .mp-acts');
const optKey = b => `${[...pop.querySelectorAll('.mp-col, .mp-img-opts, .mp-acts')].indexOf(colOf(b))}|${b.querySelector('.mp-name')?.textContent || b.textContent}`;
pop.addEventListener('keydown', e => {
  if (popFor?.sel === 'dialog') {
    const cur = document.activeElement, all = popBtns(), step = (list, d) => list[(list.indexOf(cur) + d + list.length) % list.length]?.focus();
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closePop(true); }
    // Tab 在弹窗里循环；↑↓ 在本栏里走；←→ 到旁边一栏
    else if (e.key === 'Tab') { e.preventDefault(); step(all, e.shiftKey ? -1 : 1); }
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); step(popBtns(colOf(cur) || pop), e.key === 'ArrowDown' ? 1 : -1); }
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      const cols = [...pop.querySelectorAll('.mp-col')], i = cols.indexOf(colOf(cur)), to = cols[i + (e.key === 'ArrowRight' ? 1 : -1)];
      if (i >= 0 && to) { e.preventDefault(); (to.querySelector('.mp-opt[aria-selected="true"]') || popBtns(to)[0])?.focus(); }
    }
    return;
  }
  const items = [...pop.children], i = items.indexOf(document.activeElement);
  if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closePop(true); }
  else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); items[(i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus(); }
  else if (e.key === 'Home' || e.key === 'End') { e.preventDefault(); (e.key === 'Home' ? items[0] : items.at(-1))?.focus(); }
  else if (e.key === 'Tab') closePop(false);
});
document.addEventListener('pointerdown', e => { if (popFor && !pop.contains(e.target) && !popFor.btn.contains(e.target)) closePop(false); });
window.addEventListener('resize', () => closePop(false));
window.addEventListener('blur', () => closePop(false));
function menuFor(sel, slot = null) {
  const btn = el('button', 'pick'); btn.type = 'button'; btn.id = `${sel.id}-btn`;
  btn.setAttribute('aria-haspopup', 'listbox'); btn.setAttribute('aria-expanded', 'false'); btn.setAttribute('aria-label', sel.getAttribute('aria-label'));
  // 生图的按钮前面一个画笔，鼠标停上去说是生图
  if (sel.classList.contains('tool')) { btn.classList.add('tool', sel.id); btn.dataset.tip = sel.getAttribute('aria-label'); btn.append(el('span', 'icon')); }
  const label = el('span', 'plabel'); btn.append(label);
  if (slot) btn.append(slot);
  let drawTag = null, drawName = null;
  if (sel === modelBox) {
    drawTag = el('span', 'pdraw'); drawTag.hidden = true;
    drawName = el('span', 'dname'); drawName.translate = false;
    drawTag.append(el('span', 'icon'), drawName, drawUse);
    btn.append(drawTag);
  }
  sel.classList.add('raw'); sel.classList.remove('pick'); sel.tabIndex = -1; sel.setAttribute('aria-hidden', 'true');
  sel.after(btn);
  const redraw = () => {
    if (sel === modelBox) {
      const v = vendorBox.selectedOptions[0]?.textContent || '';
      const m = sel.selectedOptions[0]?.textContent || '';
      label.textContent = v && m ? `${v} · ${m}` : (m || v);
      const d = !drawBox.hidden ? (drawBox.selectedOptions[0]?.textContent || '') : '';
      if (drawTag && drawName) { drawTag.hidden = !d; drawName.textContent = `${document.documentElement.lang === 'en' ? 'Images: ' : '画图：'}${window.catboxT ? window.catboxT(d) : d}`; }
      btn.disabled = sel.disabled && vendorBox.disabled;
      btn.hidden = sel.hidden && vendorBox.hidden;
      syncModelBtnTip();
    } else {
      label.textContent = sel.selectedOptions[0]?.textContent || '';
      btn.disabled = sel.disabled;
      btn.hidden = sel.hidden;
    }
    if (popFor?.sel === sel) closePop(false);
  };
  btn.onclick = () => (sel === modelBox ? openModelDialog(btn) : openPop(sel, btn));
  btn.addEventListener('keydown', e => { if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); if (sel === modelBox) openModelDialog(btn); else openPop(sel, btn); } });
  new MutationObserver(redraw).observe(sel, { attributes: true, attributeFilter: ['disabled', 'hidden'], childList: true, subtree: true });
  sel.addEventListener('change', redraw);
  if (sel === modelBox) {
    for (const s of [vendorBox, drawBox]) {
      new MutationObserver(redraw).observe(s, { attributes: true, attributeFilter: ['disabled', 'hidden'], childList: true, subtree: true });
      s.addEventListener('change', redraw);
    }
  }
  sel.redraw = redraw;
  redraw();
}
vendorBox.classList.add('raw'); vendorBox.classList.remove('pick'); vendorBox.tabIndex = -1; vendorBox.setAttribute('aria-hidden', 'true');
vendorBox.redraw = () => modelBox.redraw?.();
drawBox.classList.add('raw'); drawBox.classList.remove('pick'); drawBox.tabIndex = -1; drawBox.setAttribute('aria-hidden', 'true');
menuFor(modelBox, useBox);
// 桌面端与手机端复用的统一模型选择弹窗：三栏（厂商 / 模型 / 思考强度）+ 实时余额预览 + 确认生效
const mModelBtn = $('mmodel');
let allUsageByAgent = {};
let allUsageLoaded = false;
let dialogDraft = null;
let dialogRender = null;

function syncMobileBtn() {
  if (!mModelBtn) return;
  const lbl = mModelBtn.querySelector('.mlabel');
  const mText = modelBox.selectedOptions[0]?.textContent || vendorBox.selectedOptions[0]?.textContent || '';
  if (lbl) lbl.textContent = mText;
  mModelBtn.disabled = modelBox.disabled && vendorBox.disabled;
}

function agentUsageInfo(agent) {
  if (allUsageByAgent[agent]) return allUsageByAgent[agent];
  if (tune && agent === tune.agent) return { windows: Object.values(usageBy)[0] || [], byModel: usageBy, authNeeded: !!authNeededBy[agent] };
  return null;
}

// 弹窗里还没动过的草稿跟着现在的配置走；动过了就留着用户选的
var dialogTouched = false;
const freshDraft = () => ({ agent: tune.agent, model: tune.model, effort: tune.effort || '', image: drawBox.value || tune.image?.agent || '' });
function openModelDialog(anchorBtn) {
  if (pickPending || !tune?.models?.length) return;
  tip.hidden = true;
  if (popFor?.sel === 'dialog') { closePop(false); return; }
  closePop(false);
  popFor = { sel: 'dialog', btn: anchorBtn || mModelBtn || vendorBox };
  pop.classList.add('mpicker');
  pop.setAttribute('aria-label', '选择模型');
  dialogTouched = false;
  // 聊起来以后第一次点开：说清换一家不会从头来
  const firstLook = talked() && (() => { try { const seen = localStorage.getItem('catbox.tip.switch'); localStorage.setItem('catbox.tip.switch', '1'); return !seen; } catch { return false; } })();
  dialogDraft = freshDraft();

  // 要各家的余额；读过的在后台刷新，不挡弹窗打开
  window.parent?.postMessage({ catbox: 'want-all-usage' }, '*');

  const agents = [...new Map(tune.models.map(x => [x.agent, x.group])).entries()];
  // 按当前已启用选项里三栏的最大行数锁定列表高度：既不留多余空白，切厂商也不跳动
  const maxRows = Math.max(
    agents.length,
    ...agents.map(([ag]) => modelsOf(ag).length),
    ...tune.models.map(m => (m.efforts?.length || 1)),
    1,
  );
  pop.style.setProperty('--mp-list-h', `${Math.min(260, maxRows * 35 + 8)}px`);
  pop.style.removeProperty('--mp-list-fit');
  const render = () => {
    if (popFor?.sel !== 'dialog' || !dialogDraft) return;
    const mainCard = window.catboxPicker.card({
      models: tune.models, draft: dialogDraft, usage: agentUsageInfo, loaded: allUsageLoaded, login: loginBtn,
      prefer: ag => tune.tunes[ag],
      onChange: () => { dialogTouched = true; render(); showPicked(); },
    });

    // 桌面端与手机端统一附带生图选择卡（同款 .mp-card 整体卡片：一行选生图 Agent，每家一个，底部同步展示额度）
    const extra = [];
    const imgOpts = tune.image?.options || [];
    if (!drawBox.hidden && imgOpts.length) {
      const goes = !dialogDraft.imagePicked && tune.image?.follow?.[dialogDraft.agent];
      if (goes) dialogDraft.image = goes;
      const matchedOpt = imgOpts.find(o => (o.key || o.agent) === dialogDraft.image || o.agent === imgAgentOf(dialogDraft.image));
      const curOpt = matchedOpt || imgOpts[0];
      const dImgAg = matchedOpt ? matchedOpt.agent : '';
      if (matchedOpt) dialogDraft.image = matchedOpt.key || matchedOpt.agent;

      const imgCard = el('div', 'mp-card img');
      const row = el('div', 'mp-img-row');
      row.append(el('span', 'mp-img-label', '生图'));
      const optsWrap = el('div', 'mp-img-opts');
      for (const o of imgOpts) {
        const k = o.key || o.agent;
        const b = el('button', 'mp-opt compact'); b.type = 'button';
        b.setAttribute('aria-selected', String(o.agent === dImgAg));
        const nm = el('span', 'mp-name', window.catboxT ? window.catboxT(o.vendorName || o.name) : (o.vendorName || o.name)); nm.translate = false;
        b.append(nm);
        const rs = imageRings(o.agent);
        if (rs.length) { const rb = el('span', 'irings'); rb.append(...rs); b.append(rb); }
        b.onclick = () => {
          if (dImgAg === o.agent) return;
          dialogDraft.image = k; dialogDraft.imagePicked = true;
          dialogTouched = true;
          render();
        };
        optsWrap.append(b);
      }
      row.append(optsWrap);

      const iqBar = el('div', 'mp-quota');
      const qAg = dImgAg || curOpt.agent;
      const imgWins = imageBy[qAg]?.windows?.length ? imageBy[qAg].windows : (agentUsageInfo(qAg)?.windows || []);
      if (imgWins.length) {
        iqBar.append(usageLinesOf(imgWins));
      } else if (qAg === 'local') {
        iqBar.append(el('span', 'mp-qtxt mute', '本地运行 · 无额度限制'));
      } else {
        iqBar.append(allUsageLoaded ? el('span', 'mp-qtxt mute', '暂无额度数据') : el('span', 'cb-loading inline'));
      }

      imgCard.append(row, iqBar);
      extra.push(imgCard);
    }

    // 底部确认栏：无缝切换，不暴露底层交接细节
    const chatChanged = dialogDraft.agent !== tune.agent || dialogDraft.model !== tune.model || dialogDraft.effort !== (tune.effort || '');
    const imageChanged = !drawBox.hidden && drawBox.options.length > 0 && !!dialogDraft.image && dialogDraft.image !== drawBox.value && (dialogDraft.imagePicked || !tune.image?.follow?.[dialogDraft.agent]);
    const changed = chatChanged || imageChanged;
    const foot = el('div', 'mp-foot');
    const acts = el('div', 'mp-acts');
    const cancel = el('button', 'mp-btn', '取消'); cancel.type = 'button';
    cancel.onclick = () => closePop(true);
    const ok = el('button', 'mp-btn main', '确认');
    ok.type = 'button';
    ok.disabled = !changed;
    ok.onclick = () => {
      const want = { agent: dialogDraft.agent, model: dialogDraft.model, effort: dialogDraft.effort };
      const nextImg = dialogDraft.image;
      closePop(true);
      if (imageChanged && nextImg) { drawBox.value = nextImg; drawBox.dispatchEvent(new Event('change')); }
      if (chatChanged) choose(want);
    };
    acts.append(cancel, ok);
    if (firstLook) foot.append(el('p', 'mp-tip', '换一家会接着刚才的进度，不用重说'));
    foot.append(acts);

    const body = el('div', 'mp-body');
    body.append(mainCard, ...extra);
    const head = phone ? [el('div', 'menu-grip')] : [];
    // 重画以后焦点回到原来那一项（键盘操作时）
    const at = pop.contains(document.activeElement) ? optKey(document.activeElement) : null;
    // 各处滚到哪了也放回去：Safari 点按钮不给焦点，靠上面那下焦点滚不回来
    const rolls = () => [pop, ...pop.querySelectorAll('.mp-body, .mp-list')], tops = rolls().map(x => x.scrollTop);
    pop.replaceChildren(...head, body, foot);
    rolls().forEach((x, i) => { if (tops[i]) x.scrollTop = tops[i]; });
    if (at) (popBtns().find(b => optKey(b) === at) || popBtns()[0])?.focus();
  };

  // 刚选的那项露全（换了 Agent，列表是新的一份）；只滚它那一栏，不带动外面
  const showPicked = () => {
    for (const list of pop.querySelectorAll('.mp-list')) {
      const on = list.querySelector('[aria-selected="true"]'); if (!on) continue;
      const a = list.getBoundingClientRect(), b = on.getBoundingClientRect();
      if (b.top < a.top) list.scrollTop -= a.top - b.top; else if (b.bottom > a.bottom) list.scrollTop += b.bottom - a.bottom;
    }
  };

  dialogRender = render;
  render();

  if (popback) popback.hidden = false;
  if (!phone && anchorBtn) {
    const r = anchorBtn.getBoundingClientRect();
    const w = Math.min(540, innerWidth - 16);
    pop.style.left = `${Math.max(8, Math.min(r.left, innerWidth - w - 8))}px`;
    pop.style.bottom = `${innerHeight - r.top + 8}px`;
    pop.style.maxHeight = `${Math.max(220, r.top - 16)}px`;
    pop.style.minWidth = `${w}px`;
  }
  pop.hidden = false;
  // 矮屏（iPad 横屏这类）放不下：先收模型列表下面的空白，整窗尽量不用滚就看得到「确认」（等弹出动画走完再量）
  const fitList = () => {
    if (popFor?.sel !== 'dialog' || pop.hidden) return;
    const scroller = pop.querySelector('.mp-body') || pop;
    const over = scroller.scrollHeight - scroller.clientHeight;
    if (over <= 0) return;
    const now = parseFloat(pop.style.getPropertyValue('--mp-list-fit')) || Math.min(260, maxRows * 35 + 8);
    const fit = `${Math.max(3 * 35 + 8, now - over)}px`;
    pop.style.setProperty('--mp-list-h', fit);
    pop.style.setProperty('--mp-list-fit', fit);
  };
  fitList();
  setTimeout(fitList, 400);
  popFor.btn?.setAttribute?.('aria-expanded', 'true');
  if (!phone) (pop.querySelector('.mp-opt[aria-selected="true"]') || popBtns()[0])?.focus();
}

if (mModelBtn) {
  mModelBtn.onclick = () => openModelDialog(mModelBtn);
  for (const s of [vendorBox, modelBox, drawBox]) {
    new MutationObserver(syncMobileBtn).observe(s, { attributes: true, attributeFilter: ['disabled', 'hidden'], childList: true, subtree: true });
    s.addEventListener('change', syncMobileBtn);
  }
  syncMobileBtn();
}
window.addEventListener('message', e => {
  const d = e.data;
  if (e.source !== window.parent) return;
  if (d?.catbox === 'offline') { setChatOffline(!!d.on); return; }
  if (d?.catbox === 'ahead') { takeAhead(d); return; }
  if (d?.catbox === 'outbox') { drawHeld(); return; }
  if (d?.catbox === 'chat-msg') { if (d.id === TALK && muxActive && muxActive.es === stream && d.msg) handleStreamMessage(muxActive.seq, muxActive.extra, muxActive.es, d.msg); return; }
  if (d?.catbox === 'chat-err') { if (d.id === TALK && muxActive && muxActive.es === stream) handleStreamError(muxActive.seq, muxActive.es); return; }
  if (d?.catbox === 'chat-fallback') {
    if (d.id === TALK && useMux) {
      useMux = false;
      const cur = muxActive;
      muxActive = null;
      if (cur && cur.es === stream) { stream = null; connect(cur.seq, cur.extra); }
    }
    return;
  }
  if (d?.catbox === 'active') { clearTimeout(behindTimer); if (d.on) { syncActive(); void loadWaiting(); if (d.doneAt) behindTimer = setTimeout(() => catchUp(d.doneAt), 3000); } else disconnect(); return; }
  if (d?.catbox === 'jump' && Number(d.at)) { void jumpTo({ at: Number(d.at), k: d.k === 'ai' ? 'ai' : 'me' }); return; }
  if (d?.catbox === 'draft' && d.text) { fillDraft(String(d.text)); return; }
  if (d?.catbox === 'incoming-share' && d.payload) { acceptIncomingShare(d.payload); return; }
  if (d?.catbox === 'slash' && Array.isArray(d.skills)) { slashSkills = d.skills.filter(x => x && typeof x.name === 'string').map(x => ({ name: x.name, description: String(x.description || ''), own: !!x.own })); if (slashEditing && document.activeElement === text) drawSlash(); const names = JSON.stringify(slashSkills.map(x => x.name)); if (names !== slashNames) { slashNames = names; if (items.some(x => x?.k === 'me')) drawKeep(); } return; }
  if (d?.catbox === 'all-usage' && d.byAgent && typeof d.byAgent === 'object') { allUsageByAgent = freshBook(d.byAgent); allUsageLoaded = true; dialogRender?.(); return; }
  if (d?.catbox === 'usage' && tune && d.agent === tune.agent && d.model === tune.model && Array.isArray(d.windows)) { usageBy = d.byModel && typeof d.byModel === 'object' ? freshBook({ x: { byModel: d.byModel } }).x.byModel : {}; imageBy = d.imageBy && typeof d.imageBy === 'object' ? freshImgBook(d.imageBy) : {}; allUsageByAgent[d.agent] = { windows: freshWins(d.windows), byModel: usageBy, authNeeded: !!d.authNeeded }; drawUsage(d.windows, !!d.authNeeded); dialogRender?.(); return; }
  // 外壳换完了、现在的配置却没读到：放开按钮，留着手上的
  // 起不来时换了一家：换好了外壳会叫这一页接上，没换成就退回原来那家再开一次
  if (downSwitch && (d?.catbox === 'pick-over' || d?.catbox === 'tune')) { downSwitch = false; if (down && !stream && !joining && !hidden()) void join({ quiet: true, retry: true }); }
  if (d?.catbox === 'pick-over') { if (!d.pickSeq || d.pickSeq === pickSeq) { if (d.picked && localSwitching) { pickedDone(); if (tune) Object.assign(tune, { agent: String(d.picked.agent), model: String(d.picked.model), effort: String(d.picked.effort || '') }); } else localSwitching = null; clearPickPending(); showSwitching(); for (const b of [vendorBox, modelBox, $('model-btn')]) if (b) b.disabled = false; if (tune) drawPick(); } return; }
  if (d?.catbox !== 'tune' || !Array.isArray(d.models)) return;
  applyTune(d);
  if (incognito) { try { localStorage.removeItem(TUNE_KEY); } catch { /* 忽略 */ } } else try { localStorage.setItem(TUNE_KEY, JSON.stringify({ models: d.models, tunes: d.tunes, image: d.image, agent: d.agent, model: d.model, effort: d.effort })); } catch { /* 存不了就算了 */ }
});
function applyTune(d) {
  tune = { models: d.models.filter(x => x && typeof x.name === 'string').map(x => ({ agent: String(x.agent), model: String(x.model), name: x.name, group: String(x.group || x.agent), efforts: Array.isArray(x.efforts) ? x.efforts.map(String) : [] })), tunes: d.tunes && typeof d.tunes === 'object' ? d.tunes : {}, image: d.image && typeof d.image === 'object' ? d.image : null, agent: String(d.agent || ''), model: String(d.model || ''), effort: String(d.effort || '') };
  // 只有在途切换尚未发完、且这次 tune 是别的后台刷新（带不同 pickSeq 或不带 pickSeq）时，不提前解锁 pickPending
  const matchesPick = !pickPending || !d.fromBackground || d.pickSeq === pickSeq;
  if (matchesPick) { if (d.picked && localSwitching) pickedDone(); else if (localSwitching?.state !== 'done') localSwitching = null; clearPickPending(); showSwitching(); for (const b of [vendorBox, modelBox, $('model-btn')]) if (b) b.disabled = false; }
  drawPick(); drawImage();
  const cached = allUsageByAgent[tune.agent];
  if (cached) {
    usageBy = cached.byModel || {};
    const wins = cached.byModel?.[tune.model]?.length ? cached.byModel[tune.model] : (cached.windows || []);
    drawUsage(wins, !!cached.authNeeded);
  } else if (tune.models.length) waitUsage();
  under.hidden = !tune.models.length; $('tunewait').hidden = true;
  if (dialogDraft && !dialogTouched) dialogDraft = freshDraft();
  dialogRender?.();
}
// 刷新后第一帧就把底下的模型和额度画出来：用这一段上次的模型清单（本页存）和外壳存的各家额度（同源 catbox.usageCache），
// 外壳的新数据到了再原地换掉，不等、不闪、不跳
const TUNE_KEY = `catbox.tune.${params.get('id') ?? ''}`;
try {
  const last = JSON.parse(localStorage.getItem(TUNE_KEY) || 'null'), book = JSON.parse(localStorage.getItem('catbox.usageCache') || 'null');
  if (book && typeof book === 'object') {
    allUsageByAgent = freshBook(Object.fromEntries(Object.entries(book).map(([a, x]) => [a, { windows: x?.windows || [], byModel: x?.byModel || {}, authNeeded: !!x?.authNeeded }])));
    imageBy = freshImgBook(Object.fromEntries(Object.entries(book).map(([a, x]) => [a, { windows: x?.windows || [] }])));
  }
  if (Array.isArray(last?.models) && last.models.length) applyTune(last);
} catch { /* 没有缓存就等外壳 */ }


// 贴图、复制粘贴文件、拖文件、点 + 选文件（图片、PDF、文档等任意文件）：输入框最上面出一排预览卡片，右上角叉子拿掉；存进平台运行目录 uploads/，发的时候把路径跟在话后面
const pics = $('pics'), addBtn = $('addfile'), fileIn = $('filein');
function drawPics() {
  for (const a of [...pics.querySelectorAll('img')].map(i => i.src)) if (![...attached, ...flying].some(x => x.url === a)) URL.revokeObjectURL(a);
  pics.replaceChildren(...attached.map(a => {
    const isImg = a.kind === 'image' && a.url;
    const box = el('div', isImg ? 'pic' : 'pic doc'); box.title = a.name || '';
    if (!a.file && !a.bad) { box.dataset.wait = '1'; const up = el('span', 'up', a.up ? `${a.up}%` : ''); if (!a.up) up.append(el('i', 'cb-loading inline')); box.append(up); a.box = box; }
    if (a.bad) {
      box.dataset.bad = '1';
      if (a.src) {
        box.dataset.retry = '1';
        box.title = `${a.name || ''} — ${window.catboxT ? window.catboxT('上传失败，点此重试') : '上传失败，点此重试'}`;
        box.onclick = e => { if (e.target.closest('button')) return; e.stopPropagation(); void uploadOne(a); };   // 只重传，不顺带打开大图
      } else if (a.err) {
        box.title = `${a.name || ''} — ${window.catboxT ? window.catboxT(a.err) : a.err}`;
      }
    }
    // 图取不到（离线重开后）：换成文件卡片，不留破图
    if (isImg) box.append(Object.assign(el('img'), { src: a.url, alt: '', onerror: e => { if (!box.contains(e.target)) return; box.classList.add('doc'); e.target.replaceWith(el('span', 'badge', fileBadge(a.name)), Object.assign(el('span', 'fname', a.name || '图片'), { translate: false })); } }));
    else box.append(el('span', 'badge', a.kind === 'pdf' ? 'PDF' : fileBadge(a.name)), Object.assign(el('span', 'fname', a.name || '文件'), { translate: false }));
    const x = el('button', 'x'); x.type = 'button'; x.setAttribute('aria-label', '拿掉');
    x.onclick = () => {
      attached = attached.filter(y => y !== a); a.stop?.abort();
      // 没有还在传的了：不再等着自动发，要发再点
      if (!attached.some(y => !y.file && !y.bad)) sendAfterUp = false;
      drawPics(); setPhase(phase); text.focus();
    };
    box.append(x);
    return box;
  }));
  pics.hidden = !attached.length;
  form.toggleAttribute('data-pics', !!attached.length);
  grow();
  syncDraft();
}
{
  const d = readDraft();
  if (Array.isArray(d?.files)) attached = d.files.filter(f => typeof f?.file === 'string' && f.file).map(f => ({ url: f.kind === 'image' ? `api/agent/image${q}&path=${encodeURIComponent(f.file)}` : '', kind: String(f.kind || 'file'), name: String(f.name || ''), file: f.file, bad: false }));
  if (typeof d?.skill === 'string') skillPick = d.skill;
  draftOn = true;
  if (attached.length) drawPics();
  if (skillPick) drawChip();
}
async function upload(files) {
  const batch = [];   // 一次选的先都摆出来再挨个传：中途点了发送，等的是这一批全部
  for (const f of files) {
    if (!f) continue;
    // 读不了的（拖进来的是文件夹、选完文件被挪走了）：当场说，不当成断网一直重传、挡着发送；空文件也说一声，不悄悄当没拖
    try { await f.slice(0, 1).arrayBuffer(); } catch { alert('读不了这个文件（文件夹要先打成压缩包）'); continue; }
    if (!f.size) { alert(`「${f.name || 'file'}」是空的`); continue; }
    const isImg = /^image\/(png|jpeg|gif|webp)$/.test(f.type) || /\.(png|jpe?g|gif|webp)$/i.test(f.name || '');
    const isPdf = f.type === 'application/pdf' || /\.pdf$/i.test(f.name || '');
    const a = { url: isImg ? URL.createObjectURL(f) : '', kind: isImg ? 'image' : isPdf ? 'pdf' : 'file', name: f.name || (isPdf ? 'document.pdf' : isImg ? 'image.png' : 'file'), file: '', src: f };
    batch.push(a);
  }
  attached.push(...batch); drawPics();
  for (const a of batch) if (attached.includes(a)) await uploadOne(a);
  text.focus();
}
const UPLOAD_MAX = 2 * 1024 ** 3;
// 大一点的图另传一张小的给对话里那一格用（短边 320）：慢网再打开时不必下整张原图。缩不了、没传上都不要紧，那一格照旧用原图
async function sendSmall(src, file) {
  if (src.size < 150 * 1024 || /gif|svg/i.test(src.type)) return;
  const pic = await createImageBitmap(src), k = Math.min(1, 320 / Math.min(pic.width, pic.height), 1280 / Math.max(pic.width, pic.height));
  const c = Object.assign(document.createElement('canvas'), { width: Math.max(1, Math.round(pic.width * k)), height: Math.max(1, Math.round(pic.height * k)) });
  c.getContext('2d').drawImage(pic, 0, 0, c.width, c.height); pic.close();
  const small = await new Promise(r => c.toBlob(r, /png|webp/i.test(src.type) ? 'image/webp' : 'image/jpeg', 0.8));
  if (!small || small.size > src.size / 2 || small.size > 400 * 1024) return;
  await fetch(`api/file/small${q}&path=${encodeURIComponent(file)}`, { method: 'POST', headers: { 'Content-Type': small.type, 'X-Catbox': '1' }, body: small, signal: AbortSignal.timeout(8000) });
}
async function uploadOne(a) {
  // 太大的不传，当场说（跟服务器的上限一样）
  if (a.src.size > UPLOAD_MAX) { a.bad = true; a.err = '文件太大（最多 2 GB）'; a.src = null; drawPics(); alert(a.err); return; }
  a.bad = false; a.err = ''; drawPics();
  a.up = 0; a.stop = new AbortController();
  const r = await sendBody('api/file', a.src, { type: a.src.type || 'application/octet-stream', headers: { 'X-File-Name': encodeURIComponent(a.name) }, after: 60000, signal: a.stop.signal, onUp: n => { a.up = n; const s = a.box?.querySelector('.up'); if (s) s.textContent = `${n}%`; } }).catch(() => null);
  if (!attached.includes(a)) return;   // 传的时候拿掉了
  const j = r?.j;
  if (r?.ok && j?.file && a.kind === 'image') { await sendSmall(a.src, j.file).catch(() => {}); if (!attached.includes(a)) return; }
  if (r?.ok && j?.file) { a.file = j.file; keepOrig(j.file, a.name); if (j.kind) a.kind = j.kind; if (a.kind === 'image' && !a.url) a.url = `api/agent/image${q}&path=${encodeURIComponent(j.file)}`; }
  else {
    a.bad = true;
    // 服务器明说不收（太大之类）：说出原因、不再重传；连不上、对话服务没起来的留着连上了再传
    if (r && r.status >= 400 && r.status < 500 && j?.error) { a.err = j.error; a.src = null; alert(j.error); }
  }
  drawPics();
  // 等着这几个传完就发的：都传上了就发，有没传上的停下（那几张标红，点了重传）
  if (sendAfterUp && !attached.some(x => !x.file && !x.bad)) { sendAfterUp = false; if (attached.some(x => x.bad)) setPhase(phase); else void submit(); }
}
// 没传上去的（离线、断网）：连上了、或按发送时再传一次；不悄悄扔掉只发字
const retryBad = () => Promise.all(attached.filter(a => a.bad && a.src).map(uploadOne));
addBtn.onclick = () => fileIn.click();
fileIn.onchange = () => { const list = [...(fileIn.files || [])]; fileIn.value = ''; if (list.length) void upload(list); };
// 粘贴很长的文字（整份日志、整篇文档）：不塞进输入框（服务器一条最多 1 MB，太长了发不出去也看不了），存成文字文件当附件，Agent 自己去读
const LONG_TEXT = 256 * 1024;
const textFile = t => new File([t], document.documentElement.lang === 'en' ? 'pasted-text.txt' : '粘贴的文字.txt', { type: 'text/plain' });
document.addEventListener('paste', e => {
  const cd = e.clipboardData; let files = [...(cd?.files || [])];
  if (!files.length) files = [...(cd?.items || [])].filter(i => i.kind === 'file').map(i => i.getAsFile()).filter(Boolean);
  if (!files.length) { const t = cd?.getData('text/plain') || ''; if (t.length > LONG_TEXT / 4 && new Blob([t]).size > LONG_TEXT) files = [textFile(t)]; }
  if (!files.length) return; e.preventDefault(); void upload(files);
}, true);
// 文件拖到没接着的地方（浏览器里）：默认会打开这个文件、把整个页面换掉；拦下，光标显示不能放
for (const t of ['dragover', 'drop']) addEventListener(t, e => { if (e.defaultPrevented || !e.dataTransfer?.types?.includes('Files')) return; e.preventDefault(); if (t === 'dragover') e.dataTransfer.dropEffect = 'none'; });
for (const target of [log, form]) {
  target.addEventListener('dragover', e => { e.preventDefault(); target.classList.add('drop'); });
  target.addEventListener('dragleave', () => target.classList.remove('drop'));
  target.addEventListener('drop', e => { e.preventDefault(); target.classList.remove('drop'); void upload([...(e.dataTransfer?.files || [])]); });
}

// 语音录入：点一下开录，边说边交给电脑转成字写进输入框，再点一下停下；不支持录音时说明原因
const micBtn = $('mic'), recTime = $('rectime');
let rec = null, recStream = null, recChunks = [], recTimer = 0, recAt = 0, micStarting = false;
// 录音时输入框里画实时波形
const recWave = $('recwave');
let waveCtx = null, waveRaf = 0, waveAn = null;
function startWave(stream) {
  if (!recWave) return;
  try {
    waveCtx = new (window.AudioContext || window.webkitAudioContext)();
    const an = waveAn = waveCtx.createAnalyser(); an.fftSize = 1024;
    waveCtx.createMediaStreamSource(stream).connect(an);
    const buf = new Uint8Array(an.fftSize), g = recWave.getContext('2d'), hist = [];
    recWave.hidden = false;
    const color = getComputedStyle(document.documentElement).getPropertyValue('--honey').trim() || '#f5b92e';
    // 按时间推格子，不按帧：手机 120Hz 屏按帧推会快一倍。每 STEP 毫秒推一格，这段时间里最大的音量画成这一格
    const STEP = 60;
    let acc = 0, lastPush = performance.now();
    const tick = () => {
      an.getByteTimeDomainData(buf);
      let peak = 0; for (const v of buf) peak = Math.max(peak, Math.abs(v - 128));
      acc = Math.max(acc, peak);
      const now = performance.now();
      if (now - lastPush >= STEP) { hist.push(Math.min(1, acc / 64)); acc = 0; lastPush = now - ((now - lastPush) % STEP); }
      const dpr = devicePixelRatio || 1, w = recWave.clientWidth, h = recWave.clientHeight, bars = Math.floor(w / 4);
      if (recWave.width !== w * dpr) { recWave.width = w * dpr; recWave.height = h * dpr; }
      while (hist.length > bars) hist.shift();
      g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, w, h); g.fillStyle = color;
      hist.forEach((v, i) => { const bh = Math.max(2, v * h); g.fillRect(w - (hist.length - i) * 4, (h - bh) / 2, 2, bh); });
      waveRaf = requestAnimationFrame(tick);
    };
    tick();
  } catch { stopWave(); }
}
function stopWave() {
  cancelAnimationFrame(waveRaf); waveRaf = 0;
  waveAn = null;
  if (waveCtx) { void waveCtx.close().catch(() => {}); waveCtx = null; }
  if (recWave) recWave.hidden = true;
}
function fillDraft(str) {
  if (!str) return;
  const cur = text.value.trim();
  text.value = cur ? `${text.value.replace(/\s+$/, '')}\n\n${str}` : str;
  text.selectionStart = text.selectionEnd = text.value.length;
  text.dispatchEvent(new Event('input'));
  if (!phone) text.focus();
}
function acceptIncomingShare(payload) {
  if (!payload || typeof payload !== 'object') return;
  const subject = typeof payload.subject === 'string' ? payload.subject.trim() : '';
  const body = typeof payload.text === 'string' ? payload.text.trim() : '';
  const combined = subject && body && !body.includes(subject) ? `${subject}\n${body}` : (body || subject);
  if (combined) fillDraft(combined);
  const rawFiles = Array.isArray(payload.files) ? payload.files : [];
  if (rawFiles.length) {
    const files = [];
    for (const f of rawFiles) {
      if (!f || typeof f.base64 !== 'string' || !f.base64) continue;
      try {
        const bin = atob(f.base64);
        const arr = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
        files.push(new File([arr], String(f.name || 'shared-file'), { type: String(f.mime || 'application/octet-stream') }));
      } catch { /* ignore bad base64 */ }
    }
    if (files.length) void upload(files);
  }
}
// 语音出来的字边说边写进框里。每段录音占着框里的一截（at 起、str 这么长），识别出更准的就换掉这一截；
// 用户同时在打字、改字，位置跟着挪；改到了正在写的那一截，那一截就归用户，只在后面接着补没出来的
let voiceAt = 0, voiceSeen = '', voiceSegs = [], voiceId = 0, voiceOurs = false;
const spoken = t => t.replace(/[\s\p{P}]/gu, '');
function followEdits() {
  const now = text.value, old = voiceSeen;
  if (now === old) return;
  let a = 0, z = 0;
  while (a < now.length && a < old.length && now[a] === old[a]) a++;
  while (z < now.length - a && z < old.length - a && now[now.length - 1 - z] === old[old.length - 1 - z]) z++;
  const b = old.length - z, d = now.length - old.length;
  for (const m of voiceSegs) {
    if (m.at == null) continue;
    const end = m.at + m.str.length;
    if (b <= m.at) m.at += d;
    else if (a < end) { m.at = Math.max(b, end) + d; m.str = ''; m.edited = true; }
  }
  if (a < voiceAt && b <= voiceAt) voiceAt += d;
  else if (a <= voiceAt) voiceAt = now.length - z;
  voiceSeen = now;
}
function voiceWrite(seg, said, final = false) {
  followEdits();
  if (seg.edited) {
    if (!final) return;
    let n = seg.said || 0, k = 0;   // 用户改过的那截不动，从已经写出来的后面接
    while (k < said.length && n > 0) { if (spoken(said[k])) n--; k++; }
    said = said.slice(k).replace(/^[\s\p{P}]+/u, '');
  }
  if (!said) return;
  if (seg.at == null) seg.at = voiceAt;
  const at = seg.at, end = at + seg.str.length, before = voiceSeen.slice(0, at), after = voiceSeen.slice(end);
  const put = (/[\x21-\x7e]$/.test(before) && /^[\x21-\x7e]/.test(said) ? ' ' : '') + said + (/[A-Za-z0-9]$/.test(said) && /^[A-Za-z0-9]/.test(after) ? ' ' : '');
  const d = put.length - seg.str.length, move = x => (x >= end ? x + d : Math.min(x, at + put.length));
  if (put !== seg.str) {
    const from = move(text.selectionStart), to = move(text.selectionEnd), low = text.scrollHeight - text.scrollTop - text.clientHeight < 40;
    for (const m of voiceSegs) if (m !== seg && m.at != null && (m.at > end || (m.at === end && m.id > seg.id))) m.at += d;
    if (voiceAt >= end) voiceAt += d;
    text.value = voiceSeen = before + put + after;
    text.setSelectionRange(from, to);
    voiceOurs = true;
    try { text.dispatchEvent(new Event('input')); } finally { voiceOurs = false; }   // 跟着存草稿、撑高
    if (low) text.scrollTop = text.scrollHeight;
  }
  seg.str = put; seg.said = spoken(said).length;
}
text.addEventListener('input', () => {
  if (voiceOurs || !voiceSegs.length) return;
  const live = voiceSegs.at(-1), was = live.edited;
  followEdits();
  if (live.edited && !was && !live.blob) cutSeg();   // 改到了正在说的这一截：到这里另起一段，后面说的照常出字
});
// 输入法正在拼字时不能动框里的字：等拼完
const typed = () => new Promise(done => { const see = () => { if (!composing) { clearInterval(t); done(); } }; const t = setInterval(see, 100); see(); });
function stopRec() {
  clearInterval(recTimer); recTimer = 0;
  clearInterval(hearTimer); hearTimer = 0;
  stopWave();
  if (recTime) { recTime.hidden = true; recTime.textContent = '0:00'; }
  if (rec && rec.state !== 'inactive') rec.stop();
  for (const t of recStream?.getTracks?.() || []) t.stop();
  recStream = null;
  delete micBtn.dataset.rec; setPhase(phase); voiceLook();
}
// 录完在转文字：输入框里跳三个点，写着传到哪、识别中，随时能取消；没转成的录音留着，能重试
const recBusy = $('recbusy'), recSay = $('recsay'), recRetry = $('recretry');
const voiceSay = t => { if (recSay) recSay.textContent = window.catboxT ? window.catboxT(t) : t; };
function voiceBusy(on, failed = false) {
  if (recBusy) { recBusy.hidden = !on; recBusy.toggleAttribute('data-failed', failed); recRetry.hidden = !failed; }
  if (failed) { const t = voiceNeed.length ? '安装' : '重试'; recRetry.textContent = window.catboxT ? window.catboxT(t) : t; }
  if (on) voiceSay(!failed ? '识别中' : voiceNeed.length ? '电脑没装语音识别' : '没转成');
  setPhase(phase);
}
// 开麦克风：刚被别的占着、上一次还没放干净的，隔一下再试一次。只用电脑上的语音识别，开不了就说原因，不换成手机系统的语音输入
async function openMic() {
  const audio = { echoCancellation: false }, ask = () => (window.catboxListen ? window.catboxListen(audio) : navigator.mediaDevices.getUserMedia({ audio }));   // 手机上优先蓝牙耳机（web/headset.js）
  try { return await ask(); } catch (e) {
    // App 里被拒：问系统到底给没给权限（没给会当场弹授权窗口），给了就再开一次
    if (e?.name === 'NotAllowedError') {
      let ok = null; try { ok = await window.parent.catboxMic?.() ?? null; } catch { /* 单独打开的 */ }
      if (ok) { try { return await ask(); } catch (x) { throw Object.assign(new Error(`系统给了权限，页面还是被拒：${x?.message || x}`), { name: 'MicBlocked' }); } }
      if (ok === false) throw Object.assign(new Error('系统没给权限'), { name: 'MicDenied' });
    }
    if (['NotAllowedError', 'NotFoundError', 'DevicesNotFoundError', 'SecurityError'].includes(e?.name)) throw e;
    await new Promise(r => setTimeout(r, 500));
    return ask();
  }
}
// 录音在停顿处切成一段段，录完一段就交给电脑定稿；正在说的那段每隔一会儿先认一遍写出来。
// 连不上电脑（离线、断网）：没定稿的几段留着排队，连上了接着转，前面出来的字已经在框里、存进草稿；想不要了点「取消」
let heldVoice = null, heldTimer = 0, voiceTries = 0, voiceNow = null, voiceQ = [], voiceBad = [], voiceErr = '', voicePump = null, voiceShow = '';
// 电脑上缺的语音工具（清单编号）：录音留着，弹「安装」页，装好了自己接着转
let voiceNeed = [];
const needMissing = () => fetch(`/api/tools/missing?tools=${encodeURIComponent(voiceNeed.join(','))}`, { cache: 'no-store' }).then(r => (r.ok ? r.json() : null)).then(j => (Array.isArray(j?.missing) ? j.missing.length : -1)).catch(() => -1);
async function voiceInstalled() {
  if (!voiceNeed.length || await needMissing() !== 0 || !voiceNeed.length) return false;
  voiceNeed = []; retryVoice();
  return true;
}
async function voiceInstall() {
  if (await voiceInstalled() || !voiceNeed.length) return;
  const url = `/raw/catbox/tabs/need/index.html?${new URLSearchParams({ tools: voiceNeed.join(','), lang: document.documentElement.lang === 'en' ? 'en' : 'zh' })}`;
  if (window.parent && window.parent !== window) window.parent.postMessage({ catbox: 'popup', title: window.catboxT ? window.catboxT('语音输入') : '语音输入', url }, '*');
  else window.open(url, '_blank');
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) void voiceInstalled(); });
const voiceFlush = () => { if (sendAfterRec) { sendAfterRec = false; void submit(); } };
// 上传要看得到进度（fetch 看不到）：只要还在往前传就等，30 秒一点没动才算断；传完再等电脑处理（after 毫秒）
function sendBody(url, blob, { type, headers = {}, signal = null, onUp = () => {}, onSent = () => {}, after = 90000 }) {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    let timer = 0;
    const end = (fn, v) => { clearTimeout(timer); fn(v); };
    const wait = ms => { clearTimeout(timer); timer = setTimeout(() => { end(reject, Object.assign(new Error('等太久'), { name: 'TimeoutError' })); x.abort(); }, ms); };
    x.open('POST', `${url}${q}`);
    for (const [k, v] of Object.entries({ 'Content-Type': type, 'X-Catbox': '1', ...headers })) x.setRequestHeader(k, v);
    x.upload.onprogress = e => { wait(30000); try { holder()?.catboxAlive?.(); } catch { /* 外壳读不到就算了 */ } if (e.lengthComputable && e.loaded < e.total) onUp(Math.floor(e.loaded / e.total * 100)); };
    x.upload.onload = () => { onSent(); wait(after); };
    x.onload = () => { let j = {}; try { j = JSON.parse(x.responseText); } catch { /* 不是 JSON：按状态码说 */ } end(resolve, { status: x.status, ok: x.status >= 200 && x.status < 300, j }); };
    x.onerror = () => end(reject, new TypeError('没连上'));
    signal?.addEventListener('abort', () => { end(reject, signal.reason); x.abort(); }, { once: true });
    wait(30000);
    x.send(blob);
  });
}
const sendVoice = (blob, signal) => sendBody('api/voice', blob, { type: blob.type || 'audio/webm', signal, onUp: n => voiceSay(`正在传 ${n}%`), onSent: () => voiceSay('识别中') });
// 现在该显示什么：录着就只显示录音；录完还有没转的显示「识别中」；都完了有没转成的显示「没转成」
function voiceLook() {
  const show = micBtn.dataset.rec ? '' : voiceQ.length ? 'wait' : voiceBad.length ? 'bad' : '';
  if (show === voiceShow) return;
  voiceShow = show;
  if (show === 'wait') micBtn.dataset.wait = '1'; else delete micBtn.dataset.wait;
  voiceBusy(!!show, show === 'bad');
}
function voiceSettle() {
  if (!voiceBad.length) voiceNeed = [];
  voiceLook();
  if (rec || voiceQ.length) return;
  voiceSegs = [...voiceBad];
  if (!voiceBad.length) { voiceFlush(); return; }
  sendAfterRec = false;
  const why = voiceErr; voiceErr = '';
  if (voiceNeed.length) void voiceInstall(); else if (why) alert(why);
}
// 一段定稿。回 false：连不上，留着等
async function finishSeg(seg) {
  const mine = voiceNow = new AbortController();
  const dropSeg = () => { const i = voiceQ.indexOf(seg); if (i >= 0) voiceQ.splice(i, 1); };
  const fail = why => { voiceTries = 0; if (why) voiceErr ||= why; if (seg.at == null) { followEdits(); seg.at = voiceAt; } dropSeg(); voiceBad.push(seg); return true; };
  try {
    const r = await sendVoice(seg.blob, mine.signal);
    // 对话服务正在重启（502、503、504）：跟断网一样留着，过一会儿再转
    if ([502, 503, 504].includes(r.status)) throw Object.assign(new Error('服务没起来'), { name: 'Later' });
    if (!r.ok && Array.isArray(r.j.need) && r.j.need.length) voiceNeed = r.j.need.map(String);
    if (!r.ok || r.j.error) return fail(r.j.error || '语音识别失败');
    if (composing) await typed();
    if (mine.signal.aborted) return true;
    voiceTries = 0;
    // 没听出内容（没说话、只有杂音）：当没录过，什么都不显示；先前已经写出来的字不收回
    voiceWrite(seg, String(r.j.text || '').trim(), true);
    dropSeg(); seg.done = true;
    if (!phone && !rec) text.focus();   // 手机上不聚焦（一聚焦就弹键盘），电脑上聚焦好接着打字
    return true;
  } catch (e) {
    if (mine.signal.aborted) return true;   // 点了取消：cancelVoice 已经收拾好
    // 断网的一直留着；服务没起来、等太久的再试几回还不行才停下等人点重试
    if (offline || e?.name === 'TypeError' || (['Later', 'TimeoutError'].includes(e?.name) && ++voiceTries <= (e.name === 'Later' ? 12 : 1))) {
      heldVoice = seg;
      // 外壳没判成离线（一下子断了又好）：隔几秒自己再试
      if (!offline) { clearTimeout(heldTimer); heldTimer = setTimeout(retryVoice, 5000); }
      return false;
    }
    return fail('');
  } finally { if (voiceNow === mine) voiceNow = null; }
}
// 一段段按先后定稿
function pumpVoice() {
  voiceLook();
  if (!voicePump && (heldVoice || !voiceQ.length)) return Promise.resolve();   // 在等连上：排着
  return voicePump ||= (async () => {
    try { while (voiceQ.length && !heldVoice && await finishSeg(voiceQ[0])) { /* 下一段 */ } } finally { voicePump = null; }
    voiceSettle();
  })();
}
function transcribe(blob, seg = { id: ++voiceId, at: null, str: '' }) {
  if (!voiceSegs.length) { voiceSeen = text.value; voiceAt = text.selectionEnd; }
  if (!voiceSegs.includes(seg)) voiceSegs.push(seg);
  seg.blob = blob; voiceQ.push(seg);
  return pumpVoice();
}
function retryVoice() {
  clearTimeout(heldTimer); heldVoice = null;
  voiceQ = [...voiceBad, ...voiceQ].sort((a, b) => a.id - b.id); voiceBad = [];
  if (voiceQ.length) void pumpVoice();
}
// 不要还没转的录音了：正在传、在识别、等着重试都能取消（请求一断，电脑那边也停）。框里已经有的字留着、不自动发
function cancelVoice() {
  voiceQ = []; voiceBad = []; voiceErr = ''; voiceNeed = [];
  voiceNow?.abort(); voiceNow = null;
  clearTimeout(heldTimer); heldVoice = null; voiceTries = 0; sendAfterRec = false;
  if (!rec) voiceSegs = [];
  voiceLook();
}
// 正在说的那段先认一遍：同一时间只发一次，前面有没定稿的、断网时不发；出错不提示，等定稿那次
let liveSeg = null, liveBusy = false, liveAt = 0, liveOn = true;
async function peekVoice(seg) {
  liveBusy = true; seg.sent = seg.chunks.length;
  try {
    const r = await sendBody('api/voice', new Blob(seg.chunks, { type: seg.type }), { type: seg.type, headers: { 'X-Voice-Partial': '1' }, after: 30000 });
    if (r.j.skip === 'none') liveOn = false;   // 电脑上只有慢的那种识别：不边说边认，一段说完再出
    const said = r.ok ? String(r.j.text || '').trim().replace(/[。.]$/, '') : '';   // 话没说完，末尾的句号是猜的
    if (said && !seg.done && !composing && voiceSegs.includes(seg)) voiceWrite(seg, said);
  } catch { /* 没连上：等定稿 */ } finally { liveBusy = false; liveAt = Date.now(); }
}
// 听音量找停顿：说了一阵、停下来就切；一直不停的到时间硬切
let hearTimer = 0, hearFloor = 0, hearLoud = 0, quietAt = 0;
const hearBuf = new Float32Array(1024);
function hear() {
  const seg = liveSeg, now = Date.now();
  if (!seg || rec?.state !== 'recording') return;
  const age = now - seg.t0;
  if (waveAn && waveCtx?.state === 'running') {
    waveAn.getFloatTimeDomainData(hearBuf);
    let peak = 0; for (const v of hearBuf) peak = Math.max(peak, Math.abs(v));
    hearFloor = hearFloor ? Math.min(peak || hearFloor, hearFloor * 1.004) : peak;
    hearLoud = Math.max(peak, hearLoud * 0.9995);
    if (peak > Math.min(hearLoud * 0.25, Math.max(hearLoud * 0.06, hearFloor * 2.5))) { quietAt = 0; seg.heard = true; } else quietAt ||= now;
  } else { quietAt = 0; seg.heard = true; }
  const quiet = quietAt ? now - quietAt : 0;
  if (age >= 28000 || (seg.heard && ((age >= 4000 && quiet >= 600) || (age >= 18000 && quiet >= 250)))) { cutSeg(); return; }
  if (liveOn && !liveBusy && !offline && !voiceQ.length && seg.heard && seg.chunks.length > (seg.sent || 0) && age >= 800 && now - liveAt >= 700) void peekVoice(seg);
}
function startSeg() {
  const mime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg'].find(m => MediaRecorder.isTypeSupported?.(m)) || '';
  const seg = { id: ++voiceId, at: null, str: '', chunks: [], t0: Date.now() };
  // 说话用不着高音质：压小了在外面网慢时也传得快
  const me = new MediaRecorder(recStream, { ...(mime ? { mimeType: mime } : {}), audioBitsPerSecond: 16000 });
  seg.type = me.mimeType || mime || 'audio/webm';
  me.ondataavailable = e => { if (e.data?.size) seg.chunks.push(e.data); };
  me.onstop = () => {
    const last = rec === me;
    // 不是我们停的（麦克风被别的程序占了、设备拔了）：把录音的样子收掉，不然按钮一直红着
    if (last && micBtn.dataset.rec) stopRec();
    if (last) { rec = null; recChunks = []; liveSeg = null; }
    const blob = new Blob(seg.chunks, { type: seg.type });
    if (seg.drop || blob.size < 200) { seg.done = true; if (last) { if (!voicePump) voiceSettle(); else voiceLook(); } return; }
    void transcribe(blob, seg);
  };
  me.start(500);   // 每半秒交出一截，正在说的这段随时能先认
  rec = me; recChunks = seg.chunks; liveSeg = seg; quietAt = 0;
  voiceSegs = [...voiceSegs.filter(m => !m.done), seg];
}
// 切段：新的先录上，旧的再停，中间不漏字
function cutSeg() {
  const old = rec;
  if (old?.state !== 'recording') return;
  try { startSeg(); } catch { return; }
  old.stop();
}
$('recstop').onclick = cancelVoice;
recRetry.onclick = () => { if (voiceNeed.length) void voiceInstall(); else retryVoice(); };
micBtn.onclick = async () => {
  // 上一段还在识别也能接着录，排在它后面；只有点过发送、在等字出来一起发的时候不行
  if (micStarting || (sendAfterRec && micBtn.dataset.wait)) return;
  // 录着（或被系统暂停了）：这一下是停
  if (rec && rec.state !== 'inactive') { stopRec(); return; }
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
    alert('当前环境不支持语音输入');
    return;
  }
  try {
    micStarting = true; micBtn.dataset.open = '1';   // 连蓝牙耳机要一两秒
    // 关闭回声消除：单向录音转文字不需要 AEC，否则 Android WebView 会切进 MODE_IN_COMMUNICATION（通话模式），导致压低媒体音量且按音量键变成调通话音量
    try { recStream = await openMic(); } finally { micStarting = false; delete micBtn.dataset.open; }
    if (keyOver) { keyOver = false; for (const t of recStream.getTracks()) t.stop(); recStream = null; return; }   // 按住说话：麦克风还没开好就松手了
    // 字接在光标处；上一次没转成的留在它原来的位置，这次一起再转
    followEdits();
    for (const m of voiceSegs) m.at ??= voiceAt;
    voiceSeen = text.value; voiceAt = text.selectionEnd;
    liveOn = true; liveAt = 0; hearFloor = hearLoud = 0;
    startSeg();
    sendAfterRec = false;
    startWave(recStream);
    micBtn.dataset.rec = '1'; setPhase(phase);
    hearTimer = setInterval(hear, 60);
    if (voiceBad.length) retryVoice(); else voiceLook();
    recAt = Date.now();
    if (recTime) {
      recTime.textContent = '0:00';
      recTime.hidden = false;
      recTimer = setInterval(() => {
        const s = Math.max(0, Math.floor((Date.now() - recAt) / 1000));
        recTime.textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
      }, 500);
    }
  } catch (e) {
    keyOver = false; stopRec(); rec = null;
    window.parent.postMessage({ catbox: 'log', level: 'error', source: '语音输入', message: `开不了麦克风：${e?.name || ''} ${e?.message || e}` }, '*');
    alert(e?.name === 'MicDenied' ? '手机没允许猫窝用麦克风。到「设置 › 应用 › 猫窝 › 权限 › 麦克风」选「仅在使用该应用时允许」' : e?.name === 'MicBlocked' ? '麦克风权限是开着的，这次却没打开。把猫窝关掉重开再试' : e?.name === 'NotAllowedError' ? '没有麦克风权限，到手机或浏览器的设置里允许' : e?.name === 'NotFoundError' || e?.name === 'DevicesNotFoundError' ? '没找到可用的麦克风设备' : '麦克风打不开，可能正被别的应用占着，过会儿再试');
  }
};

// 快捷键：焦点在这一页时自己接，在左栏、外壳上时由外壳叫（shell.js）
let keyOver = false;
window.catboxMicAct = what => {
  const on = rec?.state === 'recording';
  if (what === 'tap' || what === 'hold') {
    if (what === 'hold' && (on || micStarting)) return;   // 已经在录：松手时停
    if (micBtn.offsetWidth && !document.querySelector('dialog[open]')) { keyOver = false; micBtn.click(); }
  } else if (micStarting) keyOver = true;
  else if (on) {
    // 刚按住就去按别的键（⌘C 这类按得慢）：不是要说话，这一小截不要；说了一阵的照常停下来识别
    if (what === 'drop' && liveSeg && !liveSeg.str && Date.now() - recAt < 1500) liveSeg.drop = true;
    stopRec();
  }
};
if (window.catboxMicKey) {
  catboxMicKey.on(window.catboxMicAct);
  if (!isMobileUa) micBtn.title = catboxMicKey.label === '⌘' ? '语音输入（按住 ⌘ 说话，或单按开始和停）' : '语音输入（按住 Ctrl 说话，或单按开始和停）';
}

// 点开对话或附件里的图片：全屏黑底大图预览
const viewer = $('viewer'), viewerImg = $('viewer-img');
// 点开时文件可能已经被盖成新的：先放手上这张，同时重新取，取到就换上（对话里那张小的也一起换）；取不到（离线）留着手上这张
function openViewer(src, from = null) {
  if (!viewer || !viewerImg || !src) return;
  viewerImg.src = src; viewer.hidden = false;
  // 那一小格是小图：看大图换成原图，小格重取自己那份（原图被盖过的电脑会给新的）
  const own = from?.getAttribute('src') || src, small = /&small=1(?=&|$)/.test(own), now = picStamp(own.replace(/&small=1(?=&|$)/, ''));
  if (now === own) return;
  const next = new Image();
  next.onload = () => { if (from) from.src = small ? picStamp(own) : now; if (!viewer.hidden && viewerImg.src === src) viewerImg.src = now; };
  next.src = now;
}
function closeViewer() { if (!viewer || viewer.hidden) return false; viewer.hidden = true; if (viewerImg) viewerImg.src = ''; return true; }
if (viewer) {
  viewer.onclick = e => { if (e.target === viewer) closeViewer(); };
  $('viewer-close').onclick = () => closeViewer();
}
for (const area of [log, pics]) {
  area?.addEventListener('click', e => {
    const img = e.target.closest?.('img.pic, .thumb img, .pic img');
    if (img?.src) { e.preventDefault(); openViewer(img.src, img); return; }
    // 指着这台电脑上网页文件的网址（/raw/…）：交给外壳在系统浏览器里打开，手机 App 里直接点会把整个外壳换走
    const raw = e.target.closest?.('a[href*="/raw/"]');
    if (raw && window.parent && window.parent !== window && (raw.origin === location.origin || /^http:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?$/.test(raw.origin)) && /^\/raw\/[^/]+\/.+\.html?$/i.test(raw.pathname)) {
      e.preventDefault();
      window.parent.postMessage({ catbox: 'popup', out: true, title: raw.textContent.trim(), url: raw.pathname + raw.search }, '*');
      return;
    }
    const fl = e.target.closest?.('a.filelink, .thumb.doc[data-file]');
    if (fl?.dataset.file || fl?.dataset.rel) {
      e.preventDefault();
      const p = fl.dataset.file || fullPath(fl.dataset.rel);
      if (!p) return;
      // 标题写文件名：整条路径弹窗里另有一行，手机上只露得出开头
      const title = shownName(p.replace(/#L\d+(?:-L?\d+)?$|(?::\d+){1,2}$/i, '')) || fl.textContent.trim() || p;
      const url = `/raw/catbox/tabs/file/index.html?path=${encodeURIComponent(p)}`;
      if (window.parent && window.parent !== window) window.parent.postMessage({ catbox: 'popup', title, url }, '*');
      else window.open(url, '_blank', 'noopener');
    }
  });
}
window.catboxChatBack = () => {
  if (closeViewer()) return true;
  if (!pop.hidden) { closePop(false); return true; }
  if (sure?.open) { sure.close('no'); return true; }
  return false;
};

// 手机窄屏下：iframe 内左右轻滑穿透给外壳切换三栏（项目 ↔ 对话 ↔ 界面），避开横向可滚区域与输入控件
if (window.parent && window.parent !== window) {
  let sx = 0, sy = 0, st = 0, skip = false, lefts = new Map();
  // 能左右滚的（宽表格、长代码）：按手指按下那一刻的位置算——滑到头时这一滑本来就是在滚它，不再顺带切栏
  const scrollers = node => {
    const out = [];
    for (let p = node; p && p !== document.body && p !== document.documentElement; p = p.parentElement) {
      if (p.scrollWidth > p.clientWidth + 4 && /^(auto|scroll)$/.test(getComputedStyle(p).overflowX)) out.push(p);
    }
    return out;
  };
  const canScrollX = (node, dx) => {
    for (let p = node; p && p !== document.body && p !== document.documentElement; p = p.parentElement) {
      if (/^(INPUT|TEXTAREA|SELECT)$/.test(p.tagName) && p.type === 'range') return true;
    }
    for (const p of scrollers(node)) {
      const left = lefts.has(p) ? lefts.get(p) : p.scrollLeft;
      if (Math.abs(p.scrollLeft - left) > 2) return true;
      if (dx > 0 && left > 2) return true;
      if (dx < 0 && left + p.clientWidth < p.scrollWidth - 2) return true;
    }
    return false;
  };
  document.addEventListener('touchstart', e => {
    if (e.touches.length !== 1 || !viewer.hidden || !pop.hidden) { skip = true; return; }
    const t = e.touches[0];
    sx = t.clientX; sy = t.clientY; st = Date.now(); skip = false;
    lefts = new Map(scrollers(e.target).map(p => [p, p.scrollLeft]));
  }, { passive: true });
  document.addEventListener('touchend', e => {
    if (skip || !e.changedTouches.length) return;
    const t = e.changedTouches[0];
    const dx = t.clientX - sx, dy = t.clientY - sy, dt = Date.now() - st;
    if (dt > 550 || Math.abs(dx) < 56 || Math.abs(dx) < Math.abs(dy) * 1.4) return;
    if (canScrollX(e.target, dx)) return;
    window.parent.postMessage({ catbox: 'swipe', dir: dx > 0 ? 'prev' : 'next' }, '*');
  }, { passive: true });
}
window.catboxBooted?.();
// 存在这台设备上的记录（见 keepItems）：电脑那边还没推来整份就先画出来，再去接
if (items.length || hasDraft()) cover.hidden = true;
if (items.length) try { drawAll(); } catch (err) { reportClient('chat-kept-err', `${TALK} ${String(err?.stack || err).slice(0, 500)}`); }   // 画不出来就等电脑那份
if (!hidden()) void join();
setTimeout(() => {
  const booted = document.documentElement.classList.contains('booted');
  if ((!cover.hidden || !booted) && !hidden() && !offline) reportClient('chat-cover-3s', { id: TALK, booted, useMux, joined, joining, gotReset, items: items.length, phase, cls: cover.className, stream: stream?.readyState ?? -1 });
}, 3000);
