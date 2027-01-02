// 「文档 › 大小」：Markdown 文档多大、怎么变、该不该瘦。最上面一张随时间变化的图，图下面一类一行（自己的小走势、多大、七天里变了多少），
// 点一类只看它。图有两张，共用时间轴、各用各的刻度：模板、个人数据。页面最上头是分的几块，点哪块整页只看哪块。数据和分类见 core/doc-stats.mjs
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const raw = (tag, cls, text) => { const e = el(tag, cls, text); e.translate = false; return e; };   // 数字、路径、名字：不翻译

const unit = n => (n < 1024 ? [n, 'B'] : n < 1048576 ? [n / 1024, 'KB'] : [n / 1048576, 'MB']);
function fmtBytes(b) { const [v, u] = unit(Math.abs(Number(b) || 0)); return `${u === 'B' ? v : v < 10 ? v.toFixed(u === 'MB' ? 2 : 1) : v.toFixed(u === 'MB' ? 1 : 0)} ${u}`; }
const fmtDelta = b => (b ? `${b > 0 ? '+' : '−'}${fmtBytes(b)}` : '0');

// 两组六类，每组一张图，从下往上叠。颜色跟着类走，筛选不换色
const SERIES = [
  { key: 'agents', group: '模板', label: 'AGENTS.md', when: '平台和模板的规矩' },
  { key: 'index', group: '模板', label: '技能索引', when: '名字和简介，每次都带着' },
  { key: 'skill', group: '模板', label: '技能内容', when: '正文和细则，用到才读' },
  { key: 'docs', group: '模板', label: '通用文档', when: '细则和说明，做到才读' },
  { key: 'mine', group: '个人数据', label: '对话的 AGENTS.md', when: '你定的规矩，每次都读' },
  { key: 'notes', group: '个人数据', label: '个人文档', when: '其余的，用到才翻' },
];
const GROUPS = [['模板', 150], ['个人数据', 110]];   // 组名、图多高
const QUIET = new Set(['notes']);   // 平时不进上下文：变大变小不标颜色
// 刻度取整：1、2、5 乘十的几次方（按 1024 进位）
function niceTop(max) { const base = max >= 1048576 ? 1048576 : 1024, v = Math.max(1, max / base), p = 10 ** Math.floor(Math.log10(v)); return [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].map(x => x * p).find(x => x >= v) * base; }

