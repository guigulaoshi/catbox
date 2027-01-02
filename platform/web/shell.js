// CatBox 的外壳：左边项目树，中间选中项目的那段对话，右边它的界面、文件、服务。
// 对话页是对话服务那边的（/term/chat），这里只管开框；换 Agent、换模型经 postMessage 和它说（和对话页的约定见 platform/agent/chat.js）：
// 这边给 { catbox: 'tune', models, tunes, image, agent, model, effort } 和 { catbox: 'usage', … }，那边选了回 { catbox: 'pick', agent, model, effort }，
// 生图选了回 { catbox: 'image', agent }。
import { androidBridge, nativeCall, nativeCaps, nativeHas, nativeSync } from '/android-bridge.js';
import { createOutbox, idbStore, localId, nativeStore } from '/outbox.js';
import { MARK, outWhy, settle, wipe, wipeKeys } from '/wipe.js';
import '/shell-heal.js';   // 页面和脚本差了一版时自己救一次
// 这台设备上回被移除、清过（或没清完）：还没读存着的东西之前先清一遍，残留的不画出来
try { if (localStorage.getItem(MARK)) wipeKeys(); } catch { /* 存储用不了 */ }
const $ = id => document.getElementById(id);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const reportUiError = (source, error, detail = '') => {
  const message = String(error?.message || error || '界面发生错误').slice(0, 1200);
  const stack = String(error?.stack || detail || '').slice(0, 3000);
  let curId = 'catbox'; try { if (typeof pick === 'string' && pick) curId = pick; } catch { /* 尚未初始化 */ }
  void fetch('/api/dev/logs/report', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' }, body: JSON.stringify({ id: curId, source, message, detail: stack }) }).catch(() => {});
};
window.addEventListener('error', e => reportUiError('页面脚本', e.error || e.message, `${e.filename || ''}:${e.lineno || 0}:${e.colno || 0}`));
window.addEventListener('unhandledrejection', e => reportUiError('异步脚本', e.reason));
// timeout（毫秒）：到点还没回来就算没连上（网络半断时请求可能一直挂着不回）
const api = async (path, body, { timeout = 0, headers = null } = {}) => {
  let r;
  const lost = e => e instanceof TypeError || e?.name === 'TimeoutError';
  try { r = await fetch(path, { ...(body ? { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' }, body: JSON.stringify(body) } : headers ? { headers } : {}), ...(timeout ? { signal: AbortSignal.timeout(timeout) } : {}) }); }
  // 连不上（主服务在重启、网断了）不算出错：外壳自己会等它回来，不记进错误日志
  catch (e) { if (path !== '/api/dev/logs/report' && !lost(e)) reportUiError('请求失败', e, path); throw lost(e) ? new Error('没连上，稍后再试') : e; }
  const j = await r.json().catch(e => {
    if (lost(e) || e?.name === 'AbortError') throw new Error('没连上，稍后再试');
    return {};
  });
  if (!r.ok) {
    const raw = j.error || `出错了（${r.status}）`;
    const msg = window.catboxErr ? window.catboxErr(r.status, j.error, '没成功，稍后再试') : raw;
    const e = new Error(msg);
    if (path !== '/api/dev/logs/report') reportUiError('请求失败', new Error(raw), `${path} · HTTP ${r.status}`);
    throw Object.assign(e, { status: r.status });
  }
  return j;
};
// 外壳自己整页重载（换语言、有更新）：手机上记下停在哪一栏，重载完回到那一栏，不一律翻回对话
// 对话框里有只在内存里的东西（正在录或等着转字的音、没传完的附件、没发完的话）时重载会丢：等它们弄完再重载
let reloadWait = 0;
const talksHolding = () => [...talks.values()].some(f => { try { return !!f.contentWindow?.catboxHolding?.(); } catch { return false; } });
const reloadHere = () => { clearTimeout(reloadWait); if (talksHolding()) { reloadWait = setTimeout(reloadHere, 2000); return; } try { sessionStorage.setItem('catbox.pane', JSON.stringify({ pane: document.body.dataset.pane || '', at: Date.now() })); } catch { /* 存不了就算了 */ } location.reload(); };
const paneBefore = (() => { try { const v = JSON.parse(sessionStorage.getItem('catbox.pane') || 'null'); sessionStorage.removeItem('catbox.pane'); return v && Date.now() - v.at < 30000 && ['left', 'mid', 'right'].includes(v.pane) ? v.pane : ''; } catch { return ''; } })();
const keep = { get: (k, d) => { try { return JSON.parse(localStorage.getItem(`catbox.${k}`)) ?? d; } catch { return d; } }, set: (k, v) => { try { localStorage.setItem(`catbox.${k}`, JSON.stringify(v)); } catch { /* 存不了就算了 */ } } };
// 统一数据事件推送（SSE）：同源多个标签页经 Web Locks 选出唯一主标签页独占 1 条 /api/events 长连接，
// 再经 BroadcastChannel 分发给所有同源标签页与子框，避免多开标签页占满浏览器 HTTP/1.1 6 条同源连接上限导致页面卡死
const eventBus = 'BroadcastChannel' in window ? new BroadcastChannel('catbox-events') : null;
const TOPICS = ['schedules', 'agents', 'procs', 'devices', 'skills', 'usage', 'agent-update', 'self-update', 'addons', 'android-update', 'maintenance', 'tree', 'todos', 'tests', 'commits', 'inventory', 'logs', 'connections', 'context', 'tools', 'theme', 'sync', 'location', 'relaunch'];
const winId = Math.random().toString(36).slice(2, 10);
let es = null, esOpened = false, esLeader = false, esCid = '', esMux = null;
// 这条连接什么时候开的、最后一次来东西是什么时候；esBeats：这台电脑会发心跳（旧版不发，就不拿它判断）
let esAt = 0, esHeard = 0, esBeats = false, helloTimer = 0, subSeq = 0;
// 电脑那边最后一次真有东西过来（或正在收这边的上传）是什么时候：长连接、离线缓存下着的大文件（net-alive）、对话页传着的附件（catboxAlive）都算。心跳等超时了看它，分得出是慢还是断
let aliveAt = 0;
window.catboxAlive = () => { aliveAt = Date.now(); };
// 全站唯一长连接上的对话流订阅表（由主标签页持有：key -> { chat, last }，断线重连后自动全部重订）
const muxSubs = new Map();
let ownChatSub = null;
function pushChatSub(key, chat, last = 40) {
  if (esMux === false) {
    if (chat) {
      muxSubs.delete(key);
      eventBus?.postMessage({ topic: '__chat_fallback', data: { id: chat } });
      deliverChat('chat-fallback', { id: chat });
    }
    return;
  }
  if (!esCid) return;
  const cid = esCid;
  void fetch('/api/events/sub', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' },
    body: JSON.stringify({ cid, key, seq: ++subSeq, chat: chat || '', last }),   // seq：几个请求乱着到时，电脑照它认先后
    keepalive: !chat,
  }).then(r => {
    if (r.status === 404 && chat && cid === esCid) reviveEvents(true, 500);   // 电脑那边早没有这条连接了，这边还当它连着：重开，连上后全部重订
    return r.ok ? r.json().catch(() => null) : null;
  }).then(j => {
    if (j?.fallback && chat) {
      esMux = false;
      muxSubs.delete(key);
      eventBus?.postMessage({ topic: '__chat_fallback', data: { id: chat } });
      deliverChat('chat-fallback', { id: chat });
    }
  }).catch(() => {});
}
function setChatSub(key, chat, last = 40) {
  if (key === winId) ownChatSub = chat ? { chat, last } : null;
  if (!esLeader) { eventBus?.postMessage({ topic: '__chat_sub', key, chat: chat || '', last }); return; }
  if (chat) muxSubs.set(key, { chat, last }); else muxSubs.delete(key);
  pushChatSub(key, chat, last);
}
function deliverChat(kind, d) {
  if (!d?.id) return;
  const f = typeof talks !== 'undefined' ? talks.get(d.id) : null;
  f?.contentWindow?.postMessage({ catbox: kind, ...d }, '*');
}
function onEventReconnect() {
  void skin({ lang: true });
  if (booted) void loadTree();
  void checkTriage();
  void loadSync();
  recoverBrokenFrames(document, { onlyVisible: true });
}
function handleEvent(topic, d = {}) {
  if (topic === 'usage') {
    if (d.agent === 'models') { if (pick) void loadAgent(pick); return; }
    void tellUsage({ again: true }); return;
  }
  // 手机、浏览器里点了「重启猫窝」：电脑上的 Mac 外壳退出再打开（别处问过了，这里不再问）
  if (topic === 'relaunch') { if (ownRelaunch()) void window.catbox.relaunch(); return; }
  if (topic === 'procs') void checkShownServiceFrames(d);
  if (topic === 'tree') void loadTree();
  if (topic === 'todos') void checkTriage();
  if (topic === 'sync') void loadSync();
  // 别的设备改了皮肤、语言：皮肤原地换；语言整个重新载入（地址里带 ?lang= 的照地址）
  if (topic === 'theme') {
    if (!adoptLang(d.lang)) void skin();
  }
}
function openEvents() {
  if (typeof EventSource === 'undefined') return;
  es?.close();
  clearTimeout(helloTimer);
  esCid = ''; esMux = null; esAt = esHeard = Date.now();
  es = new EventSource('/api/events');
  es.addEventListener('beat', () => { esHeard = aliveAt = Date.now(); esBeats = true; });
  es.addEventListener('hello', e => {
    esHeard = aliveAt = Date.now();
    let d = {};
    try { d = JSON.parse(e.data || '{}'); } catch { /* 忽略 */ }
    if (!d.cid) return;
    clearTimeout(helloTimer);
    esCid = d.cid;
    esMux = d.mux !== false;
    for (const [k, s] of [...muxSubs]) pushChatSub(k, s.chat, s.last);
    eventBus?.postMessage({ topic: '__chat_hello', data: {} });
  });
  es.addEventListener('chat', e => {
    esHeard = aliveAt = Date.now();
    let d = {};
    try { d = JSON.parse(e.data || '{}'); } catch { return; }
    eventBus?.postMessage({ topic: '__chat_msg', data: d });
    deliverChat('chat-msg', d);
  });
  es.addEventListener('chat-err', e => {
    let d = {};
    try { d = JSON.parse(e.data || '{}'); } catch { return; }
    eventBus?.postMessage({ topic: '__chat_err', data: d });
    deliverChat('chat-err', d);
  });
  // 连接断过又连上：中间漏掉的事件不会补发，左栏马上对一次，每种事件给各页面补一个，让它们重取
  es.addEventListener('open', () => {
    esHeard = aliveAt = Date.now();
    // 连上了却没等到 hello：电脑上还是旧版，对话各自直连
    clearTimeout(helloTimer);
    helloTimer = setTimeout(() => { if (esCid) return; esMux = false; for (const [k, s] of [...muxSubs]) pushChatSub(k, s.chat, s.last); }, 4000);
    if (esOpened) {
      onEventReconnect();
      eventBus?.postMessage({ topic: '__es_reconnect', data: {} });
      for (const topic of TOPICS) if (topic !== 'relaunch') eventBus?.postMessage({ topic, data: { again: true } });
    }
    esOpened = true;
  });
  // SSE 断开（例如本机移除了这台设备）：马上做一次心跳核验，若已失效（403）立刻退回配对页
  es.addEventListener('error', () => { esCid = ''; clearTimeout(helloTimer); if (!document.hidden && !offNow) pingSoon(200); });
  for (const topic of TOPICS) {
    es.addEventListener(topic, e => {
      let d = {};
      try { d = JSON.parse(e.data || '{}'); } catch { /* 忽略 */ }
      eventBus?.postMessage({ topic, data: d });
      handleEvent(topic, d);
    });
  }
}
if (eventBus) {
  eventBus.onmessage = e => {
    const m = e.data;
    if (!m?.topic) return;
    if (m.topic === '__es_revive') { if (esLeader) reviveEvents(!!m.data?.force); return; }
    if (m.topic === '__es_reconnect') { if (!esLeader) onEventReconnect(); return; }
    if (m.topic === '__chat_sub') { if (esLeader) setChatSub(m.key, m.chat, m.last); return; }
    if (m.topic === '__chat_hello') { if (!esLeader && ownChatSub) eventBus.postMessage({ topic: '__chat_sub', key: winId, chat: ownChatSub.chat, last: ownChatSub.last }); return; }
    if (m.topic === '__chat_msg') { if (!esLeader) deliverChat('chat-msg', m.data); return; }
    if (m.topic === '__chat_err') { if (!esLeader) deliverChat('chat-err', m.data); return; }
    if (m.topic === '__chat_fallback') { if (!esLeader) deliverChat('chat-fallback', m.data); return; }
    if (!esLeader) handleEvent(m.topic, m.data || {});
  };
}
if (eventBus && navigator.locks?.request) {
  const startAt = Date.now();
  void navigator.locks.request('catbox-events-leader', () => new Promise(() => {
    esLeader = true;
    if (ownChatSub) muxSubs.set(winId, ownChatSub);
    // 等过别的标签页释放才接管的：连上后补一次重连同步，避免交接空档漏事件
    if (Date.now() - startAt > 1500) esOpened = true;
    openEvents();
  })).catch(() => { esLeader = true; if (ownChatSub) muxSubs.set(winId, ownChatSub); openEvents(); });
} else {
  esLeader = true;
  if (ownChatSub) muxSubs.set(winId, ownChatSub);
  openEvents();
}
addEventListener('pagehide', () => { if (!esLeader && ownChatSub) eventBus?.postMessage({ topic: '__chat_sub', key: winId, chat: '' }); es?.close(); es = null; esCid = ''; });
addEventListener('pageshow', e => { if (e.persisted) reviveEvents(); });
// 心跳通了它却还没连上（没网时打开的页面、断久了浏览器越试越慢、bfcache 恢复）：不等它自己试，马上重开一条，漏掉的照断过又连上补
// force：浏览器说连着，其实东西到不了（半断）：照样重开，刚开了不到 fresh 毫秒的不重来
function reviveEvents(force = false, fresh = 5000) {
  if (!esLeader) { eventBus?.postMessage({ topic: '__es_revive', data: { force } }); return; }
  if (!es || es.readyState !== 1 || (force && Date.now() - esAt > fresh)) { esOpened = true; openEvents(); }
}
// 心跳 25 秒一次，70 秒一个都没来就是半断了
const esDead = () => esLeader && esBeats && Date.now() - esHeard > 70000;
setInterval(() => { if (!offNow && esDead()) reviveEvents(true); }, 20000);
document.addEventListener('visibilitychange', () => { if (!document.hidden && esDead()) reviveEvents(true); });
// 确认 / 提示框用页面自己的 <dialog>，不用浏览器原生的 confirm/alert（Mac 外壳里原生弹窗关掉后容易弄丢输入框的键盘焦点）
// 前一个还开着又来一个：前一个当「否」先了结（不然它那边一直等着），再开新的
let noticeEnd = null;
function notice(msg, askYes = false, opt) {
  if (askYes && opt?.skipKey && keep.get(opt.skipKey, false)) return Promise.resolve(true);
  return new Promise(resolve => {
    const d = $('notice'), no = $('notice-no'), yes = $('notice-yes'), box = $('notice-opt'), chk = $('notice-check');
    if (d.open) { noticeEnd?.('no'); if (d.open) d.close(); }
    let settled = false;
    const finish = val => {
      if (settled) return;
      settled = true;
      if (val === 'yes' && opt?.skipKey && chk?.checked) keep.set(opt.skipKey, true);
      if (d.open) d.close(val);
      if (noticeEnd === finish) noticeEnd = null;
      resolve(val === 'yes');
    };
    noticeEnd = finish;
    $('notice-msg').textContent = String(msg || '');
    const quote = $('notice-quote');
    if (quote) { quote.value = opt?.quote || ''; quote.hidden = !opt?.quote; }
    if (box && chk) {
      const showOpt = !!(askYes && opt?.skipKey);
      box.hidden = !showOpt;
      chk.checked = false;
      if (showOpt) $('notice-opt-text').textContent = opt.skipText || '不再提醒';
    }
    no.hidden = !askYes;
    no.onclick = () => finish('no');
    d.returnValue = '';
    d.querySelector('form').onsubmit = e => { e.preventDefault(); finish(e.submitter?.value || 'yes'); };
    d.oncancel = e => { e.preventDefault(); finish('no'); };
    // close 事件是事后才到的：前一个关掉时的那一下到这里时新的已经开着了，不算这个的
    d.onclose = () => { if (!d.open) finish(d.returnValue); };
    d.showModal();
    yes.focus();
  });
}
const sayAlert = msg => notice(msg, false);
const sayConfirm = (msg, opt) => notice(msg, true, opt);
// 设置里的重启：「重启猫窝」让电脑上的猫窝 App 退出、停掉服务再自动打开——在 Mac 外壳里直接做，手机、浏览器里经服务通知电脑上开着的外壳（relaunch 事件）；
// 「重启服务」只让电脑把服务全部停掉再起来，App 不动。都先问一声
const ownRelaunch = () => typeof window.catbox?.relaunch === 'function';
window.catboxRelaunch = async (what = 'app') => {
  if (what === 'app' && ownRelaunch()) {
    if (!(await sayConfirm('重启猫窝？会先退出、停掉本机服务，再自动打开；正在干活的对话会被打断，打开后接着做。'))) return false;
    await window.catbox.relaunch();
    return true;
  }
  const ask = what === 'app'
    ? '重启电脑上的猫窝？电脑上的 App 会退出、停掉服务再自动打开，要一会儿；正在干活的对话会被打断，打开后接着做。电脑上的 App 没开着就只重启服务。'
    : '重启服务？会把电脑上的猫窝服务全部停掉再起来，要一会儿；正在干活的对话会被打断，起来后接着做。';
  if (!(await sayConfirm(ask))) return false;
  const r = await fetch('/api/system/restart', { method: 'POST', headers: { 'X-Catbox': '1', 'Content-Type': 'application/json' }, body: JSON.stringify({ what }) }).catch(() => null);
  if (!r?.ok) { sayAlert('没重启成功：连不上电脑'); return false; }
  return true;
};
// 在 Mac 外壳里（红绿灯嵌进页面）：给红绿灯让位置、顶上当拖动条；有系统标题栏的外壳（Windows）带 CatboxFramed，不用
if (/CatboxApp/.test(navigator.userAgent) && !/CatboxFramed|CatboxOverlay/.test(navigator.userAgent)) document.documentElement.classList.add('app');
// 在 Windows 外壳里（CatboxOverlay：没有系统标题栏，最小化、最大化、关闭浮在右上角）：页面最顶上垫一条拖动条，染顶栏的颜色，那串爪印挪到这条上
if (/CatboxOverlay/.test(navigator.userAgent)) {
  document.documentElement.classList.add('wco');
  const strip = document.createElement('div'); strip.className = 'wtop'; strip.setAttribute('aria-hidden', 'true');
  strip.append(Object.assign(document.createElement('div'), { className: 'wpaws' }));
  document.body.prepend(strip);
}
// 全屏时没有红绿灯：Mac 外壳进出全屏时调它（窗口拉满整块屏幕不算全屏，红绿灯还在）
window.catboxFull = on => document.documentElement.classList.toggle('full', !!on);
let themeMode = 'system', themeKnown = false;   // themeKnown：问到过电脑上选的是哪种
const dark = matchMedia('(prefers-color-scheme: dark)');
const light = matchMedia('(prefers-color-scheme: light)');
const tone = () => (themeMode === 'dark' ? 'dark' : themeMode === 'light' ? 'light' : (light.matches ? 'light' : 'dark'));
const curLang = () => (window.catboxLang === 'en' ? 'en' : 'zh');
const boundFullEsc = new WeakSet();
function bindFullEsc(frame) {
  if (!frame || frame.tagName !== 'IFRAME') return false;
  try {
    const win = frame.contentWindow;
    if (!win) return false;
    void win.document; // 跨域会在这里抛 SecurityError，返回 false
    if (!boundFullEsc.has(win)) {
      boundFullEsc.add(win);
      win.addEventListener('keydown', e => {
        if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
        if (!fullView || popup.open || document.querySelector('dialog[open]') || !$('menu').hidden) return;
        setFull(false);
      });
    }
    return true;
  } catch { return false; }
}
function syncFrameTone(frame, { reloadCss = false } = {}) {
  if (!frame) return;
  const t = tone(), lg = curLang();
  try {
    const doc = frame.contentDocument;
    // 浅色也明说 light：页面常写「系统深色且没说 light 就变深」，删掉就落回系统的深色
    if (doc?.documentElement) doc.documentElement.dataset.mode = t;
    if (reloadCss && doc) {
      const stamp = Date.now();
      for (const lk of doc.querySelectorAll('link[rel="stylesheet"][href*="/theme.css"]')) lk.href = `/theme.css?t=${stamp}`;
    }
    frame.contentWindow?.catboxTone?.(t);
  } catch { /* 跨域 iframe 改走 postMessage 同步 */ }
  if (frame.closest?.('#views')) bindFullEsc(frame);
  try {
    frame.contentWindow?.postMessage({ catbox: 'tone', tone: t }, '*');
    frame.contentWindow?.postMessage({ catbox: 'lang', lang: lg }, '*');
  } catch { /* 忽略 */ }
}
function syncAllTones(opts) {
  for (const f of document.querySelectorAll('#talks iframe, #views iframe, #popup-frame')) syncFrameTone(f, opts);
}
// 皮肤（浅色 / 深色）：重新拿一次 /theme.css；在 Mac 应用里把整个窗口（连同项目界面）切过去，并主动同步给所有同源子框。皮肤页改了会广播过来
// 界面语言换了：记住并整页重载（地址里带 ?lang= 的照地址）。回 true 表示要重载了
function adoptLang(lang) {
  if ((lang !== 'en' && lang !== 'zh') || new URLSearchParams(location.search).get('lang')) return false;
  try { localStorage.setItem('catbox.lang', lang); } catch {}
  if (lang === window.CATBOX_LANG) return false;
  // 离线缓存平时按代码版本直出 /i18n.js；切换语言时先带 ?t= 刷一次缓存再重载
  fetch(`/i18n.js?t=${Date.now()}`, { cache: 'no-store' }).catch(() => {}).finally(reloadHere);
  return true;
}
// 安卓外壳：状态栏跟着换，深浅色和语言它也记下，下次一打开、连不上电脑时那一屏就是对的。没问到选的是哪种就不说，免得盖掉它记着的。老外壳不认 lang，照旧只换深浅色
const tellNative = () => { if (themeKnown) nativeSync('ui.setTheme', { mode: themeMode, lang: curLang() }); };
// lang：断过又连上时语言也对一遍。没取到的留着现在的深浅色
async function skin({ lang: check = false } = {}) {
  $('theme').href = `/theme.css?t=${Date.now()}`;
  const got = await fetch('/api/theme').then(r => (r.ok ? r.json() : null)).catch(() => null), lang = got?.lang;
  if (got) { themeMode = got.mode || 'system'; themeKnown = true; }
  if (check && adoptLang(lang)) return;
  if ((lang === 'en' || lang === 'zh') && !new URLSearchParams(location.search).get('lang')) { try { localStorage.setItem('catbox.lang', lang); } catch {} }
  window.catbox?.setTheme?.(themeMode);
  tellNative();
  syncAllTones({ reloadCss: true });
}
dark.addEventListener('change', () => { syncAllTones(); tellNative(); });   // 安卓的状态栏、导航栏也跟着换
light.addEventListener('change', () => syncAllTones());
// 换了界面语言：若地址栏带了 ?lang= 先清掉再重载，避免设置按钮与界面语言割裂
new BroadcastChannel('catbox-theme').onmessage = e => {
  if (e.data !== 'lang') return void skin();
  try { const u = new URL(location.href); if (u.searchParams.has('lang')) { u.searchParams.delete('lang'); history.replaceState(null, '', u); } } catch { /* 忽略 */ }
  reloadHere();
};
void skin();
// 手机：窄的，或者触屏又很矮（手机横过来）——手机横竖都走手机布局，不切到电脑三栏
const narrow = matchMedia('(max-width: 820px), (pointer: coarse) and (max-height: 500px)');
let fullView = null; // 正在全屏的那一页（见 setFull）

let nodes = [], pick = keep.get('pick', 'catbox');
const closed = new Set(keep.get('closed', []));
const seenDone = keep.get('seenDone', {});
const memChatKeep = new Map();
const byId = id => nodes.find(n => n.id === id);
const isHiddenNode = n => {
  for (let cur = n, seen = new Set(); cur && !seen.has(cur.id); cur = byId(cur.parent)) {
    seen.add(cur.id);
    if (cur.hidden) return true;
  }
  return false;
};
const isHiddenId = id => !!id && isHiddenNode(byId(id));
const getChatKeep = (prefix, id, d = '') => (isHiddenId(id) ? (memChatKeep.get(`${prefix}.${id}`) ?? d) : keep.get(`${prefix}.${id}`, d));
const setChatKeep = (prefix, id, v) => {
  if (isHiddenId(id)) memChatKeep.set(`${prefix}.${id}`, v);
  else keep.set(`${prefix}.${id}`, v);
};
const saveClosed = () => keep.set('closed', [...closed].filter(id => !isHiddenId(id)));
const saveSeenDone = () => {
  const out = {};
  for (const [k, v] of Object.entries(seenDone)) if (!isHiddenId(k)) out[k] = v;
  keep.set('seenDone', out);
};
const markSeen = (id, at) => {
  if (!id || !at) return;
  const n = byId(id);
  const local = Math.max(seenDone[id] || 0, n?.seenAt || 0);
  if (local >= at) {
    if ((seenDone[id] || 0) < local) { seenDone[id] = local; if (!isHiddenId(id)) saveSeenDone(); }
    if (n && (n.seenAt || 0) < at) void api('/api/chat/seen', { id, at }).catch(() => {});
    return;
  }
  seenDone[id] = at;
  if (!isHiddenId(id)) saveSeenDone();
  if (n) n.seenAt = Math.max(n.seenAt || 0, at);
  void api('/api/chat/seen', { id, at }).catch(() => {});
};
// 左栏状态：干活中（run）只扫光不亮黄点；等用户确认（ask）或后台刚干完、出错停下待看（跨端均未读）才亮黄点
// 手机上停在「列表」「页面」栏时，开着的那段并没在看：它干完了照样亮黄点，翻回对话栏才算看过
const awayPane = () => narrow.matches && !!document.body.dataset.pane && document.body.dataset.pane !== 'mid';
const ended = n => !!n?.doneAt && (n.phase === 'done' || n.phase === 'error');
const phaseOf = n => {
  if (!n) return '';
  if (n.phase === 'run') return 'run';
  if (n.id !== pick && ['ask', 'done'].includes(n.phase) && aheadWaiting(n)) return aheadRan.has(n.id) ? 'run' : '';
  if (n.phase === 'ask') return 'ask';
  const readAt = Math.max(seenDone[n.id] || 0, n.seenAt || 0);
  if (ended(n) && n.doneAt > readAt && (n.id !== pick || awayPane())) return 'done';
  return '';
};
// 收起的对话下面藏着的子孙在忙：只让个数胶囊动，这一行自己的名字和底色不动（那是留给它自己忙的）。前台在干活 = 胶囊底色流光，只后台忙 = 数字黄色轻轻起伏
const updateKidCount = (cnt, id, count) => {
  if (!cnt.firstElementChild) cnt.append(el('span'));
  cnt.firstElementChild.textContent = String(count);
  const under = nodes.filter(k => k.id.startsWith(`${id}.`));
  const busy = [];
  if (under.some(k => k.phase === 'run')) busy.push('run');
  if (under.some(k => k.bg)) busy.push('bg');
  if (busy.length) cnt.dataset.kids = busy.join(' '); else delete cnt.dataset.kids;
};
const kidsOf = id => nodes.filter(n => n.parent === id && (showHidden || !n.hidden));
// 列表滚下去了：伸到「猫窝」那一行里的 8px 裁掉（shell.css），回到顶上再露出第一行的猫耳
$('tree').addEventListener('scroll', e => e.currentTarget.toggleAttribute('data-scrolled', e.currentTarget.scrollTop > 0), { passive: true });

// 左栏搜索列出名字匹配的对话和上级，搜索时展开折叠的分支，不分大小写和全角半角。
let treeQ = '';
let showHidden = keep.get('showHidden', true) !== false;
// 手机通知由原生代码带着 cookie 去取（core/phone-notify.mjs），这台藏没藏靠它带过去
const tellHidden = () => { document.cookie = `catbox_nohidden=${showHidden ? 0 : 1}; Path=/; Max-Age=31536000; SameSite=Strict`; };
tellHidden();
// 聊过的话：名字之外，也到各段对话的记录里找（/api/chat/search）。停手一会儿再问，不每个字都问；换了词，晚到的旧结果不要
let talkHits = { q: '', list: [], busy: false, fail: false, more: false }, talkTimer = 0;
function findTalk() {
  const q = treeQ.trim();
  clearTimeout(talkTimer);
  if (q.length < 2) { talkHits = { q: '', list: [], busy: false, fail: false, more: false }; return; }
  if (q === talkHits.q && !talkHits.fail) return;
  talkHits = { q, list: talkHits.list, busy: true, fail: false, more: false };
  talkTimer = setTimeout(async () => {
    const j = await fetch(`/api/chat/search?q=${encodeURIComponent(q)}`, { cache: 'no-store' }).then(r => (r.ok ? r.json() : null)).catch(() => null);
    if (talkHits.q !== q) return;
    talkHits = { q, list: Array.isArray(j?.hits) ? j.hits.filter(h => byId(h.id)) : [], busy: false, fail: !j, more: !!j?.more };
    drawTree();
  }, 250);
}
function talkSection() {
  if (!talkHits.q || (!talkHits.busy && !talkHits.fail && !talkHits.list.length)) return null;
  const box = el('section', 'talkhits'), h = el('h3', '', '聊过的话');
  if (talkHits.busy) h.append(el('span', 'cb-loading inline'));
  box.append(h);
  if (talkHits.fail) { box.append(el('div', 'noresult', '没连上，稍后再试')); return box; }
  for (const x of talkHits.list) {
    const b = el('button', 'talkhit'); b.type = 'button';
    const top = el('span', 'who'), nm = el('b', '', x.name), d = new Date(x.at), said = el('span', 'said');
    nm.translate = false; said.translate = false;
    top.append(nm, el('small', '', d.toDateString() === new Date().toDateString() ? `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}` : `${d.getFullYear() === new Date().getFullYear() ? '' : `${d.getFullYear()}/`}${d.getMonth() + 1}/${d.getDate()}`));
    said.append(x.pre, ...(x.hit ? [el('mark', '', x.hit)] : []), x.post);
    b.append(top, said);
    b.onclick = () => jumpTalk(x);
    box.append(b);
  }
  if (talkHits.more) box.append(el('div', 'noresult', '只列最近的 40 句'));
  return box;
}
// 点了一句：打开那段对话，让对话页翻到那一句。对话页可能还没载好：载好了再说一遍
let jumpWant = null;
const tellJump = id => { if (jumpWant?.id === id) talks.get(id)?.contentWindow?.postMessage({ catbox: 'jump', at: jumpWant.at, k: jumpWant.k }, '*'); };
function jumpTalk(x) {
  jumpWant = x; setTimeout(() => { if (jumpWant === x) jumpWant = null; }, 20000);
  choose(x.id, true);
  if (narrow.matches) { treeq.blur(); slide('mid'); }
  tellJump(x.id);
  talks.get(x.id)?.addEventListener('load', () => tellJump(x.id), { once: true });
}
const foldQ = s => String(s || '').normalize('NFKC').toLowerCase();
function searchHits() {
  const q = foldQ(treeQ).trim();
  if (!q) return null;
  const show = new Set();
  for (const n of nodes) {
    if (n.id === 'catbox' || (!showHidden && n.hidden) || !foldQ(n.name).includes(q)) continue;
    for (let p = n; p && p.id !== 'catbox'; p = byId(p.parent)) show.add(p.id);
  }
  return show;
}
// 名字里对上的那几个字加底色
function markLabel(label, name) {
  const q = foldQ(treeQ).trim();
  if (!q) return;
  const at = foldQ(name).indexOf(q);
  if (at < 0 || foldQ(name).length !== name.length) return;   // 折过以后长度变了（全角、合字）就不标，免得标错位置
  label.textContent = '';
  label.append(name.slice(0, at), el('mark', '', name.slice(at, at + q.length)), name.slice(at + q.length));
}

// —— 左栏：树 ——
// 收起的对话：下面有在等回答、干完没看的，这一行替它亮黄点（data-under）。跟自己的状态分开记：自己在忙、点开自己，都不该把下级的点弄没
const kidsWait = id => nodes.some(k => (k.id !== pick || awayPane()) && (showHidden || !k.hidden) && k.id.startsWith(`${id}.`) && ['ask', 'done'].includes(phaseOf(k)));
let making = [];   // 正在建的那几段：{ name, parent, had }（addChat），had 是动手前左栏已有的编号
// 左栏长按出菜单：按着时左栏可能重画、这一行换成新的，计时和「抬手了、挪开了」都记在外面，不挂在行上
// on：手指按住、这一行浮起来了（等它动还是抬）；held：这一下是长按，带出的点击不算；touch：这一下是手指或笔，系统自己的长按菜单不要
const rowHold = { timer: 0, held: false, on: false, touch: false, id: '', x: 0, y: 0 };
function dropHold() { clearTimeout(rowHold.timer); rowHold.timer = 0; }
function pressRow(e, id, row) {
  dropHold();
  rowHold.touch = e.pointerType === 'touch' || e.pointerType === 'pen';
  row.draggable = !rowHold.touch && id !== 'catbox' && !treeQ;   // 手指拖自己接（下面），系统那套长按拖动会跟菜单抢
  if (!rowHold.touch) return;
  Object.assign(rowHold, { held: false, id, x: e.clientX, y: e.clientY, timer: setTimeout(() => {
    rowHold.timer = 0; rowHold.held = rowHold.on = true;
    nativeSync('haptic.impact'); navigator.vibrate?.(15);
    rowOf(id)?.classList.add('lifted');
  }, 450) });
}
const rowOf = id => document.querySelector(`#tree .node[data-id="${CSS.escape(id)}"]`);
// 长按之后：手指一动就是拖，不弹菜单；没动就抬起来才弹
addEventListener('pointermove', e => {
  if (!rowHold.touch) return;
  const far = Math.hypot(e.clientX - rowHold.x, e.clientY - rowHold.y) > 10;
  if (rowHold.timer && far) dropHold();
  if (!rowHold.on) return;
  if (!dragId) { if (!far || treeQ || !fingerDrag.start(rowHold.id)) return; }
  fingerDrag.move(e.clientX, e.clientY);
}, true);
function endHold(up) {
  dropHold();
  if (!rowHold.on) { rowHold.touch = false; return; }
  rowHold.on = rowHold.touch = false;
  rowOf(rowHold.id)?.classList.remove('lifted');
  if (fingerDrag.on()) fingerDrag.end(up);
  else if (up && byId(rowHold.id)) menu(rowHold.id, rowHold.x, rowHold.y);
  flushTree();
}
addEventListener('pointerup', () => endHold(true), true);
addEventListener('pointercancel', () => endHold(false), true);
// 按着的那一行接着收得到自己的触摸（左栏重画、行换掉了也收得到）：浮起来以后不滚列表、不切栏，抬手也不带出点击
function bindPress(row, id) {
  row.addEventListener('pointerdown', e => pressRow(e, id, row));
  row.addEventListener('touchmove', e => { if (rowHold.on && e.cancelable) e.preventDefault(); }, { passive: false });
  row.addEventListener('touchend', e => { if (rowHold.held && e.cancelable) e.preventDefault(); rowHold.held = false; }, { passive: false });
}
// 只用键盘时左栏里的焦点：树一重画按钮就换了新的，弹窗、菜单关掉后原来那个也可能没了——记着是哪一行的哪个钮，丢了放回去
let treeFocus = null;
const treeKey = a => (a?.tagName === 'BUTTON' && $('left').contains(a) ? { id: a.closest('.node')?.dataset.id || '', sel: a.id ? `#${a.id}` : ['name', 'caret'].find(c => a.classList.contains(c)) || '' } : null);
document.addEventListener('focusin', e => { const k = treeKey(e.target); if (k?.sel) treeFocus = k; else if (!e.target.closest?.('dialog, #menu')) treeFocus = null; });
// 只有用 Tab、方向键走过来的才放回去：鼠标、手指点开的，按回车或 Esc 关掉时放回去会画出键盘焦点框，和选中框叠在一起
let byKeys = true;
const keysAre = on => { byKeys = on; document.documentElement.toggleAttribute('data-keys', on); };   // data-keys：弹窗里的焦点框画不画（shell.css）
// 同源的框里点的、按的也算：弹窗常是里面的页面叫开的
function watchKeys(doc) {
  doc.addEventListener('pointerdown', () => keysAre(false), true);
  doc.addEventListener('keydown', e => { if (/^(?:Tab|Arrow|F10$|ContextMenu$)/.test(e.key)) keysAre(true); }, true);
}
keysAre(true); watchKeys(document);
function refocusTree() {
  const at = document.activeElement;
  if (!byKeys) { if (at && $('left').contains(at) && at.matches('button:focus-visible')) at.blur(); return; }
  if (!treeFocus || (at && at !== document.body && at.isConnected && !at.closest('[hidden]'))) return;
  const { id, sel } = treeFocus;
  const row = id && ($('tree').querySelector(`.node[data-id="${CSS.escape(id)}"]`) || $('tree').querySelector('.node[aria-current="true"]'));
  const to = sel.startsWith('#') ? $(sel.slice(1)) : id ? (row?.querySelector(`.${sel}`) || row?.querySelector('.name') || $('home')) : $('tree').querySelector(`.${sel}`);
  to?.focus({ preventScroll: true });
}
for (const d of document.querySelectorAll('dialog')) d.addEventListener('close', () => setTimeout(() => { if (!document.querySelector('dialog[open]')) refocusTree(); }));
// 左栏里看不出来的用法，头一回用得上时在底下说一句，一次只说一句；点了「知道了」这台设备就不再说
const TIPS = [
  // 长按、右键才出来的菜单：有了第一段对话时说；自己开过菜单的不用说
  ['menu', () => nodes.some(n => n.id !== 'catbox' && !n.hidden), () => (matchMedia('(pointer: coarse)').matches ? '长按对话名，可以改名、置顶、归档' : '右键点对话名，可以改名、置顶、归档')],
  ['glow', () => nodes.some(n => (showHidden || !n.hidden) && (n.phase === 'run' || n.bg)), () => '名字上有光流过：正在干活。名字一闪一闪：说完了，后台还有活在跑'],
];
function tipSeen(key) { const seen = keep.get('tips', []); if (!seen.includes(key)) { keep.set('tips', [...seen, key]); drawTip(); } }
function drawTip() {
  const box = $('lefttip'), seen = keep.get('tips', []);
  // 正说着的那句说到点了才换，活干完了也不自己消失
  const now = TIPS.find(t => t[0] === box.dataset.tip && !seen.includes(t[0])) || TIPS.find(t => !seen.includes(t[0]) && t[1]());
  if ((box.dataset.tip || '') === (now?.[0] || '')) return;
  box.dataset.tip = now?.[0] || ''; box.hidden = !now;
  if (!now) { box.replaceChildren(); return; }
  const ok = el('button', '', '知道了'); ok.type = 'button'; ok.onclick = () => tipSeen(now[0]);
  box.replaceChildren(el('span', '', now[2]()), ok);
}
// 正按着、正拖着时不重画：手底下那一行和落点的提示不能换掉；松手补上
let drawLater = false;
function flushTree() { if (drawLater && !dragId && !rowHold.on) drawTree(); }
function drawTree() {
  if (dragId || rowHold.on) { drawLater = true; return; }
  drawLater = false;
  drawTip();
  const had = $('tree').contains(document.activeElement);
  redrawTree();
  if (had && !document.querySelector('dialog[open]')) refocusTree();
}
function redrawTree() {
  const box = $('tree'), at = box.scrollTop;
  box.textContent = '';
  const hits = searchHits();
  const hidden = n => { if (!showHidden && n.hidden) return true; if (hits) return !hits.has(n.id); for (let p = byId(n.parent); p; p = byId(p.parent)) if (closed.has(p.id)) return true; return false; };
  // 「平台」不进树：在左栏最顶上，标志加名字
  const home = byId('catbox'), top = $('home');
  top.hidden = !home;
  if (home) {
    top.querySelector('.hname').textContent = home.name;
    const nextPhase = phaseOf(home);
    if ((top.dataset.phase || '') !== nextPhase) {
      if (nextPhase) top.dataset.phase = nextPhase; else top.removeAttribute('data-phase');
    }
    if (pick === 'catbox') top.setAttribute('aria-current', 'true'); else top.removeAttribute('aria-current');
    if (home.bg) top.dataset.bg = '1'; else delete top.dataset.bg;
    markPicked(top, 'catbox');
    // 猫窝下面也能有自己的子项目（个人数据，在 projects/猫窝/ 下）：和别的一级项目一样，点右边小箭头收起/展开，收起时带个数、替下面亮黄点
    const homeKids = kidsOf('catbox').length, homeShut = closed.has('catbox');
    let cnt = top.querySelector('.count');
    if (homeKids && homeShut) { if (!cnt) { cnt = el('span', 'count'); top.querySelector('.hname').after(cnt); } updateKidCount(cnt, 'catbox', homeKids); } else cnt?.remove();
    if (homeKids) top.setAttribute('aria-expanded', String(!homeShut)); else top.removeAttribute('aria-expanded');
    top.onclick = () => {
      // 手机上选中了就直接切到对话（先顺滑切栏，动画落定再加载/唤醒对话，随后错峰预加载右栏）
      if (pick !== 'catbox') {
        if (narrow.matches) { choose('catbox', true, { deferMid: true }); slide('mid', false, () => { if (pick === 'catbox' && !byId('catbox')?.missing) { talkFrame('catbox'); void loadAgent('catbox'); scheduleRight(); } }); }
        else choose('catbox', true);
        return;
      }
      if (narrow.matches) slide('mid');
    };
    // 展开收起只归右边的小箭头：点名字只管打开，不再一个点击两用
    const hc = $('homecaret');
    hc.hidden = !homeKids;
    if (homeKids) { hc.setAttribute('aria-expanded', String(!homeShut)); hc.setAttribute('aria-label', homeShut ? '展开下级' : '收起下级'); }
    hc.onclick = () => foldChat('catbox');
    top.oncontextmenu = e => { e.preventDefault(); menu('catbox', e.clientX, e.clientY); };
  }
  for (const n of nodes) {
    if (hidden(n) || n.id === 'catbox') continue;
    const row = el('div', 'node');
    row.style.setProperty('--d', n.depth); row.dataset.depth = n.depth; row.dataset.id = n.id;
    const p = phaseOf(n);
    if (p) row.dataset.phase = p;
    if (n.bg) row.dataset.bg = '1';
    if (n.missing) row.dataset.missing = '1';
    if (n.id === pick) row.setAttribute('aria-current', 'true');
    markPicked(row, n.id);
    // 点名字只管打开（手机上已选中的再点滑到对话栏）；有下级的在右边放小箭头，点它展开收起
    const kids = kidsOf(n.id).length, shut = !hits && closed.has(n.id);
    const name = el('button', 'name'); name.type = 'button';
    // 每一层都在名字左边显示模板图标（没模板的是空纸箱）；分了组的（草稿、定时、已发布）在图标右下角挂一个角标
    const icon = treeIcon(n, iconOf(n)), badge = n.group && GROUP_BADGES[n.group];
    if (badge) {
      const wrap = el('span', 'iconwrap'), b = el('span', 'gbadge');
      b.dataset.group = badge[0]; b.title = n.group; b.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true">${badge[1]}</svg>`;
      wrap.append(icon, b); name.append(wrap);
    } else name.append(icon);
    const label = el('span', 'label', n.name); label.translate = false; markLabel(label, n.name); name.append(label);
    if (n.hidden) {
      row.classList.add('is-hidden');
      const lk = el('span', 'hlock');
      lk.title = window.catboxT ? window.catboxT('无痕模式：不备份、归档即删') : '无痕模式：不备份、归档即删';
      lk.setAttribute('aria-hidden', 'true');
      lk.innerHTML = '<svg viewBox="0 0 24 24"><rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>';
      name.append(lk);
    }
    if (n.pinned) { const pin = el('span', 'pin'); pin.setAttribute('aria-hidden', 'true'); pin.innerHTML = '<svg viewBox="0 0 24 24"><path d="M9 3h6l-1 6 4 4v2h-5v6l-1 1-1-1v-6H5v-2l4-4z"/></svg>'; name.append(pin); }
    // 别的分组（没有角标的）：靠这一行右边标一个小字，不另画分隔
    if (syncOpen.has(n.id) || n.local) { const t = el('span', 'tag sync', syncOpen.has(n.id) ? '要合稿' : n.error ? '没建成' : '还没上传'); if (n.error) t.title = n.error; name.append(t); }
    if (n.group && !badge) { const t = el('span', 'tag', n.group); t.dataset.group = n.group; name.append(t); }
    const isEn = window.catboxLang === 'en';
    const tr = window.catboxT || (s => s);
    const grpLabel = n.group ? (isEn ? `${tr(n.group)}: ` : `${n.group}：`) : '';
    const shutLabel = kids && shut ? (isEn ? ` (${kids} collapsed)` : `（折叠了 ${kids} 个）`) : '';
    name.setAttribute('aria-label', `${grpLabel}${n.name}${shutLabel}`);
    if (kids && shut) { const cnt = el('span', 'count'); updateKidCount(cnt, n.id, kids); name.append(cnt); }
    if (kids) name.setAttribute('aria-expanded', String(!shut));
    bindPress(row, n.id);
    name.onclick = e => {
      if (rowHold.held) { rowHold.held = false; e.stopPropagation(); return; }   // 按得久才抬手：这一下点击不能把刚弹出的菜单关掉
      if (pick !== n.id) {
        if (narrow.matches) { choose(n.id, true, { deferMid: true }); slide('mid', false, () => { if (pick === n.id && !byId(n.id)?.missing) { talkFrame(n.id); void loadAgent(n.id); scheduleRight(); } }); }
        else choose(n.id, true);
        return;
      }
      if (narrow.matches) slide('mid');
    };
    row.oncontextmenu = e => { e.preventDefault(); e.stopPropagation(); if (!rowHold.touch) menu(n.id, e.clientX, e.clientY); };
    if (!hits) bindTreeDrag(row, n);
    row.append(name);
    if (kids && !hits) {
      const caret = el('button', 'caret'); caret.type = 'button';
      caret.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>';
      caret.setAttribute('aria-expanded', String(!shut));
      caret.setAttribute('aria-label', shut ? '展开下级' : '收起下级');
      caret.onclick = e => { e.stopPropagation(); foldChat(n.id); };
      row.append(caret);
    }
    row.append(el('span', 'dot'));
    box.append(row);
  }
  const said = hits && talkSection();
  if (hits && !hits.size && !said) box.append(el('div', 'noresult', '没有对上的对话'));
  if (said) box.append(said);
  // 左栏里已经有了的就不再写「正在建」：建好的消息常比接口的回音先到
  const doing = making.filter(m => !nodes.some(n => n.name === m.name && (n.parent || '') === m.parent && !m.had.has(n.id)));
  for (const m of doing) { const row = el('div', 'making'), nm = el('span', '', m.name); nm.translate = false; row.setAttribute('role', 'status'); row.append(el('span', 'cb-loading inline'), el('span', '', '正在建'), nm); box.append(row); }
  if (!hits && !doing.length && !box.childElementCount) box.append(el('div', 'noresult', '还没有对话'));
  $('addroot').removeAttribute('data-wait');   // 左栏取到了才露出来
  const foot = document.querySelector('.leftfoot');
  if (foot) {
    const anyHidden = nodes.some(n => n.hidden);
    let th = $('toggle-hidden');
    if (anyHidden && !th) {
      th = el('button', 'hidden-btn'); th.id = 'toggle-hidden'; th.type = 'button';
      th.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6Z"/><circle cx="12" cy="12" r="3"/></svg>';
      th.addEventListener('click', toggleHidden);
      $('recycle').before(th);
    } else if (!anyHidden && th) {
      th.remove(); th = null;
    }
    if (th) {
      th.setAttribute('aria-pressed', String(!showHidden));
      const say = showHidden ? '一键藏起无痕对话（⌘⇧H）' : '显示无痕对话（⌘⇧H）'; th.title = window.catboxT?.(say) || say; th.setAttribute('aria-label', th.title);
    }
  }
  syncDots();
  box.scrollTop = at;
  glowChars();
}
// 显隐无痕对话：记住，告诉各页，「系统」页签的黄点跟着重算
function setShowHidden(on) {
  showHidden = on;
  keep.set('showHidden', on);
  tellHidden();
  eventBus?.postMessage({ topic: 'hidden', data: { show: on } });
  void checkTriage();
}
function toggleHidden() {
  setShowHidden(!showHidden);
  if (!showHidden && byId(pick)?.hidden) {
    dropTalk(pick); dropViews(pick);
    choose('catbox', true);
  }
  drawTree();
}
// —— 左栏拖拽排序与跨层级改变从属关系 ——
let dragId = '', dropHint = null;
function clearDropHint() {
  if (!dropHint) return;
  dropHint.el?.classList.remove('drop-before', 'drop-after', 'drop-inside', 'drop-deny');
  dropHint = null;
}
function canDropNode(id, targetParent, beforeId) {
  const n = byId(id);
  if (!n || id === 'catbox' || (!n.chat && n.auto)) return false;
  const tp = String(targetParent || '');
  if (beforeId === 'catbox') return false;
  if (tp === id || tp.startsWith(`${id}.`)) return false;
  const p = tp ? byId(tp) : null;
  if (tp && !p) return false;
  const sub = nodes.filter(x => x.id === id || x.id.startsWith(`${id}.`));
  const subDepth = sub.reduce((mx, x) => Math.max(mx, x.depth - n.depth), 0);
  if ((p ? p.depth + 1 : 0) + subDepth > 8) return false;
  const cross = tp !== n.parent;
  // 刚换了上级、电脑还没改完编号的：这一段和它下面的先不再动
  for (const m of moves) if (m.cross && [id, tp, beforeId].some(x => x && within(x, m.id))) return false;
  // 同一级里置顶的总在最前：拖过这条界线排不进去，不亮落点
  if (!cross) {
    const row = nodes.filter(x => x.parent === tp && x.id !== 'catbox' && x.id !== id), at = beforeId ? row.findIndex(x => x.id === beforeId) : row.length;
    if (at >= 0 && (n.pinned ? row.slice(0, at).some(x => !x.pinned) : row.slice(at).some(x => x.pinned))) return false;
  }
  if (cross) {
    if (Array.isArray(n.tplRequires) && n.tplRequires.length && (!p || !n.tplRequires.includes(p.template))) return false;
    if (n.tplLimit > 0) {
      const count = nodes.filter(x => x.parent === tp && x.template === n.template).length;
      if (count >= n.tplLimit) return false;
    }
  } else {
    const sibs = nodes.filter(x => x.parent === tp && x.id !== 'catbox');
    const curIdx = sibs.findIndex(x => x.id === id);
    const nextSib = sibs[curIdx + 1]?.id || '';
    if (beforeId === id || beforeId === nextSib) return false;
  }
  return true;
}
async function commitDrop(id, targetParent, beforeId) {
  if (!canDropNode(id, targetParent, beforeId)) return;
  const n = byId(id), p = targetParent ? byId(targetParent) : null;
  if (n && !n.hidden && p?.hidden) {
    const ok = await notice(`将「${n.name || n.id}」移入无痕对话后，它会改为无痕模式（不备份、归档即删）。确定移动？`, true);
    if (!ok) return;
  }
  // 换上级要换编号、重开对话框：框里有正在录的音、没传完的附件、没发完的话时先不移
  if (n && n.parent !== targetParent) {
    const busy = [...talks].find(([k, f]) => (k === id || k.startsWith(`${id}.`)) && !talkFree(f));
    if (busy) { await sayAlert(`「${byId(busy[0])?.name || n.name}」里有正在录的音、没传完的附件或没发完的话，弄完再移动`); return; }
  }
  // 松手就落在新位置，电脑在后面办；没办成退回原处、说原因
  const m = { id, parent: targetParent, beforeId, cross: n?.parent !== targetParent };
  const redo = () => { nodes = shape(); drawTree(); };
  moves.add(m);
  if (targetParent && closed.delete(targetParent)) saveClosed();
  redo();
  try { await api('/api/tree/move', { id, parent: targetParent, beforeId }); }
  catch (e) {
    moves.delete(m); redo();
    if (e?.message) await sayAlert(window.catboxT ? window.catboxT(e.message) : e.message);
    return;
  }
  // 取到新的清单以前一直按挪好的画：路上那份旧的不会把它弹回去。编号变了的由 adoptRenamed 接过去
  await loadTree().finally(() => moves.delete(m));
}
// 拖好了、电脑还没办完的几次：盖在取来的清单上
const moves = new Set(), within = (id, root) => { for (let x = byId(id), k = 0; x && k < 20; x = byId(x.parent), k++) if (x.id === root) return true; return false; };
function placed(list, { id, parent, beforeId }) {
  const up = new Map(list.map(x => [x.id, x.parent])), under = (x, root) => { for (let p = x, k = 0; p && k < 20; p = up.get(p), k++) if (p === root) return true; return false; };
  const n = list.find(x => x.id === id), p = list.find(x => x.id === parent);
  if (!n || (parent && !p)) return list;   // 编号已经换了，或上级没了：清单就是新的
  const sub = list.filter(x => under(x.id, id)), rest = list.filter(x => !sub.includes(x)), by = (p ? p.depth + 1 : 0) - n.depth;
  let at = beforeId ? rest.findIndex(x => x.id === beforeId) : -1;
  if (at < 0) at = p ? rest.findLastIndex(x => under(x.id, parent)) + 1 : rest.length;
  return rest.toSpliced(at, 0, ...sub.map(x => ({ ...x, depth: x.depth + by, ...(x === n ? { parent } : {}) })));
}
const shape = () => [...moves].reduce(placed, withLocal(serverNodes));
function setDropHint(targetEl, cls, parent, beforeId) {
  if (dropHint && dropHint.el !== targetEl) clearDropHint();
  if (dropHint) targetEl.classList.remove('drop-before', 'drop-after', 'drop-inside', 'drop-deny');
  targetEl.classList.add(cls);
  dropHint = { el: targetEl, cls, parent, beforeId };
}
function bindTreeDrag(row, n) {
  row.draggable = true;
  row.addEventListener('dragstart', e => {
    dragId = n.id;
    row.classList.add('dragging');
    e.dataTransfer?.setData('application/x-catbox-node', n.id);
    if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
  });
  row.addEventListener('dragend', () => {
    dragId = '';
    row.classList.remove('dragging');
    clearDropHint();
    flushTree();
  });
  bindDrop(row, y => {
    const rect = row.getBoundingClientRect(), rel = rect.height > 0 ? (y - rect.top) / rect.height : 0.5;
    if (rel < 0.28) return { cls: 'drop-before', parent: n.parent, beforeId: n.id };
    if (rel <= 0.72) return { cls: 'drop-inside', parent: n.id, beforeId: '' };
    const sibs = nodes.filter(x => x.parent === n.parent && x.id !== 'catbox');
    return { cls: 'drop-after', parent: n.parent, beforeId: sibs[sibs.findIndex(x => x.id === n.id) + 1]?.id || '' };
  });
}
// 能落的地方：每一行、猫窝那一行（放进它下面）、底下「新对话」（放到最上层的最后）。at(y) 说这个高度落在哪；鼠标的拖放和手指的都照它
const dropAt = new WeakMap();
function hintOn(target, y) {
  const want = dropAt.get(target)(y), ok = canDropNode(dragId, want.parent, want.beforeId);
  setDropHint(target, ok ? want.cls : 'drop-deny', ok ? want.parent : '', ok ? want.beforeId : '');
  return ok;
}
function takeDrop() {
  const id = dragId, hint = dropHint;
  dragId = '';
  clearDropHint();
  if (id && hint && hint.cls !== 'drop-deny') void commitDrop(id, hint.parent, hint.beforeId);
}
function bindDrop(target, at) {
  dropAt.set(target, at);
  target.addEventListener('dragover', e => {
    if (!dragId || dragId === target.dataset.id) return;
    e.preventDefault();
    e.stopPropagation();
    const ok = hintOn(target, e.clientY);
    if (e.dataTransfer) e.dataTransfer.dropEffect = ok ? 'move' : 'none';
  });
  target.addEventListener('dragleave', e => {
    if (!dragId) return;
    if (!target.contains(e.relatedTarget) && dropHint?.el === target) clearDropHint();
  });
  target.addEventListener('drop', e => {
    if (!dragId) return;
    e.preventDefault();
    e.stopPropagation();
    takeDrop();
  });
}
if ($('home')) bindDrop($('home'), () => ({ cls: 'drop-inside', parent: 'catbox', beforeId: '' }));
// 手指拖：名字的影子跟着手指走，靠近列表上下边自己滚
const fingerDrag = (() => {
  let ghost = null, x = 0, y = 0, raf = 0;
  const aim = () => { const t = document.elementFromPoint(x, y)?.closest('#tree .node, #home, #addroot'); if (t && dropAt.has(t) && t.dataset.id !== dragId) hintOn(t, y); else clearDropHint(); };
  const scroll = () => {
    const box = $('tree'), r = box.getBoundingClientRect(), by = y < r.top + 48 ? y - r.top - 48 : y > r.bottom - 48 ? y - r.bottom + 48 : 0;
    if (by) { const was = box.scrollTop; box.scrollTop += Math.max(-12, Math.min(12, by / 4)); if (box.scrollTop !== was) aim(); }
    raf = requestAnimationFrame(scroll);
  };
  return {
    on: () => !!ghost,
    start(id) {
      const n = byId(id), row = rowOf(id);
      if (!n || !row || id === 'catbox') return false;
      dragId = id; row.classList.remove('lifted'); row.classList.add('dragging');
      ghost = el('div', 'dragghost', n.name); ghost.translate = false; document.body.append(ghost);
      raf = requestAnimationFrame(scroll);
      return true;
    },
    move(nx, ny) { x = nx; y = ny; ghost.style.transform = `translate(${x}px, ${y}px)`; aim(); },
    end(drop) {
      cancelAnimationFrame(raf); ghost.remove(); ghost = null;
      rowOf(dragId)?.classList.remove('dragging');
      if (drop) takeDrop(); else { dragId = ''; clearDropHint(); }
    },
  };
})();
// 焦点在左栏、外壳上时按语音快捷键：交给正开着的那段对话
window.catboxMicKey?.on(what => { try { talks.get(pick)?.contentWindow?.catboxMicAct?.(what); } catch { /* 还没开好 */ } });
document.addEventListener('keydown', e => {
  if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'h' && nodes.some(n => n.hidden)) {
    e.preventDefault();
    toggleHidden();
  }
});
// 前台在干活的行跟着同一道光带：光带往右走一个 --glow-w 一圈，按窗口横坐标对齐（几行缩进不同也是同一道）。
// 光带（shell.css 的 runmove）是行里伸出去的一格，--gx 拨成这一行左边距窗口对齐点的余数
const BUSY_ROWS = '.home[data-phase="run"], .tree .node[data-depth][data-phase="run"], .count[data-kids~="run"]';
function glowChars() {
  const frac = (x, w) => x / w - Math.floor(x / w);
  let w = 0;
  const glowW = e => w || (w = parseFloat(getComputedStyle(e).getPropertyValue('--glow-w')) || 116);
  for (const row of document.querySelectorAll(BUSY_ROWS)) {
    const r = row.getBoundingClientRect();
    row.style.setProperty('--gx', `${(frac(r.left, glowW(row)) * w).toFixed(1)}px`);
  }
}
// 平台页面改动或主服务重启后：不强制自动重载，改为在桌面/手机右上角刷新钮亮起更新提示，由用户手动点刷新
// 这一次打开用的外壳、对话页是哪一版：从离线缓存里直接拿的，电脑上可能已经更新了
const tagIn = async path => { try { return (await (await caches.open('catbox-offline-v1')).match(new URL(path, location.origin).href))?.headers.get('X-Catbox-Tag') || ''; } catch { return ''; } };
const bootTags = navigator.serviceWorker?.controller ? Promise.all([tagIn('/shell.js'), tagIn('/term/chat')]) : Promise.resolve(['', '']);
// 把现在的代码版本报给离线缓存：没变的它直接用存着的，变了的才重取。等它记下再往下走（最多半秒）
let codeTold = '', codeNow = null;
const tellStamp = code => { codeNow = code || codeNow; const c = navigator.serviceWorker?.controller, sig = JSON.stringify(code); if (!c || !code || sig === codeTold) return null; codeTold = sig; return Promise.race([new Promise(r => { const m = new MessageChannel(); m.port1.onmessage = r; c.postMessage({ catbox: 'stamp', code }, [m.port2]); }), new Promise(r => setTimeout(r, 500))]); };
let built = 0, chatBuilt = 0, staging = false, updatePending = false;
// 离线（web/sw.js）：用名字连进来的设备（手机、iPad）开过、刷新过的页面存一份，连不上电脑时照样打开；本机桌面不用
// （测试时 localStorage 里 catbox-offline=1 强开）。连不上时顶上挂一朵划掉的云
const offlineOn = 'serviceWorker' in navigator && (!/^(127\.0\.0\.1|localhost|\[::1\])$/.test(location.hostname) || localStorage.getItem('catbox-offline') === '1');
let swRegistered = false;
if (offlineOn) {
  const wasCovered = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.register('/sw.js').then(() => { swRegistered = true; nativeSync('host.offlineReady', { url: `${location.origin}/` }); }, () => {});
  // 接管前就打开了的（首页、开着的对话页和页面）补存一份：第一次打开时它们没经过离线那层
  keepNow(wasCovered);
  // 离线缓存拿了存着的内容顶上：马上问一次心跳（它自己不判定离线）
  navigator.serviceWorker.addEventListener('message', e => { if (e.data?.catbox === 'net-hint') netHint(); else if (e.data?.catbox === 'net-alive') window.catboxAlive(); });
  // 离线缓存重起过（换了新版、被系统收过）：把现在的判定再告诉它
  navigator.serviceWorker.addEventListener('controllerchange', () => { tellSw(offNow); codeTold = ''; void tellStamp(codeNow); });   // 第一次打开时清单常常先到、离线层后接管：接管了补报
  setTimeout(() => pingSoon(0));   // 等这个文件跑完（心跳用到的东西在后面）
}
// covered：打开时就由离线缓存接管的，都经过它了，只补对话页；不是的（第一次打开、被移除后刚重新连上）连首页、左栏数据一起补
function keepNow(covered) {
  navigator.serviceWorker.ready.then(r => {
    // 首页、左栏数据、皮肤，外壳已经载入的静态文件（接口只带只读的这两个，别的不替它再取一遍），开着的对话页和页面
    const files = covered ? [] : performance.getEntriesByType('resource').map(e => e.name).filter(u => u.startsWith(location.origin) && !new URL(u).pathname.startsWith('/api/') && !new URL(u).pathname.startsWith('/term/api/'));
    const frames = [...document.querySelectorAll('#talks iframe, #views iframe')].map(f => f.src).filter(u => u && u.startsWith(location.origin));
    const chatCore = ['/term/chat', '/term/chat.css', '/term/chat.js', '/raw/catbox/lib/agent/model-picker.css', '/raw/catbox/lib/agent/model-picker.js', '/raw/catbox/web/vendor/marked.umd.js', '/raw/catbox/web/tables.js', '/raw/catbox/web/math.js', '/raw/catbox/web/vendor/marked-katex-extension.umd.js', '/raw/catbox/web/headset.js', '/raw/catbox/web/enter.js', '/raw/catbox/web/mic-key.js'];
    // 模板清单也存上：离线新建对话要选模板，这台设备上没点开过「新建」也得有
    const urls = covered ? ['/api/templates', ...chatCore] : [...new Set([location.href, '/api/tree', '/api/theme', '/api/templates', ...chatCore, ...files, ...frames])];
    r.active?.postMessage({ catbox: 'keep', urls });
  }, () => {});
}
// 无论是否启用 Service Worker（含本机桌面断网或休眠唤醒），都要响应浏览器断网/联网与切回前台事件，及时探心跳并恢复 SSE
window.addEventListener('online', () => { hostAskAt = hostStep = 0; pingSoon(400); });
window.addEventListener('offline', () => pingSoon(0));
// 手机切后台/锁屏回来时 WebView 网络栈与 Tailscale 隧道刚唤醒，留 600ms 缓冲再测心跳，避免唤醒第 0ms 撞上休眠断开的旧 socket 误报离线
document.addEventListener('visibilitychange', () => { if (!document.hidden) { pingSoon(600); holdAhead(); setTimeout(() => { if (!document.hidden) void fetchAhead(); }, 650); } });
// 对话页代码更新了：露着的那个等它空下来（没在打字、没有正在发的、没在录音）换成新的，藏着的等露出来再换；不用用户点刷新
// 露着但正忙的：只在还有这样的页时每 2 秒再看一眼，空下来就换（不靠左栏轮询）
let staleTimer = 0;
function reloadStaleChats() {
  for (const f of talks.values()) {
    if (!f.dataset.stale || f.hasAttribute('data-off')) continue;
    let free = true;
    try { free = f.contentWindow?.catboxCanReload?.() !== false; } catch { /* 跨域照换 */ }
    if (!free) { staleTimer ||= setTimeout(() => { staleTimer = 0; reloadStaleChats(); }, 2000); continue; }
    delete f.dataset.stale;
    reloadTalk(f);
  }
}
// 框里换页一律走这里：直接改 src 会往浏览器历史里塞一条，按返回先退的是框里那一页，看着像没反应。
// location.replace 不改 src 属性：换到哪记在 _src 上，f.src 读出来也是它
const frameSrc = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, 'src');
const srcOf = f => f._src || f.getAttribute('src') || '';
function goFrame(f, url) {
  if (!f._src) Object.defineProperty(f, 'src', { configurable: true, get: () => new URL(f._src, location.href).href, set: v => { f._src = v; frameSrc.set.call(f, v); } });
  f._src = url;
  if (f.isConnected && f.getAttribute('src') && f.contentWindow) try { f.contentWindow.location.replace(new URL(url, location.href).href); return; } catch { /* 换不了就照旧改 src */ }
  f.src = url;
}
// 重载对话框：先记成没载好，这期间要送进去的（分享、草稿）等新的一页载好再给，不落在马上要没了的旧页里
function reloadTalk(f) {
  delete f.dataset.ready; delete f.dataset.told;
  f.dataset.loading = '1';
  goFrame(f, verUrl(srcOf(f), Date.now(), '_cb'));
}
// 连不上电脑时顶栏下面的横条：只写显示的是几点存下的内容、正在重新连接、还是连不上；重新连接一律点右上角的刷新钮。
// 没有左上角换电脑钮的（浏览器、桌面外壳）点横条能开「换电脑」；连上了变绿「已连上」2 秒后收起
let offNow = false, offOkTimer = 0;
const hhmm = t => { const d = new Date(t), p = n => String(n).padStart(2, '0'); return `${d.toDateString() === new Date().toDateString() ? '' : `${d.getMonth() + 1}/${d.getDate()} `}${p(d.getHours())}:${p(d.getMinutes())}`; };
// 存下的时间：离线缓存里左栏数据那份回应的 Date（电脑最后一次回的时候）
const savedAt = async () => { try { return Date.parse((await caches.match(new URL('/api/tree', location.origin).href))?.headers.get('date') || '') || 0; } catch { return 0; } };
const offNote = t => { $('off-note').textContent = t; };
const offPairable = () => !hostApp() && !!(nativeHas('host.pair') || window.catbox?.hosts?.list);
function showOffMore(open) {
  if (open && !offPairable()) open = false;
  $('offbar-more').hidden = !open;
  $('offbar-main').setAttribute('aria-expanded', String(open));
  if (open) { offNote(''); $('off-pair').hidden = false; }
}
// 安卓 App 里换电脑（多对多：一台电脑配几台手机，一台手机也配几台电脑）。配过哪几台由 App 记（host.list），页面这边列出来：
// 手机顶栏左边是现在连的这台的名字，点开能换过去、移除一台、加一台（回 App 的配对界面）；离线小条里的「换电脑」开同一个菜单
let computerName = '';
const hostApp = () => (nativeHas('host.list') ? androidBridge() : null);
window.addEventListener('catbox-key', () => {
  drawHost();
  if (swRegistered) nativeSync('host.offlineReady', { url: `${location.origin}/` });
  if (nativeHas('ui.fullscreen')) nativeSync('ui.fullscreen', { on: !!fullView });
  pullPendingShare();
});
function hostInfo() {
  if (!hostApp() || !window.__catboxKey) return null;
  const j = nativeSync('host.list');
  return j && Array.isArray(j.list) ? j : null;
}
function drawHost() {
  const b = $('hostbtn'), info = hostInfo();
  if (!b) return;
  b.hidden = !info;
  if (!info) return;
  $('hostname').textContent = computerName || info.list.find(h => h.id === info.current)?.name || '';
}
function hostMenu(open, at = $('hostbtn')) {
  const m = $('hostmenu'), info = open && hostInfo();
  $('hostbtn').setAttribute('aria-expanded', String(!!info));
  if (!info) { m.hidden = true; return; }
  m.replaceChildren();
  for (const h of info.list) {
    const row = el('div', 'hrow'), go = el('button', 'go'), x = el('button', 'x', '✕'), now = h.id === info.current;
    go.type = x.type = 'button';
    go.setAttribute('role', 'menuitemradio');
    go.setAttribute('aria-checked', String(now));
    const nm = el('span', '', now && computerName ? computerName : h.name);
    nm.setAttribute('translate', 'no');
    go.append(nm);
    go.onclick = () => { hostMenu(false); if (!now || offNow) nativeSync('host.use', { id: h.id }); };
    x.setAttribute('aria-label', '移除');
    x.title = '移除';
    x.onclick = async () => { hostMenu(false); const held = await heldOn(h.id) ? '\n这台设备上还有没交给它的稿子或消息，移除就没了。' : '';   // 分行：英文是一行一行换的
      if (await sayConfirm(`移除「${nm.textContent}」？手机上不再记它，以后要连得重新配对。${held}`)) nativeSync('host.remove', { id: h.id }); };
    row.append(go, x);
    m.append(row);
  }
  const add = el('button', 'add', '添加电脑');
  add.type = 'button';
  add.onclick = () => { hostMenu(false); nativeSync('host.add'); };
  m.append(add);
  m.hidden = false;
  const r = at.getBoundingClientRect();
  m.style.left = `${Math.max(8, Math.min(r.left, innerWidth - m.offsetWidth - 8))}px`;
  m.style.top = `${Math.min(r.bottom + 6, innerHeight - m.offsetHeight - 8)}px`;
}
if ($('hostbtn')) {
  $('hostbtn').onclick = e => { e.stopPropagation(); hostMenu($('hostmenu').hidden); };
  document.addEventListener('click', e => { if (!$('hostmenu').hidden && !$('hostmenu').contains(e.target)) hostMenu(false); });
  drawHost();
}
function hideOffbar() {
  const bar = $('offbar');
  if (!bar) return;
  clearTimeout(offOkTimer);
  bar.hidden = true;
  bar.classList.remove('ok');
  delete bar.dataset.kind;
  delete bar.dataset.todo;
}
async function drawOffbar(on) {
  const bar = $('offbar');
  if (!bar || left) return;
  clearTimeout(offOkTimer);
  if (on) {
    const at = await savedAt();
    if (!offNow) return;
    const held = outbox?.waiting().length || 0;
    $('offbar-text').textContent = held ? `离线 · ${held} 处改动存在这台设备上` : at ? `离线 · 显示的是 ${hhmm(at)} 存下的内容` : '离线 · 显示的是存下的内容';
    bar.classList.remove('ok'); delete bar.dataset.kind; delete bar.dataset.todo; bar.hidden = false;
  } else if (!bar.hidden) {
    showOffMore(false);
    $('offbar-text').textContent = '已连上';
    bar.classList.add('ok'); delete bar.dataset.kind; delete bar.dataset.todo;
    offOkTimer = setTimeout(hideOffbar, 2000);
  }
}
// 重试：绕过离线缓存直接问电脑；通了整页换新。安卓 App 里再让 App 把配对的几个地址悄悄试一遍，能连别的就换过去
// 右上角刷新钮离线时点它就重新连接：钮马上转圈、横条写「正在重新连接…」，没连上横条写「还是连不上」，钮变回离线
let retrying = false;
const offText = t => { if ($('offbar-text')) $('offbar-text').textContent = t; };
async function retryOffline() {
  if (retrying) return;
  retrying = true;
  for (const id of ['mtop-refresh', 'desk-refresh']) $(id)?.classList.add('retrying');
  offText('正在重新连接…');
  const ok = await fetch('/api/tree?probe=1', { cache: 'no-store', signal: AbortSignal.timeout(PROBE_MS) }).then(r => r.ok || r.status === 403, () => false);
  if (ok && !talksHolding()) return location.reload();
  const done = () => { retrying = false; for (const id of ['mtop-refresh', 'desk-refresh']) $(id)?.classList.remove('retrying'); };
  // 通了，可对话框里有重载会丢的东西：不整页换新，照连上了处理（对话页自己补转、补传），左栏和右栏重取
  if (ok) { done(); net.fails = 0; setOffline(false); return void handleManualRefresh(); }
  const viaApp = nativeHas('host.retry') ? await new Promise(res => { window.catboxRetried = res; nativeSync('host.retry'); setTimeout(() => res(false), 15000); }) : false;
  if (viaApp && !talksHolding()) return location.reload();
  done();
  if (offNow) offText('还是连不上 · 点右上角再试');
}
async function desktopHostMenu(at) {
  const api = window.catbox?.hosts;
  const info = api?.list ? await api.list().catch(() => null) : null;
  const m = $('hostmenu');
  if (!m || !info || !Array.isArray(info.list)) return;
  m.replaceChildren();
  for (const h of info.list) {
    const row = el('div', 'hrow'), go = el('button', 'go'), now = h.id === info.current;
    go.type = 'button';
    go.setAttribute('role', 'menuitemradio');
    go.setAttribute('aria-checked', String(now));
    const nm = el('span', '', h.local ? `${h.name} (${window.catboxT ? window.catboxT('本机') : '本机'})` : h.name);
    nm.setAttribute('translate', 'no');
    go.append(nm);
    go.onclick = () => { m.hidden = true; if (!now || offNow) void api.use(h.id); };
    row.append(go);
    m.append(row);
  }
  m.hidden = false;
  const r = at.getBoundingClientRect();
  m.style.left = `${Math.max(8, Math.min(r.left, innerWidth - m.offsetWidth - 8))}px`;
  m.style.top = `${Math.min(r.bottom + 6, innerHeight - m.offsetHeight - 8)}px`;
}
if ($('offbar')) {
  $('offbar-main').onclick = () => { if (!left) showOffMore($('offbar-more').hidden); };
  $('off-repair').onclick = () => location.replace('/?probe=1');
  $('off-pair').onclick = e => { e.stopPropagation(); if (hostApp()) return hostMenu(true, $('off-pair')); if (window.catbox?.hosts?.list) return void desktopHostMenu($('off-pair')); nativeSync('host.pair'); };
}
// 连没连上电脑只看心跳（GET /api/ping?probe=1，绕过离线缓存、最多等 PROBE_MS：慢网上重新握手要三四个来回，还要跟别的请求排队，等短了会把慢当成断）：连续两次不通才算离线，离线后只要通一次就立刻恢复，
// 慢一点、切后台唤醒抖一下都不来回跳离线。平时 15 秒问一次，离线或刚不通时 1.2 秒一次；页面藏着不问，切回来/手机说网变了/离线缓存拿了存货时再问
// 心跳等满了没回音，可最后这几秒还有东西在传（大图、附件把带宽占满，心跳排在后面）：是慢不是断，算通，马上再问
const PROBE_MS = 10000, ALIVE_MS = 4000;
const net = { fails: 0, oks: 0, timer: 0, busy: false };
let swTold = null;
const tellSw = off => new Promise(resolve => {
  try {
    const c = navigator.serviceWorker?.controller;
    if (!c) return resolve();
    swTold = off;
    const ch = new MessageChannel();
    const tm = setTimeout(resolve, 200);
    ch.port1.onmessage = () => { clearTimeout(tm); resolve(); };
    c.postMessage({ catbox: 'net', off }, [ch.port2]);
  } catch { resolve(); }
});
function pingSoon(ms) {
  clearTimeout(net.timer);
  if (left) return;
  net.timer = setTimeout(() => { if (document.hidden) return; void ping(); }, ms ?? (offNow || net.fails ? 1200 : 15000));
}
let bootNeedsSync = new URLSearchParams(location.search).get('boot') === '1';
async function ping() {
  if (net.busy) return;
  net.busy = true;
  // 安卓 WebView 切网后 navigator.onLine 可能卡在 false，一律以真实心跳 /api/ping 结果为准
  const pr = await fetch('/api/ping?probe=1', { cache: 'no-store', signal: AbortSignal.timeout(PROBE_MS) }).catch(e => ({ late: e?.name === 'TimeoutError' }));
  net.busy = false;
  const busy = !!pr.late && Date.now() - aliveAt < ALIVE_MS;
  if (pr.status === 403 && !window.CatboxAndroid) { unpaired(); return; }
  const ok = busy || !!pr.ok || pr.status === 403;
  if (ok) {
    net.oks++; net.fails = 0; hostAskAt = hostStep = 0;
    if (offNow && net.oks >= 1) await setOffline(false);
    reviveEvents();
    // 离线缓存可能还记着上一次打开时的「没网」（离线时关掉、连上了再打开）：头一回通了就告诉它，左栏重取
    if (!offNow && swTold !== false && navigator.serviceWorker?.controller) { await tellSw(false); void loadTree(); }
    // 上回没交成（刚好断了一下、对话服务没起来）：通着就再交（426 旧版除外，免得每 15 秒重复弹提示条）
    if (!offNow && outbox?.failed && !outbox.stale) void syncUp();
    // 冷启动（?boot=1）0ms 先展示了缓存：一旦心跳确认电脑在线，立刻补拉一次实时左栏
    if (bootNeedsSync) {
      bootNeedsSync = false;
      try { const u = new URL(location.href); u.searchParams.delete('boot'); history.replaceState(null, '', u); } catch { /* 忽略 */ }
      await tellSw(false);
      void loadTree();
    }
  } else {
    net.fails++; net.oks = 0;
    if (!offNow && net.fails >= 2) await setOffline(true);
    else if (offNow) broadcastNet(true);   // 离线时刚开的页也要知道
    if (offNow) askHost();
  }
  pingSoon(busy ? 1200 : undefined);
}
// 安卓 App 里离线了：页面开着的那个地址可能已经不通（换了网络），隔一阵让 App 把配对的几个地址再试一遍，越问越慢
let hostAskAt = 0, hostStep = 0;
function askHost() {
  if (!nativeHas('host.retry') || retrying || Date.now() < hostAskAt) return;
  hostAskAt = Date.now() + Math.min(60000, 5000 * 2 ** hostStep++);
  nativeSync('host.retry');
}
// 在线时离线缓存拿了存货：只触发一次真实心跳核验，不凭单个慢请求直接累加失败次数（避免正常弱网抖动秒判离线）
// swTold 清掉：心跳通了会再告诉它一声「在线」、重取左栏
function netHint() { if (offNow) return; swTold = null; if (!net.busy) pingSoon(0); }
function broadcastNet(on) { for (const f of document.querySelectorAll('#talks iframe, #views iframe')) { try { f.contentWindow?.postMessage({ catbox: 'offline', on }, '*'); } catch { /* 跨域忽略 */ } } }
async function setOffline(on) {
  if (offNow !== on) {
    await tellSw(on);
    offNow = on;
    if (outbox) outbox.offline = on;
    void drawOffbar(on);
    // 各页（对话页的输入框）也知道：离线时不发
    broadcastNet(on);
    if (!on) { if (pick) void loadAgent(pick); void loadTree(); void fetchAhead(); void syncUp(); void retryClearLocation(); recoverBrokenFrames(document, { onlyVisible: true }); }
    if (booted && byId(pick)) drawTabs();
  }
  for (const id of ['mtop-refresh', 'desk-refresh']) {
    const btn = $(id);
    if (!btn) continue;
    btn.classList.toggle('offline', on);
    btn.title = on ? '离线' : updatePending ? '服务端已更新，点此刷新' : '刷新';
    btn.setAttribute('aria-label', on ? '离线' : '刷新');
  }
}
function markUpdateReady(on) {
  updatePending = !!on;
  for (const id of ['mtop-refresh', 'desk-refresh']) {
    const btn = $(id);
    if (!btn) continue;
    btn.classList.toggle('dirty', updatePending);
    if (!btn.classList.contains('offline')) btn.title = updatePending ? '服务端已更新，点此刷新' : '刷新';
  }
}
// —— 离线写的（web/outbox.js）：先存这台设备，连上了交给电脑 ——
let serverNodes = [], syncOpen = new Map(), localMoved = {}, moveWaits = 0;
const postAll = msg => { for (const f of document.querySelectorAll('#talks iframe, #views iframe')) { try { f.contentWindow?.postMessage(msg, '*'); } catch { /* 跨域忽略 */ } } };
// 安卓 App 的钥匙在页面载入以后才给，没拿到时存取都会被拒
const bridgeReady = window.__catboxKey ? Promise.resolve() : new Promise(r => window.addEventListener('catbox-key', r, { once: true }));
const outbox = (() => {
  try {
    const native = nativeCaps()?.methods?.includes?.('outbox.all');
    return createOutbox({
      store: native ? nativeStore(async (m, p) => { await bridgeReady; return nativeCall(m, p); }) : idbStore(), get: p => ask2(p), post: (p, b) => ask2(p, b),
      onChange: () => { postAll({ catbox: 'outbox' }); if (offNow) void drawOffbar(true); else refreshTodoBar(); if (booted) redrawLocal(); },
      onOrphan: name => syncNote(`「${name}」原来的上级已经不在了，先建在最上层`, 12000, 'todo'),
      onMoved: map => { Object.assign(localMoved, map); void loadTree(); },
    });
  } catch { return null; }
})();
// 存不了（无痕窗口、存储被禁）就当没有这个功能
outbox?.ready.catch(() => { window.catboxOutbox = null; });
window.catboxOutbox = outbox;
window.catboxUid = id => byId(id)?.uid || '';   // 页面按它记东西：对话移动、改名都不变
async function ask2(path, body) {
  const r = await fetch(path, { cache: 'no-store', signal: AbortSignal.timeout(30000), ...(body ? { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' }, body: JSON.stringify(body) } : {}) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(window.catboxErr ? window.catboxErr(r.status, j.error, '没成功，稍后再试') : (j.error || '没成功，稍后再试')), { status: r.status });
  return j;
}
// 离线新建、还没交上去的对话：接在上级后面
function withLocal(list) {
  const out = [...list], live = new Set(list.map(n => n.uid).filter(Boolean));
  for (const c of outbox?.chats() || []) {
    if (live.has(c.uid)) continue;
    const up = c.parent && (out.find(n => n.uid && n.uid === c.parent.uid) || out.find(n => n.id === c.parent.id));
    const node = { id: localId(c.uid), uid: c.uid, name: c.name, parent: up?.id || '', depth: up ? up.depth + 1 : 0, group: '', icon: '', dir: '', missing: false, template: c.template, tabs: [], uiStamps: {}, services: 0, phase: '', doneAt: 0, seenAt: 0, local: true, error: ['stop', 'bad'].includes(c.state) ? c.error || '没建成' : '', suggests: [] };
    let at = out.length;
    if (up) { at = out.indexOf(up) + 1; while (at < out.length && out[at].id.startsWith(`${up.id}.`)) at++; }
    out.splice(at, 0, node);
  }
  // 对话归档或删掉以后才交、没处可落的稿子：在左栏给它一行，点开能看全文、复制、删掉
  for (const d of outbox?.docs() || []) {
    if (d.state !== 'lost' || live.has(d.uid) || out.some(n => n.uid === d.uid)) continue;
    out.push({ id: localId(d.uid), uid: d.uid, name: d.chatName || d.name || d.path, parent: '', depth: 0, group: '', icon: '', dir: '', missing: false, template: '', tabs: [], uiStamps: {}, services: 0, phase: '', doneAt: 0, seenAt: 0, local: true, suggests: [] });
  }
  return out;
}
let localSig = '';
function redrawLocal() {
  const sig = JSON.stringify([(outbox?.chats() || []).map(c => [c.uid, c.state, c.error]), outbox?.waiting().map(x => [x.id || x.uid, x.state === 'lost'])]);
  if (sig === localSig) return;
  localSig = sig;
  nodes = shape();
  if (!byId(pick)) return;   // 正看着的那段刚换成正式编号：等左栏取回来再接过去
  drawTree();
  if (document.body.dataset.pane === 'right' || !narrow.matches) drawTabs();
}
const docsOn = n => (outbox && n ? outbox.docs(n.uid || outbox.uidOf(n.id)) : []);
// 正在写的、刚定下用哪份的：这一页先留着（连上交完了也不收，能接着写、能撤回）；换到别的对话才收
let writeHold = '';
window.catboxWriteHold = id => { writeHold = id; };
window.catboxDirOf = id => byId(id)?.dir || '';   // 对话页把回复里的相对路径接到对话目录上
const hasWriteHost = n => !!(n?.tabs || n?.ui || []).some(u => u.writeHost && u.name !== '设置' && (!narrow.matches || u.mobile !== false));
const needWrite = n => {
  if (!n) return false;
  if (syncOpen.has(n.id) || writeHold === n.id) return true;
  const docs = docsOn(n);
  if (!docs.length) return false;
  if (offNow || n.local || docs.some(d => d.conflict || d.error)) return true;
  // 声明了 offline.tab 的模板页在线也会经 catboxOutbox 存稿，正常暂存/推送中的改动不切走原页签
  return !hasWriteHost(n) && docs.some(d => (d.base ? d.text !== d.base.text : false) || d.sent);
};
function todoText() {
  const both = syncOpen.size, left = outbox?.waiting() || [], pending = left.length;
  // 只剩要用户定发不发的：没有出错，不说「没交上」
  if (!both && pending && left.every(x => x.state === 'ask')) return `有 ${pending} 句离线时写的话，等你定还发不发`;
  return both ? `${both} 篇稿子两边都改过，打开左栏标着「要合稿」的对话` : pending ? `还有 ${pending} 处没交上，打开对话看原因` : '';
}
function refreshTodoBar() {
  const bar = $('offbar');
  if (!bar || bar.hidden || offNow || left || bar.dataset.kind !== 'todo' || !bar.dataset.todo || outbox?.stale) return;
  const text = todoText();
  if (!text) hideOffbar();
  else if (bar.dataset.todo !== text) syncNote(text, 12000, 'todo', { todo: true });
}
// 连上了：先交，再把能离线改的稿子预存一份（只有手机、平板这类会断开的设备要存）
async function syncUp() {
  if (!outbox) return;
  try { await outbox.ready; } catch { return; }
  const before = outbox.waiting().length;
  if (before) syncNote('正在交给电脑…', 30000, 'busy');
  await outbox.flush();
  await loadSync();
  if (before) { const todo = todoText(); syncNote(todo || '离线写的都交给电脑了', todo ? 12000 : 4000, todo ? 'todo' : '', { todo: !!todo }); }
  if (outbox.stale) syncNote('这一页是旧版，刷新后再交', 12000, 'todo');
}
// kind：空 = 办成了（绿、打勾）；todo = 还有事要你看（琥珀色、不打勾）；busy = 正在办
function syncNote(text, ms = 30000, kind = '', { todo = false } = {}) {
  const bar = $('offbar');
  if (!bar || offNow || left) return;
  clearTimeout(offOkTimer);
  $('offbar-text').textContent = text; bar.classList.add('ok'); bar.dataset.kind = kind;
  if (todo) bar.dataset.todo = text; else delete bar.dataset.todo;
  bar.hidden = false;
  offOkTimer = setTimeout(hideOffbar, ms);
}
// 一次只取一份，取的时候又变了就再取一遍：先发后到的旧结果不盖新的
let syncJob = null, syncAgain = false;
function loadSync() {
  if (syncJob) { syncAgain = true; return syncJob; }
  syncJob = (async () => { try { do { syncAgain = false; await loadSyncOnce(); } while (syncAgain); } finally { syncJob = null; } })();
  return syncJob;
}
async function loadSyncOnce() {
  try {
    const conflicts = offlineOn && outbox ? await outbox.refresh() : (await ask2('/api/sync')).conflicts;
    // 稿子合好了，等着它的那几句话接着发
    if (outbox?.waiting().some(x => x.state === 'held') && !conflicts.length) void outbox.flush();
    const next = new Map(conflicts.map(c => [c.chat, c]));
    if ([...next.keys()].join() === [...syncOpen.keys()].join()) return;
    syncOpen = next;
    // 顶部冲突提示条实时跟着冲突数更新或收起
    refreshTodoBar();
    if (booted) { drawTree(); if (byId(pick) && (!narrow.matches || document.body.dataset.pane === 'right')) drawTabs(); }
  } catch { /* 没连上：连上了再取 */ }
}
async function addLocal(got) {
  if (got.hidden || isHiddenId(got.parent)) { await sayAlert('无痕对话不往设备上存，连上电脑再建'); return; }
  const up = byId(got.parent), here = byId(pick), tpls = await fetch('/api/templates').then(r => r.json()).then(j => j.templates || [], () => []);
  let id;
  try { ({ id } = await outbox.newChat({ name: got.name, parent: up ? { id: up.id, uid: up.uid } : null, from: here ? { id: here.id, uid: here.uid } : null, template: got.template, docs: tpls.find(t => t.id === got.template)?.offlineDocs || [] })); }
  catch { await sayAlert('没存进这台设备，先别关这一页'); return; }
  if (got.parent) { closed.delete(got.parent); saveClosed(); }
  nodes = shape(); drawTree(); enter(id);
}
// 对话页：离线时、还没交上去的对话里说的话
// 安卓 App 里：系统到底给没给麦克风，没给就当场弹系统的授权窗口。回 true / false；不在 App 里回 null
// 蓝牙耳机收音（headset.js 用）：切过去回 { name, release }，没有耳机回 null，不在 App 里回 undefined。几处同时在录的，最后一处放了才切回手机；录着的、正在切的页面没了也算放了：
// 重载的窗口还是那个，不算关，靠它走时的 pagehide；整个框拿掉的看 closed
const headsetHolds = new Set();
let headsetWatch = 0, headsetNow = null;
const headsetFree = hold => {
  if (!headsetHolds.delete(hold)) return;
  try { hold.win.removeEventListener('pagehide', hold.gone); } catch { /* 已经换成别的网站的页 */ }
  if (headsetHolds.size) return;
  clearInterval(headsetWatch); headsetNow = null; nativeSync('mic.headset', { on: false });
};
window.catboxHeadset = async win => {
  if (!androidBridge()) return undefined;
  if (!nativeHas('mic.headset')) return null;
  const hold = { win, gone: () => headsetFree(hold) }; headsetHolds.add(hold);
  win.addEventListener('pagehide', hold.gone);
  if (headsetHolds.size === 1) {
    headsetNow = nativeCall('mic.headset', { on: true }, 6000).catch(() => null);
    headsetWatch = setInterval(() => { for (const h of headsetHolds) if (h.win?.closed) headsetFree(h); }, 2000);
  }
  const got = await headsetNow;
  if (!got) headsetFree(hold);
  if (!headsetHolds.has(hold)) return null;
  return { name: got.name || '', release: () => headsetFree(hold) };
};
// 只看连着哪个耳机、不切线路（headset.js 的 catboxHeadsetName 用）：回名字，没连回 ''，老版本 App 说不准回 null，不在 App 里回 undefined
window.catboxHeadsetPeek = async () => {
  if (!androidBridge()) return undefined;
  if (!nativeHas('mic.peek')) return null;
  try { const got = await nativeCall('mic.peek', {}, 4000); return got ? got.name || 'Bluetooth' : ''; } catch { return null; }
};
// 接着哪些麦克风、这一刻真在用哪个（headset.js 的 catboxMics、catboxMicNow 用）：老版本 App、不在 App 里回 null
const micAsk = (method, ms) => async () => { if (!androidBridge() || !nativeHas(method)) return null; try { return await nativeCall(method, {}, ms) || null; } catch { return null; } };
window.catboxMicList = micAsk('mic.list', 4000); window.catboxMicUsed = micAsk('mic.now', 4000);
window.catboxMic = async () => { if (!nativeHas('permission.request')) return null; try { return !!(await nativeCall('permission.request', { name: 'mic' }, 60000))?.granted; } catch { return null; } };
window.catboxLocalError = id => byId(id)?.error || '';
window.catboxNoHold = id => isHiddenId(id);   // 无痕对话的话不往设备上存
window.catboxSay = m => { const n = byId(m.id); if (isHiddenId(m.id)) throw new Error('无痕对话不存'); return outbox.say({ ...m, uid: n?.uid }).then(id => { void outbox.flush().then(() => { if (outbox.failed && !offNow) pingSoon(0); }); return id; }); };   // 没交成就马上问一声电脑在不在，通了接着交，不等下一次例行心跳
// 要移除的那台电脑，这台设备上还有没交给它的吗
async function heldOn(hostId) { try { return nativeCaps()?.methods?.includes?.('outbox.count') ? Number(await nativeCall('outbox.count', { id: hostId })) > 0 : false; } catch { return false; } }
let booted = false, treeJob = null, treeAgain = false;
const dropping = new Set();   // 这一页正在归档、删掉的：左栏里没了不算「在别处」
// 刚新建、要打开的那段：取左栏慢、超时没取到时它还不在树里，打开就落空了；记着，等它出现在左栏里再打开（这期间手点了别的就不管了）
let wantPick = null;
// 打开一段：新建好了、从别处跳来的。手机上直接进到「对话」那一栏，不停在列表里
function enter(id) { choose(id, true); revealPick(); if (narrow.matches) slide('mid'); }
function takeWantPick() {
  if (!wantPick || !byId(wantPick.id)) return false;
  const w = wantPick; wantPick = null;
  // 手点过别的、或过了一分钟才出来：不再拽过去
  if (picked.at > w.at || performance.now() - w.at > 60000) return false;
  enter(w.id);
  return true;
}
// 等着刷新完再往下做的（藏掉、归档、新建后要换对话）：这一次被后发的刷新顶掉了，就等最新那次画完，拿到的才是新数据
// 一次只取一份左栏：正在取的时候又要取（事件、轮询、改完了要看），记一笔，这份回来后马上再取一次；
// 不能新的顶掉旧的——电脑忙、网慢、树大时一份要一秒半以上，轮询一直顶，就一份都画不上，还越堆越多
function loadTree() {
  if (treeJob) { treeAgain = true; return treeJob; }
  treeJob = (async () => {
    try { do { treeAgain = false; await loadTreeOnce(); } while (treeAgain); }
    finally { treeJob = null; }
  })();
  return treeJob;
}
try { localStorage.removeItem('catbox-sched-fold'); } catch { /* 存不了的不用清 */ }   // 「任务」页不再分组折叠，存着的里面有对话编号
const BY_ID = ['catbox-draft:', 'catbox-said:', 'catbox-items:', 'catbox-ahead:', 'catbox.tune.', 'catbox.tab.', 'catbox.set.', 'catbox.todoSeen.', 'catbox-proj-dev-tab:'];
// 移到别的上级下面的对话编号变了（清单里的 renamed：旧编号 → 新编号）：这台设备上按编号存的跟着搬过去，新编号已经有的不盖；
// 开着旧编号的框收掉。得在 forgetGone 之前跑，不然旧编号的当成没了的清掉。回正看着的那段是不是换了编号
function adoptRenamed(renamed) {
  let picked = false, folds = false, seen = false;
  const items = (() => { try { return JSON.parse(localStorage.getItem('catbox-items') || '[]'); } catch { return []; } })();
  let order = Array.isArray(items) ? items : [];
  const lastTpl = keep.get('lastTpl', {}) || {};
  let tpl = false;
  const lv = keep.get('lastView', null);
  let lvChanged = false;
  for (const from of Object.keys(renamed || {})) {
    let to = from;
    for (const past = new Set(); Object.hasOwn(renamed, to) && !past.has(to);) { past.add(to); to = String(renamed[to]); }
    if (to === from || byId(from) || !byId(to)) continue;
    dropTalk(from); dropViews(from);
    const toHid = isHiddenId(to);
    if (toHid) {
      for (const p of ['tab', 'set', 'todoSeen']) {
        const k = `${p}.${from}`;
        if (memChatKeep.has(k)) { memChatKeep.set(`${p}.${to}`, memChatKeep.get(k)); memChatKeep.delete(k); }
      }
      try {
        const d = localStorage.getItem(`catbox-draft:${from}`) || sessionStorage.getItem(`catbox-draft:${from}`);
        if (d && !sessionStorage.getItem(`catbox-draft:${to}`)) sessionStorage.setItem(`catbox-draft:${to}`, d);
      } catch { /* 存储用不了就算了 */ }
      purgeChatStorage([from, to], { keepDraftInSession: false });
      if (closed.delete(from)) { closed.add(to); folds = true; }
      if (seenDone[from]) { seenDone[to] = Math.max(seenDone[to] || 0, seenDone[from]); delete seenDone[from]; seen = true; }
      if (pick === from) { pick = to; picked = true; }
      continue;
    }
    try {
      for (const k of BY_ID) {
        const v = localStorage.getItem(k + from);
        if (v == null) continue;
        localStorage.removeItem(k + from);   // 先拿掉再写：快存满时也搬得动
        if (localStorage.getItem(k + to) == null) localStorage.setItem(k + to, v);
      }
      if (order.includes(`catbox-items:${from}`)) { order = [...new Set(order.map(k => (k === `catbox-items:${from}` ? `catbox-items:${to}` : k)))]; localStorage.setItem('catbox-items', JSON.stringify(order)); }
    } catch { /* 存储用不了就算了 */ }
    if (Object.hasOwn(lastTpl, from)) { lastTpl[to] ??= lastTpl[from]; delete lastTpl[from]; tpl = true; }
    if (closed.delete(from)) { closed.add(to); folds = true; }
    if (seenDone[from]) { seenDone[to] = Math.max(seenDone[to] || 0, seenDone[from]); delete seenDone[from]; seen = true; }
    if (pick === from) { pick = to; keep.set('pick', pick); picked = true; }
    if (lv?.pick === from) { lv.pick = to; lvChanged = true; }
  }
  if (tpl) keep.set('lastTpl', lastTpl);
  if (folds) saveClosed();
  if (seen) saveSeenDone();
  if (lvChanged) keep.set('lastView', lv);
  return picked;
}
// 彻底清理指定对话编号在本机浏览器存储里的所有痕迹（按编号分键的与聚合对象里的）；
// 无痕对话还留着当前会话的草稿时（keepDraftInSession）把草稿挪进 sessionStorage，彻底删除/已消失的连 sessionStorage 一并清掉
function purgeChatStorage(list, { keepDraftInSession = false, dropMem = false } = {}) {
  const drop = new Set([...list].filter(Boolean));
  if (!drop.size) return;
  if (dropMem) {
    for (const id of drop) {
      for (const p of ['tab', 'set', 'todoSeen']) memChatKeep.delete(`${p}.${id}`);
      closed.delete(id);
      delete seenDone[id];
    }
  }
  try {
    for (const id of drop) {
      const draft = `catbox-draft:${id}`;
      if (keepDraftInSession) {
        const old = localStorage.getItem(draft);
        if (old && !sessionStorage.getItem(draft)) sessionStorage.setItem(draft, old);
      } else {
        sessionStorage.removeItem(draft);
      }
      for (const k of BY_ID) localStorage.removeItem(k + id);
    }
    const order = JSON.parse(localStorage.getItem('catbox-items') || '[]');
    if (Array.isArray(order)) {
      const next = order.filter(k => !k.startsWith('catbox-items:') || !drop.has(k.slice(13)));
      if (next.length !== order.length) localStorage.setItem('catbox-items', JSON.stringify(next));
    }
    if (drop.has(keep.get('pick', ''))) localStorage.removeItem('catbox.pick');
    const lv = keep.get('lastView', null);
    if (lv && drop.has(lv.pick)) localStorage.removeItem('catbox.lastView');
    const storedClosed = keep.get('closed', null);
    if (Array.isArray(storedClosed) && storedClosed.some(id => drop.has(id))) {
      keep.set('closed', storedClosed.filter(id => !drop.has(id)));
    }
    for (const k of ['catbox.seenDone', 'catbox.lastTpl']) {
      const raw = localStorage.getItem(k);
      if (!raw) continue;
      const obj = JSON.parse(raw);
      if (!obj || typeof obj !== 'object' || Array.isArray(obj)) continue;
      let changed = false;
      for (const id of drop) if (Object.hasOwn(obj, id)) { delete obj[id]; changed = true; }
      if (changed) localStorage.setItem(k, JSON.stringify(obj));
    }
  } catch { /* 存储用不了就算了 */ }
}
// 没发出的草稿：对话归档后按它不变的编号（uid）另存 30 天（和归档保留期一样），恢复回来放回输入框；同名新建的是另一个 uid，看不到。
// uid 按编号记在这台设备上（页面关着时被归档的也认得）；无痕对话不记
function keepDrafts(goneId = '', goneUid = '') {
  try {
    const was = { ...(keep.get('uids', {}) || {}), ...(goneUid ? { [goneId]: goneUid } : {}) }, now = {}, kept = keep.get('lostDrafts', {}) || {};
    for (const n of nodes) if (n.uid && !isHiddenNode(n)) now[n.id] = n.uid;
    for (const [id, uid] of Object.entries(was)) {
      if (now[id] === uid) continue;
      const moved = Object.values(now).includes(uid), draft = localStorage.getItem(`catbox-draft:${id}`);
      if (moved || !draft) continue;
      kept[uid] = { draft, at: Date.now() };
      localStorage.removeItem(`catbox-draft:${id}`);
    }
    for (const [uid, x] of Object.entries(kept)) if (Date.now() - x.at > 30 * 86400000) delete kept[uid];
    for (const [id, uid] of Object.entries(now)) {
      if (!kept[uid]) continue;
      if (!localStorage.getItem(`catbox-draft:${id}`)) localStorage.setItem(`catbox-draft:${id}`, kept[uid].draft);
      delete kept[uid];
    }
    keep.set('lostDrafts', kept);
    keep.set('uids', now);
  } catch { /* 存储用不了就算了 */ }
}
// 归档时才补上编号的那段（清单里还没有 uid）：从归档里认
const trashUid = id => fetch('/api/trash', { signal: AbortSignal.timeout(8000) }).then(r => r.json()).then(t => t.items?.find(x => x.id === id && !x.gone)?.uid || '', () => '');
// 正开着的对话在别处归档或删掉了：说一声，不然像是自己跳走的；打到一半的字摆出来能复制
function draftText(id) {
  try { return JSON.parse(localStorage.getItem(`catbox-draft:${id}`) || sessionStorage.getItem(`catbox-draft:${id}`) || 'null')?.text || ''; } catch { return ''; }
}
function sayGone({ node: n, draft, uid }) {
  const lines = [`「${n.name || n.id}」已在别处归档或删除。`];
  if (!isHiddenNode(n)) lines.push('归档的能从左栏底下的「归档」恢复。');
  if (draft) lines.push(uid ? '没发出的字在下面；从归档恢复后也会回到输入框。' : '没发出的字在下面，关掉这个框就没了。');
  void notice(lines.join('\n'), false, { quote: draft });
}
// 这台设备上按对话存的草稿、发过的话、离线记录、模型选择、页签/面板与聚合状态：对话已经不在了（归档、删掉）就清掉——
// 不然以后在同一个地方建个同名的（编号一样），打开就冒出旧对话没发的话和聊天记录；没取到完整清单时不动
function forgetGone() {
  if (!nodes.some(n => n.id === 'catbox')) return;
  const ids = new Set(nodes.map(n => n.id));
  const gone = new Set();
  try {
    for (const k of Object.keys(localStorage)) {
      for (const p of BY_ID) {
        if (k.startsWith(p)) {
          const id = k.slice(p.length);
          if (id && !ids.has(id)) gone.add(id);
          break;
        }
      }
    }
    const order = JSON.parse(localStorage.getItem('catbox-items') || '[]');
    if (Array.isArray(order)) for (const k of order) if (k.startsWith('catbox-items:') && !ids.has(k.slice(13))) gone.add(k.slice(13));
    const p = keep.get('pick', '');
    if (p && !ids.has(p)) gone.add(p);
    const lv = keep.get('lastView', null);
    if (lv?.pick && !ids.has(lv.pick)) gone.add(lv.pick);
    for (const id of keep.get('closed', []) || []) if (id && !ids.has(id)) gone.add(id);
    for (const k of ['catbox.seenDone', 'catbox.lastTpl']) {
      const obj = JSON.parse(localStorage.getItem(k) || 'null');
      if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
        for (const id of Object.keys(obj)) if (id && !ids.has(id)) gone.add(id);
      }
    }
    for (const k of Object.keys(sessionStorage)) if (k.startsWith('catbox-draft:') && !ids.has(k.slice(13))) sessionStorage.removeItem(k);
  } catch { /* 存储用不了就算了 */ }
  if (gone.size) purgeChatStorage(gone, { keepDraftInSession: false, dropMem: true });
}
function treeFailed() {
  const box = $('tree');
  if (box.querySelector('.treefail')) return;
  const tip = el('div', 'treefail'), again = el('button', 'treefail-again', '重试');
  again.type = 'button';
  again.onclick = async () => { again.disabled = true; again.textContent = '正在重试…'; try { await loadTree(); } finally { again.disabled = false; again.textContent = '重试'; } };
  tip.append(el('span', '', '没取到对话列表'), again);
  box.replaceChildren(tip);
}
// 左栏最底下固定的「归档」：归档的对话，能恢复；本地还有的才算进个数（跟着左栏取，重画、搜索时不重问）
const countArchived = () => fetch('/api/trash').then(r => (r.ok ? r.json() : null)).then(j => { const k = (j?.items || []).filter(x => !x.gone).length, c = $('recycle-n'); if (j && c) { c.hidden = !k; c.textContent = String(k); $('recycle').setAttribute('aria-label', !k ? window.catboxT?.('归档') || '归档' : window.catboxLang === 'en' ? `Archive, ${k}` : `归档，${k} 条`); } }, () => {});
let treeRetry = 0, treeMiss = 0;
// 这台设备被移除了、登录凭据没了：存着的外壳照样打得开，但什么都取不到。换到配对页（probe 绕过离线缓存），一次打开只换一回。
// 先问电脑是不是移除了这台、换了密码（web/wipe.js 的 outWhy）：是就清掉存着的对话再走；它没说原因的不清，有没交的就留在原页；没问到的当没这回事，下次心跳再说
let left = false;
async function unpaired() {
  if (left) return;
  left = true;
  clearTimeout(net.timer);
  const why = await outWhy();
  if (why) return void leave();
  if (leaving) return;
  if (why == null) { left = false; pingSoon(1200); if (!nodes.length || window.CatboxAndroid) treeRetry ||= setTimeout(() => { treeRetry = 0; if (!document.hidden) void loadTree(); }, 5000); return; }
  if (!outbox?.waiting?.().length) { location.replace('/?probe=1'); return; }
  stayLeft();
}
// 清掉存着的对话，到登录页。只在内存里、走了就没的（正在录的音、没写进去的稿子）还在时先不走，横条上给去配对；存着的照样当场清，登录页会再清一遍这期间写回来的
let leaving = false;
async function leave() {
  if (leaving) return;
  leaving = left = true;
  clearTimeout(net.timer); es?.close(); es = null;
  const held = () => talksHolding() || !!outbox?.docs().some(d => d.unsaved);
  const drop = () => { for (const f of document.querySelectorAll('#talks iframe, #views iframe')) f.remove(); };   // 框先拿掉：打到一半的稿子当场存下，也没人再往回写
  const stay = held();
  if (stay) stayLeft(); else drop();
  await wipe(outbox);
  const go = () => { if (held()) { setTimeout(go, 2000); return; } drop(); location.replace('/?probe=1'); };
  go();
}
// 别的标签页发现被移除了、开始清：这页也走，不等自己的心跳
addEventListener('storage', e => { if (e.key === MARK && e.newValue) void leave(); });
function stayLeft() {
  const bar = $('offbar');
  if (!bar) return;
  clearTimeout(offOkTimer);
  $('offbar-text').textContent = '这台设备已被移除 · 没交的还在，重新配对后再交';
  bar.classList.remove('ok'); delete bar.dataset.kind; delete bar.dataset.todo; bar.hidden = false;
  $('offbar-more').hidden = false; $('off-pair').hidden = true; $('off-repair').hidden = false;
}
// 对话树本身的样子（有哪些对话、叫什么、挂在谁下面）：归档、恢复、移动、改名、新建后变了，给汇总下级数据的各页发 chats，让它们重取。
// tree 事件忙闲一变就发，页面不拿它重取
let treeShape = '';
function tellShape(list) {
  const shape = JSON.stringify(list.map(n => [n.id, n.name, n.parent || '', !!n.hidden, !!n.missing, n.template || '']));
  const changed = treeShape && shape !== treeShape;
  treeShape = shape;
  if (!changed) return;
  eventBus?.postMessage({ topic: 'chats', data: {} });
  void checkTriage(); void loadSync();
}
async function loadTreeOnce() {
  // 一次只取一份：这份要是一直挂着不回（手机网络半断），后面的刷新全被挡住、左栏就再也不动了，所以到点不回就放掉，下一轮再取
  const asked = Date.now();
  const j = await api('/api/tree', undefined, { timeout: 15000, headers: nodes.length ? null : { 'X-Catbox-First': '1' } }).catch(e => { if (e.status === 403) unpaired(); return null; });
  // 没取到，或回到一半断了（读出来不是完整的一份）：取到过的留着上一份；一次都没取到的说一声、给个重试，不留一片空白
  // 过 5 秒自己再取，不用等 30 秒一次的兜底（被放掉的这一份可能正好带着一次变动）；一直取不到的越隔越久，最多半分钟
  if (!Array.isArray(j?.nodes)) {
    if (!nodes.length) treeFailed();
    if (!treeRetry) treeRetry = setTimeout(() => { treeRetry = 0; if (!document.hidden) void loadTree(); }, Math.min(30000, 5000 * 2 ** treeMiss++));
    return;
  }
  // 连不上电脑时拿到的是这台设备上存着的旧清单：手上有的更新就不换；头一次打开照画，但不当成「对话没了」去清东西
  if (j.kept && nodes.length) return;
  // 被移除过、又连上了：撤掉记号，离线缓存接着存（这一份和开着的页补存）
  if (!j.kept && !left && await settle(asked, outbox) && offlineOn) keepNow(false);
  clearTimeout(treeRetry); treeRetry = treeMiss = 0;
  if (j.stamp && !j.kept) {
    const [shellTag, chatTag] = await bootTags;
    await tellStamp(j.code);
    if (!built) {
      built = j.stamp;
      const old = shellTag && j.code && shellTag !== j.code.shell;
      if (chatTag && j.code && chatTag !== j.code.chat) for (const f of talks.values()) f.dataset.stale = '1';
      // 这次打开直接用了存着的外壳，电脑上却已经是新的：刚打开还没开始用，直接换；用了一会儿的，刷新钮亮起来由人点。同一版只自动换一次
      if (old) {
        let done = performance.now() > 8000;
        try { done ||= sessionStorage.getItem('catbox.codeReload') === j.code.shell; sessionStorage.setItem('catbox.codeReload', j.code.shell); } catch { done = true; }
        if (!done) { reloadHere(); return; }
        markUpdateReady(true);
      }
    }
    if (j.stamp !== built) markUpdateReady(true);
  }
  if (j.chatStamp) { if (chatBuilt && j.chatStamp !== chatBuilt) for (const f of talks.values()) f.dataset.stale = '1'; chatBuilt = j.chatStamp; }
  reloadStaleChats();
  const prevPick = pick, prevParent = byId(pick)?.parent || '', wasGone = !!byId(pick)?.missing;
  const before = JSON.stringify(nodes), tabsBefore = JSON.stringify(byId(pick)?.tabs || byId(pick)?.ui || []);
  const prevNode = byId(pick);
  serverNodes = j.nodes; nodes = shape(); home = j.home || ''; chatsDir = j.chats || '';
  if (!j.kept) tellShape(serverNodes);
  purgeChatStorage(nodes.filter(isHiddenNode).map(n => n.id), { keepDraftInSession: true });
  void countArchived();
  // SSE tree 抢在 /api/sync/push 返回前到达时，withLocal 已按 uid 移除 local-<uid>，先补齐映射再交给 adoptRenamed 迁移
  for (const n of serverNodes) {
    if (!n.uid) continue;
    const lid = localId(n.uid);
    if (pick === lid || outbox?.chats().some(c => c.uid === n.uid) || outbox?.docs(n.uid).some(d => d.id === lid || d.state === 'lost') || outbox?.messages(lid).length) {
      localMoved[lid] = n.id;
    }
  }
  const moved = adoptRenamed({ ...(j.kept ? {} : j.renamed), ...localMoved });
  // 开着的这段没了（不是换了编号、也不是这一页自己删的）：清掉之前先把没发的字拿出来
  const lost = booted && !j.kept && prevNode && !prevNode.local && !byId(pick) && !localMoved[pick] && !dropping.has(prevNode.id) ? { node: prevNode, draft: draftText(prevNode.id) } : null;
  // 能从归档恢复的（归档里有这段的不变编号），草稿另存着等它回来
  if (lost?.draft && !isHiddenNode(lost.node)) lost.uid = lost.node.uid || await trashUid(lost.node.id);
  if (!j.kept) { keepDrafts(lost?.node.id, lost?.uid); forgetGone(); }
  if (booted && takeWantPick()) { drawTree(); revealPick(); return; }
  // 试用版：「平台」旁边挂上「试用版」、左栏打斜纹，和正式版一眼分得开
  if (j.computer && j.computer !== computerName) { computerName = j.computer; nativeSync('host.rename', { name: computerName }); try { window.catbox?.hosts?.rename?.(computerName); } catch { /* 非桌面壳忽略 */ } drawHost(); }
  if (j.staging && !staging) { staging = true; document.documentElement.classList.add('staging'); $('home').append(el('b', 'stage', '试用版')); }
  // 正看着的是离线新建的，刚换成正式编号、这份清单还是换之前取的：先不动，马上再取一份（几次都没有就当它没了）
  if (booted && !byId(pick) && localMoved[pick] && moveWaits++ < 8) { void loadTree(); if (moveWaits > 2) await new Promise(r => setTimeout(r, 500)); return; }
  moveWaits = 0;
  if (!byId(pick)) {
    const fallback = (prevParent && byId(prevParent)?.id) || nodes[0]?.id || '';
    if (booted && fallback) {
      if (prevPick) { dropTalk(prevPick); dropViews(prevPick); }
      drawTree();
      choose(fallback);
      if (lost) sayGone(lost);
      return;
    }
    pick = fallback;
  }
  // 换了编号的；头一回没取到清单、这次才取到的（中栏还没开过）：都重新打开一遍
  if (booted && (moved || !prevNode)) { drawTree(); choose(pick); revealPick(); return; }
  // 开着的这段文件夹没了（移动硬盘拔了）或又回来了：中栏跟着换
  if (booted && byId(pick) && !!byId(pick).missing !== wasGone) { drawTree(); choose(pick); return; }
  const cur = byId(pick);
  if (ended(cur) && !document.hidden && !awayPane()) markSeen(pick, cur.doneAt);
  for (const n of nodes) {
    if (ended(n) && (seenDone[n.id] || 0) >= n.doneAt && (n.seenAt || 0) < n.doneAt) {
      n.seenAt = seenDone[n.id];
      void api('/api/chat/seen', { id: n.id, at: seenDone[n.id] }).catch(() => {});
    }
  }
  noteAhead();
  if (!j.kept) {
    const live = new Set(nodes.map(n => n.id));
    for (const k of [...views.keys()]) {
      const owner = k.split('|')[0];
      if (owner && !owner.startsWith('local:') && !live.has(owner)) dropViews(owner);
    }
  }
  if (JSON.stringify(nodes) !== before) { drawTree(); drawHead(); syncUiStamps(); }
  void fetchAhead();
  // 当前对话的页加了、删了或改了（比如手改 .catbox/chat.json 的 tabs），右栏页签栏跟着重画，不用切走再切回来
  if (JSON.stringify(byId(pick)?.tabs || byId(pick)?.ui || []) !== tabsBefore) {
    if (narrow.matches && document.body.dataset.pane !== 'right') scheduleRight();
    else { clearTimeout(rightTimer); rightTimer = 0; rightPending = false; drawTabs(); }
  }
}
// 加对话的对话框：名字、放在哪、选模板（按 requires 过滤、suggests 置顶、limit 满了显示「打开」）、目录
let home = '', chatsDir = '';
const topOf = id => { let n = byId(id); while (n?.parent) n = byId(n.parent); return n; };
const tidy = p => { const out = []; for (const s of p.split('/')) { if (s === '..') out.pop(); else if (s !== '.') out.push(s); } return out.join('/'); };
// 预览要建的目录名，跟服务端 core/tree.mjs 的 dirStem 同一套：Windows 不收的字符换成 -，去掉头尾的点和空格，按字节截短；分隔符跟着上级目录走
const dirStem = name => {
  let s = String(name || '').trim().replace(/[<>:"\/\\|?*\u0000-\u001f]/g, '-').replace(/^[.\s]+/, '').replace(/[.\s]+$/, '');
  const bytes = t => new TextEncoder().encode(t).length;
  if (bytes(s) > 120) { const cut = [...s]; while (bytes(cut.join('')) > 120) cut.pop(); s = cut.join('').replace(/[.\s]+$/, ''); }
  return s;
};
const sepOf = dir => (/\\/.test(dir) && !dir.includes('/') ? '\\' : '/');
const baseOf = (parentId, tplId = '', tpls = []) => {
  const p = byId(parentId);
  if (!p) return chatsDir;
  const sub = p.childrenIn || '';
  if (!sub) return p.dir;
  const tpl = tpls.find(t => t.id === tplId);
  // 上级写了 suggests 的，只有那几个模板建进 childrenIn（自媒体的剪辑进 videos/，直播就放在自媒体目录下）
  const useSub = p.suggests?.length ? p.suggests.includes(tplId) : true;
  return useSub ? tidy(`${p.dir}/${sub}`) : p.dir;
};
function ask(want, template) {
  return new Promise(async resolve => {
    const d = $('ask'), name = $('ask-name'), btn = $('ask-dir'), where = $('ask-in'), sk = $('ask-skill'), yes = $('ask-yes');
    let picked = '', touched = false;
    where.textContent = '';
    where.append(new Option('最上层', ''));
    // 猫窝在左栏跟着界面语言叫（英文是 CatBox），这里也一样；别的对话名是用户起的，不翻；藏起无痕对话时不暴露无痕项
    for (const n of nodes) {
      if (!showHidden && n.hidden) continue;
      where.append(new Option(`${'\u3000'.repeat(n.depth)}放在「${n.id === 'catbox' ? (window.catboxT?.(n.name) || n.name) : n.name}」下面`, n.id));
    }
    const top = topOf(pick);
    where.value = want ?? (top && (top.id !== 'catbox' || pick !== 'catbox') ? top.id : '');
    // 名字先填好默认的「新对话」（英文界面是 New chat），同一层已经有了就往后编号；用户改过就不再替他换
    const defaultName = () => {
      const base = window.catboxT?.('新对话') || '新对话', taken = new Set(nodes.filter(n => (n.parent || '') === (where.value || '')).map(n => n.name));
      let k = 1, v = base;
      while (taken.has(v)) v = `${base} ${++k}`;
      return v;
    };
    let autoName = true;
    // 先把框打开，模板那块转圈等 /api/templates 回来；等的时候能取消，「好」先不能点
    const tplWait = el('div', 'tplwait'); tplWait.append(el('span', 'cb-loading inline'));
    let quit = false;
    const quitEarly = () => { if (quit) return; quit = true; tplWait.remove(); if (d.open) d.close('no'); resolve(null); };
    $('ask-title').textContent = '新对话'; name.value = defaultName(); name.oninput = () => { autoName = false; early = false; };
    $('ask-tpl').hidden = true; btn.hidden = true; yes.textContent = '确定'; yes.disabled = true; name.hidden = false;
    const initHidBox = $('ask-hidden'), initHidWrap = $('ask-hidden-wrap');
    // 上级是无痕的跟着勾上、不能改；换到别的上级就放开。读模板的时候也能勾，读完照用户勾的
    const syncHid = () => {
      if (!initHidBox) return;
      if (byId(where.value)?.hidden) { initHidBox.checked = true; initHidBox.disabled = true; }
      else if (initHidBox.disabled) { initHidBox.disabled = false; initHidBox.checked = false; }
    };
    if (initHidBox) {
      initHidBox.checked = false; initHidBox.disabled = false; syncHid();
      if (initHidWrap) initHidWrap.hidden = false;
    }
    $('ask-tpl').after(tplWait);
    $('ask-no').onclick = quitEarly;
    where.onchange = () => { if (autoName) name.value = defaultName(); syncHid(); };
    sk.onchange = null;
    d.querySelector('form').onsubmit = e => e.preventDefault();
    // 手快的：模板还没读完就打好名字按了回车，记下来，读完照默认的模板建；之后又改了名字、或模板没读到，就等他再按
    let early = false;
    name.onkeydown = e => { if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229 && name.value.trim()) early = true; };
    d.oncancel = e => { e.preventDefault(); quitEarly(); };
    d.onclose = quitEarly;
    d.returnValue = ''; if (!d.open) d.showModal(); name.focus(); name.select();
    const readTemplates = () => api('/api/templates').then(j => j.templates || [], () => null);
    let allTemplates = await readTemplates();
    if (quit) return;
    tplWait.remove();
    // 模板没读到：说一声、能重试，不当成没有模板；空白对话照样能建
    const tplFail = el('div', 'tplfail'), tplAgain = el('button', '', '重试');
    tplAgain.type = 'button'; tplFail.append(el('span', '', '模板没读到'), tplAgain);
    if (!allTemplates) $('ask-tpl').after(tplFail);
    allTemplates ||= [];
    tplAgain.onclick = async () => {
      tplAgain.disabled = true; tplAgain.textContent = '正在重试…';
      const got = await readTemplates();
      tplAgain.disabled = false; tplAgain.textContent = '重试';
      if (!got || settled) return;
      allTemplates = got; tplFail.remove(); fillTemplates(true); show();
    };
    const existingFor = (parentId, tplId) => nodes.filter(n => n.parent === (parentId || '') && n.template === tplId);
    // 模板按亲疏排：空白对话最前；再是专门挂在这个上级下的（suggests 的先、其余 requires 是它的）；最后是哪都能放的。各组内按名字
    const tplBox = $('ask-tpl'), tplBtn = $('ask-tpl-btn'), tplList = $('ask-tpl-list');
    const tplRow = (t, full) => {
      const row = el('span', 'tplrow');
      const ic = el('span', 'tplicon');
      if (t?.icon) { const im = el('img'); im.src = t.icon; im.alt = ''; ic.append(im); } else ic.classList.add('blank');
      row.append(ic, el('span', 'tplname', t ? t.name : '空白对话'));
      if (full) row.append(el('span', 'tpltag', '已建'));
      return row;
    };
    const closeTpl = () => { tplList.hidden = true; tplBtn.setAttribute('aria-expanded', 'false'); };
    const fillTemplates = keepPick => {
      const was = sk.value, p = byId(where.value);
      const pTpl = p?.template || '', sug = Array.isArray(p?.suggests) ? p.suggests : [];
      const byName = (a, b) => a.name.localeCompare(b.name, 'zh', { numeric: true });
      const reqOf = t => (Array.isArray(t.requires) ? t.requires : t.requires ? [t.requires] : []);   // 上级模板：一个或几个都行
      const avail = allTemplates.filter(t => !reqOf(t).length || reqOf(t).includes(pTpl));
      const own = avail.filter(t => sug.includes(t.id) || (pTpl && reqOf(t).includes(pTpl)))
        .sort((a, b) => { const ia = sug.indexOf(a.id), ib = sug.indexOf(b.id); return ia >= 0 || ib >= 0 ? (ia < 0 ? 1e9 : ia) - (ib < 0 ? 1e9 : ib) : byName(a, b); });
      const rest = avail.filter(t => !own.includes(t)).sort(byName);
      const fullOf = t => t.limit > 0 && existingFor(where.value, t.id).length >= t.limit;
      sk.textContent = '';
      sk.append(new Option('空白对话', ''));
      const groups = [[{ id: '', t: null }], own.map(t => ({ id: t.id, t })), rest.map(t => ({ id: t.id, t }))].filter(g => g.length);
      tplList.textContent = '';
      groups.forEach((g, gi) => {
        if (gi) tplList.append(el('div', 'tplsep'));
        for (const { id, t } of g) {
          const full = !!t && fullOf(t);
          if (t) { const opt = new Option(full ? `模板：${t.name}（已建）` : `模板：${t.name}`, t.id); if (full) opt.dataset.open = existingFor(where.value, t.id)[0].id; sk.append(opt); }
          const b = el('button', 'tplopt'); b.type = 'button'; b.setAttribute('role', 'option'); b.dataset.id = id;
          b.append(tplRow(t, full));
          b.onclick = () => { sk.value = id; closeTpl(); drawTplBtn(); sk.dispatchEvent(new Event('change')); tplBtn.focus(); };
          tplList.append(b);
        }
      });
      const lastMap = keep.get('lastTpl', {});
      const lastPick = typeof lastMap?.[where.value || ''] === 'string' ? lastMap[where.value || ''] : '';
      const lastOk = lastPick && avail.some(t => t.id === lastPick && !fullOf(t)) ? lastPick : '';
      const wantDef = template === '' || avail.some(t => t.id === template) ? template : lastOk;
      sk.value = keepPick && touched && [...sk.options].some(o => o.value === was) ? was : wantDef;
      tplBox.hidden = !avail.length;
      drawTplBtn();
    };
    const drawTplBtn = () => {
      const t = allTemplates.find(x => x.id === sk.value) || null;
      tplBtn.textContent = '';
      tplBtn.append(tplRow(t, !!sk.selectedOptions[0]?.dataset?.open));
      for (const o of tplList.children) if (o.dataset.id != null) o.setAttribute('aria-selected', String(o.dataset.id === sk.value));
    };
    tplBtn.onclick = () => { const open = tplList.hidden; tplList.hidden = !open; tplBtn.setAttribute('aria-expanded', String(open)); if (open) tplList.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' }); };
    if (d.tplOutside) d.removeEventListener('click', d.tplOutside);
    d.tplOutside = e => { if (!tplBox.contains(e.target)) closeTpl(); };
    d.addEventListener('click', d.tplOutside);
    closeTpl();
    tplList.onkeydown = e => {
      const opts = [...tplList.querySelectorAll('.tplopt')], i = opts.indexOf(document.activeElement);
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); opts[(i + (e.key === 'ArrowDown' ? 1 : -1) + opts.length) % opts.length]?.focus(); }
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeTpl(); tplBtn.focus(); }
    };
    fillTemplates(false);
    const openTarget = () => sk.selectedOptions[0]?.dataset?.open || '';
    const hidWrap = $('ask-hidden-wrap'), hidBox = $('ask-hidden');
    const dirNow = () => { if (picked) return picked; const b = baseOf(where.value, sk.value, allTemplates), stem = dirStem(name.value), at = `${b}${sepOf(b)}${stem || '…'}`;
      // 那里已经是一段对话了：跟真建的时候一样往后编号（core/tree.mjs 的 add）
      const same = x => slashes(x || '').replace(/\/$/, ''), taken = p => nodes.some(n => same(n.dir) === same(p));
      if (!stem || !taken(at)) return at;
      let i = 2; while (taken(`${at} ${i}`)) i++;
      return `${at} ${i}`; };
    const show = () => {
      const openId = openTarget();
      name.hidden = !!openId;
      btn.hidden = !!openId;
      if (hidWrap && hidBox) {
        hidWrap.hidden = !!openId;
        syncHid();
      }
      yes.textContent = openId ? '打开' : '确定';
      yes.disabled = !openId && !name.value.trim();
      if (!openId) {
        const p = dirNow();
        // 窄屏放不下：省掉前面、露着最后要建的那一层（整段路径包成从左往右的一块，框本身从右往左排，省略号就落在左边）
        const shown = document.createElement('bdi'); shown.translate = false; shown.textContent = home && p.startsWith(`${home}/`) ? `~${p.slice(home.length)}` : p;
        btn.replaceChildren(shown);
        btn.title = p;
      }
    };
    show();
    name.oninput = () => { autoName = false; show(); };
    where.onchange = () => { picked = ''; if (autoName) name.value = defaultName(); fillTemplates(true); show(); };
    sk.onchange = () => { touched = true; picked = ''; show(); };
    btn.onclick = async () => {
      const got = window.catbox?.pickDir ? await window.catbox.pickDir(picked || baseOf(where.value, sk.value, allTemplates)) : prompt(window.catboxT?.('目录') || '目录', dirNow());
      if (got) { picked = got.trim(); show(); }
    };
    let settled = false;
    const finish = val => {
      if (settled) return;
      settled = true;
      tplFail.remove();
      if (d.open) d.close(val);
      const openId = openTarget();
      if (val === 'yes' && openId) { resolve({ open: openId }); return; }
      resolve(val === 'yes' && name.value.trim() ? { name: name.value.trim(), dir: picked ? dirNow() : '', parent: where.value, template: sk.value || '', hidden: !!(hidBox && hidBox.checked) } : null);
    };
    $('ask-no').onclick = () => finish('no');
    d.querySelector('form').onsubmit = e => {
      e.preventDefault();
      const v = e.submitter?.value || 'yes';
      if (v === 'yes' && !openTarget() && !name.value.trim()) return;
      finish(v);
    };
    d.oncancel = e => { e.preventDefault(); finish('no'); };
    // close 事件是事后才到的：前一个关掉时的那一下到这里时新的已经开着了，不算这个的
    d.onclose = () => { if (!d.open) finish(d.returnValue); };
    name.onkeydown = null;
    if (openTarget()) yes.focus();
    else if (early && !tplFail.isConnected && name.value.trim()) finish('yes');
  });
}
// 正在建的那段叫什么：建好、出现在左栏之前，左栏底下一直有一行「正在建」
function addMaking(name, parent = '') { const m = { name, parent, had: new Set(nodes.map(n => n.id)) }; making.push(m); drawTree(); [...$('tree').querySelectorAll('.making')].at(-1)?.scrollIntoView({ block: 'nearest' }); return m; }
function dropMaking(m) { const i = making.indexOf(m); if (i < 0) return; making.splice(i, 1); drawTree(); }
async function addChat(want, template) {
  const got = await ask(want, template);
  if (!got) return;
  if (got.open) { enter(got.open); return; }
  let mine = null;
  try {
    // 记住这个位置上次新建选的模板（空白也记），下次新建默认沿用；无痕对话及其下级不落盘
    if (!got.hidden && !isHiddenId(got.parent)) {
      const lastMap = { ...(keep.get('lastTpl', {}) || {}), [got.parent || '']: got.template || '' };
      keep.set('lastTpl', lastMap);
    }
    if (offNow && outbox) { clearTreeQ(); await addLocal(got); return; }
    // 最上层没挑目录：服务器放在对话总目录下、照名字起目录名（各系统都放得下）
    const dir = got.dir;
    clearTreeQ();   // 还过滤着的话，新建的这段名字对不上就看不见
    mine = addMaking(got.name, got.parent || '');
    // from：发起新建的那段，最上层的新对话沿用它的 Agent、模型和强度
    const { id } = await api('/api/tree/add', { parent: got.parent, from: pick || '', name: got.name, ...(dir ? { dir } : {}), ...(got.template ? { template: got.template } : {}), ...(got.hidden ? { hidden: true } : {}) });
    if (got.hidden && !showHidden) setShowHidden(true);
    if (got.parent) { closed.delete(got.parent); saveClosed(); }
    wantPick = { id, at: performance.now() };
    await loadTree();
    if (takeWantPick()) return;
    // 还没取到它：隔一会儿再取几次，出现了 loadTreeOnce 自己打开
    for (let i = 0; i < 5 && wantPick?.id === id; i++) { await new Promise(r => setTimeout(r, 1500)); await loadTree(); }
  } catch (e) { dropMaking(mine); await sayAlert(e.message); }
  finally { dropMaking(mine); }
}

// —— 中栏：对话 ——
const talks = new Map();
let tuneNow = null, usageAt = 0;
const maxTalks = () => (narrow.matches ? 3 : 6);
const pendingDraft = new Map();
// 这段对话页现在收掉或重载会不会打断人（在录音、传附件、有话正在发）
const talkFree = f => { try { return f.contentWindow?.catboxCanReload?.() !== false; } catch { return true; } };
function talkFrame(id) {
  let f = talks.get(id);
  if (!f) {
    // 先把多出来的旧框收掉，再开新的（同时只留当前可见的那一个连着 SSE，不占满同源连接；手机端上限更紧省内存）
    const limit = maxTalks();
    for (const [k, x] of [...talks].filter(([k, x]) => k !== id && talkFree(x)).sort((a, b) => a[1].at - b[1].at)) { if (talks.size < limit) break; x.remove(); talks.delete(k); }
    f = el('iframe'); f.setAttribute('aria-label', '对话'); f.allow = 'microphone *; camera *; geolocation *; clipboard-read *; clipboard-write *';
    f.src = `/term/chat?${new URLSearchParams({ id, tone: tone(), lang: curLang(), ...(esMux !== false ? { mux: '1' } : {}), ...(narrow.matches ? { phone: '1' } : {}), ...(isHiddenId(id) ? { hidden: '1' } : {}) })}`;   // 跟外壳同一种语言（外壳地址带 ?lang= 时也一样），并复用外壳唯一长连接
    { const n = byId(id); if (n && aheadGot.has(id) && aheadGot.get(id) === aheadMark(n)) f.dataset.fresh = '1'; }   // 存着的就是最新的：对话页不用出「正在更新」
    f.dataset.loading = '1';
    const loadWatch = setTimeout(() => {
      if (!f.isConnected || !f.dataset.loading || f.hasAttribute('data-off') || offNow) return;
      if (!f.dataset.retried) { f.dataset.retried = '1'; f.src = f.src; }
      else { delete f.dataset.loading; f.dataset.broken = '1'; }
    }, 15000);
    f.addEventListener('load', () => {
      clearTimeout(loadWatch);
      delete f.dataset.loading;
      delete f.dataset.retried;
      if (frameBroken(f)) { f.dataset.broken = '1'; delete f.dataset.ready; return; }
      delete f.dataset.broken;
      f.dataset.ready = '1';
      const late = aheadLate.get(id);   // 框还在开的工夫里取到的最新几条
      if (late) { aheadLate.delete(id); f.contentWindow?.postMessage(late, '*'); }
      if (id === pick) void loadAgent(id);
      const draft = pendingDraft.get(id);
      if (draft) { pendingDraft.delete(id); f.contentWindow?.postMessage({ catbox: 'draft', text: draft }, '*'); }
      if (id === pick) flushPendingShare();
    });
    $('talks').append(f); talks.set(id, f);
  } else {
    recoverFrame(f);
  }
  f.at = Date.now();
  for (const [k, x] of talks) {
    const on = k === id;
    x.toggleAttribute('data-off', !on);
    const n = on ? byId(k) : null;
    x.contentWindow?.postMessage({ catbox: 'active', on, ...(ended(n) ? { doneAt: n.doneAt } : {}) }, '*');
  }
  reloadStaleChats();
  clearTimeout(f._diagTimer);
  f._diagTimer = setTimeout(() => {
    if (!f.isConnected || f.hasAttribute('data-off') || offNow || document.hidden || f.dataset.told || isHiddenId(id)) return;   // 一框报一次；无痕对话不报
    let doc = null, cov = null, logN = -1, href = '';
    try { doc = f.contentDocument; cov = doc?.getElementById('cover'); logN = doc?.getElementById('log')?.children.length ?? -1; href = f.contentWindow?.location?.href || ''; } catch { /* 跨域忽略 */ }
    const booted = doc?.documentElement ? doc.documentElement.classList.contains('booted') : null;   // 首屏那层 #boot 揭开没有
    if (f.dataset.loading === '1' || (cov && !cov.hidden) || booted === false) {
      f.dataset.told = '1';
      const snap = { id, booted, src: srcOf(f), href, loading: f.dataset.loading || '', broken: f.dataset.broken || '', ready: f.dataset.ready || '', covHidden: cov ? cov.hidden : null, covCls: cov?.className || '', logN, esCid: !!esCid, esMux, esState: es?.readyState ?? -1, sw: !!navigator.serviceWorker?.controller, ownSub: ownChatSub };
      void fetch('/api/dev/client-log', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' }, body: JSON.stringify({ kind: 'shell-talk-stuck', detail: JSON.stringify(snap) }), keepalive: true }).catch(() => {});
    }
  }, 3000);
  return f;
}
// 对话出了结果，先把最后几条取来：开着框的送进框里画好，没开的存进这台设备。取到了左栏才亮黄点（刚打开猫窝时也一样；
// 最多等 AHEAD_HOLD，离线时不等），所以看见黄点再点过去，一定已经是最新的。取的工夫里点进去的，取到了照样送进去。最近的先取，三段一起取、取到一段亮一段；同一次结果只取一回，没取到的过几秒再取。无痕对话不预取
const AHEAD_ITEMS = 40, AHEAD_CHATS = 12, AHEAD_MAX = 30, AHEAD_HOLD = 15000, aheadGot = new Map(), aheadSeen = new Map(), aheadRan = new Set(), aheadLate = new Map();
let aheadTimer = 0, aheadDraw = 0, aheadPaint = 0;
const aheadMark = n => `${n.phase}:${n.doneAt || 0}`;
// 上次打开时就取过、内容还存在这台设备上的：不用再取。等回答的没有自己的时刻，认不出是不是同一问，每次都取
const aheadKept = n => { try { return n.phase === 'done' && !!n.doneAt && localStorage.getItem(`catbox-ahead:${n.id}`) === aheadMark(n) && localStorage.getItem(`catbox-items:${n.id}`) != null; } catch { return false; } };
const keepAheadMark = (id, mark) => { try { if (!isHiddenId(id)) localStorage.setItem(`catbox-ahead:${id}`, mark); } catch { /* 存不下就下次再取 */ } };
const aheadOver = new Set();   // 太多了、排不上预取的
// 这段的结果还在取：左栏先不亮（刚才看着它在跑的，当它还在跑）
const aheadWaiting = n => { if (offNow || aheadOver.has(n.id)) return false; const s = aheadSeen.get(n.id); return !!s && s.mark === aheadMark(n) && aheadGot.get(n.id) !== s.mark && performance.now() - s.at < AHEAD_HOLD; };
// 哪几段要预取：没看过的结果、在等回答的，加上正开着的那段。最新的在前，最多 AHEAD_MAX 段（再多的照常亮，点进去再取）
const aheadUnseen = n => !n.missing && !n.hidden && !n.local && (n.phase === 'ask' || (n.phase === 'done' && Math.max(seenDone[n.id] || 0, n.seenAt || 0) < (n.doneAt || 0)));
const aheadList = () => nodes.filter(aheadUnseen).sort((a, b) => (b.doneAt || 0) - (a.doneAt || 0)).slice(0, AHEAD_MAX);
const aheadFlying = new Set(), aheadBack = new Map(), aheadTries = new Map();
// 一直有三段在取：取完一段马上亮它、接着取下一段；中途新出的结果排得进来，不用等前面那批全取完
function fetchAhead() {
  if (document.hidden || offNow) return;
  const list = aheadList(), cur = byId(pick), now = performance.now();
  if (cur && !list.includes(cur) && !cur.missing && !cur.hidden && !cur.local && ['ask', 'done'].includes(cur.phase)) list.push(cur);
  keepLit(list);
  for (const n of list) {
    if (aheadFlying.size >= 3) return;
    if (aheadFlying.has(n.id) || aheadGot.get(n.id) === aheadMark(n) || (aheadBack.get(n.id) || 0) > now) continue;
    aheadFlying.add(n.id);
    void takeOne(n).catch(() => false).then(ok => {
      aheadFlying.delete(n.id);
      if (ok) { aheadTries.delete(n.id); aheadBack.delete(n.id); } else {
        aheadTries.set(n.id, (aheadTries.get(n.id) || 0) + 1); aheadBack.set(n.id, performance.now() + 2900);
        clearTimeout(aheadTimer); aheadTimer = setTimeout(fetchAhead, 3000);
      }
      paintAhead();
      fetchAhead();
    });
  }
}
// 几段差不多同时取到的合成一次重画
function paintAhead() { if (!aheadPaint) aheadPaint = requestAnimationFrame(() => { aheadPaint = 0; if (booted) drawTree(); }); }
async function takeOne(n) {
  // 正开着、看着的那段自己连着推送：只拿最后一条核对它有没有悄悄断掉；人在别的栏、框还没开好的要取全
  const mark = aheadMark(n), check = n.id === pick && !awayPane() && !!talks.get(n.id)?.dataset.ready, last = String(check ? 1 : AHEAD_ITEMS);
  // 上回取到一半超时的，这回多等一会儿，别在很慢的网上反复从头下
  const wait = () => ({ signal: AbortSignal.timeout(aheadTries.get(n.id) ? 45000 : 15000) });
  const r = await fetch(`/term/api/agent/snapshot?${new URLSearchParams({ id: n.id, last })}`, wait()).catch(() => null);
  if (!r) return false;   // 没连上：过几秒再取，先不亮
  let j = r.ok ? await r.json().catch(() => null) : null;
  if (!Array.isArray(j?.items)) {
    if (r.ok) return false;   // 下到一半断了
    // 对话进程已空闲回收（404），或对话服务一时答不上来：直接从主服务的磁盘档案补拉最新 40 条纯文字，不拉起进程也不灭黄点（用 MAX_SAFE_INTEGER 避开手机慢钟漏拉）
    const ar = await fetch(`/api/chat/older?${new URLSearchParams({ id: n.id, before: String(Number.MAX_SAFE_INTEGER), limit: last, probe: 1 })}`, wait()).catch(() => null);   // probe：不拿离线缓存里上一轮的
    if (ar?.status === 404) { aheadGot.set(n.id, mark); return true; }
    j = ar?.ok ? await ar.json().catch(() => null) : null;
    // 电脑答了话、可两边都给不出内容：黄点不再拖着，照样隔几秒再取
    if (!Array.isArray(j?.items)) { const s = aheadSeen.get(n.id); if (ar && s?.mark === mark) s.at = -Infinity; return false; }
    j = { items: j.items, from: 0, phase: n.phase };
  }
  aheadGot.set(n.id, mark);
  if (!j.items.length) return true;
  // 取的工夫里被点开了的照样用：框好了就送进去，框还在开的存下、开好再送
  const f = talks.get(n.id), msg = { catbox: 'ahead', check, items: j.items, from: j.from, phase: j.phase, runAt: j.runAt };
  if (f?.dataset.ready) f.contentWindow?.postMessage(msg, '*');
  else if (!check) { storeAhead(n.id, j.items); if (f) aheadLate.set(n.id, msg); }
  if (!check) keepAheadMark(n.id, mark);
  return true;
}
// 还没看过的几段记给对话页（同一份存储）：存多了要清时先清看过的，别把刚预取的挤掉
let litWas = '';
function keepLit(list) {
  const v = JSON.stringify(list.filter(n => !isHiddenId(n.id)).map(n => n.id));
  if (v === litWas) return;
  litWas = v;
  try { localStorage.setItem('catbox-lit', v); } catch { /* 存不下就照先后清 */ }
}
// 左栏清单到了：有结果的记下时刻，等内容到了再亮；这台设备上已经有内容的直接亮
function noteAhead() {
  for (const n of nodes) {
    if (n.phase === 'run') { aheadGot.delete(n.id); aheadSeen.delete(n.id); aheadRan.add(n.id); continue; }
    if (n.hidden || n.missing || n.local || !['ask', 'done'].includes(n.phase) || aheadSeen.get(n.id)?.mark === aheadMark(n)) continue;
    aheadSeen.set(n.id, { mark: aheadMark(n), at: performance.now() });
    if (aheadKept(n)) aheadGot.set(n.id, aheadMark(n));
  }
  const list = new Set(aheadList().map(n => n.id));
  aheadOver.clear();
  for (const n of nodes) if (aheadUnseen(n) && !list.has(n.id)) aheadOver.add(n.id);
  redrawAhead();
}
// 等到头了还没取到的也得亮
function redrawAhead() {
  clearTimeout(aheadDraw);
  if (nodes.some(aheadWaiting)) aheadDraw = setTimeout(() => { if (booted) drawTree(); }, AHEAD_HOLD + 50);
}
// 在后台时不取：回到前台重新等，别一回来就亮着没内容的点
function holdAhead() {
  let some = false;
  for (const n of nodes) { const s = aheadSeen.get(n.id); if (s && s.mark === aheadMark(n) && aheadGot.get(n.id) !== s.mark) { s.at = performance.now(); some = true; } }
  if (some && booted) { drawTree(); redrawAhead(); }
}
// 无痕对话在这台设备上存着的一律清掉；没发的草稿挪到这次打开为止的 sessionStorage（跟 lib/agent/chat.js 一样）
function dropKeptChat(id) {
  purgeChatStorage([id], { keepDraftInSession: true });
}
function readAheadOrder() {
  try {
    const parsed = JSON.parse(localStorage.getItem('catbox-items') || '[]');
    return Array.isArray(parsed) ? parsed.filter(k => typeof k === 'string') : [];
  } catch { return []; }
}
// 跟对话页自己存的是同一份（lib/agent/chat.js 的 keepItems）：看过的最多留 12 段，还没看过的（catbox-lit）不算在内；
// 存满了先清看过的里最久的，再清没看过的里最久的；无痕对话一律不存
function storeAhead(id, items) {
  if (isHiddenId(id)) { dropKeptChat(id); return; }
  const key = `catbox-items:${id}`, val = JSON.stringify(items), lit = new Set(aheadList().map(n => `catbox-items:${n.id}`));
  const drop = old => { localStorage.removeItem(old); const was = old.slice(13); localStorage.removeItem(`catbox-ahead:${was}`); };
  for (;;) {
    try {
      localStorage.setItem(key, val);
      let order = readAheadOrder().filter(k => k !== key).concat(key);
      const seen = order.filter(k => !lit.has(k)), extra = new Set(seen.slice(0, Math.max(0, seen.length - AHEAD_CHATS)));
      for (const old of extra) drop(old);
      order = order.filter(k => !extra.has(k));
      localStorage.setItem('catbox-items', JSON.stringify(order));
      return;
    } catch {
      const order = readAheadOrder();
      const all = [...order, ...Object.keys(localStorage).filter(k => k.startsWith('catbox-items:'))].filter(k => k !== key && localStorage.getItem(k) != null);
      const old = all.find(k => !lit.has(k)) || all[0];
      if (!old) return;
      drop(old);
      try { localStorage.setItem('catbox-items', JSON.stringify(order.filter(k => k !== old))); } catch { /* 下次再记 */ }
    }
  }
}
const dropTalk = id => { talks.get(id)?.remove(); talks.delete(id); };
const usageBook = keep.get('usageCache', {}) || {};
function saveUsageCache(agent, rec) {
  if (!agent || !rec) return;
  const hasWins = Array.isArray(rec.windows) && rec.windows.length > 0;
  if (!hasWins && !rec.authNeeded && usageBook[agent]?.windows?.length) return;
  usageBook[agent] = { windows: rec.windows || [], byModel: rec.byModel || {}, authNeeded: !!rec.authNeeded, at: Date.now() };
  keep.set('usageCache', usageBook);
}
function pushCachedUsage(id, j) {
  const win = talks.get(id)?.contentWindow;
  if (!win || !j) return;
  if (Object.keys(usageBook).length) win.postMessage({ catbox: 'all-usage', byAgent: usageBook }, '*');
  const cur = usageBook[j.agent];
  const imgOpts = j.image?.options || [];
  const imageBy = Object.fromEntries(imgOpts.map(o => [o.agent, { windows: usageBook[o.agent]?.windows || [] }]));
  if (cur) {
    const wins = cur.byModel?.[j.model]?.length ? cur.byModel[j.model] : (cur.windows || []);
    win.postMessage({ catbox: 'usage', agent: j.agent, model: j.model, windows: wins, byModel: cur.byModel || {}, imageBy, authNeeded: !!cur.authNeeded }, '*');
  }
}
// 同一段对话的几次请求会乱序回来：只认最后问的那次；被更新请求取代时等最新那次的真实结果，免得顶掉后 503 漏发 pick-over
let agentRequest = 0, agentPending = null;
function loadAgent(id, { pickSeq = 0 } = {}) {
  const request = ++agentRequest;
  const run = (async () => {
    const [j, image, slash] = await Promise.all([api(`/api/chat/model?id=${encodeURIComponent(id)}`).catch(() => null), api(`/api/chat/image?options=1&id=${encodeURIComponent(id)}`).catch(() => null), api(`/api/skills/slash?id=${encodeURIComponent(id)}`).catch(() => null)]);
    if (id !== pick) return true;
    if (request !== agentRequest) return agentPending ? await agentPending : false;
    if (!Array.isArray(j?.models)) return false;
    tuneNow = { ...j, image };
    talks.get(id)?.contentWindow?.postMessage({ catbox: 'tune', models: j.models, tunes: j.tunes || {}, image, agent: j.agent, model: j.model, effort: j.effort, ...(pickSeq ? { pickSeq } : { fromBackground: true }) }, '*');
    // 对话框打「/」列的技能
    if (Array.isArray(slash?.skills)) talks.get(id)?.contentWindow?.postMessage({ catbox: 'slash', skills: slash.skills }, '*');
    pushCachedUsage(id, tuneNow);
    void tellUsage();
    return true;
  })();
  agentPending = run;
  return run;
}
// 剩多少额度：换对话时一分钟内问过的不再问；额度真变了（usage 事件）、定时去查的照样重取
const usageMemo = new Map();
const usageOf = url => { const had = usageMemo.get(url); if (had && Date.now() - had.at < 60e3) return had.job; const job = api(url).catch(e => { usageMemo.delete(url); throw e; }); usageMemo.set(url, { at: Date.now(), job }); return job; };
async function tellUsage({ again = false } = {}) {
  if (again) usageMemo.clear();
  const j = tuneNow, id = pick;
  if (!j) return;
  usageAt = Date.now();
  const models = j.models.filter(m => m.agent === j.agent).map(m => m.model);
  const u = await usageOf(`/api/chat/usage?agent=${encodeURIComponent(j.agent)}&model=${encodeURIComponent(j.model)}&models=${encodeURIComponent(models.join(','))}`).catch(() => null);
  // 生图那几家各自还剩多少（按它们的生图模型查）
  const imageUse = await Promise.all((j.image?.options || []).map(async o => [o.agent, (await usageOf(`/api/chat/usage?agent=${encodeURIComponent(o.agent)}&model=${encodeURIComponent(o.model || '')}`).catch(() => null)) || {}]));
  // 生图额度那一条只算生图的，不存进这一家的聊天额度
  for (const [a, x] of imageUse) { const ws = (x?.windows || []).filter(w => w.key !== 'image'); if (ws.length) saveUsageCache(a, { windows: ws, byModel: x.byModel || {}, authNeeded: !!x.authNeeded }); }
  const imageBy = Object.fromEntries(imageUse.map(([a, x]) => [a, { windows: (x.windows?.length ? x.windows : usageBook[a]?.windows) || [] }]));
  if (u && Array.isArray(u.windows)) saveUsageCache(j.agent, u);
  if (id !== pick || tuneNow !== j) return;
  const cur = usageBook[j.agent] || u;
  if (!cur) return;
  const wins = (u?.windows?.length ? u.windows : (cur.byModel?.[j.model]?.length ? cur.byModel[j.model] : cur.windows)) || [];
  talks.get(id)?.contentWindow?.postMessage({ catbox: 'usage', agent: j.agent, model: j.model, windows: wins, byModel: (u?.byModel && Object.keys(u.byModel).length ? u.byModel : cur.byModel) || {}, imageBy, authNeeded: !!(u ? u.authNeeded : cur.authNeeded) }, '*');
}
async function tellAllUsage() {
  const j = tuneNow, id = pick;
  if (!j) return;
  if (Object.keys(usageBook).length) talks.get(id)?.contentWindow?.postMessage({ catbox: 'all-usage', byAgent: usageBook }, '*');
  const agents = [...new Set(j.models.map(m => m.agent))];
  const entries = await Promise.all(agents.map(async agent => {
    const ms = j.models.filter(m => m.agent === agent).map(m => m.model);
    const u = await usageOf(`/api/chat/usage?agent=${encodeURIComponent(agent)}&model=${encodeURIComponent(ms[0] || '')}&models=${encodeURIComponent(ms.join(','))}`).catch(() => null);
    if (u && Array.isArray(u.windows)) saveUsageCache(agent, u);
    const cur = usageBook[agent] || { windows: [], byModel: {}, authNeeded: false };
    return [agent, { windows: cur.windows || [], byModel: cur.byModel || {}, authNeeded: !!cur.authNeeded }];
  }));
  if (id !== pick || tuneNow !== j) return;
  talks.get(id)?.contentWindow?.postMessage({ catbox: 'all-usage', byAgent: Object.fromEntries(entries) }, '*');
}
// 存着的额度里有窗口到了重置时间：不等 170 秒，马上重拉
const usageOverdue = () => Object.values(usageBook).some(x => [...(x?.windows || []), ...Object.values(x?.byModel || {}).flat()].some(w => w?.resetAt && w.resetAt <= Date.now()));
setInterval(() => { if (!document.hidden && tuneNow && (Date.now() - usageAt > 170000 || (usageOverdue() && Date.now() - usageAt > 20000))) void tellUsage({ again: true }); }, 30000);
// 正在存进手机、进度要报回去的：地址 → 哪个框、当时的页面。App 每有进展调一次 catboxSave，回 true 才算有人看着；框关了、换了页面回 false，App 改成自己弹
const saves = new Map(), docOf = w => { try { return w.document; } catch { return null; } };
window.catboxSave = d => {
  const to = saves.get(d?.url);
  if (!to) return false;
  const there = !to.win.closed && !!to.doc && docOf(to.win) === to.doc;
  if (!there || ['done', 'failed', 'cancelled'].includes(d.state)) saves.delete(d.url);
  if (there) to.win.postMessage({ ...d, catbox: 'download' }, location.origin);
  return there;
};
window.addEventListener('message', async e => {
  const d = e.data, j = tuneNow, id = pick;
  if (d?.catbox === 'working' && e.source) { for (const f of document.querySelectorAll('.stack iframe')) if (inside(e.source, f.contentWindow)) f.toggleAttribute('data-working', !!d.on); return; }
  if (d?.catbox === 'overlay' && e.source) { if (d.open) overlayOpen.add(e.source); else overlayOpen.delete(e.source); return; }
  if (d?.catbox === 'swipe' && narrow.matches) {
    if (fullView || !paneResting()) return; // 手指拖动已经带着三栏在走（框里横向滑动穿透到外层），交给原生吸附，不再补一次
    const cur = paneNow();
    if (d.dir === 'prev') slideAfterTouch(cur === 'right' ? 'mid' : 'left');
    else if (d.dir === 'next') slideAfterTouch(cur === 'left' ? 'mid' : 'right');
    return;
  }
  // 开弹窗、全屏、切对话、往输入框填字只认外壳自己的框（右栏各页、对话页、弹窗）直接发来的：页面里再嵌的外站框发来的不理
  const from = [...document.querySelectorAll('iframe')].find(f => f.contentWindow === e.source);
  const ours = e.source === window || !!from;
  if (!ours && ['popup', 'popup-close', 'fullscreen', 'go', 'draft', 'open-settings', 'new-chat', 'new-project'].includes(d?.catbox)) return;
  // 弹窗一律盖在整个 App 上（所有栏之上）：任何页面发 { catbox: 'popup', title, url }，外壳开弹窗装这个本站页面；{ catbox: 'popup-close' } 关掉
  if (d?.catbox === 'popup' && typeof d.url === 'string' && /^\/(?![/\\])/.test(d.url) && !/[\x00-\x1f]/.test(d.url)) { if ([...talks.values()].some(f => f.contentWindow === e.source) && pageLink(d.url)) return; if (!openOutside(d.url, d.out === true)) openPopup(String(d.title || ''), d.url); return; }
  if (d?.catbox === 'popup-close') { closePopup(); return; }
  // 对话页的建议、右栏页面的按钮要新建对话：child 建在它自己那段对话下，其余放最上层
  if (d?.catbox === 'new-chat' || d?.catbox === 'new-project') {
    const template = typeof d.template === 'string' ? d.template : (d.skill || undefined);
    void addChat(d.child === true ? from?.nodeId || id : '', template);
    return;
  }
  // 对话页、右栏页面里要去平台设置的哪一页（连账号这类）
  if (d?.catbox === 'open-settings') { openSettings(String(d.tab || 'general'), String(d.at || '')); return; }
  if (d?.catbox === 'fullscreen') { setFull(d.on !== false); return; }
  // 视频项目「录音」页点「浮窗提词」：同源的框（模板页经 /svc/ 嵌在里面，可能隔了几层）发 { catbox: 'prompter', text, title }，交给安卓 App 浮在相机上
  if (d?.catbox === 'prompter' && e.origin === location.origin && typeof d.text === 'string') { nativeSync('overlay.show', { text: d.text.slice(0, 200000), title: String(d.title || '').slice(0, 200) }); return; }
  // 存进手机的进度由要存的那一页自己显示：页面问 { catbox: 'save-here', url }，App 接得了就回 ok: true，之后一路报 { catbox: 'download', url, state, loaded, total }；页面发 { catbox: 'save-cancel', url } 停掉
  if (d?.catbox === 'save-here' && e.source && e.origin === location.origin && typeof d.url === 'string' && !('ok' in d)) {
    const ok = nativeHas('save.here') && nativeSync('save.here', { url: d.url }) === true;
    if (ok) saves.set(d.url, { win: e.source, doc: docOf(e.source) });
    e.source.postMessage({ catbox: 'save-here', url: d.url, ok }, e.origin);
    return;
  }
  if (d?.catbox === 'save-cancel' && typeof d.url === 'string' && saves.get(d.url)?.win === e.source) { nativeSync('save.cancel', { url: d.url }); return; }
  // 开发 › 进行中的任务图里点了某段对话：切过去
  if (d?.catbox === 'go' && d.id && byId(d.id)) { if (typeof d.tab === 'string') { if (![...tabsOf(byId(d.id)), ...allSettingsItems(d.id)].some(t => t.name === d.tab || t.key === d.tab)) await loadTree(); window.catboxGo(d.id, d.tab); } else enter(d.id); return; }   // 刚加的那一页清单里可能还没有：先取一次
  // 右栏页面把草稿填进聊天输入框：必要时切到对应对话，不自动发送
  if (d?.catbox === 'draft' && typeof d.text === 'string' && d.text.trim()) {
    const cid = d.id && byId(d.id) ? d.id : pick;
    if (cid !== pick) { choose(cid, true); revealPick(); }
    const f = talkFrame(cid);
    if (f?.dataset.ready === '1') f.contentWindow?.postMessage({ catbox: 'draft', text: d.text }, '*');
    else pendingDraft.set(cid, d.text);
    if (narrow.matches) slide('mid'); else setFull(false);
    return;
  }
  if (d?.catbox === 'log') {
    if (!from) return;
    const frame = from.name?.startsWith('cb:') ? from : null, talk = [...talks].find(([, x]) => x === from)?.[0];
    const level = ['settings', 'warn', 'error', 'crash'].includes(d.level) ? d.level : 'error';
    await api('/api/dev/logs/report', { id: frame?.nodeId || talk || pick, level, source: String(d.source || '对话页面').slice(0, 120), message: String(d.message || '页面问题').slice(0, 1200), detail: String(d.detail || '').slice(0, 3000) }).catch(() => null);
    return;
  }
  if (e.source !== talks.get(id)?.contentWindow) return;
  if (d?.catbox === 'chat-sub') { setChatSub(winId, String(d.id || id || ''), Number(d.last) || 40); return; }
  if (d?.catbox === 'chat-unsub') { if (ownChatSub?.chat === String(d.id || id || '')) setChatSub(winId, ''); return; }
  if (d?.catbox === 'chat-dead') { reviveEvents(true); return; }   // 订了等不到第一份：多半是这条连接半断了
  if (d?.catbox === 'want-tune') { void loadAgent(id); return; }
  if (d?.catbox === 'jumped') { if (jumpWant?.id === id) jumpWant = null; return; }
  if (d?.catbox === 'want-all-usage') { void tellAllUsage(); return; }
  if (d?.catbox === 'sync-location') {
    void syncLocation(true, { id: String(d.id || id || ''), highAccuracy: d.highAccuracy !== false });
    return;
  }
  // 对话框里选了 /clear：这段归档、重新开一段（对话页收到「我们关的」自己静默接上新的空白一段）
  if (d?.catbox === 'clear') { await api('/api/chat/reset', { id }).catch(err => sayAlert(err.message)); return; }
  if (d?.catbox === 'login') {
    const agent = String(d.agent || j?.agent || '');
    const r = await api('/api/agent/login', { agent }).catch(err => ({ error: err.message }));
    talks.get(id)?.contentWindow?.postMessage({ catbox: 'login-res', agent, ok: !!r?.ok, error: r?.error || '' }, '*');
    return;
  }
  // 生图换了一家：存进这一段，重新告诉对话页
  if (d?.catbox === 'image') { await api('/api/chat/image', { id, agent: String(d.agent || '') }).catch(err => sayAlert(err.message)); if (pick === id) void loadAgent(id); return; }
  if (d?.catbox !== 'pick') return;
  const want = { agent: String(d.agent || ''), model: String(d.model || ''), effort: String(d.effort || '') };
  const pSeq = Number(d.pickSeq) || 0;
  if (j && want.agent === j.agent && want.model === j.model && want.effort === j.effort) {
    // 没变也回发一份当前配置，解开对话页下拉框的禁用态
    talks.get(id)?.contentWindow?.postMessage({ catbox: 'tune', models: j.models, tunes: j.tunes || {}, image: j.image, agent: j.agent, model: j.model, effort: j.effort, pickSeq: pSeq }, '*');
    return;
  }
  // 电脑记下就算换成了，一个来回；真去换在它后面做（对话页收到「我们关的」会静默接回新的那段，框不动）
  const r = await api('/api/chat/model', { id, ...want }, { timeout: 15000 }).catch(err => { void sayAlert(err.message); return null; });
  if (r) talks.get(id)?.contentWindow?.postMessage({ catbox: 'active', on: !talks.get(id).hasAttribute('data-off') }, '*');
  if (pick === id) {
    if (r && !j) { talks.get(id)?.contentWindow?.postMessage({ catbox: 'pick-over', pickSeq: pSeq, picked: { agent: r.agent, model: r.model, effort: r.effort } }, '*'); void loadAgent(id); return; }
    if (r) {
      // 当场照新选的显示、放开按钮；额度、生图、技能清单随后补（换好以后电脑也会再推一次）
      tuneNow = { ...j, agent: r.agent, model: r.model, effort: r.effort, tunes: { ...j.tunes, [r.agent]: { model: r.model, effort: r.effort } } };
      talks.get(id)?.contentWindow?.postMessage({ catbox: 'tune', models: tuneNow.models, tunes: tuneNow.tunes, image: tuneNow.image, agent: r.agent, model: r.model, effort: r.effort, pickSeq: pSeq, picked: true }, '*');
      pushCachedUsage(id, tuneNow);
      void loadAgent(id);
      return;
    }
    if (await loadAgent(id, { pickSeq: pSeq }).catch(() => false)) return;
    // 没换成、现在的配置也没读到：照原来的说；原来的也不知道就只让对话页放开按钮
    talks.get(id)?.contentWindow?.postMessage(j ? { catbox: 'tune', models: j.models, tunes: j.tunes || {}, image: j.image, agent: j.agent, model: j.model, effort: j.effort, pickSeq: pSeq } : { catbox: 'pick-over', pickSeq: pSeq }, '*');
  } else {
    // 切换请求发出后用户切到了别的对话：仍回发 pick-over 解锁原对话页的 pickPending 与下拉框
    talks.get(id)?.contentWindow?.postMessage({ catbox: 'pick-over', pickSeq: pSeq, ...(r ? { picked: { agent: r.agent, model: r.model, effort: r.effort } } : {}) }, '*');
  }
});
function iconOf(n) {
  if (!n) return '';
  if (n.id === 'catbox') return '/logo-small.png';
  if (n.icon) return verUrl(n.icon, n.iconStamp);
  // 没模板、自己也没写图标的：一律空纸箱
  return '/cat-default-small.png';
}
// 猫窝自己的标志也是两层：箱子和从箱子里探出来的猫头（和左栏 #home 里的一样）
const HOME_LAYERS = [{ src: '/logo-box.png' }, { src: '/logo-head.png', motion: 'shake', origin: '50% 47%', clip: 'polygon(0 0, 100% 0, 100% 24%, 81.25% 33.98%, 69.53% 40.04%, 50% 49.02%, 30.47% 40.23%, 18.75% 35.16%, 0 25%)' }];
// 手机上点左栏一行马上就翻走了，图标的动作看不见：改在翻到的中栏顶上动（等翻栏落定再动）；和左栏一样只有一级对话的会动，途中重画接着动
const HEAD_WAIT = 240;
function playHead(ic, n) {
  const t = performance.now() - picked.at;
  if (!narrow.matches || picked.id !== n.id || t > HEAD_WAIT + PICK_MS || (n.id !== 'catbox' && n.depth !== 0)) return;
  ic.classList.add('picked'); ic.style.setProperty('--pk', `${Math.round(HEAD_WAIT - t)}ms`);
}
function drawHead() {
  const n = byId(pick), h = $('where');
  h.textContent = '';
  if (!n) return;
  const src = iconOf(n);
  if (src) {
    const ic = el('span', 'hicon'); ic.append(treeIcon(n.id === 'catbox' ? { icon: src, iconMotion: { layers: HOME_LAYERS } } : n, src));
    playHead(ic, n);
    h.append(ic);
  }
  const title = el('span', 'htitle'); title.translate = false;   // 对话名是用户自己起的，切英文不翻（仅内置根名「猫窝」在英文界面显示 CatBox）
  const disp = x => (x.id === 'catbox' && document.documentElement.lang === 'en' && x.name === '猫窝' ? 'CatBox' : x.name);
  const way = []; for (let p = byId(n.parent); p; p = byId(p.parent)) way.unshift(disp(p));
  if (way.length) title.append(el('small', '', `${way.join(' › ')} ›`));
  title.append(el('span', 'hname', disp(n)));
  h.append(title);
  const name = disp(n);
  const stg = document.documentElement.lang === 'en' ? ' Staging' : ' 试用版';
  document.title = name === 'CatBox' ? `CatBox${staging ? stg : ''}` : `${name} · CatBox${staging ? stg : ''}`;
}
// 项目那一行右键或触屏长按弹出的菜单：新建（最上层项目下面加一个；在子项目上就是加一个和它并排的）、改名、删除
let menuFor = '', menuAt = 0;
// 展开或收起一段对话下面的对话（左栏的小箭头走这里）
function foldChat(id) {
  if (closed.has(id)) closed.delete(id); else closed.add(id);
  saveClosed(); drawTree();
}
// 键盘上的菜单键或 Shift+F10：在这一行下面开菜单，焦点进菜单；关掉回到这一行
$('left').addEventListener('keydown', e => {
  if (!(e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey))) return;
  const id = e.target === $('home') ? 'catbox' : e.target.closest?.('.node')?.dataset.id;
  if (!id) return;
  e.preventDefault();
  const r = e.target.getBoundingClientRect();
  menu(id, r.left + 24, r.bottom);
  menuItems()[0]?.focus();
});
const menuItems = () => [...$('menu').querySelectorAll('button:not([hidden])')];
function shutMenu() { const inside = $('menu').contains(document.activeElement); menu(''); if (inside) refocusTree(); }
$('menu').addEventListener('keydown', e => {
  const items = menuItems(), i = items.indexOf(document.activeElement), n = items.length;
  const to = { ArrowDown: i + 1, ArrowUp: i - 1 + n, Home: 0, End: n - 1 }[e.key];
  if (to != null) { e.preventDefault(); items[to % n]?.focus(); }
  else if (e.key === 'Tab') { e.preventDefault(); shutMenu(); }
});
function menu(id, x, y) {
  const m = $('menu');
  menuFor = id || '';
  m.hidden = !id;
  if (!id) return;
  if (id !== 'catbox') tipSeen('menu');
  menuAt = Date.now();
  const local = !!byId(id)?.local;   // 还没交上去的：电脑上没有它，改名、置顶都做不了，只能删掉
  $('pin').hidden = id === 'catbox' || local;
  $('pin').textContent = byId(id)?.pinned ? '取消置顶' : '置顶';
  $('rename').hidden = id === 'catbox' || local;
  $('drop').hidden = id === 'catbox';
  $('drop').textContent = local ? '删掉' : byId(id)?.hidden ? '彻底删除' : '归档';
  // 按菜单实际多大摆（中英文、字号不同）：右边放不下往左挪，底下放不下往上开（手机底边还有手势条）
  const w = m.offsetWidth || 170, h = m.offsetHeight || 190, gap = 8;
  m.style.left = `${Math.max(gap, Math.min(x, innerWidth - w - gap))}px`;
  m.style.top = `${Math.max(gap, y + h + gap > innerHeight ? Math.min(y - h, innerHeight - h - gap) : y)}px`;
}
let renameEnd = null;
function askRename(cur) {
  return new Promise(resolve => {
    const d = $('rename-dlg'), inp = $('rename-input'), no = $('rename-no'), yes = $('rename-yes');
    if (d.open) { renameEnd?.('no'); if (d.open) d.close(); }
    let settled = false;
    const finish = val => {
      if (settled) return;
      settled = true;
      if (d.open) d.close(val);
      if (renameEnd === finish) renameEnd = null;
      const next = inp.value.trim();
      resolve(val === 'yes' && next ? next : '');
    };
    renameEnd = finish;
    inp.value = String(cur || '');
    const syncOk = () => { if (yes) yes.disabled = !inp.value.trim(); };
    inp.oninput = syncOk;
    syncOk();
    no.onclick = () => finish('no');
    d.returnValue = '';
    d.querySelector('form').onsubmit = e => {
      e.preventDefault();
      const v = e.submitter?.value || 'yes';
      if (v === 'yes' && !inp.value.trim()) return;
      finish(v);
    };
    d.oncancel = e => { e.preventDefault(); finish('no'); };
    // close 事件是事后才到的：前一个关掉时的那一下到这里时新的已经开着了，不算这个的
    d.onclose = () => { if (!d.open) finish(d.returnValue); };
    d.showModal();
    inp.focus();
    inp.select();
  });
}
document.addEventListener('click', e => { if (Date.now() - menuAt < 350 || $('menu').contains(e.target)) return; menu(''); });
document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('menu').hidden) shutMenu(); });
// 菜单里的项办完（置顶这类不弹框的）：菜单收起后焦点回到原来那一行
$('menu').addEventListener('click', () => setTimeout(() => { if ($('menu').hidden && !document.querySelector('dialog[open]')) refocusTree(); }));
$('new').onclick = () => { const n = byId(menuFor); menu(''); if (n) void addChat(n.id); };
$('pin').onclick = async () => {
  const n = byId(menuFor); menu('');
  if (!n) return;
  const prev = !!n.pinned;
  n.pinned = !prev; drawTree();   // 当场画上：回来的清单和改过的这份一样时不会重画
  try { await api('/api/tree/pin', { id: n.id, on: !prev }); await loadTree(); }
  catch (e) { n.pinned = prev; drawTree(); await sayAlert(e.message); }
};
// 左栏搜索：输入法拼字时先不过滤（选好字再过滤）；回车打开第一个对上的，Esc、✕ 清空
const treeq = $('treeq'), treeqX = $('treeq-x'), searchBox = treeq.parentElement;
// 叉子：有字时清空；点进来了还没打字时是退出搜索（别的钮这时收着，手机上收了键盘也还停在框里）
const drawX = (on = searchBox.contains(document.activeElement)) => { const say = treeq.value ? '清空' : '收起'; treeqX.hidden = !treeq.value && !on; treeqX.tabIndex = treeq.value ? 0 : -1; treeqX.setAttribute('aria-label', window.catboxT?.(say) || say); };
searchBox.addEventListener('focusin', () => drawX(true));
searchBox.addEventListener('focusout', e => drawX(searchBox.contains(e.relatedTarget)));
const setTreeQ = v => { if (v === treeQ) return; treeQ = v; drawX(); findTalk(); if (v) { $('tree').scrollTop = 0; drawTree(); } else { drawTree(); revealPick(); } };
const clearTreeQ = () => { treeq.value = ''; setTreeQ(''); };
treeq.addEventListener('input', e => { if (!e.isComposing) setTreeQ(treeq.value); });
treeq.addEventListener('compositionend', () => setTreeQ(treeq.value));
treeq.addEventListener('keydown', e => {
  if (e.isComposing || e.keyCode === 229) return;
  if (e.key === 'Escape' && treeq.value) { e.preventDefault(); e.stopPropagation(); clearTreeQ(); return; }
  if (e.key === 'Escape') { treeq.blur(); return; }
  if (e.key !== 'Enter') return;
  e.preventDefault();
  const q = foldQ(treeQ).trim(), first = q && nodes.find(n => n.id !== 'catbox' && (showHidden || !n.hidden) && foldQ(n.name).includes(q));
  if (!first) return;
  choose(first.id, true);
  if (narrow.matches) { treeq.blur(); slide('mid'); }
});
treeqX.onclick = () => { if (!treeq.value) { treeq.blur(); return; } clearTreeQ(); treeq.focus(); };
// 放大镜和空白处也算点搜索：左栏窄时输入框只剩一小截。按下时不挪走焦点，不然叉子在抬起之前就收了
searchBox.addEventListener('mousedown', e => { if (e.target !== treeq) e.preventDefault(); });
searchBox.addEventListener('click', e => { if (!e.target.closest('input, button')) treeq.focus(); });
$('rename').onclick = async () => {
  const n = byId(menuFor); menu('');
  if (!n || n.id === 'catbox') return;
  const next = await askRename(n.name);
  if (!next || next === n.name) return;
  try { await api('/api/tree/rename', { id: n.id, name: next }); await loadTree(); } catch (e) { await sayAlert(e.message); }
};
$('addroot').onclick = () => addChat('');
bindDrop($('addroot'), () => ({ cls: 'drop-after', parent: '', beforeId: '' }));   // 拖到这里：放到最上层的最后
$('recycle').onclick = () => openPopup('归档', '/raw/catbox/tabs/trash/index.html');
// 文件拖到没接着的地方（浏览器里）：默认会打开这个文件、把整个页面换掉；拦下，光标显示不能放
for (const t of ['dragover', 'drop']) addEventListener(t, e => { if (e.defaultPrevented || !e.dataTransfer?.types?.includes('Files')) return; e.preventDefault(); if (t === 'dragover') e.dataTransfer.dropEffect = 'none'; });
$('drop').onclick = async () => {
  const n = byId(menuFor); menu('');
  if (!n) return;
  if (n.local) {
    if (!await sayConfirm(`删掉「${n.name}」？它还没交给电脑，里面写的稿子和话只在这台设备上，删了找不回来。`)) return;
    try { if (!await outbox.dropChat(n.uid)) { await sayAlert('正在交给电脑，交完再归档'); return; } } catch { await sayAlert('没删掉，再试一次'); return; }
    const back = byId(n.parent)?.id || 'catbox', on = pick === n.id;
    dropTalk(n.id); dropViews(n.id);
    nodes = shape(); drawTree();
    if (on) choose(back);
    return;
  }
  // 还在忙（回合进行中、等回答、后台任务在跑）的归档 / 删掉会被打断：确认框里说一声，「不再提醒」过也照问
  const working = x => x.phase === 'run' || x.phase === 'ask' || !!x.bg;
  const warn = working(n) ? '\n它现在还在忙，确认后会被打断。'
    : nodes.some(x => x.id.startsWith(`${n.id}.`) && working(x)) ? '\n它的下级对话还在忙，确认后会被打断。' : '';
  const kids = nodes.filter(x => x.id.startsWith(`${n.id}.`)).length, also = kids ? '\n' + `它的 ${kids} 个下级对话一起归档。` : '';
  const ok = n.hidden
    ? await sayConfirm(n.inner ? `彻底删除「${n.name}」？只从列表拿掉、清掉记录，目录留着，里面由 CatBox 建的下级对话目录一起删掉。无痕模式对话不进归档、不留备份，清掉的记录无法恢复。` + warn : n.outside ? `彻底删除「${n.name}」？只从列表拿掉、清掉记录，目录留着。无痕模式对话不进归档、不留备份，清掉的记录无法恢复。` + warn : `彻底删除「${n.name}」？无痕模式对话不进归档、不留备份，将立刻永久删除本地文件与记录，无法恢复。` + warn)
    : await sayConfirm(!n.outside ? `归档「${n.name}」？它和它的对话 30 天后从本地删除，之前能从左栏底下的「归档」恢复，之后只有设了备份的才找得回。` + also + warn : `归档「${n.name}」？只从列表拿掉，目录不动，30 天内能从左栏底下的「归档」放回来。` + also + warn, { skipKey: warn ? '' : 'skipArchiveConfirm' });
  if (!ok) return;
  const wasPick = pick === n.id || pick.startsWith(`${n.id}.`);
  const fallback = n.parent || 'catbox';
  // 删除/归档请求发出前先收掉对应对话框，免得服务端删完后旧框还在重连刷 404
  const under = nodes.filter(x => x.id === n.id || x.id.startsWith(`${n.id}.`)).map(x => x.id);
  for (const id of under) { dropTalk(id); dropViews(id); dropping.add(id); }
  // 还没有编号的那段：草稿先拿在手里，归档后别处来的刷新清掉了也能另存回来
  const draft = !n.uid && !isHiddenNode(n) ? localStorage.getItem(`catbox-draft:${n.id}`) : null;
  try {
    const r = await api('/api/tree/remove', { id: n.id });
    const removed = r.ids || [n.id];
    for (const id of removed) { dropTalk(id); dropViews(id); }
    if (r.purged || isHiddenNode(n)) purgeChatStorage(removed, { keepDraftInSession: false, dropMem: true });
    else if (draft) {
      const uid = await trashUid(n.id);
      if (uid) { localStorage.setItem(`catbox-draft:${n.id}`, draft); keepDrafts(n.id, uid); }
    }
    await loadTree();
    // 等左栏的这会儿用户已经点去别的对话了，就不把他拽回上级
    const stillOn = pick === n.id || pick.startsWith(`${n.id}.`);
    if ((wasPick && stillOn) || !byId(pick)) {
      const target = byId(fallback)?.id || nodes[0]?.id || 'catbox';
      if (pick !== target || !talks.get(target) || talks.get(target).hasAttribute('data-off')) choose(target);
    }
  } catch (e) {
    if (wasPick && byId(pick)) choose(pick);
    await sayAlert(e.message);
  } finally {
    for (const id of under) dropping.delete(id);
  }
};

// —— 右栏：项目自己的界面，和每个项目都有的「设置」（侧边栏里选文件、存储、服务、定时；项目自己写了名叫「设置」的 ui 会收进侧边栏第一项「通用」，平台多了「手机和别的电脑」）——
// 全局弹窗（见上面 message 里的 popup）：点外面、按 Esc、点 ✕ 都关；关了清空页面
// 对话目录里的网页只在系统外部浏览器里打开，不在弹窗和框里开（服务端另外隔离，core/out-pages.mjs）。
// 弹窗要开的是文件预览、看的又是这样的网页（没指定行号、没说只看代码）就改交出去；force：页面点明了要在浏览器里开。回 true 表示接手了
const slashes = s => String(s).replace(/\\/g, '/');
function outsideOf(url, force) {
  const u = new URL(url, location.origin), at = u.pathname;
  if (at !== '/raw/catbox/tabs/file/index.html') return force && /^\/(raw|page)\//.test(at) ? { url: at + u.search } : null;
  const whole = u.searchParams.get('path') || '', file = whole.replace(/#.*$/, ''), p = slashes(file).replace(/^file:\/\/(?:\/(?=[a-z]:))?/i, '');
  if (!/\.html?$/i.test(p)) return null;
  if (force) return { path: file };
  if (u.searchParams.has('code') || /#L\d/i.test(whole)) return null;
  const under = d => !!d && p.startsWith(`${slashes(d).replace(/\/$/, '')}/`);
  if (!under(chatsDir) && !nodes.some(n => under(n.dir))) return null;
  // 声明的生成页面本身在右栏看，从别处点到它照旧看代码
  return tabOfFile(p) ? null : { path: file };
}
// 这个文件是不是哪段对话声明在右栏的一页：是就回 { id, tab }
function tabOfFile(p) {
  for (const n of nodes) {
    const dir = slashes(n.dir || '').replace(/\/$/, '');
    if (!dir || !p.startsWith(`${dir}/`)) continue;
    const want = `/raw/${n.id}/${p.slice(dir.length + 1)}`;
    const t = (n.tabs || []).find(x => { try { return decodeURIComponent(x.url.replace(/[?#].*$/, '')) === want; } catch { return false; } });
    if (t && tabsOf(n).some(x => x.name === t.name)) return { id: n.id, tab: t.name };
  }
  return null;
}
// 对话里点到的网页文件正是右栏的一页：去那一页，不弹代码、也不开浏览器
function pageLink(url) {
  const u = new URL(url, location.origin);
  let p = '';
  if (u.pathname === '/raw/catbox/tabs/file/index.html') { const whole = u.searchParams.get('path') || ''; if (/#L\d/i.test(whole)) return false; p = slashes(whole.replace(/#.*$/, '')).replace(/^file:\/\/(?:\/(?=[a-z]:))?/i, ''); }
  else {
    const m = /^\/raw\/([^/]+)\/(.+)$/.exec(u.pathname);
    try { const n = m && nodes.find(x => [x.id, x.uid].includes(decodeURIComponent(m[1]))); if (n?.dir) p = `${slashes(n.dir).replace(/\/$/, '')}/${decodeURIComponent(m[2])}`; } catch { /* 地址写坏了 */ }
  }
  const at = /\.html?$/i.test(p) && tabOfFile(p);
  return !!at && window.catboxGo(at.id, at.tab);
}
let outsideBusy = false;
function openOutside(url, force = false) {
  const q = outsideOf(url, force);
  if (!q) return false;
  const ios = navigator.standalone === true, app = !!window.catbox || !!androidBridge();
  // 浏览器里：当场开新标签页，等一次回话再开会被当成弹窗拦下
  if (!app && !ios) { window.open(`/api/page/go?${new URLSearchParams(q)}`, '_blank', 'noopener'); return true; }
  if (outsideBusy) return true;
  outsideBusy = true; document.documentElement.classList.add('opening-out');
  void (async () => {
    try {
      const to = new URL((await api('/api/page/open', q, { timeout: 15000 })).url, location.origin).href;
      // App 里的页面打不开别的窗口：安卓交给系统，桌面由外壳接住新窗口交给系统浏览器，iPhone 主屏幕 App 用 Safari 的专用地址
      if (androidBridge()) await nativeCall('intent.open', { url: to });
      else if (ios) location.href = `x-safari-${to}`;
      else window.open(to, '_blank', 'noopener');
    } catch (e) { alert(window.catboxT ? window.catboxT(e.message) : e.message); }
    finally { outsideBusy = false; document.documentElement.classList.remove('opening-out'); }
  })();
  return true;
}
const popup = $('popup'), popupFrame = $('popup-frame');
let popupFrom = null;   // 打开弹窗时焦点在哪：关掉还回去，只用键盘的人不用从头再数一遍
// 焦点在右栏页面里时要一层层进到那页里的那个按钮（跨域的页面到框为止）
const deepFocus = () => {
  let e = document.activeElement;
  try { for (let d; e?.tagName === 'IFRAME' && (d = e.contentDocument)?.activeElement && d.activeElement !== d.body; ) e = d.activeElement; } catch { /* 跨域 */ }
  return e;
};
function openPopup(title, url) {
  if (!popup.open) popupFrom = deepFocus();
  const pt = $('popup-title');
  pt.textContent = title;
  // 文件预览弹窗的标题是用户本地路径，标 translate="no" 防被翻译或误报英文残留中文
  pt.translate = !/\/tabs\/file\//.test(String(url || ''));
  popup.dataset.loading = '1';
  popupFrame.onload = () => {
    if (srcOf(popupFrame) && !srcOf(popupFrame).startsWith('about:')) {
      delete popup.dataset.loading;
      if (frameBroken(popupFrame)) popupFrame.dataset.broken = '1';
      else delete popupFrame.dataset.broken;
    }
    syncFrameTone(popupFrame);
    // 焦点在弹窗里的页面上时 Esc 到不了外壳：在里面也听一下（中文输入法组字期间不关）
    try { popupFrame.contentWindow.addEventListener('keydown', e => { if (e.key === 'Escape' && !(e.isComposing || e.keyCode === 229)) closePopup(); }); } catch { /* 跨域页面不管 */ }
  };
  goFrame(popupFrame, viewUrl(url));
  if (!popup.open) popup.showModal();
}
function closePopup() { if (popup.open) popup.close(); }
popup.addEventListener('close', () => {
  if (popup.open) return;   // 事件是事后才到的：关了马上又开了新的一页，不清它
  delete popup.dataset.loading;
  goFrame(popupFrame, 'about:blank');
  // 焦点别留在已关闭弹窗的 iframe 上：全屏时同步还给顶层退出钮，确保再按 Esc 立刻退全屏
  try { popupFrame.blur(); } catch {}
  if (fullView) try { $('full-exit').focus({ preventScroll: true }); } catch {}
  else try {
    const back = popupFrom?.isConnected && popupFrom !== document.body ? popupFrom : null;
    if (!back) document.body.focus?.();
    else { if (back.ownerDocument !== document) back.ownerDocument.defaultView?.focus(); back.focus({ preventScroll: true }); }
  } catch {}
  popupFrom = null;
});
popup.addEventListener('click', e => { if (e.target === popup) closePopup(); });
$('popup-x').onclick = closePopup;
const views = new Map();
const dropViews = id => {
  for (const [k, x] of [...views]) {
    if (k.startsWith(`${id}|`)) { clearTimeout(uiTimers.get(k)); uiTimers.delete(k); x.remove(); views.delete(k); }
  }
};
const maxViews = () => (narrow.matches ? 3 : 5);
let rightPending = false, rightTimer = 0;
const flushRight = () => {
  clearTimeout(rightTimer); rightTimer = 0;
  if (rightPending && byId(pick)) { rightPending = false; drawTabs(); }
};
// 手机端错峰预加载右栏：切栏动画、对话页接上推送和刚开始滑着看的那一会儿都不抢主线程（右栏的页跟它们同一条主线程），
// 落定 1.5 秒后等主线程空下来再悄悄画好，滑去「页面」栏秒开；点「页面」时不等，立刻画（flushRight）
const scheduleRight = (ms = 1500) => {
  rightPending = true;
  clearTimeout(rightTimer);
  const target = pick;
  const idle = window.requestIdleCallback || (fn => setTimeout(fn, 0));
  rightTimer = setTimeout(() => {
    rightTimer = 0;
    idle(() => {
      if (!rightPending || pick !== target || slideRaf || !byId(target)) return;
      if (offNow && !navigator.serviceWorker?.controller) return;
      rightPending = false;
      drawTabs();
    }, { timeout: 3000 });
  }, ms);
};
const uiLoaded = new Map(), uiTimers = new Map(), uiReloadAt = new Map();
let tab = '';
// 外网（手机 / Tailscale https://…:4502）或安卓壳经 adb reverse 连 127.0.0.1 时，打开本机项目服务页面（http://127.0.0.1:<端口>/…）自动改走同源反代 /svc/<端口>/…
// 同时统一给右侧项目 iframe URL 注入 ?lang=zh|en 与 ?tone=dark|light（首屏零闪烁、零跨端口轮询）
const isRemoteHost = () => location.protocol === 'https:' || (location.hostname !== '127.0.0.1' && location.hostname !== 'localhost') || !!window.CatboxAndroid;
function viewUrl(u) {
  if (!u || /^data:|^about:/i.test(u)) return u;
  let out = u;
  if (isRemoteHost()) {
    const m = /^http:\/\/(?:127\.0\.0\.1|localhost):(\d+)(\/.*)?$/.exec(out);
    if (m) out = `/svc/${m[1]}${m[2] || '/'}`;
  }
  try {
    const parsed = new URL(out, location.origin);
    if (!parsed.searchParams.has('lang')) parsed.searchParams.set('lang', curLang());
    parsed.searchParams.set('tone', tone());
    return parsed.origin === location.origin && !/^https?:\/\//i.test(out)
      ? parsed.pathname + parsed.search + parsed.hash
      : parsed.href;
  } catch { return out; }
}
const isLocalSvcUrl = u => /^http:\/\/(?:127\.0\.0\.1|localhost):\d+/.test(u || '');
const localSvcPort = u => Number((/^https?:\/\/(?:127\.0\.0\.1|localhost):(\d+)/.exec(u || '') || [])[1]) || 0;
const waitUrl = (v, src) => `/raw/catbox/tabs/wait/index.html?${new URLSearchParams({ id: v.nodeId || '', url: src, lang: curLang(), tone: tone() })}`;
function frameOnSpecial(frame, name) {
  const path = `/raw/catbox/tabs/${name}/index.html`;
  try {
    const p = frame.contentWindow?.location?.pathname || '';
    if (p && p !== 'blank') return p === path;
  } catch { /* 跨域说明已载入跨端口目标服务页面，非同源等待/工具页 */ return false; }
  return srcOf(frame).includes(path);
}
function showWaitFrame(frame, key, st) {
  if (!frame?.isConnected || !isLocalSvcUrl(frame.baseUrl) || frameOnSpecial(frame, 'wait') || frameOnSpecial(frame, 'need')) return;
  const target = verUrl(viewUrl(frame.baseUrl), Math.max(uiLoaded.get(key) || 0, st), '_cb', frame);
  let next = waitUrl(frame, target);
  if (next === srcOf(frame)) next += `&_r=${Date.now()}`;
  frame.dataset.loading = '1';
  frame.addEventListener('load', () => { delete frame.dataset.loading; }, { once: true });
  goFrame(frame, next);
}
const isSameOriginUrl = u => {
  if (!u || /^about:|^data:|^blob:/i.test(u)) return false;
  try { return new URL(u, location.origin).origin === location.origin; } catch { return false; }
};
// 断网或服务重启期间加载失败的同源框会落到 chrome-error://（跨源不可读）或 about:blank / 离线占位页：
// 回到在线或重新切到它时认出来并重装，不一直留白屏
function frameBroken(frame) {
  if (!frame || frame.tagName !== 'IFRAME') return false;
  const raw = srcOf(frame);
  if (!isSameOriginUrl(raw)) return false;
  try {
    const doc = frame.contentDocument;
    if (!doc) return true;
    const href = frame.contentWindow?.location?.href || '';
    if (!href || href === 'about:blank' || href.startsWith('chrome-error:')) return true;
    if (doc.getElementById('catbox-not-saved')) return true;
    return false;
  } catch { return true; }
}
function recoverFrame(frame) {
  if (!frame?.isConnected || frame.tagName !== 'IFRAME' || frame.dataset.loading === '1' || offNow) return false;
  if (frame.dataset.broken !== '1' && !frameBroken(frame)) return false;
  delete frame.dataset.broken;
  if (frame.closest('#talks')) {
    reloadTalk(frame);
    return true;
  }
  if (frame === popupFrame) {
    if (!popup.open) return false;
    popup.dataset.loading = '1';
    goFrame(frame, verUrl(srcOf(frame), Date.now(), '_cb'));
    return true;
  }
  const target = frame._wantSrc || frame.baseUrl || srcOf(frame);
  if (!target) return false;
  void loadFrame(frame, verUrl(viewUrl(target), Date.now(), '_cb', frame));
  return true;
}
function recoverBrokenFrames(root = document, { onlyVisible = false } = {}) {
  if (!root || offNow) return;
  for (const frame of root.querySelectorAll('iframe')) {
    if (onlyVisible && (frame.hasAttribute('data-off') || frame.closest('[data-off]'))) continue;
    recoverFrame(frame);
  }
}
// 服务型页面（本机服务地址）：先问平台它在不在跑，按需起停的顺手叫醒（等它听上，最多十几秒）；还不在就换成平台等待页（写出哪个服务没在跑、能一键启动，服务起来自己换回），不让浏览器报错页露给用户。
// 外壳页的 CSP 只许连本站，所以不从这里直接去探那个端口
async function loadFrame(v, src) {
  const seq = (v._loadSeq = (v._loadSeq || 0) + 1);
  v._wantSrc = src;
  delete v.dataset.broken;
  // 模板的页：这段对话的模板要的工具（requiresTools，必须的）没装，先换成「需要工具」页（列出缺的、能装的一键装），装好它自己换回来
  if (v.needsTools && v.nodeId) {
    const r = await api(`/api/tools/missing?id=${encodeURIComponent(v.nodeId)}`).catch(() => null);
    if (!v.isConnected || v._loadSeq !== seq) return;
    if (r?.missing?.length) { v.dataset.loading = '1'; v.addEventListener('load', () => { delete v.dataset.loading; }, { once: true }); goFrame(v, `/raw/catbox/tabs/need/index.html?${new URLSearchParams({ id: v.nodeId, url: src, lang: curLang() })}`); return; }
  }
  if (isLocalSvcUrl(src)) {
    v.dataset.loading = '1';
    const r = await api('/api/procs/wake', { url: src, wait: 15000 }).catch(() => null);
    if (!v.isConnected || v._loadSeq !== seq) return;
    if (!r?.up) src = waitUrl(v, src);
  }
  // 页面还没打开（手机远程连着时尤其慢）：框上先转圈，打开了收掉
  v.dataset.loading = '1';
  v.addEventListener('load', () => {
    delete v.dataset.loading;
    if (frameBroken(v)) v.dataset.broken = '1';
    else delete v.dataset.broken;
  }, { once: true });
  goFrame(v, src);
}
// 左栏「在干活」的光波（shell.css 的 run、runsel）：每行本来从它亮起（或左栏重画）那一刻起算，几行一起亮时光带各在各的位置；
// 一亮就把起点拨到页面时钟的 0，所有行（含选中那行）按同一个时钟走，什么时候亮、重画多少次都同步
const RUN_GLOW = new Set(['runmove', 'runsel']);
// 手机上停在别的栏时左栏的动画是暂停的（shell.css），拨 startTime 会让它又跑起来，所以暂停着的不拨，翻回左栏时再对
function syncGlow() {
  for (const a of document.getAnimations()) if (RUN_GLOW.has(a.animationName) && a.startTime !== 0 && getComputedStyle(a.effect.target).animationPlayState !== 'paused') a.startTime = 0;
}
// 一行刚亮起：顺手按它的位置拨好光带偏移和名字节拍（左栏没重画、只改了状态的也对得上）
let glowQueued = false;
document.addEventListener('animationstart', e => {
  if (!RUN_GLOW.has(e.animationName)) return;
  syncGlow();
  if (!glowQueued) { glowQueued = true; requestAnimationFrame(() => { glowQueued = false; glowChars(); }); }
});
// 左栏一级项目的图标：悬停时抖一下（perk，精神一下），点中时按 iconMotion 动一遍（见 core/tree.mjs）：没写的整张图 wobble；写了预设名就按预设动；
// 分层的叠成几张图，有 motion 的那层按 origin 转、按 clip 截。哪层图拿不到就退回整张图标
// 刚点中的那一行：图标按 iconMotion 动一遍（PICK_MS 内左栏重画也接着动，用负的 animation-delay 续上）
let picked = { id: '', at: 0 };
const PICK_MS = 600;
function markPicked(elm, id) {
  const t = performance.now() - picked.at;
  const on = picked.id === id && t < PICK_MS;
  elm.classList.toggle('picked', on);
  if (!on) return;
  elm.style.setProperty('--pk', `${-Math.round(t)}ms`);
  clearTimeout(elm._pk); elm._pk = setTimeout(() => {
    // 动完鼠标还停在这一行：先别再抖，移开再说
    elm.classList.remove('picked');
    if (elm.matches(':hover')) { elm.classList.add('calm'); elm.addEventListener('mouseleave', () => elm.classList.remove('calm'), { once: true }); }
  }, PICK_MS - t);
}
// 分组角标：草稿画铅笔、定时画钟、已发布画对勾
const GROUP_BADGES = {
  '草稿': ['draft', '<path d="M4 20l1-4L16 5l3 3L8 19z"/>'],
  '定时': ['timed', '<circle cx="12" cy="12" r="8"/><path d="M12 7.5V12l3 2"/>'],
  '发布中': ['publishing', '<path d="M12 19V5m-5 5 5-5 5 5"/>'],
  '已发布': ['done', '<path d="M5.5 12.5l4 4 9-9"/>'],
};
function treeIcon(n, src) {
  const plain = (s = src) => {
    const ic = el('img', 'picon'); ic.src = s; ic.alt = ''; ic.loading = 'lazy';
    ic.dataset.motion = n.icon && typeof n.iconMotion === 'string' && n.iconMotion ? n.iconMotion : 'wobble';
    ic.onerror = () => { if (!ic.dataset.fallback) { ic.dataset.fallback = '1'; ic.src = '/cat-default-small.png'; ic.dataset.motion = 'wobble'; } else ic.remove(); };
    return ic;
  };
  const layers = n.icon && n.iconMotion && Array.isArray(n.iconMotion.layers) ? n.iconMotion.layers : null;
  if (!layers) return plain();
  const box = el('span', 'picon layers'); box.setAttribute('aria-hidden', 'true');
  for (const l of layers) {
    const img = el('img'); img.src = verUrl(l.src, n.iconStamp); img.alt = '';
    img.onerror = () => { if (box.isConnected) box.replaceWith(plain()); };
    if (!l.motion) { box.append(img); continue; }
    const part = el('span', 'lpart'); if (l.clip) part.style.clipPath = l.clip;
    img.dataset.motion = l.motion; if (l.origin) img.style.transformOrigin = l.origin;
    part.append(img); box.append(part);
  }
  return box;
}
function verUrl(src, st, param = 'v', prevFrame = null) {
  if (!src || !st || src.startsWith('data:')) return src;
  try {
    const u = new URL(src, location.origin);
    u.searchParams.set(param, String(st));
    if (prevFrame && u.origin === location.origin && !u.hash) {
      try { const h = prevFrame.contentWindow?.location?.hash || ''; if (h) u.hash = h; } catch { /* 跨域忽略 */ }
    }
    return u.origin === location.origin ? u.pathname + u.search + u.hash : u.href;
  } catch { return src; }
}
function scheduleUiReload(key, frame, node, st) {
  clearTimeout(uiTimers.get(key));
  const since = Date.now() - (uiReloadAt.get(key) || 0);
  const wait = Math.max(400, 1500 - since);
  uiTimers.set(key, setTimeout(async () => {
    uiTimers.delete(key);
    if (!frame.isConnected || frame.keep) return;
    if (frame.hasAttribute('data-off')) { frame.dataset.stale = String(st); return; }
    const busyList = (await api('/api/busy').catch(() => ({ busy: [] }))).busy || [];
    if (node?.name && busyList.includes(node.name)) return;
    uiLoaded.set(key, st);
    uiReloadAt.set(key, Date.now());
    void loadFrame(frame, verUrl(viewUrl(frame.baseUrl), st, '_cb', frame));
  }, wait));
}
function latestTab(n, uiName, viewKey = '') {
  if (!n) return null;
  const shown = tabsOf(n);
  const tkey = viewKey ? viewKey.slice(viewKey.indexOf('|') + 1) : '';
  const hit = (tkey && shown.find(t => t.key === tkey && t.url)) || shown.find(t => t.name === uiName && t.url);
  if (hit) return hit;
  const raw = (n.tabs || n.ui || []).find(u => u.name === uiName && u.url);
  return raw ? { url: raw.url, keep: raw.keep } : null;
}
function latestTabUrl(n, uiName, viewKey = '') {
  return latestTab(n, uiName, viewKey)?.url || '';
}
function syncUiStamps() {
  for (const [key, v] of views) {
    if (!v.baseUrl) continue;
    const n = byId(v.nodeId);
    const cur = latestTab(n, v.uiName, key);
    const nextUrl = cur?.url || '';
    const urlChanged = !!(nextUrl && nextUrl !== v.baseUrl);
    if (urlChanged) { v.baseUrl = nextUrl; v.keep = !!cur.keep; }
    if (v.keep && !urlChanged) continue;
    const st = n?.uiStamps?.[v.uiName] || 0;
    if (!urlChanged && (!st || st <= (uiLoaded.get(key) || 0))) continue;
    const nextSt = Math.max(st, urlChanged ? Date.now() : 0);
    if (v.hasAttribute('data-off')) { v.dataset.stale = String(nextSt); uiLoaded.set(key, nextSt); continue; }
    if (urlChanged) {
      clearTimeout(uiTimers.get(key)); uiTimers.delete(key);
      uiLoaded.set(key, nextSt);
      uiReloadAt.set(key, Date.now());
      void loadFrame(v, verUrl(viewUrl(v.baseUrl), nextSt, '_cb', v));
    } else {
      scheduleUiReload(key, v, n, st);
    }
  }
  for (const v of views.values()) v.syncGeneral?.();
}
function tabsOf(n) {
  // 页签按名字认（记着上次开的哪页）；同名的第二页起改按编号认（服务器给的编号不重样），不然两页一起亮、后一页开不到
  const named = new Set();
  const tabList = (n.tabs || n.ui || [])
    .filter(u => u.name !== '设置' && (!narrow.matches || u.mobile !== false))
    .map(u => { const key = named.has(u.name) && u.id ? `ui:#${u.id}` : `ui:${u.name}`; named.add(u.name); return { key, name: u.name, url: u.url, keep: u.keep, writeHost: !!u.writeHost }; });
  // 能离线写的稿子：没网时、有没交的、两边都改过要合的才切到写稿/合稿页；模板指定了 offline.tab 时在那一页原位接管，不另插页签
  if (needWrite(n)) {
    const writeUrl = `/raw/catbox/tabs/write/index.html?id=${encodeURIComponent(n.id)}`;
    const host = tabList.find(t => t.writeHost);
    if (host) { host.url = writeUrl; host.keep = true; host.merge = syncOpen.has(n.id); }
    else tabList.unshift({ key: 'write', name: syncOpen.has(n.id) ? '合稿' : '写稿', url: writeUrl, keep: true });
  }
  // 每一级都有「系统」，手机上也一样
  return n.local ? tabList : [...tabList, { key: 'settings', name: '系统' }];
}
// 右栏末尾带二级菜单的「系统」页签：设置、待办（要用户处理的）、任务（定时）、Token、开发（含进行中：在干活的对话、Agent 和临时进程），最后是「文档」（子页简介：模板是什么、有哪些页、下级模板、相关技能、文档；子页规范、文件、大小）
// 模板自己的「设置」手机和电脑上都列，不看 mobile
function allSettingsItems(id) {
  const n = byId(id), own = (n?.tabs || n?.ui || []).find(u => u.name === '设置'), hid = isHiddenId(id) ? '&hidden=1' : '';
  return [
    ...(own ? [{ key: 'general', name: '设置', url: own.url, keep: own.keep, frame: `cb:${id}|ui:${own.name}` }] : []),
    { key: 'todo', name: '待办', url: `/raw/catbox/tabs/dev/index.html?id=${encodeURIComponent(id)}&view=todo${hid}` },
    { key: 'run', name: '任务', url: `/raw/catbox/tabs/dev/index.html?id=${encodeURIComponent(id)}&view=run${hid}` },
    { key: 'tokens', name: 'Token', url: `/raw/catbox/tabs/tokens/index.html?id=${encodeURIComponent(id)}` },
    { key: 'dev', name: '开发', url: id === 'catbox' ? '/raw/catbox/tabs/dev/index.html' : `/raw/catbox/tabs/dev/index.html?id=${encodeURIComponent(id)}${hid}` },
    { key: 'about', name: '文档', url: `/raw/catbox/tabs/context/index.html?id=${encodeURIComponent(id)}${hid}` },
  ];
}
function tabIconSvg(name, key) {
  if (key === 'settings' || /设置|系统/.test(name)) return '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3h.1a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8v.1a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/></svg>';
  if (/直播记录/.test(name)) return '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>';
  if (/直播/.test(name)) return '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="2.5"/><path d="M8.5 8.5a5 5 0 0 0 0 7M15.5 8.5a5 5 0 0 1 0 7M5.5 5.5a9.5 9.5 0 0 0 0 13M18.5 5.5a9.5 9.5 0 0 1 0 13"/></svg>';
  if (/剪辑/.test(name)) return '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="M10 9.5l5 2.5-5 2.5z"/></svg>';
  if (/录像|录音|稿子/.test(name)) return '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 10a7 7 0 0 0 14 0M12 17v5M8 22h8"/></svg>';
  if (/数据|统计/.test(name)) return '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20h16M7 16v-5M12 16V7M17 16v-8"/></svg>';
  if (/行程|日历/.test(name)) return '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="17" rx="2"/><path d="M8 2v4M16 2v4M3 10h18"/></svg>';
  if (/学习|作业|识字/.test(name)) return '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v18H6.5A2.5 2.5 0 0 1 4 18.5z"/><path d="M4 18.5A2.5 2.5 0 0 1 6.5 16H20"/></svg>';
  if (/清单|待办|事项|任务/.test(name)) return '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6h11M9 12h11M9 18h11M4 6l1 1 2-2M4 12l1 1 2-2M4 18l1 1 2-2"/></svg>';
  if (/定时/.test(name)) return '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="13" r="8"/><path d="M12 9v4l2.5 2M9 2h6"/></svg>';
  return '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="3" width="7.5" height="7.5" rx="1.5"/><rect x="13.5" y="3" width="7.5" height="7.5" rx="1.5"/><rect x="3" y="13.5" width="7.5" height="7.5" rx="1.5"/><rect x="13.5" y="13.5" width="7.5" height="7.5" rx="1.5"/></svg>';
}
// 新的待议和知会：这段对话（连下级）有比这台设备上次看「待办」更新的待议，「系统」页签和子菜单里的「待办」挂黄点；
// 看了「待办」就算看过。待议变了经 todos 事件重取
let triageLatest = 0, triageRequest = 0;
function viewingTodo() {
  if (tab !== 'settings' || document.hidden || (narrow.matches && document.body.dataset.pane !== 'right')) return false;
  const list = allSettingsItems(pick), want = getChatKeep('set', pick, '');
  return (list.some(x => x.key === want) ? want : list[0]?.key) === 'todo';
}
function paintTriage() {
  const hasNew = triageLatest > Number(getChatKeep('todoSeen', pick, 0));
  const viewed = hasNew && viewingTodo();
  if (viewed) setChatKeep('todoSeen', pick, triageLatest);
  const on = hasNew && !viewed;
  for (const b of document.querySelectorAll('#tabs [data-tkey="settings"], .setnav [data-skey="todo"]')) b.toggleAttribute('data-new', on);
}
async function checkTriage() {
  const id = pick, request = ++triageRequest;
  // 正在归档/删除或已从对话树移除的对话不再轮询待议，避免控制台报 404
  if (!id || dropping.has(id) || (nodes.length && !byId(id))) return;
  const j = await fetch(`/api/dev/todos?id=${encodeURIComponent(id)}&scope=1`).then(r => (r.ok ? r.json() : null)).catch(() => null);
  if (id !== pick || request !== triageRequest || !j) return;
  triageLatest = Math.max(0, ...(j.todos || []).filter(t => t.kind && (t.status || 'todo') === 'todo' && (showHidden || !byId(t.owner || id)?.hidden)).map(t => Number(t.updatedAt || t.at) || 0));
  paintTriage();
}
let triageFor = '';
// 打开猫窝时自动回到上次那一页：先记一笔，十秒没事（或好好关掉）就划掉。下次打开发现没划掉，就是那一页把整个外壳卡死了，不再自动回去
let tabTried = false;
function tryTab(n, list) {
  if (tabTried || !tab) return;
  tabTried = true;
  if (isHiddenId(n.id)) return;   // 无痕、隐藏的不往这台设备上记
  const mark = `${n.id}|${tab}`, bad = keep.get('tabTrial', '') === mark, clear = () => keep.set('tabTrial', '');
  if (tab === 'settings') return clear();
  if (bad && list.some(t => t.key === 'settings')) {
    const name = list.find(t => t.key === tab)?.name || '';
    clear(); tab = 'settings'; setChatKeep('tab', n.id, tab);
    setTimeout(() => syncNote(`上次打开「${name}」这一页时卡住了，这次没有自动打开它`, 12000, 'todo'), 0);
    return;
  }
  keep.set('tabTrial', mark);
  setTimeout(clear, 10000);
  addEventListener('pagehide', clear, { once: true });
  document.addEventListener('visibilitychange', () => { if (document.hidden) clear(); });
}
// 选中的页签露出来；只滚页签栏自己（scrollIntoView 会连手机上三栏的横滑一起滚）。edge：右边被别的东西盖住多宽。
// 英文是画完才换上去的，比中文宽：画完当场量一次，换好字（下一帧）再量一次
function revealTab(bar, on, pad, edge = 0) {
  if (!on?.isConnected) return;
  const l = on.offsetLeft - bar.offsetLeft, r = l + on.offsetWidth;
  if (l < bar.scrollLeft) bar.scrollLeft = Math.max(0, l - pad);
  else if (r > bar.scrollLeft + bar.clientWidth - edge) bar.scrollLeft = r - bar.clientWidth + edge + pad;
}
function drawTabs() {
  const n = byId(pick), bar = $('tabs');
  bar.textContent = '';
  if (!n) return;
  const list = tabsOf(n);
  // 手机上只有一个页签也照样显示底部页签栏，看得出这页是什么
  bar.hidden = false;
  if (!list.some(t => t.key === tab)) tab = getChatKeep('tab', n.id, '') || list[0]?.key || '';
  if (tab === 'tasks') tab = 'settings'; // 以前单独的「任务」页签并回了「系统」
  if (!list.some(t => t.key === tab)) tab = list[0]?.key || '';
  tryTab(n, list);
  $('views').toggleAttribute('data-none', !tab);   // 离线时新建、还没交上去的：右栏没有页面，说一句
  if (!tab) { bar.hidden = true; for (const x of views.values()) x.setAttribute('data-off', ''); return; }
  for (const t of list) {
    const b = el('button', ''); b.type = 'button'; b.setAttribute('role', 'tab'); b.setAttribute('aria-selected', String(t.key === tab));
    const ic = el('span', 'ticon'); ic.innerHTML = tabIconSvg(t.name, t.key);
    b.append(ic, el('span', 'tlabel', t.name));
    b.dataset.tkey = t.key;
    b.toggleAttribute('data-merge', !!t.merge);
    b.onclick = () => { tab = t.key; setChatKeep('tab', n.id, tab); drawTabs(); };
    bar.append(b);
  }
  if (triageFor !== n.id) { triageFor = n.id; triageLatest = 0; void checkTriage(); }
  paintTriage();
  const show = () => revealTab(bar, bar.querySelector('[aria-selected="true"]'), 30, narrow.matches ? 0 : 130);
  show();
  requestAnimationFrame(() => { show(); tabEdges(); });
  tabEdges();
  showView(n, list.find(t => t.key === tab));
}
// 页签栏放不下时，哪边还有没露出来的页签，哪边边缘就淡出去，看得出能滑
function tabEdges() {
  const bar = $('tabs');
  const max = bar.scrollWidth - bar.clientWidth;
  bar.classList.toggle('more-left', bar.scrollLeft > 1);
  bar.classList.toggle('more-right', max - bar.scrollLeft > 1);
}
// 一次单指滑动松手时回 { dx, dy, dt, target }。刚翻完页吸附还没停稳时浏览器有时只发 pointerup、不发 touchend，两个都听，先到的算；
// 挂在捕获阶段，页面自己拦了冒泡也收得到
function onSwipe(node, done) {
  let sx = 0, sy = 0, st = 0, live = false;
  const opt = { passive: true, capture: true };
  node.addEventListener('touchstart', e => {
    live = e.touches.length === 1;
    if (live) { const t = e.touches[0]; sx = t.clientX; sy = t.clientY; st = Date.now(); }
  }, opt);
  const end = (x, y, target) => { if (!live) return; live = false; done({ dx: x - sx, dy: y - sy, dt: Date.now() - st, target }); };
  node.addEventListener('touchend', e => { const t = e.changedTouches[0]; if (t) end(t.clientX, t.clientY, e.target); }, opt);
  node.addEventListener('pointerup', e => { if (e.pointerType === 'touch') end(e.clientX, e.clientY, e.target); }, opt);
}
function bindViewSwipe(frame) {
  frame.addEventListener('load', () => {
    syncFrameTone(frame);
    try {
      const doc = frame.contentDocument;
      // 记在文档上：框先载入空白页再换真页面时 window 会沿用，记在 window 上真页面就绑不上了
      if (!doc || doc.__cbSwipe) return;
      doc.__cbSwipe = true;
      const canScrollX = (node, dx) => {
        if (node.closest?.('[data-swipe]')) return true;   // 这一滑在开合一行的删除键（swipe.js）
        for (let p = node; p && p !== doc.body && p !== doc.documentElement; p = p.parentElement) {
          if (p.tagName === 'CANVAS' || (p.tagName === 'INPUT' && p.type === 'range') || p.closest?.('.leaflet-container')) return true;
          if (p.scrollWidth > p.clientWidth + 4) {
            const ox = doc.defaultView.getComputedStyle(p).overflowX;
            if (ox === 'auto' || ox === 'scroll') {
              if (dx > 0 && p.scrollLeft > 2) return true;
              if (dx < 0 && p.scrollLeft + p.clientWidth < p.scrollWidth - 2) return true;
            }
          }
        }
        return false;
      };
      onSwipe(doc, ({ dx, dy, dt, target }) => {
        if (!narrow.matches || fullView || dt > 550 || Math.abs(dx) < 60 || Math.abs(dx) < Math.abs(dy) * 1.5) return;
        if (canScrollX(target, dx) || !paneResting()) return;
        // 界面右滑回对话；界面已在最右，左滑不动（不绕回项目）
        if (dx > 0) slideAfterTouch('mid');
      });
    } catch { /* 跨域 iframe 忽略 */ }
  });
}
// 早就开着的页：它的服务可能闲着睡了或被停掉，切回来先叫醒；刚叫醒的就重载，确定没在跑的切回等待页
function wakeFrame(frame, key, st) {
  if (offNow || !isLocalSvcUrl(frame.baseUrl)) return;
  void api('/api/procs/wake', { url: frame.baseUrl, wait: 15000 }).then(r => {
    if (!frame.isConnected) return;
    if (r?.woke && r.up !== false) void loadFrame(frame, verUrl(viewUrl(frame.baseUrl), Math.max(uiLoaded.get(key) || 0, st), '_cb', frame));
    else if (r && r.up === false) showWaitFrame(frame, key, st);
  }, () => {});
}
// 收到 procs 事件时检查当前露着的服务型页面：若对应托管服务已停止或休眠（且不是正在启动中），自动切回等待页
async function checkShownServiceFrames(d) {
  if (offNow || d?.locks) return;
  const list = [...$('views').querySelectorAll('iframe')].filter(v =>
    v.isConnected && !v.closest('[data-off]') && isLocalSvcUrl(v.baseUrl)
    && v.dataset.loading !== '1' && !frameOnSpecial(v, 'wait') && !frameOnSpecial(v, 'need'));
  if (!list.length) return;
  const byNode = new Map();
  for (const v of list) {
    const id = v.nodeId || 'catbox';
    if (!byNode.has(id)) byNode.set(id, []);
    byNode.get(id).push(v);
  }
  for (const [id, group] of byNode) {
    const r = await api(`/api/procs?id=${encodeURIComponent(id)}`).catch(() => null);
    if (!r?.services || offNow) continue;
    for (const v of group) {
      if (!v.isConnected || v.closest('[data-off]') || v.dataset.loading === '1') continue;
      const port = localSvcPort(v.baseUrl);
      const svc = port ? r.services.find(s => Number(s.port) === port) : null;
      if (svc && !svc.up && !svc.running) {
        const key = (v.name || '').startsWith('cb:') ? v.name.slice(3) : `${v.nodeId || ''}|${v.uiName || ''}`;
        showWaitFrame(v, key, uiLoaded.get(key) || 0);
      }
    }
  }
}
function showView(n, t) {
  const key = `${n.id}|${t.key}`;
  let v = views.get(key);
  const st = t.url ? (n.uiStamps?.[t.name] || 0) : 0;
  if (!v) {
    // 项目界面可能要麦克风、摄像头（录像）、剪贴板、全屏：框上放开，用不用由 Mac 外壳只给本机页面
    // 框的名字 cb:<项目>|<页签>：Mac 外壳凭它认出是哪一页在说话、盖在哪儿（见 app/main.mjs）
    if (t.url) {
      v = el('iframe'); v.name = `cb:${key}`; v.keep = !!t.keep; v.baseUrl = t.url; v.uiName = t.name; v.nodeId = n.id; v.needsTools = true;
      v.setAttribute('aria-label', t.name);
      v.allow = 'microphone *; camera *; clipboard-read *; clipboard-write *; fullscreen *; autoplay *';
      void loadFrame(v, verUrl(viewUrl(t.url), st, '_cb'));
      bindViewSwipe(v);
      uiLoaded.set(key, st);
    }
    else { v = el('div', 'view'); v.draw = settingsView(v, n.id); }
    $('views').append(v); views.set(key, v);
  } else if (v.baseUrl && (v.dataset.stale || (t.url && t.url !== v.baseUrl))) {
    if (t.url) v.baseUrl = t.url;
    v.keep = !!t.keep;
    const nextSt = Math.max(Number(v.dataset.stale) || 0, st, Date.now());
    delete v.dataset.stale;
    uiLoaded.set(key, nextSt);
    uiReloadAt.set(key, Date.now());
    void loadFrame(v, verUrl(viewUrl(v.baseUrl), nextSt, '_cb', v));
  } else if (!recoverFrame(v)) wakeFrame(v, key, st);
  v.at = Date.now();
  for (const [k, x] of views) x.toggleAttribute('data-off', k !== key);
  if (fullView && fullView !== v) setFull(false);
  v.draw?.();
  const vLimit = maxViews();
  for (const [k, x] of [...views].filter(([k, x]) => k !== key && !x.keep).sort((a, b) => a[1].at - b[1].at)) { if (views.size <= vLimit) break; clearTimeout(uiTimers.get(k)); uiTimers.delete(k); x.remove(); views.delete(k); }
  frames();
  shownTell();
}
function settingsView(box, id) {
  box.className = 'view settings';
  const wrap = el('div', 'setwrap');
  const nav = el('nav', 'setnav'); nav.setAttribute('aria-label', '设置');
  const syncNavFade = () => {
    const max = nav.scrollWidth - nav.clientWidth;
    const left = nav.scrollLeft > 1;
    const right = max - nav.scrollLeft > 1;
    const fade = left && right ? 'both' : left ? 'left' : right ? 'right' : '';
    if (fade) nav.dataset.fade = fade;
    else nav.removeAttribute('data-fade');
  };
  nav.addEventListener('scroll', syncNavFade, { passive: true });
  if (typeof ResizeObserver !== 'undefined') new ResizeObserver(syncNavFade).observe(nav);
  if (typeof MutationObserver !== 'undefined') {
    new MutationObserver(syncNavFade).observe(nav, { childList: true, subtree: true, characterData: true });
  }
  const body = el('div', 'setbody stack');
  wrap.append(nav, body);
  box.append(wrap);
  const panes = new Map();
  let cur = getChatKeep('set', id, '');
  function show(want) {
    const list = allSettingsItems(id);
    if (want && list.some(x => x.key === want)) { cur = want; setChatKeep('set', id, cur); }
    if (!list.some(x => x.key === cur)) cur = list[0].key;
    nav.textContent = '';
    for (const it of list) {
      const b = el('button', '', it.name); b.type = 'button'; b.dataset.skey = it.key;
      if (it.key === cur) b.setAttribute('aria-current', 'page');
      b.onclick = () => show(it.key);
      nav.append(b);
    }
    const reveal = () => { revealTab(nav, nav.querySelector('[aria-current="page"]'), 24); syncNavFade(); };
    reveal();
    requestAnimationFrame(reveal);
    const it = list.find(x => x.key === cur);
    let p = panes.get(it.key);
    const gKey = `${id}|ui:设置`;
    const gSt = it.key === 'general' ? (byId(id)?.uiStamps?.['设置'] || 0) : 0;
    if (!p) {
      if (it.url) {
        p = el('iframe'); if (it.frame) p.name = it.frame; p.keep = !!it.keep;
        if (it.key === 'general') { p.baseUrl = it.url; p.uiName = '设置'; p.nodeId = id; uiLoaded.set(gKey, gSt); }
        p.setAttribute('aria-label', it.name);
        p.allow = 'microphone *; camera *; clipboard-read *; clipboard-write *; fullscreen *; autoplay *';
        void loadFrame(p, it.key === 'general' ? verUrl(viewUrl(it.url), gSt, '_cb') : viewUrl(it.url));
        bindViewSwipe(p);
      }
      else p = el('div', 'view');
      body.append(p); panes.set(it.key, p);
    } else if (p.baseUrl && p.dataset.stale) {
      const nextSt = Math.max(Number(p.dataset.stale) || 0, gSt);
      delete p.dataset.stale;
      uiLoaded.set(gKey, nextSt);
      uiReloadAt.set(gKey, Date.now());
      void loadFrame(p, verUrl(viewUrl(p.baseUrl), nextSt, '_cb', p));
    } else if (!recoverFrame(p)) wakeFrame(p, gKey, gSt);
    for (const [k, x] of panes) x.toggleAttribute('data-off', k !== it.key);
    paintTriage();
    p.draw?.();
    frames();
  }
  box.open = key => show(key);
  box.reloadActive = () => {
    const p = panes.get(cur);
    if (!p) return;
    if (p.tagName === 'IFRAME') {
      const base = p.baseUrl || p.src;
      void loadFrame(p, verUrl(viewUrl(base), Date.now(), '_cb', p));
    } else p.draw?.();
  };
  box.syncGeneral = () => {
    const p = panes.get('general');
    if (!p?.baseUrl) return;
    const n = byId(id), st = n?.uiStamps?.['设置'] || 0;
    const nextUrl = latestTabUrl(n, '设置');
    const urlChanged = !!(nextUrl && nextUrl !== p.baseUrl);
    if (urlChanged) p.baseUrl = nextUrl;
    if (p.keep && !urlChanged) return;
    const gKey = `${id}|ui:设置`;
    if (!urlChanged && (!st || st <= (uiLoaded.get(gKey) || 0))) return;
    const nextSt = Math.max(st, urlChanged ? Date.now() : 0);
    if (box.hasAttribute('data-off') || p.hasAttribute('data-off')) { p.dataset.stale = String(nextSt); uiLoaded.set(gKey, nextSt); return; }
    if (urlChanged) {
      clearTimeout(uiTimers.get(gKey)); uiTimers.delete(gKey);
      uiLoaded.set(gKey, nextSt);
      uiReloadAt.set(gKey, Date.now());
      void loadFrame(p, verUrl(viewUrl(p.baseUrl), nextSt, '_cb', p));
    } else {
      scheduleUiReload(gKey, p, n, st);
    }
  };
  return () => show();
}
// 全屏：右栏露着的这一页盖满整个屏幕，跟着手机方向转（安卓壳另把状态栏、导航栏藏起来，转向不看系统的方向锁）；
// 能用浏览器全屏的顺带全屏；Esc、角上的退出钮、浏览器自己退出全屏都退出；页面里也可发 { catbox: 'fullscreen', on } 自己进出
const shownView = () => {
  return [...$('views').children].find(x => !x.hasAttribute('data-off'));
};
// 进出一次编一个号：浏览器全屏的进出事件是异步到的，退出那次迟到的事件不能把紧接着又进的全屏关掉
let fullGen = 0, fsGen = -1;
function saveLastView() {
  if (!booted || isHiddenId(pick)) return;
  keep.set('lastView', { pick, pane: document.body.dataset.pane || '', full: !!fullView, at: Date.now() });
}
function setFull(on) {
  const v = on ? shownView() : null;
  if (on && !v) return;
  if ((v || null) === fullView) return;
  fullGen++;
  const was = fullView;
  was?.classList.remove('full');
  // 从铺满（fixed）退回右栏时 Chromium 偶尔不给 iframe 重排，退出后还是整窗那么大：改一下尺寸逼它重排
  if (was) { was.style.width = '99%'; void was.offsetWidth; was.style.width = ''; }
  fullView = v || null;
  fullView?.classList.add('full');
  document.body.classList.toggle('full', !!fullView);
  $('full-exit').hidden = !fullView;
  saveLastView();
  // 安卓壳自己藏系统栏、管转向（WebView 里调网页全屏要壳另外接，不接会黑屏）；别处用浏览器全屏
  if (nativeHas('ui.fullscreen')) nativeSync('ui.fullscreen', { on: !!fullView });
  else try {
    if (fullView && !document.fullscreenElement) document.documentElement.requestFullscreen?.({ navigationUI: 'hide' })?.catch?.(() => {});
    else if (!fullView && document.fullscreenElement) document.exitFullscreen?.()?.catch?.(() => {});
  } catch { /* 不让全屏的环境照样铺满窗口 */ }
  // 退出钮别抢游戏的焦点：进了全屏把焦点交给这一页，并在同源右栏及其内嵌子框（如系统页签）里听一下 Esc
  if (fullView?.tagName === 'IFRAME') { bindFullEsc(fullView); try { fullView.focus(); } catch { /* 跨域照样能点 */ } }
  else if (fullView) { for (const f of fullView.querySelectorAll('iframe')) bindFullEsc(f); }
  frames();
  shownTell();
}
for (const id of ['desk-full', 'mtop-full']) $(id).onclick = () => setFull(true);
if (nativeHas('ui.fullscreen')) nativeSync('ui.fullscreen', { on: false });
$('full-exit').onclick = () => setFull(false);
document.addEventListener('fullscreenchange', () => {
  // 全屏的是某个框：页面里的视频自己按的，不归这里管（进来不退它，它退了也不跟着动）
  if (document.fullscreenElement && document.fullscreenElement !== document.documentElement) return;
  if (document.fullscreenElement) { fsGen = fullGen; if (!fullView) document.exitFullscreen?.()?.catch?.(() => {}); return; }
  // 用户自己退了浏览器全屏（不是我们退的）：跟着退；切去别的 App（页面藏到后台）导致系统退出全屏时不把界面关掉
  if (fullView && fsGen === fullGen && !document.hidden) setFull(false);
  fsGen = -1;
});
document.addEventListener('keydown', e => {
  if (e.key !== 'Escape' || !fullView || e.isComposing || e.keyCode === 229) return;
  if (popup.open || document.querySelector('dialog[open]') || !$('menu').hidden) return;
  setFull(false);
});
addEventListener('resize', () => { if (fullView) frames(); });
// 告诉 Mac 外壳右栏每个框在窗口里的哪儿、露没露出来（项目的外壳程序把平台网页盖在框里的某一块上，框藏了它也收起来）；变了才说
let framesWas = '';
function frames() {
  if (!window.catbox?.frames) return;
  const box = $('views').getBoundingClientRect(), list = [];
  for (const v of $('views').querySelectorAll('iframe[name^="cb:"]')) {
    const r = v.getBoundingClientRect();
    const b = v === fullView ? { left: 0, top: 0, right: innerWidth, bottom: innerHeight } : box;
    const x = Math.max(r.left, b.left, 0), y = Math.max(r.top, b.top, 0), right = Math.min(r.right, b.right, innerWidth), bottom = Math.min(r.bottom, b.bottom, innerHeight);
    const on = !v.closest('[data-off]') && right - x > 40 && bottom - y > 40 && document.visibilityState === 'visible';
    list.push({ name: v.name, x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height), clip: { x: Math.round(x), y: Math.round(y), w: Math.round(Math.max(0, right - x)), h: Math.round(Math.max(0, bottom - y)) }, on });
  }
  const now = JSON.stringify(list);
  if (now !== framesWas) { framesWas = now; window.catbox.frames(list); }
}
setInterval(frames, 250);
// 告诉右栏每个页面自己露没露出来（{ catbox: 'shown', on }）：切走的页面只是藏起来（visibility），手机上划到别的栏时页面只是挪出屏幕，页面里自己都看不出；
// 要露着、有大小、大半在屏幕里、外壳在前台才算露出来。变了才说，新载入的页面先说一次
const shownWas = new WeakMap();
let shownHidden = false;
const inView = el => { const r = el.getBoundingClientRect(), w = Math.min(r.right, innerWidth) - Math.max(r.left, 0), h = Math.min(r.bottom, innerHeight) - Math.max(r.top, 0); return w > r.width / 2 && h > 40; };
function shownTell() {
  if (document.hidden && shownHidden) return;
  for (const v of $('views').querySelectorAll('iframe')) {
    const on = !v.closest('[data-off]') && v.offsetWidth > 40 && v.offsetHeight > 40 && inView(v) && document.visibilityState === 'visible';
    if (shownWas.get(v) === on) continue;
    shownWas.set(v, on);
    v.contentWindow?.postMessage({ catbox: 'shown', on }, '*');
  }
  shownHidden = document.hidden;
  safeTell();
}
// 全屏的页面铺到屏幕边和挖孔区，要自己让开：安卓上框里的 env(safe-area-inset-*) 恒为 0，由外壳量了发过去（{ catbox: 'safe', top, right, bottom, left, exit }，像素；exit 是右上角退出钮占的宽；不全屏全是 0），变了才发
const safeBox = document.body.appendChild(el('div', 'safebox')), safeWas = new WeakMap(), NO_SAFE = '0,0,0,0,0', EXIT_W = 42;
function safeTell() {
  const c = getComputedStyle(safeBox), now = [c.paddingTop, c.paddingRight, c.paddingBottom, c.paddingLeft].map(v => Math.round(parseFloat(v)) || 0);
  for (const v of $('views').querySelectorAll('iframe')) {
    const [top, right, bottom, left, exit] = v === fullView ? [...now, EXIT_W] : [0, 0, 0, 0, 0], key = [top, right, bottom, left, exit].join();
    if ((safeWas.get(v) || NO_SAFE) === key) continue;
    safeWas.set(v, key);
    v.contentWindow?.postMessage({ catbox: 'safe', top, right, bottom, left, exit }, '*');
  }
}
setInterval(shownTell, 250);
document.addEventListener('visibilitychange', () => { shownHidden = false; shownTell(); });
$('views').addEventListener('load', e => { if (e.target.tagName === 'IFRAME') { e.target.removeAttribute('data-working'); shownWas.delete(e.target); safeWas.delete(e.target); shownTell(); } }, true);
addEventListener('resize', frames);
addEventListener('resize', () => glowChars());
// Mac 外壳叫的：换到某个项目的某个页签（项目的外壳程序要把人带过去时用，比如直播记录「剪这条」带到那支视频）
window.catboxGo = (id, tabName) => {
  if (!byId(id)) return false;
  if (id !== pick) { choose(id, true); revealPick(); }
  const t = tabName && tabsOf(byId(id)).find(x => x.name === tabName);
  const sub = !t && tabName && allSettingsItems(id).find(x => x.name === tabName || x.key === tabName);
  if (t) { tab = t.key; setChatKeep('tab', id, tab); rightPending = false; drawTabs(); }
  else if (sub) { tab = 'settings'; setChatKeep('tab', id, tab); setChatKeep('set', id, sub.key); rightPending = false; drawTabs(); views.get(`${id}|settings`)?.open?.(sub.key); }
  if (narrow.matches) slide('right');
  return true;
};
// 安卓 App：点通知进来，打开那段对话；列表还没读到、没有这段时回 false（App 隔一会儿再试）
// 藏起无痕对话时，通知里无痕那段带的是别名（core/phone-notify.mjs 的 aliasOf，算法一样）：照样打开它，左栏仍旧藏着
const aliasOf = id => { let h = 2166136261; for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619); return `~${(h >>> 0).toString(16).padStart(8, '0')}`; };
window.catboxOpenChat = id => {
  if (/^~[0-9a-f]{8}$/.test(id)) id = nodes.find(n => aliasOf(n.id) === id)?.id || id;
  if (!byId(id)) return false;
  choose(id, true); revealPick();
  if (narrow.matches) slide('mid');
  return true;
};
// 打开猫窝「设置」的某一页（general / agent / conn / data），at 是滚到哪一块。桌面外壳菜单「管理与连接远端电脑…」走 catboxOpenConn
window.catboxOpenConn = () => openSettings('conn');
function openSettings(page, at = '') {
  window.catboxGo('catbox', 'general');
  const send = () => {
    const f = views.get('catbox|settings')?.querySelector('iframe[src*="tabs/settings/"]');
    if (!f) return false;
    const go = () => f.contentWindow?.postMessage({ catbox: 'settings-tab', tab: page, at }, '*');
    const loaded = !f.dataset.loading && f.contentDocument?.readyState === 'complete' && f.contentWindow?.location?.href !== 'about:blank';
    if (loaded) go();
    else f.addEventListener('load', go, { once: true });
    return true;
  };
  if (!send()) setTimeout(send, 120);
}

const setMtopPane = which => {
  if (booted) wakePanes();
  const changed = document.body.dataset.pane !== which;
  document.body.dataset.pane = which;
  for (const b of document.querySelectorAll('#mtop .mtop-tabs button[data-pane]')) {
    b.setAttribute('aria-selected', String(b.dataset.pane === which));
  }
  if (which === 'right') { flushRight(); recoverBrokenFrames($('views'), { onlyVisible: true }); if (changed) paintTriage(); }
  if (which === 'mid') {
    recoverBrokenFrames($('talks'), { onlyVisible: true });
    const cur = byId(pick);
    if (booted && changed && !document.hidden && ended(cur) && cur.doneAt > Math.max(seenDone[pick] || 0, cur.seenAt || 0)) { markSeen(pick, cur.doneAt); drawTree(); }
  }
  if (booted && changed) syncDots();   // 开着的这段在等回答、干完了：离开对话栏就亮，回来就灭
  if (which === 'left') setTimeout(() => { glowChars(); syncGlow(); }, 260);   // 翻到左栏：字的位置定了再对一遍，暂停过的光波接回同一个时钟
  if (booted) saveLastView();
};
// 点页签、点项目翻页：自己画 200ms 的快速翻页（浏览器自带的 smooth 在安卓 WebView 里慢，也调不了）；
// 翻的时候先关掉吸附，到了再开；手指一碰就停，交给手指（手指滑动本来就是原生跟手吸附）
let slideRaf = 0, slideDone = null;
const flushSlideDone = () => { const fn = slideDone; slideDone = null; fn?.(); };
const stopSlide = () => { if (slideRaf) { cancelAnimationFrame(slideRaf); slideRaf = 0; $('cols').style.scrollSnapType = ''; } flushSlideDone(); };
// 还没起好（服务慢）用户就点了页签或滑了：起好后不再把他拽回对话那一栏
let paneByHand = false;
$('cols').addEventListener('touchstart', () => { if (!booted) paneByHand = true; stopSlide(); }, { passive: true, capture: true });
const slide = (which, instant = false, onDone = null, opts = null) => {
  if (!booted && !opts?.auto) paneByHand = true;
  if (which !== 'right') setFull(false);   // 要看的是别的栏：全屏的页不再盖在上面
  setMtopPane(which);
  const cols = $('cols'), pane = $(which);
  if (!narrow.matches || instant || matchMedia('(prefers-reduced-motion: reduce)').matches) { stopSlide(); pane.scrollIntoView({ behavior: 'instant', inline: 'start', block: 'nearest' }); onDone?.(); return; }
  stopSlide();
  const from = cols.scrollLeft, to = Math.max(0, Math.min(from + pane.getBoundingClientRect().left - cols.getBoundingClientRect().left, cols.scrollWidth - cols.clientWidth));
  if (Math.abs(to - from) < 2) { onDone?.(); return; }
  const t0 = performance.now(), MS = 200, ease = t => 1 - (1 - t) ** 3;
  slideDone = onDone;
  cols.style.scrollSnapType = 'none';
  const step = now => {
    const t = Math.min(1, (now - t0) / MS);
    cols.scrollLeft = from + (to - from) * ease(t);
    if (t < 1) slideRaf = requestAnimationFrame(step);
    else { slideRaf = 0; cols.style.scrollSnapType = ''; flushSlideDone(); }
  };
  slideRaf = requestAnimationFrame(step);
};
// 手势刚松手时浏览器还要给这次滑动收尾（吸附回原位），立刻翻页会被它打断；稍等一下再翻
const slideAfterTouch = which => { setMtopPane(which); setTimeout(() => slide(which), 80); };
$('toleft').onclick = () => slide('left');
$('toright').onclick = () => slide('right');
if ($('leftback')) $('leftback').onclick = () => slide('mid');
$('where').onclick = () => { if (narrow.matches) slide('left'); };
for (const b of document.querySelectorAll('#mtop .mtop-tabs button[data-pane]')) {
  b.onclick = () => slide(b.dataset.pane);
}
// 桌面与手机右上角刷新钮：有服务端更新时直接整页重载；否则刷新项目树 + 当前面板（不丢未发草稿）
// 点下去马上转圈（震一下），真刷完了才停：网慢时也看得出点上了。转着的时候再点不重来
let refreshing = false;
const spinRefresh = on => { refreshing = on; for (const id of ['mtop-refresh', 'desk-refresh']) { const b = $(id); b?.classList.toggle('spin', on); if (on) b?.setAttribute('aria-busy', 'true'); else b?.removeAttribute('aria-busy'); } };
const frameDone = f => Promise.race([new Promise(r => f.addEventListener('load', r, { once: true })), new Promise(r => setTimeout(r, 20000))]);
async function handleManualRefresh() {
  if (offNow) { void retryOffline(); return; }   // 离线时点它：重新连接（自己转圈）
  if (refreshing) return;
  spinRefresh(true);
  nativeSync('haptic.impact');
  const min = new Promise(r => setTimeout(r, 500));
  // 要整页重载的一直转到页面换掉
  let how = '';
  try { how = await refreshNow(); } finally { if (how !== 'reload') { await min; spinRefresh(false); } }
}
async function refreshNow() {
  // 安卓 App 里电脑连不上了（比如关了 Wi-Fi，页面还开在局域网地址上）：让 App 把配对的几个地址重新试一遍，换到能连的那个
  if (nativeHas('host.reconnect') && !(await fetch('/api/tree?probe=1', { cache: 'no-store', signal: AbortSignal.timeout(PROBE_MS) }).then(r => r.ok || r.status === 403, () => false))) { nativeSync('host.reconnect'); return; }
  // 有没转字的录音、没传完的附件时先不整页重载，只重取内容
  if (updatePending && !talksHolding()) { reloadHere(); return 'reload'; }
  await loadTree();
  const curPane = narrow.matches ? paneNow() : 'right';
  if (curPane === 'right') {
    const v = views.get(`${pick}|${tab}`);
    if (v) {
      if (v.tagName === 'IFRAME') {
        const cur = latestTab(byId(v.nodeId), v.uiName, `${pick}|${tab}`);
        if (cur?.url) { v.baseUrl = cur.url; v.keep = !!cur.keep; }
        const st = Date.now();
        uiLoaded.set(`${pick}|${tab}`, st);
        const done = frameDone(v);
        await loadFrame(v, verUrl(viewUrl(v.baseUrl || v.src), st, '_cb', v));
        await done;
      } else if (v.reloadActive) {
        v.reloadActive();
      } else {
        v.draw?.();
      }
    }
  } else if (curPane === 'mid') {
    const f = talks.get(pick);
    if (f) {
      let draft = '';
      try { draft = f.contentDocument?.getElementById('text')?.value?.trim() || ''; } catch { /* 跨域忽略 */ }
      if (draft || !talkFree(f)) {
        f.contentWindow?.postMessage({ catbox: 'active', on: true }, '*');
      } else {
        const done = frameDone(f);
        reloadTalk(f);
        await done;
      }
    }
    void loadAgent(pick);
  }
}
if ($('mtop-refresh')) $('mtop-refresh').onclick = () => void handleManualRefresh();
if ($('desk-refresh')) $('desk-refresh').onclick = () => void handleManualRefresh();

// 手机上按系统返回键：先关弹窗/菜单/图片预览，再从项目树或右栏退回对话，避免误退应用
function paneNow() {
  if (!narrow.matches) return 'mid';
  if (slideRaf && document.body.dataset.pane) return document.body.dataset.pane;
  const x = $('cols').scrollLeft, w = $('cols').clientWidth || innerWidth || 1;
  return x < w * 0.5 ? 'left' : x > w * 1.5 ? 'right' : 'mid';
}
// 三栏正停在某一屏上（没在跟手拖动或吸附途中）
function paneResting() {
  const c = $('cols'), w = c.clientWidth || 1;
  return Math.abs(c.scrollLeft - Math.round(c.scrollLeft / w) * w) < 3;
}
let paneRaf = 0;
// 手机上三栏并排，不在眼前的那栏只是挪出屏幕：停稳了就让里面的页面停画（.stack[data-rest]），一动就先叫醒，滑过去时已经是画好的
let restTimer = 0;
function restPanes() {
  const still = narrow.matches && !slideRaf && paneResting(), at = still ? paneNow() : '';
  $('talks').toggleAttribute('data-rest', still && at !== 'mid');
  $('views').toggleAttribute('data-rest', still && at !== 'right');
}
function wakePanes() {
  $('talks').removeAttribute('data-rest'); $('views').removeAttribute('data-rest');
  clearTimeout(restTimer); restTimer = setTimeout(restPanes, 500);
}
$('cols').addEventListener('scroll', wakePanes, { passive: true });
$('cols').addEventListener('touchstart', wakePanes, { passive: true, capture: true });
narrow.addEventListener('change', wakePanes);
// 自己画翻页（slideRaf）的途中不按位置改页签：不然翻到一半离上一栏近，高亮会闪回上一栏再跳过来
$('cols').addEventListener('scroll', () => {
  if (!narrow.matches || paneRaf || slideRaf) return;
  paneRaf = requestAnimationFrame(() => { paneRaf = 0; setMtopPane(paneNow()); });
}, { passive: true });
// 返回（安卓的返回键、边缘返回手势）先关最上面那层浮层：弹窗里页面的、外壳自己的弹窗和菜单、露着的页面里的，都关完了才翻栏、退出。
// 页面里开着浮层（菜单、弹窗、大图）的要告诉外壳（发给 window.top，嵌了几层都行）：{ catbox: 'overlay', open: true | false }；返回时外壳给它发 { catbox: 'back' }，页面关掉最上面那层。
// 跟外壳同源的页面不用发：外壳直接关它开着的 dialog 和 popover，或调它的 window.catboxPageBack()（关掉了回 true）
const overlayOpen = new Set();
// 报浮层的那个窗口在不在这个框里（跨域也能顺着 parent 往上找）
const inside = (x, w) => { try { for (let p = x, i = 0; p && i < 8; p = p.parent, i++) { if (p === w) return true; if (p === window || p === p.parent) return false; } } catch { /* 找不到就算不在 */ } return false; };
function frameBack(f) {
  // 「系统」页签是外壳自己的一块，里面露着的那个框才是页面
  if (f && !f.contentWindow) f = [...f.querySelectorAll('iframe')].find(x => x.offsetParent && getComputedStyle(x).visibility !== 'hidden');
  const w = f?.contentWindow;
  if (!w) return false;
  try {
    const doc = w.document;
    if (w.catboxPageBack?.() || w.catboxChatBack?.()) return true;
    const dlg = [...doc.querySelectorAll('dialog[open]')].pop();
    if (dlg) { dlg.close('no'); return true; }
    const pop = [...doc.querySelectorAll(':popover-open')].pop();
    if (pop) { pop.hidePopover(); return true; }
  } catch { /* 跨域：看它自己报的 */ }
  const r = [...overlayOpen].find(x => x.closed ? (overlayOpen.delete(x), false) : inside(x, w));
  if (r) { overlayOpen.delete(r); r.postMessage({ catbox: 'back' }, '*'); return true; }
  return false;
}
window.catboxBack = () => {
  if (popup.open) { if (!frameBack($('popup-frame'))) closePopup(); return true; }
  // 新建框里模板下拉开着：先收下拉，填了一半的框留着
  if ($('ask').open && !$('ask-tpl-list').hidden) { $('ask-tpl-list').hidden = true; $('ask-tpl-btn').setAttribute('aria-expanded', 'false'); return true; }
  const dlg = [...document.querySelectorAll('dialog[open]')].filter(d => d !== popup).pop();
  if (dlg) { dlg.close('no'); return true; }
  if (!$('menu').hidden) { menu(''); return true; }
  if (!$('hostmenu').hidden) { hostMenu(false); return true; }
  const pane = narrow.matches ? paneNow() : '';
  if ((fullView || pane === 'right') && frameBack(shownView())) return true;
  if (fullView) { setFull(false); return true; }
  if ((pane === '' || pane === 'mid') && frameBack(talks.get(pick))) return true;
  if (narrow.matches && pane !== 'mid') { slide('mid'); return true; }
  return false;
};
// 手机浏览器里的返回键、返回手势没有外壳接：垫几步历史记录，返回先走上面那套，没有可关的了才真离开。
// 点过一下才垫（浏览器跳过没人点就塞进去的记录），一次垫够几层，下次点再补满
const BACK_STEPS = 3;
let backLeaving = false;
const backLeft = () => Number(history.state?.cbBack) || 0;
function armBack() {
  if (!narrow.matches || hostApp() || window.catbox) return;
  for (let k = backLeft() + 1; k <= BACK_STEPS; k++) history.pushState({ cbBack: k }, '');
}
document.addEventListener('click', armBack, true);
// 框里（对话、同源页面）的点击传不到外壳：载好后在里面也听；只滑动没点过的，离开对话栏时垫
document.addEventListener('load', e => { if (e.target.tagName !== 'IFRAME') return; try { const doc = e.target.contentDocument; if (doc) { doc.addEventListener('click', armBack, true); watchKeys(doc); } } catch { /* 跨域听不到 */ } }, true);
$('cols').addEventListener('scroll', () => { if (backLeft() < BACK_STEPS && paneNow() !== 'mid') armBack(); }, { passive: true });
window.addEventListener('popstate', () => {
  if (hostApp() || window.catbox) return;
  if (backLeaving) { backLeaving = false; history.back(); return; }
  if (window.catboxBack()) return;
  const k = backLeft();
  if (k) { backLeaving = true; history.go(-k); } else history.back();
});
// 安卓系统「分享 → CatBox」送进来的文字/链接/图片/文件：送进当前对话输入框和附件
let pendingSharePayload = null;
function flushPendingShare() {
  if (!pendingSharePayload) return false;
  const f = talks.get(pick);
  if (!f || f.dataset.ready !== '1' || !f.contentWindow) return false;
  const payload = pendingSharePayload;
  pendingSharePayload = null;
  f.contentWindow.postMessage({ catbox: 'incoming-share', payload }, '*');
  return true;
}
window.catboxIncomingShare = raw => {
  let payload = raw;
  if (typeof raw === 'string') {
    try { payload = JSON.parse(raw); } catch { payload = { text: raw }; }
  }
  if (!payload || typeof payload !== 'object') return false;
  pendingSharePayload = payload;
  if (narrow.matches) slide('mid');
  flushPendingShare();
  return true;
};
// 冷启动兜底：仅在 __catboxKey 已注入时主动取一次原生层暂存的系统分享内容（未注入时等 catbox-key 事件再取）
function pullPendingShare() {
  if (!window.__catboxKey || !nativeHas('share.takePending')) return;
  const got = nativeSync('share.takePending');
  if (got) window.catboxIncomingShare(got);
}
pullPendingShare();
const initSavedView = (() => {
  const v = keep.get('lastView', null);
  return v && Date.now() - (v.at || 0) < 12 * 3600 * 1000 ? v : null;
})();
if (narrow.matches) requestAnimationFrame(() => {
  if (booted || paneByHand) return;
  const initPane = paneBefore || (initSavedView && ['left', 'mid', 'right'].includes(initSavedView.pane) ? initSavedView.pane : 'mid');
  slide(initPane, true, null, { auto: true });
});

// —— 选一个项目 ——
// 不是在左栏里点的（打开、刷新、新建、从别处跳过来）：收起的上级展开，选中那一行不在眼前就滚到中间（只滚左栏自己，手机的三栏不动）
function revealPick() {
  let opened = false;
  for (let p = byId(byId(pick)?.parent); p; p = byId(p.parent)) if (closed.delete(p.id)) opened = true;
  if (opened) { saveClosed(); drawTree(); }
  const tree = $('tree'), row = tree.querySelector('.node[aria-current="true"]');
  if (!row) return;
  const t = tree.getBoundingClientRect(), r = row.getBoundingClientRect();
  if (r.top < t.top || r.bottom > t.bottom) tree.scrollTop += r.top - t.top - (t.height - r.height) / 2;
}
// 「列表」页签上的黄点。整棵树重画和原地换选中（markPick）都要重算，
// 不然点开干完没看的那段后，那一行的点没了，页签上的还亮着
function syncDots() {
  const badge = $('navbadge');
  // 「列表」页签的黄点只跟列表里的黄点一致：有在等你回答或干完没看的才亮，在跑的不算；藏起的无痕对话不亮
  if (badge) badge.hidden = !nodes.some(n => (n.id !== pick || awayPane()) && (showHidden || !n.hidden) && ['ask', 'done'].includes(phaseOf(n)));
  // 收起的上级替下级亮的那个点一起算，两处才一致
  for (const row of [$('home'), ...$('tree').querySelectorAll('.node')]) { const id = row.id === 'home' ? 'catbox' : row.dataset.id; row.toggleAttribute('data-under', closed.has(id) && kidsWait(id)); }
}
// 仅原地切换左栏选中态，不重建整棵树 DOM（找不到目标行时再兜底 drawTree）
function markPick(id) {
  for (const prev of document.querySelectorAll('#home[aria-current="true"], #tree .node[aria-current="true"]')) {
    prev.removeAttribute('aria-current');
  }
  const top = $('home');
  const target = id === 'catbox'
    ? (top && !top.hidden ? top : null)
    : [...$('tree').querySelectorAll('.node')].find(r => r.dataset.id === id);
  if (!target) return false;
  target.setAttribute('aria-current', 'true');
  if (target.dataset.phase === 'done') target.removeAttribute('data-phase');
  markPicked(target, id);
  syncDots();
  return true;
}
function choose(id, byHand = false, { deferMid = false } = {}) {
  const cur = byId(id);
  if (!cur) return;
  if (byHand && id !== pick) picked = { id, at: performance.now() };
  if (id !== pick) writeHold = '';
  pick = id; if (!isHiddenId(id)) keep.set('pick', id);
  if (cur.doneAt && (byHand || !awayPane())) markSeen(id, cur.doneAt);
  tuneNow = null;
  if (!markPick(id)) drawTree();
  drawHead();
  $('gone').hidden = !cur.missing; $('gone-dir').textContent = cur.missing ? cur.dir || '' : '';
  if (cur.missing) {
    for (const [, x] of talks) { x.setAttribute('data-off', ''); x.contentWindow?.postMessage({ catbox: 'active', on: false }, '*'); }
  } else if (deferMid) {
    // 手机切栏动画期间只做纯属性切换（已有缓存框直接露出来），同步通知被藏起的旧对话释放 SSE，不留窗口期
    for (const [k, x] of talks) {
      const on = k === id;
      x.toggleAttribute('data-off', !on);
      if (!on) x.contentWindow?.postMessage({ catbox: 'active', on: false }, '*');
    }
  } else {
    talkFrame(id); void loadAgent(id);
  }
  tab = '';
  // 手机上当前不在右栏时先错开切栏动画，落定后后台预加载右栏（滑去「页面」栏秒开）
  if (narrow.matches && document.body.dataset.pane !== 'right') {
    for (const [, x] of views) x.setAttribute('data-off', '');
    shownTell();
    if (deferMid) { clearTimeout(rightTimer); rightTimer = 0; rightPending = true; }
    else scheduleRight();
  } else {
    clearTimeout(rightTimer); rightTimer = 0; rightPending = false;
    drawTabs();
  }
}

// —— 分隔线：拖着改栏宽，记住 ——
const root = document.documentElement;
const widths = keep.get('widths', {});
// 中间那道分隔线正中的按钮：一键收起左边两栏（项目树和对话），右栏占满；再点放回来
const fold = $('fold');
const setWide = on => { $('cols').classList.toggle('wide', on); fold.setAttribute('aria-pressed', String(on)); fold.setAttribute('aria-label', on ? '放出左边两栏' : '收起左边两栏'); };
setWide(!!keep.get('wide', false));
fold.addEventListener('pointerdown', e => e.stopPropagation());
fold.addEventListener('dblclick', e => e.stopPropagation());
fold.onclick = () => { const on = !$('cols').classList.contains('wide'); setWide(on); keep.set('wide', on); };
const LEFT_MIN = matchMedia('(pointer: coarse)').matches ? 180 : 150;   // 触屏的钮宽 44，再窄底下一行放不下搜索
if (widths.left) root.style.setProperty('--left', `${Math.max(LEFT_MIN, widths.left)}px`);
if (widths.mid) root.style.setProperty('--midw', `${widths.mid}px`);
for (const [bar, which] of [[$('split1'), 'left'], [$('split2'), 'mid']]) {
  bar.addEventListener('pointerdown', e => {
    if ($('cols').classList.contains('wide')) return;
    e.preventDefault(); bar.setPointerCapture(e.pointerId); bar.classList.add('on'); $('cols').classList.add('dragging');
    const move = ev => {
      const leftW = $('left').getBoundingClientRect().width;
      if (which === 'left') { widths.left = Math.max(LEFT_MIN, Math.min(420, ev.clientX)); root.style.setProperty('--left', `${widths.left}px`); }
      else { widths.mid = Math.max(320, Math.min(innerWidth - leftW - 262, ev.clientX - leftW - 1)); root.style.setProperty('--midw', `${widths.mid}px`); }
    };
    const up = () => { bar.removeEventListener('pointermove', move); bar.classList.remove('on'); $('cols').classList.remove('dragging'); keep.set('widths', widths); };
    bar.addEventListener('pointermove', move); bar.addEventListener('pointerup', up, { once: true }); bar.addEventListener('pointercancel', up, { once: true });
  });
  bar.addEventListener('dblclick', () => { delete widths[which]; root.style.removeProperty(which === 'left' ? '--left' : '--midw'); keep.set('widths', widths); });
}

// 离线新建的对话先从设备上读出来，上次看着的就是它时才接得上
if (outbox) await Promise.race([outbox.ready.catch(() => {}), new Promise(r => setTimeout(r, 1500))]);
try { await loadTree(); choose(pick); revealPick(); } catch (e) { void window.catboxHeal(); throw e; }
booted = true;
window.catboxHealed();
// —— 安卓手机按对话同步高精度位置、地址与时区给电脑作为 Agent 上下文 ——
let locSyncing = null, locLastAt = 0, locLastSent = null;
function distMeters(lat1, lng1, lat2, lng2) {
  const R = 6371000, rad = d => (d * Math.PI) / 180;
  const dLat = rad(lat2 - lat1), dLng = rad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}
function syncLocation(force = false, opts = {}) {
  const { id = '', highAccuracy = false } = opts && typeof opts === 'object' ? opts : {};
  if (!nativeHas('location.get') || !nativeHas('kv.get')) return false;
  if (offNow) return false;
  const allowed = () => nativeSync('kv.get', { key: 'location.sync' }) === '1' && (!id || byId(id)?.location === true);
  if (!allowed()) return false;
  if (locSyncing) return locSyncing;   // 正在定位：跟着等同一次，接着发的话才不会抢到前面去
  const now = Date.now();
  if (!force && !highAccuracy && locLastAt && now - locLastAt < 5 * 60 * 1000) return false;
  locSyncing = (async () => {
    try {
      await bridgeReady;
      if (!window.__catboxKey || offNow) return false;
      const got = await nativeCall('location.get', { fresh: !!(force || highAccuracy), highAccuracy: !!highAccuracy }, 15000).catch(() => null);
      if (!allowed() || !got || (got.lat == null && !got.tz)) return false;   // 定位要等十几秒：这期间关掉的不发
      const tz = String(got.tz || '');
      if (!force && !highAccuracy && locLastSent) {
        const sameTz = tz === locLastSent.tz;
        const moved = got.lat != null && got.lng != null && locLastSent.lat != null && locLastSent.lng != null
          ? distMeters(locLastSent.lat, locLastSent.lng, got.lat, got.lng)
          : Infinity;
        if (sameTz && moved < 200 && Date.now() - locLastSent.at < 30 * 60 * 1000) {
          locLastAt = Date.now();
          return false;
        }
      }
      const r = await fetch('/api/location', {
        method: 'POST',
        headers: { 'X-Catbox': '1', 'Content-Type': 'application/json' },
        body: JSON.stringify({
          lat: got.lat,
          lng: got.lng,
          accuracy: got.accuracy,
          address: got.address,
          city: got.city,
          region: got.region,
          country: got.country,
          tz,
          offsetMin: got.offsetMin,
          time: got.time,
        }),
      }).catch(() => null);
      // 发的途中关掉了：设置页的清除可能先到，这里再清一遍
      if (!allowed()) { await clearLocation(); return false; }
      if (!r?.ok) return false;
      const doneAt = Date.now();
      locLastAt = doneAt;
      locLastSent = { lat: got.lat, lng: got.lng, tz, at: doneAt };
      return true;
    } finally {
      locSyncing = null;
    }
  })();
  return locSyncing;
}
window.catboxSyncLocation = syncLocation;
// 关掉同步时清掉电脑上那份；没清成（断网）的记在手机上，下次连上补清
async function clearLocation() {
  nativeSync('kv.set', { key: 'location.clear', value: '1' });
  locLastAt = 0; locLastSent = null;
  const r = await fetch('/api/location', { method: 'DELETE', headers: { 'X-Catbox': '1' } }).catch(() => null);
  if (r?.ok) nativeSync('kv.set', { key: 'location.clear', value: '0' });
  return !!r?.ok;
}
window.catboxClearLocation = clearLocation;
async function retryClearLocation() {
  if (!nativeHas('kv.get')) return;
  await bridgeReady;
  if (!offNow && window.__catboxKey && nativeSync('kv.get', { key: 'location.clear' }) === '1' && nativeSync('kv.get', { key: 'location.sync' }) !== '1') await clearLocation();
}
void retryClearLocation();

if (!offNow) void syncUp();
// 手机一打开是对话那一栏（起好之前用户已经自己换到别的栏就不动）；外壳重载或 WebView 切后台重建后回到上次停的栏与全屏态
const savedView = initSavedView && initSavedView.pick === pick ? initSavedView : null;
if (narrow.matches) {
  const wantPane = paneBefore || (savedView && ['left', 'mid', 'right'].includes(savedView.pane) ? savedView.pane : 'mid');
  if (!paneByHand) slide(wantPane, true, null, { auto: true });
  else wakePanes();
}
if (savedView?.full && !paneByHand) {
  if (narrow.matches) slide('right', true, null, { auto: true });
  flushRight();
  if (shownView()) setFull(true);
}
// 左栏的变化由主服务经事件（tree）推过来；这里只是兜底（事件连接断过、漏了一条），半分钟对一次
setInterval(() => { if (!document.hidden && !treeJob) void loadTree(); }, 30000);
narrow.addEventListener('change', () => { if (byId(pick) && (!narrow.matches || document.body.dataset.pane === 'right')) { rightPending = false; drawTabs(); } });
$('tabs').addEventListener('scroll', tabEdges, { passive: true });
new ResizeObserver(tabEdges).observe($('tabs'));
// 宽屏拉窄（窗口拉窄、平板转竖）、窄屏换了宽度（手机转向）：三栏对齐到正在看的那一栏，不停在列表、页签却写着对话
let paneW = innerWidth, wasNarrow = narrow.matches;
addEventListener('resize', () => {
  const prevNarrow = wasNarrow; wasNarrow = narrow.matches;
  if (innerWidth === paneW && prevNarrow === wasNarrow) return;
  paneW = innerWidth;
  if (!wasNarrow) return;
  const want = fullView ? 'right' : !prevNarrow ? 'mid' : document.body.dataset.pane || 'mid';
  requestAnimationFrame(() => slide(want, true));
});
document.addEventListener('visibilitychange', () => {
  if (document.hidden) return;
  void loadTree();
  if (tab === 'settings') drawTabs();
  recoverBrokenFrames(document, { onlyVisible: true });
  // 切去别的 App 回来：若当前露着（含全屏）的本地服务在后台期间闲置睡了，立刻唤醒并刷新
  for (const [k, v] of views) {
    if (v.tagName === 'IFRAME' && !v.hasAttribute('data-off')) wakeFrame(v, k, uiLoaded.get(k) || 0);
  }
});
// 服务按需起停：正看着的那一页（窗口在前面时）每分钟告诉平台一声它用的端口，平台就不把那个服务当闲着收掉
function seenPorts() {
  if (document.hidden) return;
  const ports = [...$('views').querySelectorAll('iframe')].filter(v => !v.closest('[data-off]')).map(v => Number((/^https?:\/\/(?:127\.0\.0\.1|localhost):(\d+)/.exec(v.baseUrl || '') || [])[1]) || 0).filter(Boolean);
  if (ports.length) void api('/api/procs/seen', { ports }).catch(() => {});
}
setInterval(seenPorts, 60000);
document.addEventListener('visibilitychange', seenPorts);
window.addEventListener('focus', () => { void loadTree(); });
window.addEventListener('online', () => { void loadTree(); recoverBrokenFrames(document, { onlyVisible: true }); });
