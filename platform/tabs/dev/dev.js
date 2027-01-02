// 「开发」页面：代码、进行中（在干活的对话、Agent 和临时进程）、数据库、日志、依赖（工具 + 技能）；view=todo 时是「系统 › 待办」（要用户处理的），从上到下：待议（停下来等回答的对话、要拍板的；没有就不显示）、待办（挂着待办却停了的对话排在前面，等别人处理、已完成收在下面）；view=run 时是「系统 › 任务」：定时（sched.js）。
import { mountSched } from './sched.js';
import { createDeps } from './deps.js';
import { parseTriage } from './triage.js';
import { pushSummary, commitsSinceLabel, commitsSincePushLabel, isManualTier, issuesFoundLabel, summaryLine, tierBarMark, tierResultLabel } from './summary.js';
const $ = id => document.getElementById(id);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const errOf = (r, j, fb = '没连上，稍后再试') => (window.catboxErr ? window.catboxErr(r.status, j?.error, j?.error ? '没成功，稍后再试' : fb) : (j?.error || fb));
const post = (u, data = {}) => fetch(u, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' }, body: JSON.stringify(data) }).catch(e => { throw e instanceof TypeError ? new Error('没连上，稍后再试') : e; }).then(async r => { const j = await r.json().catch(() => null); return r.ok ? j : { ...(j && typeof j === 'object' ? j : {}), ok: false, error: errOf(r, j, '没连上，稍后再试') }; });
const postOk = async (u, data = {}) => { const x = await post(u, data); if (x?.error) throw new Error(x.error); return x; };
// 待办的勾选、删除、清掉已完成：没成（连不上、服务在重启）要说一声，不是点了没反应
const todoPost = body => post('/api/dev/todos', body).then(j => { if (j?.error) throw new Error(j.error); return j; }).catch(e => { const m = e instanceof SyntaxError || !e?.message ? '没连上，稍后再试' : e.message; alert(window.catboxT ? window.catboxT(m) : m); void load(); return null; });
// 这个对话还在不在（归档、移动后旧编号就没了）；对话清单还没取到时当它在
const chatExists = cid => !lastData?.chats?.length || lastData.chats.some(c => c.id === cid);
async function runBusy(btn, busyLabel, fn) {
  if (btn.disabled) return;
  const was = btn.textContent;
  btn.disabled = true;
  btn.setAttribute('aria-busy', 'true');
  if (busyLabel) btn.textContent = T0(busyLabel);
  try { return await fn(); }
  finally {
    btn.disabled = false;
    btn.removeAttribute('aria-busy');
    if (busyLabel) btn.textContent = was;
  }
}
new BroadcastChannel('catbox-theme').onmessage = () => { $('theme').href = `/theme.css?t=${Date.now()}`; };

const msText = ms => (ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(2)} s`);
const pctText = v => (Number.isFinite(v) ? `${v.toFixed(1)}%` : '—');
const ago = t => {
  if (!t) return '';
  const s = Math.max(0, Math.round((Date.now() - t) / 1000));
  if (s < 60) return `${s} 秒前`;
  if (s < 3600) return `${Math.floor(s / 60)} 分钟前`;
  if (s < 86400) return `${Math.floor(s / 3600)} 小时前`;
  return `${Math.floor(s / 86400)} 天前`;
};
// 页面开着不动，「几秒前」也要跟着走：写着它的那格记下时间，隔一会儿重算
const agoEl = t => { const e = el('span', 'mute', ago(t)); e.dataset.ago = t; return e; };
setInterval(() => { if (!document.hidden) for (const e of document.querySelectorAll('[data-ago]')) { const s = ago(Number(e.dataset.ago)); if (e.dataset.said !== s) e.textContent = e.dataset.said = s; } }, 20000);

const params = new URLSearchParams(location.search);
const scopeId = params.get('id') || 'catbox';
const reportDevError = (source, error, detail = '') => {
  void fetch('/api/dev/logs/report', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' }, body: JSON.stringify({ id: scopeId, source, message: String(error?.message || error || '开发页面发生错误').slice(0, 1200), detail: String(error?.stack || detail || '').slice(0, 3000) }) }).catch(() => {});
};
window.addEventListener('error', e => reportDevError('开发页面脚本', e.error || e.message, `${e.filename || ''}:${e.lineno || 0}:${e.colno || 0}`));
window.addEventListener('unhandledrejection', e => reportDevError('开发页面异步脚本', e.reason));
const isPlatform = scopeId === 'catbox';
const isIncognito = params.get('hidden') === '1';
// 「系统 › 待办」（view=todo）、「系统 › 任务」（view=run）各自单独一页；「开发」里放代码、进行中（在干活的对话、Agent、临时进程）、资源（独享的设备谁占着谁在等、共用的服务）、数据库、日志、依赖。
// 旧地址 view=procs 打开「开发」停在「进行中」；待办页那行「进行中 N」点过来的也停在它（见 GO_KEY）
const view = ['todo', 'run'].includes(params.get('view')) ? params.get('view') : '';
const single = !!view;
const allowedTabs = view ? [view] : ['tests', 'procs', 'res', 'dbs', 'logs', 'deps'];
const tabKey = isPlatform ? 'catbox-dev-tab' : `catbox-proj-dev-tab:${scopeId}`;
if (isIncognito) { try { localStorage.removeItem(tabKey); } catch { /* 忽略 */ } }

// 别的页叫这一页打开哪个子页：{ id, tab }，用过就删；这一页开着时经 storage 事件当场切
const GO_KEY = 'catbox-dev-go';
const takeGo = () => { try { const go = JSON.parse(sessionStorage.getItem(GO_KEY) || 'null'); if (single || go?.id !== scopeId || !allowedTabs.includes(go.tab)) return ''; sessionStorage.removeItem(GO_KEY); return go.tab; } catch { return ''; } };
const hashTab = params.get('view') === 'procs' ? 'procs' : takeGo() || location.hash.slice(1);
let activeTab = view || (allowedTabs.includes(hashTab) ? hashTab : (isIncognito ? 'tests' : (() => { try { return localStorage.getItem(tabKey) || 'tests'; } catch { return 'tests'; } })()));
if (!allowedTabs.includes(activeTab)) activeTab = allowedTabs[0];
// 切走了就不往 body 里画（读得慢时别盖掉别的子页）
const deps = createDeps({ scopeId, container: () => (activeTab === 'deps' ? $('body') : null) });
// body 里现在画的是哪个子页：切到要从接口读数据的子页时，先换成转圈，不留着上一个子页的内容；同一子页重画时不闪
let bodyTab = '';
function waitBody(tab) {
  if (bodyTab === tab) return;
  bodyTab = tab;
  $('body').replaceChildren(el('div', 'cb-loading cb-page'));
}
// 读不到（连不上、服务在重启）：说没连上、能重试，不画成「没有」
function offline(retry) {
  const box = el('div', 'empty offline');
  const again = el('button', 'btn sm', '重试'); again.type = 'button';
  again.onclick = () => { box.replaceWith(el('div', 'cb-loading cb-page')); retry(); };
  box.append(el('span', '', '没连上，稍后再试'), ' ', again);
  return box;
}
// 页签放不下时哪边还有没露出来的，哪边就挂上渐隐提示（data-fade="left|right|both"）
function syncSubtabFade() {
  const bar = $('subtabs');
  if (!bar || bar.hidden) { bar?.removeAttribute('data-fade'); return; }
  const max = bar.scrollWidth - bar.clientWidth;
  const left = bar.scrollLeft > 1;
  const right = max - bar.scrollLeft > 1;
  const fade = left && right ? 'both' : left ? 'left' : right ? 'right' : '';
  if (fade) bar.dataset.fade = fade;
  else bar.removeAttribute('data-fade');
}
$('subtabs').addEventListener('scroll', syncSubtabFade, { passive: true });
if (typeof ResizeObserver !== 'undefined') new ResizeObserver(syncSubtabFade).observe($('subtabs'));
if (typeof MutationObserver !== 'undefined') {
  new MutationObserver(syncSubtabFade).observe($('subtabs'), { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['hidden'] });
}
// 页签显示哪几个、选中哪个：一开始就定下来，不等数据
let lastSyncedTab = '';
function syncTabs() {
  $("subtabs").hidden = single;
  let activeBtn = null;
  for (const b of $('subtabs').querySelectorAll('button[data-tab]')) {
    b.hidden = !allowedTabs.includes(b.dataset.tab);
    const on = b.dataset.tab === activeTab;
    b.setAttribute('aria-selected', String(on));
    if (on && !b.hidden) activeBtn = b;
  }
  if (!single && activeBtn && lastSyncedTab !== activeTab) {
    lastSyncedTab = activeTab;
    activeBtn.scrollIntoView?.({ inline: 'nearest', block: 'nearest' });
  }
  syncSubtabFade();
}
let lastData = null;
const selectedIds = new Set();
// 这一页里刚删的待办：列表上面留一窄行「已删除 xxx · 撤销」（服务端留一天）
const goneTodos = new Map();
// 待议行内小讨论的未发送草稿、正在思考集合、乐观展示消息、行内报错（SSE 局部重画时保留）
const triageDrafts = new Map();
const appending = new Set();   // 正在追加指示的待办
const triageBusy = new Set();
const triagePending = new Map();
const triageErr = new Map();
const openLogs = new Set();
let logLevel = 'all';
let runErr = '';
let runningDispatch = '';
let pushing = false;
let pushErr = null;

// 看大图：弹窗一律交给外壳，盖在整个 App 上
function showLightbox(src) {
  const u = new URL(src, location.href), url = u.pathname + u.search;
  if (window.parent && window.parent !== window) window.parent.postMessage({ catbox: 'popup', title: T0('图片'), url }, '*');
  else window.open(url, '_blank');
}

function card(title, value, sub, tone = '') {
  const c = el('div', `card ${tone}`);
  c.append(el('div', 'k', title), el('div', 'v', value), el('div', 'sub', sub));
  return c;
}

// 耗时写成 45s、3m 20s、1h 5m（不带中文单位，英文界面不用翻）
const durText = ms => {
  const s = Math.round((ms || 0) / 1000);
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${s % 60}s`;
  return `${Math.floor(s / 3600)}h ${Math.round((s % 3600) / 60)}m`;
};
const pad2 = n => String(n).padStart(2, '0');
const whenText = t => { const d = new Date(t); return `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`; };

const T0 = s => (window.catboxT ? window.catboxT(s) : s);
// 测试四类一框四排（模板两排）：每排左边是档名、命令和测的是不是现在这份代码，右边一根柱子一次（最右边是最近一次，高矮是耗时）；
// 点柱子在外壳弹窗里看这一次的详情（没过的、找到的问题、各步）
const openRun = (t, r) => {
  const url = `/raw/catbox/tabs/dev/run.html?tier=${encodeURIComponent(t.id)}&at=${encodeURIComponent(r.at)}${isPlatform ? '' : `&id=${encodeURIComponent(scopeId)}`}`;
  const title = `${window.catboxT ? window.catboxT(t.name) : t.name} · ${whenText(r.at)}`;
  if (window.parent && window.parent !== window) window.parent.postMessage({ catbox: 'popup', title, url }, '*');
  else window.open(url, '_blank');
};
// 点档名在外壳弹窗里看这一档测些什么（包含哪些测试和检查）
const openTier = t => {
  const url = `/raw/catbox/tabs/dev/tier.html?tier=${encodeURIComponent(t.id)}${isPlatform ? '' : `&id=${encodeURIComponent(scopeId)}`}`;
  const T = s => (window.catboxT ? window.catboxT(s) : s);
  const title = `${T(t.name)} · ${T('测些什么')}`;
  if (window.parent && window.parent !== window) window.parent.postMessage({ catbox: 'popup', title, url }, '*');
  else window.open(url, '_blank');
};
// 点提交历史里的某一条，在外壳弹窗里看完整提交说明、改动文件与代码差异
const openCommit = c => {
  if (!c?.hash) return;
  const url = `/raw/catbox/tabs/dev/commit.html?hash=${encodeURIComponent(c.hash)}`;
  const T = s => (window.catboxT ? window.catboxT(s) : s);
  const title = `${T('提交详情')} · ${c.hash}`;
  if (window.parent && window.parent !== window) window.parent.postMessage({ catbox: 'popup', title, url }, '*');
  else window.open(url, '_blank');
};
const makeCommitRow = c => {
  const row = el('button', 'row commit-row');
  row.type = 'button';
  row.dataset.hash = c.hash || '';
  const name = el('div', 'name', c.message); name.translate = false; name.title = c.message;
  const stat = el('div', 'stat');
  if (c.unpushed) stat.append(el('span', 'tag', '未推送'));
  const hash = el('span', 'mono mute', c.hash); hash.translate = false;
  stat.append(hash, agoEl(c.at), el('span', 'commit-more', '›'));
  row.append(name, stat);
  row.onclick = () => openCommit(c);
  return row;
};
function openPushHistory() {
  const url = '/raw/catbox/tabs/dev/push-history.html';
  if (window.parent !== window) window.parent.postMessage({ catbox: 'popup', title: T0('推送历史'), url }, '*');
  else window.open(url, '_blank');
}

