// 设置 › 备份：心里有数——存在哪、最近几次跑得怎样、云端占多大、本地要备多少、怎么涨、留着哪些快照、备什么不备什么，最下面是本地个人数据各多大。
// 数据：GET /api/dev/backup-stats（bin/snapshot.mjs 每次拍完、清理完写的统计）、GET /api/dev/backup-local（照快照的范围现算本地个人数据）；
// 「重算」POST /api/dev/backup-stats 现场去仓库里数一遍；「立刻备份」POST /api/dev/backup-now 跑一次「每小时快照」，跑完由 schedules 事件叫这里重取。
import { waitOff, waitOn } from './wait.js';
const $ = id => document.getElementById(id);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const svg = (tag, attrs = {}) => { const e = document.createElementNS('http://www.w3.org/2000/svg', tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); return e; };
const size = n => (n >= 1073741824 ? `${(n / 1073741824).toFixed(1)} GB` : n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : n > 0 ? `${Math.max(1, Math.round(n / 1024))} KB` : '0 KB');
const pad = n => String(n).padStart(2, '0');
const when = iso => { const d = new Date(iso); return Number.isNaN(+d) ? '' : `${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const day = iso => { const d = new Date(iso); return `${d.getMonth() + 1}/${d.getDate()}`; };
const noTr = e => { e.translate = false; return e; };
const T = s => (window.catboxT ? window.catboxT(s) : s);
const errOf = (r, j, fb = '没成功') => (window.catboxErr ? window.catboxErr(r.status, j?.error, j?.error ? '没成功，稍后再试' : fb) : (j?.error || fb));
const post = url => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' }, body: '{}' }).catch(e => { throw e instanceof TypeError ? new Error('没连上，稍后再试') : e; }).then(async r => { const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(errOf(r, j, '没成功')); return j; });
const DAY = 86400e3;

function stat(label, value, note = '', bad = false) {
  const b = el('div', 'bk-stat');
  b.append(el('small', '', label), el('b', bad ? 'bad' : '', value));
  if (note) b.append(el('span', 'bk-stat-note', note));
  return b;
}

// 一段时间里涨了多少：拿最新一点和 days 天前（没那么早就拿最早一点）比；不到一天的不算
function growth(points, days = 30) {
  if (points.length < 2) return null;
  const last = points.at(-1), since = +new Date(last.t) - days * DAY;
  const base = [...points].reverse().find(p => +new Date(p.t) <= since) || points[0];
  const span = (+new Date(last.t) - +new Date(base.t)) / DAY;
  if (span < 1) return null;
  return { delta: last.v - base.v, span: Math.round(span), perDay: (last.v - base.v) / span };
}
const signed = n => `${n >= 0 ? '+' : '−'}${size(Math.abs(n))}`;

// 折线：series = [{ name, cls, points: [{ t, v }] }]，横轴按时间，纵轴从 0 起
function lineChart(series) {
  const W = 640, H = 170, L = 58, R = 10, T0 = 10, B = 24;
  const all = series.flatMap(s => s.points);
  const t0 = Math.min(...all.map(p => +new Date(p.t))), t1 = Math.max(...all.map(p => +new Date(p.t)));
  const vmax = Math.max(...all.map(p => p.v), 1) * 1.1;
  const x = t => L + (t1 === t0 ? (W - L - R) / 2 : ((+new Date(t) - t0) / (t1 - t0)) * (W - L - R));
  const y = v => T0 + (1 - v / vmax) * (H - T0 - B);
  const g = svg('svg', { viewBox: `0 0 ${W} ${H}`, class: 'bk-svg', role: 'img', translate: 'no' });
  for (let i = 0; i <= 3; i++) {
    const v = (vmax / 1.1) * (i / 3), yy = y(v);
    g.append(svg('line', { x1: L, x2: W - R, y1: yy, y2: yy, class: 'grid' }));
    const tx = svg('text', { x: L - 6, y: yy + 4, class: 'tick', 'text-anchor': 'end' }); tx.textContent = size(v); g.append(tx);
  }
  for (const [t, anchor] of [[t0, 'start'], [t1, 'end']]) {
    const iso = new Date(t).toISOString();
    const tx = svg('text', { x: x(iso), y: H - 6, class: 'tick', 'text-anchor': anchor }); tx.textContent = day(iso); g.append(tx);
  }
  for (const s of series) {
    if (!s.points.length) continue;
    const d = s.points.map((p, i) => `${i ? 'L' : 'M'}${x(p.t).toFixed(1)},${y(p.v).toFixed(1)}`).join('');
    g.append(svg('path', { d, class: `line ${s.cls}` }));
    for (const p of s.points) {
      const c = svg('circle', { cx: x(p.t), cy: y(p.v), r: s.points.length > 60 ? 1.6 : 2.6, class: `dot ${s.cls}` });
      const tip = svg('title'); tip.textContent = `${T(s.name)} ${when(p.t)}: ${size(p.v)}`; c.append(tip);
      g.append(c);
    }
  }
  return g;
}

// 柱子：每张保留的快照新传了多少，按快照先后排（快照越往前越稀，不按时间铺）
function barChart(points) {
  const W = 640, H = 130, L = 58, R = 10, T0 = 8, B = 24;
  const vmax = Math.max(...points.map(p => p.v), 1);
  const step = (W - L - R) / points.length, bw = Math.max(1.5, Math.min(14, step * 0.7));
  const g = svg('svg', { viewBox: `0 0 ${W} ${H}`, class: 'bk-svg', role: 'img', translate: 'no' });
  for (const [v, cls] of [[vmax, 'grid'], [0, 'base']]) {
    const yy = T0 + (1 - v / vmax) * (H - T0 - B);
    g.append(svg('line', { x1: L, x2: W - R, y1: yy, y2: yy, class: cls }));
    const tx = svg('text', { x: L - 6, y: yy + 4, class: 'tick', 'text-anchor': 'end' }); tx.textContent = size(v); g.append(tx);
  }
  points.forEach((p, i) => {
    const h = Math.max(p.v > 0 ? 1.5 : 0, (p.v / vmax) * (H - T0 - B));
    const r = svg('rect', { x: L + i * step + (step - bw) / 2, y: H - B - h, width: bw, height: h, rx: Math.min(2, bw / 2), class: 'bar' });
    const tip = svg('title'); tip.textContent = `${when(p.t)}: +${size(p.v)}`; r.append(tip);
    g.append(r);
  });
  for (const [p, xx, anchor] of [[points[0], L, 'start'], [points.at(-1), W - R, 'end']]) {
    const tx = svg('text', { x: xx, y: H - 6, class: 'tick', 'text-anchor': anchor }); tx.textContent = day(p.t); g.append(tx);
  }
  return g;
}

// 快照按保留规则分档：两天内每小时、一个月内每天、三个月内每周、更早每月
const TIERS = [[2 * DAY, '两天内 · 每小时一张'], [31 * DAY, '一个月内 · 每天一张'], [92 * DAY, '三个月内 · 每周一张'], [Infinity, '更早 · 每月一张，永久保留']];
// 折起来的一块：点开了，数据变了重画也照旧开着
function fold(title) {
  const box = el('details', 'bk-fold'), sum = el('summary');
  sum.append(el('span', '', title));
  box.open = opened.has(title);
  box.ontoggle = () => { if (box.open) opened.add(title); else if (box.isConnected) opened.delete(title); };
  box.append(sum);
  return box;
}
function snapList(snaps) {
  const box = fold('保留的快照');
  box.firstChild.append(noTr(el('span', 'bk-count', String(snaps.length))));
  const cols = el('div', 'bk-snap bk-snap-head');
  for (const c of ['时间', '文件数', '大小', '新传']) cols.append(el('span', '', c));
  box.append(cols);
  const now = Date.now();
  let tier = -1;
  for (const s of [...snaps].reverse()) {
    const age = now - +new Date(s.time), k = TIERS.findIndex(([ms]) => age <= ms);
    if (k !== tier) { tier = k; box.append(el('div', 'bk-tier', TIERS[k][1])); }
    const row = noTr(el('div', 'bk-snap'));
    row.append(el('span', 'bk-when', when(s.time)), el('span', 'bk-files', s.files != null ? s.files.toLocaleString() : ''), el('span', '', s.bytes != null ? size(s.bytes) : ''), el('span', 'bk-added', s.added != null ? `+${size(s.added)}` : ''));
    box.append(row);
  }
  return box;
}

function scope() {
  const box = fold('备什么、不备什么');
  const rows = [
    [true, '整个 CatBox 文件夹：各对话的上下文、文档、聊天记录、待办、定时、生成的页面和文稿，平台程序、模板、技能'],
    [true, '三家 Agent 的设置和记忆'],
    [false, '工具和模型（tools/，能重装）'],
    [false, '钥匙、登录态、日志、缓存（runtime/，丢了重新授权）'],
    [false, '依赖、各对话的 .local/（模板声明要留的除外）'],
    [false, '所有视频文件，成片也算（要留的另存相册或网盘）'],
  ];
  for (const [yes, text] of rows) { const r = el('div', 'bk-scope'); r.append(el('b', yes ? 'yes' : 'no', yes ? '要备' : '不备'), el('span', '', text)); box.append(r); }
  return box;
}

// 怎么恢复：照存到哪（kind）说；能交给猫窝做的，把要说的话填进猫窝的输入框，用户补上再发
const toShell = msg => window.parent.postMessage(msg, '*');
const isEn = () => window.catboxLang === 'en';
const askFile = () => (isEn() ? 'Get a file back from the backup for me:\nFile name, or which chat it was in: \nRoughly when it was still right: \n\nFollow "Restore" in platform/docs/backup.md. Restore it into an empty temporary folder and show me first; do not overwrite the current one.' : '帮我从备份里取回一个文件：\n文件名，或在哪段对话里：\n大概什么时候还是好的：\n\n照 platform/docs/backup.md「恢复」做，先恢复到空的临时目录给我看，别直接盖掉现在的。');
const GUIDE = 'https://github.com/guigulaoshi/catbox/blob/main/INSTALL.md';
const askMove = () => (isEn() ? `This is my new computer. Restore everything from the old computer's backup.\nWhere the backup is (Google Drive, or which folder): \n\nFollow "Restoring from a backup" in ${GUIDE}.` : `这是新电脑，帮我从旧电脑的备份恢复。\n备份放在哪（Google Drive，或哪个文件夹）：\n\n照 ${GUIDE} 里的「从备份恢复」做。`);
function restore(kind) {
  const box = fold('怎么恢复'), whole = kind === 'timemachine';
  const hand = ask => ['交给猫窝', () => toShell({ catbox: 'draft', id: 'catbox', text: ask() })];
  const rows = [
    ['误删的对话', whole ? '在左栏底下的「归档」里，30 天内能直接恢复；过了 30 天，从整机备份里找' : '在左栏底下的「归档」里，30 天内能直接恢复；过了 30 天，备份里有的也能在那里取回', ['打开归档', () => toShell({ catbox: 'popup', title: T('归档'), url: '/raw/catbox/tabs/trash/index.html' })]],
    ['误删、改坏的文件', whole ? '从整机备份里找回' : kind === 'none' ? '还没选备份位置，没备份过的取不回来' : '告诉猫窝是哪个文件、大概什么时候还是好的，它从快照里取', whole || kind === 'none' ? null : hand(askFile)],
    ['换了电脑', whole ? '用整机备份把 CatBox 文件夹放回新电脑' : '新电脑上先装好猫窝，别急着选备份位置，在那台的这里点「交给猫窝」', whole ? null : hand(askMove), whole ? '' : GUIDE],
    ...(whole ? [] : [['不在备份里的', '无痕对话和视频找不回来；钥匙和登录态不备，换了电脑要重新登录、授权']]),
  ];
  for (const [title, text, act, link] of rows) {
    const r = el('div', 'bk-how'), acts = el('div', 'bk-how-acts');
    r.append(el('b', '', title), el('p', '', text));
    if (act) { const b = el('button', 'pickbtn', act[0]); b.type = 'button'; b.onclick = act[1]; acts.append(b); }
    if (link) { const a = el('a', '', '安装说明'); a.href = link; a.target = '_blank'; a.rel = 'noopener'; acts.append(a); }
    if (acts.childElementCount) r.append(acts);
    box.append(r);
  }
  return box;
}

// 本地个人数据一组：rows = [{ name, size, meta, user, parts: [{ name, size, user }] }]
const opened = new Set();
function group(title, rows) {
  const g = el('section', 'bk-group gen-group'), h = el('h3', '', title);
  h.append(el('span', '', size(rows.reduce((a, r) => a + r.size, 0))));
  g.append(h);
  const max = Math.max(...rows.map(r => r.size), 1);
  // 先列最大的几个，别的收在「其余 N 项」里；点开了重画也照旧开着
  const TOP = 5, all = rows.sort((a, b) => b.size - a.size), fold = all.length > TOP + 1;
  const more = el('div'); more.hidden = fold && !opened.has(title);
  for (const [at, r] of all.entries()) {
    const parts = r.parts || [];
    const item = el(parts.length ? 'details' : 'div', 'bk-item'), sum = el(parts.length ? 'summary' : 'div', 'bk-sum');
    const label = el('span', 'bk-label', r.name); if (r.user) noTr(label);
    const bar = el('div', 'bk-bar'), fill = el('i'); fill.style.width = `${(r.size / max) * 100}%`; bar.append(fill);
    const right = el('span', 'bk-size', r.self ? '自备份' : size(r.size));
    if (r.meta) right.append(el('small', '', r.meta));
    sum.append(label, bar, right);
    item.append(sum);
    if (parts.length) {
      const list = el('div', 'bk-files');
      for (const p of parts) { const row = el('div'); row.append(p.user ? noTr(el('span', '', p.name)) : el('span', '', p.name), el('span', '', size(p.size))); list.append(row); }
      item.append(list);
    }
    (fold && at >= TOP ? more : g).append(item);
  }
  if (fold) {
    const b = el('button', 'bk-more'); b.type = 'button';
    const say = () => { b.textContent = T(more.hidden ? `其余 ${all.length - TOP} 项` : '收起'); b.setAttribute('aria-expanded', String(!more.hidden)); };
    b.onclick = () => { more.hidden = !more.hidden; if (more.hidden) opened.delete(title); else opened.add(title); say(); };
    say(); g.append(more, b);
  }
  return g;
}

// 立刻备份：点下去马上换成「正在备份…」，之后照服务说的（running）显示，刷新了也认得
let sending = false, sendErr = '', shown = null;
async function backupNow() {
  if (sending) return;
  sending = true; sendErr = ''; $('bk-head').replaceChildren(topOf(shown));
  try { await post('/api/dev/backup-now'); } catch (e) { sendErr = e.message; sending = false; }
  await drawData(); sending = false;
  if (!shown?.running || sendErr) $('bk-head').replaceChildren(topOf(shown));
}
function head(b) {
  const box = el('div', 'bk-where');
  const kind = b?.target?.kind || 'none';
  const remote = kind === 'drive' || kind === 'folder', first = !b?.made, running = !!b?.running || sending;   // first：往这个地方一张都没拍成过
  const ok = kind === 'timemachine' || (b?.target?.configured && !first && b?.runs?.backup?.ok !== false && !b?.runs?.backup?.warnings?.length);
  const line = el('div', 'bk-where-main');
  const where = kind === 'drive' ? 'Google Drive · CatBox/snapshots/' : kind === 'folder' ? `${b.target.folder}/catbox-snapshots/` : '';
  line.append(el('i', `bk-dot ${ok ? 'on' : first && remote && b.target.configured && (running || b.runs?.backup?.ok !== false) ? 'wait' : 'warn'}`), where ? noTr(el('b', '', where)) : el('b', '', kind === 'timemachine' ? 'Time Machine 等整机备份' : '还没选备份存到哪'));
  box.append(line);
  if (remote) {
    const runs = el('div', 'bk-runs');
    for (const [k, label] of [['backup', '上次快照'], ['prune', '上次清理'], ['drill', '上次恢复演练']]) {
      if (k === 'backup' && first) { const cell = el('span', 'bk-first'); cell.append(el('small', '', label), el('span', '', running ? '正在拍第一张' : '还没拍成过')); runs.append(cell); continue; }
      const r = b.runs?.[k], cell = el('span', r && !r.ok ? 'bad' : '');
      cell.append(el('small', '', label), noTr(el('span', '', r?.at ? when(r.at) : '—')));
      if (r && !r.ok) { cell.title = r.error || ''; cell.append(el('small', 'bad', r.stale ? '很久没拍' : '失败')); }
      runs.append(cell);
    }
    box.append(runs);
    const why = sendErr || (!running && b.runs?.backup && !b.runs.backup.ok && b.runs.backup.error);
    if (why) box.append(el('p', 'bk-err', why));
    const missed = (b.runs?.backup?.ok && b.runs.backup.warnings) || [];
    if (missed.length) { const p = el('p', 'bk-err', `上次快照有 ${missed.length} 项没备好，别的都备了`); box.append(p, ...missed.slice(0, 10).map(w => noTr(el('p', 'bk-err', w)))); }
    if (kind === 'drive' && b.target.configured === false) box.append(el('p', 'bk-err', 'Google Drive 还没授权，快照拍不成：去「连接」里授权'));
    const go = el('button', 'pickbtn bk-now', running ? '正在备份…' : '立刻备份'); go.type = 'button'; go.disabled = running;
    if (running) go.setAttribute('aria-busy', 'true');
    go.onclick = backupNow;
    box.append(go);
  } else if (kind === 'none') {
    const go = el('button', 'bk-go', '去「连接 › 备份与仓库」选一个'); go.type = 'button';
    go.onclick = () => window.postMessage({ catbox: 'settings-tab', tab: 'conn', at: 'sec-backup' }, location.origin);
    box.append(go);
  }
  return box;
}

// 存在哪 + 最近几次跑得怎样 + 重算
function topOf(b) {
  const top = head(b);
  if (['drive', 'folder'].includes(b?.target?.kind)) {
    const re = el('button', 'pickbtn bk-refresh', refreshing ? '正在重算…' : '重算'); re.type = 'button'; re.disabled = refreshing;
    re.onclick = async () => {
      refreshing = true; re.disabled = true; re.textContent = T('正在重算…');
      try { await post('/api/dev/backup-stats'); } catch (e) { alert(T(e.message)); }
      refreshing = false; void drawData();
    };
    top.querySelector('.bk-where-main').append(re);
  }
  return top;
}

let drawing = null, again = false, refreshing = false;
// 正在画时又叫的：画完再画一遍；等它的人等到最后一遍
export function drawData() {
  if (drawing) { again = true; return drawing; }
  if (!$('bk-groups').childElementCount) waitOn($('bk-groups'));
  return (drawing = (async () => {
    try { do { again = false; await drawDataOnce(); } while (again); } finally { drawing = null; waitOff($('bk-groups')); }
  })());
}
async function drawDataOnce() {
    const [b, d] = await Promise.all([
      fetch('/api/dev/backup-stats').then(r => (r.ok ? r.json() : null)).catch(() => null),
      fetch('/api/dev/backup-local').then(r => (r.ok ? r.json() : null)).catch(() => null),
    ]);
    // 没读到：画过的留着，头一次就说没连上，不当成「还没选」
    if (!b) {
      if (!$('bk-head').querySelector('.bk-where')) {
        const again = el('button', 'pickbtn', '重试'), box = el('div', 'empty load-fail');
        again.type = 'button'; again.onclick = () => { $('bk-head').replaceChildren(el('div', 'cb-loading')); void drawData(); };
        box.append(el('span', '', '没连上'), ' ', again);
        $('bk-head').replaceChildren(box);
      }
      return;
    }
    const st = b?.stats, snaps = st?.snapshots || [];
    const kind = b?.target?.kind || 'none', remote = kind === 'drive' || kind === 'folder';
    shown = b; if (b.running) sendErr = '';
    $('bk-head').replaceChildren(topOf(b));

    // 四格概况
    const localPts = snaps.filter(s => s.bytes != null).map(s => ({ t: s.time, v: s.bytes }));
    const cloudPts = (st?.history || []).map(h => ({ t: h.at, v: h.size }));
    const personal = d && !d.error ? [...(d.platform || []), ...(d.archive || []), ...(d.chats || [])].reduce((a, x) => a + (x.size || 0), 0) : null;
    const gc = growth(cloudPts), gl = growth(localPts), g = gc || gl;
    const repoLabel = kind === 'folder' ? '备份占用' : '云端占用';
    const tiles = [];
    if (st) {
      tiles.push(stat(repoLabel, size(st.repo.size), st.repo.raw ? `压缩前 ${size(st.repo.raw)}` : ''));
      tiles.push(stat('本地要备份', localPts.length ? size(localPts.at(-1).v) : '—', personal != null ? `其中个人数据 ${size(personal)}` : ''));
      tiles.push(stat(gc ? `${kind === 'folder' ? '备份' : '云端'}近 ${gc.span} 天` : gl ? `本地近 ${gl.span} 天` : '增长', g ? signed(g.delta) : '积累中', g ? `约 ${signed(g.perDay)} / 天` : '多拍几张才算得出'));
      tiles.push(stat('快照', String(st.repo.count), snaps.length ? `最早 ${day(snaps[0].time)}` : ''));
    } else {
      tiles.push(stat('本地个人数据', personal != null ? size(personal) : '—'));
      tiles.push(stat(repoLabel, '—', remote ? '拍完下一张就有，或点「重算」' : ''));
    }
    $('bk-stats').replaceChildren(...tiles);

    // 占用随时间
    const trend = $('bk-trend');
    if (localPts.length + cloudPts.length >= 2) {
      const h = el('div', 'bk-chart-head');
      h.append(el('h2', '', '占用随时间'));
      const legend = el('div', 'bk-legend');
      for (const [cls, name] of [['local', '本地要备份'], ['cloud', repoLabel]]) { const i = el('span'); i.append(el('i', cls), el('span', '', name)); legend.append(i); }
      h.append(legend);
      trend.replaceChildren(h, lineChart([{ name: '本地要备份', cls: 'local', points: localPts }, { name: repoLabel, cls: 'cloud', points: cloudPts }]));
      trend.hidden = false;
    } else trend.hidden = true;

    // 每张快照新传多少
    const adds = $('bk-adds'), addPts = snaps.filter(s => s.added != null).map(s => ({ t: s.time, v: s.added }));
    if (addPts.length >= 2) {
      const h = el('div', 'bk-chart-head');
      const recent = addPts.filter(p => Date.now() - +new Date(p.t) <= 2 * DAY).reduce((a, p) => a + p.v, 0);
      h.append(el('h2', '', '每张快照新传了多少'), el('span', 'bk-chart-note', `两天内共 +${size(recent)}`));
      adds.replaceChildren(h, barChart(addPts));
      adds.hidden = false;
    } else adds.hidden = true;

    const sl = $('bk-snaps');
    if (snaps.length) { sl.replaceChildren(snapList(snaps)); sl.hidden = false; } else sl.hidden = true;
    $('bk-scope').replaceChildren(scope());
    $('bk-restore').replaceChildren(restore(kind));

    // 本地个人数据各多大
    if (!d || d.error) { $('bk-groups').replaceChildren(el('div', 'bk-empty', '暂时算不出来')); return; }
    const plat = d.platform || [], arch = d.archive || [], proj = d.chats || [];
    const groups = [group('平台数据', plat.map(x => ({ ...x })))];
    if (arch.length) groups.push(group('聊天记录', arch.map(a => ({ name: a.name, user: !a.root, size: a.size, meta: `${a.months} 个月的记录` }))));
    if (proj.length) groups.push(group('对话里的文件', proj.map(p => ({ name: p.name, user: true, size: p.size, self: p.self, parts: (p.parts || []).map(x => ({ name: x.path, size: x.size, user: true })) }))));
    $('bk-groups').replaceChildren(...groups);
}
