// 设置页四个 Tab：通用（皮肤/语言）、Agent（对话模型勾选 + 生图模型选择）、连接（设备、网页版、备份与仓库、各平台账号）、备份（存在哪、占多大、怎么涨、本地要备的数据各多大；页签编号仍是 data）。
import { queued } from '../../web/queued.js';
import { drawDevices } from './devices.js';
import { drawWebAccess } from './web-access.js';
import { drawHosts } from './hosts.js';
import { drawData } from './data.js';
import { mountTips } from './tip.js';
import { waitOff, waitOn } from './wait.js';
import { androidBridge, nativeCall, nativeHas, nativeSync } from '/android-bridge.js';
const MODES = [
  { key: '', name: '跟随系统', color: 'linear-gradient(135deg, #16171c 50%, #ffffff 50%)' },
  { key: 'dark', name: '黑夜', color: '#16171c' },
  { key: 'light', name: '光明', color: '#ffffff' },
];
const LANGS = [{ key: 'zh', name: '中文' }, { key: 'en', name: 'English' }];
const $ = id => document.getElementById(id);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const wire = new BroadcastChannel('catbox-theme');
const system = matchMedia('(prefers-color-scheme: dark)');

let activeTab = (() => { try { return localStorage.getItem('catbox-settings-tab') || 'general'; } catch { return 'general'; } })();
// 配过对的手机、平板跟电脑权限一样：设备、网页版、连接都能管。只有 Google 授权例外——谷歌授权完跳回电脑本机地址，手机上走不通
const onPhone = location.protocol === 'https:';
if (activeTab === 'devices') activeTab = 'conn';
// 地址带 #conn 之类直接打开那个页签（别的页面让用户来授权、登录时用）
if (['general', 'agent', 'conn', 'data'].includes(location.hash.slice(1))) activeTab = location.hash.slice(1);
if (!['general', 'agent', 'conn', 'data'].includes(activeTab)) activeTab = 'general';

// 点了要等服务的控件：等的时候转圈，再点不重复发；做完或失败了才放开
async function waiting(c, fn) {
  if (c.getAttribute('aria-busy')) return;
  c.setAttribute('aria-busy', 'true');
  try { return await fn(); } finally { c.removeAttribute('aria-busy'); drawHeld(); }
}
// 那一排里有按钮正在等：先不重画（一重画转圈就没了，还能再点一次），等它放开了再画
const heldDraws = new Set();
const heldBy = (id, draw) => !!$(id).querySelector('[aria-busy]') && !!heldDraws.add(draw);
function drawHeld() { const all = [...heldDraws]; heldDraws.clear(); for (const draw of all) draw(); }
let themeRead = false, mode = '', issueCard = true, lang = window.catboxLang || 'zh';
let chatModels = [];
let hiddenSet = new Set();
let agentInfo = null;
let integrations = null;
let updates = null, updatesLoaded = false, startingUpdate = '';
const updateChat = new URLSearchParams(location.search).get('id') || 'catbox';


