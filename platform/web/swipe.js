// 一行上有「一点就删」的删除按钮的，左滑也露出同一个删除（只认手指）：swipeDelete(行, 那个删除按钮, 键上的字)。
// 点露出来的键等于点那个按钮，删除的做法、忙时的样子都只在按钮那一处。行外面的列表要 overflow: hidden（键藏在行的右边）。
// 手势中和滑开着时行上有 data-swipe，外壳看到就不把这一滑当成翻栏。模板用的是同步过去的拷贝（platform/lib/portable.json）。
(() => {
  const WIDE = 76, SLOP = 8;
  let open = null;   // 滑开着的那一行：{ row, shut }
  addEventListener('touchstart', e => { if (open && !open.row.contains(e.target)) open.shut(); }, { capture: true, passive: true });
  window.swipeDelete = (row, del, label) => {
    let key = null, sx = 0, sy = 0, base = 0, cur = 0, on = false, locked = false, slid = false;
    row.style.position = 'relative';
    row.style.touchAction = 'pan-y';
    const place = (x, smooth) => { row.style.transition = smooth ? 'transform .18s ease' : 'none'; row.style.transform = x ? `translateX(${x}px)` : ''; cur = x; };
    const self = { row, shut() { place(0, true); delete row.dataset.swipe; if (key) key.style.visibility = 'hidden'; if (open === self) open = null; } };
    const make = () => {
      if (!key) {
        key = document.createElement('button');
        key.type = 'button'; key.tabIndex = -1; key.className = 'swipe-key';
        key.setAttribute('aria-hidden', 'true');   // 读屏的用行上看得见的那个按钮
        Object.assign(key.style, { position: 'absolute', top: '0', bottom: '0', left: '100%', width: `${WIDE}px`, height: 'auto', margin: '0', padding: '0', border: '0', borderRadius: '0', background: '#d32f2f', color: '#fff', font: 'inherit', fontSize: '13.5px', fontWeight: '600', textAlign: 'center', textDecoration: 'none', whiteSpace: 'nowrap', cursor: 'pointer' });
        key.onclick = e => { e.stopPropagation(); slid = false; self.shut(); del.click(); };
        row.append(key);
      }
      key.textContent = label;
      key.style.visibility = 'visible';
    };
    row.addEventListener('touchstart', e => {
      slid = false;
      on = e.touches.length === 1 && !del.disabled && !e.target.closest('input[type=range], input[type=text], textarea, select, canvas, video');
      if (!on) return;
      sx = e.touches[0].clientX; sy = e.touches[0].clientY; base = open === self ? -WIDE : 0; locked = false;
    }, { passive: true });
    row.addEventListener('touchmove', e => {
      if (!on) return;
      const dx = e.touches[0].clientX - sx, dy = e.touches[0].clientY - sy;
      if (!locked) {
        if (Math.abs(dx) < SLOP && Math.abs(dy) < SLOP) return;
        if (Math.abs(dy) > Math.abs(dx) || (!base && dx > 0)) { on = false; return; }   // 上下滚、合着时往右滑（翻栏）都不管
        locked = slid = true; row.dataset.swipe = ''; make();
      }
      // 水平左滑接管后阻止默认滚动，避免快速甩开产生惯性滚动（fling）吞掉随后点「删除」的首次 click
      if (e.cancelable) e.preventDefault();
      place(Math.max(-WIDE, Math.min(0, base + dx)), false);
    }, { passive: false });
    const end = () => {
      if (!on) return;
      on = false;
      if (!locked) return;
      if (cur > -WIDE / 2) { self.shut(); return; }
      if (open !== self) open?.shut();
      open = self; place(-WIDE, true);
    };
    row.addEventListener('touchend', end);
    row.addEventListener('touchcancel', end);
    // 滑完松手、滑开着时点这一行：只是收起，不当成点了这一行；点露出来的键照常
    row.addEventListener('click', e => {
      if (e.target === key) return;
      if (slid || open === self) { e.stopPropagation(); e.preventDefault(); if (!slid) self.shut(); slid = false; }
    }, true);
  };
})();
