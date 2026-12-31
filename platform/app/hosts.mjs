// 桌面外壳多主机清单（userData/hosts.json）：本机固定排第一（不可移除），其余为配对过的远端 CatBox 主机。
// 记下每台远端主机的地址（origin）、名字和自签证书指纹（pin，SHA-256 hex），以及上次选中的主机（current）。
import { createHash, randomBytes, X509Certificate } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export const LOCAL_ID = 'local';
const DEFAULT_REMOTE_PORT = 4502;
const PAIR_PATH_RE = /^\/p\/([0-9a-f]{18})$/i;

// 计算 X.509 证书（PEM 字符串或 DER Buffer）的 SHA-256 指纹（小写 64 位 hex，与 lib/server.mjs 一致）
export function certFingerprint(pemOrDer) {
  if (!pemOrDer) return '';
  try {
    const raw = Buffer.isBuffer(pemOrDer) ? new X509Certificate(pemOrDer).raw : new X509Certificate(String(pemOrDer)).raw;
    return createHash('sha256').update(raw).digest('hex');
  } catch {
    return '';
  }
}

// 解析用户输入的远端配对链接或地址（+ 可选 6 位数字配对码）：
//   1. 完整配对链接：https://host:4502/p/<18位hex>
//   2. 远端地址或主机名：https://host:4502、host.ts.net:4502、host.ts.net（自动补 https:// 与 :4502）
export function parsePairInput(rawUrl, rawPin = '', { allowHttp = false } = {}) {
  let text = String(rawUrl || '').trim();
  if (!text) return { error: '请输入配对链接或远端地址' };
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) {
    if (!/^https?:\/\//i.test(text)) return { error: '只支持 https:// 远端地址' };
  } else {
    if (/^[a-z][a-z0-9+.-]*:/i.test(text) && !/^[\w.-]+:\d+(?:\/|$)/.test(text)) {
      return { error: '地址格式不正确' };
    }
    text = `https://${text}`;
  }
  let u;
  try { u = new URL(text); } catch { return { error: '地址格式不正确' }; }
  const isLoop = ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(u.hostname);
  if (u.protocol === 'http:' && !allowHttp && !isLoop) return { error: '远端地址必须使用 https://' };
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return { error: '只支持 https:// 远端地址' };
  if (!u.hostname) return { error: '地址格式不正确' };
  if (u.protocol === 'https:' && !u.port && !String(rawUrl || '').includes(':443')) {
    u.port = String(DEFAULT_REMOTE_PORT);
  }
  const m = PAIR_PATH_RE.exec(u.pathname);
  const digits = String(rawPin || '').normalize('NFKC').replace(/\D/g, '');
  if (rawPin && digits.length !== 6) return { error: '配对码应为 6 位数字' };
  return {
    origin: u.origin,
    hostname: u.hostname,
    pairPath: m ? `/p/${m[1].toLowerCase()}` : '',
    code: m ? m[1].toLowerCase() : '',
    digits: m ? '' : digits,
  };
}

function readSync(file) {
  try {
    const j = JSON.parse(readFileSync(file, 'utf8'));
    if (j && typeof j === 'object') return j;
  } catch { /* 首次运行 */ }
  return { current: LOCAL_ID, hosts: [] };
}

// 改名盖过去：Windows 上 hosts.json 被杀毒、索引短暂占着时报 EPERM / EACCES / EBUSY，隔一会儿再试，最多两秒左右。
// 外壳只打包 app/ 这一个文件夹，所以这段自带，不引 app/ 外面的程序。
const BUSY = new Set(['EPERM', 'EACCES', 'EBUSY']);
const sleepSync = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
function renameRetrySync(from, to, tries = 8) {
  for (let i = 0; ; i++) {
    try { return renameSync(from, to); }
    catch (e) { if (!BUSY.has(e?.code) || i >= tries - 1) throw e; sleepSync(Math.min(500, 30 * 2 ** i)); }
  }
}

