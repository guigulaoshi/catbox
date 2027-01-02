import { queued } from '../../web/queued.js';

const $ = id => document.getElementById(id);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
new BroadcastChannel('catbox-theme').onmessage = () => { $('theme').href = `/theme.css?t=${Date.now()}`; };

const params = new URLSearchParams(location.search);
const scopeId = params.get('id') || 'catbox';
const embedded = params.get('embed') === '1';
if (embedded) {
  $('refresh').hidden = true;
  document.body.classList.add('embed');
}
window.addEventListener('message', e => { if (e.data?.catbox === 'refresh') void load(true); });
const AG_NAME = { antigravity: 'Antigravity', claude: 'Claude', codex: 'Codex', codebuddy: 'CodeBuddy', goose: 'Goose' };
const AG_COLOR = { claude: '#d97757', antigravity: '#4285f4', codex: '#10a37f', codebuddy: '#7c5cff', goose: '#f59e0b' };
const AG_ORDER = ['claude', 'antigravity', 'codex', 'codebuddy', 'goose'];
const PALETTE = ['#f5b92e', '#4c8bf5', '#e8704c', '#3fae5a', '#9b72f2', '#2cb5a0', '#e066a6'];
const agentColor = (ag, i = 0) => AG_COLOR[ag] || PALETTE[i % PALETTE.length];
const EMPTY_STAT = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, total: 0, net: 0, turns: 0, byAgent: {}, byTalk: {} };

const MODE_KEY = 'catbox.tokens.mode';
let mode = (() => { try { const v = localStorage.getItem(MODE_KEY); return ['day', 'week', 'month', 'all'].includes(v) ? v : 'day'; } catch { return 'day'; } })(); // 'day' | 'week' | 'month' | 'all'
let pickedKey = ''; // 当前选中的天/周/月；mode === 'all' 时忽略
let lastTok = null, lastNodes = [];
let sizeWatch = null;   // 盯着柱子图宽窄的那个，重画时换新的

function fmt(n) {
  n = Number(n || 0);
  if (n <= 0) return '0';
  if (n < 1000) return String(Math.round(n));
  // 按四舍五入以后的数换单位：999 600 是 1.00M，不是 1000K
  const k = (n / 1e3).toFixed(n < 10000 ? 1 : 0);
  if (Number(k) < 1000) return `${k}K`;
  const m = (n / 1e6).toFixed(n < 1e7 ? 2 : 1);
  if (Number(m) < 1000) return `${m}M`;
  return `${(n / 1e9).toFixed(2)}B`;
}

function pct(a, b) {
  return b > 0 ? `${Math.round((a / b) * 100)}%` : '0%';
}

function periodKeyOf(r, m = mode) {
  return m === 'day' ? r.day : m === 'week' ? r.week : r.month;
}

function periodShortLabel(r, m = mode) {
  const k = periodKeyOf(r, m);
  if (m === 'day') return k.slice(5);
  if (m === 'week') return window.catboxLang === 'en' ? k.slice(5) : `${k.slice(5)}周`;
  return k;
}

function donutChart(title, slices, centerTotal) {
  const card = el('div', 'piecard');
  card.append(el('h3', '', title));
  const items = slices.filter(s => s.value > 0);
  const total = items.reduce((a, b) => a + b.value, 0);
  if (!total) {
    card.append(el('div', 'empty', '暂无数据'));
    return card;
  }
  const body = el('div', 'piebody');
  const wrap = el('div', 'donut');
  const cx = 56, cy = 56, R = 50, r = 34, TAU = 2 * Math.PI, bleed = 0.004;
  const pt = (rad, a) => `${(cx + rad * Math.cos(a)).toFixed(2)} ${(cy + rad * Math.sin(a)).toFixed(2)}`;
  let ang = -Math.PI / 2;
  const segs = items.map((s, i) => {
    const frac = s.value / total;
    const sweep = frac * TAU;
    const a0 = ang;
    const a1 = ang + sweep;
    ang = a1;
    const color = s.color || PALETTE[i % PALETTE.length];
    if (items.length === 1 || frac >= 0.9995) {
      return `<circle cx="${cx}" cy="${cy}" r="42" fill="none" stroke="${color}" stroke-width="16"/>`;
    }
    const start = i === 0 ? a0 - bleed : a0;
    const end = i < items.length - 1 ? Math.min(a1 + bleed, start + TAU - 0.001) : a1;
    const large = end - start > Math.PI ? 1 : 0;
    const d = `M ${pt(R, start)} A ${R} ${R} 0 ${large} 1 ${pt(R, end)} L ${pt(r, end)} A ${r} ${r} 0 ${large} 0 ${pt(r, start)} Z`;
    return `<path d="${d}" fill="${color}"/>`;
  }).join('');
  wrap.innerHTML = `<svg viewBox="0 0 112 112" aria-hidden="true"><circle cx="${cx}" cy="${cy}" r="42" fill="none" stroke="var(--line)" stroke-width="16"/>${segs}</svg>`;
  const center = el('div', 'center');
  const b = el('b', '', fmt(centerTotal ?? total)); b.translate = false;
  center.append(b, el('span', '', 'Token'));
  wrap.append(center);

  const leg = el('div', 'legend');
  for (const [i, s] of items.entries()) {
    const row = el('div', 'legrow');
    const sw = el('span', 'sw'); sw.style.background = s.color || PALETTE[i % PALETTE.length];
    const ln = el('span', 'ln', s.label);
    if (s.noTranslate) ln.translate = false;
    const lv = el('span', 'lv', `${pct(s.value, total)} · ${fmt(s.value)}`); lv.translate = false;
    row.append(sw, ln, lv);
    leg.append(row);
  }
  body.append(wrap, leg);
  card.append(body);
  return card;
}

