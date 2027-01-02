// 平台级 Google 连接：一个谷歌云「桌面应用」OAuth 客户端（client.json）+ 若干把长期钥匙（tokens.json，0600，不进 Git 不进备份）。
// 授权范围按用途分组；非独立授权合并已连接的非独立范围，不向 Google 请求带上历史授权。
// 主服务（core/connections.mjs）与快照（bin/snapshot.mjs）共用这一份；要哪组范围就拿能覆盖它的那把钥匙换临时令牌。
import { createHash, randomBytes } from 'node:crypto';
import { readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { readJsonStrict, writeJson } from '../lib/agent/jsonfile.mjs';

export const GOOGLE_SCOPES = {
  drive: { name: 'Drive', title: 'Google Drive', urls: ['https://www.googleapis.com/auth/drive'] },
  photos: { name: 'Photos', title: 'Google Photos', urls: ['https://www.googleapis.com/auth/photoslibrary.appendonly', 'https://www.googleapis.com/auth/photoslibrary.readonly.appcreateddata'] },
  youtube: { name: 'YouTube', title: 'YouTube Data', urls: ['https://www.googleapis.com/auth/youtube.readonly', 'https://www.googleapis.com/auth/yt-analytics.readonly'] },
  // solo：Google 规定这组只能单独申请（不能和 YouTube 等混在一次授权里），单独一把钥匙
  health: { name: 'Health', title: 'Google Health', solo: true, urls: ['https://www.googleapis.com/auth/googlehealth.activity_and_fitness.readonly', 'https://www.googleapis.com/auth/googlehealth.health_metrics_and_measurements.readonly', 'https://www.googleapis.com/auth/googlehealth.sleep.readonly'] },
  gmail: { name: 'Gmail', title: 'Gmail', solo: true, urls: ['https://www.googleapis.com/auth/gmail.modify'] },
};
const AUTH = 'https://accounts.google.com/o/oauth2/v2/auth', TOKEN = 'https://oauth2.googleapis.com/token', REVOKE = 'https://oauth2.googleapis.com/revoke';
const urlsOf = groups => [...new Set(groups.flatMap(g => GOOGLE_SCOPES[g]?.urls || []))];
export const groupsOf = scope => { const have = new Set(String(scope || '').split(/\s+/).filter(Boolean)); return Object.keys(GOOGLE_SCOPES).filter(g => GOOGLE_SCOPES[g].urls.every(u => have.has(u))); };

// onDead：谷歌明说这把钥匙不能用了（不是网络不通）时调一次，{ error, groups }
export function createGoogleAuth({ dir, fetch: get = fetch, now = Date.now, onDead = null } = {}) {
  const clientFile = path.join(dir, 'client.json'), tokensFile = path.join(dir, 'tokens.json');
  const pending = new Map();
  const readJson = async (f, d) => { try { return JSON.parse(await readFile(f, 'utf8')); } catch { return d; } };
  async function client() {
    const j = await readJson(clientFile, null), c = j?.installed || j?.web || j;
    return c?.client_id ? { id: c.client_id, secret: c.client_secret || '' } : null;
  }
  const tokens = async () => { const t = await readJson(tokensFile, []); return Array.isArray(t) ? t.filter(x => x?.refresh_token) : []; };
  const tokensStrict = async () => {
    const t = await readJsonStrict(tokensFile, [], { check: Array.isArray });
    return t.filter(x => x?.refresh_token);
  };
  let tokQ = Promise.resolve();
  const inLine = fn => {
    const next = tokQ.catch(() => {}).then(fn);
    tokQ = next.catch(() => {});
    return next;
  };
  const save = list => writeJson(tokensFile, list, { pretty: true });
  // 收进一把新钥匙：范围被它完全覆盖的旧钥匙去掉
  async function add(t) {
    return inLine(async () => {
      const mine = new Set(String(t.scope || '').split(/\s+/));
      const rest = (await tokensStrict()).filter(o => !String(o.scope || '').split(/\s+/).filter(Boolean).every(s => mine.has(s)));
      await save([t, ...rest]);
    });
  }
  async function status() {
    const list = await tokens();
    return { client: !!(await client()), connected: list.length > 0, scopes: [...new Set(list.flatMap(t => groupsOf(t.scope)))], error: list.find(t => t.error)?.error || '' };
  }
  // 授权地址：要的范围加上已经有的（一把钥匙攒全）
  async function authUrl(groups, redirect) {
    const c = await client();
    if (!c) throw new Error('还没配 Google 客户端：跟猫窝说「帮我配好 Google 连接」');
    const asked = groups.filter(g => GOOGLE_SCOPES[g]), solo = asked.find(g => GOOGLE_SCOPES[g].solo);
    const want = solo ? [solo] : [...new Set([...asked, ...(await status()).scopes.filter(g => !GOOGLE_SCOPES[g].solo)])];
    const state = randomBytes(16).toString('hex'), verifier = randomBytes(32).toString('base64url');
    pending.set(state, { verifier, redirect, at: Date.now() });
    for (const [k, v] of pending) if (Date.now() - v.at > 600e3) pending.delete(k);
    const q = new URLSearchParams({ client_id: c.id, redirect_uri: redirect, response_type: 'code', scope: urlsOf(want).join(' '), access_type: 'offline', include_granted_scopes: 'false', prompt: 'consent', state, code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256' });
    return `${AUTH}?${q}`;
  }
  async function exchange(code, state) {
    const p = pending.get(state);
    if (!p) throw new Error('这次授权已经过期，请重新点连接');
    pending.delete(state);
    const c = await client();
    const r = await get(TOKEN, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ code, client_id: c.id, client_secret: c.secret, redirect_uri: p.redirect, grant_type: 'authorization_code', code_verifier: p.verifier }) });
    const j = await r.json();
    if (!r.ok || !j.refresh_token) throw new Error(j.error_description || j.error || '谷歌没给长期钥匙');
    await add({ refresh_token: j.refresh_token, scope: j.scope || '', access_token: j.access_token, expires_at: Date.now() + (j.expires_in || 3600) * 1000 - 60e3, at: Date.now() });
    return groupsOf(j.scope);
  }
  // 拿能覆盖这几组范围的临时令牌：回 { access_token, expires_at }
  async function access(groups = []) {
    const clean = (Array.isArray(groups) ? groups : []).map(g => String(g || '').trim().toLowerCase()).filter(Boolean);
    if (!clean.length || clean.some(g => !GOOGLE_SCOPES[g])) throw new Error(`不认识或未指定 Google 授权范围：${clean.join('、') || '空'}`);
    const need = urlsOf(clean), list = await tokens();
    if (!need.length) throw new Error('未指定有效的 Google 授权范围');
    const i = list.findIndex(t => need.every(u => String(t.scope || '').split(/\s+/).includes(u)));
    if (i < 0) throw new Error(`Google 还没授权：${clean.map(g => GOOGLE_SCOPES[g]?.name || g).join('、') || '任何范围'}`);
    const t = list[i];
    if (t.access_token && t.expires_at > Date.now()) return { access_token: t.access_token, expires_at: t.expires_at };
    // 刚刷新失败过：等一阵再去问谷歌（1 分钟起，每失败一次翻倍，最多 30 分钟），这期间直接回上次的错，免得调用方一遍遍打
    if (t.error && t.failAt && now() - t.failAt < Math.min(30 * 60e3, 60e3 * 2 ** Math.max(0, (t.fails || 1) - 1))) throw new Error(`Google 授权失效了：${t.error}`);
    const c = await client();
    if (!c) throw new Error('还没配 Google 客户端：跟猫窝说「帮我配好 Google 连接」');
    const r = await get(TOKEN, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: c.id, client_secret: c.secret, refresh_token: t.refresh_token, grant_type: 'refresh_token' }) });
    const j = await r.json().catch(() => ({}));
    // 只有 400、401 是谷歌明说钥匙不行；别的（它出错、太忙）是一时的，不记成失效
    if (![200, 400, 401].includes(r.status)) throw Object.assign(new Error(`谷歌暂时没回应（${r.status}），过一会儿再试`), { status: 503 });
    if (!r.ok || !j.access_token) {
      const errMsg = j.error_description || j.error || `刷新失败（${r.status}）`;
      await inLine(async () => {
        const cur = await tokensStrict();
        const idx = cur.findIndex(x => x.refresh_token === t.refresh_token);
        if (idx >= 0) {
          cur[idx] = { ...cur[idx], error: errMsg, failAt: now(), fails: (cur[idx].fails || 0) + 1 };
          await save(cur);
        }
      });
      if (r.status === 400 || r.status === 401) Promise.resolve(onDead?.({ error: errMsg, groups: groupsOf(t.scope) })).catch(() => {});
      throw new Error(`Google 授权失效了：${j.error || r.status}`);
    }
    const expiresAt = Date.now() + (j.expires_in || 3600) * 1000 - 60e3;
    await inLine(async () => {
      const cur = await tokensStrict();
      const idx = cur.findIndex(x => x.refresh_token === t.refresh_token);
      if (idx >= 0) {
        const { failAt: _a, fails: _f, ...rest } = cur[idx];
        cur[idx] = { ...rest, access_token: j.access_token, expires_at: expiresAt, error: '' };
        await save(cur);
      }
    });
    return { access_token: j.access_token, expires_at: expiresAt };
  }
  // 断开：在谷歌那边吊销再删本机的（客户端凭据留着，下次连还用）。给了 group 只撤含它的那几把钥匙，别的钥匙不动；
  // 回这几把钥匙里除了 group 还有哪些范围（要重新授权补回来）。remote: false 只删本机（试用版的钥匙是从正式版抄来的同一把）
  async function revoke(group = '', { remote = true } = {}) {
    const pickHit = list => (group ? list.filter(t => groupsOf(t.scope).includes(group)) : list), hit = pickHit(await tokensStrict());
    // 谷歌那边没撤成（断网、它出错）就先不删本机的：删了就再也没有钥匙去撤。400 是这把早就失效了，照删
    if (remote) for (const t of hit) {
      const r = await get(`${REVOKE}?${new URLSearchParams({ token: t.refresh_token })}`, { method: 'POST', signal: AbortSignal.timeout(15000) }).catch(() => null);
      if (!r || (!r.ok && r.status !== 400)) throw new Error('没连上谷歌，授权还没撤掉，稍后再试');
    }
    // 等谷歌的工夫可能新授权了一把：重读再去掉命中的那几把
    await inLine(async () => {
      const gone = new Set(hit.map(t => t.refresh_token)), rest = (await tokensStrict()).filter(t => !gone.has(t.refresh_token));
      if (rest.length) await save(rest); else await rm(tokensFile, { force: true });
    });
    return [...new Set(hit.flatMap(t => groupsOf(t.scope)))].filter(g => g !== group);
  }
  return { client, tokens, status, authUrl, exchange, access, revoke, add, dir };
}