function drawTiers(tiers, { pushPending, pushOverview } = {}) {
  const g = el('section', 'group tiers');
  const title = el('div', 'gname');
  const titleLine = el('span', 'gname-left');
  titleLine.append(el('span', '', '测试'));
  if (pushOverview) titleLine.append(pushSummary(pushOverview));
  title.append(titleLine);
  g.append(title);
  for (const t of tiers) {
    const pushHistory = isPlatform && t.id === 'push';
    const manual = isManualTier(t.id);
    const manualStats = Object.hasOwn(t, 'commitsSinceTest');
    const pushStats = Object.hasOwn(t, 'commitsSincePush');
    const row = el('div', 'tier');
    row.dataset.tier = t.id;
    const head = el('div', 'tier-head');
    const name = el('button', 'tier-title');
    name.type = 'button';
    name.append(el('span', 'tier-name', t.name));
    if (pushHistory || manualStats || pushStats) name.title = t.command;
    else name.append(el('code', 'tier-cmd', t.command));
    name.append(el('span', 'tier-more', '›'));
    name.onclick = pushHistory ? openPushHistory : () => openTier(t);
    if (pushHistory || manualStats || pushStats) {
      const titleLine = el('div', 'tier-titleline');
      titleLine.append(name);
      const stats = manualStats ? commitsSinceLabel(t.commitsSinceTest) : pushStats ? commitsSincePushLabel(t.commitsSincePush) : Number.isInteger(pushPending) ? `${pushPending} 条待测提交` : '';
      if (stats) titleLine.append(el('span', 'mute tier-stat', stats));
      head.append(titleLine);
    } else head.append(name);
    const runs = t.runs || (t.last ? [t.last] : []);
    const openLive = t.live ? () => openRun(t, { at: t.live.at, running: true }) : null;
    if (t.live) {
      const badge = el('button', 'tag run live-btn', '正在跑');
      badge.type = 'button';
      badge.onclick = openLive;
      head.append(badge);
    } else if (t.last?.running) head.append(el('span', 'tag run', '正在跑'));
    else if (t.last && t.current && !pushHistory) head.append(el('span', 'tag ok', '测的就是它'));
    // 正在测什么：永远单行省略（悬停看全、点开弹窗看详细进度），不把测试卡片撑高
    if (t.live) {
      const now = el('div', 'tier-now clickable');
      now.setAttribute('role', 'button');
      now.tabIndex = 0;
      now.onclick = openLive;
      now.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openLive(); } };
      now.append(el('span', 'mute mono tier-at', `${whenText(t.live.at).slice(6)} ·`));
      // 用户定的停止条件（原话）：写在开始时间后面
      if (t.live.stopWhen) { now.append(el('span', 'mute tier-at', `${T0('停止条件')}：`)); const w = el('span', 'mute tier-at', `${t.live.stopWhen} ·`); w.translate = false; now.append(w); }
      const T = s => (window.catboxT ? window.catboxT(s) : s);
      const summary = (t.live.doing || []).map(d => T(d)).filter(Boolean).join(' · ');
      if (summary) {
        const n = el('span', 'tier-doing', summary);
        n.translate = false;
        now.title = summary;
        now.append(n);
      }
      head.append(now);
    }
    const last = t.last || runs[0];
    if (last && !last.running) {
      const sum = el('div', 'tier-last mute');
      sum.append(el('span', 'mono', `${whenText(last.at)} · ${durText(last.durationMs)}`));
      if (last.automated) sum.append(el('span', 'tag', '自动验收'));
      else if (manual) sum.append(el('span', 'tag', issuesFoundLabel(last.bugs)));
      else sum.append(el('span', `tag ${last.ok ? 'ok' : 'bad'}`, tierResultLabel(t.id, last)));
      head.append(sum);
    }
    row.append(head);
    if (!runs.length && !t.live) { row.append(el('div', 'empty tier-empty', '未跑过')); g.append(row); continue; }
    const shown = [...runs].reverse(), maxMs = Math.max(1, ...shown.map(r => r.durationMs || 0));
    const bars = el('div', 'bars');
    bars.style.setProperty('--n', String(Math.max(30, shown.length)));
    for (const r of shown) {
      const b = el('button', `bar${r.running ? ' running' : r.ok ? '' : ' bad'}`);
      b.type = 'button';
      b.style.height = `${Math.max(10, Math.round(((r.durationMs || 0) / maxMs) * 100))}%`;
      if (!r.running) paintBar(b, r, manual);
      const checked = T0(tierBarMark(t.id, r));
      const result = r.automated ? `${T0('自动验收')} · ${checked}` : manual ? T0(issuesFoundLabel(r.bugs)) : checked + (r.bugs ? ` · ${r.bugs} 个问题` : '');
      b.title = r.running
        ? `${whenText(r.at)} · ${T0('正在跑')}${manual && Number.isInteger(r.bugs) ? ` · ${result}` : ''}`
        : `${whenText(r.at)} · ${durText(r.durationMs)} · ${result}`;
      b.onclick = () => openRun(t, r);
      bars.append(b);
    }
    // 提交、推送正在跑的这次还没记进历次：最右边放一根闪着的按钮柱子，点开弹窗实时看正在测什么与已完成的各步
    if (t.live && !runs[0]?.running) {
      const b = el('button', 'bar running');
      b.type = 'button';
      b.style.height = '30%';
      const doing = (t.live.doing || []).join(' · ');
      b.title = `${whenText(t.live.at)} · ${window.catboxT ? window.catboxT('正在跑') : '正在跑'}${doing ? ` · ${doing}` : ''}`;
      b.onclick = openLive;
      bars.append(b);
    }
    row.append(bars);
    g.append(row);
  }
  return g;
}

// 柱子颜色（和额度条同一套色相）：自动测试（提交、推送）全过是绿，没过一个就黄，按没过的比例往红走（没过一成全红），
// 没跑完就出错的也红；优化、模拟同样按通过率，只是容忍多些
const HUE = { GREEN: 145, YELLOW: 90, RED: 25 };
const mixHue = (a, b, t) => Math.round(a + (b - a) * Math.max(0, Math.min(1, t)));
export function barHue(r, free = false) {
  // 都按通过率：全过是绿，没过一项就黄、按没过的比例往红走；提交、推送没过一成全红，优化、模拟（人工的，容忍多些）没过一半才全红
  const fail = Number(r.fail) || 0, all = fail + (Number(r.pass) || 0);
  if (!fail) return r.ok === false && !free ? HUE.RED : HUE.GREEN;
  return mixHue(HUE.YELLOW, HUE.RED, (fail / Math.max(1, all)) / (free ? 0.5 : 0.1));
}
const paintBar = (b, r, free) => b.style.setProperty('--c', `oklch(0.72 0.17 ${barHue(r, free)})`);

function drawTests(j) {
  const runs = j.tests?.runs || [], last = runs[0];
  const avgMs = runs.length ? Math.round(runs.slice(0, 10).reduce((s, r) => s + (r.durationMs || 0), 0) / Math.min(10, runs.length)) : 0;

  const cards = $('cards'); cards.textContent = '';
  const body = $('body'); body.textContent = '';
  if (!isPlatform && !j.tests?.configured && !j.tests?.tiers?.length) {
    cards.hidden = true;
    const g = el('section', 'group');
    g.append(el('div', 'empty', '暂未配置测试'));
    body.append(g);
    return;
  }

  if (isPlatform || j.tests?.tiers) {
    // 猫窝看四排（提交、推送、优化、模拟），配了测试的模板看自己的提交、推送两排，chat.json 点了名的再加那几档（如导出）：一框几排，点柱子看那一次的详情
    cards.hidden = true;
    body.append(drawTiers(j.tests?.tiers || [], j.tests));
    appendCommitsSection(body, j);
    return;
  }
  cards.append(
      card('无头单测', last ? `${last.pass}/${last.pass + last.fail}` : '未跑过', last ? ago(last.at) : (j.tests?.command || ''), last ? (last.ok ? 'ok' : 'bad') : ''),
      card('测试耗时', last ? msText(last.durationMs) : '—', runs.length ? `近 ${Math.min(10, runs.length)} 次均值 ${msText(avgMs)}` : '', last ? (last.durationMs <= 15000 ? 'ok' : 'warn') : ''),
  );

  // 耗时趋势
  const tg = el('section', 'group');
  const tHead = el('div', 'gname', '耗时趋势');
  if (last) tHead.append(el('small', '', `最近 ${runs.length} 次 · 本次 ${msText(last.durationMs)}`));
  tg.append(tHead);
  if (!runs.length) {
    tg.append(el('div', 'empty', '还没有测试记录'));
  } else {
    // 标题写最近几次就画几根，一根一根排满整行
    const shown = [...runs].reverse();
    const maxMs = Math.max(1, ...shown.map(r => r.durationMs || 0));
    const bars = el('div', 'bars');
    // 至少按 20 格排：次数少时一根不会撑满一整行
    bars.style.setProperty('--n', String(Math.max(20, shown.length)));
    for (const r of shown) {
      const b = el('div', `bar${r.ok ? '' : ' bad'}`);
      b.style.height = `${Math.max(10, Math.round((r.durationMs / maxMs) * 100))}%`;
      paintBar(b, r, false);
      const covNote = r.coverage ? ` · 覆盖 ${pctText(r.coverage.line)}` : '';
      b.title = `${new Date(r.at).toLocaleString('zh-CN')} · ${msText(r.durationMs)} · ${r.pass} 通过 / ${r.fail} 失败${covNote}`;
      bars.append(b);
    }
    tg.append(bars);
  }
  body.append(tg);
  appendCommitsSection(body, j);
}

function todoStatus(it) {
  return ['todo', 'waiting', 'doing', 'done'].includes(it?.status) ? it.status : (it?.done ? 'done' : 'todo');
}

const todoKey = it => `${it.owner || scopeId}:${it.id}`;

function renderThumbs(images, owner = scopeId) {
  if (!images?.length) return null;
  const wrap = el('div', 'todo-imgs');
  for (const p of images) {
    const img = el('img', 'todo-img');
    img.src = `/api/dev/todo-img?id=${encodeURIComponent(owner)}&p=${encodeURIComponent(p)}`;
    img.loading = 'lazy';
    img.onclick = e => { e.stopPropagation(); showLightbox(img.src); };
    wrap.append(img);
  }
  return wrap;
}

const dispRoot = s => (document.documentElement.lang === 'en' ? String(s || '').replace(/^猫窝(?=$| › )/, 'CatBox') : String(s || ''));
// 这一层所有待办放一个框里（本级自己的和各级子项目的一起，方便一起执行）；子项目的在前面标层级。各条的增删改、执行都按它自己所在的项目走
const whereOf = it => {
  const p = Array.isArray(it.ownerPath) ? it.ownerPath : [];
  if (!p.length) return null;
  const w = el('span', 'todo-where', dispRoot(p.join(' › '))); w.translate = false;
  return w;
};
let showHiddenChats = (() => { try { return JSON.parse(localStorage.getItem('catbox.showHidden')) !== false; } catch { return true; } })();
// 藏起无痕对话时，这一页各处都不列它们：编号从对话树取，取回来之前各子页等着，不先画出来再收
let hiddenIds = new Set(), hiddenReady = null;
function syncHidden() {
  if (showHiddenChats) { hiddenIds = new Set(); hiddenReady = null; return Promise.resolve(); }
  // 没取到就接着取：当成一段都没藏，就把藏着的露出来了
  const get = async (wait = 500) => {
    const t = await fetch('/api/tree').then(r => (r.ok ? r.json() : null)).catch(() => null);
    if (showHiddenChats) { hiddenIds = new Set(); return; }
    if (Array.isArray(t?.nodes)) { hiddenIds = new Set(t.nodes.filter(n => n.hidden).map(n => n.id)); return; }
    await new Promise(r => setTimeout(r, wait));
    return get(Math.min(5000, wait * 2));
  };
  hiddenReady = get();
  return hiddenReady;
}
const isHid = id => hiddenIds.has(id);
void syncHidden();
const targetOf = it => (it.target && chatExists(it.target) ? it.target : ownerOf(it));
const chatChoicesOf = () => (Array.isArray(lastData?.chats) ? lastData.chats.filter(c => showHiddenChats || !(c.hidden || isHid(c.id))) : []);
const chatLabelOf = (cid, it) => {
  const hit = chatChoicesOf().find(c => c.id === cid);
  if (hit) return hit.label || hit.name || hit.id;
  const p = Array.isArray(it?.ownerPath) && it.ownerPath.length ? it.ownerPath.join(' › ') : '';
  return p || it?.ownerName || (cid === 'catbox' ? '猫窝' : cid);
};
// 正点开着挑的那个下拉框（见 drawTodo 前面「先不重画」）
let picking = null;
// 每条待办可选在哪个对话里执行/思考：点开下拉列表切换，不触发行的勾选
const targetPicker = (it, disabled = false) => {
  const cur = targetOf(it);
  const isEn = document.documentElement.lang === 'en';
  const sel = el('select', 'todo-target');
  sel.setAttribute('aria-label', isEn ? 'Target chat' : '执行对话');
  sel.translate = false;
  sel.disabled = disabled;
  const choices = chatChoicesOf();
  const option = c => { const opt = el('option', '', dispRoot(c.label || c.name || c.id)); opt.value = c.id; if (c.id === cur) opt.selected = true; return opt; };
  const mine = choices.find(c => c.id === cur) || { id: cur, label: chatLabelOf(cur, it) };
  sel.append(option(mine));
  // 全部对话等要选时再填：对话、待办都多的时候，每行各建一遍要好几万个选项，勾一下就卡一秒
  let full = false;
  const fill = () => {
    picking = sel;
    if (full) return;
    full = true;
    const at = choices.findIndex(c => c.id === cur);
    sel.prepend(...choices.slice(0, Math.max(0, at)).map(option));
    sel.append(...choices.slice(at + 1).map(option));
  };
  sel.addEventListener('focus', fill);
  sel.addEventListener('pointerdown', fill);
  sel.addEventListener('blur', () => { if (picking === sel) { picking = null; redrawLater(); } });
  const stop = e => e.stopPropagation();
  sel.addEventListener('click', stop);
  sel.addEventListener('mousedown', stop);
  sel.addEventListener('pointerdown', stop);
  sel.onchange = async e => {
    e.stopPropagation();
    picking = null;
    sel.disabled = true;
    await todoPost({ id: ownerOf(it), action: 'target', itemId: it.id, target: sel.value });
    await refreshDevPartial('todos');
  };
  return sel;
};

