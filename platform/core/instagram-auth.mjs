// 平台级 Instagram 连接（官方 Instagram API with Instagram Login）：用户在 Meta 后台自己的应用里生成一把长期钥匙，粘贴进来；
// 存 runtime/connections/instagram/token.json（0600，不进 Git、不进备份）。
// 钥匙管 60 天，满 24 小时就能续，续完再管 60 天：头一次满一天就续（顺便问出准确的到期时间），以后每 7 天续一次；过期了续不回来，只能重新粘贴。
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { readJson, writeJson } from '../lib/agent/jsonfile.mjs';

const GRAPH = 'https://graph.instagram.com', DAY = 864e5;
const BAD_KEY = '这把钥匙用不了：不对或已经过期，回 Meta 后台重新生成一把再粘贴';
const NO_NET = '没连上 Instagram，稍后再试';
// 接口明说钥匙不行（不是网络不通、限流或它那边出错）
const rejected = (r, j) => Number(j?.error?.code) === 190 || r.status === 401;

// renew: false 不去续（试用版的钥匙跟正式版是同一把，续了可能把正式版那把换掉）；onDead：钥匙失效时调一次，{ error }
export function createInstagramAuth({ dir, fetch: get = fetch, now = Date.now, renew = true, onDead = null } = {}) {
  const file = path.join(dir, 'token.json');
  const read = async () => { const t = await readJson(file, null); return t?.access_token ? t : null; };
  // 出错的原文里可能带着网址（钥匙在网址参数里），一律换成自己的话
  async function call(route, params) {
    const r = await get(`${GRAPH}/${route}?${new URLSearchParams(params)}`, { signal: AbortSignal.timeout(15000) }).catch(() => null);
    if (!r) throw new Error(NO_NET);
    return { r, j: await r.json().catch(() => ({})) };
  }
  const dead = t => t.error || (t.expires_at <= now() ? '钥匙到期了，重新粘贴一把' : '');

  async function status() {
    const t = await read(), error = t ? dead(t) : '';
    return { saved: !!t, connected: !!t && !error, account: t?.username || '', expires: t?.expires_at || 0, error };
  }

  // 收下粘贴的钥匙：先拿它问一次是哪个账号，问得出来才存
  async function save(raw) {
    const key = String(raw || '').trim();
    if (!/^[\w.|-]{20,2000}$/.test(key)) throw new Error('这不像 Instagram 的钥匙，整段复制后再粘贴');
    const { r, j } = await call('me', { fields: 'user_id,username', access_token: key });
    const me = Array.isArray(j?.data) ? j.data[0] : j;
    if (rejected(r, j)) throw new Error(BAD_KEY);
    if (!r.ok || !me?.user_id) throw new Error(r.status >= 500 || r.status === 429 ? NO_NET : BAD_KEY);
    await writeJson(file, { access_token: key, user_id: String(me.user_id), username: String(me.username || ''), at: now(), renewed_at: 0, expires_at: now() + 60 * DAY, error: '' }, { pretty: true });
    return { account: String(me.username || '') };
  }

  let renewing = null;
  const due = t => renew && !dead(t) && now() - (t.renewed_at || t.at || 0) > (t.renewed_at ? 7 : 1) * DAY && now() - (t.tried_at || 0) > 36e5;
  // 该续就续。没续成但旧的还没到期：照用旧的，过一小时再试；接口明说钥匙不行才记成失效
  function keep() {
    return (renewing ??= (async () => {
      const t = await read();
      if (!t || !due(t)) return;
      const got = await call('refresh_access_token', { grant_type: 'ig_refresh_token', access_token: t.access_token }).catch(() => null);
      const fresh = got?.r.ok && got.j.access_token;
      const next = fresh ? { access_token: got.j.access_token, renewed_at: now(), tried_at: 0, expires_at: now() + (Number(got.j.expires_in) || 60 * 86400) * 1000 }
        : { tried_at: now(), ...(got && rejected(got.r, got.j) ? { error: '钥匙失效了，重新粘贴一把' } : {}) };
      // 等的工夫用户可能粘贴了新的或删掉了：不是同一把就不动
      const cur = await read();
      if (cur?.access_token !== t.access_token) return;
      await writeJson(file, { ...cur, ...next }, { pretty: true });
      if (next.error) await Promise.resolve(onDead?.({ error: next.error })).catch(() => {});
    })().finally(() => { renewing = null; }));
  }

  // 给对话和模板用的钥匙：回 { access_token, expires_at, user_id, username }
  async function access() {
    await keep().catch(() => {});
    const t = await read();
    if (!t) throw new Error('Instagram 还没连接：到「设置 › 连接」粘贴钥匙');
    const error = dead(t);
    if (error) throw new Error(`Instagram 用不了：${error}`);
    return { access_token: t.access_token, expires_at: t.expires_at, user_id: t.user_id, username: t.username };
  }
  // 只删本机这一份：Instagram 没有给这种钥匙的吊销接口，彻底撤掉要用户到 Instagram 里移除那个应用
  const remove = () => rm(file, { force: true });

  return { status, save, keep, access, remove, dir };
}
