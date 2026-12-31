// 「存储」页：读 /api/inventory 画出来，最上面磁盘还剩多少，下面平台、各项目一段一段（工具、模型、文件、缓存都在里面）。
// 总数和环形图只算 CatBox 的（sections）；电脑上别处装的（others）另起一大段列在后面。
// 扫描完成或清理缓存后经 /api/events（SSE）原地热更新，不做轮询；标了 cache 的有「删」：挪进废纸篓
import { queued } from '../../web/queued.js';
const $ = id => document.getElementById(id);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const size = b => (!b ? '—' : b < 1048576 ? `${Math.max(1, Math.round(b / 1024))} KB` : b < 1073741824 ? `${(b / 1048576).toFixed(b < 104857600 ? 1 : 0)} MB` : `${(b / 1073741824).toFixed(1)} GB`);
const errOf = (r, j, fb = '没连上，稍后再试') => (window.catboxErr ? window.catboxErr(r.status, j?.error, j?.error ? '没成功，稍后再试' : fb) : (j?.error || fb));
const post = (u, body) => fetch(u, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' }, body: JSON.stringify(body || {}) }).catch(e => { throw e instanceof TypeError ? new Error('没连上，稍后再试') : e; }).then(async r => { const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(errOf(r, j, '没连上，稍后再试')); return j; });
new BroadcastChannel('catbox-theme').onmessage = () => { $('theme').href = `/theme.css?t=${Date.now()}`; };
const id = new URLSearchParams(location.search).get('id') || '';
const apiUrl = id ? `/api/inventory?id=${encodeURIComponent(id)}` : '/api/inventory';
let loaded = false;
// 分组名「模型」在英文里是复数标题，跟别处的「模型（Model）」不是一个意思，词典里只能有一个，这里单独换
const kind = n => (n === '模型' && (window.catboxLang || document.documentElement.lang) === 'en' ? 'Models' : n);
// inventory、chats 事件会挤在一起：排队画
const load = queued(loadOnce);
async function loadOnce() {
  const j = await fetch(apiUrl).then(r => (r.ok ? r.json() : null)).catch(() => null);
  if (!j) {
    if (!loaded) $('body').replaceChildren(el('p', 'wait', '没连上，稍后再试'));
    return;
  }
  loaded = true;
  draw(j);
}
// 大的排前面，超过 5 块的并成「其余」；颜色按排好的位置依次取，不循环
function fold(list) {
  const sorted = list.filter(x => x.bytes > 0).sort((a, b) => b.bytes - a.bytes);
  const top = sorted.slice(0, sorted.length > 6 ? 5 : 6), rest = sorted.slice(top.length).reduce((t, x) => t + x.bytes, 0);
  const out = top.map((x, i) => ({ ...x, cls: `s${i + 1}` }));
  if (rest) out.push({ label: '其余', bytes: rest, cls: 'rest' });
  return out;
}
// 一个环形图：中间写总数，下面图例写每块多大、占几成；悬停一块看它是什么
function pie(title, center, slices) {
  const NS = 'http://www.w3.org/2000/svg', sum = slices.reduce((t, x) => t + x.bytes, 0) || 1;
  const fig = el('figure', 'pie');
  const svg = document.createElementNS(NS, 'svg'); svg.setAttribute('viewBox', '0 0 100 100'); svg.setAttribute('role', 'img');
  // 读屏文字和悬停提示是拼出来的、翻译认不出：拼之前各段自己换（对话名不换）
  const T = s => (window.catboxT ? window.catboxT(s) : s), en = (window.catboxLang || document.documentElement.lang) === 'en';
  const name = x => (x.noTrans ? x.label : T(x.label));
  svg.setAttribute('aria-label', `${T(title)}${en ? ': ' : '：'}${slices.map(x => `${name(x)} ${size(x.bytes)}`).join(en ? ', ' : '，')}`);
  svg.setAttribute('translate', 'no');
  let at = 0;
  for (const x of slices) {
    const share = (x.bytes / sum) * 100, gap = slices.length > 1 ? Math.min(0.8, share / 3) : 0;
    const c = document.createElementNS(NS, 'circle');
    c.setAttribute('cx', 50); c.setAttribute('cy', 50); c.setAttribute('r', 40); c.setAttribute('pathLength', 100);
    c.setAttribute('class', `slice ${x.cls}`);
    c.setAttribute('stroke-dasharray', `${Math.max(0, share - gap)} ${100 - Math.max(0, share - gap)}`);
    c.setAttribute('stroke-dashoffset', String(25 - at));
    const t = document.createElementNS(NS, 'title'); t.textContent = en ? `${name(x)} ${size(x.bytes)} (${Math.round(share)}%)` : `${x.label} ${size(x.bytes)}（${Math.round(share)}%）`; c.append(t);
    svg.append(c);
    at += share;
  }
  const mid = el('div', 'mid'); mid.append(el('b', '', center)); mid.lastChild.translate = false; mid.append(el('span', '', title));
  const ring = el('div', 'ringbox'); ring.append(svg, mid);
  const leg = el('ul', 'pleg');
  for (const x of slices) {
    const li = el('li'); li.title = x.label; const l = el('span', 'name', x.label); if (x.noTrans) l.translate = false;
    const v = el('span', 'v', `${size(x.bytes)} · ${Math.round((x.bytes / sum) * 100)}%`); v.translate = false;
    li.append(el('b', x.cls), l, v); leg.append(li);
  }
  fig.append(ring, leg);
  return fig;
}
function draw(j) {
  const parts = j.sections || [], others = j.others || [], total = parts.reduce((t, p) => t + (p.size || 0), 0);
  const head = $('head'); head.textContent = '';
  if (j.disk?.total) {
    const used = Math.max(0, j.disk.total - j.disk.free);
    const ownBytes = Math.min(used, total);
    const otherBytes = Math.max(0, used - ownBytes);
        const ownLabel = (!id || id === 'catbox') ? '猫窝' : (parts[0]?.owner || '本对话');
    head.append(el('p', 'big', `还剩 ${size(j.disk.free)}`), el('p', 'sub', `共 ${size(j.disk.total)}，用了 ${size(used)}；${!id || id === 'catbox' ? 'CatBox ' : '下面这些'}占 ${size(total)}`));
    const own = { label: ownLabel, bytes: ownBytes, cls: 'own', noTrans: !!(id && id !== 'catbox') };
    const pies = el('div', 'pies');
    pies.append(pie('磁盘', size(j.disk.total), [own, { label: '其他已用', bytes: otherBytes, cls: 'other' }, { label: '可用', bytes: j.disk.free, cls: 'free' }]));
    // 各对话各占多少；同名的分组合在一起看各种类占多少（只有一段、一种的不画）
    const byChat = parts.map(p => ({ label: p.owner, bytes: p.size || 0, noTrans: p.owner !== '猫窝' && p.owner !== 'CatBox' }));
    if (byChat.length > 1) pies.append(pie('按对话', size(total), fold(byChat)));
    const kinds = new Map();
    for (const p of parts) for (const g of p.groups) kinds.set(kind(g.name), (kinds.get(kind(g.name)) || 0) + (g.size || 0));
    if (kinds.size > 1) pies.append(pie('按种类', size(total), fold([...kinds].map(([label, bytes]) => ({ label, bytes })))));
    head.append(pies);
  }
  const again = $('again'); again.disabled = !!j.scanning; scanning(again, !!j.scanning);
  const box = $('body'); box.textContent = '';
  if (!parts.length && !others.length) { box.append(j.scanning ? el('div', 'cb-loading cb-page') : el('p', 'wait', j.failed ? '没数成，点「重新数」再试' : '还没有占空间的文件')); return; }
  // 有别处装的才分两大段
  const part = (title, bytes) => { const h = el('h2', 'part'); h.append(el('span', '', title), el('small', '', size(bytes))); box.append(h); };
  if (others.length && parts.length) part('CatBox', total);
  for (const p of parts) {
    const h = el('h2', 'owner');
    const ownSpan = el('span', '', p.owner);
    if (p.owner !== '猫窝' && p.owner !== 'CatBox') ownSpan.translate = false;
    h.append(ownSpan, el('small', '', size(p.size)));
    box.append(h, ...p.groups.map(groupBox));
  }
  if (others.length) {
    part('其他软件和缓存', others.reduce((t, g) => t + (g.size || 0), 0));
    box.append(...others.map(groupBox));
  }
}
function groupBox(g) {
  const grp = el('section', 'group'), gn = el('div', 'gname', kind(g.name)); gn.append(el('small', '', size(g.size))); grp.append(gn);
  for (const i of g.items) {
    const row = el('div', 'row'), what = el('div', 'what');
    what.title = i.path;
    const bName = el('b', '', i.name); if (!i.cache && g.name !== '平台') bName.translate = false;
    // 用途：平台自己写的有英文就换；路径、各工具目录里自己写的说明照原样
    what.append(bName); if (i.use) what.append(Object.assign(el('span', 'use', i.use), { translate: !!window.catboxT && !/[\u4e00-\u9fff]/.test(window.catboxT(i.use)) }));
    row.append(what, i.keep ? el('span', 'keep', i.keep) : el('span'), el('span', 'size', size(i.size)));
    if (i.cache) {
      const b = el('button', 'drop', '删除'); b.type = 'button'; b.setAttribute('aria-label', `把「${i.name}」挪进废纸篓`);
      b.onclick = async () => { if (!b.classList.contains('sure')) { b.classList.add('sure'); b.textContent = window.catboxT ? window.catboxT('确认') : '确认'; setTimeout(() => { if (b.isConnected) { b.classList.remove('sure'); b.textContent = window.catboxT ? window.catboxT('删除') : '删除'; } }, 4000); return; } b.disabled = true; b.setAttribute('aria-busy', 'true'); try { await post('/api/inventory/trash', { path: i.path }); await load(); } catch (e) { alert(e.message); b.disabled = false; b.removeAttribute('aria-busy'); } };
      row.append(b);
    } else row.append(el('span'));
    grp.append(row);
  }
  return grp;
}
// 正在数：按钮自己转圈，数完停
function scanning(b, on) {
  b.textContent = '重新数';
  if (on) b.setAttribute('aria-busy', 'true'); else b.removeAttribute('aria-busy');
}
// 没起起来（连不上、服务在重启）：按钮回到「重新数」并说一声，不一直卡在转圈
$('again').onclick = async () => {
  const b = $('again'); b.disabled = true; scanning(b, true);
  try { await post('/api/inventory/scan'); } catch (e) { b.disabled = false; scanning(b, false); const t = e instanceof SyntaxError || !e?.message || /^\d+$/.test(e.message) ? '没连上，稍后再试' : e.message; alert(window.catboxT ? window.catboxT(t) : t); }
};
if (window.parent !== window && 'BroadcastChannel' in window) {
  new BroadcastChannel('catbox-events').onmessage = e => { if (e.data?.topic === 'inventory' || e.data?.topic === 'chats') void load(); };
} else if (typeof EventSource !== 'undefined') {
  const es = new EventSource('/api/events');
  es.addEventListener('inventory', () => { void load(); });
}
load();
