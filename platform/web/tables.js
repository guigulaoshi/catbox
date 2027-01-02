// Markdown 里的表格（对话页 lib/agent/chat.js、文档类页面 tabs/context/md.js 共用）：
// 短的列（编号、价钱、百分比）不折行、按内容宽；长的列给够宽，不挤成一个字一行；放不下就在表格里左右滑，
// 哪边还有内容，哪边就淡进一抹蜂蜜黄，不放箭头这类看着能点的东西
(() => {
  // 一格大约多宽（以字为单位）：中文 1，英文数字约半个；单元格里有 <br> 换行时按最长一行算
  const wide = s => { let n = 0; for (const c of s) n += /[\u1100-\uffff]/.test(c) ? 1 : 0.56; return n; };
  const maxLineWide = s => Math.max(...String(s || '').split(/<br\s*\/?>/i).map(wide), 0);
  const plain = t => String(t?.text || '').replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[*`_~]|<\/?(?:sup|sub|kbd|del|s|mark)>/gi, '');
  const sizeOf = w => (w <= 8 ? 's' : w <= 14 ? 'm' : 'l');
  function html(renderer, { header, rows, align = [] }) {
    const cols = header.map((h, i) => sizeOf(Math.max(...rows.map(r => maxLineWide(plain(r[i]))), 0)));
    const cell = (tag, c, i) => `<${tag} data-w="${cols[i] || 's'}"${align[i] ? ` align="${align[i]}"` : ''}>${renderer.parser.parseInline(c.tokens)}</${tag}>`;
    return `<div class="tbl"><div class="tblin"><table><thead><tr>${header.map((c, i) => cell('th', c, i)).join('')}</tr></thead><tbody>${rows.map(r => `<tr>${r.map((c, i) => cell('td', c, i)).join('')}</tr>`).join('')}</tbody></table></div></div>`;
  }
  globalThis.catboxTables = { html };
  if (typeof document === 'undefined') return;

  const css = `
.tbl { position: relative; max-width: 100%; margin: 0 0 .6em; }
.tbl > .tblin { --tl: 0px; --tr: 0px; --tblfade: linear-gradient(to right, transparent 0, #000 var(--tl), #000 calc(100% - var(--tr)), transparent 100%); -webkit-mask-image: var(--tblfade); mask-image: var(--tblfade); overflow-x: auto; overscroll-behavior-x: contain; -webkit-overflow-scrolling: touch; }
.tbl[data-l] > .tblin { --tl: 34px; }
.tbl[data-r] > .tblin { --tr: 34px; }
.tbl::before, .tbl::after { content: ""; position: absolute; top: 0; bottom: 0; width: 34px; pointer-events: none; opacity: 0; transition: opacity .15s; }
.tbl::before { left: 0; background: linear-gradient(to left, transparent, color-mix(in oklab, var(--honey) 20%, transparent)); }
.tbl::after { right: 0; background: linear-gradient(to right, transparent, color-mix(in oklab, var(--honey) 20%, transparent)); }
.tbl[data-l]::before, .tbl[data-r]::after { opacity: 1; }
.tbl > .tblin > table { display: table; overflow: visible; margin: 0; width: auto; }
.tbl > .tblin :is(th, td) { min-width: 0; overflow-wrap: break-word; }
.tbl > .tblin td[data-w="s"] { white-space: nowrap; }
.tbl > .tblin :is(th, td)[data-w="m"] { min-width: 8.5em; }
.tbl > .tblin :is(th, td)[data-w="l"] { min-width: 13em; }
@media (max-width: 820px), (pointer: coarse) and (max-height: 500px) { .tbl > .tblin > table { font-size: 13.5px; } .tbl > .tblin :is(th, td) { padding: 4px 7px; } }`;
  document.head.append(Object.assign(document.createElement('style'), { textContent: css }));

  const look = box => {
    const wrap = box.parentElement, left = box.scrollLeft;
    wrap.toggleAttribute('data-l', left > 3);
    wrap.toggleAttribute('data-r', left + box.clientWidth < box.scrollWidth - 3);
  };
  const sized = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(list => { for (const e of list) look(e.target); });
  const fit = () => {
    for (const box of document.querySelectorAll('.tblin:not([data-on])')) {
      box.dataset.on = '1';
      sized?.observe(box);
      look(box);
    }
  };
  document.addEventListener('scroll', e => { if (e.target.classList?.contains('tblin')) look(e.target); }, { capture: true, passive: true });
  let due = 0;
  const soon = () => { due ||= requestAnimationFrame(() => { due = 0; fit(); }); };
  const watch = () => { new MutationObserver(soon).observe(document.body, { childList: true, subtree: true }); fit(); };
  if (document.body) watch(); else document.addEventListener('DOMContentLoaded', watch);
})();
