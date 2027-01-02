// 外面那个口（https）的自签名证书：生成一次存在本机（十年），每台设备认一次就行。
// 直接用 Node 内置 node:crypto 生成 RSA-2048 X.509 v3 证书，不依赖外部 openssl 命令与 openssl.cnf（Windows 没装 OpenSSL、缺默认配置或用户名带中文都能直接生成）。
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFile, writeFile, mkdir, chmod } from 'node:fs/promises';
import { hostname } from 'node:os';
import { createSign, generateKeyPairSync, randomBytes, X509Certificate } from 'node:crypto';
import path from 'node:path';

const derLen = n => {
  if (n < 128) return Buffer.from([n]);
  const b = [];
  for (let v = n; v > 0; v >>= 8) b.unshift(v & 0xff);
  return Buffer.from([0x80 | b.length, ...b]);
};
const tlv = (tag, ...parts) => { const body = Buffer.concat(parts); return Buffer.concat([Buffer.from([tag]), derLen(body.length), body]); };
const seq = (...p) => tlv(0x30, ...p);
const set = (...p) => tlv(0x31, ...p);
const derInt = buf => {
  let i = 0;
  while (i < buf.length - 1 && buf[i] === 0 && !(buf[i + 1] & 0x80)) i++;
  const v = buf.subarray(i);
  return tlv(0x02, v[0] & 0x80 ? Buffer.concat([Buffer.from([0]), v]) : v);
};
const derOid = s => {
  const n = s.split('.').map(Number), out = [n[0] * 40 + n[1]];
  for (const x of n.slice(2)) {
    const g = [x & 0x7f];
    for (let v = x >>> 7; v > 0; v >>>= 7) g.unshift((v & 0x7f) | 0x80);
    out.push(...g);
  }
  return tlv(0x06, Buffer.from(out));
};
const derTime = d => {
  const p = n => String(n).padStart(2, '0');
  const y = d.getUTCFullYear();
  const s = `${y >= 2050 ? y : p(y % 100)}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}Z`;
  return tlv(y >= 2050 ? 0x18 : 0x17, Buffer.from(s, 'ascii'));
};

function makeSelfSigned(name, dnsNames) {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'der' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  const serial = randomBytes(16);
  serial[0] = (serial[0] & 0x7f) | 0x01;
  const alg = seq(derOid('1.2.840.113549.1.1.11'), Buffer.from([0x05, 0x00])); // sha256WithRSAEncryption
  const dn = seq(set(seq(derOid('2.5.4.3'), tlv(0x0c, Buffer.from(String(name || 'catbox'), 'utf8')))));
  const now = Date.now();
  const validity = seq(derTime(new Date(now - 5 * 60e3)), derTime(new Date(now + 3650 * 86400e3)));
  const bcExt = seq(derOid('2.5.29.19'), Buffer.from([0x01, 0x01, 0xff]), tlv(0x04, seq(Buffer.from([0x01, 0x01, 0xff]))));
  const sanExt = seq(derOid('2.5.29.17'), tlv(0x04, seq(...dnsNames.map(d => tlv(0x82, Buffer.from(d, 'ascii'))))));
  const tbs = seq(tlv(0xa0, derInt(Buffer.from([2]))), derInt(serial), alg, dn, validity, dn, publicKey, tlv(0xa3, seq(bcExt, sanExt)));
  const sig = createSign('SHA256').update(tbs).sign(privateKey);
  const der = seq(tbs, alg, tlv(0x03, Buffer.from([0]), sig));
  const cert = `-----BEGIN CERTIFICATE-----\n${der.toString('base64').match(/.{1,64}/g).join('\n')}\n-----END CERTIFICATE-----\n`;
  return { key: Buffer.from(privateKey, 'utf8'), cert: Buffer.from(cert, 'utf8') };
}

export async function selfTls(dir, name = 'catbox') {
  const key = path.join(dir, 'tls.key'), cert = path.join(dir, 'tls.crt');
  try { return { key: await readFile(key), cert: await readFile(cert) }; } catch { /* 第一次用 */ }
  await mkdir(dir, { recursive: true });
  const host = hostname().replace(/\.local$/, '');
  const dnsNames = [...new Set([/^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*$/.test(host) ? `${host}.local` : '', 'localhost'].filter(Boolean))];
  const pair = makeSelfSigned(name, dnsNames);
  await writeFile(key, pair.key, { mode: 0o600 });
  await chmod(key, 0o600).catch(() => {});
  await writeFile(cert, pair.cert, { mode: 0o644 });
  return pair;
}

// Tailscale 的正规证书（Let's Encrypt，给 <本机>.<tailnet>.ts.net）：iPhone 的 Safari / 主屏幕 App 直接信任，不用装描述文件。
// 平台按 SNI 分：用 ts.net 名字连进来的给这张，别的地址（局域网 IP、.local）照旧给自签的。
// Tailscale 在跑时证书缺了或 30 天内到期就让它重签；没在跑就沿用手上没过期的；都没有回空。
const TS_BINS = ['tailscale', '/Applications/Tailscale.app/Contents/MacOS/Tailscale', 'C:\\Program Files\\Tailscale\\tailscale.exe'];
export function createTailscaleTls({ dir, run = (bin, args) => promisify(execFile)(bin, args, { timeout: 60000, windowsHide: true }).then(r => r.stdout), now = Date.now } = {}) {
  const key = path.join(dir, 'ts.key'), cert = path.join(dir, 'ts.crt');
  async function cli(args) {
    for (const bin of TS_BINS) { try { return await run(bin, args); } catch (e) { if (e?.code !== 'ENOENT') throw e; } }
    throw Object.assign(new Error('没装 Tailscale'), { code: 'ENOENT' });
  }
  async function held(host) {
    try {
      const k = await readFile(key), c = await readFile(cert), x = new X509Certificate(c);
      if (host && !String(x.subjectAltName || '').includes(`DNS:${host}`)) return null;
      return { key: k, cert: c, host: host || /DNS:([^,\s]+)/.exec(x.subjectAltName || '')?.[1] || '', until: Date.parse(x.validTo) };
    } catch { return null; }
  }
  async function get() {
    let st = null;
    try { st = JSON.parse(await cli(['status', '--json'])); } catch { /* 没装或读不到 */ }
    const host = String(st?.CertDomains?.[0] || '').replace(/\.$/, '');
    const have = await held(host);
    const usable = have && have.until > now();
    if (st?.BackendState !== 'Running' || !host) return usable ? have : null;
    if (usable && have.until - now() > 30 * 86400e3) return have;
    await mkdir(dir, { recursive: true });
    await cli(['cert', '--cert-file', cert, '--key-file', key, host]);
    await chmod(key, 0o600).catch(() => {});
    return held(host);
  }
  return { get };
}
