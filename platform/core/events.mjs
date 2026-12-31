// 轻量数据事件总线（SSE）：数据类变动（待办、测试、提交、服务、设备、定时、技能）原地热更新，不做轮询。
// 文件监听钩子仅在至少有 1 个前端连接时按需启动，无连接自动关闭，零常驻开销。
// 防风暴：同一种事件 1 秒内超过 STORM 次（多半是「页面收到事件又来取数据，取数据又发事件」这种循环），
// 后面的合成每秒一次（最后那份数据照送），并记一条日志（每种一分钟最多一条），界面不被冲垮、也看得出是谁。
export const STORM = 10;

// later：排「一秒后送合成的那份」用的定时（测试换成手动触发，不真等一秒）
export function createEvents({ onStorm = (topic, n) => console.error(`事件风暴：「${topic}」1 秒发了 ${n} 次以上，已合成每秒一次；多半是只读接口也在发事件`), now = Date.now, later = (fn, ms) => setTimeout(fn, ms) } = {}) {
  const clients = new Set();
  const drops = new WeakMap();
  const rate = new Map();
  const watchers = [];
  let active = false;

  function startWatchers() {
    if (active) return;
    active = true;
    for (const w of watchers) { try { void w.start?.(); } catch { /* 忽略 */ } }
  }

  function stopWatchers() {
    if (!active || clients.size) return;
    active = false;
    for (const w of watchers) { try { void w.stop?.(); } catch { /* 忽略 */ } }
  }

  function addWatcher(start, stop) {
    watchers.push({ start, stop });
    if (active) { try { void start?.(); } catch { /* 忽略 */ } }
  }

  function emit(topic, data = {}) {
    if (!clients.size) return;
    const t = now(), r = rate.get(topic) || { times: [], held: null, timer: null, warned: 0 };
    rate.set(topic, r);
    r.times = r.times.filter(x => t - x < 1000);
    r.times.push(t);
    if (r.times.length > STORM || r.timer) {
      r.held = data;
      if (t - r.warned > 60000) { r.warned = t; try { onStorm(topic, r.times.length); } catch { /* 记不下不管 */ } }
      if (!r.timer) r.timer = later(() => { r.timer = null; const d = r.held; r.held = null; if (d) send(topic, d); }, 1000);
      r.timer.unref?.();
      return;
    }
    send(topic, data);
  }
  function send(topic, data) {
    if (!clients.size) return;
    const payload = `event: ${topic}\ndata: ${JSON.stringify({ at: Date.now(), ...data })}\n\n`;
    for (const res of clients) {
      try { res.write(payload); } catch { (drops.get(res) || (() => clients.delete(res)))(); }
    }
    if (!clients.size) stopWatchers();
  }

  function handle({ req, res, url, remote = false }) {
    if (req.method !== 'GET' || !res) return false;
    if (url.pathname !== '/api/events') return false;
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-store', Connection: 'keep-alive' });
    res.write(': ok\n\n');
    // 本机的桌面外壳（UA 带 CatboxApp、走本机那个口，不是配对设备经 4502 进来的）：「重启猫窝」只发给它
    res.catboxApp = !remote && /CatboxApp/.test(String(req.headers?.['user-agent'] || ''));
    clients.add(res);
    startWatchers();
    // 定期写轻量心跳：手机切网或息屏后半开 TCP 连接收不到 FIN/RST，心跳写入失败立刻回收，避免连接数越积越多
    const drop = () => {
      clearInterval(beat);
      if (clients.delete(res)) stopWatchers();
    };
    drops.set(res, drop);
    const beat = setInterval(() => {
      if (res.destroyed || res.writableEnded) { drop(); return; }
      try { res.write(': ping\n\n'); } catch { try { res.destroy(); } catch {} drop(); }
    }, 25000);
    beat.unref?.();
    req.on?.('close', drop);
    res.on?.('close', drop);
    res.on?.('error', drop);
    return true;
  }

  // 只发给本机的桌面外壳，回发给了几个（0 就是电脑上的 App 没开着）
  function emitApp(topic, data = {}) {
    const payload = `event: ${topic}\ndata: ${JSON.stringify({ at: Date.now(), ...data })}\n\n`;
    let n = 0;
    for (const res of clients) if (res.catboxApp) { try { res.write(payload); n++; } catch { (drops.get(res) || (() => clients.delete(res)))(); } }
    if (!clients.size) stopWatchers();
    return n;
  }

  return { emit, emitApp, addWatcher, handle, clientCount: () => clients.size };
}