const renderThread = (thread, { pendingText = '', thinking = null } = {}) => {
  const list = Array.isArray(thread) ? [...thread] : [];
  if (pendingText && !(list.length && list[list.length - 1].role === 'user' && list[list.length - 1].text === pendingText)) {
    list.push({ role: 'user', text: pendingText });
  }
  if (!list.length && !thinking) return null;
  const wrap = el('div', 'triage-thread');
  for (const m of list) {
    const row = el('div', `triage-msg ${m.role === 'ai' ? 'ai' : 'user'}`);
    row.append(el('span', 'triage-role', m.role === 'ai' ? '回应' : '我'));
    const tx = el('span', 'triage-mtxt', m.text); tx.translate = false;
    row.append(tx);
    wrap.append(row);
  }
  if (thinking) {
    const wait = el('div', 'triage-msg ai thinking');
    const box = el('span', 'triage-wait');
    box.append(el('span', 'pulse-dot'), el('span', '', '思考中…'));
    const who = typeof thinking === 'object' ? (thinking.sessionLabel || '') : '';
    if (who) {
      const w = el('span', 'triage-wait-who', who); w.translate = false;
      box.append(w);
    }
    wait.append(el('span', 'triage-role', '回应'), box);
    wrap.append(wait);
  }
  return wrap;
};

// 到期自动转来的待议：平台写的那一行和选项跟着界面语言，用户的原话不翻
const sysT = (it, s) => ((it.overdue || it.problem) && window.catboxT ? window.catboxT(s) : s);
const autoText = (it, s) => { if (!it.overdue) return s; const [head, ...rest] = String(s).split('\n'); return [sysT(it, head), ...rest].join('\n'); };
const appendWrapText = (node, s) => {
  const text = String(s ?? '');
  let last = 0;
  for (const m of text.matchAll(/[：/\\]/g)) {
    const end = m.index + m[0].length;
    node.append(document.createTextNode(text.slice(last, end)), document.createElement('wbr'));
    last = end;
  }
  if (last < text.length) node.append(document.createTextNode(text.slice(last)));
};
// 待办正文里的网址（光网址、[名字](网址)）能点开，只认 http(s)；点链接不算勾选这一行
const appendTodoText = (node, s) => {
  const text = String(s ?? '');
  let last = 0;
  for (const m of text.matchAll(/\[([^\[\]\n]{1,80})\]\((https?:\/\/[^\s()<>]+)\)|https?:\/\/[^\s()<>（），。；、「」]+/g)) {
    appendWrapText(node, text.slice(last, m.index));
    const a = el('a', 'todo-link'); a.href = m[2] || m[0]; a.target = '_blank'; a.rel = 'noopener noreferrer'; a.title = a.href;
    appendWrapText(a, m[1] || m[0]);
    a.onclick = e => e.stopPropagation();
    node.append(a);
    last = m.index + m[0].length;
  }
  appendWrapText(node, text.slice(last));
};
const todoMain = (it, bodyText = null, { showWhere = true, picker = null } = {}) => {
  const main = el('div', 'todo-main');
  const txt = el('div', 'todo-text'); txt.translate = false;
  appendTodoText(txt, autoText(it, bodyText ?? it.text));
  if (picker) txt.prepend(picker);
  else if (showWhere) {
    const w = whereOf(it);
    if (w) txt.prepend(w);
  }
  main.append(txt);
  const thumbs = renderThumbs(it.images, it.owner || scopeId);
  if (thumbs) main.append(thumbs);
  return main;
};
const ownerOf = it => it.owner || scopeId;

async function submitTriageReply(it, payload) {
  const key = todoKey(it);
  if (triageBusy.has(key)) return;
  triageBusy.add(key);
  triageErr.delete(key);
  // 无论选选项还是输入自定义决定，都立刻乐观转入「待办」，接口失败时才退回「待议」并显示报错
  const live = (payload.pick || payload.text) ? (lastData?.todos || []).find(x => todoKey(x) === key) : null;
  const snap = live ? { kind: live.kind, text: live.text, options: live.options, thread: live.thread, status: live.status, done: live.done, doneAt: live.doneAt } : null;
  if (live) {
    const parsed = parseTriage(live);
    const isEn = document.documentElement.lang === 'en';
    const decLine = payload.pick ? `${payload.pick} ${payload.pickLabel || ''}`.trim() : String(payload.text || '').trim();
    const userLine = payload.pick ? (isEn ? `Pick ${payload.pick}: ${payload.pickLabel || ''}` : `选 ${payload.pick}：${payload.pickLabel || ''}`) : String(payload.text || '').trim();
    delete live.kind;
    delete live.options;
    if (payload.pick && parsed.options.find(o => o.key === payload.pick)?.done) Object.assign(live, { status: 'done', done: true, doneAt: Date.now() });
    live.text = parsed.body ? `${parsed.body}\n${isEn ? 'Decided: ' : '已定：'}${decLine}` : `${isEn ? 'Decided: ' : '已定：'}${decLine}`;
    live.thread = [...(live.thread || []), { role: 'user', text: userLine, at: Date.now() }];
    if (payload.text) triageDrafts.delete(key);
  }
  drawTodo(lastData);
  let failed = false, pending = false;
  try {
    const r = await post('/api/dev/todos/reply', { id: ownerOf(it), itemId: it.id, target: targetOf(it), lang: document.documentElement.lang || 'zh', ...payload });
    if (r?.error) { failed = true; triageErr.set(key, r.error); }
    else if (r?.pending) pending = true;
  } catch (e) {
    failed = true;
    triageErr.set(key, e instanceof SyntaxError || e instanceof TypeError ? '没连上，稍后再试' : (e?.message || '没连上，稍后再试'));
  } finally {
    if (failed && live && snap) Object.assign(live, snap);
    if (failed && payload.text && !triageDrafts.has(key)) triageDrafts.set(key, payload.text);
    // 非异步等待（选项拍板、同步完成或出错）立刻清掉本地 busy，避免 SSE 先刷新时把「思考中…」和已完成回应画在一起
    if (!pending) {
      triageBusy.delete(key);
      triagePending.delete(key);
    }
    await refreshDevPartial('todos');
    if (pending) {
      triageBusy.delete(key);
      triagePending.delete(key);
    }
    if (lastData && activeTab === 'todo') drawTodo(lastData);
  }
}

// 安卓返回键（外壳调）：先收开着的下拉菜单
window.catboxPageBack = () => {
  const open = document.querySelector('.schedmenu:not([hidden])');
  if (!open) return false;
  document.body.click();
  return true;
};

