// 正文里的 LaTeX 公式：对话页和文档、文件预览共用。认和画都用现成的库：marked 的公式扩展 marked-katex-extension（认 $…$、$$…$$）和 KaTeX（都在 web/vendor，MIT）。
// 这里只做衔接：
//   1. KaTeX 三百 KB，正文真出现公式才载入：先显示原文，载好了就地换上；写错的、载不到的一直显示原文；
//   2. 扩展不管的几种写法（\(…\)、\[…\]、\begin{…}…\end{…}、```math 代码块、一段里跨行的 $$…$$）交给同一个渲染；
//   3. 金额、环境变量里的 $ 挡掉（扩展的宽松模式会认错，严格模式又不认紧挨着中文的）。
// 载入顺序：这份 → marked-katex-extension.umd.js（它载入时就要取全局的 katex，先给它下面这个替身）→ 建 Marked。
(() => {
  const BASE = '/raw/catbox/web/';
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  let state = '';   // '' 没要过或上次没载到、loading、ready
  const real = () => (state === 'ready' || typeof document === 'undefined') && globalThis.katex !== standIn ? globalThis.katex : null;
  function load() {
    if (state || typeof document === 'undefined') return;
    state = 'loading';
    // 样式和脚本都到了才换上：只到了脚本就画，排出来是乱的。有一个没到就都摘掉，下一次画到公式时再试
    const css = f => Object.assign(document.createElement('link'), { rel: 'stylesheet', href: `${BASE}${f}` });
    const parts = [css('vendor/katex/katex.min.css'), css('math.css'), Object.assign(document.createElement('script'), { src: `${BASE}vendor/katex/katex.min.js` })];
    const all = Promise.all(parts.map(x => new Promise((ok, bad) => { x.onload = ok; x.onerror = bad; })));
    document.head.append(...parts);
    all.then(() => { state = 'ready'; for (const x of document.querySelectorAll('.math[data-raw]')) { const html = draw(x.dataset.tex, x.classList.contains('block')); if (html) { x.innerHTML = html; delete x.dataset.raw; } } },
      () => { state = ''; for (const x of parts) x.remove(); });
  }
  // 画不出来（写错了、用了不支持的命令）回空，由外面显示原文
  const draw = (tex, displayMode) => { try { return real().renderToString(tex, { displayMode, output: 'html', throwOnError: true, strict: 'ignore', trust: false, maxSize: 20, maxExpand: 500 }); } catch { return ''; } };
  const standIn = {
    renderToString(tex, { displayMode = false } = {}) {
      const tag = displayMode ? 'div' : 'span', mark = displayMode ? '$$' : '$', html = real() ? draw(tex, displayMode) : '';
      if (!real()) load();
      return `<${tag} class="math${displayMode ? ' block' : ''}" role="math" translate="no" aria-label="${esc(tex)}" data-tex="${esc(tex)}"${html ? '' : ' data-raw="1"'}>${html || esc(mark + tex + mark)}</${tag}>`;
    },
  };
  globalThis.katex ||= standIn;

  // 有这几样才肯定是公式：反斜杠命令、上下标、等号。夹着中文的（价位 $$、两个金额之间的话）没有它们就不认
  const strong = t => /\\[A-Za-z]|[\^_=]/.test(t), bare = t => t.replace(/\\text\{[^}]*\}/g, ''), han = t => /[\u3000-\u303f\u4e00-\u9fff\uff00-\uffef]/.test(bare(t));
  const plainTalk = t => (han(t) && !strong(t)) || !/[A-Za-z0-9\\]/.test(t);
  // 单个 $ 的：里面两头不能是空格，收尾后面不能挨着字母数字，不能像一段带金额的话；${甲}…${乙}、$(甲)…$(乙) 是命令行的写法
  const oneDollar = (raw, next) => !/^\$\s|\s\$$/.test(raw) && !/[\w$]/.test(next) && !(/^\$[{(]/.test(raw) && /[{(]/.test(next)) && !/[，。；、！？`]|^\$[\d.,]+\s*[\u4e00-\u9fff]/.test(bare(raw));
  const notMoney = (raw, next) => !plainTalk(raw.replace(/^\$+|\$+$/g, '')) && (raw.startsWith('$$') ? next !== '$' : oneDollar(raw, next));
  // 方括号、圆括号也有人拿反斜杠转义当普通括号：里面有公式记号才算，光一段数字（年份、条目）不算；方括号夹在一行话中间的要更像公式才算
  const mathy = t => !/^\s*\d+\s*[-–—]\s*\d+\s*$/.test(t) && /[\\^_=+<>{}|]|[A-Za-z0-9)]\s*[-*/]\s*[A-Za-z0-9(]/.test(t), surely = t => /\\[A-Za-z]|[\^=<>]/.test(t);
  const BODY = '((?:(?!\\n[ \\t]*\\n)[\\s\\S])+?)', EOL = '[ \\t]*(?:\\n|$)';   // 不跨空行：没收尾的不把后面整段吞进去
  const BLOCKS = [
    [new RegExp(`^ {0,3}\\$\\$(?!\\$)${BODY}\\$\\$${EOL}`), t => !plainTalk(t)],
    [new RegExp(`^ {0,3}\\\\\\[${BODY}\\\\\\]${EOL}`), mathy],
    [new RegExp(`^ {0,3}(\\\\begin\\{([a-zA-Z]+\\*?)\\}(?:(?!\\n[ \\t]*\\n)[\\s\\S])+?\\\\end\\{\\2\\})${EOL}`)],
    [new RegExp(`^ {0,3}(?:\`{3,}|~{3,})[ \\t]*math[ \\t]*\\n([\\s\\S]+?)\\n {0,3}(?:\`{3,}|~{3,})${EOL}`)],
  ];
  const INLINES = [[new RegExp(`^\\\\\\[${BODY}\\\\\\]`), surely, true], [new RegExp(`^\\\\\\(${BODY}\\\\\\)`), mathy, false]];
  const alias = (type, rules, src) => {
    for (const [re, ok, displayMode = true] of rules) {
      const m = re.exec(src);
      if (m && m[1].trim() && (!ok || ok(m[1]))) return { type, raw: m[0], text: m[1].trim(), displayMode };
    }
    return undefined;
  };
  const at = (re, src) => { const m = re.exec(src); return m ? m.index + (src[m.index] === '\n' ? 1 : 0) : undefined; };
  function build() {
    const [inline, block] = globalThis.markedKatex({ nonStandard: true }).extensions, dollar = inline.tokenizer;
    return [
      { ...inline,
        start: src => at(/(?<![\\\w$])\$|\\[([]/, src),
        tokenizer(src, tokens) { const t = dollar.call(this, src, tokens); return t ? (notMoney(t.raw, src[t.raw.length] || '') ? t : undefined) : alias(inline.name, INLINES, src); } },
      { ...block,
        start: src => at(/(?:^|\n) {0,3}(?:\$\$|\\\[|\\begin\{|(?:`{3,}|~{3,})[ \t]*math[ \t]*\n)/, src),
        tokenizer: src => alias(block.name, BLOCKS, src) },
    ];
  }
  let built = null;
  globalThis.catboxMath = { get extensions() { return (built ||= globalThis.markedKatex ? build() : []); } };
})();
