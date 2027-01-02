// 猫窝操控电脑屏幕时的屏幕角标 Overlay：
// 当任意对话或脚本持有独享资源锁 screen（GET /api/locks）时，在主屏右上角显示一个不抢焦点、鼠标穿透、始终置顶的提示胶囊：
// 「请勿操作键鼠 · 猫窝正在操控 …」，提醒用户不要误碰鼠标键盘；锁释放后立刻自动收起。

import { overlayOptions, raiseOverlay } from './os-shell.mjs';

const OVERLAY_W = 344;
const OVERLAY_H = 68;
const MARGIN = 16;

const esc = s => String(s || '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function pickScreenHolder(locksPayload) {
  const list = Array.isArray(locksPayload?.locks) ? locksPayload.locks : [];
  const hit = list.find(x => x && x.name === 'screen' && x.holder);
  if (!hit) return null;
  const h = hit.holder;
  return {
    chat: String(h.chat || '').trim(),
    what: String(h.what || '').trim(),
    since: Number(h.since || 0),
  };
}

export function overlayBounds(workArea, { width = OVERLAY_W, height = OVERLAY_H, margin = MARGIN } = {}) {
  const wa = workArea || { x: 0, y: 0, width: 1440, height: 900 };
  const w = Math.min(width, Math.max(220, wa.width - margin * 2));
  const h = Math.min(height, Math.max(48, wa.height - margin * 2));
  const x = Math.round(wa.x + wa.width - w - margin);
  const y = Math.round(wa.y + margin);
  return { x, y, width: Math.round(w), height: Math.round(h) };
}

export function overlayCopy(holder, { chatName = '', lang = 'zh' } = {}) {
  const who = String(chatName || holder?.chat || '').trim();
  const what = String(holder?.what || '').trim();
  if (lang === 'en') {
    const title = 'Hands off — CatBox in control';
    const parts = [who ? `CatBox (${who})` : 'CatBox', what || 'controlling the screen'].filter(Boolean);
    return { title, detail: parts.join(' · ') };
  }
  const title = '请勿操作键鼠';
  const lead = who ? `猫窝（${who}）正在操控屏幕` : '猫窝正在操控屏幕';
  const detail = what ? `${lead} · ${what}` : lead;
  return { title, detail };
}

export function overlayHtml(holder, { chatName = '', lang = 'zh' } = {}) {
  const { title, detail } = overlayCopy(holder, { chatName, lang });
  return `<!doctype html>
<html lang="${lang === 'en' ? 'en' : 'zh-CN'}">
<head>
<meta charset="utf-8">
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body { width: 100%; height: 100%; overflow: hidden; background: transparent; user-select: none; -webkit-user-select: none; font: 13px/1.35 -apple-system, BlinkMacSystemFont, "PingFang SC", "Segoe UI", sans-serif; -webkit-font-smoothing: antialiased; }
  .pill {
    width: 100%; height: 100%;
    display: flex; align-items: center; gap: 12px;
    padding: 10px 15px;
    border-radius: 14px;
    background: rgba(22, 23, 28, 0.90);
    border: 1px solid rgba(245, 185, 46, 0.55);
    box-shadow: 0 8px 24px rgba(0, 0, 0, 0.36);
    color: #f4f5f8;
  }
  .dot {
    flex: none; width: 10px; height: 10px; border-radius: 50%;
    background: #f5b92e;
    box-shadow: 0 0 0 3px rgba(245, 185, 46, 0.22);
    animation: pulse 1.6s ease-in-out infinite;
  }
  @keyframes pulse {
    0%, 100% { opacity: 1; transform: scale(1); }
    50% { opacity: 0.48; transform: scale(0.86); }
  }
  @media (prefers-reduced-motion: reduce) {
    .dot { animation: none; }
  }
  .txt { min-width: 0; flex: 1; display: flex; flex-direction: column; gap: 2px; }
  .title { font-size: 13.5px; font-weight: 700; color: #ffd36a; letter-spacing: 0.01em; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .detail { font-size: 12px; color: rgba(236, 238, 243, 0.86); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
</style>
</head>
<body>
  <div class="pill" role="status" aria-live="polite">
    <span class="dot" aria-hidden="true"></span>
    <div class="txt">
      <div class="title">${esc(title)}</div>
      <div class="detail">${esc(detail)}</div>
    </div>
  </div>
</body>
</html>`;
}

