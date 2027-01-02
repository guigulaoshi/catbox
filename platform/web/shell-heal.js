// 外壳的页面（shell.html）和脚本（shell.js）差了一版、对不上时自己救一次：脚本跑到一半停了（缺了要用的元素、引的文件没取到），
// 就把这台设备上存着的外壳整套换成电脑上现在的，再重载；救过一次还不行就说明白、给个重试，不一直转圈、也不来回重载。
// 页面里排在 shell.js 前面载，shell.js 也引它：两边谁旧了都有它在。不引别的文件，不用页面里的元素。
// 平台自己的页（tabs/<页>/index.html）也用这一份：发页面时整段写进 <head>（core/files.mjs 的 healed），服务重启那一下连它自己都取不到的也救得回。
// 页面的脚本或样式没取到：等电脑答得上了再重载，最多自动重载 3 次，还不行写「没连上」给「重试」；外壳说又连上了就自己再来，不用人点
(() => {
  if (window.catboxHeal) return;
  const KEY = 'catbox.healed', t = s => window.catboxT?.(s) || s;
  const PAGE = /^\/raw\/catbox\/tabs\/([\w-]+)\//.exec(location.pathname)?.[1] || '', MAX = 3, WAIT_MS = 20000;
  let busy = false;
  // 存着的外壳（首页和根上的脚本、样式）一样不少都取到了才换：取到一半就换，又成了两版混着
  async function refill() {
    if (!window.caches) return;
    const cache = await caches.open('catbox-offline-v1'), keys = (await cache.keys()).filter(k => { const p = new URL(k.url).pathname; return /^\/(?:[\w-]+\.(?:js|css))?$/.test(p) || (PAGE && /^\/raw\/catbox\/(?:web|tabs)\/.+\.(?:js|css)$/.test(p)); });
    const got = await Promise.all(keys.map(k => fetch(`${new URL(k.url).pathname}?probe=1`, { cache: 'no-store', signal: AbortSignal.timeout(15000) })));
    if (got.some(r => !r.ok || r.headers.get('X-Catbox-Missing'))) throw new Error('partial');
    await Promise.all(keys.map((k, i) => cache.put(k, got[i])));
  }
  const onBody = fn => (document.body ? fn() : addEventListener('DOMContentLoaded', () => fn(), { once: true }));
  function say() {
    const put = () => {
      const box = document.getElementById('tree') || document.body;
      if (!box) return;
      const tip = document.createElement('div'), text = document.createElement('span'), again = document.createElement('button');
      tip.className = 'treefail'; tip.setAttribute('role', 'alert'); text.textContent = t('猫窝没打开全'); again.type = 'button'; again.textContent = t('重试');
      again.onclick = () => { try { sessionStorage.removeItem(KEY); } catch { /* 存不了就只重载 */ } location.reload(); };
      tip.append(text, again); box.replaceChildren(tip);
    };
    if (document.getElementById('tree') || document.body) put(); else onBody(put);
  }
  // 重载过几次记在这一框自己的 history.state 里：同一种页同时开着几个，各数各的
  const count = n => { try { if (n == null) return Number(history.state?.healed) || 0; history.replaceState({ ...history.state, healed: n }, ''); return n; } catch { return n == null ? MAX : 0; } };
  const pause = ms => new Promise(r => setTimeout(r, ms));
  async function up() {
    for (const end = Date.now() + WAIT_MS; Date.now() < end; await pause(500)) if (await fetch('/api/ping?probe=1', { cache: 'no-store', signal: AbortSignal.timeout(4000) }).then(r => r.ok, () => false)) return true;
    return false;
  }
  // 样式可能也没取到、翻译脚本也可能没起来：样子和英文都自己带着
  function sayPage(wait = false) {
    const en = /^en/i.test(new URLSearchParams(location.search).get('lang') || document.documentElement.lang), say = (zh, other) => (window.catboxT ? t(zh) : en ? other : zh);
    const box = document.createElement('div'), text = document.createElement('span'), again = document.createElement('button');
    box.className = 'page-fail'; box.setAttribute('role', 'alert'); box.translate = false;
    box.style.cssText = 'display:flex;align-items:center;justify-content:center;gap:12px;padding:48px 16px;font-size:14px';
    text.textContent = say('没连上', 'Not connected');
    again.type = 'button'; again.disabled = wait; again.textContent = wait ? say('正在连…', 'Connecting…') : say('重试', 'Retry');
    again.style.cssText = `padding:7px 14px;border:1px solid currentColor;border-radius:9px;background:none;color:inherit;font:inherit;white-space:nowrap;cursor:pointer;opacity:${wait ? 0.55 : 1}`;
    again.onclick = async () => { sayPage(true); if (await up()) { count(0); await refill().catch(() => {}); location.reload(); } else sayPage(); };
    box.append(text, again); onBody(() => document.body.replaceChildren(box));
  }
  async function healPage() {
    const n = count();
    if (n >= MAX || !await up()) { sayPage(); return; }
    await refill().catch(() => {});   // 换不全也重载：页面自己会再去问电脑要
    if (count(n + 1)) location.reload(); else sayPage();
  }
  // 外壳报的断和连（web/shell.js 的 broadcastNet）：写着「没连上」的、断的时候还没载完卡在半路的，连上了重新算次数再载一回
  // 载没载完看 DOMContentLoaded 来没来：字都读完、只差脚本时 readyState 已经不是 loading 了
  let cutOff = false, loaded = false;
  if (PAGE) addEventListener('message', e => {
    if (e.source !== window.parent || e.data?.catbox !== 'offline') return;
    if (e.data.on) { cutOff = !loaded; return; }
    const stuck = cutOff && !loaded;
    cutOff = false;
    if (!stuck && !document.querySelector('.page-fail')) return;
    busy = hurt = true; count(0); void healPage();
  });
  let hurt = false;
  window.catboxHeal = async () => {
    if (busy) return;
    busy = hurt = true;
    if (PAGE) { void healPage(); return; }
    try {
      if (sessionStorage.getItem(KEY)) { say(); return; }
      sessionStorage.setItem(KEY, '1');   // 记不下来就不自动重载，免得来回转
      await refill();
      location.reload();
    } catch { say(); }
  };
  window.catboxHealed = () => { try { sessionStorage.removeItem(KEY); } catch { /* 本来就没记 */ } };
  // 页面载完（DOMContentLoaded）以前出的错：脚本自己跑的时候错了、引的脚本、样式没取到。载完以后的错照常只记日志
  const broke = e => { if (e.target === window ? new URL(e.filename || location.href, location.href).origin === location.origin : e.target?.tagName === 'SCRIPT' || (PAGE && e.target?.tagName === 'LINK' && e.target.relList.contains('stylesheet'))) void window.catboxHeal(); };
  addEventListener('error', broke, true);
  addEventListener('DOMContentLoaded', () => { loaded = true; removeEventListener('error', broke, true); if (PAGE && !hurt && count()) count(0); }, { once: true });
})();