const errOf = (r, j, fb = '没连上，稍后再试') => (window.catboxErr ? window.catboxErr(r.status, j?.error, j?.error ? '没成功，稍后再试' : fb) : (j?.error || fb));
const post = (u, got) => fetch(u, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' }, body: JSON.stringify(got) }).then(async r => { const j = await r.json().catch(() => null); return r.ok ? j : { ...(j && typeof j === 'object' ? j : {}), ok: false, error: errOf(r, j, '没连上，稍后再试') }; }, e => { if (!(e instanceof TypeError)) throw e; return { ok: false, error: '没连上，稍后再试' }; });
// 存设置没成（连不上、服务在重启）：说一声，页面上留着原来的值，不装作存好了
// 专有名词标了 translate=no、自动翻译不碰，里面夹的中文（「（本地）」「· 高」）先查对照表换好
const T = s => (window.catboxT ? window.catboxT(s) : s);
const sayFail = m => { const t = m || '没连上，稍后再试'; alert(window.catboxT ? window.catboxT(t) : t); };


// 读接口：没连上、服务出错回 null（跟「真的空」分得开）
const read = url => fetch(url).then(r => (r.ok ? r.json() : null)).catch(() => null);
// 没读到的那块：说一声、给重试，不画成空的或默认值（照着假的一点就把真的盖掉）
function failBox() {
  const box = el('div', 'empty load-fail'), again = el('button', 'pickbtn', '重试');
  again.type = 'button'; again.onclick = () => { box.replaceChildren(el('span', 'cb-loading inline')); void load().then(drawAll); };
  box.append(el('span', '', '没连上'), ' ', again);
  return box;
}

function syncSubtabFade() {
  const bar = $('subtabs');
  if (!bar) return;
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
  new MutationObserver(syncSubtabFade).observe($('subtabs'), { childList: true, subtree: true, characterData: true });
}
function syncTabs() {
  for (const b of $('subtabs').querySelectorAll('button[data-tab]')) {
    b.setAttribute('aria-selected', String(b.dataset.tab === activeTab));
  }
  $('pane-general').hidden = activeTab !== 'general';
  $('pane-agent').hidden = activeTab !== 'agent';
  $('pane-conn').hidden = activeTab !== 'conn';
  $('pane-data').hidden = activeTab !== 'data';
  syncSubtabFade();
  if (activeTab === 'data') void drawData();
  if (activeTab === 'conn') { void drawHosts(); void drawWebAccess(); void drawDevices(); }
}
window.addEventListener('message', e => {
  if (e.data?.catbox === 'settings-tab' && ['general', 'agent', 'conn', 'data'].includes(e.data.tab)) {
    activeTab = e.data.tab;
    try { localStorage.setItem('catbox-settings-tab', activeTab); } catch { /* 忽略 */ }
    syncTabs();
    if (/^sec-[a-z-]+$/.test(e.data.at || '')) reveal(e.data.at);
  }
});
// 滚到这一块：上面几块的数据还在读、会把它往下推，头两秒里跟着
function reveal(id) {
  const box = $(id), until = Date.now() + 2000;
  let y = -1;
  const step = () => { const top = Math.round(box.getBoundingClientRect().top); if (top !== y) { box.scrollIntoView({ block: 'start' }); y = Math.round(box.getBoundingClientRect().top); } if (Date.now() < until) timer = setTimeout(step, 150); };
  let timer = 0;
  for (const ev of ['wheel', 'touchstart', 'pointerdown', 'keydown']) addEventListener(ev, () => clearTimeout(timer), { once: true, passive: true });
  step();
}

$('subtabs').addEventListener('click', e => {
  const b = e.target.closest('button[data-tab]');
  if (!b || b.dataset.tab === activeTab) return;
  activeTab = b.dataset.tab;
  try { localStorage.setItem('catbox-settings-tab', activeTab); } catch { /* 忽略 */ }
  syncTabs();
});

mountTips();

// 对话里回车是发送还是换行：只记在这台设备上，点了就生效
function drawEnter() {
  const sends = catboxEnter.sends();
  $('enterkey').replaceChildren(...[[true, '发送', 'Shift+回车换行'], [false, '换行', '⌘ 或 Ctrl+回车发送']].map(([on, name, tip]) => {
    const b = el('button', 'pill', name); b.type = 'button'; b.title = tip; b.setAttribute('role', 'radio'); b.setAttribute('aria-checked', String(sends === on));
    b.onclick = () => { catboxEnter.pick(on); drawEnter(); };
    return b;
  }));
}
drawEnter();
function drawPrefs() {
  if (heldBy('modes', drawPrefs) || heldBy('langs', drawPrefs)) return;
  const now = mode || '';
  $('modes').replaceChildren(...MODES.map(m => {
    const b = el('button', 'pill'); b.type = 'button'; b.setAttribute('role', 'radio'); b.setAttribute('aria-checked', String(now === m.key));
    const sw = el('span', 'swatch'); sw.style.background = m.color;
    b.append(sw, el('span', '', m.name));
    b.onclick = () => waiting(b, async () => {
      const r = await post('/api/theme', { mode: m.key }).catch(() => null);
      if (!r || r.error) { sayFail(r?.error); return; }   // 没存上：留着原来的，能再点
      mode = m.key; $('theme').href = `/theme.css?t=${Date.now()}`; wire.postMessage('changed'); drawPrefs();
    });
    return b;
  }));
  // 回复末尾要不要出「提交问题」的卡片
  const ic = $('issuecard');
  if (!ic.getAttribute('aria-busy')) { ic.checked = issueCard; ic.disabled = !themeRead; }   // 没读到之前不知道是开是关，先不让拨
  ic.onchange = () => waiting(ic, async () => {
    ic.disabled = true;
    const r = await post('/api/theme', { issueCard: ic.checked }).catch(() => null);
    if (!r || r.error) sayFail(r?.error); else { issueCard = r.issueCard !== false; wire.postMessage('changed'); }
    ic.checked = issueCard; ic.disabled = false;
  });
  $('langs').replaceChildren(...LANGS.map(l => {
    const b = el('button', 'pill'); b.type = 'button'; b.setAttribute('role', 'radio'); b.setAttribute('aria-checked', String(lang === l.key));
    const t = el('span', '', l.name); t.translate = false;
    b.append(t);
    b.onclick = async () => {
      if (lang === l.key || b.getAttribute('aria-busy')) return;
      b.setAttribute('aria-busy', 'true');
      const r = await post('/api/theme', { lang: l.key }).catch(() => null);
      if (!r || r.error) { b.removeAttribute('aria-busy'); drawHeld(); sayFail(r?.error); return; }   // 没存上：按钮放开、语言不变，能再点
      lang = l.key; b.removeAttribute('aria-busy'); drawHeld(); drawPrefs();   // 存好了就放开：外壳可能要等对话里没处理完的录音、附件才重载
      wire.postMessage('lang'); if (window.top === window) location.reload();
    };
    return b;
  }));
}

// 上下文窗口：一个通用值。选「默认」就是各家自己定；选「自定」才出来滑杆（10 万到 100 万、一格 5 万），松手才存。各家照自己能用的最多截断
const WIN_STEP = 50000, WIN_MIN = 100000, WIN_KEEP = 'catbox-window-last';
const winName = w => ((window.catboxLang || lang) === 'en' ? (w >= 1000000 ? `${w / 1000000}M` : `${Math.round(w / 1000)}K`) : `${w / 10000} 万`);
const winAt = i => WIN_MIN + (+i - 1) * WIN_STEP;
const posOf = w => Math.min(19, Math.max(1, Math.round((w - WIN_MIN) / WIN_STEP) + 1));
const lastWin = () => { try { return +localStorage.getItem(WIN_KEEP) || 300000; } catch { return 300000; } };
async function saveWindow(w) {
  if (w) try { localStorage.setItem(WIN_KEEP, String(w)); } catch { /* 忽略 */ }
  const saved = await post('/api/agents', { window: w }).catch(() => null);
  if (!saved || saved.error) sayFail(saved?.error); else agentInfo = { ...agentInfo, ...saved };
  drawWindows();
}
function drawWindows() {
  if (heldBy('winmode', drawWindows)) return;
  const box = $('windows'), out = $('winval'), now = agentInfo?.window || 0;
  $('winmode').replaceChildren(...[['默认', 0], ['自定', 1]].map(([name, own]) => {
    const b = el('button', 'pill', name); b.type = 'button'; b.setAttribute('role', 'radio'); b.setAttribute('aria-checked', String(!!own === !!now));
    b.onclick = () => { if (!!own !== !!now) void waiting(b, () => saveWindow(own ? winAt(posOf(lastWin())) : 0)); };
    return b;
  }));
  $('winrow').hidden = !now;
  box.value = String(posOf(now || lastWin())); out.textContent = winName(winAt(box.value));
  const paint = () => box.style.setProperty('--fill', `${((box.value - box.min) / (box.max - box.min)) * 100}%`);
  paint();
  box.oninput = () => { out.textContent = winName(winAt(box.value)); paint(); };
  box.onchange = () => saveWindow(winAt(box.value));
}

// 额度用完时：停下 / 等恢复后接着做（默认）/ 换备用模型。备用模型是一张有先后的列表：排前面的先用，能加、能删、能上下挪；加的那个在弹窗里选（盖在整个 App 上），没列的绝不自动用
const LIMIT_MODES = [{ key: 'stop', name: '停下' }, { key: 'wait', name: '等恢复后接着做' }, { key: 'switch', name: '换备用模型' }];
const limitOf = () => agentInfo?.onLimit || { mode: 'wait', fallbacks: [] };
async function saveLimit(patch) {
  const saved = await post('/api/agents', { onLimit: patch }).catch(() => null);   // 只发改的那样，别的由服务端留着
  if (!saved || saved.error) sayFail(saved?.error);
  if (saved?.onLimit) agentInfo = { ...agentInfo, onLimit: saved.onLimit };
  drawLimit();
}
function drawLimit() {
  if (heldBy('limit-modes', drawLimit)) return;
  const { mode, fallbacks } = limitOf();
  $('limit-modes').replaceChildren(...LIMIT_MODES.map(m => {
    const b = el('button', 'pill', m.name); b.type = 'button'; b.setAttribute('role', 'radio'); b.setAttribute('aria-checked', String(mode === m.key));
    b.onclick = () => { if (mode !== m.key) void waiting(b, () => saveLimit({ mode: m.key })); };
    return b;
  }));
  $('limit-backups').hidden = $('limit-tip').hidden = mode !== 'switch';
  const T = s => window.catboxT?.(s) || s, say = raw => {
    const i = raw.lastIndexOf('|'), k = i > 0 ? raw.slice(0, i) : raw, ef = i > 0 ? raw.slice(i + 1) : '', m = chatModels.find(x => `${x.agent}:${x.model}` === k);
    return `${m ? `${T(m.group)} · ${T(m.name)}` : k}${ef ? ` · ${T(window.catboxPicker?.EFFORT?.[ef] || ef)}` : ''}`;
  };
  $('limit-list').replaceChildren(...fallbacks.map((raw, at) => {
    const li = el('li'), name = el('span', 'bk-name', say(raw)); name.translate = false;
    // 挪、删都发整张新的；存着的时候几个钮都按不动，存完照服务端的重画
    const act = (mark, label, off, next) => {
      const b = el('button', '', mark); b.type = 'button'; b.translate = false; b.disabled = off; b.title = T(label); b.setAttribute('aria-label', `${T(label)}：${name.textContent}`); b.dataset.act = label;
      b.onclick = async () => {
        for (const x of $('limit-list').querySelectorAll('button')) x.disabled = true;
        const list = next([...fallbacks]); await saveLimit({ fallbacks: list });
        // 键盘接着挪：焦点跟着那一行走，钮按不动了（到头了）换旁边那个
        const row = $('limit-list').children[list.indexOf(raw)], to = row?.querySelector(`[data-act="${label}"]:not(:disabled)`) || row?.querySelector('button:not(:disabled)'); to?.focus();
      };
      return b;
    };
    const swap = (l, a, c) => { [l[a], l[c]] = [l[c], l[a]]; return l; };
    li.append(name, act('↑', '往前挪', at === 0, l => swap(l, at, at - 1)), act('↓', '往后挪', at === fallbacks.length - 1, l => swap(l, at, at + 1)), act('×', '删掉', false, l => l.filter((_, n) => n !== at)));
    return li;
  }));
  if (!fallbacks.length) $('limit-list').append(el('li', 'none', '还没有备用模型'));
  $('limit-pick').onclick = () => window.parent.postMessage({ catbox: 'popup', title: window.catboxT ? window.catboxT('添加备用模型') : '添加备用模型', url: new URL('fallback.html', location.href).pathname }, '*');
}
new BroadcastChannel('catbox-fallbacks').onmessage = e => { if (e.data?.onLimit) { agentInfo = { ...agentInfo, onLimit: e.data.onLimit }; drawLimit(); } };

// 排队存，每次存那一刻的样子；存着的时候不拿重取的清单盖掉还没存的勾选，存完再对一次。没存上就说一声、照服务端的来
let savingHidden = 0, hiddenLine = Promise.resolve();
function saveHidden() {
  savingHidden++;
  hiddenLine = hiddenLine.then(async () => {
    const saved = await post('/api/agents/models', { hidden: [...hiddenSet] }).catch(() => null);
    savingHidden--;
    if (!saved || saved.error) sayFail(saved?.error);
    if (!savingHidden) await refreshChatModels(!saved || !!saved.error);
  });
  return hiddenLine;
}

function updatedAgo(at) {
  if (!at) return '—';
  const hours = Math.floor(Math.max(0, Date.now() - at) / 3600e3);
  const format = new Intl.RelativeTimeFormat(window.catboxLang === 'en' ? 'en' : 'zh', { numeric: 'auto' });
  return hours >= 24 ? format.format(-Math.floor(hours / 24), 'day') : hours ? format.format(-hours, 'hour') : T('刚刚');
}
// 每家那一行右边：有新版才出更新按钮；展开了里面写版本
function paintUpdates() {
  const versions = updates?.versions?.agents || {};
  for (const box of document.querySelectorAll('[data-agent-state]')) {
    const agent = box.dataset.agentState, v = versions[agent] || {}, last = updates?.agents?.[agent];
    const thisRunning = last?.running || startingUpdate === agent;
    box.replaceChildren();
    if (!updatesLoaded || !box.hasAttribute('data-agent-upgradable')) continue;
    // 上次点的更新没成：写在这，原因放悬停提示里（经过发起的对话也收得到）
    if (last?.ok === false && !thisRunning) { const bad = el('span', 'ag-version-stale', T('更新失败')); bad.title = T(last.error || ''); box.append(bad); }
    if (thisRunning || v.canUpdate) {
      const button = updateButton(agent);
      button.disabled = !!(thisRunning || updates?.running || startingUpdate);
      button.textContent = T(thisRunning ? '更新中' : '更新');
      if (!thisRunning) button.title = `${T('有新版')} ${v.latest || ''}`.trim();
      box.append(button);
    }
  }
  for (const box of document.querySelectorAll('[data-agent-version]')) {
    if (!updatesLoaded) { box.replaceChildren(el('span', 'cb-loading inline')); continue; }
    const v = versions[box.dataset.agentVersion] || {};
    const fact = (label, value, at) => {
      const span = el('span'), datum = el('span', 'ag-version-value', value || '—'); datum.translate = false;
      span.append(el('span', '', T(label)), datum); if (at) span.title = new Date(at).toLocaleString();
      return span;
    };
    const newest = v.current && v.latest && !v.canUpdate && !v.stale;
    box.replaceChildren(fact('当前版本', v.current), ...(newest ? [el('span', 'ag-version-status', T('已是最新'))] : [fact('最新版本', v.latest, v.latestAt)]), fact('上次更新', updatedAgo(v.installedAt), v.installedAt));
    if (v.stale) box.append(el('span', 'ag-version-stale', T('版本来源暂不可用')));
  }
}
let updatesRequest = 0;
async function loadUpdates() {
  const request = ++updatesRequest;
  const next = await fetch('/api/agents/update').then(r => r.ok ? r.json() : null).catch(() => null);
  if (request !== updatesRequest) return;
  if (next) updates = next;
  updatesLoaded = true;
  paintUpdates();
}
let modelsRequest = 0;
async function refreshChatModels(force = false) {
  if (savingHidden) return;
  const request = ++modelsRequest;
  const next = await fetch('/api/agents/models').then(r => r.ok ? r.json() : null).catch(() => null);
  if (savingHidden || request !== modelsRequest) return;
  if (!Array.isArray(next?.models) || document.getElementById('pane-agent').dataset.wait) return;
  const models = list => JSON.stringify(list.map(({ enabled, ...m }) => m));
  const hidden = next.hidden || [];
  if (!force && models(next.models) === models(chatModels) && hidden.length === hiddenSet.size && hidden.every(key => hiddenSet.has(key))) return;
  chatModels = next.models;
  hiddenSet = new Set(hidden);
  drawChatModels();
}
// 别处（另一台设备、另一个窗口）改了 Agent 的设置：重取重画；这边正在存的不打断，存完自己会对上
let agentSeq = 0;
async function refreshAgents() {
  const seq = ++agentSeq, got = await read('/api/agents');
  if (!got || seq !== agentSeq || document.querySelector('#pane-agent [aria-busy="true"]')) return;
  if (JSON.stringify(got) === JSON.stringify(agentInfo)) return;
  agentInfo = got; drawAgentPane();
}
function updateEvent(topic, data) {
  if (topic === 'agent-update') void loadUpdates();
  if (topic === 'self-update') void loadSelf();
  if (topic === 'addons') void loadAddons();
  if (topic === 'android-update') void loadAppUpdate();
  if (topic === 'usage' && data?.agent === 'models') void refreshChatModels();
  if (topic === 'agents') void refreshAgents();
  if (topic === 'theme') void loadTheme().then(() => { $('theme').href = `/theme.css?t=${Date.now()}`; drawPrefs(); });
}
if (window.parent !== window && 'BroadcastChannel' in window) {
  new BroadcastChannel('catbox-events').onmessage = e => updateEvent(e.data?.topic, e.data?.data);
} else if (typeof EventSource !== 'undefined') {
  const source = new EventSource('/api/events');
  source.addEventListener('agent-update', () => updateEvent('agent-update'));
  source.addEventListener('self-update', () => updateEvent('self-update'));
  source.addEventListener('addons', () => updateEvent('addons'));
  source.addEventListener('android-update', () => updateEvent('android-update'));
  source.addEventListener('theme', () => updateEvent('theme'));
  source.addEventListener('agents', () => updateEvent('agents'));
  source.addEventListener('usage', e => { try { updateEvent('usage', JSON.parse(e.data)); } catch { /* 忽略损坏的事件 */ } });
}
// 猫窝自己的版本：有新版显示提醒和更新按钮；代码换好、服务还没换新的给重启按钮
let selfRequest = 0, selfStarting = false, selfPoll = 0;
async function loadSelf() {
  const request = ++selfRequest, v = await read('/api/update');
  if (request !== selfRequest) return;
  const box = $('self-version'), plain = text => { const e = el('span', '', text); e.translate = false; return e; };
  if (!v) { const again = el('button', 'pickbtn', '重试'); again.type = 'button'; again.onclick = () => { box.replaceChildren(el('span', 'cb-loading inline')); void loadSelf(); }; box.replaceChildren(el('span', '', '没连上'), again); return; }
  if (v.source) { box.replaceChildren(el('span', '', '开发版')); return; }
  const now = el('b', 'storesize', v.current || '—'); now.translate = false;
  box.replaceChildren(now);
  const up = v.upgrade, busy = selfStarting || v.running, waits = v.restarting || (up?.active && up.phase === 'wait');
  clearTimeout(selfPoll);
  if (up?.active) selfPoll = setTimeout(() => void loadSelf(), 3000);   // Agent 边做边写到哪了
  if (busy || waits) {
    box.append(el('span', 'cb-loading inline'), el('span', '', waits ? '等对话空下来重启' : up?.phase === 'repair' ? '重启好了，在收尾' : '更新中'));
    if (up?.active && up.by) {
      const who = el('span', 'note'); who.append(plain(up.by), ' ', el('span', '', up.step ? '正在做：' : '正在查这台电脑的情况'));
      if (up.step) who.append(plain(up.step));
      box.append(who);
    }
  }
  else if (v.available) {
    const go = el('button', 'ag-update', '更新'), tip = el('span'), notes = el('a', '', '更新内容');
    go.type = 'button'; go.onclick = startSelfUpdate;
    tip.append(el('span', '', '有新版'), ' ', plain(v.latest));
    notes.href = v.url; notes.target = '_blank'; notes.rel = 'noopener';
    box.append(tip, go, notes);
    if (v.hand) { const by = el('span', 'note'); by.append(el('span', '', '更新由它来做：'), plain(v.hand), el('span', '', '。先查清这台电脑的情况、写好方案再动手，中间不停下来问权限，会用一些额度')); box.append(by); }
  } else if (v.error) {
    // 代码换好了、后面没做完：再点一次接着做
    const go = el('button', 'pickbtn', '重试'); go.type = 'button'; go.onclick = startSelfUpdate; box.append(go);
  } else if (v.needsRestart) {
    const go = el('button', 'pickbtn', '重启服务'); go.type = 'button';
    go.onclick = () => { try { void window.parent.catboxRelaunch('services'); } catch { /* 不在外壳里 */ } };
    box.append(el('span', '', '重启后用上新版'), go);
  } else if (v.latest && !v.stale) box.append(el('span', 'ag-version-status', '已是最新'));
  if (up?.hasPlan && (busy || waits || ['done', 'failed', 'ask'].includes(up.phase))) box.append(planBox(up, busy || waits));
  if (busy || waits) return;
  if (v.ask) { const q = el('span', 'note'); q.append(el('b', '', '要你定一件事'), ' ', plain(v.error)); box.append(q); }
  else if (v.error) { const bad = el('span', 'bad', '更新失败'); bad.title = T(v.error); box.append(bad, helpButton(T(`更新猫窝没做完：${v.error}`)), el('span', 'note', v.error)); }
  else if (v.appOld) {
    // 猫窝本身是新的，只差外壳：照常能用，想换再点
    const go = el('button', 'pickbtn', '重试'); go.type = 'button'; go.onclick = startSelfUpdate;
    const why = el('span', 'note'); why.append(el('span', '', /^重启以后/.test(v.appOld) ? '猫窝已经是新版、能照常用，还有几步没做完' : '猫窝能照常用，只有桌面外壳没换新'), ' ', plain(v.appOld)); box.append(go, why);
  }
  if (v.stale) box.append(el('span', 'bad', '版本来源暂不可用'));
}
// Agent 写的升级方案，点开看；做完了最上面是它说的结果
let planOpen = false;
function planBox(up, live) {
  const d = el('details', 'selfplan'), text = el('div', 'md'); text.translate = false;
  d.append(el('summary', '', live ? '看升级方案' : '上次更新的记录'));
  if (!live && up.summary) { const said = el('p', '', up.summary); said.translate = false; d.append(said); }
  d.append(text);
  const fill = async () => { if (!text.textContent) text.replaceChildren(el('span', 'cb-loading inline')); const [j, m] = await Promise.all([read('/api/update/plan'), import('../context/md.js').catch(() => null)]);
    if (!j || !m) { text.textContent = T('没连上，稍后再试'); return; }
    text.innerHTML = m.md(j.text, () => '');   // Agent 写的当外来内容：原始 HTML 照字面显示，图片不去取
    text.onclick = e => m.followLink(e);
  };
  d.ontoggle = () => { planOpen = d.open; if (d.open) void fill(); };
  d.open = planOpen;
  return d;
}
// 猫窝里叫不动 Agent 时：复制一段求助的话，用户贴给平时用的命令行 Agent（lib/rescue.mjs）
function helpButton(problem) {
  const b = el('button', 'pickbtn', '让 AI 来修'); b.type = 'button'; b.title = T('复制一段话，发给你平时用的命令行 Agent（Claude Code、Codex 这类）');
  b.onclick = () => waiting(b, async () => {
    const j = await read(`/api/rescue?${new URLSearchParams({ problem, lang: window.catboxLang === 'en' ? 'en' : 'zh' })}`);
    const ok = !!j?.text && await navigator.clipboard.writeText(j.text).then(() => true, () => false);
    b.textContent = T(ok ? '已复制，发给命令行 Agent' : '没复制上');
  });
  return b;
}
async function startSelfUpdate() {
  if (selfStarting) return;
  selfStarting = true;
  void loadSelf();
  const r = await post('/api/update', { id: updateChat });
  selfStarting = false;
  if (!r?.ok) sayFail(r?.error);
  await loadSelf();
}
// 别人做的模板和技能：贴 GitHub 链接装；装着的列在下面，能更新、移除（第一下变「确认移除」，4 秒内再点才移除）
let addonRequest = 0, addonAsked = null;   // 这一页点了、还没等到结果的那件事：{ key, taken }，taken 是电脑收下了
async function loadAddons() {
  const request = ++addonRequest, v = await read('/api/addons');
  if (request !== addonRequest) return;
  const box = $('addon-list'), add = $('addon-add'), busy = v?.job;
  if (!v) { const again = el('button', 'pickbtn', '重试'); again.type = 'button'; again.onclick = () => { box.replaceChildren(el('span', 'cb-loading inline')); void loadAddons(); }; box.replaceChildren(el('span', '', '没连上'), again); return; }
  const adding = busy?.what === 'install';
  add.textContent = T(adding ? '正在安装…' : '安装'); add.disabled = !!busy; $('addon-url').disabled = !!busy;
  if (adding) add.setAttribute('aria-busy', 'true'); else add.removeAttribute('aria-busy');
  // 收下了、现在又没有在做的：就是完了。结果不是它的（服务重启过、别处又做了一件）说一声，不留着挡后面的
  if (!busy && addonAsked?.taken) {
    const { key } = addonAsked, last = v.last && `${v.last.what} ${v.last.target}` === key ? v.last : null;
    addonAsked = null;
    if (!last) sayFail('没拿到结果，看看下面的列表里有没有'); else if (!last.ok) sayFail(last.error); else if (last.what === 'install') $('addon-url').value = '';
  }
  box.replaceChildren(...(v.items || []).map(x => {
    const key = `${x.kind}:${x.id}`, mine = busy?.target === key ? busy.what : '';
    const row = el('div', 'addon-row'), who = el('div', 'addon-who'), acts = el('div', 'addon-acts');
    const name = el('b', '', (window.catboxLang === 'en' && x.nameEn) || x.name), from = el('a', '', x.slug);
    name.translate = from.translate = false; from.href = x.url; from.target = '_blank'; from.rel = 'noopener';
    who.append(name, el('span', 'addon-kind', x.kind === 'template' ? '模板' : '单个技能'), from);
    if (x.official) acts.append(el('span', 'ag-version-status', '官方'));
    else if (x.available || mine === 'update') {
      const go = el('button', 'ag-update', mine === 'update' ? '更新中' : '有新版 · 更新'); go.type = 'button'; go.disabled = !!busy;
      if (mine === 'update') go.setAttribute('aria-busy', 'true');
      go.onclick = () => addonDo('update', key); acts.append(go);
    }
    const off = el('button', 'pickbtn', mine === 'remove' ? '正在移除…' : '移除'); off.type = 'button'; off.disabled = !!busy;
    if (mine === 'remove') off.setAttribute('aria-busy', 'true');
    off.onclick = () => {
      if (off.classList.contains('sure')) return void addonDo('remove', key);
      off.classList.add('sure'); off.textContent = T('确认移除');
      setTimeout(() => { if (off.isConnected && !off.disabled) { off.classList.remove('sure'); off.textContent = T('移除'); } }, 4000);
    };
    acts.append(off); row.append(who, acts);
    return row;
  }));
}
async function addonDo(what, target) {
  if (addonAsked) return;
  addonAsked = { key: '', taken: false };
  const at = what === 'install' ? $('addon-add') : document.activeElement;
  at?.setAttribute?.('aria-busy', 'true');
  const r = await post(`/api/addons/${what}`, what === 'install' ? { url: target } : { key: target });
  if (r?.ok) addonAsked = { key: `${what} ${r.target}`, taken: true };   // 链接写法不一，认服务端认出来的仓库
  else { addonAsked = null; at?.removeAttribute?.('aria-busy'); sayFail(r?.error); }
  await loadAddons();
}
$('addon-form').onsubmit = e => { e.preventDefault(); const url = $('addon-url').value.trim(); if (url) void addonDo('install', url); else $('addon-url').focus(); };
function updateButton(agent) {
  const button = el('button', 'ag-update');
  button.type = 'button';
  button.dataset.agentUpdate = agent;
  button.onclick = async e => {
    e.preventDefault();   // 在那一行里：点更新不顺带展开、收起
    if (startingUpdate || updates?.running) return;
    startingUpdate = agent;
    paintUpdates();
    try {
      const result = await post('/api/agents/update', { id: updateChat, agent });
      if (!result?.ok) sayFail(result?.error);
      await loadUpdates();
    } finally {
      startingUpdate = '';
      paintUpdates();
    }
  };
  return button;
}

// 一家 Agent 一行：名字下面写着在用哪几个模型，点开是版本和每个模型的勾选；展开着哪几家，刷新后照旧
const OPEN_KEEP = 'catbox-settings-agents';
const openAgents = new Set((() => { try { return JSON.parse(sessionStorage.getItem(OPEN_KEEP)) || []; } catch { return []; } })());
function drawChatModels() {
  const box = $('chat-models');
  box.textContent = '';
  if (!chatModels.length) {
    box.append(el('div', 'empty', '暂无可用模型'));
    return;
  }
  const groups = new Map();
  for (const m of chatModels) {
    if (!groups.has(m.agent)) groups.set(m.agent, { agent: m.agent, name: m.group || m.agent, list: [] });
    groups.get(m.agent).list.push(m);
  }
  for (const g of groups.values()) {
    const card = el('details', 'ag'), head = el('summary', 'ag-head'), left = el('div', 'ag-who'), state = el('span', 'ag-state');
    const title = el('b', '', T(g.name)), using = el('small'); title.translate = using.translate = false;
    left.append(title, using);
    card.open = openAgents.has(g.agent);
    card.ontoggle = () => { if (card.open) openAgents.add(g.agent); else openAgents.delete(g.agent); try { sessionStorage.setItem(OPEN_KEEP, JSON.stringify([...openAgents])); } catch { /* 忽略 */ } };
    const canUpgrade = ['claude', 'codex', 'antigravity'].includes(g.agent);
    state.dataset.agentState = g.agent; state.toggleAttribute('data-agent-upgradable', canUpgrade);
    head.append(left, state); card.append(head);
    if (canUpgrade || agentInfo?.agents?.some(a => a.id === g.agent && a.builtin)) {
      const versions = el('div', 'ag-version'); versions.dataset.agentVersion = g.agent; card.append(versions);
    }
    const wrap = el('div', 'ag-models'), checks = [];
    const syncChecks = () => {
      const on = checks.filter(([input]) => input.checked);
      for (const [input] of checks) input.disabled = input.checked && on.length === 1;
      using.textContent = on.map(([, name]) => name).join(window.catboxLang === 'en' ? ', ' : '、');
    };
    for (const m of g.list) {
      const key = `${m.agent}:${m.model}`;
      const label = el('label', 'model-check');
      const check = el('input');
      check.type = 'checkbox';
      check.checked = !hiddenSet.has(key);
      const nm = el('span', '', T(m.name)); nm.translate = false;
      label.append(nm, check);
      checks.push([check, nm.textContent]);
      check.onchange = () => {
        if (check.checked) hiddenSet.delete(key); else hiddenSet.add(key);
        syncChecks();
        void saveHidden();
      };
      wrap.append(label);
    }
    syncChecks();
    card.append(wrap);
    box.append(card);
  }
  paintUpdates();
}

// 生图：一家一行，右边下拉选用哪个
function drawImageModels() {
  const box = $('image-models');
  box.textContent = '';
  const imgMap = agentInfo?.imageModels || {};
  const names = new Map([['local', '本地 (Z-Image)'], ...(agentInfo?.agents || []).map(a => [a.id, a.name || a.id])]);
  // 没装的那几家不列
  const ids = Object.keys(imgMap).filter(id => Array.isArray(imgMap[id]) && imgMap[id].length && (!agentInfo?.imageAgents || agentInfo.imageAgents.includes(id)));
  if (!ids.length) {
    box.append(el('div', 'empty', '暂无生图模型'));
    return;
  }
  const imgEffort = ef => ((window.catboxLang || lang) === 'en' ? (ef === 'medium' ? 'Medium' : 'High') : (ef === 'medium' ? '中' : '高'));
  for (const ag of ids) {
    const list = imgMap[ag];
    const cur = agentInfo?.imageTune?.[ag] || { model: list[0], effort: 'high' };
    const row = el('div', 'gen-row img-row'), name = el('h3', '', T(names.get(ag) || ag)), label = el('div', 'gen-label'); name.translate = false;
    label.append(name); row.append(label);
    // 第一个模型支持高/中两档，其余模型默认高档
    const choices = list.flatMap((m, at) => (at ? [{ model: m, effort: 'high', label: m }] : ['high', 'medium'].map(effort => ({ model: m, effort, label: `${m} · ${imgEffort(effort)}` }))));
    const now = Math.max(0, choices.findIndex(c => c.model === cur.model && c.effort === (cur.effort || 'high')));
    const pick = el('select', 'picksel'); pick.translate = false; pick.setAttribute('aria-label', name.textContent);
    pick.append(...choices.map((c, at) => { const o = el('option', '', c.label); o.value = String(at); o.selected = at === now; return o; }));
    pick.onchange = () => waiting(pick, async () => {
      const c = choices[+pick.value]; pick.disabled = true;
      const saved = await post('/api/agents', { imageTune: { [ag]: { model: c.model, effort: c.effort } } }).catch(() => null);
      if (!saved || saved.error) sayFail(saved?.error); else agentInfo = saved;
      drawImageModels();
    });
    row.append(pick);
    box.append(row);
  }
}

// 备份与仓库：备份存到哪在这里直接选（Drive / 文件夹 / 整机备份，core/backup-target.mjs），没选就标红；代码仓库交给猫窝的 Agent 帮着配
const KEEP_TEXT = '定时增量快照，两天内的都留着，一个月内每天、三个月内每周、再往前每月一张永久保留';
let picking = false, pickErr = '', pickKind = '', pickFolder = '';
function backupRow(b) {
  const kind = b.kind || 'none';
  const val = kind === 'drive' ? `Google Drive · CatBox/snapshots/ · ${T(KEEP_TEXT)}`
    : kind === 'folder' ? `${b.folder}/catbox-snapshots/ · ${T(KEEP_TEXT)}`
    : kind === 'timemachine' ? T('Time Machine 等整机备份') : T('还没有备份');
  const first = b.configured && kind !== 'timemachine' && !b.made;   // 往这个地方一张都没拍成过：不亮绿
  const [dot, status] = !b.configured ? ['bad', kind === 'drive' ? '缺授权' : '未配置']
    : first ? ['warn', b.running ? '正在拍第一张' : '还没拍成过']
    : b.last ? [b.last.ok ? 'on' : 'warn', b.last.ok ? `上次 ${when(b.last.at)}` : b.last.stale ? '很久没拍' : '上次失败'] : ['on', kind === 'timemachine' ? '由整机备份负责' : '已连接'];
  return { kind: 'backup', title: '数据备份', dot, status, val: b.last && !b.last.ok && b.last.error && !(first && b.running) ? b.last.error : val };
}
let pickBusy = false;
async function pickBackup(kind, folder = '') {
  if (pickBusy) return;
  pickBusy = true;
  pickErr = ''; pickKind = kind; pickFolder = folder;
  try {
    const res = await post('/api/dev/backup-target', { kind, folder }).catch(() => null);
    if (!res?.ok) { pickErr = res?.error || '没存上，稍后再试'; return; }
    picking = false; pickKind = ''; pickFolder = '';
    const next = await fetch('/api/dev/integrations').then(r => (r.ok ? r.json() : null)).catch(() => null);
    if (next) integrations = next;
  } finally {
    pickBusy = false;
    drawIntegrations();
  }
}
function backupPicker(b) {
  const box = el('div', 'int-pick');
  const seg = el('div', 'int-seg');
  const folderBox = el('div', 'int-folder');
  const input = el('input'); input.type = 'text'; input.spellcheck = false; input.translate = false;
  const cur = pickKind || b.kind;
  input.placeholder = '/Volumes/…'; input.value = pickKind === 'folder' ? pickFolder : b.kind === 'folder' ? (b.folder || '') : '';
  input.oninput = () => { pickKind = 'folder'; pickFolder = input.value; };
  const save = el('button', 'int-btn main', '保存'); save.type = 'button'; save.disabled = pickBusy;
  const lockAll = () => { save.disabled = true; for (const x of seg.children) x.disabled = true; };
  save.onclick = () => { if (pickBusy || save.disabled) return; lockAll(); save.setAttribute('aria-busy', 'true'); void pickBackup('folder', input.value.trim()); };
  input.onkeydown = e => { if (e.key === 'Enter' && !(e.isComposing || e.keyCode === 229)) save.click(); };
  folderBox.append(input, save);
  folderBox.hidden = cur !== 'folder';
  for (const [kind, label] of [['drive', 'Google Drive'], ['folder', '文件夹'], ['timemachine', '整机备份']]) {
    const btn = el('button', 'int-chip', label); btn.type = 'button'; btn.disabled = pickBusy;
    btn.setAttribute('aria-pressed', String(cur === kind));
    if (kind === 'drive') btn.translate = false;
    btn.onclick = () => {
      if (pickBusy || btn.disabled) return;
      for (const x of seg.children) x.setAttribute('aria-pressed', String(x === btn));
      if (kind === 'folder') { pickKind = 'folder'; pickFolder = input.value; folderBox.hidden = false; input.focus(); } else { folderBox.hidden = true; lockAll(); void pickBackup(kind); }
    };
    seg.append(btn);
  }
  box.append(seg, folderBox);
  if (pickErr) box.append(el('div', 'int-err', pickErr));
  return box;
}

// 交给对话、登录窗去办的（data-handed）：办成了（connections 事件）或离开这一页再回来时重画才变回来
const handed = btn => { btn.textContent = '已交给对话'; btn.dataset.handed = '1'; };
addEventListener('message', e => { if (e.data?.catbox === 'shown' && e.data.on && document.querySelector('[data-handed]')) { drawConnections(); drawIntegrations(); } });
function drawIntegrations() {
  const box = $('integrations');
  if (!box) return;
  if (!integrations) { box.replaceChildren(failBox()); return; }
  box.textContent = '';
  const b = integrations?.backup || {};
  const g = integrations?.git || {};
  const rows = [
    backupRow(b),
    {
      kind: 'git',
      title: '代码仓库',
      dot: g.configured ? 'on' : '',
      status: g.configured ? '已连接' : '未配置',
      val: g.configured ? `${g.provider || 'Git'} · ${g.repo || g.url} (${g.branch || 'main'})` : T('未配置远端仓库'),
    },
  ];
  for (const r of rows) {
    const row = el('div', 'int-row');
    const info = el('div', 'int-info');
    const top = el('div', 'int-top');
    top.append(el('span', `int-dot${r.dot ? ` ${r.dot}` : ''}`), el('b', '', r.title), el('span', 'int-status', r.status));
    const val = el('div', 'int-val', r.val); val.translate = false; val.title = r.val;
    info.append(top, val);
    const btn = el('button', 'int-btn', '更改');
    btn.type = 'button';
    btn.onclick = async () => {
      if (r.kind === 'backup') { picking = !picking; pickErr = ''; pickKind = ''; pickFolder = ''; drawIntegrations(); return; }
      btn.disabled = true;
      btn.textContent = '正在交给对话…';
      const res = await post('/api/dev/integrations/change', { kind: r.kind }).catch(() => ({ ok: false }));
      if (!res?.ok) { btn.disabled = false; btn.textContent = '更改'; alert(res?.error || '没连上，稍后再试'); return; }
      handed(btn);
    };
    row.append(info, btn);
    box.append(row);
    if (r.kind === 'backup' && picking) box.append(backupPicker(b));
  }
}

const when = iso => { const d = new Date(iso); return Number.isNaN(+d) ? '' : `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };

// 连接：平台统一管的账号（Google、GitHub、各平台网页登录），所有项目都能用；没人用的标「闲置」；已连接的都能点两下删除（在用的第二下写明在用）
let conns = [];
let connsFailed = false;
const loadConns = () => read('/api/connections').then(j => { connsFailed = !j; if (j) conns = Array.isArray(j.list) ? j.list : []; });
function connState(c) {
  if (c.kind === 'web' && c.unknown) return ['', '桌面 App 未开'];
  if (!c.connected) return [c.users.length ? 'warn' : '', c.kind === 'web' ? '未登录' : '未连接'];
  if (c.idle) return ['', '闲置'];
  return ['on', '已连接'];
}
// 粘贴钥匙的那一行（kind: key）：点开写在这一行下面；重画时打到一半的留着
let keyFor = '', keyDraft = '', keyErr = '', keyBusy = false;
function keyBox(c) {
  const box = el('div', 'int-pick'), line = el('div', 'int-folder');
  const tip = el('p', 'set-note'), link = el('a', '', '打开 Meta 开发者后台');
  link.href = 'https://developers.facebook.com/apps/'; link.target = '_blank'; link.rel = 'noopener';
  tip.append(el('span', '', '在自己的 Meta 应用里加上 Instagram 专业号，权限勾上 instagram_manage_insights，生成钥匙后整段粘贴。能续的自动续，失效了会提醒你换。'), ' ', link);
  const input = el('input'); input.type = 'password'; input.autocomplete = 'off'; input.spellcheck = false; input.value = keyDraft; input.disabled = keyBusy;
  input.setAttribute('aria-label', '钥匙');
  const save = el('button', 'int-btn main', keyBusy ? '正在连接…' : '保存'); save.type = 'button'; save.disabled = keyBusy || !keyDraft.trim();
  input.oninput = () => { keyDraft = input.value; save.disabled = !keyDraft.trim(); };
  input.onkeydown = e => { if (e.key === 'Enter' && !(e.isComposing || e.keyCode === 229)) save.click(); };
  save.onclick = async () => {
    if (keyBusy) return;
    keyBusy = true; keyErr = ''; drawConnections();
    const res = await post('/api/connections/key', { id: c.id, key: keyDraft.trim() }).catch(() => null);
    keyBusy = false;
    if (res?.ok) { keyFor = ''; keyDraft = ''; await loadConns(); } else keyErr = res?.error || '没连上，稍后再试';
    drawConnections();
    if (keyErr) $('connections').querySelector('input[type=password]')?.focus();
  };
  line.append(input, save);
  box.append(tip, line);
  if (keyErr) box.append(el('div', 'int-err', keyErr));
  return box;
}
function drawConnections() {
  const box = $('connections');
  const typing = !!box?.contains(document.activeElement) && document.activeElement.type === 'password';
  if (connsFailed && !conns.length) { box.replaceChildren(failBox()); return; }
  if (!box) return;
  box.textContent = '';
  const used = c => c.connected || c.users.length;
  // 点了授权、登录没成：原因写在这一行下面，不是点了没反应
  const failed = (info, res) => { info.querySelector('.int-err')?.remove(); info.append(el('div', 'int-err', res?.error || '没连上，稍后再试')); };
  // 有钥匙、登录态的（已连接）排最前，其次有人在用还没连的，没人用的最后；同一档里照原来的顺序
  const rank = c => (c.connected ? 0 : c.users.length ? 1 : 2);
  const list = [...conns].sort((x, y) => rank(x) - rank(y));
  for (const c of list) {
    const row = el('div', `int-row${used(c) ? '' : ' dim'}`);
    const info = el('div', 'int-info');
    const top = el('div', 'int-top');
    const [dot, text] = connState(c);
    const name = el('b', '', (window.catboxLang === 'en' && c.nameEn) || c.name); name.translate = false;
    top.append(el('span', `int-dot${dot ? ` ${dot}` : ''}`), name, el('span', 'int-status', text));
    info.append(top);
    if (c.account) { const acc = el('div', 'int-val', `@${c.account}`); acc.translate = false; info.append(acc); }
    if (c.kind === 'key' && c.error) info.append(el('div', 'int-err', c.error));
    const who = [...new Set(c.users.map(u => u.byName))];
    if (who.length) {
      // 谁在用：一行字，平台自己的跟着界面语言走，对话名照原样
      const by = who.map(n => (c.users.some(u => u.byName === n && u.by === 'platform') ? T(n) : n));
      const line = el('div', 'int-val int-users'); line.append(el('span', '', '在用：'), Object.assign(el('span', '', by.join(window.catboxLang === 'en' ? ', ' : '、')), { translate: false })); info.append(line);
    }
    const acts = el('div', 'int-acts');
    const button = (label, fn) => { const btn = el('button', 'int-btn', label); btn.type = 'button'; btn.onclick = () => fn(btn); acts.append(btn); return btn; };
    if (!onPhone && c.kind === 'google' && !c.connected) button('授权', async btn => {
      btn.disabled = true;
      const res = await waiting(btn, () => post('/api/connections/login', { id: c.id })).catch(() => null);
      btn.disabled = false;
      if (res?.url) window.open(res.url, '_blank');
      else failed(info, res);
    });
    if (c.kind === 'key' && !c.connected) button('粘贴钥匙', () => { keyFor = keyFor === c.id ? '' : c.id; keyErr = ''; if (!keyFor) keyDraft = ''; drawConnections(); box.querySelector('input[type=password]')?.focus(); }).setAttribute('aria-expanded', String(keyFor === c.id));
    if (c.kind === 'web' && !c.unknown && !c.connected) button('登录', async btn => {
      btn.disabled = true;
      const res = await waiting(btn, () => post('/api/connections/login', { id: c.id })).catch(() => null);
      if (res?.handed) { handed(btn); return; }
      if (!res || res.error) { btn.disabled = false; failed(info, res); return; }
      btn.dataset.handed = '1';   // 登录窗开了：登上、关掉时来 connections 事件，那时重画
    });
    if (c.removable) button('删除', async btn => {
      // 已连接的都能删；还有项目在用的，第二下写明「在用」再确认
      if (!btn.classList.contains('sure')) { btn.classList.add('sure'); btn.textContent = c.users.length ? '在用，确认删除' : '确认删除'; setTimeout(() => { if (btn.isConnected) { btn.classList.remove('sure'); btn.textContent = '删除'; } }, 4000); return; }
      btn.disabled = true;
      // Google 删一项是整个吊销后按剩下的重新授权：给了地址就直接打开谷歌授权页
      const res = await waiting(btn, () => post('/api/connections/remove', { id: c.id, force: true })).catch(() => null);
      if (!res || res.error) sayFail(res?.error);
      if (res?.url) window.open(res.url, '_blank');
      await loadConns(); drawConnections();
    }).classList.add('quiet');
    row.append(info, acts);
    box.append(row);
    if (c.kind === 'key' && keyFor === c.id && !c.connected) box.append(keyBox(c));
  }
  if (typing) box.querySelector('input[type=password]')?.focus();
}
const onConnEvent = queued(async () => { const [, ig] = await Promise.all([loadConns(), read('/api/dev/integrations')]); if (ig) integrations = ig; drawConnections(); drawIntegrations(); });
// 快照跑完（schedules 事件）：「连接」里那一行和「备份」页跟着换；正在选备份地方、刚交给对话的不重画，免得打断
const onBackup = queued(async () => { const ig = await read('/api/dev/integrations'); if (ig) { integrations = ig; if (!picking && !$('integrations').querySelector('[data-handed]')) drawIntegrations(); } if (activeTab === 'data') await drawData(); });
const onDevices = () => { if (activeTab === 'conn') { void drawWebAccess(); void drawDevices(); } };
// 存储：通用里一个按钮，点开在整个 App 上弹出
// 存储旁边先写 CatBox 一共占了多大（和弹窗里「CatBox 占」同一个数，别处装的不算），算不出来就不写
const bytes = n => (n >= 1073741824 ? `${(n / 1073741824).toFixed(1)} GB` : n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
// 重新扫描完（inventory 事件）再取一次，数字跟着变
// 头一回还在数（scanning 且没有数）：接着转圈，数完的事件会再来取
const loadStorage = () => fetch('/api/inventory?id=catbox').then(r => (r.ok ? r.json() : null)).then(j => { const t = (j?.sections || []).reduce((s, p) => s + (p.size || 0), 0); if (t > 0) $('storage-size').textContent = bytes(t); return !t && !!j?.scanning; }).catch(() => false).then(counting => { if (!counting) { delete $('storage-size').dataset.wait; $('storage-size').querySelector('.cb-loading')?.remove(); } });
$('storage-size').dataset.wait = '1';
void loadStorage();
$('storage-open').onclick = () => window.parent.postMessage({ catbox: 'popup', title: window.catboxT ? window.catboxT('存储') : '存储', url: '/raw/catbox/tabs/inventory/storage.html?id=catbox' }, '*');
// 对话归档、改名、移动了（chats）：「谁在用」里的对话名跟着换
const onTopic = topic => { if (topic === 'connections' || topic === 'chats') void onConnEvent(); else if (topic === 'devices') onDevices(); else if (topic === 'inventory') void loadStorage(); else if (topic === 'schedules') void onBackup(); };
if ('BroadcastChannel' in window && window.parent !== window) new BroadcastChannel('catbox-events').addEventListener('message', e => onTopic(e.data?.topic));
else if (typeof EventSource !== 'undefined') { const es = new EventSource('/api/events'); for (const t of ['connections', 'devices', 'inventory', 'schedules']) es.addEventListener(t, () => onTopic(t)); }

// 皮肤和语言一取到就先画（这一步快）；Agent、连接要问各家命令行和账号，可能要好几秒，取到之前那几块转圈（data-wait）
const loadTheme = () => read('/api/theme').then(t => { if (t) { themeRead = true; mode = t.mode || ''; issueCard = t.issueCard !== false; lang = t.lang || window.catboxLang || 'zh'; } });
async function load() {
  const [, am, ag, ig] = await Promise.all([
    loadTheme(),
    read('/api/agents/models'),
    read('/api/agents'),
    read('/api/dev/integrations'),
    loadConns(),
  ]);
  // 这次没读到的，留着上次读到的
  if (am) { chatModels = Array.isArray(am.models) ? am.models : []; if (!savingHidden) hiddenSet = new Set(Array.isArray(am.hidden) ? am.hidden : []); modelsRead = true; }
  if (ag) agentInfo = ag;
  if (ig) integrations = ig;
}
let modelsRead = false;
// Agent 那一页靠两份数据：没读齐就整页换成「没连上 · 重试」
function drawAgentPane() {
  const pane = $('pane-agent'), ready = !!agentInfo && modelsRead;
  pane.querySelector(':scope > .load-fail')?.remove();
  pane.toggleAttribute('data-fail', !ready);
  if (!ready) { pane.prepend(failBox()); return; }
  drawWindows(); drawAskAct(); drawLimit(); drawChatModels(); drawImageModels();
}
function drawAll() { drawPrefs(); drawIntegrations(); drawConnections(); drawAgentPane(); }

// 安卓 App 专用的桥和钥匙（钥匙在外壳主页面上，同源能读；旧版安卓壳不要钥匙）
function phoneApp() { return androidBridge(); }
// 安卓 App 专用：通知三选一，记在手机上；系统没允许时给个去开的按钮
const NOTIFY = [{ key: 'events', name: '有事才通知' }, { key: 'off', name: '始终不通知' }, { key: 'always', name: '常驻通知' }];
function drawNotify() {
  const now = nativeHas('notify.state') ? nativeSync('notify.state') : null;
  $('sec-notify').hidden = !now;
  if (!now) return;
  $('notify').replaceChildren(...NOTIFY.map(m => {
    const b = el('button', 'pill', m.name); b.type = 'button'; b.setAttribute('role', 'radio'); b.setAttribute('aria-checked', String(now.mode === m.key));
    b.onclick = () => nativeSync('notify.setMode', { mode: m.key });   // 存好了 App 发 catbox-notify，照它存下的重画
    return b;
  }));
  $('notify-swipe').hidden = now.mode !== 'always';
  $('notify-off').hidden = now.allowed || now.mode === 'off';
  $('notify-allow').onclick = () => nativeSync('notify.allow');
}
try { window.top.addEventListener('catbox-notify', drawNotify); window.addEventListener('pagehide', () => window.top.removeEventListener('catbox-notify', drawNotify)); } catch { /* 跨域框里没有安卓桥 */ }

// 安卓 App 原地更新：电脑本地在安卓代码更新后生成正式 APK；客户端只读检查现成 APK 是否更新，直接下载校验原地覆盖
let appUpdateReq = 0, appUpdateData = null;
const isAndroidClient = () => !!phoneApp() || /Android/i.test(navigator.userAgent || '');
function startNativeInstall(v) {
  if (!nativeHas('update.install') || !v?.ready || !v?.sha256) return;
  const apkUrl = new URL('/api/android/apk', location.origin).href;
  nativeSync('update.install', { url: apkUrl, sha256: v.sha256 });
}
function triggerApkDownload() {
  const a = document.createElement('a');
  a.href = '/api/android/apk';
  a.download = 'CatBox.apk';
  document.body.append(a);
  a.click();
  a.remove();
}
function drawAppUpdate() {
  const sec = $('sec-app-update'), box = $('app-update');
  if (!sec || !box) return;
  if (!isAndroidClient()) { sec.hidden = true; return; }
  sec.hidden = false;
  const v = appUpdateData;
  if (!v) {
    const again = el('button', 'pickbtn', '重试'); again.type = 'button';
    again.onclick = () => { box.replaceChildren(el('span', 'cb-loading inline')); void loadAppUpdate(); };
    box.replaceChildren(el('span', '', '没连上'), again);
    return;
  }
  const info = nativeHas('app.info') ? nativeSync('app.info') : null;
  const native = nativeHas('update.state') ? nativeSync('update.state') : null;
  const plain = text => { const e = el('span', '', text); e.translate = false; return e; };

  if (info && info.packageName && info.packageName !== v.packageName) {
    const meta = el('div', 'app-meta');
    meta.append(el('span', 'app-ver', info.versionName || '—'), el('span', 'app-stat', '测试版不接受正式包原地升级'));
    meta.firstChild.translate = false;
    box.replaceChildren(meta);
    return;
  }
  if (info && native && native.state && native.state !== 'idle' && native.state !== 'need_permission' && native.state !== 'error') {
    const meta = el('div', 'app-meta');
    if (native.state === 'downloading') {
      meta.append(el('span', 'cb-loading inline'), el('span', 'app-stat', '正在下载安装包…'), plain(`${native.progress || 0}%`));
      box.replaceChildren(meta);
      return;
    }
    if (native.state === 'verifying') { meta.append(el('span', 'cb-loading inline'), el('span', 'app-stat', '正在校验安装包…')); box.replaceChildren(meta); return; }
    if (native.state === 'installing') { meta.append(el('span', 'cb-loading inline'), el('span', 'app-stat', '正在准备安装…')); box.replaceChildren(meta); return; }
    if (native.state === 'confirming') {
      const again = el('button', 'pickbtn', '重试'); again.type = 'button'; again.onclick = () => startNativeInstall(v);
      meta.append(el('span', 'app-stat', '请在系统弹窗确认更新')); box.replaceChildren(meta, again); return;
    }
    if (native.state === 'done') { meta.append(el('span', 'app-stat', '已提交系统安装')); box.replaceChildren(meta); return; }
  }
  if (info) {
    const meta = el('div', 'app-meta'), act = el('div', 'app-act');
    const now = el('span', 'app-ver', info.versionName || '—'); now.translate = false;
    const hasNew = !!(v.ready && v.versionCode > Number(info.versionCode || 0));
    meta.append(now);
    if (hasNew) {
      meta.append(el('span', 'app-stat has-new', '有新版本'));
      const go = el('button', 'ag-update', '更新'); go.type = 'button';
      go.onclick = () => {
        if (native?.canInstall === false || info.canInstall === false) { nativeSync('update.allowInstall'); return; }
        startNativeInstall(v);
      };
      act.append(go);
    } else {
      meta.append(el('span', 'app-stat', v.ready ? '已是最新' : '电脑上还没有打好安装包'));
      const check = el('button', 'pickbtn', '检查更新'); check.type = 'button';
      check.onclick = () => { box.replaceChildren(el('span', 'cb-loading inline')); void loadAppUpdate(); };
      act.append(check);
    }
    if (native?.state === 'error' && native.error) meta.append(el('span', 'app-note', native.error));
    box.replaceChildren(meta, act);
    return;
  }
  // 旧版安卓壳或安卓手机浏览器：直接下载本地已打好的正式 APK 手动覆盖安装，之后即可应用内一键更新
  const meta = el('div', 'app-meta'), act = el('div', 'app-act');
  if (v.ready) {
    const ver = el('span', 'app-ver', v.versionName || '—'); ver.translate = false;
    const dl = el('button', 'ag-update', '下载安装包'); dl.type = 'button'; dl.onclick = triggerApkDownload;
    meta.append(ver);
    act.append(dl);
  } else {
    meta.append(el('span', 'app-stat', '电脑上还没有打好安装包'));
  }
  meta.append(el('span', 'app-note', '旧版请先下载后手动覆盖安装，装好后即可在应用内一键更新'));
  box.replaceChildren(meta, act);
}
async function loadAppUpdate() {
  if (!isAndroidClient()) return;
  const req = ++appUpdateReq;
  const v = await read('/api/android/update');
  if (req !== appUpdateReq) return;
  appUpdateData = v;
  drawAppUpdate();
}
try { window.top.addEventListener('catbox-update', drawAppUpdate); window.addEventListener('pagehide', () => window.top.removeEventListener('catbox-update', drawAppUpdate)); } catch { /* 跨域框里没有安卓桥 */ }

// 安卓 App 专用：同步位置与时区给电脑作为 Agent 上下文（默认关）
function drawLocationSync() {
  const sec = $('sec-locsync'), cb = $('locsync');
  if (!sec || !cb) return;
  if (!nativeHas('location.get')) { sec.hidden = true; return; }
  sec.hidden = false;
  cb.checked = nativeSync('kv.get', { key: 'location.sync' }) === '1';
  cb.onchange = async () => {
    cb.disabled = true;
    try {
      await waiting(cb, async () => {
        if (cb.checked) {
          const perm = nativeHas('permission.check') ? nativeSync('permission.check', { name: 'location' }) : null;
          if (!perm?.granted) {
            const req = await nativeCall('permission.request', { name: 'location' }, 60000).catch(() => null);
            if (!req?.granted) { cb.checked = false; return; }
          }
          nativeSync('kv.set', { key: 'location.sync', value: '1' });
          try { void window.top?.catboxSyncLocation?.(true); } catch { /* 跨域忽略 */ }
        } else {
          nativeSync('kv.set', { key: 'location.sync', value: '0' });
          if (!(await window.top?.catboxClearLocation?.())) sayFail('已经关了；电脑上存的位置还没清掉，连上电脑后自动清');
        }
      });
    } finally {
      cb.disabled = false;
    }
  };
}

// 安卓 App 专用：WebView 调试默认关，验收时在设置里打开
function drawWebDebug() {
  const sec = $('sec-webdebug'), cb = $('webdebug');
  if (!sec || !cb) return;
  if (!nativeHas('web.debugSet')) { sec.hidden = true; return; }
  sec.hidden = false;
  cb.checked = !!nativeSync('web.debugGet');
  cb.onchange = () => {
    const ok = nativeSync('web.debugSet', { on: cb.checked });
    if (ok === null) cb.checked = !cb.checked;
  };
}

wire.onmessage = async () => { await loadTheme(); $('theme').href = `/theme.css?t=${Date.now()}`; drawPrefs(); };
system.addEventListener('change', drawPrefs);
const waits = ['pane-agent', 'integrations', 'connections'];
for (const id of waits) waitOn($(id), id === 'pane-agent' ? 'cb-page' : '');
syncTabs();
drawNotify();
drawLocationSync();
drawWebDebug();
void loadAppUpdate();
void loadSelf();
void loadAddons();
// 确认了就一直转到服务换了一次启动编号为止；最多等两分钟，还没换就说一声
const RESTART_MS = 120000;
async function restarting(btn, what) {
  if (btn.getAttribute('aria-busy') === 'true') return;
  const boot = () => fetch('/api/ping?probe=1', { cache: 'no-store', signal: AbortSignal.timeout(3000) }).then(r => r.json(), () => null).then(j => j?.boot || '', () => '');
  btn.setAttribute('aria-busy', 'true');   // 取启动编号慢的时候也当场看得出点上了
  let was = await boot();
  const known = !!was, label = btn.textContent;
  let sure = false;
  try { sure = await window.parent.catboxRelaunch(what); } finally { if (!sure) btn.removeAttribute('aria-busy'); }
  if (!sure) return;
  btn.textContent = T('正在重启…');
  let up = false;
  for (const end = Date.now() + RESTART_MS; Date.now() < end; await new Promise(r => setTimeout(r, 300))) { const now = await boot(); if (now && !was) was = now; else if (now && now !== was) { up = true; break; } }
  btn.removeAttribute('aria-busy'); btn.textContent = label;
  if (!up && (known || !was)) alert(T('等了两分钟还没重启好，看看电脑上的猫窝，或再试一次'));
}
// 由外壳确认并执行重启。不用等任何数据，放在下面那几个 await 前面，接口慢时按钮也马上在
try {
  if (window.parent !== window && typeof window.parent.catboxRelaunch === 'function') {
    for (const [id, what] of [['relaunch', 'app'], ['relaunch-svc', 'services']]) $(id).onclick = e => void restarting(e.currentTarget, what);
    $('sec-relaunch').hidden = false;
  }
} catch { /* 跨域框读不到外壳 */ }
await loadTheme();
drawPrefs();
await load();
for (const id of waits) waitOff($(id));
drawPrefs();
drawIntegrations();
drawConnections();
function drawAskAct() {
  for (const [id, key] of [['askact', 'askBeforeAct'], ['autocheck', 'autoCheck']]) {
    const cb = $(id);
    if (!cb) continue;
    cb.checked = !!agentInfo?.[key];
    cb.onchange = async () => {
      cb.disabled = true;
      await waiting(cb, async () => {
        const saved = await post('/api/agents', { [key]: cb.checked }).catch(() => null);
        if (!saved || saved.error) sayFail(saved?.error); else agentInfo = { ...agentInfo, ...saved };
        cb.checked = !!agentInfo?.[key];
      });
      cb.disabled = false;
    };
  }
}
drawAgentPane();
void loadUpdates();

// 反馈问题：同一个预览页，内容自己填
$('feedback-open').onclick = () => {
  const url = '/raw/catbox/tabs/feedback/index.html';
  if (window.parent !== window) window.parent.postMessage({ catbox: 'popup', title: T('反馈问题'), url }, '*');
  else window.open(url, '_blank', 'noopener');
};