// —— 进行中：哪段对话在跑、在做哪件事、到第几步、跑了多久、后台的测试还要多久 ——
// 列出在跑或有执行中待办的对话，页面可见时定期刷新运行概况。
// 「待议」（待办页）、「在干活的对话」（开发 › 进行中）各一栏，只建一次，重画时原样挂回去。needRuns：停下来等回答的对话卡，跟着实时刷新；needAsks：待议卡，跟着待办重画；staleRuns：挂着待办却停了的对话，排在「待办」最前面
const needGrp = el('section', 'group need-sec'), needHead = el('div', 'gname'), needRuns = el('div', 'live-runs'), needAsks = el('div', 'need-asks'), staleRuns = el('div', 'live-runs'), needWhy = el('p', 'gwhy', '等你拍板或回答，定了才接着做');
needGrp.append(needHead, needWhy, needRuns, needAsks);
let needCount = 0;   // 待议几条
const liveGrp = el('section', 'group live-sec'), liveHead = el('div', 'gname'), liveBox = el('div', 'live-runs');
liveGrp.append(liveHead, liveBox);
let liveDoing = [], liveTalks = new Map(), liveDetail = new Map(), liveTimer = 0, liveBusy = false, liveLoaded = false, liveOff = false;
const clockOf = ms => { const s = Math.max(0, Math.floor((ms || 0) / 1000)); return s >= 3600 ? `${Math.floor(s / 3600)}:${String(Math.floor(s / 60) % 60).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
const minsOf = ms => { const m = Math.max(1, Math.round(ms / 60000)); return m >= 60 ? `${Math.floor(m / 60)} 小时 ${m % 60} 分钟` : `${m} 分钟`; };
const BG_KIND = { test: '测试', job: '后台命令', agent: '子 Agent', wake: '定时回来', monitor: '后台命令' };
const runChatOf = it => it.runBy || targetOf(it);
const justSent = it => it.startedAt > 0 && Date.now() - it.startedAt < 15000;
// 整个离线（外壳报的）时顶上已经写了：「待议」没有东西就不另占一栏说没连上；在线却没读到的照说
let netOff = false;
window.addEventListener('message', e => { if (e.data?.catbox !== 'offline' || netOff === !!e.data.on) return; netOff = !!e.data.on; if (hasLive()) drawLive(); });
const hasLive = () => activeTab === 'todo' || activeTab === 'procs';
async function tickLive() {
  if (!hasLive()) { clearInterval(liveTimer); liveTimer = 0; return; }
  if (document.hidden || liveBusy) return;
  liveBusy = true;
  try {
    const j = await fetch(`/api/cluster?id=${encodeURIComponent(scopeId)}&talks=1`, { cache: 'no-store' }).then(r => (r.ok ? r.json() : null)).catch(() => null);
    // 一次都没读到过：说没连上，不一直转圈；读到过的留着
    if (!j) { if (!liveLoaded) { liveOff = true; drawLive(); } return; }
    liveOff = false;
    liveTalks = new Map((j.nodes || []).filter(n => n.kind === 'talk').map(n => [n.id, n]));
    const ids = new Set([...liveTalks.keys(), ...liveDoing.map(runChatOf)]);
    const got = await Promise.all([...ids].map(id => fetch(`/api/chat/waiting/detail?id=${encodeURIComponent(id)}&brief=1`, { cache: 'no-store' }).then(r => (r.ok ? r.json() : null)).catch(() => null).then(d => [id, d ? d.items || [] : liveDetail.get(id)])));
    // 没读到的那段留着上次的；一次没读到过的不记（写「准备中」，不当成停了）
    liveDetail = new Map(got.filter(([, items]) => items));
    liveLoaded = true;
    drawLive();
  } finally { liveBusy = false; }
}
function startLive() { if (!liveTimer) { liveTimer = setInterval(() => void tickLive(), 2000); void tickLive(); } }
document.addEventListener('visibilitychange', () => { if (!document.hidden && hasLive()) void tickLive(); });
function drawLive() {
  // 自己这段排最上面，下级按层级往下排（同一层照原来的顺序）
  const depth = id => (id === scopeId ? -1 : id.split('.').length);
  // 只挂着待办、还没问到它在不在跑的（待办比忙闲晚到）：先不列，问到了再说，不把早停了的闪成「准备中」；刚派出去的照列
  const asked = id => liveTalks.has(id) || liveDetail.has(id) || liveDoing.some(it => runChatOf(it) === id && justSent(it));
  const ids = [...new Set([...liveTalks.keys(), ...liveDoing.map(runChatOf)])].filter(id => !isHid(id) && asked(id)).map((id, i) => [id, i]).sort((a, b) => depth(a[0]) - depth(b[0]) || a[1] - b[1]).map(x => x[0]);
  const cards = ids.map(runCard), need = cards.filter(c => c.matches('.asking')), stale = cards.filter(c => c.matches('.stale')), live = cards.filter(c => !c.matches('.asking, .stale'));
  const left = el('span', 'gname-left');
  left.append(el('span', '', '在干活的对话'));
  if (live.length) { const db = el('span', 'doing-badge'); db.append(el('span', 'pulse-dot'), el('span', '', String(live.length))); left.append(db); }
  liveHead.replaceChildren(left);
  liveBox.replaceChildren(...live);
  if (!live.length) liveBox.append(liveLoaded ? el('div', 'empty', '现在没有在跑的') : liveOff ? el('div', 'empty', '没连上，稍后再试') : el('div', 'cb-loading'));
  const nleft = el('span', 'gname-left'), n = need.length + needCount;
  nleft.append(el('span', '', '待议'));
  if (n) nleft.append(el('span', 'need-n', String(n)));
  needHead.replaceChildren(nleft);
  needWhy.hidden = !n;
  needGrp.classList.toggle('some', n > 0);
  needRuns.replaceChildren(...need);
  const unread = liveOff && !netOff;
  if (!n && unread) needRuns.append(el('div', 'empty', '没连上，稍后再试'));
  needGrp.hidden = !n && !needAsks.childElementCount && !unread;   // 刚删的待议那行「撤销」也在这一栏
  staleRuns.replaceChildren(...stale);
  // 只数「进行中」里看得到的：停了的、停下来问的就在这一页，不算
  const to = document.querySelector('.todo-doing'), inRun = new Set(live.map(c => c.dataset.chat)), going = liveDoing.filter(it => inRun.has(runChatOf(it))).length;
  if (to) { to.hidden = !going; if (to.textContent !== T0(`进行中 ${going}`)) to.textContent = T0(`进行中 ${going}`); }
  const none = document.querySelector('.todo-empty');
  if (none) none.hidden = stale.length > 0;
}
// 开这一轮的那句话。平台替人发的（定时任务、跨对话）跟对话里的气泡写法一致：只写是什么、谁派的、要做什么，给 Agent 的固定说明不露（开头的样子见 lib/agent/chat.js 的 SCHEDULED、RELAY_HEAD）
function askLine(text) {
  const box = el('div', 'run-ask'), raw = s => { const x = el('span', '', s); x.translate = false; return x; };
  const page = /^【用户在「([^」\n]+)」页提交】(?:（第 \d+ 跳）)?\n/.exec(text);
  const sched = /^(?:【定时任务「(.+?)」\d{1,2}月\d{1,2}日 \d{1,2}:\d\d】|\[Scheduled task "(.+?)" \d{1,2}\/\d{1,2} \d{1,2}:\d\d\])/.exec(text);
  const relay = /^【跨对话(消息|回复) #[\w-]+ 来自「([^」]+)」(?:（id:[^）]*）)?】(?:（第 \d+ 跳）)?\s*(?:对方通过 CatBox 跨对话接口[^。]*。|（这是此前跨对话派发任务的回传结果[^）]*）)?\s*/.exec(text);
  if (sched) box.append(el('span', '', '定时任务：'), raw(sched[1] || sched[2]));
  else if (page) box.append(raw(text.slice(page[0].length).split(/\n\n【给 Agent 的说明】/)[0]));
  else if (relay) box.append(el('span', '', /^【跨对话回/.test(text) ? '跨对话回复' : '跨对话协作'), ' · ', raw(relay[2]), ...(text.length > relay[0].length ? [' · ', raw(text.slice(relay[0].length))] : []));
  else box.append(raw(text));
  return box;
}
function runCard(id) {
  const node = liveTalks.get(id), items = liveDetail.get(id) || [], todos = liveDoing.filter(it => runChatOf(it) === id);
  const fg = items.find(x => x.kind === 'fg'), bg = items.filter(x => x.kind !== 'fg');
  const known = liveDetail.has(id), running = !!node || !!fg || bg.length > 0;
  const starting = !known || (!running && todos.some(justSent));
  const stale = !running && !starting;
  const asking = node?.busy === 'ask';
  const card = el('div', `run-card${stale ? ' stale' : asking ? ' asking' : ''}`);
  card.dataset.chat = id;
  // 头一行：哪段对话 · 哪家 Agent · 跑了多久（停了的写「对话已停」）
  const head = el('div', 'run-head');
  head.append(el('span', stale ? 'stale-dot' : 'pulse-dot'));
  const name = el('button', 'run-chat', dispRoot(node?.name || chatLabelOf(id, todos[0] || {})));
  name.type = 'button'; name.translate = false; name.title = '去这段对话';
  name.onclick = () => pickTalk(id);
  head.append(name);
  if (fg?.name) { const ag = el('span', 'run-agent', fg.name); ag.translate = false; head.append(ag); }
  const since = fg?.elapsedMs || (todos.length ? Date.now() - Math.min(...todos.map(t => t.startedAt || t.at || Date.now())) : 0);
  if (starting) head.append(el('span', 'run-time mute', '准备中'));
  else if (asking) { const b = el('button', 'btn main sm run-answer', '去回答'); b.type = 'button'; b.onclick = () => pickTalk(id); head.append(b); }
  else if (fg) head.append(el('span', 'run-time', `跑了 ${clockOf(since)}`));
  else if (running) head.append(el('span', 'run-time', '后台在跑'));
  else head.append(el('span', 'run-time warn', '对话已停'));
  card.append(head);
  // 在做哪件事：派过去的待办（能退回、停了的能勾完成）；没有就写开这一轮的那句话
  for (const it of todos) {
    const row = el('div', 'todo-row doing');
    const rstat = el('div', 'stat');
    if (stale) {
      const ok = el('button', 'gact', '完成'); ok.type = 'button';
      ok.onclick = () => runBusy(ok, '处理中…', async () => { await todoPost({ id: ownerOf(it), action: 'status', itemId: it.id, status: 'done' }); await refreshDevPartial('todos'); });
      rstat.append(ok);
    }
    const reset = el('button', 'gact', '退回'); reset.type = 'button';
    reset.onclick = () => runBusy(reset, '处理中…', async () => { await todoPost({ id: ownerOf(it), action: 'status', itemId: it.id, status: 'todo' }); await refreshDevPartial('todos'); });
    rstat.append(reset);
    row.append(el('span', 'todo-mark run-mark', '▸'), todoMain(it), rstat);
    card.append(row);
  }
  if (!todos.length && fg?.ask && !/^(?:【(?:执行待办|待议讨论)|\[Run to-dos )/.test(fg.ask)) card.append(askLine(fg.ask));
  if (stale && todos.length) card.append(el('div', 'run-hint', '这段对话已经停了，待办还挂着：做完了就勾完成，没做完就退回'));
  // 现在到哪了：第几步 · 在干什么（等回答的已经有「去回答」）
  if (fg && !asking) {
    const now = el('div', 'run-now');
    const step = fg.totalSteps ? `第 ${fg.totalSteps} 步` : '';
    if (step) now.append(el('span', 'run-step', step));
    const isStatus = !fg.totalSteps || /^(?:思考中…|正在回复|等你回答)$/.test(fg.task || '');
    const what = el('span', 'run-what');
    if (isStatus) what.textContent = fg.task || '';
    else if (window.catboxStep) window.catboxStep(what, fg.task || '');
    else { what.textContent = fg.task || ''; what.translate = false; }
    now.append(what);
    card.append(now);
  }
  // 后台在跑的：测试带进度条和还要多久，别的写跑了多久
  for (const b of bg) {
    const line = el('div', `run-bg kind-${b.kind}`);
    const kindName = BG_KIND[b.kind] || '后台';
    line.append(el('span', 'run-bgkind', kindName));
    // 名字跟前面的类别一样（「后台命令」）就不再写一遍
    const bgText = [b.name, b.task].filter(x => x && x !== kindName && x !== '后台命令').filter((x, i, a) => a.indexOf(x) === i).join(' · ');
    const label = el('span', 'run-bgtask');
    if (b.kind !== 'test' && window.catboxStep) window.catboxStep(label, bgText);
    else { label.textContent = bgText; label.translate = false; }
    line.append(label);
    if (b.kind === 'wake' && b.remainingMs) line.append(el('span', 'run-bgtime', `${minsOf(b.remainingMs)}后`));
    else if (b.elapsedMs) line.append(el('span', 'run-bgtime', clockOf(b.elapsedMs)));
    if (b.kind === 'test' && b.expectMs) {
      const pct = Math.min(1, b.elapsedMs / b.expectMs), bar = el('span', 'run-bar'), fill = el('i');
      fill.style.width = `${Math.round(pct * 100)}%`; bar.append(fill);
      line.append(bar, el('span', 'run-eta', b.elapsedMs < b.expectMs ? `还要约 ${minsOf(b.expectMs - b.elapsedMs)}` : `比平时多了 ${minsOf(b.elapsedMs - b.expectMs)}`));
    }
    card.append(line);
  }
  return card;
}

// 知会：只要用户知道一下的，不能勾选执行；看过点「知道了」，真要办的转成待办
function fyiRow(it) {
  const row = el('div', 'todo-row fyi'), stat = el('div', 'stat');
  if (it.at) stat.append(agoEl(it.at));
  const act = (label, body) => {
    const b = el('button', 'gact todo-move', label); b.type = 'button';
    b.onclick = () => runBusy(b, '处理中…', async () => { await todoPost({ id: ownerOf(it), itemId: it.id, ...body }); await refreshDevPartial('todos'); });
    stat.append(b);
  };
  act('转待办', { action: 'kind', kind: 'do' });
  act('知道了', { action: 'status', status: 'done' });
  row.append(todoMain(it), stat);
  return row;
}
const todoOpen = () => { try { const l = JSON.parse(localStorage.getItem('catbox-todo-open') || '[]'); return Array.isArray(l) ? l : []; } catch { return []; } };
function drawTodoPanel(body, items) {
  const doing = items.filter(x => todoStatus(x) === 'doing');
  // 没开始的分几类：待办（我还没处理）、待议（等我拍板）、知会（只要我知道一下）、等别人处理（我已处理、等对方回应）
  const openAll = items.filter(x => todoStatus(x) === 'todo');
  const triage = openAll.filter(x => x.kind === 'triage');
  const open = openAll.filter(x => !x.kind), fyi = openAll.filter(x => x.kind === 'fyi');
  const waiting = items.filter(x => todoStatus(x) === 'waiting');
  const done = items.filter(x => todoStatus(x) === 'done');
  const runSelected = open.filter(x => selectedIds.has(todoKey(x)));

  const grp = el('section', 'group');
  const head = el('div', 'gname');
  // 页名就是「待办」，这里不再写一遍标题：左边全选，右边执行；没有能执行的就没有这一行
  const left = el('span', 'gname-left');

  const right = el('span', 'gname-right');
  let clr = null;
  if (done.length) {
    clr = el('button', 'gact', '清除已完成');
    clr.type = 'button';
    clr.onclick = e => { e.preventDefault(); void runBusy(clr, '清除中…', async () => {
      // 别处交过来的只清这里看得到的几条，不动那段对话别的已完成
      const here = o => isPlatform || o === scopeId || o.startsWith(`${scopeId}.`);
      for (const o of new Set(done.map(ownerOf).filter(here))) await todoPost({ id: o, action: 'clearDone' });
      for (const it of done.filter(x => !here(ownerOf(x)))) await todoPost({ id: ownerOf(it), action: 'remove', itemId: it.id });
      await refreshDevPartial('todos');
    }); };
  }
  if (open.length > 1) {
    const all = runSelected.length === open.length;
    const pickAll = el('label', 'pick-all'), box = el('input', 'todo-check');
    box.type = 'checkbox'; box.checked = all; box.indeterminate = !all && runSelected.length > 0;
    pickAll.append(box, el('span', '', '全选'));
    box.onchange = () => {
      for (const x of open) { if (all) selectedIds.delete(todoKey(x)); else selectedIds.add(todoKey(x)); }
      drawTodo(lastData);
    };
    left.append(pickAll);
  }
  if (open.length) {
    const execBtn = el('button', 'btn main sm', runningDispatch === 'run' ? '执行中' : (runSelected.length ? `执行 (${runSelected.length})` : '执行'));
    execBtn.type = 'button';
    execBtn.dataset.act = 'run';
    execBtn.disabled = !!runningDispatch || runSelected.length === 0;
    execBtn.onclick = async () => {
      if (!runSelected.length || runningDispatch) return;
      runningDispatch = 'run';
      runErr = '';
      // 点下去就画成执行中：服务端要先把对话打开再发，对话在忙时要等一阵；没发进去的由服务端退回待办，刷新时照实画
      const ts = Date.now();
      for (const x of runSelected) { x.status = 'doing'; x.startedAt = ts; }
      drawTodo(lastData);
      // 按所在项目分批，各发给那个项目自己的对话
      const byOwner = new Map();
      for (const x of runSelected) { const o = ownerOf(x); if (!byOwner.has(o)) byOwner.set(o, []); byOwner.get(o).push(x.id); }
      const errs = [];
      for (const [o, ids] of byOwner) {
        const r = await post('/api/dev/todos/run', { id: o, itemIds: ids }).catch(e => ({ error: e.message }));
        if (r?.error) errs.push(r.error);
        else for (const id of ids) selectedIds.delete(`${o}:${id}`);
      }
      runningDispatch = '';
      runErr = errs.join('；');
      await refreshDevPartial('todos');
    };
    right.append(execBtn);
  }
  head.append(left, right);
  if (open.length) grp.append(head, el('p', 'gwhy', '还没开始做的，勾上点「执行」就交给 Agent'));

  // 刚删的：一窄行「已删除 xxx」和「撤销」；已经又有了的（别处放回来了）不再画
  needAsks.replaceChildren();
  for (const [key, it] of goneTodos) {
    if (items.some(x => todoKey(x) === key) || !chatExists(ownerOf(it))) { goneTodos.delete(key); continue; }
    const r = el('div', 'todo-row gone');
    const nm = el('b', '', it.text); nm.translate = false;
    const back = el('button', 'gact', '撤销'); back.type = 'button';
    back.onclick = () => runBusy(back, '撤销中…', async () => {
      if (await todoPost({ id: ownerOf(it), action: 'restore', itemId: it.id })) goneTodos.delete(key);
      await refreshDevPartial('todos');
    });
    r.append(el('span', '', '已删除'), nm, back);
    (it.kind === 'triage' ? needAsks : grp).append(r);
  }

  // 停下来等回答的、停了的：对话按段一张卡，实时画（见 drawLive）；派出去的在「开发 › 进行中」，这里只留一行去那边
  liveDoing = doing;
  needCount = triage.length;
  body.append(needGrp);
  if (fyi.length) {
    const box = el('section', 'group fyi-sec'), h = el('div', 'gname'), l = el('span', 'gname-left'), r = el('span', 'gname-right');
    l.append(el('span', '', '知会'), el('small', '', String(fyi.length)));
    if (fyi.length > 1) {
      const all = el('button', 'gact', '全部知道了'); all.type = 'button';
      all.onclick = () => runBusy(all, '处理中…', async () => { for (const it of fyi) if (!await todoPost({ id: ownerOf(it), action: 'status', itemId: it.id, status: 'done' })) break; await refreshDevPartial('todos'); });
      r.append(all);
    }
    h.append(l, r); box.append(h, el('p', 'gwhy', '看一眼就行，不用做什么'));
    for (const it of fyi) box.append(fyiRow(it));
    body.append(box);
  }
  grp.append(staleRuns);
  if (doing.length) {
    const to = el('button', 'todo-doing'); to.type = 'button';   // 几条由 drawLive 照卡片数
    to.onclick = () => { if (window.parent === window) return; try { sessionStorage.setItem(GO_KEY, JSON.stringify({ id: scopeId, tab: 'procs' })); } catch { /* 存不了就停在上次那个子页 */ } window.parent.postMessage({ catbox: 'go', id: scopeId, tab: 'dev' }, '*'); };
    grp.append(to);
  }
  // 待办文件读不懂的对话：说清是哪一段，别让人以为待办没了
  const broken = (lastData?.todosBroken || []).filter(x => !isHid(x.id));
  for (const { name } of broken) {
    const line = el('div', 'empty todo-grp-broken');
    const who = el('b', '', name); who.translate = false;
    line.append(who, el('span', '', '的待办文件坏了，里面的待办暂时显示不出来，原文件没动'));
    grp.append(line);
  }
  if (!open.length && !fyi.length && !broken.length) grp.append(el('div', 'empty todo-empty', '还没有待办'));

  // 一行输入加发送钮：打到一半的字按 key 记着，重画不丢
  const askLine = ({ key, hint, say = '发送', off = false, send }) => {
    const ask = el('div', 'triage-ask');
    const inp = el('input', 'triage-input');
    inp.type = 'text';
    inp.enterKeyHint = 'send';
    inp.dataset.triageInput = key;
    inp.placeholder = hint;
    inp.value = triageDrafts.get(key) || '';
    inp.disabled = off;
    let composing = false;
    const syncDraft = () => { triageDrafts.set(key, inp.value); };
    inp.addEventListener('compositionstart', () => { composing = true; });
    inp.addEventListener('compositionend', () => { composing = false; syncDraft(); });
    inp.addEventListener('input', syncDraft);
    inp.addEventListener('change', syncDraft);
    const sendBtn = el('button', 'btn sm triage-send', say);
    sendBtn.type = 'button';
    sendBtn.disabled = off;
    const doSend = () => {
      if (off) return;
      const val = inp.value.trim();
      if (!val) { inp.focus(); return; }
      inp.blur();
      void send(val, sendBtn);
    };
    // 手机上点发送：别让输入框失焦（失焦会先收键盘、整页跳位导致 click 落空）；只拦 mousedown，拦 pointerdown 在 WebKit 触屏上会吞掉点击
    const keepFocus = e => { if (document.activeElement === inp) e.preventDefault(); };
    sendBtn.addEventListener('mousedown', keepFocus);
    sendBtn.onclick = doSend;
    inp.addEventListener('keydown', e => {
      if (e.key !== 'Enter' || composing || e.isComposing || e.keyCode === 229) return;
      e.preventDefault();
      doSend();
    });
    ask.append(inp, sendBtn);
    return ask;
  };

  // 待办的一行：能勾选执行，右边是多久前、等别人、追加指示、删除；带过小讨论记录的折成一行可展开
  const openRow = it => {
    const key = todoKey(it);
    const picked = selectedIds.has(key);
    const row = el('div', `todo-row selectable${picked ? ' selected' : ''}`);
    const cb = el('input', 'todo-check');
    cb.type = 'checkbox';
    cb.checked = picked;
    const togglePick = () => {
      if (selectedIds.has(key)) selectedIds.delete(key);
      else selectedIds.add(key);
      drawTodo(lastData);
    };
    cb.onclick = e => { e.stopPropagation(); togglePick(); };
    row.onclick = togglePick;
    const main = todoMain(it, null, { picker: targetPicker(it) });
    if (it.thread?.length) {
      const det = el('details', 'triage-hist');
      det.onclick = e => e.stopPropagation();
      det.append(el('summary', '', `讨论记录 (${it.thread.length})`), renderThread(it.thread));
      main.append(det);
    }
    const rstat = el('div', 'stat');
    if (it.at) rstat.append(agoEl(it.at));
    const del = el('button', 'todo-del', '×');
    del.type = 'button';
    del.title = '删除';
    del.onclick = e => {
      e.stopPropagation();
      void runBusy(del, '…', async () => {
        selectedIds.delete(key);
        if (await todoPost({ id: ownerOf(it), action: 'remove', itemId: it.id })) goneTodos.set(key, it);
        await refreshDevPartial('todos');
      });
    };
    const wt = el('button', 'gact todo-wait', '等别人');
    wt.type = 'button';
    wt.onclick = e => {
      e.stopPropagation();
      void runBusy(wt, '处理中…', async () => {
        selectedIds.delete(key);
        await todoPost({ id: ownerOf(it), action: 'status', itemId: it.id, status: 'waiting' });
        await refreshDevPartial('todos');
      });
    };
    // 追加指示：点开在这一行下面写，接在原文后面，执行时一起发给 Agent
    const noteKey = `add:${key}`, more = el('button', 'gact todo-more', '追加指示');
    more.type = 'button';
    more.setAttribute('aria-expanded', String(appending.has(key)));
    more.onclick = e => {
      e.stopPropagation();
      if (appending.delete(key)) { drawTodo(lastData); return; }
      appending.add(key);
      drawTodo(lastData);
      document.querySelector(`[data-triage-input="${CSS.escape(noteKey)}"]`)?.focus();
    };
    rstat.append(wt, more, del);
    row.append(cb, main, rstat);
    if (appending.has(key)) {
      const line = askLine({ key: noteKey, hint: '还要补充什么…', say: '追加', send: (text, btn) => runBusy(btn, '处理中…', async () => {
        if (await todoPost({ id: ownerOf(it), action: 'append', itemId: it.id, text })) { triageDrafts.delete(noteKey); appending.delete(key); }
        await refreshDevPartial('todos');
      }) });
      line.onclick = e => e.stopPropagation();
      row.append(line);
    }
    swipeDelete(row, del, T0('删除'));
    return row;
  };

  // 待议卡片：正文 + 讨论记录 + 可点击选项 + 行内输入框（输入决定直接转待办，追问/不确定则继续留在待议讨论）
  const triageRow = it => {
    const key = todoKey(it);
    const busy = triageBusy.has(key) || !!it.thinking;
    const parsed = parseTriage(it);
    const row = el('div', `todo-row triage-card${busy ? ' busy' : ''}`);
    row.dataset.todoId = it.id;

    const meta = el('div', 'triage-meta');
    const picker = targetPicker(it, busy);
    meta.append(picker);
    const rstat = el('div', 'stat');
    if (it.at) rstat.append(agoEl(it.at));
    const mv = el('button', 'gact todo-move', '转待办');
    mv.type = 'button';
    mv.disabled = busy;
    mv.onclick = () => runBusy(mv, '处理中…', async () => {
      await todoPost({ id: ownerOf(it), action: 'kind', itemId: it.id, kind: 'do' });
      await refreshDevPartial('todos');
    });
    const del = el('button', 'todo-del', '×');
    del.type = 'button';
    del.title = '删除';
    del.onclick = () => runBusy(del, '…', async () => {
      if (await todoPost({ id: ownerOf(it), action: 'remove', itemId: it.id })) goneTodos.set(key, it);
      await refreshDevPartial('todos');
    });
    rstat.append(mv, del);
    meta.append(rstat);
    swipeDelete(row, del, T0('删除'));
    row.append(meta, todoMain(it, parsed.body, { showWhere: false }));

    const thinkInfo = it.thinking || (triageBusy.has(key) ? { sessionId: targetOf(it), sessionLabel: chatLabelOf(targetOf(it), it) } : null);
    const threadEl = renderThread(it.thread, { pendingText: triagePending.get(key) || '', thinking: thinkInfo });
    if (threadEl) row.append(threadEl);

    if (parsed.options.length) {
      const optsWrap = el('div', 'triage-opts');
      for (const opt of parsed.options) {
        const cardBtn = el('div', `triage-opt${opt.rec ? ' rec' : ''}`);
        cardBtn.setAttribute('role', 'button');
        cardBtn.tabIndex = busy ? -1 : 0;
        cardBtn.dataset.pick = opt.key;
        if (busy) cardBtn.setAttribute('aria-disabled', 'true');
        const k = el('span', 'triage-key', opt.key); k.translate = false;
        const bodyWrap = el('div', 'triage-opt-body');
        const headLine = el('div', 'triage-opt-head');
        const lbl = el('span', 'triage-opt-label', sysT(it, opt.label)); lbl.translate = false;
        headLine.append(lbl);
        if (opt.rec) headLine.append(el('span', 'triage-rec', '推荐'));
        bodyWrap.append(headLine);
        if (opt.reason) {
          const rs = el('div', 'triage-opt-reason', sysT(it, opt.reason)); rs.translate = false;
          bodyWrap.append(rs);
        }
        cardBtn.append(k, bodyWrap);
        const choose = () => {
          if (busy) return;
          void submitTriageReply(it, { pick: opt.key, pickLabel: opt.label, target: picker.value || targetOf(it) });
        };
        cardBtn.onclick = choose;
        cardBtn.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); choose(); } };
        optsWrap.append(cardBtn);
      }
      row.append(optsWrap);
    }

    row.append(askLine({ key, hint: '输入自定义决定，直接转待办…', say: busy ? '思考中…' : '发送', off: busy, send: text => submitTriageReply(it, { text, target: picker.value || targetOf(it) }) }));

    const errMsg = triageErr.get(key) || it.thinkError || '';
    if (errMsg) {
      const er = el('div', 'triage-err', errMsg);
      row.append(er);
    }
    return row;
  };

  for (const it of open) grp.append(openRow(it));
  for (const it of triage) needAsks.append(triageRow(it));
  // 等别人处理、已完成：平时收着，展开过的记住
  const foldBox = (key, name, n) => {
    const d = el('details', 'sgroup'), sum = el('summary');
    d.dataset.fold = key; d.open = todoOpen().includes(key);
    d.ontoggle = () => { const l = todoOpen().filter(x => x !== key); try { localStorage.setItem('catbox-todo-open', JSON.stringify(d.open ? [...l, key] : l)); } catch { /* 存不了就只管这一次 */ } };
    sum.append(el('b', '', name), el('small', '', String(n)));
    d.append(sum); grp.append(d);
    return { box: d, sum };
  };
  if (waiting.length) {
    const { box } = foldBox('waiting', '等别人处理', waiting.length);
    box.append(el('p', 'gwhy', '你处理过了，在等对方回；到期没了结会转成待议'));
    for (const it of waiting) {
      const key = todoKey(it);
      const row = el('div', 'todo-row waiting');
      const mark = el('span', 'todo-mark waiting', '◷');
      const rstat = el('div', 'stat');
      // 有期限：到期自动转成待议，让人了断
      const left = Math.ceil(((it.waitUntil || 0) - Date.now()) / 86400e3);
      rstat.append(el('span', left <= 1 ? 'warn' : 'mute', left > 0 ? `还等 ${left} 天` : '到期了'));
      const back = el('button', 'gact todo-move', '转待办');
      back.type = 'button';
      back.onclick = () => runBusy(back, '处理中…', async () => {
        await todoPost({ id: ownerOf(it), action: 'status', itemId: it.id, status: 'todo' });
        await refreshDevPartial('todos');
      });
      const fin = el('button', 'gact todo-move', '完成');
      fin.type = 'button';
      fin.onclick = () => runBusy(fin, '处理中…', async () => {
        await todoPost({ id: ownerOf(it), action: 'status', itemId: it.id, status: 'done' });
        await refreshDevPartial('todos');
      });
      const del = el('button', 'todo-del', '×');
      del.type = 'button';
      del.title = '删除';
      del.onclick = () => runBusy(del, '…', async () => {
        if (await todoPost({ id: ownerOf(it), action: 'remove', itemId: it.id })) goneTodos.set(key, it);
        await refreshDevPartial('todos');
      });
      rstat.append(back, fin, del);
      row.append(mark, todoMain(it), rstat);
      swipeDelete(row, del, T0('删除'));
      box.append(row);
    }
  }

  const fin = done.length ? foldBox('done', '已完成', done.length) : null;
  fin?.sum.append(clr);
  for (const it of done) {
    const row = el('div', 'todo-row done');
    const mark = el('span', 'todo-mark', '✓');
    const rstat = el('div', 'stat');
    if (it.doneAt || it.at) rstat.append(agoEl(it.doneAt || it.at));
    const del = el('button', 'todo-del', '×');
    del.type = 'button';
    del.title = '删除';
    del.onclick = () => runBusy(del, '…', async () => {
      if (await todoPost({ id: ownerOf(it), action: 'remove', itemId: it.id })) goneTodos.set(todoKey(it), it);
      await refreshDevPartial('todos');
    });
    rstat.append(del);
    row.append(mark, todoMain(it), rstat);
    swipeDelete(row, del, T0('删除'));
    fin.box.append(row);
  }

  body.append(grp);
  drawLive();
  startLive();
}

function appendCommitsSection(body, j) {
  if (!isPlatform || !j?.unpushed) return;
  const p = j.unpushed;
  const u = j.uncommitted || { files: 0 };
  const cg = el('section', 'group');
  const ch = el('div', 'gname');
  const left = el('span', 'gname-left');
  const metaParts = [];
  if (Number.isInteger(j.totalCommits)) metaParts.push(`${j.totalCommits} 条提交`);
  if (p.hasUpstream !== false) metaParts.push(`${p.commits} 条未推送`);
  if (u.files) metaParts.push(`${u.files} 个未提交`);
  left.append(el('span', '', '提交历史'), summaryLine(metaParts));

  const right = el('span', 'gname-right');
  // 平台后台运行推送，钩子进度同步到这段对话。
  const job = j.push || {};
  const busyPush = pushing || !!job.running;
  if (job.running) pushErr = null;
  if (p.commits > 0 || busyPush) {
    const pushBtn = el('button', 'btn main sm', busyPush ? '推送中' : '推送远端');
    pushBtn.type = 'button';
    pushBtn.disabled = busyPush;
    pushBtn.onclick = async () => {
      if (pushing || job.running) return;
      pushing = true;
      pushErr = null;
      drawTests(lastData);
      const r = await post('/api/dev/push', { id: scopeId || 'catbox' }).catch(e => ({ ok: false, error: e.message }));
      pushing = false;
      if (!r?.ok) pushErr = r?.error || '';
      await refreshDevPartial('commits');
    };
    right.append(pushBtn);
  }
  ch.append(left, right);
  cg.append(ch);
  const pushMsg = busyPush ? null : pushErr ?? (job.ok === false ? job.error : null);
  if (pushMsg != null) {   // 卡片里平铺一行，不再套圆角框；「推送失败」单独一段好翻译，后面是原因
    const row = el('div', 'push-err');
    row.append(el('b', '', '推送失败'));
    if (pushMsg) row.append(el('span', '', pushMsg));
    cg.append(row);
  }
  const list = j.recent || [];
  if (!list.length) {
    cg.append(el('div', 'empty', '暂无提交记录'));
  } else {
    for (const c of list) cg.append(makeCommitRow(c));
  }
  body.append(cg);
}

// 先不重画的两种时候：输入法正在拼字（输入框换了新的，拼到一半的字就没了）、正点开着下拉框挑（一重画就被收掉）。拼完、挑完、离开了再补画
let spelling = false, drawLater = false;
const redrawLater = () => { if (drawLater) { drawLater = false; if (activeTab === 'todo' && lastData) drawTodo(lastData); } };
const spelled = () => { spelling = false; redrawLater(); };
$('body').addEventListener('compositionstart', () => { spelling = true; });
$('body').addEventListener('compositionend', spelled);
$('body').addEventListener('focusout', () => { if (spelling) queueMicrotask(spelled); });
function drawTodo(j) {
  if (spelling || picking?.isConnected) { drawLater = true; return; }
  const actEl = document.activeElement;
  const focusKey = actEl?.dataset?.triageInput || '';
  const selStart = focusKey ? actEl.selectionStart : null;
  const selEnd = focusKey ? actEl.selectionEnd : null;

  const cards = $('cards'); cards.textContent = ''; cards.hidden = true;
  const body = $('body'); body.textContent = '';
  const items = (Array.isArray(j.todos) ? j.todos : []).filter(x => !isHid(ownerOf(x)));

  // 清理已不在待办队列中的勾选
  const openKeySet = new Set(items.filter(x => todoStatus(x) === 'todo' && !x.kind).map(todoKey));
  for (const sid of [...selectedIds]) if (!openKeySet.has(sid)) selectedIds.delete(sid);

  if (runErr) body.append(el('div', 'todo-err', runErr));
  drawTodoPanel(body, items);

  if (focusKey) {
    const next = [...body.querySelectorAll('input[data-triage-input]')].find(x => x.dataset.triageInput === focusKey);
    if (next && !next.disabled) {
      next.focus();
      if (selStart != null && selEnd != null) try { next.setSelectionRange(selStart, selEnd); } catch {}
    }
  }
}
// 「任务」页：定时，只建一次、自己取数据，不等开发数据
let redrawSched = null, runGrp = null;
async function drawRun() {
  $('cards').hidden = true;
  await hiddenReady;
  if (!runGrp) { runGrp = el('section', 'group sched-sec'); redrawSched = mountSched(runGrp, scopeId, isHid); }
  if (runGrp.parentElement !== $('body')) $('body').replaceChildren(runGrp);
}
// 「开发 › 进行中」最上面：在干活的对话（前台、后台、派出去的待办，按对话一张卡），跟着实时刷新；待办变了只换派出去的那几条
function drawDoing() {
  liveDoing = (Array.isArray(lastData?.todos) ? lastData.todos : []).filter(x => !isHid(ownerOf(x)) && todoStatus(x) === 'doing');
  drawLive();
  startLive();
  if (liveDoing.some(it => !liveDetail.has(runChatOf(it)))) void tickLive();   // 有还没问过的：马上问，不等下一圈
}
// 派出去的待办和对话名在开发数据里：这个子页不等它就画，读到了再补上
let askingDev = null;
const fillDoing = () => (askingDev ||= (async () => {
  const no = ++askNo, j = await fetch(`/api/dev?id=${encodeURIComponent(scopeId)}`).then(r => (r.ok ? r.json() : null)).catch(() => null);
  if (j && takeWhole(no, j) && activeTab === 'procs') drawDoing();
})().finally(() => { askingDev = null; }));

const fmtBytes = n => {
  n = Number(n || 0);
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
};

let dbList = null;
let dbPickedPath = '';
let dbPickedTable = '';
let dbSql = '';
let dbRes = null;
let dbBusy = false;
let dbReqId = 0;

const quoteId = n => `"${String(n || '').replace(/"/g, '""')}"`;
const TIME_COLS = ['occurred_at', 'published_at', 'updated_at', 'created_at', 'day', 'at'];
function dbOrder(t) {
  const cols = t?.columns || [];
  const have = TIME_COLS.filter(c => cols.some(x => x.name === c)).map(quoteId);
  if (have.length) return `${have.length > 1 ? `coalesce(${have.join(', ')})` : have[0]} DESC`;
  return t?.type === 'view' ? '1' : 'rowid DESC';
}

