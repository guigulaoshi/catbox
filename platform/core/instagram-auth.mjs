// 平台级 Instagram 连接（官方接口）：用户在 Meta 后台自己的应用里生成一把长期钥匙，粘贴进来；
// 存 runtime/connections/instagram/token.json（0600，不进 Git、不进备份）。钥匙有两种，用哪个接口（api）存的时候问出来，不按开头猜（文档没写开头的规矩，只拿它定先问哪个）：
// - Unified Login（Meta 推荐新应用用的）：问 graph.facebook.com，me 是系统用户，Instagram 账号另问。到不到期由用户建配置时选，续期要应用密钥，这里不续；每天问一次还能不能用。
// - Instagram Login：问 graph.instagram.com。钥匙管 60 天，满 24 小时就能续，续完再管 60 天：头一次满一天就续（顺便问出准确的到期时间），以后每 7 天续一次；过期了续不回来，只能重新粘贴。
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { readJson, writeJson } from '../lib/agent/jsonfile.mjs';

export const UNIFIED = 'https://graph.facebook.com', CLASSIC = 'https://graph.instagram.com';
const VERSION = 'v27.0', DAY = 864e5;
const BAD_KEY = '这把钥匙用不了：不对或已经过期，回 Meta 后台重新生成一把再粘贴';
const NO_NET = '没连上 Instagram，稍后再试';
const BUSY = new Set([1, 2, 4, 17, 32, 613]);   // 它那边忙、限流
// 接口明说钥匙不行（不是网络不通、限流或它那边出错）
const rejected = (r, j) => Number(j?.error?.code) === 190 || r.status === 401;

// renew: false 不去续（试用版的钥匙跟正式版是同一把，续了可能把正式版那把换掉）；onDead：钥匙失效时调一次，{ error }
export function createInstagramAuth({ dir, fetch: get = fetch, now = Date.now, renew = true, onDead = null } = {}) {
  const file = path.join(dir, 'token.json');
  const read = async () => { const t = await readJson(file, null); return t?.access_token ? t : null; };
  // 出错的原文里可能带着网址（钥匙在网址参数里），一律换成自己的话
  async function call(url, params, headers = {}) {
    const r = await get(`${url}?${new URLSearchParams(params)}`, { headers, signal: AbortSignal.timeout(15000) }).catch(() => null);
    if (!r) throw new Error(NO_NET);
    return { r, j: await r.json().catch(() => ({})) };
  }
  // 这把钥匙在这个接口上是哪个账号：{ id, username }；接口明说不认这把钥匙才回 null，别的都抛（限流、出错不等于钥匙坏了）
  async function whose(api, key) {
    const { r, j } = api === UNIFIED
      ? await call(`${UNIFIED}/${VERSION}/me/assigned_instagram_accounts`, { fields: 'id,username' }, { Authorization: `Bearer ${key}` })
      : await call(`${CLASSIC}/me`, { fields: 'user_id,username', access_token: key });
    if (rejected(r, j)) return null;
    if (r.status >= 500 || r.status === 429 || BUSY.has(Number(j?.error?.code))) throw new Error(NO_NET);
    if (!r.ok) throw new Error(BAD_KEY);
    const me = Array.isArray(j?.data) ? j.data[0] : j, id = me?.user_id || (api === UNIFIED ? me?.id : '');
    if (!id) throw new Error('这把钥匙看不到 Instagram 账号：回 Meta 后台给自己的账号重新生成一把');
    return { id: String(id), username: String(me.username || '') };
  }
  // expires_at 0：不知道或不会到期
  const dead = t => t.error || (t.expires_at && t.expires_at <= now() ? '钥匙到期了，重新粘贴一把' : '');

  async function status() {
    const t = await read(), error = t ? dead(t) : '';
    return { saved: !!t, connected: !!t && !error, account: t?.username || '', expires: t?.expires_at || 0, error };
  }

  // 收下粘贴的钥匙：先拿它问一次是哪个账号，问得出来才存
  async function save(raw) {
    const key = String(raw || '').trim();
    if (!/^[\w.|-]{20,2000}$/.test(key)) throw new Error('这不像 Instagram 的钥匙，整段复制后再粘贴');
    let why = '';
    for (const api of key.startsWith('EAA') ? [UNIFIED, CLASSIC] : [CLASSIC, UNIFIED]) {
      let me;
      try { me = await whose(api, key); } catch (e) { if (e.message === NO_NET) throw e; why ||= e.message; }
      if (!me) continue;
      await writeJson(file, { access_token: key, api, user_id: me.id, username: me.username, at: now(), renewed_at: 0, expires_at: api === CLASSIC ? now() + 60 * DAY : 0, error: '' }, { pretty: true });
      return { account: me.username };
    }
    throw new Error(why || BAD_KEY);
  }

  let renewing = null;
  const unified = t => t.api === UNIFIED;
  const due = t => now() - (t.renewed_at || t.at || 0) > (t.renewed_at && !unified(t) ? 7 : 1) * DAY && now() - (t.tried_at || 0) > 36e5;
  // 该续就续，续不了的那种看一眼还能不能用。没续成但旧的还没到期：照用旧的，过一小时再试；接口明说钥匙不行才记成失效
  function keep() {
    return (renewing ??= (async () => {
      const t = await read();
      if (!renew || !t || t.error) return;
      const gone = { error: '钥匙失效了，重新粘贴一把' };
      let next;
      if (dead(t)) next = { error: dead(t) };   // 到期了：记下来，提醒一次
      else if (!due(t)) return;
      else if (unified(t)) {
        const me = await whose(UNIFIED, t.access_token).catch(e => (e?.message === NO_NET ? undefined : null));   // 断网/限流不算失效，解绑/撤权按失效处理
        next = me ? { renewed_at: now(), tried_at: 0 } : { tried_at: now(), ...(me === null ? gone : {}) };
      } else {
        const got = await call(`${CLASSIC}/refresh_access_token`, { grant_type: 'ig_refresh_token', access_token: t.access_token }).catch(() => null);
        next = got?.r.ok && got.j.access_token ? { access_token: got.j.access_token, renewed_at: now(), tried_at: 0, expires_at: now() + (Number(got.j.expires_in) || 60 * 86400) * 1000 }
          : { tried_at: now(), ...(got && rejected(got.r, got.j) ? gone : {}) };
      }
      // 等的工夫用户可能粘贴了新的或删掉了：不是同一把就不动
      const cur = await read();
      if (cur?.access_token !== t.access_token) return;
      await writeJson(file, { ...cur, ...next }, { pretty: true });
      if (next.error) await Promise.resolve(onDead?.({ error: next.error })).catch(() => {});
    })().finally(() => { renewing = null; }));
  }

  // 给对话和模板用的钥匙：回 { access_token, api, expires_at, user_id, username }，api 是该问哪个接口
  async function access() {
    await keep().catch(() => {});
    const t = await read();
    if (!t) throw new Error('Instagram 还没连接：到「设置 › 连接」粘贴钥匙');
    const error = dead(t);
    if (error) throw new Error(`Instagram 用不了：${error}`);
    return { access_token: t.access_token, api: t.api || CLASSIC, expires_at: t.expires_at, user_id: t.user_id, username: t.username };
  }
  // 只删本机这一份：Instagram 没有给这种钥匙的吊销接口，彻底撤掉要用户到 Instagram 里移除那个应用
  const remove = () => rm(file, { force: true });

  return { status, save, keep, access, remove, dir };
}