const readOk = r => { if (!r.ok) throw new Error('没读到'); return r.json(); };
// 事件（chats）和点刷新可能挤在一起：排队画；排队期间点过刷新，下一遍就按强制的取
let forceNext = false;
const queuedLoad = queued(async () => { const force = forceNext; forceNext = false; await loadOnce(force); });
function load(force = false) { forceNext ||= force; return queuedLoad(); }
async function loadOnce(force) {
  const btn = $('refresh');
  btn.disabled = true; if (force) btn.setAttribute('aria-busy', 'true');
  try {
    const q = new URLSearchParams();
    if (scopeId && scopeId !== 'catbox') q.set('id', scopeId);
    if (force) q.set('force', '1');
    const qs = q.toString();
    const [tok, tr] = await Promise.all([
      fetch(`/api/tokens${qs ? `?${qs}` : ''}`).then(readOk),
      fetch('/api/tree').then(readOk),
    ]);
    lastTok = tok;
    lastNodes = tr.nodes || [];
    render(lastTok, lastNodes);
  } catch (e) {
    // 后台刷新失败时画过的留着；首次加载或用户主动点刷新失败才说没连上
    if (lastTok && !force) return;
    $('body').textContent = '';
    $('body').append(el('div', 'empty', '没连上，稍后再试'));
  } finally {
    btn.disabled = false; btn.removeAttribute('aria-busy');
  }
}