async function runDbSql(sql) {
  const curDb = (dbList || []).find(x => x.path === dbPickedPath) || dbList?.[0];
  if (!curDb) return;
  const reqId = ++dbReqId;
  dbSql = sql;
  dbBusy = true;
  renderDbs();
  const res = await post('/api/dev/db/query', { id: scopeId, db: curDb.path, sql }).catch(e => ({ error: e.message }));
  if (reqId !== dbReqId) return;
  dbRes = res;
  dbBusy = false;
  if (activeTab === 'dbs') renderDbs();
}

function renderDbs() {
  const cards = $('cards'); cards.textContent = ''; cards.hidden = true;
  const body = $('body'); body.textContent = '';
  const list = dbList || [];
  if (!list.length) {
    const g = el('section', 'group');
    g.append(el('div', 'empty', '暂无数据库'));
    body.append(g);
    return;
  }

  let curDb = list.find(x => x.path === dbPickedPath);
  if (!curDb) {
    curDb = list[0];
    dbPickedPath = curDb.path;
    dbPickedTable = '';
    dbRes = null;
  }

  const toolbar = el('div', 'db-toolbar');
  if (list.length > 1) {
    const dbSel = el('select', 'db-sel');
    dbSel.setAttribute('aria-label', '数据库文件');
    dbSel.translate = false;
    for (const d of list) {
      const opt = el('option', '', `${d.name} (${fmtBytes(d.size)})`);
      opt.value = d.path;
      if (d.path === curDb.path) opt.selected = true;
      dbSel.append(opt);
    }
    dbSel.onchange = () => {
      const next = list.find(x => x.path === dbSel.value);
      if (!next || dbPickedPath === next.path) return;
      dbReqId++;
      dbBusy = false;
      dbPickedPath = next.path;
      dbPickedTable = '';
      dbRes = null;
      dbSql = '';
      renderDbs();
      const first = next.tables?.[0];
      if (first) {
        dbPickedTable = first.name;
        void runDbSql(`SELECT * FROM ${quoteId(first.name)} ORDER BY ${dbOrder(first)} LIMIT 200`);
      }
    };
    toolbar.append(dbSel);
  }

  const tables = curDb.tables || [];
  if (tables.length) {
    const tblSel = el('select', 'db-sel');
    tblSel.setAttribute('aria-label', '数据表');
    tblSel.translate = false;
    const rowUnit = window.catboxLang === 'en' ? 'rows' : '行';
    for (const t of tables) {
      const opt = el('option', '', `${t.name} (${Number(t.rows || 0).toLocaleString()} ${rowUnit})`);
      opt.value = t.name;
      if (t.name === dbPickedTable) opt.selected = true;
      tblSel.append(opt);
    }
    tblSel.onchange = () => {
      const t = tables.find(x => x.name === tblSel.value);
      if (!t) return;
      dbPickedTable = t.name;
      void runDbSql(`SELECT * FROM ${quoteId(t.name)} ORDER BY ${dbOrder(t)} LIMIT 200`);
    };
    toolbar.append(tblSel);
  }

  const meta = el('span', 'dbstat', `${curDb.name} · ${fmtBytes(curDb.size)}`);
  meta.translate = false;
  meta.style.marginLeft = 'auto';
  toolbar.append(meta);
  body.append(toolbar);

  const activeTbl = tables.find(x => x.name === dbPickedTable);
  if (activeTbl?.columns?.length) {
    const strip = el('div', 'db-colstrip');
    for (const c of activeTbl.columns) {
      const chip = el('span', 'db-colchip'); chip.translate = false;
      chip.append(document.createTextNode(c.name), el('span', '', `${c.type || ''}${c.pk ? ' PK' : ''}`.trim()));
      strip.append(chip);
    }
    body.append(strip);
  }

  const main = el('div', 'dbmain');
  const box = el('textarea', 'dbsql');
  box.value = dbSql;
  box.spellcheck = false;
  box.setAttribute('aria-label', 'SQL');
  box.oninput = () => { dbSql = box.value; };
  box.onkeydown = e => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      void runDbSql(box.value);
    }
  };

  const bar = el('div', 'dbbar');
  const go = el('button', 'btn main sm', '运行');
  go.type = 'button';
  go.disabled = dbBusy;
  go.onclick = () => void runDbSql(box.value);
  bar.append(go);
  if (dbRes && !dbRes.error) {
    const n = `${(dbRes.rows?.length || 0).toLocaleString()}${dbRes.truncated ? '+' : ''}`;
    const st = el('span', 'dbstat', window.catboxLang === 'en' ? `${n} rows · ${dbRes.ms ?? 0} ms` : `${n} 行 · ${dbRes.ms ?? 0} ms`);
    st.translate = false;
    bar.append(st);
  }
  main.append(box, bar);

  if (dbBusy) {
    main.append(el('div', 'cb-loading'));
  } else if (dbRes?.error) {
    // SQLite 自己的报错（no such table…）原样给；平台自己写的（超时、没结果）跟着界面语言换
    const err = el('p', 'dberr', window.catboxT ? window.catboxT(dbRes.error) : dbRes.error); err.translate = false;
    main.append(err);
  } else if (dbRes) {
    const grid = el('div', 'dbgrid');
    const tbl = el('table');
    const thead = el('thead'), hr = el('tr');
    hr.append(el('th', 'dbrow', '#'));
    for (const c of dbRes.columns || []) { const th = el('th', '', c); th.translate = false; hr.append(th); }
    thead.append(hr);
    const tbody = el('tbody');
    (dbRes.rows || []).forEach((r, i) => {
      const tr = el('tr');
      const idx = el('td', 'dbrow', String(i + 1)); idx.translate = false;
      tr.append(idx);
      for (const v of r) {
        const raw = v === null ? 'NULL' : String(v);
        const m = typeof v === 'string' && /^<(\d+) 字节>$/.exec(v);
        const txt = m && window.catboxLang === 'en' ? `<${m[1]} bytes>` : raw;
        const td = el('td', v === null ? 'dbnull' : typeof v === 'number' ? 'dbnum' : '', txt);
        td.translate = false;
        td.title = v === null ? '' : txt;
        tr.append(td);
      }
      tbody.append(tr);
    });
    tbl.append(thead, tbody);
    grid.append(tbl);
    main.append(grid);
  }

  body.append(main);
}

