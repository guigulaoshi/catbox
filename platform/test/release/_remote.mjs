// 上线长程测试连别的电脑上的猫窝：按配对时记下的凭据（Cookie）和证书指纹连它的外面的口（https，自签证书按指纹认，不认指纹以外的）。
// 配过的电脑记在 <数据目录>/release/hosts.json（只在这台电脑上，不进 Git、不进快照）：[{ name, base, cookie, pin }]
import https from 'node:https';
import tls from 'node:tls';
import { createHash, X509Certificate } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { testHome } from '../../core/dev.mjs';

const plat = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
// 跟 npm test 记在同一个数据目录：在工作树里跑也记进主目录的 runtime/
export const releaseHome = () => testHome(plat);
export const hostsFile = () => path.join(releaseHome(), 'release', 'hosts.json');
export const readHosts = () => { try { return JSON.parse(readFileSync(hostsFile(), 'utf8')); } catch { return []; } };
export function saveHost(h) {
  const list = readHosts().filter(x => x.base !== h.base);
  mkdirSync(path.dirname(hostsFile()), { recursive: true });
  writeFileSync(hostsFile(), JSON.stringify([...list, h], null, 2), { mode: 0o600 });
}
const UA = 'Mozilla/5.0 (Macintosh) CatBoxReleaseTest';

// 发一个请求：{ status, headers, text, json, pin }；pin 给了就核对证书指纹（sha256，十六进制不带冒号）
export function request(base, p, { method = 'GET', body, cookie = '', pin = '', headers = {}, timeout = 60000 } = {}) {
  const u = new URL(p, base);
  return new Promise((resolve, reject) => {
    // 给了指纹：握手完先核对，对上了才把请求（连同 Cookie）发出去
    // 经自己的 Agent 建连接：请求选项里的 createConnection 在 agent: false 时不生效
    const agent = pin ? new https.Agent({ keepAlive: false, maxCachedSessions: 0 }) : undefined;
    if (agent) agent.createConnection = (opts, cb) => {
      const sock = tls.connect({ ...opts, rejectUnauthorized: false });
      sock.once('secureConnect', () => {
        const fp = String(sock.getPeerCertificate()?.fingerprint256 || '').replace(/:/g, '').toLowerCase();
        if (fp !== pin.toLowerCase()) { sock.destroy(); return cb(new Error(`证书指纹对不上：${fp}`)); }
        cb(null, sock);
      });
      sock.once('error', e => cb(e));
    };
    const req = https.request(u, { method, rejectUnauthorized: false, timeout, agent, headers: { 'User-Agent': UA, ...(cookie ? { Cookie: `catbox_dev=${cookie}` } : {}), ...(body ? { 'Content-Type': 'application/json', 'X-Catbox': '1' } : {}), ...headers } }, res => {
      const got = String(res.socket.getPeerCertificate()?.fingerprint256 || '').replace(/:/g, '').toLowerCase();
      if (pin && got !== pin.toLowerCase()) { res.destroy(); return reject(new Error(`证书指纹对不上：${got}`)); }
      const chunks = [];
      res.on('data', d => chunks.push(d));
      res.on('end', () => { const text = Buffer.concat(chunks).toString('utf8'); let json = null; try { json = JSON.parse(text); } catch { /* 不是 JSON */ } resolve({ status: res.statusCode, headers: res.headers, text, json, pin: got }); });
    });
    req.on('timeout', () => req.destroy(new Error('超时')));
    req.on('error', reject);
    req.end(body ? JSON.stringify(body) : undefined);
  });
}

// 浏览器认不了指纹，只认公钥：按指纹核对过证书后，取它公钥的哈希给 --ignore-certificate-errors-spki-list
export function spkiPin(base, pin) {
  const u = new URL(base);
  return new Promise((resolve, reject) => {
    const sock = tls.connect({ host: u.hostname, port: Number(u.port || 443), rejectUnauthorized: false }, () => {
      const cert = sock.getPeerCertificate();
      const fp = String(cert?.fingerprint256 || '').replace(/:/g, '').toLowerCase();
      sock.destroy();
      if (!pin || fp !== pin.toLowerCase()) return reject(new Error(`证书指纹对不上：${fp}`));
      const der = new X509Certificate(cert.raw).publicKey.export({ type: 'spki', format: 'der' });
      resolve(createHash('sha256').update(der).digest('base64'));
    });
    sock.on('error', reject);
  });
}

// 用对方「设置 › 连接 › 设备 › 连一台新的」给的一次性地址配对：拿凭据、记下证书指纹
// 指纹跟地址一起在那台电脑上看：没有它，一次性地址可能被冒充的电脑收走，所以对不上、没给都不发
export async function pair(link, fingerprint, { name = '' } = {}) {
  const u = new URL(link);
  const pin = String(fingerprint || '').replace(/[:\s]/g, '').toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(pin)) throw new Error('要带那台电脑显示的 64 位证书指纹');
  const r = await request(u.origin, u.pathname, { pin });
  const cookie = /catbox_dev=([0-9a-f]+)/.exec(String(r.headers['set-cookie'] || ''))?.[1] || '';
  if (!cookie) throw new Error(`没配上（${r.status}）：地址过期了或用过了，在那台电脑上重新点「配对」拿一个新的`);
  const who = await request(u.origin, '/api/tree', { cookie, pin: r.pin });
  const h = { name: name || who.json?.computer || u.hostname, base: u.origin, cookie, pin: r.pin };
  saveHost(h);
  return h;
}