let hostTmpSeq = 0;
function writeSync(file, data) {
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${++hostTmpSeq}.tmp`;
  try {
    writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
    renameRetrySync(tmp, file);
  } catch (e) {
    try { rmSync(tmp, { force: true }); } catch { /* ignore */ }
    throw e;
  }
}

export function createHostStore({ file, localOrigin = 'http://127.0.0.1:4500', localName = '本机' }) {
  const normLocal = String(localOrigin || 'http://127.0.0.1:4500').replace(/\/+$/, '');
  let state = null;

  function load() {
    if (state) return state;
    const raw = readSync(file);
    const hosts = Array.isArray(raw.hosts)
      ? raw.hosts
          .filter(h => h && typeof h.id === 'string' && h.id !== LOCAL_ID && typeof h.origin === 'string' && h.origin)
          .map(h => {
            let fallbackName = h.origin;
            try { fallbackName = new URL(h.origin).hostname || h.origin; } catch { /* 保留原串 */ }
            return {
              id: h.id,
              name: String(h.name || fallbackName),
              origin: h.origin.replace(/\/+$/, ''),
              pin: typeof h.pin === 'string' ? h.pin.toLowerCase() : '',
              addedAt: Number(h.addedAt) || 0,
            };
          })
      : [];
    const cur = typeof raw.current === 'string' && (raw.current === LOCAL_ID || hosts.some(h => h.id === raw.current))
      ? raw.current
      : LOCAL_ID;
    state = { current: cur, hosts };
    return state;
  }

  function save() {
    if (state) writeSync(file, state);
  }

  const localEntry = () => ({ id: LOCAL_ID, name: localName || '本机', origin: normLocal, local: true });

  function list() {
    const s = load();
    return {
      current: s.current,
      list: [localEntry(), ...s.hosts.map(h => ({ ...h, local: false }))],
    };
  }

  function active() {
    const s = load();
    if (s.current === LOCAL_ID) return localEntry();
    const hit = s.hosts.find(h => h.id === s.current);
    return hit ? { ...hit, local: false } : localEntry();
  }

  function isRemote() {
    return !active().local;
  }

  function byOrigin(origin) {
    const raw = String(origin || '').trim().replace(/\/+$/, '');
    const clean = (() => { try { return new URL(raw).origin; } catch { return raw; } })();
    if (clean === normLocal) return localEntry();
    const hit = load().hosts.find(h => h.origin === clean);
    return hit ? { ...hit, local: false } : null;
  }

  function use(id) {
    const s = load();
    const next = id === LOCAL_ID || s.hosts.some(h => h.id === id) ? id : LOCAL_ID;
    s.current = next;
    save();
    return active();
  }

  function add({ origin, name = '', pin = '' }) {
    const raw = String(origin || '').trim().replace(/\/+$/, '');
    const clean = (() => { try { return new URL(raw).origin; } catch { return raw; } })();
    if (!clean || clean === normLocal) return localEntry();
    const s = load();
    let rec = s.hosts.find(h => h.origin === clean);
    const fallbackName = (() => { try { return new URL(clean).hostname; } catch { return clean; } })();
    if (rec) {
      if (name) rec.name = String(name).slice(0, 60);
      if (pin) rec.pin = String(pin).toLowerCase();
    } else {
      rec = {
        id: `h_${randomBytes(4).toString('hex')}`,
        name: String(name || fallbackName).slice(0, 60),
        origin: clean,
        pin: String(pin || '').toLowerCase(),
        addedAt: Date.now(),
      };
      s.hosts.push(rec);
    }
    s.current = rec.id;
    save();
    return { ...rec, local: false };
  }

  function rename(id, name) {
    const next = String(name || '').trim().slice(0, 60);
    if (!next) return false;
    if (id === LOCAL_ID) {
      localName = next;
      return true;
    }
    const s = load();
    const rec = s.hosts.find(h => h.id === id);
    if (!rec || rec.name === next) return false;
    rec.name = next;
    save();
    return true;
  }

  function setPin(origin, pin) {
    const clean = String(origin || '').replace(/\/+$/, '');
    const fp = String(pin || '').toLowerCase();
    if (!clean || !/^[0-9a-f]{64}$/.test(fp)) return false;
    const s = load();
    const rec = s.hosts.find(h => h.origin === clean);
    if (!rec) return false;
    rec.pin = fp;
    save();
    return true;
  }

  function trusts(origin, fp) {
    const clean = String(origin || '').replace(/\/+$/, '');
    const hex = String(fp || '').toLowerCase();
    if (!clean || !hex) return false;
    const rec = load().hosts.find(h => h.origin === clean);
    return !!(rec && rec.pin && rec.pin === hex);
  }

  function remove(id) {
    if (!id || id === LOCAL_ID) return { removed: false, next: active() };
    const s = load();
    const before = s.hosts.length;
    s.hosts = s.hosts.filter(h => h.id !== id);
    if (s.hosts.length === before) return { removed: false, next: active() };
    if (s.current === id) s.current = LOCAL_ID;
    save();
    return { removed: true, next: active() };
  }

  return { list, active, isRemote, byOrigin, use, add, rename, setPin, trusts, remove };
}

// 自签证书第一次见、或跟记下的指纹不一样时弹的确认框；变了的用警告样式、默认停在「取消」
export function certPrompt({ host, fp, savedPin = '', t = zh => zh }) {
  const changed = !!(savedPin && savedPin !== fp);
  return {
    type: changed ? 'warning' : 'question',
    buttons: [changed ? t('仍要信任新证书', 'Trust New Certificate Anyway') : t('信任并继续', 'Trust and Continue'), t('取消', 'Cancel')],
    defaultId: changed ? 1 : 0,
    cancelId: 1,
    message: changed ? t(`「${host}」的证书指纹变了！`, `The certificate fingerprint for “${host}” has changed!`) : t(`信任「${host}」的自签证书？`, `Trust the self-signed certificate for “${host}”?`),
    detail: changed
      ? t(`与之前保存的指纹不一致，可能是网络异常或对方重装了证书，请核实后再继续：\n之前：${savedPin}\n现在：${fp}`, `It doesn't match the saved fingerprint. The network may be compromised, or that computer reinstalled its certificate. Check before you continue:\nBefore: ${savedPin}\nNow: ${fp}`)
      : t(`局域网直连使用自签证书，确认是自己的电脑后再信任：\nSHA-256: ${fp}`, `Direct connections on your network use a self-signed certificate. Trust it only if this is your own computer:\nSHA-256: ${fp}`),
  };
}
