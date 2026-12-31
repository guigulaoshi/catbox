// 背景任务图：只画幕后的（对话派出的子 Agent、对话在后台起的别家命令行、对话挂着的后台任务和定时），挂在派它的对话下面，几层就画几圈。
// 在跑的发光脉动；下面按树列每个幕后 Agent 在干什么。对话页读取画面和「开发 › 进行中」共用：
// window.catboxCrew.draw(图的容器, 列表容器, GET /api/cluster 的结果, 点了某段对话的回调?)
(() => {
  const NS = 'http://www.w3.org/2000/svg';
  const svgEl = (tag, attrs = {}, cls = '') => { const e = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); if (cls) e.setAttribute('class', cls); return e; };
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  // 放射状的树：对话（锚点）在里圈（只有一段就在正中），它派的幕后 Agent 往外一圈一圈；每棵子树按叶子数分角度
  function layout(nodes) {
    const W = 360, H = 250, cx = W / 2, cy = H / 2, pos = new Map();
    const kids = new Map();
    for (const n of nodes) { const p = n.parent || ''; if (!kids.has(p)) kids.set(p, []); kids.get(p).push(n); }
    const leaves = id => { const k = kids.get(id) || []; return k.length ? k.reduce((s, x) => s + leaves(x.id), 0) : 1; };
    const roots = kids.get('') || [];
    const R = roots.length === 1 ? [0, 70, 112, 140] : [42, 84, 122, 145];
    const place = (list, a0, a1, depth) => {
      const total = list.reduce((s, x) => s + leaves(x.id), 0) || 1;
      let a = a0;
      for (const n of list) {
        const span = (a1 - a0) * leaves(n.id) / total, mid = a + span / 2, r = R[Math.min(depth, R.length - 1)];
        pos.set(n.id, { x: cx + Math.cos(mid) * r * 1.2, y: cy + Math.sin(mid) * r * 0.82, r: n.kind === 'talk' ? 7 : 5, depth });
        place(kids.get(n.id) || [], a, a + span, depth + 1);
        a += span;
      }
    };
    place(roots, -Math.PI / 2, Math.PI * 1.5, 0);
    return { W, H, pos };
  }
  // 整块标着不翻译（里面多是用户的内容），平台自己的字在这里换语言
  const T = s => (window.catboxT ? window.catboxT(s) : s), FIXED = new Set(['后台命令', '子 Agent', '盯着', '工作流', '定时回来']);
  const taskOf = n => (n.name === '定时回来' ? T(n.task) : n.task);   // 「几点回来接着干」是平台写的，别的是用户的命令、说明
  const sigs = new WeakMap();
  function draw(box, jobs, { nodes = [] } = {}, onPick = null) {
    const sig = JSON.stringify(nodes.map(n => [n.id, n.parent, n.phase]));
    if (box && sigs.get(box) !== sig) {
      sigs.set(box, sig);
      const { W, H, pos } = layout(nodes);
      const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: 'xMidYMid meet' });
      for (const n of nodes) {
        const a = pos.get(n.id), b = pos.get(n.parent);
        if (a && b) svg.append(svgEl('line', { x1: b.x, y1: b.y, x2: a.x, y2: a.y }, `tedge${n.phase === 'run' ? ' hot' : ''}`));
      }
      for (const n of nodes) {
        const a = pos.get(n.id);
        if (!a) continue;
        const pick = onPick && n.kind === 'talk';
        const g = svgEl('g', {}, ['node', `p-${n.phase || 'idle'}`, `k-${n.kind}`, pick ? 'go' : ''].filter(Boolean).join(' '));
        if (n.phase === 'run' || n.phase === 'me') g.append(svgEl('circle', { cx: a.x, cy: a.y, r: a.r + 5 }, 'halo'));
        g.append(svgEl('circle', { cx: a.x, cy: a.y, r: a.r }, 'dot'));
        if (pick) { g.append(svgEl('circle', { cx: a.x, cy: a.y, r: a.r + 8, fill: 'transparent' })); g.addEventListener('click', () => onPick(n.id)); }
        if (n.name) {
          const t = svgEl('text', { x: a.x, y: a.y + a.r + 11, 'text-anchor': 'middle' }, 'lbl');
          t.textContent = n.kind !== 'talk' && n.task ? taskOf(n).slice(0, 12) + (taskOf(n).length > 12 ? '…' : '') : n.name;
          g.append(t);
        }
        svg.append(g);
      }
      box.replaceChildren(svg);
    }
    if (!jobs) return;
    // 下面的列表按树排：对话 → 它派的子 Agent / 后台命令 → 再往下；在跑的和它们一路的上级才列，上级没在跑就只写名字
    const ids = new Set(nodes.map(n => n.id)), kids = new Map();
    for (const n of nodes) { const p = ids.has(n.parent) ? n.parent : ''; if (!kids.has(p)) kids.set(p, []); kids.get(p).push(n); }
    const live = n => n.kind !== 'talk' || !!n.busy;
    const keep = n => live(n) || (kids.get(n.id) || []).some(keep);
    const rows = [];
    const walk = (p, d) => { for (const n of (kids.get(p) || []).filter(keep)) { rows.push([n, d]); walk(n.id, d + 1); } };
    walk('', 0);
    const talkOf = n => { let p = n; while (p && p.kind !== 'talk') p = nodes.find(x => x.id === p.parent); return p; };
    jobs.replaceChildren(...rows.map(([n, d]) => {
      const row = el('div', `job p-${live(n) ? n.phase || 'run' : 'idle'}${onPick ? ' go' : ''}`);
      if (d) { const tw = el('u', 'tw', '└'); tw.style.marginLeft = `${(d - 1) * 18}px`; row.append(tw); }
      const b = el('b', '', n.kind !== 'talk' && FIXED.has(n.name) ? T(n.name) : n.name); b.translate = false;
      if (n.kind === 'talk') {
        row.append(el('i'), b);
        if (n.busy) row.append(el('span', '', T(n.busy === 'ask' ? '等你回答' : '对话在跑')));
        if (onPick) row.onclick = () => onPick(n.id);
        return row;
      }
      const say = el('span', '', taskOf(n) || '');
      if (n.step) { if (n.task) say.append(' · '); if (window.catboxStep) window.catboxStep(say, n.step); else say.append(n.step); }
      row.append(el('i'), b, say);
      const owner = talkOf(n);
      if (onPick && owner) row.onclick = () => onPick(owner.id);
      return row;
    }));
  }
  window.catboxCrew = { draw };
})();
