// CatBox 模板页面的深浅色主题同步：放在 <head> 样式表之前同步执行，首帧即对齐外壳皮肤，刷新不闪白。
// 读取优先级：开着时外壳或页面刚换的 > ?tone=dark|light > window.__catboxTone / __cupcatTone > 同源父窗口 colorScheme > 独立运行时的 localStorage（catbox.tone） > 系统 prefers-color-scheme。
// 统一写入 :root[data-mode="dark"|"light"] 与 color-scheme，并监听外壳 postMessage({ catbox: 'tone' })、BroadcastChannel('catbox-theme') 与系统深浅色切换。
// 模板页都在 <head> 最前面引它，所以「页面脚本没取到时自己救回来」也放在这份里（下面第二段）：新页面引了它就有，不用各写一套。
(() => {
  const KEY = 'catbox.tone';
  const norm = v => (v === 'dark' || v === 'light' ? v : '');
  const mq = window.matchMedia?.('(prefers-color-scheme: dark)');
  const paramTone = () => { try { return norm(new URLSearchParams(location.search).get('tone')); } catch { return ''; } };
  const inShell = () => {
    if (paramTone()) return true;
    if (window.parent !== window && /^\/svc\/\d+\//.test(location.pathname)) return true;
    try {
      const ports = (window.__catboxPorts || [4500, 4502]).map(String);
      if ([...(location.ancestorOrigins || [])].some(o => ports.includes(/^https?:\/\/[^/]+:(\d+)$/.exec(o)?.[1]))) return true;
    } catch { /* 忽略 */ }
    return false;
  };
  const parentTone = () => {
    if (window.parent && window.parent !== window) {
      try {
        const cs = window.parent.getComputedStyle(window.parent.document.documentElement).colorScheme || '';
        if (cs === 'dark' || cs === 'light') return cs;
      } catch { /* 跨域 iframe 由 ?tone= 与 postMessage 下发 */ }
    }
    return '';
  };
  const hostTone = () => norm(window.__catboxTone) || norm(window.__cupcatTone) || parentTone();
  const savedTone = () => {
    if (inShell()) return '';
    try { return norm(localStorage.getItem(KEY)); } catch { return ''; }
  };
  let told = '';   // 打开以后换过的：网址里的 ?tone= 是打开那一刻的，换过就不再听它的
  const pick = () => told || paramTone() || hostTone() || savedTone() || (mq?.matches ? 'dark' : 'light');
  let cur = '';
  function apply(next) {
    const t = norm(next) || pick();
    const root = document.documentElement;
    if (root) {
      root.dataset.mode = t;
      root.style.colorScheme = t;
    }
    if (t !== cur) {
      cur = t;
      dispatchEvent(new CustomEvent('catboxtone', { detail: t }));
    }
  }
  window.catboxTone = t => { told = norm(t) || told; apply(t); };
  window.catboxGetTone = () => cur;
  window.catboxSetTone = t => {
    const v = norm(t);
    if (!v) return;
    told = v;
    try { localStorage.setItem(KEY, v); } catch { /* 存不了就只管这一次 */ }
    apply(v);
  };
  addEventListener('message', e => {
    if (e.data?.catbox === 'tone') {
      const t = norm(e.data.tone);
      if (t) window.__catboxTone = told = t;
      else { told = ''; delete window.__catboxTone; }
      apply(t || pick());
    }
  });
  addEventListener('storage', e => { if (!inShell() && e.key === KEY && norm(e.newValue)) apply(told = e.newValue); });
  mq?.addEventListener?.('change', () => { if (!told && !norm(window.__catboxTone) && !paramTone()) apply(pick()); });
  try {
    new BroadcastChannel('catbox-theme').onmessage = () => setTimeout(() => {
      const p = parentTone();
      if (p) { window.__catboxTone = told = p; apply(p); }
      else apply(pick());
    }, 80);
  } catch { /* 忽略 */ }
  apply(pick());
})();
// 页面的脚本或样式没取到（服务正重启、网断了一下）：等那个文件又取得到了再重载，最多自动重载 3 次，还不行写「没连上」给「重试」，不一直转圈或空白。
// 文件本来就没有的（4xx）不管；平台自己的页有 shell-heal.js，不走这里。页面可能什么都没载上，样子和中英文都自己带着
(() => {
  if (window.catboxHeal || !/^https?:$/.test(location.protocol)) return;
  const MAX = 3, WAIT_MS = 20000;
  const lost = new Set();   // 没取到的文件
  let busy = false, loaded = false;
  // 重载过几次记在这一框自己的 history.state 里：同一种页同时开着几个，各数各的
  const count = n => { try { if (n == null) return Number(history.state?.healed) || 0; history.replaceState({ ...history.state, healed: n }, ''); return n; } catch { return n == null ? MAX : 0; } };
  const pause = ms => new Promise(r => setTimeout(r, ms));
  // 'up' 取得到了；'none' 本来就没有；'down' 还连不上（经平台转发时，服务没起来回的是 5xx 或一张说明页）
  const ask = url => fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(4000) }).then(r => (r.status >= 400 && r.status < 500 ? 'none' : r.ok && !/html/i.test(r.headers.get('content-type') || '') ? 'up' : 'down'), () => 'down');
  // 没取到的挨个等到有答复；本来就没有的划掉（等的时候又多出来的也轮得到）
  async function wait(ms = WAIT_MS) {
    const end = Date.now() + ms;
    for (const url of lost) for (;; await pause(500)) {
      const got = await ask(url);
      if (got === 'none') lost.delete(url);
      if (got !== 'down') break;
      if (Date.now() >= end) return 'down';
    }
    return lost.size ? 'up' : 'none';
  }
  const english = () => { let l = new URLSearchParams(location.search).get('lang'); try { l ||= localStorage.getItem('catbox.lang'); } catch { /* 读不到就看浏览器的 */ } return !/^zh/i.test(l || navigator.language || ''); };
  function say(trying = false) {
    const en = english(), box = document.createElement('div'), text = document.createElement('span'), again = document.createElement('button');
    box.className = 'page-fail'; box.setAttribute('role', 'alert'); box.translate = false;
    box.style.cssText = 'display:flex;align-items:center;justify-content:center;gap:12px;padding:48px 16px;font:14px system-ui,sans-serif';
    text.textContent = en ? 'Not connected' : '没连上';
    again.type = 'button'; again.disabled = trying; again.textContent = trying ? (en ? 'Connecting…' : '正在连…') : (en ? 'Retry' : '重试');
    again.style.cssText = `padding:7px 14px;border:1px solid currentColor;border-radius:9px;background:none;color:inherit;font:inherit;white-space:nowrap;cursor:pointer;opacity:${trying ? 0.55 : 1}`;
    again.onclick = retry;
    box.append(text, again); document.body.replaceChildren(box);
  }
  async function retry() { say(true); if (await wait() !== 'down') { count(0); location.reload(); } else say(); }
  async function heal() {
    const n = count(), got = await wait(n >= MAX ? 0 : WAIT_MS);
    if (got === 'none') { busy = false; if (loaded) count(0); return; }
    if (got === 'up' && n < MAX && count(n + 1)) { location.reload(); return; }
    if (document.body) say(); else addEventListener('DOMContentLoaded', () => say(), { once: true });
  }
  // 只管页面载完（DOMContentLoaded）以前、自己这边的文件；之后动态加的由页面自己处理
  const broke = e => {
    const el = e.target, url = el?.tagName === 'SCRIPT' ? el.src : el?.tagName === 'LINK' && el.relList.contains('stylesheet') ? el.href : '';
    if (!url || new URL(url, location.href).origin !== location.origin) return;
    lost.add(url);
    if (!busy) { busy = true; void heal(); }
  };
  addEventListener('error', broke, true);
  addEventListener('DOMContentLoaded', () => { loaded = true; removeEventListener('error', broke, true); if (!busy && count()) count(0); }, { once: true });
  // 外壳说又连上了（web/shell.js 的 broadcastNet）：写着「没连上」的自己再来，不用人点
  addEventListener('message', e => { if (e.source === window.parent && e.data?.catbox === 'offline' && !e.data.on && document.querySelector('.page-fail button:enabled')) void retry(); });
})();
