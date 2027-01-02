// 问号：说明藏在里面，点开一小张气泡（<button class="tip" data-tip="说明">?</button>）；点别处、滚动、按返回键就收
let pop = null, openY = 0;
export function mountTips(root = document) {
  for (const b of root.querySelectorAll('.tip')) {
    b.translate = false; b.setAttribute('aria-haspopup', 'dialog');
    const name = b.parentElement.querySelector('h2, h3')?.textContent || '';
    b.setAttribute('aria-label', `${window.catboxT?.(name) || name} ?`);
    b.onclick = () => show(b);
  }
}
function show(b) {
  if (!pop) {
    pop = document.createElement('div'); pop.className = 'tip-pop'; pop.popover = 'auto'; document.body.append(pop);
    addEventListener('scroll', () => { if (pop.matches(':popover-open') && Math.abs(scrollY - openY) > 4) pop.hidePopover(); }, { passive: true });
  }
  pop.textContent = window.catboxT?.(b.dataset.tip) || b.dataset.tip;
  pop.showPopover(); openY = scrollY;
  // 贴着问号下面放，放不下就放上面，左右不出屏幕
  const at = b.getBoundingClientRect(), w = pop.offsetWidth, h = pop.offsetHeight, below = at.bottom + 4;
  pop.style.left = `${Math.max(12, Math.min(innerWidth - w - 12, at.left + at.width / 2 - w / 2))}px`;
  pop.style.top = `${below + h <= innerHeight - 12 ? below : Math.max(12, at.top - 4 - h)}px`;
}
