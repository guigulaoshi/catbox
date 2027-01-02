// 平台级连接：账号凭证归平台管，所有对话都能用；模板在 template.json 里用 connections 声明要哪些（[{ id, scopes }] 或 "google:photos"），
// 平台据此算「谁在用」。挂上的应用不在了、连接没人用了：标「闲置」，等人在设置里点删除才真正断开（Google 吊销钥匙、网页登录清掉 Cookie）。
// 三类：
//   google  —— OAuth 钥匙在 runtime/connections/google/（google-auth.mjs），GET /api/connections/token?id=google&scopes=photos 换临时令牌
//   key     —— 用户粘贴的钥匙（Instagram）：存 runtime/connections/instagram/（instagram-auth.mjs），POST /api/connections/key 收，平台按时续期，GET /api/connections/token?id=instagram 取
//   web     —— 网页登录（B站、抖音、视频号、小红书、YouTube 后台、TikTok）：登录态在桌面外壳的共享登录空间 WEB_PARTITION 里，
//              外壳起来后把自己的本机口子报给这里（/api/connections/shell），查登录、弹登录窗、带登录态发请求（/api/connections/fetch）、退出都经外壳
// 配过对的设备跟本机一样能用钥匙和令牌（权限不分手机和电脑；没配对的进不来）。
import { copyFile, mkdir, readFile } from 'node:fs/promises';
import { readTarget } from './backup-target.mjs';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { writeJson } from '../lib/agent/jsonfile.mjs';
import { GOOGLE_SCOPES, createGoogleAuth } from './google-auth.mjs';
import { createGmail } from './gmail.mjs';
import { createInstagramAuth } from './instagram-auth.mjs';

// 共享登录空间沿用自媒体最早建的名字，已经登着的账号不用重登
export const WEB_PARTITION = 'persist:logins';
const web = (name, login, url, names, domains) => ({ kind: 'web', name, login, check: { url, names }, domains });
export const CATALOG = {
  google: { kind: 'google', name: 'Google' },
  instagram: { kind: 'key', name: 'Instagram' },
  bilibili: web('B站', 'https://passport.bilibili.com/login', 'https://www.bilibili.com', ['SESSDATA'], ['bilibili.com', 'bilibili.cn', 'biligame.com', 'hdslb.com']),
  douyin: web('抖音', 'https://creator.douyin.com/', 'https://www.douyin.com', ['sessionid'], ['douyin.com']),
  weixin: web('视频号', 'https://channels.weixin.qq.com/login.html', 'https://channels.weixin.qq.com', ['sessionid'], ['channels.weixin.qq.com']),
  xiaohongshu: web('小红书', 'https://creator.xiaohongshu.com/login', 'https://www.xiaohongshu.com', ['web_session'], ['xiaohongshu.com']),
  // Google 不让内嵌浏览器登录（「此浏览器或应用可能不安全」，改浏览器身份也骗不过），所以不开登录窗，从主 Chrome 导入登录 Cookie（chrome 列要导的域名）
  'youtube-studio': { ...web('YouTube 后台', 'https://studio.youtube.com/', 'https://www.youtube.com', ['SID', '__Secure-3PSID'], ['youtube.com']), chrome: ['youtube.com', 'google.com'], en: 'YouTube Studio' },
  tiktok: web('TikTok', 'https://www.tiktok.com/login', 'https://www.tiktok.com', ['sessionid'], ['tiktok.com']),
};
// 英文界面上的叫法
const NAMES_EN = { bilibili: 'Bilibili', douyin: 'Douyin', weixin: 'WeChat Channels', xiaohongshu: 'Xiaohongshu', 'youtube-studio': 'YouTube Studio' };
// 平台自己用的：每日数据备份往 Drive 传（代码仓库、备份目标是平台的基础设置，不算连接，在设置「备份与仓库」）
// 平台自己用的：备份选了存 Google Drive（没选过、Drive 授权了也算存 Drive）时用 Drive
const PLATFORM_USES = [{ id: 'google', scopes: ['drive'], byName: '平台备份' }];
const platformUsesOf = dataDir => async () => { const t = dataDir ? await readTarget(dataDir) : null; return !t || t.kind === 'drive' ? PLATFORM_USES : []; };