export function startScreenOverlay({ home, BrowserWindow, screen, headless = false, isRemote = () => false, log = () => {} }) {
  let win = null;
  let stopped = false;
  let broken = false;
  let sseAbort = null;
  let pollTimer = null;
  let reconnectTimer = null;
  let syncTimer = null;
  let lastSig = '';
  let nameMap = new Map();
  let lang = 'zh';
  let metaAt = 0;

  const reposition = () => {
    if (!win || win.isDestroyed()) return;
    try {
      const b = overlayBounds(screen.getPrimaryDisplay().workArea);
      win.setBounds(b, false);
    } catch { /* ignore */ }
  };

  const hide = () => {
    lastSig = '';
    if (win && !win.isDestroyed()) {
      try { win.hide(); } catch { /* ignore */ }
    }
  };

  // 还是被系统拉大了：宁可不提示，也不能盖住整个屏幕。收掉并停用到下次打开猫窝，不反复开了又黑
  const dropStretched = () => {
    if (!win || win.isDestroyed()) return false;
    const { width, height } = win.getBounds();
    if (!win.isFullScreen() && width <= OVERLAY_W * 1.5 && height <= OVERLAY_H * 1.5) return false;
    broken = true;
    log('屏幕提示浮窗被系统拉大，已收掉', new Error(`${width}x${height}`));
    const w = win; win = null; lastSig = '';
    try { w.destroy(); } catch { /* ignore */ }
    return true;
  };

  const ensureWin = () => {
    if (win && !win.isDestroyed()) return win;
    const b = overlayBounds(screen.getPrimaryDisplay().workArea);
    win = new BrowserWindow({
      ...b,
      ...overlayOptions(),
      frame: false,
      transparent: true,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,   // 默认是可全屏的：猫窝主窗口在全屏时，macOS 会把它也拉成整屏，屏幕和截屏全黑
      maxWidth: OVERLAY_W,
      maxHeight: OVERLAY_H,
      closable: false,
      focusable: false,
      skipTaskbar: true,
      hasShadow: false,
      alwaysOnTop: true,
      show: false,
      webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
    });
    try { win.setIgnoreMouseEvents(true, { forward: true }); } catch { /* ignore */ }
    raiseOverlay(win);
    win.on('closed', () => { win = null; lastSig = ''; });
    for (const e of ['resize', 'enter-full-screen']) win.on(e, dropStretched);
    return win;
  };

  async function refreshMeta(force = false) {
    if (!force && Date.now() - metaAt < 30e3) return;
    metaAt = Date.now();
    const [tree, theme] = await Promise.all([
      fetch(`${home}api/tree`, { signal: AbortSignal.timeout(2500) }).then(r => (r.ok ? r.json() : null)).catch(() => null),
      fetch(`${home}api/theme`, { signal: AbortSignal.timeout(2500) }).then(r => (r.ok ? r.json() : null)).catch(() => null),
    ]);
    if (Array.isArray(tree?.nodes)) nameMap = new Map(tree.nodes.map(n => [n.id, n.name]));
    if (theme?.lang === 'en' || theme?.lang === 'zh') lang = theme.lang;
  }

  // 轮询和事件会挤在一起：排队跑，不然放锁后旧的那次回得晚又把浮窗亮出来
  let syncing = null, syncAgain = false;
  function sync() {
    if (syncing) { syncAgain = true; return syncing; }
    syncing = (async () => { try { do { syncAgain = false; await syncOnce(); } while (syncAgain); } finally { syncing = null; } })();
    return syncing;
  }
  async function syncOnce() {
    if (stopped || broken || headless || isRemote()) { hide(); return; }
    const data = await fetch(`${home}api/locks`, { signal: AbortSignal.timeout(2500) }).then(r => (r.ok ? r.json() : null)).catch(() => null);
    const holder = pickScreenHolder(data);
    if (!holder) { hide(); return; }
    await refreshMeta(!!(holder.chat && !nameMap.has(holder.chat)));
    if (stopped || broken) return;   // 正在退出或已被系统拉大停用：别再新开窗口
    const chatName = nameMap.get(holder.chat) || '';
    const sig = `${lang}|${holder.chat}|${chatName}|${holder.what}`;
    const w = ensureWin();
    reposition();
    if (sig !== lastSig) {
      lastSig = sig;
      const html = overlayHtml(holder, { chatName, lang });
      await w.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`).catch(err => log('屏幕提示浮窗加载失败', err));
    }
    if (!stopped && !broken && !w.isDestroyed() && !w.isVisible()) {
      try { w.showInactive(); } catch { w.show(); }
    }
    dropStretched();
  }

  const syncSoon = () => {
    if (stopped || syncTimer) return;
    syncTimer = setTimeout(() => { syncTimer = null; void sync(); }, 100);
    syncTimer.unref?.();
  };

  async function listenSse() {
    if (stopped || headless) return;
    sseAbort?.abort();
    const ac = new AbortController();
    sseAbort = ac;
    try {
      const res = await fetch(`${home}api/events`, { signal: ac.signal });
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
      let buf = '';
      for await (const chunk of res.body) {
        if (stopped) break;
        buf += Buffer.from(chunk).toString('utf8');
        let idx;
        while ((idx = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, idx);
          buf = buf.slice(idx + 2);
          if (/^event:\s*(?:tree|theme)\b/m.test(block)) { metaAt = 0; syncSoon(); }
          else if (/^event:\s*procs\b/m.test(block)) syncSoon();
        }
      }
    } catch { /* 服务重启或断开时稍后重连 */ }
    if (!stopped) {
      reconnectTimer = setTimeout(() => { reconnectTimer = null; void listenSse(); }, 3000);
      reconnectTimer.unref?.();
    }
  }

  if (!headless) {
    try { screen.on('display-metrics-changed', reposition); } catch { /* ignore */ }
    void sync();
    void listenSse();
    pollTimer = setInterval(() => void sync(), 3000);
    pollTimer.unref?.();
  }

  return {
    sync,
    stop() {
      stopped = true;
      sseAbort?.abort();
      if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
      if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
      if (syncTimer) { clearTimeout(syncTimer); syncTimer = null; }
      try { screen.removeListener('display-metrics-changed', reposition); } catch { /* ignore */ }
      if (win && !win.isDestroyed()) { try { win.destroy(); } catch { /* ignore */ } }
      win = null;
    },
  };
}
