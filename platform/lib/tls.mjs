// 外面那个口（https）的自签名证书：生成一次存在本机（十年），每台设备认一次就行。
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFile, mkdir, chmod } from 'node:fs/promises';
import { hostname } from 'node:os';
import { X509Certificate } from 'node:crypto';
import path from 'node:path';
import { findCommand, withPath } from './os.mjs';

export async function selfTls(dir, name = 'catbox') {
  const key = path.join(dir, 'tls.key'), cert = path.join(dir, 'tls.crt');
  try { return { key: await readFile(key), cert: await readFile(cert) }; } catch { /* 第一次用 */ }
  await mkdir(dir, { recursive: true });
  const host = hostname().replace(/\.local$/, '');
  // 在证书目录里跑、只给文件名：Windows 上 Git 带的 openssl 按本机代码页收参数，用户名带中文等字符时整段路径会变成问号、写不出来
  await promisify(execFile)(findCommand('openssl', withPath(process.env)) || 'openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', path.basename(key), '-out', path.basename(cert), '-days', '3650', '-subj', `/CN=${name}`, '-addext', `subjectAltName=DNS:${host}.local,DNS:localhost`], { cwd: dir, windowsHide: true });
  await chmod(key, 0o600);
  return { key: await readFile(key), cert: await readFile(cert) };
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
