// 配过对的设备（自己的手机、平板、别的电脑经 Tailscale 或局域网连进来）：每台一把自己的凭据，权限和本机一样。
// 配对：本机设置里点「配对」拿一个一次性地址（十分钟内有效、用一次就作废），设备打开它就记下凭据（Cookie catbox_dev，一年）。
// 存的是凭据的 sha256，不存凭据本身；移除一台，它的凭据当场失效。
import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { networkInterfaces, hostname } from 'node:os';
import { readJsonStrict, writeJson } from './agent/jsonfile.mjs';

const CODE_MS = 10 * 60e3;
const PW_LOCK_MS = 60e3;
const PW_MAX_MISSES = 5;
const PW_CHARS = '23456789abcdefghjkmnpqrstuvwxyz';
const sha = t => createHash('sha256').update(t).digest();
const normPw = s => String(s || '').normalize('NFKC').trim().toLowerCase().replace(/[\s-]+/g, '');
const genPassword = () => {
  let out = '';
  for (let i = 0; i < 12; i++) out += PW_CHARS[randomInt(0, PW_CHARS.length)];
  return `${out.slice(0, 4)}-${out.slice(4, 8)}-${out.slice(8, 12)}`;
};

// 设备叫什么：从浏览器标识里认系统和浏览器；安卓报了机型的直接用机型（猫窝安卓 App 里只写机型，浏览器里再带上浏览器名）
export function deviceName(ua = '') {
  const model = /Android [\d.]+; (?:[a-z]{2}[-_][A-Za-z]{2}; )?([^;)]+?)(?: Build\/[^;)]*)?[;)]/.exec(ua)?.[1]?.trim() || '';
  const known = model && model !== 'K' && !/^(Linux|wv|Mobile|U)$/i.test(model);
  const os = /iPad/.test(ua) ? 'iPad' : /iPhone/.test(ua) ? 'iPhone' : /Android/.test(ua) ? (known ? model : '安卓') : /Macintosh/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : '设备';
  if (known && /; wv\)/.test(ua)) return os;
  const br = /Edg\//.test(ua) ? 'Edge' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : '';
  return br ? `${os} ${br}` : os;
}
// 指纹里「名字|浏览器标识」，比对和起名只看浏览器标识那段（名字的认法改了也认得出是同一台）
const uaOf = fp => String(fp || '').slice(String(fp || '').indexOf('|') + 1);

// 这台电脑能被连到的地址：Tailscale 的（100.64.0.0/10）排前面，再是局域网的，最后 主机名.local
export function reachHosts(nets = networkInterfaces(), host = hostname()) {
  const ips = Object.values(nets).flat().filter(n => n && n.family === 'IPv4' && !n.internal).map(n => n.address);
  const tail = ip => { const [a, b] = ip.split('.').map(Number); return a === 100 && b >= 64 && b < 128; };
  return [...new Set([...ips.filter(tail), ...ips.filter(ip => !tail(ip)), `${host.replace(/\.local$/, '')}.local`])];
}