// connections 声明统一成 [{ id, scopes }]
export function parseDeclared(list) {
  const out = [];
  for (const x of Array.isArray(list) ? list : []) {
    const [id, scope] = typeof x === 'string' ? x.split(':') : [x?.id, ''];
    if (!CATALOG[id]) continue;
    const scopes = [...new Set([...(typeof x === 'object' && Array.isArray(x.scopes) ? x.scopes : []), ...(scope ? [scope] : [])].map(String))].filter(s => CATALOG[id].kind !== 'google' || GOOGLE_SCOPES[s]);
    const had = out.find(o => o.id === id);
    if (had) had.scopes = [...new Set([...had.scopes, ...scopes])]; else out.push({ id, scopes });
  }
  return out;
}

const hostOk = (u, domains) => { try { const h = new URL(u).hostname; return /^https:$/.test(new URL(u).protocol) && domains.some(d => h === d || h.endsWith(`.${d}`)); } catch { return false; } };

export function createConnections({ home, chat = null, rootDir = '', legacyDirs = [], tree, skills, events, staging = false, dataDir = '', platformUses = platformUsesOf(dataDir), fetch: get = fetch, alerts = null, lang = async () => 'zh', onGoogle = () => {} } = {}) {
  const dir = path.join(home, 'connections'), stateFile = path.join(dir, 'state.json');
  // 授权真失效了（不是断网）：报进猫窝，12 小时一次
  const onDead = ({ error, groups }) => {
    const labels = groups.map(g => GOOGLE_SCOPES[g]?.name || g).join('、') || 'Google';
    return alerts?.report({ key: `google-dead:${groups.join(',') || 'all'}`, title: 'Google 授权失效了', text: [
      `⚠️【Google 授权失效了】${error}`,
      `用到它的连接（${labels}）现在用不了，要用户去「设置 › 连接」重新连 Google。`].join('\n'),
      ask: '平台发来的，没有人在旁边等着：这个只能用户自己点授权，你不用修；回一句提醒用户就行，第一行以 ⚠️ 开头。',
      en: { title: 'Google authorization has expired', text: `⚠️ [Google authorization has expired] ${error}\nThe connections that use it (${labels.replaceAll('、', ', ')}) do not work now. Reconnect Google in Settings › Connections.`, ask: 'Sent by CatBox with nobody watching: only the user can grant access, so there is nothing for you to fix. Reply with one line reminding the user, starting with ⚠️.' } });
  };
  const google = createGoogleAuth({ dir: path.join(dir, 'google'), fetch: get, onDead });
  const instagram = createInstagramAuth({ dir: path.join(dir, 'instagram'), fetch: get, renew: !staging, onDead: ({ error }) => {
    events?.emit('connections', { id: 'instagram' });
    return alerts?.report({ key: 'instagram-dead', title: 'Instagram 钥匙失效了', text: `⚠️【Instagram 钥匙失效了】${error}\n用到它的读数现在用不了，要用户去「设置 › 连接」重新粘贴一把。`,
      ask: '平台发来的，没有人在旁边等着：这个只能用户自己重新生成钥匙，你不用修；回一句提醒用户就行，第一行以 ⚠️ 开头。',
      en: { title: 'The Instagram key has expired', text: `⚠️ [The Instagram key has expired] ${error}\nReadings that use it do not work now. Paste a new key in Settings › Connections.`, ask: 'Sent by CatBox with nobody watching: only the user can create a new key, so there is nothing for you to fix. Reply with one line reminding the user, starting with ⚠️.' } });
  } });
  // 60 天没人读数也不让钥匙过期：起来一分钟后看一次，以后半天一次（到了该续的日子才真去问）
  let keepTimeout = null, keepInterval = null;
  if (!staging) {
    const keep = () => void instagram.keep().catch(() => {});
    keepTimeout = setTimeout(keep, 60e3); keepTimeout.unref();
    keepInterval = setInterval(keep, 12 * 36e5); keepInterval.unref();
  }
  function stop() {
    if (keepTimeout) { clearTimeout(keepTimeout); keepTimeout = null; }
    if (keepInterval) { clearInterval(keepInterval); keepInterval = null; }
  }
  let shell = null, webCache = { at: 0, map: {} };
  const readJson = async (f, d) => { try { return JSON.parse(await readFile(f, 'utf8')); } catch { return d; } };

  // 以前存在自媒体目录里的 Google 授权：平台这边还没有就抄一份过来（原文件不动，自媒体改用平台前照旧能用）
  async function migrate() {
    const gdir = google.dir;
    for (const from of legacyDirs) {
      if (!from || !existsSync(path.join(from, 'youtube-client.json'))) continue;
      await mkdir(gdir, { recursive: true });
      if (!existsSync(path.join(gdir, 'client.json'))) await copyFile(path.join(from, 'youtube-client.json'), path.join(gdir, 'client.json'));
      if ((await google.tokens()).length) return;
      const yt = await readJson(path.join(from, 'youtube-token.json'), null), dr = await readJson(path.join(from, 'drive-token.json'), null);
      if (yt?.refresh_token) await google.add({ ...yt, scope: yt.scope || GOOGLE_SCOPES.youtube.urls.join(' '), error: '' });
      if (dr?.refresh_token) await google.add({ ...dr, error: '' });
      return;
    }
  }
  const ready = migrate().catch(e => console.error(`连接迁移没成：${e.message}`));

  // 外壳的本机口子：{ port, token }；问它要登录状态、开登录窗、带登录态发请求
  async function callShell(op, payload, timeout = 15000) {
    if (!shell) throw new Error('桌面外壳没开，网页登录暂时用不了');
    const r = await get(`http://127.0.0.1:${shell.port}/${op}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Catbox-Shell': shell.token }, body: JSON.stringify({ partition: WEB_PARTITION, ...payload }), signal: AbortSignal.timeout(timeout) }).catch(e => { throw new Error(`外壳没应：${e.message}`); });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || `外壳回 ${r.status}`);
    return j;
  }
  async function webStatus(force = false) {
    if (!shell) return null;
    if (!force && Date.now() - webCache.at < 20000) return webCache.map;
    const ids = Object.keys(CATALOG).filter(id => CATALOG[id].kind === 'web');
    const j = await callShell('check', { checks: ids.map(id => ({ id, ...CATALOG[id].check })) }).catch(() => null);
    if (!j) return null;
    webCache = { at: Date.now(), map: j.results || {} };
    return webCache.map;
  }

  // 谁在用：平台自己 + 树上各对话所用模板里声明的
  async function users() {
    const out = (typeof platformUses === 'function' ? await platformUses() : platformUses).map(u => ({ byName: '平台', ...u, chat: 'catbox', chatName: 'CatBox', by: 'platform' }));
    const nodes = await tree.nodes().catch(() => []);
    const seen = new Set();
    for (const n of nodes) {
      const top = n.id.split('.')[0], topName = nodes.find(x => x.id === top)?.name || top;
      const tid = n.template || '';
      if (!tid) continue;
      const key = `${top}|template:${tid}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const info = await skills?.templateManifest?.(tid).catch(() => null);
      for (const d of parseDeclared(info?.config?.connections)) out.push({ ...d, chat: top, chatName: topName, by: `template:${tid}`, byName: String(info?.config?.name || tid) });
    }
    return out;
  }

  async function list() {
    await ready;
    const [g, ig, webs, us, state] = await Promise.all([google.status(), instagram.status(), webStatus(), users(), readJson(stateFile, {})]);
    const idle = state.idleSince && typeof state.idleSince === 'object' ? state.idleSince : {};
    let dirty = false;
    // 每个 Google 用途分别显示使用方与闲置状态
    const rows = Object.entries(CATALOG).flatMap(([id, c]) => (c.kind === 'google' ? Object.keys(GOOGLE_SCOPES).map(s => [`google:${s}`, c, s]) : [[id, c, '']]));
    const out = rows.map(([id, c, scope]) => {
      const mine = scope ? us.filter(u => u.id === 'google' && u.scopes.includes(scope)) : us.filter(u => u.id === id);
      const row = scope ? { connected: g.scopes.includes(scope), client: g.client, error: g.error } : c.kind === 'key' ? { connected: ig.connected, account: ig.account, expires: ig.expires, error: ig.error }
        : { connected: !!webs?.[id]?.ok, expires: webs?.[id]?.expires || 0, unknown: !webs };
      const users = mine.map(({ chat, chatName, by, byName }) => ({ chat, chatName, by, byName }));
      // 有凭证却没人用：从第一次看到起记成闲置；又有人用了就清掉
      const isIdle = row.connected && !users.length;
      if (isIdle && !idle[id]) { idle[id] = Date.now(); dirty = true; }
      if (!row.unknown && !isIdle && idle[id]) { delete idle[id]; dirty = true; }
      return { id, kind: c.kind, name: scope ? GOOGLE_SCOPES[scope].title : c.name, ...(!scope && NAMES_EN[id] ? { nameEn: NAMES_EN[id] } : {}), ...(scope ? { scope } : {}), ...row, users, idleSince: idle[id] || 0, idle: isIdle, removable: c.kind === 'key' ? ig.saved : !!row.connected };
    });
    if (dirty) await writeJson(stateFile, { ...state, idleSince: idle }, { pretty: true });
    return out;
  }

  // 删一项：网页登录清这几个域名的 Cookie；Google 撤含这一项的那把钥匙，再按那把里剩下的范围给出重新授权地址（回 { url }，页面直接打开）
  // 已连接的都能删；还有项目在用的要传 force（设置页里点两下、写明谁在用之后才传）
  async function remove(id, redirect = '', { force = false } = {}) {
    const all = await list(), row = all.find(x => x.id === id);
    if (!row) throw new Error('没有这个连接');
    if (!row.removable) throw new Error('这个连接没连着');
    if (row.users.length && !force) throw new Error('还有对话在用，确认后再删');
    let url = '';
    if (row.kind === 'google') {
      // 谷歌是整把钥匙一起撤：只撤含这一项的那把，那把里剩下的范围重新授权补回来；别的钥匙（单独授权的）不动
      const keep = await google.revoke(row.scope, { remote: !staging });
      if (keep.length && redirect) url = await google.authUrl(keep, redirect);
    }
    if (row.kind === 'key') await instagram.remove();
    if (row.kind === 'web') await callShell('clear', { domains: [...new Set([...CATALOG[id].domains, ...(CATALOG[id].chrome || [])])] });
    webCache.at = 0;
    events?.emit('connections', { id });
    return { ok: true, ...(url ? { url } : {}) };
  }

  async function handle({ req, res, url, send, body, remote = false }) {
    const p = url.pathname;
    if (!p.startsWith('/api/connections')) return false;
    const get_ = req.method === 'GET', post = req.method === 'POST';
    const answer = async job => { try { send(200, (await job()) || {}); } catch (e) { send(e.status || 400, { error: String(e.message || e).slice(0, 300) }); } return true; };
    if (get_ && p === '/api/connections') return answer(async () => ({ list: await list() }));
    if (post && p === '/api/connections/gmail') {
      if (req.headers['x-catbox'] !== '1') { send(403, { error: '缺少本机请求标记' }); return true; }
      return answer(async () => {
        await ready;
        return createGmail({ google, fetch: get })(await body());
      });
    }
    if (get_ && p === '/api/connections/token') {
      if (req.headers['x-catbox'] !== '1') { send(403, { error: '缺少本机请求标记' }); return true; }
      return answer(async () => {
        await ready;
        const id = url.searchParams.get('id') || 'google';
        if (CATALOG[id]?.kind === 'key') return instagram.access();
        if (CATALOG[id]?.kind !== 'google') throw new Error('这个连接没有令牌，网页登录请用 /api/connections/fetch');
        const scopes = String(url.searchParams.get('scopes') || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
        if (!scopes.length) throw new Error('请指定需要的 Google 授权范围（scopes）');
        if (scopes.includes('gmail')) throw new Error('Gmail 请改用 /api/connections/gmail，不直接发令牌');
        const bad = scopes.find(s => !GOOGLE_SCOPES[s]);
        if (bad) throw new Error(`不认识的授权范围：${bad}`);
        return google.access(scopes);
      });
    }
    if (post && p === '/api/connections/key') {
      if (req.headers['x-catbox'] !== '1') { send(403, { error: '缺少本机请求标记' }); return true; }
      return answer(async () => {
        const j = await body();
        if (CATALOG[String(j.id || '')]?.kind !== 'key') throw new Error('这个连接不用粘贴钥匙');
        const got = await instagram.save(j.key);
        events?.emit('connections', { id: j.id });
        return { ok: true, ...got };
      });
    }
    if (get_ && p === '/api/connections/google/callback') {
      const page = (code, text) => { res.writeHead(code, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(`<!doctype html><meta charset="utf-8"><title>CatBox · Google</title><body style="font:18px -apple-system,sans-serif;padding:48px">${text}</body>`); return true; };
      const code = url.searchParams.get('code');
      if (!code) return page(400, `没有授权：${String(url.searchParams.get('error') || '').replace(/[<>&]/g, '')}`);
      try { const g = await google.exchange(code, url.searchParams.get('state') || ''); events?.emit('connections', { id: 'google' }); onGoogle(); return page(200, `已连接 Google（${g.map(x => GOOGLE_SCOPES[x].name).join('、')}）。这个页面可以关了。`); }
      catch (e) { return page(400, `没连上：${String(e.message).replace(/[<>&]/g, '')}`); }
    }
    if (post && p === '/api/connections/shell') return answer(async () => {
      const j = await body();
      const port = Number(j.port), token = String(j.token || '');
      if (!port || !token) throw new Error('缺端口或口令');
      const fresh = !shell || shell.port !== port;
      shell = { port, token, at: Date.now() };
      if (fresh) { webCache.at = 0; events?.emit('connections', {}); }
      return { partition: WEB_PARTITION };
    });
    if (post && p === '/api/connections/login') return answer(async () => {
      const id = String((await body()).id || ''), [base, scope] = id.split(':'), c = CATALOG[base];
      if (c?.kind === 'google') {
        if (remote) throw new Error('请在电脑上完成 Google 授权');
        // 要连的这一项，加上其他有人在用的（authUrl 还会并上已经授权的）
        const active = (await users()).filter(u => u.id === 'google').flatMap(u => u.scopes);
        const selected = GOOGLE_SCOPES[scope];
        const need = selected?.solo ? [scope] : selected
          ? [...new Set([scope, ...active.filter(s => GOOGLE_SCOPES[s] && !GOOGLE_SCOPES[s].solo)])]
          : active;
        // 直接给谷歌的授权地址：页面用 window.open 开，外壳会把外面的地址交给主 Chrome（那里登着谷歌账号）
        await ready;
        return { url: await google.authUrl(need, `http://${req.headers.host}/api/connections/google/callback`) };
      }
      if (c?.kind !== 'web') throw new Error('这个连接不用在这里登录');
      // 从主 Chrome 导入的：交给猫窝对话，Agent 用 browser-chrome 读出 Cookie 直接发到 /api/connections/import（Cookie 不进对话记录）
      if (c.chrome) {
        if (!chat) throw new Error('对话服务没起来');
        const ok = await chat.ensure('catbox').catch(e => ({ ok: false, error: e.message }));
        if (!ok?.ok) throw new Error(ok?.error || '对话打不开');
        const port = req.socket?.localPort;
        const host = Number.isInteger(port) && port > 0 && port <= 65535
          ? `127.0.0.1:${port}`
          : (/^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5})?$/i.test(String(req.headers.host || '').trim()) ? String(req.headers.host).trim() : '');
        if (!host) throw new Error('只接受本机访问');
        const importUrl = `http://${host}/api/connections/import`;
        const en = (await Promise.resolve().then(lang).catch(() => 'zh')) === 'en';   // 开头的样子对话页要认（lib/agent/chat.js 的 sentFor）
        const text = (en ? `[Import sign-in] The user clicked "${c.en || c.name}" sign-in under Settings › Connections. Google does not allow signing in inside the app window, so import it from the main Chrome: run the code below exactly as is with browser_run_code_unsafe of browser-chrome (cookies go straight to a local endpoint; do not print or read them out):\n\n`
          : `【导入登录】用户在「设置 › 连接」点了「${c.name}」的登录。Google 不让外壳的内嵌窗口登录，改从主 Chrome 导入：用 browser-chrome 的 browser_run_code_unsafe 原样执行下面这段（Cookie 直接发给本机接口，不要打印、不要读出来）：\n\n`) +
          `async (page) => { const want = ${JSON.stringify(c.chrome)}; const cookies = (await page.context().cookies()).filter(x => want.some(d => x.domain.replace(/^\\./, '') === d || x.domain.endsWith('.' + d))); const r = await page.context().request.post(${JSON.stringify(importUrl)}, { headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' }, data: JSON.stringify({ id: ${JSON.stringify(base)}, cookies }) }); return await r.text(); }\n\n` +
          (en ? `If imported is greater than 0 it worked: tell the user in one sentence that the "${c.en || c.name}" sign-in was imported from Chrome. If it returns an error, or Google is not signed in there, ask the user to sign in to YouTube in the main Chrome and click again.`
            : `回 imported 大于 0 就是好了，用一句话告诉用户「${c.name}」已从 Chrome 导入登录；回错或主 Chrome 里没登 Google，就请用户先在主 Chrome 里登录 YouTube 再点一次。`);
        const sent = await chat.term('agent/send', { method: 'POST', id: 'catbox', body: { text } }).catch(e => ({ ok: false, error: e.message }));
        if (!sent?.ok) throw new Error(sent?.error || '发送到对话失败');
        return { handed: true };
      }
      await callShell('open', { url: c.login, title: `登录${c.name}`, watch: c.check });
      webCache.at = 0;
      return { opened: true };
    });
    if (post && p === '/api/connections/remove') return answer(async () => {
      const j = await body(), id = String(j.id || ''), [base] = id.split(':');
      if (remote && CATALOG[base]?.kind === 'google') throw new Error('请在电脑上完成 Google 授权');
      return remove(id, `http://${req.headers.host}/api/connections/google/callback`, { force: !!j.force });
    });
    // 带网页登录态发请求：只许发到这个连接自己的域名
    if (post && p === '/api/connections/fetch') return answer(async () => {
      const j = await body(), c = CATALOG[String(j.id || '')];
      if (c?.kind !== 'web') throw new Error('没有这个网页登录连接');
      if (!hostOk(j.url, c.domains)) throw new Error(`只能发到 ${c.domains.join(' / ')}`);
      return callShell('fetch', { url: String(j.url), method: String(j.method || 'GET'), headers: j.headers && typeof j.headers === 'object' ? j.headers : {}, body: typeof j.body === 'string' ? j.body : (j.body == null ? undefined : JSON.stringify(j.body)) }, 60000);
    });
    // 从主 Chrome 导入登录 Cookie：只收这个连接 chrome 列的域名下的，交给外壳写进共享登录空间
    if (post && p === '/api/connections/import') return answer(async () => {
      const j = await body(), id = String(j.id || ''), c = CATALOG[id];
      if (c?.kind !== 'web' || !c.chrome) throw new Error('这个连接不能从 Chrome 导入');
      const under = d => c.chrome.some(x => { const h = String(d || '').replace(/^\./, ''); return h === x || h.endsWith(`.${x}`); });
      const cookies = (Array.isArray(j.cookies) ? j.cookies : []).filter(k => k && typeof k.name === 'string' && typeof k.value === 'string' && under(k.domain)).slice(0, 2000)
        .map(k => ({ name: k.name, value: k.value, domain: String(k.domain), path: String(k.path || '/'), secure: !!k.secure, httpOnly: !!k.httpOnly, expires: Number(k.expires) || 0, sameSite: String(k.sameSite || '') }));
      if (!cookies.length) throw new Error('没有可导入的 Cookie（主 Chrome 里没登录？）');
      const r = await callShell('import', { cookies }, 30000);
      webCache.at = 0; events?.emit('connections', {});
      return { imported: r?.imported || 0, failed: r?.failed || 0 };
    });
    // 外壳的登录窗关了：重查一次
    if (post && p === '/api/connections/changed') { webCache.at = 0; events?.emit('connections', {}); send(200, {}); return true; }
    return false;
  }

  return { list, users, remove, handle, google, instagram, webStatus, ready, stop };
}