async function drawDbs(force = false) {
  const cards = $('cards'); cards.textContent = ''; cards.hidden = true;
  waitBody('dbs');
  if (!dbList || force) {
    const j = await fetch(`/api/dev/dbs?id=${encodeURIComponent(scopeId)}`).then(r => (r.ok ? r.json() : null)).catch(() => null);
    if (activeTab !== 'dbs') return;
    if (!j) { if (!dbList) $('body').replaceChildren(offline(() => void drawDbs(true))); return; }
    dbList = j.dbs || [];
  }
  renderDbs();
  const curDb = dbList.find(x => x.path === dbPickedPath) || dbList[0];
  if (curDb && !dbPickedTable && curDb.tables?.length) {
    const first = curDb.tables[0];
    dbPickedTable = first.name;
    void runDbSql(`SELECT * FROM ${quoteId(first.name)} ORDER BY ${dbOrder(first)} LIMIT 200`);
  }
}

// Agent：本项目和各下级正在跑的对话，加上幕后在跑的（对话派出的子 Agent、对话在后台起的别家命令行、对话挂着的后台命令 / Monitor / 定时），按树排在派它的对话下面；在「服务」页最上面，看得见时每 2 秒取一次
let clusterTimer = 0;
const clusterBox = el('section', 'group cluster');
const clusterHead = el('div', 'gname'), clusterJobs = el('div', 'crewjobs'); clusterJobs.translate = false;
clusterHead.append(el('span', 'gname-left'));
clusterBox.append(clusterHead, clusterJobs);
clusterJobs.append(el('div', 'cb-loading'));
const pickTalk = id => { try { window.parent.postMessage({ catbox: 'go', id }, '*'); } catch { /* 单独打开时不跳 */ } };
async function tickCluster() {
  if (activeTab !== 'procs') { clearInterval(clusterTimer); clusterTimer = 0; return; }
  if (document.hidden) return;
  const j = await fetch(`/api/cluster?id=${encodeURIComponent(scopeId)}&talks=1`).then(r => (r.ok ? r.json() : null)).catch(() => null);
  if (activeTab !== 'procs') return;
  if (!j) { if (clusterJobs.querySelector('.cb-loading')) { clusterJobs.translate = true; clusterJobs.replaceChildren(el('div', 'empty', '没连上，稍后再试')); } return; }
  await hiddenReady;
  // 藏起的对话连同它派出的一起不列
  const off = new Set((j.nodes || []).filter(x => x.kind === 'talk' && isHid(x.id)).map(x => x.id));
  for (let grew = true; grew;) { grew = false; for (const x of j.nodes || []) if (!off.has(x.id) && off.has(x.parent)) { off.add(x.id); grew = true; } }
  if (off.size) j.nodes = j.nodes.filter(x => !off.has(x.id));
  const n = (j.nodes || []).filter(x => x.kind !== 'talk' || x.busy).length;
  const left = clusterHead.firstChild; left.replaceChildren(el('span', '', 'Agent'));
  if (n) left.append(el('small', '', `在跑 ${n}`));
  clusterBox.classList.toggle('empty-cluster', !n);
  clusterJobs.translate = !n;
  if (!n) { clusterJobs.replaceChildren(el('div', 'empty', '没有在跑的 Agent')); return; }
  window.catboxCrew?.draw(null, clusterJobs, j, pickTalk);
}