// 藏起无痕对话时，分布图里不列它们
const hideOn = () => { try { return JSON.parse(localStorage.getItem('catbox.showHidden')) === false; } catch { return false; } };
if ('BroadcastChannel' in window) new BroadcastChannel('catbox-events').addEventListener('message', e => { if (e.data?.topic === 'hidden' && lastTok) render(lastTok, lastNodes); else if (e.data?.topic === 'chats') void load(); });
function render(tok, nodes) {
  const hid = hideOn() ? new Set(nodes.filter(n => n.hidden).map(n => n.id)) : new Set();
  const isAll = scopeId === 'catbox';
  const curNode = nodes.find(n => n.id === scopeId);
  const nameOf = id => (id === '_other' ? '其他历史' : (nodes.find(n => n.id === id)?.name || (id === 'catbox' ? '猫窝' : id)));
  const daily = tok.daily || [];
  const weekly = tok.weekly || [];
  const monthly = tok.monthly || [];

  const baseStat = isAll
    ? (tok.grandTotal || EMPTY_STAT)
    : (tok.tree || tok.own || tok.byId?.[scopeId]?.tree || EMPTY_STAT);

  // 按天/按周/按月默认自动选中最新周期，只有「全部」才显示有史以来
  const chartMode = mode === 'all' ? (monthly.length > 1 ? 'month' : 'week') : mode;
  const list = chartMode === 'day' ? daily : chartMode === 'week' ? weekly : monthly;

  let picked = null;
  if (mode !== 'all') {
    picked = (pickedKey && list.find(r => periodKeyOf(r, mode) === pickedKey)) || list[0] || null;
    pickedKey = picked ? periodKeyOf(picked, mode) : '';
  } else {
    pickedKey = '';
  }

  const stat = mode === 'all' ? baseStat : (picked || EMPTY_STAT);

  const head = $('head');
  head.textContent = '';
  const hb = el('b', '', isAll ? '这台电脑' : (curNode?.name || scopeId)); if (!isAll) hb.translate = false; head.append(hb);
  const rangeText = mode === 'all' ? '全部' : mode === 'week' ? (pickedKey ? (window.catboxLang === 'en' ? pickedKey : `${pickedKey} 周`) : '—') : (pickedKey || '—');
  const rangeTag = el('span', 'tag', rangeText);
  if (mode !== 'all') rangeTag.translate = false;
  head.append(rangeTag);

  const cards = $('cards');
  cards.textContent = '';
  const totalCache = Number(stat.cacheRead || 0) + Number(stat.cacheWrite || 0);
  const cardData = [
    ['总 Token', fmt(stat.total), `共 ${stat.turns || 0} 步`],
    ['净消耗（输入 + 输出）', fmt(stat.net || (stat.input + stat.output)), `输入 ${fmt(stat.input)} · 输出 ${fmt(stat.output)}`],
    ['缓存命中', pct(stat.cacheRead || 0, stat.total || 0), `缓存读 ${fmt(stat.cacheRead || 0)} · 写 ${fmt(stat.cacheWrite || 0)}（共 ${fmt(totalCache)}）`],
  ];
  for (const [k, v, s] of cardData) {
    const c = el('div', 'card');
    const ve = el('div', 'v', v); ve.translate = false;
    c.append(el('div', 'k', k), ve, el('div', 's', s));
    cards.append(c);
  }

  const body = $('body');
  // 往前翻着看的柱子图记下翻到哪：同一档重画后停在原处
  const old = body.querySelector('.chart'), at = old?.dataset.mode === chartMode && old.scrollLeft + old.clientWidth < old.scrollWidth - 4 ? old.scrollLeft : null;
  body.textContent = '';
  if (!baseStat.total) {
    body.append(el('div', 'empty', '暂无 Token 记录'));
    return;
  }

  // 1. 柱状图（按天 / 按周 / 按月 / 全部，按各厂商颜色堆叠）
  const barSec = el('section', 'sec');
  const bHead = el('div', 'sechead');
  const h2 = el('h2', '', '用量趋势');
  const presentAgents = AG_ORDER.filter(ag => list.some(r => (r.byAgent?.[ag]?.total || 0) > 0));
  for (const r of list) {
    for (const ag of Object.keys(r.byAgent || {})) {
      if ((r.byAgent[ag]?.total || 0) > 0 && !presentAgents.includes(ag)) presentAgents.push(ag);
    }
  }
  if (presentAgents.length) {
    const leg = el('span', 'chartleg');
    for (const [i, ag] of presentAgents.entries()) {
      const item = el('span');
      const dot = el('i'); dot.style.background = agentColor(ag, i);
      const name = el('span', '', AG_NAME[ag] || ag); name.translate = false;
      item.append(dot, name);
      leg.append(item);
    }
    h2.append(leg);
  }
  bHead.append(h2);
  const seg = el('div', 'seg');
  for (const [k, lbl] of [['day', '按天'], ['week', '按周'], ['month', '按月'], ['all', '全部']]) {
    const b = el('button', '', lbl);
    b.type = 'button';
    b.setAttribute('aria-pressed', String(mode === k));
    b.onclick = () => { if (mode !== k) { mode = k; pickedKey = ''; try { localStorage.setItem(MODE_KEY, k); } catch {} render(lastTok, lastNodes); } };
    seg.append(b);
  }
  bHead.append(seg);
  barSec.append(bHead);

  if (list.length) {
    const maxBars = chartMode === 'day' ? 90 : chartMode === 'week' ? 52 : 36;
    const chartData = list.slice(0, maxBars).reverse();
    const maxTot = Math.max(...chartData.map(x => x.total), 1);
    const chart = el('div', 'chart');
    for (const r of chartData) {
      const k = periodKeyOf(r, chartMode);
      const col = el('button', 'col');
      col.type = 'button';
      col.setAttribute('aria-pressed', String(mode !== 'all' && pickedKey === k));
      const agBreakdown = presentAgents
        .map(ag => [ag, Number(r.byAgent?.[ag]?.total || 0)])
        .filter(([, v]) => v > 0);
      const agTip = agBreakdown.map(([ag, v]) => `${AG_NAME[ag] || ag} ${fmt(v)}`).join(' · ');
      col.title = `${k}\n总计 ${fmt(r.total)} · 净消耗 ${fmt(r.net)}${agTip ? `\n${agTip}` : ''}`;
      col.onclick = () => {
        if (mode === 'all') { mode = chartMode; pickedKey = k; render(lastTok, lastNodes); return; }
        if (pickedKey !== k) { pickedKey = k; render(lastTok, lastNodes); }
      };
      const val = el('span', 'val', fmt(r.total)); val.translate = false;
      const bar = el('div', 'bar');
      bar.style.height = `${Math.max(4, Math.round((r.total / maxTot) * 86))}px`;
      if (agBreakdown.length) {
        const sumAg = agBreakdown.reduce((a, [, v]) => a + v, 0) || 1;
        for (const [i, [ag, v]] of agBreakdown.entries()) {
          const s = el('div', 'segbar');
          s.style.height = `${(v / sumAg) * 100}%`;
          s.style.background = agentColor(ag, i);
          bar.append(s);
        }
      } else {
        bar.style.background = 'var(--honey)';
      }
      const lbl = el('span', 'lbl', periodShortLabel(r, chartMode)); lbl.translate = false;
      col.append(val, bar, lbl);
      chart.append(col);
    }
    barSec.append(chart);
    // 默认滚到最右侧（最新周期）
    chart.dataset.mode = chartMode;
    requestAnimationFrame(() => { chart.scrollLeft = at ?? chart.scrollWidth; });
    // 停在最右（最新）时，宽窄变了（收起、放出左边两栏，转屏）照样贴着最右；往前翻着看的不动
    let pinned = at == null;
    chart.addEventListener('scroll', () => { if (chart.clientWidth === wide) pinned = chart.scrollLeft + chart.clientWidth >= chart.scrollWidth - 4; }, { passive: true });
    let wide = chart.clientWidth;
    sizeWatch?.disconnect();
    sizeWatch = new ResizeObserver(() => { wide = chart.clientWidth; if (pinned) chart.scrollLeft = chart.scrollWidth; });
    sizeWatch.observe(chart);
  }
  body.append(barSec);

  // 2. 环形饼图组（Agent 分布 + 项目分布）
  const pies = el('div', 'pies');

  // 饼图 1：Agent 分布（固定使用各厂商主色调）
  const agSlices = Object.entries(stat.byAgent || {})
    .filter(([, v]) => v?.total > 0)
    .sort((a, b) => b[1].total - a[1].total)
    .map(([ag, v], i) => ({ label: AG_NAME[ag] || ag, value: v.total, color: agentColor(ag, i), noTranslate: true }));
  pies.append(donutChart('Agent 分布', agSlices, stat.total));

  // 饼图 2：对话分布。看整台电脑时总数算的是这台电脑上全部用量，对话以外的（直接用命令行的、彻底删掉的、藏起的无痕对话）合成一行，加起来对得上总数
  const isRoot = (id, label) => id === 'catbox' || label === '猫窝';
  let projSlices = [];
  if (mode !== 'all' && picked?.byTalk) {
    if (isAll) {
      const grouped = new Map();
      for (const [id, v] of Object.entries(picked.byTalk)) {
        if (!v?.total || id === '_other' || hid.has(id)) continue;
        const rootId = id.split('.')[0];
        if (rootId === '_other') continue;
        grouped.set(rootId, (grouped.get(rootId) || 0) + v.total);
      }
      projSlices = [...grouped.entries()]
        .sort((a, b) => b[1] - a[1])
        .map(([id, value]) => { const label = nameOf(id); return { label, value, noTranslate: !isRoot(id, label) }; });
    } else {
      projSlices = Object.entries(picked.byTalk)
        .filter(([id, v]) => id !== '_other' && !hid.has(id) && v?.total > 0)
        .sort((a, b) => b[1].total - a[1].total)
        .map(([id, v]) => { const label = nameOf(id); return { label, value: v.total, noTranslate: !isRoot(id, label) }; });
    }
  } else if (isAll) {
    projSlices = nodes
      .filter(n => n.depth === 0 && !hid.has(n.id) && (tok.byId?.[n.id]?.tree?.total || 0) > 0)
      .map(n => ({ label: n.name, value: tok.byId[n.id].tree.total, noTranslate: !isRoot(n.id, n.name) }))
      .sort((a, b) => b.value - a.value);
  } else {
    projSlices = nodes
      .filter(n => !hid.has(n.id) && (n.id === scopeId || n.id.startsWith(`${scopeId}.`)) && (tok.byId?.[n.id]?.own?.total || 0) > 0)
      .map(n => ({ label: n.name, value: tok.byId[n.id].own.total, noTranslate: !isRoot(n.id, n.name) }))
      .sort((a, b) => b.value - a.value);
  }
  if (isAll) {
    const rest = (stat.total || 0) - projSlices.reduce((a, b) => a + b.value, 0);
    if (rest > 0) projSlices.push({ label: '对话以外', value: rest, color: 'var(--mute)' });
  }
  const projTotal = projSlices.reduce((a, b) => a + b.value, 0);
  if (isAll || projSlices.length > 1) {
    pies.append(donutChart('对话分布', projSlices, projTotal));
  }

  body.append(pies);
}

$('refresh').onclick = () => void load(true);
void load(false);