// container()：画在哪（切到别的子页时回空，读得慢也不画）；offline(retry)：「没连上」框
export function createDocSize({ scopeId, isIncognito = false, container, offline }) {
  const kept = window.catboxKeep?.get('size') || {};   // 看哪块、多长、哪一类：刷新后照旧
  let lastData = null, unit = kept.unit || '', range = ['30d', 'all'].includes(kept.range) ? kept.range : '90d', focus = SERIES.some(s => s.key === kept.focus) ? kept.focus : '', picked = -1, busy = false, again = false;
  // unit：看哪一块（没选过或没有了就是头一块，本身）；focus：只看哪一类；picked：图上点着第几天（-1 是最新）
  const view = d => d.units.find(u => u.id === unit) || d.units[0];
  const set = fn => { fn(); paint(lastData); window.catboxKeep?.set('size', { unit, range, focus }); };

  function inRange(series) {
    if (range === 'all' || !series.length) return series;
    const from = Date.parse(series.at(-1).date) - (range === '30d' ? 30 : 90) * 86400e3, out = series.filter(p => Date.parse(p.date) >= from);
    return out.length > 1 ? out : series.slice(-2);
  }
  function seg(items, now, pick, cls = '') {
    const box = el('div', `doc-seg${cls ? ` ${cls}` : ''}`);
    for (const [key, ...label] of items) {
      const b = el('button', 'doc-seg-btn'); b.type = 'button'; b.dataset.key = key;
      b.append(...label.flatMap((x, i) => (i ? [' ', x] : [x])).map(x => (typeof x === 'string' && x !== ' ' ? el('span', '', x) : x)));
      b.setAttribute('aria-pressed', String(key === now));
      b.onclick = () => { if (key !== now) pick(key); };
      box.append(b);
    }
    return box;
  }
  // 分的几块，各带大小；只有一块的不用分
  function unitBar(d) {
    if (d.units.length < 2) return null;
    const label = u => (u.id === 'self' ? [raw('span', '', d.name), el('span', '', '本身')] : u.id === 'rest' ? [el('span', '', '没人用的模板')] : [raw('span', '', u.name)]);
    const bar = el('div', 'doc-scope-bar');
    bar.append(seg(d.units.map(u => [u.id, ...label(u), raw('b', '', fmtBytes(u.summary.totalBytes))]), view(d).id, k => set(() => { unit = k; picked = -1; }), 'doc-units'));
    return bar;
  }
  // 只看一类时怎么回来：标题上面、那几行上面各有一个「看全部」，手机返回键也先退这一层
  const leave = () => set(() => { focus = ''; });
  function backBtn() { const b = el('button', 'doc-back'); b.type = 'button'; b.append(raw('span', '', '‹'), ' ', el('span', '', '看全部')); b.onclick = leave; return b; }
  const before = window.catboxPageBack;
  window.catboxPageBack = () => { if (focus && container()) { leave(); return true; } return before?.() || false; };
  function delta(n, quiet) { const e = raw('span', `doc-delta${!n || quiet ? '' : n > 0 ? ' up' : ' down'}`, fmtDelta(n)); return e; }
  // 一类自己的小走势：各按自己的高低画，个人文档再大也压不扁别的
  function spark(pts, key) {
    const vals = pts.map(p => p[key]), lo = Math.min(...vals), hi = Math.max(...vals), W = 72, H = 22, y = v => (hi === lo ? H / 2 : 2 + (H - 4) * (1 - (v - lo) / (hi - lo)));
    const box = el('span', 'doc-spark');
    box.innerHTML = `<svg viewBox="0 0 ${W} ${H}" aria-hidden="true"><polyline class="ln k-${key}" points="${vals.map((v, i) => `${((i / Math.max(1, vals.length - 1)) * W).toFixed(1)},${y(v).toFixed(1)}`).join(' ')}"/></svg>`;
    return box;
  }

  function trend(v) {
    const card = el('section', 'doc-card doc-chart-card'), pts = inRange(v.series), shown = focus ? SERIES.filter(s => s.key === focus) : SERIES;
    const sum = p => shown.reduce((n, s) => n + p[s.key], 0), last = pts.length - 1, at = () => (picked >= 0 && picked <= last ? picked : last);
    const head = el('div', 'doc-card-head'), stats = el('div', 'doc-stats'), big = raw('b', 'doc-big'), line = el('div', 'doc-when-line');
    const stat = (title, value, ...more) => { const box = el('div', 'doc-stat'), t = el('div', 'doc-title'); if (focus) box.append(backBtn()); t.append(el('h2', 'doc-card-t', title)); box.append(t, value, ...more); return box; };
    stats.append(stat(focus ? shown[0].label : '文档总大小', big, line));
    head.append(stats, seg([['30d', '30 天'], ['90d', '90 天'], ['all', '全部']], range, k => set(() => { range = k; picked = -1; })));
    card.append(head);

    // 个人文档再多也压不扁模板；只看一类时就一张
    const panels = focus ? [{ list: shown, H: 210 }] : [
      ...GROUPS.map(([name, H]) => ({ name, H, list: SERIES.filter(s => s.group === name) })).filter(({ list }) => list.some(s => pts.some(p => p[s.key]))),
    ];
    const W = Math.max(260, Math.round((container()?.clientWidth || 640) - 30)), PL = 48, PR = 8, PT = 8, cw = W - PL - PR, x = i => PL + (last ? (i / last) * cw : cw), dots = [];
    const wrap = el('div', 'doc-svg-wrap');
    if (pts.length > 1) for (const [n, { list, H, name }] of panels.entries()) {
      const PB = n === panels.length - 1 ? 22 : 6, ch = H - PT - PB, of = p => list.reduce((a, s) => a + p[s.key], 0), top = niceTop(Math.max(1, ...pts.map(of))), y = v => PT + ch * (1 - v / top);
      const stacks = pts.map(p => { let acc = 0; return list.map(s => { const from = acc; acc += p[s.key]; return [from, acc]; }); });
      const grid = (H > 120 ? [0, 0.5, 1] : [0, 1]).map(k => `<line x1="${PL}" x2="${W - PR}" y1="${y(top * k).toFixed(1)}" y2="${y(top * k).toFixed(1)}" class="doc-grid${k ? '' : ' base'}"/><text x="${PL - 6}" y="${(y(top * k) + 3.5).toFixed(1)}" class="doc-axis-y">${k ? fmtBytes(top * k) : '0'}</text>`).join('');
      const ticks = PB < 20 ? '' : [...new Set([0, Math.floor(last / 2), last])].map(i => `<text x="${x(i).toFixed(1)}" y="${H - 5}" text-anchor="${i === 0 ? 'start' : i === last ? 'end' : 'middle'}" class="doc-axis-x">${pts[i].date.slice(5)}</text>`).join('');
      const areas = list.map((s, k) => `<polygon class="ar k-${s.key}" points="${pts.map((_, i) => `${x(i).toFixed(1)},${y(stacks[i][k][1]).toFixed(1)}`).join(' ')} ${pts.map((_, i) => `${x(i).toFixed(1)},${y(stacks[i][k][0]).toFixed(1)}`).reverse().join(' ')}"/>`).join('');
      const box = el('div', 'doc-panel'), sizeOf = raw('b');
      if (name) { const cap = el('div', 'doc-panel-name'); cap.append(el('span', '', name), ' ', sizeOf); box.append(cap); }
      box.insertAdjacentHTML('beforeend', `<svg class="doc-svg" style="height:${H}px" viewBox="0 0 ${W} ${H}" role="img">${grid}${ticks}${areas}<g class="doc-focus"></g></svg>`);
      const svg = box.querySelector('svg'); svg.setAttribute('aria-label', '文档大小随时间变化');
      dots.push((i, p) => {
        sizeOf.textContent = fmtBytes(of(p));
        svg.querySelector('.doc-focus').innerHTML = `${picked >= 0 ? `<line x1="${x(i).toFixed(1)}" x2="${x(i).toFixed(1)}" y1="${PT}" y2="${PT + ch}" class="doc-cursor"/>` : ''}${list.map((s, k) => (p[s.key] ? `<circle class="pt k-${s.key}" cx="${x(i).toFixed(1)}" cy="${y(stacks[i][k][1]).toFixed(1)}" r="4"/>` : '')).join('')}`;
      });
      wrap.append(box);
    } else wrap.append(el('div', 'empty', '明天起这里有曲线'));
    card.append(wrap);

    // 一类一行：既是图例也是明细；点一下整页只看这一类，再点放开
    const rows = el('div', 'doc-rows doc-kinds'), cells = new Map();
    let group = '';
    for (const s of SERIES.filter(x => v.summary.kinds[x.key].files || pts.some(p => p[x.key]))) {
      if (s.group !== group) { group = s.group; rows.append(el('div', 'doc-kind-group', group)); }
      const row = el('button', `doc-kind-row${focus && focus !== s.key ? ' off' : ''}`), name = el('span', 'doc-kind-name'), size = raw('b', 'doc-size'), side = el('span', 'doc-kind-side');
      row.type = 'button'; row.dataset.kind = s.key; row.setAttribute('aria-pressed', String(focus === s.key));
      name.append(el('b', '', s.label), el('small', '', s.when));
      side.append(size, v.delta7d ? delta(v.delta7d[s.key], QUIET.has(s.key)) : el('small', '', `${v.summary.kinds[s.key].files} 份`));
      row.append(el('i', `doc-dot k-${s.key}`), name, spark(pts, s.key), side);
      row.onclick = () => set(() => { focus = focus === s.key ? '' : s.key; });
      rows.append(row); cells.set(s.key, size);
    }
    if (focus) card.append(backBtn());
    card.append(rows);

    // 点着哪天：大数、日期和每一行都换成那天的，图不重画（按住拖着看时手指下还是同一张图）
    const show = () => {
      const i = at(), p = pts[i]; if (!p) return;
      big.textContent = fmtBytes(sum(p));
      line.replaceChildren(...(i === last && v.delta7d ? [] : [raw('span', 'doc-tip-date', p.date)]));
      if (i === last && v.delta7d) { const n = shown.reduce((a, s) => a + v.delta7d[s.key], 0); line.append(el('span', '', '较 7 天前'), ' ', delta(n, shown.every(s => QUIET.has(s.key)))); }
      for (const [k, c] of cells) c.textContent = fmtBytes(p[k]);
      for (const draw of dots) draw(i, p);
    };
    show();
    for (const svg of wrap.querySelectorAll('svg')) {
      const pick = e => { const b = svg.getBoundingClientRect(), i = Math.round(Math.max(0, Math.min(1, (((e.clientX - b.left) / b.width) * W - PL) / cw)) * last); if (i !== picked) { picked = i; show(); } };
      svg.addEventListener('pointerdown', e => { svg.setPointerCapture?.(e.pointerId); pick(e); });
      svg.addEventListener('pointermove', e => { if (e.pointerType === 'mouse' || e.buttons) pick(e); });
      svg.addEventListener('pointerleave', e => { if (e.pointerType === 'mouse') { picked = -1; show(); } });
    }
    if (lastData.since && (v.summary.kinds.mine.files || v.summary.kinds.notes.files)) { const hint = el('div', 'doc-card-hint'); hint.append(el('span', '', '个人文档从这天开始有记录'), ' ', raw('span', '', lastData.since)); card.append(hint); }
    return card;
  }

  function paint(d) {
    const box = container();
    if (!box || !d) return;
    if (!d.units.some(u => u.id === unit)) unit = '';   // 记着的那一块没有了
    const v = view(d);
    if (focus && !v.summary.kinds[focus].files && !v.series.some(p => p[focus])) focus = '';
    // 先都画好再一次换上：先清空的话，画图要量宽度，页面那一下是空的，滚动位置就回到顶上了
    box.replaceChildren(...[unitBar(d), trend(v)].filter(Boolean));
  }

  async function render() {
    if (busy) { again = true; return; }
    busy = true;
    try {
      do {
        again = false;
        const j = await fetch(`/api/dev/docs?id=${encodeURIComponent(scopeId)}${isIncognito ? '&hidden=1' : ''}`, { cache: 'no-store' }).then(r => (r.ok ? r.json() : null)).catch(() => null);
        const box = container();
        if (!box) return;
        if (!j) { if (lastData) paint(lastData); else box.replaceChildren(offline(() => void render())); return; }   // 切回来时框里已经换成转圈了：有上回的先画上回的
        const same = lastData && box.querySelector('.doc-card') && JSON.stringify(j) === JSON.stringify(lastData);
        lastData = j;
        if (same) continue;   // 没变就不重画
        paint(j);
      } while (again && container());
    } finally { busy = false; }
  }
  let wide = 0;
  addEventListener('resize', () => { const w = container()?.clientWidth || 0; if (!w || w === wide || !lastData || !container().querySelector('.doc-svg')) return; wide = w; paint(lastData); });
  return { render };
}