// 临时进程：对话在后台起的（经 catbox-run 起或认领），对话闲了、没了自动收；没人认领的：甩到后台没登记的，只在猫窝列，点了才停
const shortPath = p => String(p || '').replace(/^\/Users\/[^/]+/, '~');
// ps 的已跑时长（[[dd-]hh:]mm:ss）→「跑了 3 天」
const ranFor = t => { const m = /^(?:(\d+)-)?(?:(\d+):)?(\d+):\d+$/.exec(t || ''); if (!m) return ''; const d = +m[1] || 0, h = +m[2] || 0, mi = +m[3]; return d ? `跑了 ${d} 天` : h ? `跑了 ${h} 小时` : `跑了 ${Math.max(1, mi)} 分钟`; };
function runRow({ title, parts, up, acts, log }) {
  const row = el('div', 'svc');
  if (up) row.dataset.up = '1';
  const what = el('div', 'what'), b = el('b', '', title); b.translate = false;
  const small = el('small');
  parts.filter(Boolean).forEach(([text, raw], i) => { if (i) small.append(' · '); const s = el('span', '', text); if (raw) s.translate = false; small.append(s); });
  what.append(b, small);
  const box = el('div', 'acts');
  for (const [text, job, cls = ''] of acts) {
    const btn = el('button', `btn sm ${cls}`, text); btn.type = 'button';
    btn.onclick = async () => { btn.disabled = true; btn.setAttribute('aria-busy', 'true'); try { await job(); } catch (e) { alert(e.message); } finally { btn.removeAttribute('aria-busy'); btn.disabled = false; } await drawProcs(); };
    box.append(btn);
  }
  row.append(el('span', 'lamp'), what, box);
  if (log) {
    const pre = el('pre', 'svclog'); pre.translate = false; pre.append(el('span', 'cb-loading')); row.append(pre);
    fetch(log).then(x => (x.ok ? x.json() : Promise.reject(new Error()))).then(x => { pre.textContent = x.text || ''; pre.scrollTop = pre.scrollHeight; }, () => { pre.textContent = '没连上，稍后再试'; pre.translate = true; });
  }
  return row;
}
function drawRuns(box, j) {
  box.replaceChildren();
  const ask = async (u, data) => { const x = await post(u, data); if (x?.error) throw new Error(x.error); };
  if (j?.runs?.length) {
    const g = el('section', 'group'), h = el('div', 'gname'); h.append(el('span', '', '临时进程')); g.append(h);
    for (const r of j.runs) {
      const key = `run/${r.id}`;
      g.append(runRow({
        title: r.name, up: r.up,
        parts: [[r.fromName, r.from !== 'catbox' || r.fromName !== '猫窝'], r.port ? [`端口 ${r.port}`] : null, [r.up ? '在跑' : '已退']],
        acts: [[r.up ? '停止' : '移除', () => ask('/api/runs/stop', { id: r.id })], [openLogs.has(key) ? '收起日志' : '日志', async () => { if (openLogs.has(key)) openLogs.delete(key); else openLogs.add(key); }]],
        log: openLogs.has(key) ? `/api/runs/log?id=${encodeURIComponent(r.id)}` : '',
      }));
    }
    box.append(g);
  }
  if (j?.orphans?.length) {
    const g = el('section', 'group'), h = el('div', 'gname'); h.append(el('span', '', '没人认领')); g.append(h);
    for (const o of j.orphans) {
      // 程序路径可能带空格（Windows 的 Program Files）：以 .exe 这类结尾的整段算程序，别的按第一个空格分
      const win = o.cmd.match(/^"?(.+?\.(?:exe|cmd|bat|com))"?(?:\s+(.*))?$/i);
      const [bin, rest] = win ? [win[1], win[2] || ''] : [o.cmd.split(/\s+/)[0], o.cmd.split(/\s+/).slice(1).join(' ')];
      g.append(runRow({
        title: [bin.split(/[\\/]/).pop(), rest].filter(Boolean).join(' ').slice(0, 140), up: true,
        parts: [o.cwd ? [shortPath(o.cwd), true] : null, [`${o.mb} MB`, true], [ranFor(o.since)]],
        acts: [['停止', () => ask('/api/runs/kill', { pid: o.pid })]],
      }));
    }
    box.append(g);
  }
}

let drawingProcs = null, procsAgain = false;
function drawProcs() {
  if (drawingProcs) { procsAgain = true; return drawingProcs; }
  drawingProcs = (async () => { do { procsAgain = false; await drawProcsOnce(); } while (procsAgain && activeTab === 'procs'); })().finally(() => { drawingProcs = null; });
  return drawingProcs;
}

async function drawProcsOnce() {
  const cards = $('cards'); cards.textContent = ''; cards.hidden = true;
  if (!clusterTimer) clusterTimer = setInterval(tickCluster, 2000);
  waitBody('procs');
  const [j, r] = await Promise.all([
    fetch(`/api/procs?id=${encodeURIComponent(scopeId)}`).then(x => (x.ok ? x.json() : null)).catch(() => null),
    fetch(`/api/runs?id=${encodeURIComponent(scopeId)}`).then(x => (x.ok ? x.json() : null)).catch(() => null),
  ]);
  await hiddenReady;
  if (activeTab !== 'procs') return;
  if (r?.runs) r.runs = r.runs.filter(x => !isHid(x.from));
  const body = $('body');
  if (!j && !r) { if (!body.querySelector('.svc, .cluster')) body.replaceChildren(offline(() => void drawProcs())); return; }
  body.textContent = '';
  body.append(liveGrp, clusterBox);
  drawDoing(); if (!lastData) void fillDoing();
  void tickCluster();
  const runsBox = el('div');
  body.append(runsBox);
  drawRuns(runsBox, r);
}


// 资源：上面一组是一次只能一段对话用的（Windows 实机、USB 手机、模拟器，core/locks.mjs 管锁），写谁占着、在干什么、多久、谁在排队，能强制放开；
// 下面是各对话共用的服务（按项目分组，原来在「进行中」）
let drawingRes = null, resAgain = false;
function drawRes() {
  if (drawingRes) { resAgain = true; return drawingRes; }
  drawingRes = (async () => { do { resAgain = false; await drawResOnce(); } while (resAgain && activeTab === 'res'); })().finally(() => { drawingRes = null; });
  return drawingRes;
}
const since = at => {
  const m = Math.max(0, Math.round((Date.now() - at) / 60000)), en = window.catboxLang === 'en';
  if (m < 1) return T0('刚刚');
  return m < 60 ? (en ? `${m} min` : `${m} 分钟`) : (en ? `${Math.floor(m / 60)} h ${m % 60} min` : `${Math.floor(m / 60)} 小时 ${m % 60} 分钟`);
};
// 点了启动：等它真起来（或起来就退了）再重画，最多半分钟
async function cameUp({ owner, name }) {
  for (const end = Date.now() + 30000; Date.now() < end; await new Promise(r => setTimeout(r, 300))) {
    const j = await fetch(`/api/procs?id=${encodeURIComponent(scopeId)}`).then(x => (x.ok ? x.json() : null)).catch(() => null), now = j?.services?.find(x => x.owner === owner && x.name === name);
    if (now && (now.up || !now.running)) return;
  }
}
async function drawResOnce() {
  const cards = $('cards'); cards.textContent = ''; cards.hidden = true;
  waitBody('res');
  const [lk, j, tr] = await Promise.all([
    fetch('/api/locks').then(x => (x.ok ? x.json() : null)).catch(() => null),
    fetch(`/api/procs?id=${encodeURIComponent(scopeId)}`).then(x => (x.ok ? x.json() : null)).catch(() => null),
    fetch('/api/tree').then(x => (x.ok ? x.json() : null)).catch(() => null),
  ]);
  await hiddenReady;
  if (activeTab !== 'res') return;
  if (j?.services) j.services = j.services.filter(s => !isHid(s.owner));
  const body = $('body');
  if (!lk && !j) { if (!body.querySelector('.svc')) body.replaceChildren(offline(() => void drawRes())); return; }
  body.textContent = '';
  const names = new Map((tr?.nodes || []).map(n => [n.id, n.name]));
  const who = raw => { const id = isHid(raw) ? '' : raw, b = el('button', 'btn sm link', id ? dispRoot(names.get(id) || id) : T0('别的进程')); b.type = 'button'; b.translate = !id; if (id) b.onclick = () => pickTalk(id); else b.disabled = true; return b; };
  const plain = t => { const x = el('span', '', t); x.translate = false; return x; };
  // 独享
  const held = new Map((lk?.locks || []).map(l => [l.name, l]));
  const list = [...(lk?.resources || [])];
  for (const name of held.keys()) if (!list.some(r => r.name === name)) list.push({ name, label: name });
  const own = el('section', 'group');
  own.append(el('div', 'gname', T0('独享')));
  if (!list.length) own.append(el('div', 'empty', T0('没有独享的资源')));
  for (const r of list) {
    const l = held.get(r.name), row = el('div', 'svc res');
    row.dataset.name = r.name;
    if (l?.holder) row.dataset.up = '1';
    const what = el('div', 'what');
    const title = el('b', '', r.label ? T0(r.label) : r.name); title.translate = false;
    const line = el('small', 'resline');
    if (l?.holder) {
      line.append(who(l.holder.chat), el('span', '', T0('在用')));
      if (l.holder.what && !isHid(l.holder.chat)) line.append(' · ', plain(l.holder.what));
      line.append(' · ', el('span', '', since(l.holder.since)));
      if (l.queue.length) { line.append(' · ', el('span', '', T0('在等'))); l.queue.forEach(q => line.append(who(q.chat))); }
    } else {
      if (r.note) line.append(el('span', '', T0(r.note)), ' · ');
      line.append(el('span', '', T0('空闲')));
      if (l?.queue?.length) { line.append(' · ', el('span', '', T0('在等'))); l.queue.forEach(q => line.append(who(q.chat))); }
    }
    what.append(title, line);
    const acts = el('div', 'acts');
    if (l?.holder) {
      const b = el('button', 'btn sm', T0('强制放开')); b.type = 'button';
      b.onclick = async () => {
        if (!confirm(T0('还被占着，强制放开后排队的会马上接着用，占着的那头可能正在半路。确定？'))) return;
        b.disabled = true; b.setAttribute('aria-busy', 'true');
        try { await postOk('/api/locks/give', { name: r.name, force: true }); } catch (e) { alert(T0(e.message)); }
        await drawRes();
      };
      acts.append(b);
    }
    row.append(el('span', 'lamp'), what, acts);
    own.append(row);
  }
  body.append(own);
  // 共用的服务
  const shared = el('div', 'resshared');
  shared.append(el('div', 'reshead', T0('共用服务')));
  body.append(shared);
  drawServices(shared, j);
  if (isPlatform) {
    const box = el('section', 'group maintenance');
    // 上一份先画着，取到新的原地换，不先塌成转圈
    if (maintenanceData) paintMaintenance(box, maintenanceData); else box.append(el('div', 'cb-loading'));
    shared.append(box);
    void refreshMaintenance(box);
  }
}

let maintenanceRequest = 0, maintenanceData = null;
async function refreshMaintenance(box = document.querySelector('.maintenance')) {
  if (!box) return;
  const request = ++maintenanceRequest;
  const data = await fetch('/api/maintenance').then(r => r.ok ? r.json() : null).catch(() => null);
  if (request !== maintenanceRequest || !box.isConnected || activeTab !== 'res') return;
  if (!data) { box.replaceChildren(el('div', 'gname', T0('维护服务')), offline(() => void refreshMaintenance(box))); return; }
  maintenanceData = data;
  paintMaintenance(box, data);
}
function paintMaintenance(box, data) {
  box.replaceChildren(el('div', 'gname', T0('维护服务')));
  for (const task of data.tasks || []) {
    const row = el('div', 'svc');
    if (data.enabled) row.dataset.up = '1';
    const what = el('div', 'what');
    what.append(el('b', '', T0(task.name)));
    const bits = [];
    if (task.running) bits.push(T0('执行中'));
    if (task.error) bits.push(T0('维护失败'));
    if (task.result?.stale) bits.push(T0('部分版本来源暂不可用'));
    const loc = document.documentElement.lang === 'en' ? 'en-US' : 'zh-CN';
    if (task.finishedAt) bits.push(`${T0('上次运行')} ${new Date(task.finishedAt).toLocaleString(loc, { hour12: false })}`);
    if (task.nextAt) bits.push(`${T0('下次运行')} ${new Date(task.nextAt).toLocaleString(loc, { hour12: false })}`);
    const detail = el('small', '', bits.join(' · ') || T0('尚未运行'));
    if (task.error) detail.title = task.error;
    detail.translate = false;
    what.append(detail);
    row.append(el('span', 'lamp'), what);
    box.append(row);
  }
}

