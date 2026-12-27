// 「连不上这台电脑」页背后的自动重试：定时退避探一下对方端口，通了才重新载入（不通就留在原页，不闪）。
// 回到前台、电脑睡醒、网络恢复时马上探一次；证书没通过的不自动重试（否则反复弹确认框）。
import net from 'node:net';

export const DELAYS = [3000, 5000, 10000, 20000, 30000, 60000];

// 浏览器错误码归成几类，页面照类别说人话；错误码本身只进日志
export function failKind(code) {
  const s = String(code || '');
  if (/CERT|SSL/.test(s)) return 'cert';
  if (/INTERNET_DISCONNECTED|NETWORK_CHANGED/.test(s)) return 'offline';
  if (/CONNECTION_REFUSED/.test(s)) return 'refused';
  return 'away';
}

export function reachable(origin, timeout = 3500) {
  return new Promise(resolve => {
    let s;
    const done = ok => { s?.destroy(); resolve(ok); };
    try {
      const u = new URL(origin);
      s = net.connect({ host: u.hostname.replace(/^\[|\]$/g, ''), port: Number(u.port || (u.protocol === 'https:' ? 443 : 80)) });
    } catch { return done(false); }
    s.setTimeout(timeout, () => done(false));
    s.once('connect', () => done(true));
    s.once('error', () => done(false));
  });
}

export function createAutoRetry({ reload, probe = reachable, setTimer = setTimeout, clearTimer = clearTimeout }) {
  let origin = '', step = 0, timer = null, probing = false, gen = 0;
  const pause = () => { if (timer !== null) clearTimer(timer); timer = null; gen++; };
  // 到点了先把 timer 清掉：上一次探还没回来时 tick 直接返回，那次探完看到没有定时器才会接着排
  const arm = () => { pause(); timer = setTimer(() => { timer = null; return tick(); }, DELAYS[Math.min(step++, DELAYS.length - 1)]); };
  async function tick() {
    if (!origin || probing) return;
    pause();
    const mine = gen;
    probing = true;
    const ok = await probe(origin).catch(() => false);
    probing = false;
    // 这期间换了电脑、手动重试过：作废；还有要连的就照常排下一次
    if (mine !== gen) { if (origin && timer === null) arm(); return; }
    if (ok) await reload(); else arm();
  }
  return {
    // 这台没载出来：接着上次的间隔往后排（换了一台从头数）
    fail(next) { if (next !== origin) step = 0; origin = next; arm(); },
    // 马上探一次，间隔从头数
    wake() { if (!origin) return; step = 0; return tick(); },
    pause,
    stop() { pause(); origin = ''; step = 0; },
  };
}
