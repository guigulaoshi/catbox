// 轻量数据事件总线（SSE）：数据类变动（待办、测试、提交、服务、设备、定时、技能）原地热更新，不做轮询。
// 同时支持多路复用对话流（POST /api/events/sub）：外壳独占全站唯一 1 条 /api/events 长连接，切对话时由主服务内部切换上游对话流并复用同一条 SSE 推送，彻底避免浏览器多开连接占满连接槽。
// 文件监听钩子仅在至少有 1 个前端连接时按需启动，无连接自动关闭，零常驻开销。
// 防风暴：同一种事件 1 秒内超过 STORM 次（多半是「页面收到事件又来取数据，取数据又发事件」这种循环），
// 后面的合成每秒一次（最后那份数据照送），并记一条日志（每种一分钟最多一条），界面不被冲垮、也看得出是谁。
import http from 'node:http';
import { randomBytes } from 'node:crypto';
export const STORM = 10;
// 对方收得慢（或者半断了不收）：攒到这么多就断开让它重连，不在内存里一直攒
const BACKLOG = 16 << 20;

// later：排「一秒后送合成的那份」用的定时（测试换成手动触发，不真等一秒）
export function createEvents({ onStorm = (topic, n) => console.error(`事件风暴：「${topic}」1 秒发了 ${n} 次以上，已合成每秒一次；多半是只读接口也在发事件`), now = Date.now, later = (fn, ms) => setTimeout(fn, ms), termInfo = null, backlog = BACKLOG, beatMs = 25000 } = {}) {
  const clients = new Set();
  const byCid = new Map();
  const drops = new WeakMap();
  const rate = new Map();
  const watchers = [];
  let active = false;
  let getTermInfo = termInfo;

  function setTermInfo(fn) { getTermInfo = fn; }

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
    for (const res of [...clients]) writeOne(res, payload);
    if (!clients.size) stopWatchers();
  }

  function writeOne(res, text) {
    const drop = drops.get(res) || (() => clients.delete(res));
    if (res.destroyed || res.writableEnded) { drop(); return false; }
    try { res.write(text); } catch { drop(); return false; }
    if ((res.stream?.writableLength ?? res.writableLength ?? 0) > backlog) { drop(); res.destroy(); return false; }
    return true;
  }

  function closeSub(entry, key) {
    const old = entry.subs.get(key);
    if (!old) return;
    entry.subs.delete(key);
    old.closed = true;
    try { old.up?.destroy(); } catch { /* 忽略 */ }
  }

  const validTerm = t => Number.isInteger(Number(t?.port)) && Number(t.port) >= 1024 && Number(t.port) <= 65535 && !!t?.token;

  async function subscribeChat(entry, key, chat, last, t) {
    closeSub(entry, key);
    if (!chat) return;
    const sub = { chat, up: null, closed: false };
    entry.subs.set(key, sub);
    if (!validTerm(t)) {
      writeOne(entry.res, `event: chat-err\ndata: ${JSON.stringify({ id: chat, status: 503 })}\n\n`);
      return;
    }
    const q = `?id=${encodeURIComponent(chat)}&last=${Math.max(0, Math.floor(Number(last) || 40))}`;
    const up = http.request({
      host: '127.0.0.1',
      port: t.port,
      path: `/api/agent/stream${q}`,
      method: 'GET',
      headers: { Authorization: `Bearer ${t.token}`, Accept: 'text/event-stream' },
    }, r => {
      if (sub.closed || entry.subs.get(key) !== sub) { r.destroy(); return; }
      if (r.statusCode !== 200) {
        r.resume();
        entry.subs.delete(key);
        sub.closed = true;
        writeOne(entry.res, `event: chat-err\ndata: ${JSON.stringify({ id: chat, status: r.statusCode || 502 })}\n\n`);
        return;
      }
      r.setEncoding('utf8');
      let buf = '';
      r.on('data', chunk => {
        if (sub.closed || entry.subs.get(key) !== sub) return;
        buf += chunk;
        for (let sep = buf.indexOf('\n\n'); sep >= 0; sep = buf.indexOf('\n\n')) {
          const frame = buf.slice(0, sep);
          buf = buf.slice(sep + 2);
          for (const line of frame.split('\n')) {
            if (!line.startsWith('data: ')) continue;
            const raw = line.slice(6);
            if (!writeOne(entry.res, `event: chat\ndata: {"id":${JSON.stringify(chat)},"msg":${raw}}\n\n`)) {
              closeSub(entry, key);
              return;
            }
          }
        }
      });
      const onEnd = () => {
        if (sub.closed || entry.subs.get(key) !== sub) return;
        entry.subs.delete(key);
        sub.closed = true;
        writeOne(entry.res, `event: chat-err\ndata: ${JSON.stringify({ id: chat, status: 0 })}\n\n`);
      };
      r.on('end', onEnd);
      r.on('close', onEnd);
      r.on('error', onEnd);
    });
    sub.up = up;
    up.on('error', () => {
      if (sub.closed || entry.subs.get(key) !== sub) return;
      entry.subs.delete(key);
      sub.closed = true;
      writeOne(entry.res, `event: chat-err\ndata: ${JSON.stringify({ id: chat, status: 502 })}\n\n`);
    });
    up.end();
  }

  async function handleSub(body, reply) {
    const j = await body();
    const cid = String(j.cid || '');
    const key = String(j.key || 'default').slice(0, 64);
    const chat = String(j.chat || '');
    const last = Number(j.last) || 40;
    const entry = byCid.get(cid);
    if (!entry) { reply(404, { error: '连接已失效' }); return true; }
    // 一个窗口的订、退可能乱着到：按外壳编的号（seq）认，比手上旧的不理；等口令的工夫里又来了新的、连接断了，这一次就作废
    const was = entry.turns.get(key) || { seq: 0, n: 0 }, seq = Number(j.seq) || 0;
    if (seq && seq <= was.seq) { reply(200, { ok: true, stale: true }); return true; }
    const turn = { seq: seq || was.seq, n: was.n + 1 };
    entry.turns.set(key, turn);
    if (!chat) { closeSub(entry, key); reply(200, { ok: true }); return true; }
    const t = getTermInfo ? await getTermInfo().catch(() => null) : null;
    if (byCid.get(cid) !== entry || entry.turns.get(key) !== turn) { reply(200, { ok: true, stale: true }); return true; }
    if (!validTerm(t)) { reply(200, { ok: false, fallback: true }); return true; }
    void subscribeChat(entry, key, chat, last, t);
    reply(200, { ok: true });
    return true;
  }

  function handle({ req, res, url, body, send: reply, remote = false }) {
    if (req.method === 'POST' && url.pathname === '/api/events/sub') return handleSub(body, reply);
    if (req.method !== 'GET' || !res) return false;
    if (url.pathname !== '/api/events') return false;
    if (res.destroyed) return true;   // 认设备的工夫里对方走了
    const cid = randomBytes(8).toString('hex');
    const mux = url.searchParams.get('mux') === '1' || /text\/event-stream/i.test(String(req.headers?.accept || ''));
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-store', Connection: 'keep-alive' });
    res.write(': ok\n\n');
    // 本机的桌面外壳（UA 带 CatboxApp、走本机那个口，不是配对设备经 4502 进来的）：「重启猫窝」只发给它
    res.catboxApp = !remote && /CatboxApp/.test(String(req.headers?.['user-agent'] || ''));
    const entry = { cid, res, subs: new Map(), turns: new Map() };
    byCid.set(cid, entry);
    clients.add(res);
    startWatchers();
    if (mux) {
      const sendHello = termOk => {
        if (byCid.get(cid) !== entry) return;
        writeOne(res, `event: hello\ndata: ${JSON.stringify({ cid, mux: termOk })}\n\n`);
      };
      if (getTermInfo) void getTermInfo().then(validTerm, () => false).then(sendHello);
      else sendHello(false);
    }
    // 定期写心跳：页面久等不到就知道这条半断了、自己重开（web/shell.js 的 esDead）；这头写不出去就回收
    const drop = () => {
      clearInterval(beat);
      byCid.delete(cid);
      for (const k of [...entry.subs.keys()]) closeSub(entry, k);
      if (clients.delete(res)) stopWatchers();
    };
    drops.set(res, drop);
    const beat = setInterval(() => {
      writeOne(res, 'event: beat\ndata: {}\n\n');
    }, beatMs);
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

  return { emit, emitApp, addWatcher, handle, setTermInfo, clientCount: () => clients.size };
}
