// Markdown 里的表格（对话页 lib/agent/chat.js、文档类页面 tabs/context/md.js 共用）：
// 短的列（编号、价钱、百分比）不折行、按内容宽；长的列给够宽，不挤成一个字一行；放不下就在表格里左右滑，
// 哪边还有内容，哪边就渐隐并带一个小箭头（电脑上点了滑过去），免得看着像被切掉
(() => {
  // 一格大约多宽（以字为单位）：中文 1，英文数字约半个
  const wide = s => { let n = 0; for (const c of s) n += /[\u1100-\uffff]/.test(c) ? 1 : 0.56; return n; };
  const plain = t => String(t?.text || '').replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[*`_~]|<br\s*\/?>/g, '');
  const sizeOf = w => (w <= 8 ? 's' : w <= 14 ? 'm' : 'l');
  function html(renderer, { header, rows, align = [] }) {
    const cols = header.map((h, i) => sizeOf(Math.max(...rows.map(r => wide(plain(r[i]))), 0)));
    const cell = (tag, c, i) => `<${tag} data-w="${cols[i] || 's'}"${align[i] ? ` align="${align[i]}"` : ''}>${renderer.parser.parseInline(c.tokens)}</${tag}>`;
    return `<div class="tbl"><div class="tblin"><table><thead><tr>${header.map((c, i) => cell('th', c, i)).join('')}</tr></thead><tbody>${rows.map(r => `<tr>${r.map((c, i) => cell('td', c, i)).join('')}</tr>`).join('')}</tbody></table></div></div>`;
  }
  globalThis.catboxTables = { html };
  if (typeof document === 'undefined') return;

  const css = `
.tbl { position: relative; max-width: 100%; margin: 0 0 .6em; }
.tbl > .tblin { overflow-x: auto; overscroll-behavior-x: contain; -webkit-overflow-scrolling: touch; }
.tbl > .tblin > table { display: table; overflow: visible; margin: 0; width: auto; }
.tbl > .tblin :is(th, td) { min-width: 0; overflow-wrap: break-word; }
.tbl > .tblin td[data-w="s"] { white-space: nowrap; }
.tbl > .tblin :is(th, td)[data-w="m"] { min-width: 8.5em; }
.tbl > .tblin :is(th, td)[data-w="l"] { min-width: 13em; }
.tbl > button { position: absolute; top: 0; bottom: 0; width: 34px; padding: 0; border: 0; display: none; align-items: center; cursor: pointer; color: var(--ink); }
.tbl[data-r] > .r { display: flex; right: 0; justify-content: flex-end; background: linear-gradient(to right, transparent, var(--paper) 78%); }
.tbl[data-l] > .l { display: flex; left: 0; justify-content: flex-start; background: linear-gradient(to left, transparent, var(--paper) 78%); }
.tbl > button::before { content: ""; width: 8px; height: 8px; margin: 0 5px; border: solid var(--honey); border-width: 2.5px 2.5px 0 0; transform: rotate(45deg); }
.tbl > .l::before { transform: rotate(-135deg); }
/* 触屏上只是提示，手指照样滑到底下的表格 */
@media (pointer: coarse) { .tbl > button { pointer-events: none; } }
@media (max-width: 820px) { .tbl > .tblin > table { font-size: 13.5px; } .tbl > .tblin :is(th, td) { padding: 4px 7px; } }`;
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
      for (const [cls, dir, name] of [['l', -1, '往左看'], ['r', 1, '往右看']]) {
        const b = Object.assign(document.createElement('button'), { type: 'button', className: cls, tabIndex: -1 });
        b.setAttribute('aria-label', window.catboxT ? window.catboxT(name) : name);   // 表格常在 translate="no" 里，自己翻
        b.onclick = e => { e.stopPropagation(); box.scrollBy({ left: dir * box.clientWidth * 0.7, behavior: 'smooth' }); };
        box.parentElement.append(b);
      }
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