export function createDevices({ file, now = Date.now, onChange = null, onCode = null }) {
  const codes = new Map();
  let book = null, loading = null, corrupt = false;
  let writeQ = Promise.resolve();
  const inLine = fn => {
    const next = writeQ.catch(() => {}).then(fn);
    writeQ = next.catch(() => {});
    return next;
  };
  const normBook = raw => {
    const obj = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : { devices: [] };
    if (!Array.isArray(obj.devices)) obj.devices = [];
    return obj;
  };
  const load = async ({ strict = false } = {}) => {
    if (book && (!strict || !corrupt)) return book;
    if (!loading) {
      loading = (async () => {
        try {
          const raw = await readJsonStrict(file, { devices: [] }, { check: v => v && typeof v === 'object' && !Array.isArray(v) });
          corrupt = false;
          book = normBook(raw);
          return book;
        } catch (e) {
          if (e?.code === 'ECORRUPT') {
            corrupt = true;
            if (strict) throw e;
            return { devices: [] };
          }
          throw e;
        } finally {
          loading = null;
        }
      })();
    }
    const got = await loading;
    if (strict && corrupt) throw Object.assign(new Error('数据文件损坏，已停止写入以防覆盖'), { code: 'ECORRUPT', status: 500 });
    return got;
  };
  const save = () => {
    if (corrupt || !book) throw Object.assign(new Error('数据文件损坏，已停止写入以防覆盖'), { code: 'ECORRUPT', status: 500 });
    return writeJson(file, book);
  };
  // 一次性的配对码：长的放进配对地址；同时配一个 6 位数字（iPhone 主屏幕 App 里手输，和 Safari 不共用登录状态，拷不了地址）
  const pins = new Map();
  let misses = 0;
  function sweep() {
    for (const [c, until] of codes) if (until < now()) codes.delete(c);
    for (const [p, x] of pins) if (x.until < now() || !codes.has(x.code)) pins.delete(p);
  }
  function newCode() {
    sweep();
    const code = randomBytes(9).toString('hex');
    codes.set(code, now() + CODE_MS);
    let pin;
    do pin = String(randomInt(0, 1e6)).padStart(6, '0'); while (pins.has(pin));
    pins.set(pin, { code, until: now() + CODE_MS });
    onCode?.();
    return code;
  }
  const pinOf = code => [...pins].find(([, x]) => x.code === code)?.[0] || '';
  // 输 6 位数字配对：对上了就当那条配对地址用；连错 10 次把手上的码全作废（要在电脑上重新点）
  async function pairPin(pin, name, opts) {
    sweep();
    const hit = pins.get(String(pin || ''));
    if (!hit) {
      if (++misses >= 10) { codes.clear(); pins.clear(); misses = 0; onCode?.(); }
      return '';
    }
    misses = 0;
    return pair(hit.code, name, opts);
  }
  // 网页版固定访问密码：默认关闭，在本机「设置 › 连接 › 网页版」开启、查看、复制、重置或关闭；
  // 密码连错 5 次锁定 1 分钟防撞库；校验通过后发与配对一致的设备凭据（Cookie），并记入设备列表可随时单独移除。
  let pwMisses = 0, pwLockedUntil = 0;
  async function issueToken(name, { fp = '', oldToken = '' } = {}) {
    return inLine(async () => {
      const token = randomBytes(32).toString('hex');
      const b = await load({ strict: true });
      const label = String(name || '设备').slice(0, 60);
      const oldHash = /^[0-9a-f]{64}$/.test(oldToken || '') ? sha(oldToken).toString('hex') : '';
      const idx = oldHash ? b.devices.findIndex(x => x.hash === oldHash) : -1;
      const rec = { id: idx >= 0 ? b.devices[idx].id : randomBytes(4).toString('hex'), name: label, ...(fp ? { fp } : {}), hash: sha(token).toString('hex'), at: now(), seen: now() };
      if (idx >= 0) b.devices[idx] = rec; else b.devices.push(rec);
      await save();
      onChange?.();
      return token;
    });
  }
  async function webInfo() {
    const b = await load();
    const w = b.web && typeof b.web === 'object' ? b.web : {};
    return { enabled: !!(w.enabled && w.password), password: String(w.password || ''), at: Number(w.at || 0) };
  }
  async function setWeb({ enabled, reset = false, password } = {}) {
    return inLine(async () => {
      const b = await load({ strict: true });
      const prev = b.web && typeof b.web === 'object' ? b.web : {};
      const nextEnabled = typeof enabled === 'boolean' ? enabled : !!prev.enabled;
      let nextPw = String(prev.password || '');
      if (typeof password === 'string') {
        const clean = password.trim();
        if (normPw(clean).length < 6) throw Object.assign(new Error('密码至少 6 位'), { status: 400 });
        nextPw = clean;
      } else if (reset || (nextEnabled && !nextPw)) {
        nextPw = genPassword();
      }
      b.web = { enabled: nextEnabled, password: nextPw, at: now() };
      pwMisses = 0; pwLockedUntil = 0;
      await save();
      onChange?.();
      return { enabled: !!(b.web.enabled && b.web.password), password: String(b.web.password || ''), at: Number(b.web.at || 0) };
    });
  }
  async function pairPassword(input, name, opts) {
    const t = now();
    const locked = () => (pwLockedUntil > t ? { ok: false, locked: true, retryAfter: Math.ceil((pwLockedUntil - t) / 1000) } : null);
    if (locked()) return locked();
    const info = await webInfo();
    // 读设置的工夫里同时来的别的尝试可能已经把次数用完：再看一次，不然一次并发发多少个就能试多少个
    if (locked()) return locked();
    if (!info.enabled || !info.password) return { ok: false };
    const a = sha(normPw(input)), b = sha(normPw(info.password));
    if (!normPw(input) || !timingSafeEqual(a, b)) {
      if (++pwMisses >= PW_MAX_MISSES) { pwLockedUntil = t + PW_LOCK_MS; pwMisses = 0; return { ok: false, locked: true, retryAfter: Math.ceil(PW_LOCK_MS / 1000) }; }
      return { ok: false };
    }
    pwMisses = 0; pwLockedUntil = 0;
    return { ok: true, token: await issueToken(name, opts) };
  }
  // 设备拿配对码来换凭据：对、没过期就给一把新的（回凭据），不然回空。
  // 同一设备重配对（带旧 cookie 或同一浏览器指纹）时原地替换旧记录，不再堆积重复条目。
  async function pair(code, name, opts = {}) {
    const until = codes.get(code);
    if (!until || until < now()) return '';
    codes.delete(code);
    for (const [p, x] of pins) if (x.code === code) pins.delete(p);
    return issueToken(name, opts);
  }
  // 带来的凭据是哪台配过对的设备：回那台（没有就回空）；内存实时记上次活跃时间，每 5 分钟落盘一次
  const savedAt = new Map();
  async function check(token) {
    if (!/^[0-9a-f]{64}$/.test(token || '')) return null;
    const b = await load();
    const h = sha(token);
    const d = b.devices.find(x => typeof x?.hash === 'string' && /^[0-9a-f]{64}$/i.test(x.hash) && timingSafeEqual(Buffer.from(x.hash, 'hex'), h));
    if (!d) return null;
    const t = now();
    d.seen = t;
    if (!corrupt && t - (savedAt.get(d.id) || 0) > 300e3) { savedAt.set(d.id, t); await inLine(() => save()).catch(() => {}); }
    return d;
  }
  const list = async () => (await load()).devices.map(({ id, name, fp, at, seen }) => ({ id, name: fp ? deviceName(uaOf(fp)) : name, at, seen, online: !!(seen && now() - seen < 15 * 60e3) }));
  async function remove(id) {
    return inLine(async () => {
      const b = await load({ strict: true });
      const n = b.devices.length;
      b.devices = b.devices.filter(d => d.id !== id);
      if (b.devices.length !== n) { await save(); onChange?.(); }
      return n !== b.devices.length;
    });
  }
  // 外面的口要不要开：有配过对的设备、开着网页版、或有没过期的配对码
  async function needSite() {
    sweep();
    if (codes.size) return true;
    if ((await webInfo()).enabled) return true;
    return (await load()).devices.length > 0;
  }
  return { newCode, pinOf, pair, pairPin, pairPassword, webInfo, setWeb, check, list, remove, needSite };
}
