// CatBox 平台层 Google Drive 客户端：复用本机已授权的 OAuth 凭据（不碰密钥上传、零外部依赖）。
// 凭据查找顺序：平台连接（runtime/connections/google/）→ CATBOX_DRIVE_DIR → runtime/drive/。
import { createHash } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import { open, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { writeJson } from '../lib/agent/jsonfile.mjs';

export const CHUNK = 32 * 1024 * 1024;
const TOKEN = 'https://oauth2.googleapis.com/token';
const API = 'https://www.googleapis.com/drive/v3';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3';
const FOLDER = 'application/vnd.google-apps.folder';
const quote = s => `'${String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;

export const md5File = file => new Promise((resolve, reject) => {
  const h = createHash('md5');
  createReadStream(file).on('data', d => h.update(d)).on('error', reject).on('end', () => resolve(h.digest('hex')));
});

const got = range => { const m = /bytes=0-(\d+)/.exec(range || ''); return m ? Number(m[1]) + 1 : 0; };

export function findDriveAuthDir({ home = '', rootDir = '' } = {}) {
  const candidates = [
    process.env.CATBOX_DRIVE_DIR || '',
    home ? path.join(home, 'drive') : '',
  ].filter(Boolean);
  for (const dir of candidates) {
    if (existsSync(path.join(dir, 'drive-token.json')) && existsSync(path.join(dir, 'youtube-client.json'))) return dir;
  }
  return candidates[0] || '';
}

// 平台统一连接（core/google-auth.mjs，runtime/connections/google/）有 Drive 授权就用它；没有再找老地方
export async function platformDrive({ home = '', rootDir = '', fetch: get = fetch } = {}) {
  const { createGoogleAuth } = await import('./google-auth.mjs');
  const g = home ? createGoogleAuth({ dir: path.join(home, 'connections', 'google'), fetch: get }) : null;
  if (g && (await g.status()).scopes.includes('drive')) return createDrive({ dir: g.dir, fetch: get, token: async () => (await g.access(['drive'])).access_token });
  const dir = findDriveAuthDir({ home, rootDir });
  return dir ? createDrive({ dir, fetch: get }) : null;
}

export function createDrive({ dir, fetch: get = fetch, token = null } = {}) {
  const clientFile = path.join(dir, 'youtube-client.json');
  const tokenFile = path.join(dir, 'drive-token.json');
  const readJson = async f => { try { return JSON.parse(await readFile(f, 'utf8')); } catch { return null; } };

  async function client() {
    const j = await readJson(clientFile), c = j?.installed || j?.web || j;
    return c?.client_id ? { id: c.client_id, secret: c.client_secret || '' } : null;
  }
  const saveToken = t => writeJson(tokenFile, t, { pretty: true });
  async function status() {
    if (token) return { dir, client: true, authorized: true, error: '' };
    const c = await client(), t = await readJson(tokenFile);
    return { dir, client: !!c, authorized: !!t?.refresh_token, error: t?.error || '' };
  }
  async function access() {
    if (token) return token();
    const t = await readJson(tokenFile);
    if (!t?.refresh_token) throw new Error('Google Drive 尚未授权');
    if (t.access_token && t.expires_at > Date.now()) return t.access_token;
    const c = await client();
    if (!c) throw new Error('缺少 Google Drive OAuth 客户端凭据');
    const r = await get(TOKEN, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: c.id, client_secret: c.secret, refresh_token: t.refresh_token, grant_type: 'refresh_token' }),
    });
    const j = await r.json().catch(() => ({}));
    if (![200, 400, 401].includes(r.status)) throw new Error(`谷歌暂时没回应（${r.status}），过一会儿再试`);   // 一时的，不记成授权失效
    if (!r.ok || !j.access_token) {
      await saveToken({ ...t, error: j.error_description || j.error || '刷新令牌失败' });
      throw new Error(`Drive 授权失效：${j.error || r.status}`);
    }
    await saveToken({ ...t, access_token: j.access_token, expires_at: Date.now() + (j.expires_in || 3600) * 1000 - 60e3, error: '' });
    return j.access_token;
  }
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function api(url, init = {}, tries = 5) {
    for (let i = 0; i < tries; i++) {
      const r = await get(url, { ...init, headers: { Authorization: `Bearer ${await access()}`, ...(init.headers || {}) } });
      if (r.ok) return r.status === 204 ? null : r.json();
      let m = '';
      try { m = (await r.json()).error?.message || ''; } catch { /* ignore */ }
      const retryable = r.status === 429 || r.status >= 500 || (r.status === 403 && /rate limit/i.test(m));
      if (retryable && i < tries - 1) { await sleep(1500 * (2 ** i)); continue; }
      throw new Error(`Drive 接口出错（${r.status}）${m}`);
    }
  }

  const list = async q => (await api(`${API}/files?${new URLSearchParams({ q, fields: 'files(id,name,size,md5Checksum,modifiedTime,parents)', pageSize: '1000', spaces: 'drive' })}`)).files || [];

  async function folder(parts, { parent = 'root', deep = true } = {}) {
    for (const [k, name] of parts.entries()) {
      const hit = (await list(`name = ${quote(name)} and mimeType = '${FOLDER}' and ${quote(parent)} in parents and trashed = false`))[0];
      if (hit) { parent = hit.id; continue; }
      if (!deep && k < parts.length - 1) throw new Error(`Drive 里没有「${parts.slice(0, k + 1).join('/')}」`);
      parent = (await api(`${API}/files?fields=id`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, mimeType: FOLDER, parents: [parent] }),
      })).id;
    }
    return parent;
  }

  const files = parent => list(`${quote(parent)} in parents and trashed = false and mimeType != '${FOLDER}'`);
  const folders = parent => list(`${quote(parent)} in parents and trashed = false and mimeType = '${FOLDER}'`);

  async function chunks(file, size, at) {
    const fh = await open(file, 'r');
    try {
      let from = 0, tries = 0, r;
      while (from < size) {
        const len = Math.min(CHUNK, size - from), buf = Buffer.alloc(len);
        await fh.read(buf, 0, len, from);
        try {
          r = await get(at, { method: 'PUT', headers: { 'Content-Length': String(len), 'Content-Range': `bytes ${from}-${from + len - 1}/${size}` }, body: buf });
        } catch (e) { r = null; if (++tries > 3) throw e; }
        if (r && (r.ok || r.status === 308)) { tries = 0; if (r.ok) return r; from = got(r.headers.get('range')); continue; }
        if (r && r.status < 500) return r;
        if (++tries > 3) return r;
        const q = await get(at, { method: 'PUT', headers: { 'Content-Length': '0', 'Content-Range': `bytes */${size}` } });
        if (q.ok) return q;
        from = got(q.headers.get('range'));
      }
      return r;
    } finally { await fh.close(); }
  }

  async function upload(file, parent, name = path.basename(file), { existing } = {}) {
    const old = existing !== undefined ? existing : (await files(parent)).find(f => f.name === name);
    const size = (await stat(file)).size;
    let start = null, startErr = '';
    for (let i = 0; i < 5; i++) {
      start = await get(old ? `${UPLOAD}/files/${old.id}?uploadType=resumable&fields=id,md5Checksum,size` : `${UPLOAD}/files?uploadType=resumable&fields=id,md5Checksum,size`, {
        method: old ? 'PATCH' : 'POST',
        headers: {
          Authorization: `Bearer ${await access()}`,
          'Content-Type': 'application/json; charset=UTF-8',
          'X-Upload-Content-Type': 'application/octet-stream',
          'X-Upload-Content-Length': String(size),
        },
        body: JSON.stringify(old ? {} : { name, parents: [parent] }),
      });
      if (start.ok) break;
      startErr = await start.text().then(t => t.slice(0, 200), () => '');
      const retryable = start.status === 429 || start.status >= 500 || (start.status === 403 && /rate limit/i.test(startErr));
      if (retryable && i < 4) { await sleep(1500 * (2 ** i)); continue; }
      throw new Error(`Drive 拒绝上传（${start.status}）${startErr}`);
    }
    const at = start.headers.get('location');
    const r = size <= CHUNK ? await get(at, { method: 'PUT', headers: { 'Content-Length': String(size) }, body: await readFile(file) }) : await chunks(file, size, at);
    if (!r.ok) throw new Error(`Drive 上传中断（${r.status}）`);
    const j = await r.json();
    return { id: j.id, md5: j.md5Checksum, size: Number(j.size) };
  }

  // 原地移动文件/文件夹到新父目录（零重传、保留原 ID 与分享/记录链接）
  const move = (id, removeParents, addParents) => api(
    `${API}/files/${encodeURIComponent(id)}?${new URLSearchParams({ addParents, removeParents, fields: 'id,name,parents' })}`,
    { method: 'PATCH' },
  );

  const remove = id => api(`${API}/files/${encodeURIComponent(id)}`, { method: 'DELETE' });

  return { status, access, folder, files, folders, upload, move, remove };
}