// 各项目的服务：按项目分组，上级看得到下级所有的服务，每个项目一组，组名是项目名
function drawServices(body, j) {
  const groups = new Map();
  for (const s of j?.services || []) { if (!groups.has(s.owner)) groups.set(s.owner, []); groups.get(s.owner).push(s); }
  if (!groups.size) { const g = el('section', 'group'); g.append(el('div', 'empty', '这段对话没有服务')); body.append(g); return; }
  for (const [owner, list] of groups) {
    const grp = el('section', 'group');
    if (groups.size > 1) { const h = el('div', 'gname'), t = el('span', '', list[0].ownerName); if (owner !== 'catbox' || list[0].ownerName !== '猫窝') t.translate = false; h.append(t); grp.append(h); }
    for (const s of list) {
      const key = `${s.owner}/${s.name}`;
      const row = el('div', 'svc');
      if (s.up) row.dataset.up = '1';
      const what = el('div', 'what');
      const title = el('b', '', s.name);
      if (s.name !== '主服务' && s.name !== '对话服务') title.translate = false;
      what.append(title, el('small', '', [s.port ? `端口 ${s.port}` : '', s.up ? '在跑' : s.asleep ? '睡着' : '没在跑'].filter(Boolean).join(' · ')));
      const acts = el('div', 'acts');
      const act = (text, job, cls = '') => {
        const b = el('button', `btn sm ${cls}`, text);
        b.type = 'button';
        b.onclick = async () => {
          b.disabled = true; b.setAttribute('aria-busy', 'true');
          try { await job(); } catch (e) { alert(T0(e.message)); }
          await drawRes();
        };
        acts.append(b);
      };
      if (s.managed) {
        if (s.running) act('停止', () => postOk('/api/procs/stop', { owner: s.owner, name: s.name }));
        else if (!s.up) act('启动', async () => { await postOk('/api/procs/start', { owner: s.owner, name: s.name }); await cameUp(s); }, 'main');
        act(openLogs.has(key) ? '收起日志' : '日志', async () => { if (openLogs.has(key)) openLogs.delete(key); else openLogs.add(key); });
      }
      row.append(el('span', 'lamp'), what, acts);
      if (openLogs.has(key)) {
        const pre = el('pre', 'svclog'); pre.translate = false; pre.append(el('span', 'cb-loading'));
        row.append(pre);
        fetch(`/api/procs/log?owner=${encodeURIComponent(s.owner)}&name=${encodeURIComponent(s.name)}`)
          .then(r => (r.ok ? r.json() : Promise.reject(new Error())))
          .then(r => { pre.textContent = r.text || ''; pre.scrollTop = pre.scrollHeight; }, () => { pre.textContent = '没连上，稍后再试'; pre.translate = true; });
      }
      grp.append(row);
    }
    body.append(grp);
  }
}

let drawingLogs = null, logsAgain = false;
function drawLogs() {
  if (drawingLogs) { logsAgain = true; return drawingLogs; }
  drawingLogs = (async () => { do { logsAgain = false; await drawLogsOnce(); } while (logsAgain && activeTab === 'logs'); })().finally(() => { drawingLogs = null; });
  return drawingLogs;
}

async function drawLogsOnce() {
  const cards = $('cards'); cards.textContent = ''; cards.hidden = true;
  waitBody('logs');
  const j = await fetch(`/api/dev/logs?id=${encodeURIComponent(scopeId)}&level=${encodeURIComponent(logLevel)}`).then(r => (r.ok ? r.json() : null)).catch(() => null);
  if (activeTab !== 'logs') return;
  const body = $('body');
  if (!j) { if (!body.querySelector('.log-bar')) body.replaceChildren(offline(() => void drawLogs())); return; }
  body.textContent = '';
  const counts = j?.counts || { crash: 0, error: 0, settings: 0, warn: 0, total: 0 };
  const bar = el('div', 'log-bar');
  const pills = el('div', 'log-pills');
  const opts = [
    ['all', '全部', counts.total],
    ['crash', '崩溃', counts.crash],
    ['error', '错误', counts.error],
    ['settings', '设置', counts.settings],
    ['warn', '警告', counts.warn],
  ];
  for (const [k, label, n] of opts) {
    const b = el('button', `log-pill${k !== 'all' ? ` ${k}` : ''}`, '');
    b.type = 'button';
    b.setAttribute('aria-pressed', String(logLevel === k));
    b.append(el('span', '', label), el('small', '', String(n || 0)));
    b.onclick = () => { if (logLevel === k) return; logLevel = k; void drawLogs(); };
    pills.append(b);
  }
  bar.append(pills);
  body.append(bar);

  const grp = el('section', 'group');
  const items = j?.items || [];
  if (!items.length) {
    grp.append(el('div', 'empty', '暂无异常日志'));
    body.append(grp);
    return;
  }
  const lvlText = { crash: 'CRASH', error: 'ERROR', settings: window.catboxLang === 'en' ? 'SETTINGS' : '设置', warn: 'WARN' };
  const logSrcText = s => {
    const raw = String(s || '');
    if (window.catboxLang !== 'en') return raw;
    const map = { 'CatBox 外壳': 'CatBox App', 'CatBox 外壳 · 起停服务': 'CatBox App · Service', 'macOS 内存压力': 'macOS Memory Pressure', 'macOS 崩溃报告': 'macOS Crash Report', 'macOS 诊断报告': 'macOS Diagnostic Report', '界面': 'UI' };
    if (map[raw]) return map[raw];
    if (raw.startsWith('外壳 · ')) return `App · ${raw.slice(5)}`;
    return raw;
  };
  const renderLogMsg = raw => {
    const box = el('div', 'log-msg');
    const text = String(raw || '');
    const m = text.match(/^(.+) · (系统内存压力事件（Jetsam）)$/);
    if (m) {
      const fileSpan = el('span', '', m[1]); fileSpan.translate = false;
      const descSpan = el('span', '', T0(m[2]));
      box.append(fileSpan, ' · ', descSpan);
      return box;
    }
    box.textContent = text;
    box.translate = false;
    return box;
  };
  for (const it of items) {
    const row = el('div', `log-row ${it.level || 'warn'}`);
    const head = el('div', 'log-head');
    const badge = el('span', `log-badge ${it.level || 'warn'}`, lvlText[it.level] || 'WARN'); badge.translate = false;
    const src = el('span', 'log-src', logSrcText(it.source || it.file || '')); src.translate = false;
    const tm = el('span', 'log-time', it.at ? new Date(it.at).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '');
    tm.translate = false;
    head.append(badge, src, tm);
    row.append(head, renderLogMsg(it.message));
    if (it.detail) {
      row.classList.add('has-detail');
      const pre = el('pre', 'log-detail', it.detail); pre.translate = false; pre.hidden = true;
      row.onclick = () => { pre.hidden = !pre.hidden; row.classList.toggle('open', !pre.hidden); };
      row.append(pre);
    }
    grp.append(row);
  }
  body.append(grp);
}

// 统一数据事件推送（SSE）：操作或外部变更影响数据时原地局部热更新，零轮询、不刷新整页
// 取数据的各编一个号：回来时已经用上了更晚去取的那份，这份就不用（慢的旧结果不盖新的）；待办能单独取，跟整页的分开记
let askNo = 0, wholeNo = 0, todosNo = 0;
function takeWhole(no, j) {
  if (no < wholeNo) return false;
  wholeNo = no;
  lastData = no < todosNo ? { ...j, todos: lastData.todos, todosBroken: lastData.todosBroken } : j;
  todosNo = Math.max(no, todosNo);
  return true;
}
async function refreshDevPartial(kind) {
  const no = ++askNo;
  // 待办变了只取待办（几 KB），不把整页数据再取一遍：手机走远程时取得慢，超时就拿到离线存的旧数据，刚拍板的又画回待议
  if (kind === 'todos' && lastData) {
    const t = await fetch(`/api/dev/todos?id=${encodeURIComponent(scopeId)}&scope=1`).then(r => (r.ok ? r.json() : null)).catch(() => null);
    if (t && Array.isArray(t.todos)) {
      if (no < todosNo) return;
      todosNo = no;
      lastData = { ...lastData, todos: t.todos, todosBroken: t.todosBroken };
      if (activeTab === 'todo') drawTodo(lastData); else if (activeTab === 'procs') drawDoing();
      return;
    }
  }
  const j = await fetch(`/api/dev?id=${encodeURIComponent(scopeId)}`).then(r => (r.ok ? r.json() : null)).catch(() => null);
  if (j ? !takeWhole(no, j) : !lastData) return;
  if (kind === 'todos' && activeTab === 'todo') drawTodo(lastData);
  else if (kind === 'todos' && activeTab === 'procs') drawDoing();
  else if ((kind === 'tests' || kind === 'commits') && activeTab === 'tests') drawTests(lastData);
}

// 对话归档、恢复、移动、改名、新建了：汇总下级的各页整份重取（待办、定时、执行对话清单、进行中、数据库、日志）
async function chatsChanged() {
  dbList = null;
  await syncHidden();
  // 「任务」页只有定时，不读开发数据
  if (activeTab === 'run') return void redrawSched?.({ chats: true });
  await load();
}

const onDevEvent = (topic, d) => {
  if (topic === 'chats') void chatsChanged();
  else if (topic === 'commits' && isPlatform) void refreshDevPartial('commits');
  else if (topic === 'todos') void refreshDevPartial('todos');
  else if (topic === 'logs' && (isPlatform || !d.id || d.id === scopeId || d.id.startsWith(`${scopeId}.`)) && activeTab === 'logs') void drawLogs();
  else if (topic === 'tests' && (!d.id || d.id === scopeId)) void refreshDevPartial('tests');
  else if (topic === 'procs' && activeTab === 'procs') void drawProcs();
  else if (topic === 'procs' && activeTab === 'res') void drawRes();
  else if (topic === 'maintenance' && activeTab === 'res' && isPlatform) void refreshMaintenance();
  else if (topic === 'schedules' && activeTab === 'run') redrawSched?.();
  else if (topic === 'hidden' || (topic === 'tree' && !showHiddenChats)) {
    if (topic === 'hidden') showHiddenChats = d.show !== false;
    const was = [...hiddenIds].sort().join('\n');
    void syncHidden().then(() => {
      if (was === [...hiddenIds].sort().join('\n')) return;
      if (activeTab === 'todo' && lastData) drawTodo(lastData); else if (activeTab === 'run') redrawSched?.(); else if (activeTab === 'procs') void drawProcs(); else if (activeTab === 'res') void drawRes();
    });
  }
  else if ((topic === 'tools' || topic === 'skills') && activeTab === 'deps') void deps.render();
};
if (window.parent !== window && 'BroadcastChannel' in window) {
  new BroadcastChannel('catbox-events').onmessage = e => {
    const m = e.data;
    if (m?.topic) onDevEvent(m.topic, m.data || {});
  };
} else if (typeof EventSource !== 'undefined') {
  const es = new EventSource('/api/events');
  const parse = e => { try { return JSON.parse(e.data || '{}'); } catch { return {}; } };
  for (const topic of ['commits', 'todos', 'tests', 'procs', 'maintenance', 'logs', 'schedules', 'tools', 'skills']) {
    es.addEventListener(topic, e => onDevEvent(topic, parse(e)));
  }
}

function draw(j) {
  lastData = j;

  syncTabs();

  $('cards').hidden = activeTab !== 'tests';
  if (activeTab === 'todo') { drawTodo(j); bodyTab = 'todo'; }
  else if (activeTab === 'run') { void drawRun(); bodyTab = 'run'; }
  else if (activeTab === 'procs') void drawProcs();
  else if (activeTab === 'res') void drawRes();
  else if (activeTab === 'dbs') void drawDbs();
  else if (activeTab === 'logs') void drawLogs();
  else if (activeTab === 'deps') { waitBody('deps'); void deps.render(); }
  else { drawTests(j); bodyTab = 'tests'; }
}

async function load() {
  const no = ++askNo, url = `/api/dev?id=${encodeURIComponent(scopeId)}`;
  // 待办另取一份：别处只重取待办（refreshDevPartial），离线打开时整页那份是旧的，待办这份才是最后看到的样子。不等它：先画，后到的不一样再补
  const more = fetch(`/api/dev/todos?id=${encodeURIComponent(scopeId)}&scope=1`).then(r => (r.ok ? r.json() : null)).catch(() => null);
  const j = await fetch(url).then(r => (r.ok ? r.json() : null)).catch(() => null);
  // 读不到：画过的留着；还什么都没画就说没连上、能重试，不留白
  if (!j) { if (!lastData && !$('body').querySelector(':scope > :not(.cb-loading, .offline)')) $('body').replaceChildren(offline(() => void load())); return; }
  await hiddenReady;
  if (takeWhole(no, j)) draw(lastData);
  const t = await more;
  if (!Array.isArray(t?.todos) || no < todosNo || JSON.stringify(t.todos) === JSON.stringify(lastData?.todos)) return;
  lastData = { ...lastData, todos: t.todos, todosBroken: t.todosBroken };
  if (activeTab === 'todo') drawTodo(lastData);
}

function goTab(tab) {
  if (tab === activeTab) return;
  activeTab = tab;
  if (!isIncognito) try { localStorage.setItem(tabKey, activeTab); } catch { /* 忽略 */ }
  // 一打开停在「进行中」「资源」的没读过开发数据：别的页签照样要切得过去
  if (lastData) draw(lastData);
  else { syncTabs(); if (activeTab === 'procs') void drawProcs(); else if (activeTab === 'res') void drawRes(); else load(); }
}
$('subtabs').addEventListener('click', e => { const b = e.target.closest('button[data-tab]'); if (b && !b.hidden) goTab(b.dataset.tab); });
addEventListener('storage', e => { if (e.key !== GO_KEY || !e.newValue) return; const tab = takeGo(); if (tab) goTab(tab); });
// 读完之前转着、再点不重读
$('refresh').onclick = () => void runBusy($('refresh'), '', () => {
  if (activeTab === 'procs') return drawProcs();
  if (activeTab === 'res') return drawRes();
  if (activeTab === 'dbs') return drawDbs(true);
  if (activeTab === 'logs') return drawLogs();
  if (activeTab === 'deps') return deps.render({ refreshTools: true });
  return load();
});
syncTabs();
// 「进行中」「资源」「任务」「文档」不用等开发数据（测试、提交那些），直接画
if (activeTab === 'procs') void drawProcs(); else if (activeTab === 'run') void drawRun(); else if (activeTab === 'res') void drawRes(); else load();
