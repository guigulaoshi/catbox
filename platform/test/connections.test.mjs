// 平台级连接：声明解析、谁在用、闲置与删除、Google 令牌按范围取、网页登录只许发到自己的域名、取钥匙要带标记。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createConnections, parseDeclared } from '../core/connections.mjs';
import { GOOGLE_SCOPES, groupsOf } from '../core/google-auth.mjs';

const DRIVE = GOOGLE_SCOPES.drive.urls.join(' '), PHOTOS = GOOGLE_SCOPES.photos.urls.join(' '), HEALTH = GOOGLE_SCOPES.health.urls.join(' ');

test('connections 声明：字符串和对象两种写法合并，未知的丢掉', () => {
  assert.deepEqual(parseDeclared(['google:photos', { id: 'google', scopes: ['drive', 'nope'] }, 'bilibili', 'weibo']), [{ id: 'google', scopes: ['photos', 'drive'] }, { id: 'bilibili', scopes: [] }]);
  assert.deepEqual(groupsOf(`${DRIVE} ${PHOTOS}`), ['drive', 'photos']);
  assert.deepEqual(groupsOf(GOOGLE_SCOPES.health.urls.join(' ')), ['health']);
  assert.ok(GOOGLE_SCOPES.health.urls.every(u => u.endsWith('.readonly')));
});

async function setup({ nodes, manifests = {}, tokens = null, legacy = null, platformUses, dataDir = '', gmailFetch } = {}) {
  const home = await mkdtemp(path.join(tmpdir(), 'conn-'));
  const calls = [];
  const fakeFetch = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    if (String(url).startsWith('https://oauth2.googleapis.com/token')) return new Response(JSON.stringify({ access_token: 'fresh-token', expires_in: 3600 }), { status: 200 });
    if (String(url).startsWith('https://oauth2.googleapis.com/revoke')) return new Response('', { status: 200 });
    if (gmailFetch && new URL(url).hostname === 'gmail.googleapis.com') return gmailFetch(new URL(url), init);
    return new Response('{}', { status: 404 });
  };
  if (tokens) { await mkdir(path.join(home, 'connections', 'google'), { recursive: true }); await writeFile(path.join(home, 'connections', 'google', 'client.json'), JSON.stringify({ installed: { client_id: 'cid', client_secret: 's' } })); await writeFile(path.join(home, 'connections', 'google', 'tokens.json'), JSON.stringify(tokens)); }
  const tree = { nodes: async () => nodes || [] };
  const skills = { templateManifest: async id => manifests[`template:${id}`] || null };
  const events = { list: [], emit(t, d) { this.list.push([t, d]); } };
  const c = createConnections({ home, dataDir, rootDir: home, legacyDirs: legacy ? [legacy] : [], tree, skills, events, fetch: fakeFetch, ...(platformUses ? { platformUses } : {}) });
  return { home, c, calls, events, cleanup: () => rm(home, { recursive: true, force: true }) };
}

test('谁在用：平台自己 + 各对话所用模板；没人用的已连接项标闲置，有人用不能删', async () => {
  const { c, cleanup } = await setup({
    nodes: [{ id: 'media', name: '自媒体', template: 'media' }, { id: 'media.v1', name: 'v1', template: 'video' }, { id: 'life', name: '生活', template: 'trip' }],
    manifests: { 'template:media': { config: { name: '自媒体', connections: ['google:photos', 'bilibili'] } }, 'template:trip': { config: { name: '旅行', connections: [{ id: 'google', scopes: ['drive'] }] } } },
    tokens: [{ refresh_token: 'r1', scope: `${DRIVE} ${PHOTOS}` }],
  });
  try {
    const list = await c.list();
    // Google 拆三行：各自算谁在用
    const drive = list.find(x => x.id === 'google:drive'), photos = list.find(x => x.id === 'google:photos'), yt = list.find(x => x.id === 'google:youtube');
    assert.equal(drive.name, 'Google Drive');
    assert.deepEqual(drive.users.map(u => `${u.chat}:${u.by}`), ['catbox:platform', 'life:template:trip']);
    assert.equal(drive.users[0].byName, '平台备份');
    assert.deepEqual(photos.users.map(u => `${u.chat}:${u.by}`), ['media:template:media']);
    assert.equal(photos.connected, true);
    assert.equal(yt.connected, false);
    assert.equal(photos.removable, true);
    assert.equal(photos.idle, false);
    await assert.rejects(c.remove('google:photos'), /还有对话在用/);
    await assert.rejects(c.remove('google:youtube', '', { force: true }), /没连着/);
    const b = list.find(x => x.id === 'bilibili');
    assert.equal(b.unknown, true);
    assert.equal(b.users[0].byName, '自媒体');
  } finally { await cleanup(); }
});

test('有人要却没授权：那一行未连接、有使用方', async () => {
  const { c, cleanup } = await setup({ nodes: [{ id: 'media', name: 'm', template: 'media' }], manifests: { 'template:media': { config: { connections: ['google:youtube'] } } }, tokens: [{ refresh_token: 'r1', scope: DRIVE }] });
  try { const yt = (await c.list()).find(x => x.id === 'google:youtube'); assert.equal(yt.connected, false); assert.equal(yt.users.length, 1); } finally { await cleanup(); }
});

test('Gmail 独立授权并核对账户，分页时保留未读筛选，标已读只移除 UNREAD', async () => {
  const scope = GOOGLE_SCOPES.gmail.urls[0];
  const account = 'owner@example.com';
  const { c, calls, cleanup } = await setup({
    platformUses: [{ id: 'google', scopes: ['drive', 'health', 'gmail'] }],
    tokens: [{ refresh_token: 'g', scope }],
    gmailFetch: (url) => {
      if (url.pathname.endsWith('/profile')) return Response.json({ emailAddress: account });
      if (url.pathname.endsWith('/messages')) return Response.json({ messages: [{ id: 'm1', threadId: 't1' }], nextPageToken: 'more' });
      if (url.pathname.endsWith('/messages/m1')) return Response.json({ id: 'm1', payload: { mimeType: 'text/plain', body: { data: 'bWFpbA' } } });
      if (url.pathname.endsWith('/messages/m1/attachments/a1')) return Response.json({ data: 'YXR0YWNobWVudA' });
      if (url.pathname.endsWith('/batchModify')) return new Response(null, { status: 204 });
      return Response.json({}, { status: 404 });
    },
  });
  const post = async (endpoint, data, marked = true) => {
    let reply;
    const headers = { host: '127.0.0.1', ...(marked && { 'x-catbox': '1' }) };
    await c.handle({
      req: { method: 'POST', headers },
      url: new URL(`http://127.0.0.1/api/connections/${endpoint}`),
      send: (status, payload) => { reply = { status, payload }; },
      body: async () => data,
    });
    return reply;
  };
  try {
    const authorize = async id => new URL((await post('login', { id })).payload.url).searchParams.get('scope');
    assert.equal(await authorize('google:gmail'), scope);
    assert.equal(await authorize('google:drive'), DRIVE);
    assert.equal(await authorize('google:health'), HEALTH);
    assert.equal((await post('gmail', { action: 'unread', account }, false)).status, 403);
    assert.equal((await post('gmail', { action: 'unread', account: 'other@example.com' })).status, 400);
    assert.match(calls.at(-1).url, /\/profile$/);
    const list = await post('gmail', { action: 'unread', account, pageToken: 'cursor' });
    assert.equal(list.payload.nextPageToken, 'more');
    const page = new URL(calls.at(-1).url).searchParams;
    assert.deepEqual(page.getAll('labelIds'), ['INBOX', 'UNREAD']);
    assert.equal(page.get('pageToken'), 'cursor');
    await post('gmail', { action: 'search', account, query: 'from:sender@example.com newer_than:3d' });
    assert.equal(new URL(calls.at(-1).url).searchParams.get('q'), 'from:sender@example.com newer_than:3d');
    assert.equal((await post('gmail', { action: 'read', account, messageId: 'm1' })).payload.payload.body.data, 'bWFpbA');
    assert.equal(new URL(calls.at(-1).url).searchParams.get('format'), 'full');
    assert.equal((await post('gmail', { action: 'attachment', account, messageId: 'm1', attachmentId: 'a1' })).payload.data, 'YXR0YWNobWVudA');
    assert.deepEqual(await post('gmail', { action: 'mark-read', account, messageIds: ['m1', 'm1'] }),
      { status: 200, payload: { success: true } });
    assert.deepEqual(JSON.parse(calls.at(-1).init.body), { ids: ['m1'], removeLabelIds: ['UNREAD'] });
    assert.equal((await post('gmail', { action: 'send', account })).status, 400);
    assert.equal((await post('gmail', { action: 'read', account, messageId: '../profile' })).status, 400);
  } finally {
    await cleanup();
  }
});

test('令牌：按范围挑能覆盖的钥匙换临时令牌并记下；没有覆盖的报错', async () => {
  const { c, calls, home, cleanup } = await setup({ tokens: [{ refresh_token: 'only-drive', scope: DRIVE }, { refresh_token: 'all', scope: `${DRIVE} ${PHOTOS}` }] });
  try {
    const t = await c.google.access(['photos']);
    assert.equal(t.access_token, 'fresh-token');
    assert.match(String(calls.at(-1).init.body), /refresh_token=all/);
    const saved = JSON.parse(await readFile(path.join(home, 'connections', 'google', 'tokens.json'), 'utf8'));
    assert.equal(saved.find(x => x.refresh_token === 'all').access_token, 'fresh-token');
    await assert.rejects(c.google.access(['youtube']), /还没授权：YouTube/);
    // 新钥匙完全覆盖的旧钥匙收掉
    await c.google.add({ refresh_token: 'bigger', scope: `${DRIVE} ${PHOTOS} ${GOOGLE_SCOPES.youtube.urls.join(' ')}` });
    assert.deepEqual((await c.google.tokens()).map(x => x.refresh_token), ['bigger']);
  } finally { await cleanup(); }
});

test('迁移：自媒体目录里的老授权抄进平台，原文件不动', async () => {
  const legacy = await mkdtemp(path.join(tmpdir(), 'legacy-'));
  await writeFile(path.join(legacy, 'youtube-client.json'), JSON.stringify({ installed: { client_id: 'cid' } }));
  await writeFile(path.join(legacy, 'drive-token.json'), JSON.stringify({ refresh_token: 'd', scope: `${DRIVE} ${PHOTOS}` }));
  await writeFile(path.join(legacy, 'youtube-token.json'), JSON.stringify({ refresh_token: 'y' }));
  const { c, cleanup } = await setup({ legacy });
  try {
    await c.ready;
    const st = await c.google.status();
    assert.deepEqual(st.scopes.sort(), ['drive', 'photos', 'youtube']);
    assert.equal((await c.google.tokens()).length, 2);
    assert.ok(JSON.parse(await readFile(path.join(legacy, 'drive-token.json'), 'utf8')).refresh_token);
  } finally { await cleanup(); await rm(legacy, { recursive: true, force: true }); }
});

test('只删闲置的 Photos：整把吊销，再给出只含剩下 Drive 的重新授权地址', async () => {
  const { c, calls, cleanup } = await setup({ tokens: [{ refresh_token: 'r1', scope: `${DRIVE} ${PHOTOS}` }] });
  try {
    const list = await c.list();
    const photos = list.find(x => x.id === 'google:photos');
    assert.equal(photos.removable, true);
    assert.equal(photos.idle, true);
    assert.ok(photos.idleSince > 0);
    assert.equal(list.find(x => x.id === 'google:drive').idle, false);
    const r = await c.remove('google:photos', 'http://127.0.0.1:4500/api/connections/google/callback');
    assert.ok(calls.some(x => x.url.startsWith('https://oauth2.googleapis.com/revoke')));
    assert.equal((await c.google.status()).connected, false);
    const scope = new URL(r.url).searchParams.get('scope');
    assert.equal(scope, DRIVE);
  } finally { await cleanup(); }
});

test('Drive 算不算平台备份在用，看备份选的地方：选了文件夹的 Drive 闲置，选 Drive 或没选过的在用', async () => {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'conn-backup-'));
  try {
    for (const [saved, idle] of [[null, false], [{ kind: 'drive' }, false], [{ kind: 'folder', folder: '/tmp/x' }, true], [{ kind: 'timemachine' }, true]]) {
      if (saved) await writeFile(path.join(dataDir, 'backup.json'), JSON.stringify(saved)); else await rm(path.join(dataDir, 'backup.json'), { force: true });
      const { c, cleanup } = await setup({ tokens: [{ refresh_token: 'r1', scope: DRIVE }], dataDir });
      try { assert.equal((await c.list()).find(x => x.id === 'google:drive').idle, idle, JSON.stringify(saved)); } finally { await cleanup(); }
    }
  } finally { await rm(dataDir, { recursive: true, force: true }); }
});

test('Health 单独一把钥匙：删 Photos 只撤 Drive+Photos 那把、补回 Drive；删 Health 不碰 Drive 那把', async () => {
  const { c, calls, cleanup } = await setup({ tokens: [{ refresh_token: 'r1', scope: `${DRIVE} ${PHOTOS}` }, { refresh_token: 'r2', scope: HEALTH }] });
  try {
    const revoked = () => calls.filter(x => x.url.startsWith('https://oauth2.googleapis.com/revoke')).map(x => new URL(x.url).searchParams.get('token'));
    const r = await c.remove('google:photos', 'http://127.0.0.1:4500/api/connections/google/callback', { force: true });
    assert.deepEqual(revoked(), ['r1']);
    assert.equal(new URL(r.url).searchParams.get('scope'), DRIVE);
    assert.deepEqual((await c.google.status()).scopes, ['health']);
    await c.google.add({ refresh_token: 'r3', scope: DRIVE });
    const r2 = await c.remove('google:health', 'http://127.0.0.1:4500/api/connections/google/callback', { force: true });
    assert.deepEqual(revoked(), ['r1', 'r2']);
    assert.ok(!r2.url);
    assert.deepEqual((await c.google.status()).scopes, ['drive']);
  } finally { await cleanup(); }
});

test('接口：令牌要带标记；网页登录请求只许发到它自己的域名；外壳报到后查登录走外壳', async () => {
  const { c, cleanup } = await setup({ tokens: [{ refresh_token: 'r1', scope: DRIVE }] });
  const shellHits = [];
  const shell = http.createServer((req, res) => { let b = ''; req.on('data', d => { b += d; }); req.on('end', () => { shellHits.push({ url: req.url, token: req.headers['x-catbox-shell'], body: JSON.parse(b || '{}') }); res.end(JSON.stringify(req.url === '/check' ? { results: { bilibili: { ok: true, expires: 1 }, 'youtube-studio': { ok: true, expires: 1 } } } : { status: 200, body: 'ok' })); }); });
  await new Promise(r => shell.listen(0, '127.0.0.1', r));
  // 连接模块里外壳调用用的是注入的 fetch：这里换成真 fetch 打本机假外壳
  const real = createConnections({ home: path.join(tmpdir(), `conn-real-${Date.now()}`), rootDir: tmpdir(), tree: { nodes: async () => [] }, skills: {}, events: null });
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const send = (code, j) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(j)); };
    const body = async () => { let b = ''; for await (const d of req) b += d; return JSON.parse(b || '{}'); };
    const which = url.searchParams.get('real') ? real : c;
    if (!(await which.handle({ req, res, url, send, body }))) send(404, {});
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    assert.equal((await fetch(`${base}/api/connections/token?id=google&scopes=drive`)).status, 403);
    const ok = await fetch(`${base}/api/connections/token?id=google&scopes=drive`, { headers: { 'X-Catbox': '1' } }).then(r => r.json());
    assert.equal(ok.access_token, 'fresh-token');
    const H = { 'Content-Type': 'application/json' };
    assert.match((await fetch(`${base}/api/connections/fetch?real=1`, { method: 'POST', headers: H, body: JSON.stringify({ id: 'bilibili', url: 'https://evil.com/x' }) }).then(r => r.json())).error, /只能发到/);
    assert.match((await fetch(`${base}/api/connections/fetch?real=1`, { method: 'POST', headers: H, body: JSON.stringify({ id: 'bilibili', url: 'https://api.bilibili.com/x' }) }).then(r => r.json())).error, /桌面外壳没开/);
    await fetch(`${base}/api/connections/shell?real=1`, { method: 'POST', headers: H, body: JSON.stringify({ port: shell.address().port, token: 'tk' }) });
    const r = await fetch(`${base}/api/connections/fetch?real=1`, { method: 'POST', headers: H, body: JSON.stringify({ id: 'bilibili', url: 'https://api.bilibili.com/x' }) }).then(x => x.json());
    assert.equal(r.body, 'ok');
    const list = await fetch(`${base}/api/connections?real=1`).then(x => x.json());
    assert.equal(list.list.find(x => x.id === 'bilibili').connected, true);
    // 从主 Chrome 导入：只收这个连接 chrome 列的域名，别的丢掉；不能导入的连接拒绝
    const ck = (domain, name) => ({ domain, name, value: 'v', path: '/', secure: true, httpOnly: true, expires: 9e9, sameSite: 'None' });
    const imp = await fetch(`${base}/api/connections/import?real=1`, { method: 'POST', headers: H, body: JSON.stringify({ id: 'youtube-studio', cookies: [ck('.youtube.com', 'SID'), ck('.google.com', 'SID'), ck('accounts.google.com', 'LSID'), ck('.evil.com', 'X'), ck('.notgoogle.com', 'Y')] }) }).then(x => x.json());
    assert.equal(imp.error, undefined);
    assert.deepEqual(shellHits.find(h => h.url === '/import').body.cookies.map(k => k.domain), ['.youtube.com', '.google.com', 'accounts.google.com']);
    assert.match((await fetch(`${base}/api/connections/import?real=1`, { method: 'POST', headers: H, body: JSON.stringify({ id: 'bilibili', cookies: [ck('.bilibili.com', 'S')] }) }).then(x => x.json())).error, /不能从 Chrome 导入/);
    // 删 YouTube 后台：登录是谷歌账号的，google.com 的也要一起清
    await real.remove('youtube-studio', { force: true });
    assert.deepEqual(shellHits.find(h => h.url === '/clear').body.domains, ['youtube.com', 'google.com']);
    assert.ok(shellHits.every(h => h.token === 'tk' && h.body.partition === 'persist:logins'));
  } finally { server.close(); shell.close(); await cleanup(); }
});

test('Google Health 单独授权：不和其他范围混在一次申请里，申请别的范围也不带上它', async () => {
  const { createGoogleAuth } = await import('../core/google-auth.mjs');
  const d = await mkdtemp(path.join(tmpdir(), 'gh-'));
  try {
    await writeFile(path.join(d, 'client.json'), JSON.stringify({ installed: { client_id: 'cid', client_secret: 's' } }));
    await writeFile(path.join(d, 'tokens.json'), JSON.stringify([{ refresh_token: 'y', scope: GOOGLE_SCOPES.youtube.urls.join(' ') }, { refresh_token: 'h', scope: GOOGLE_SCOPES.health.urls.join(' ') }]));
    const g = createGoogleAuth({ dir: d });
    const q1 = new URL(await g.authUrl(['health'], 'http://localhost/cb')).searchParams;
    assert.deepEqual(q1.get('scope').split(' ').sort(), [...GOOGLE_SCOPES.health.urls].sort());
    assert.equal(q1.get('include_granted_scopes'), 'false');
    const q2 = new URL(await g.authUrl(['drive'], 'http://localhost/cb')).searchParams;
    assert.ok(!q2.get('scope').includes('googlehealth'));
    assert.ok(q2.get('scope').includes('youtube.readonly'));
    assert.equal(q2.get('include_granted_scopes'), 'false', '不让 Google 把账号以前授过的 Health 带进来');
  } finally { await rm(d, { recursive: true, force: true }); }
});

test('Google 取令牌：刷新失败以后退避，等一阵才再去问谷歌，好了就清零', async () => {
  const { createGoogleAuth } = await import('../core/google-auth.mjs');
  const d = await mkdtemp(path.join(tmpdir(), 'gtok-'));
  try {
    await writeFile(path.join(d, 'client.json'), JSON.stringify({ installed: { client_id: 'cid', client_secret: 's' } }));
    await writeFile(path.join(d, 'tokens.json'), JSON.stringify([{ refresh_token: 'r', scope: GOOGLE_SCOPES.drive.urls.join(' ') }]));
    let clock = 1_000_000, asked = 0, ok = false;
    const g = createGoogleAuth({ dir: d, now: () => clock, fetch: async () => { asked++; return ok ? { ok: true, status: 200, json: async () => ({ access_token: 'a', expires_in: 3600 }) } : { ok: false, status: 400, json: async () => ({ error: 'invalid_grant' }) }; } });
    await assert.rejects(g.access(['drive']), /invalid_grant/);
    for (let i = 0; i < 20; i++) await assert.rejects(g.access(['drive']), /invalid_grant/);
    assert.equal(asked, 1, '一分钟内不再去问');
    clock += 61e3; await assert.rejects(g.access(['drive'])); assert.equal(asked, 2);
    clock += 61e3; await assert.rejects(g.access(['drive'])); assert.equal(asked, 2, '第二次失败后等两分钟');
    clock += 61e3; ok = true;
    assert.equal((await g.access(['drive'])).access_token, 'a'); assert.equal(asked, 3);
    const saved = JSON.parse(await readFile(path.join(d, 'tokens.json'), 'utf8'))[0];
    assert.deepEqual([saved.error, saved.fails, saved.failAt], ['', undefined, undefined], '好了清零');
  } finally { await rm(d, { recursive: true, force: true }); }
});

test('Google 一时出错（5xx、太忙）：不记成授权失效，接口回 503，它好了马上就能用', async () => {
  const { createGoogleAuth } = await import('../core/google-auth.mjs');
  const home = await mkdtemp(path.join(tmpdir(), 'gbusy-')), d = path.join(home, 'connections', 'google'), file = path.join(d, 'tokens.json');
  try {
    await mkdir(d, { recursive: true });
    await writeFile(path.join(d, 'client.json'), JSON.stringify({ installed: { client_id: 'cid', client_secret: 's' } }));
    await writeFile(file, JSON.stringify([{ refresh_token: 'r', scope: GOOGLE_SCOPES.drive.urls.join(' ') }]));
    let status = 503;
    const get = async () => (status === 200 ? { ok: true, status, json: async () => ({ access_token: 'a', expires_in: 3600 }) } : { ok: false, status, json: async () => { throw new SyntaxError('不是 JSON'); } });
    const g = createGoogleAuth({ dir: d, fetch: get });
    for (status of [500, 503, 429]) {
      await assert.rejects(g.access(['drive']), e => e.status === 503 && /暂时没回应/.test(e.message) && !/失效/.test(e.message), String(status));
      assert.equal(JSON.parse(await readFile(file, 'utf8'))[0].error || '', '', '没记成失效');
    }
    const c = createConnections({ home, rootDir: home, tree: { nodes: async () => [] }, skills: {}, events: null, fetch: get }); let got;
    await c.handle({ req: { method: 'GET', headers: { 'x-catbox': '1' } }, res: {}, url: new URL('http://127.0.0.1:4500/api/connections/token?id=google&scopes=drive'), send: (s, j) => { got = { s, ...j }; } });
    assert.equal(got.s, 503, JSON.stringify(got));
    status = 200; assert.equal((await g.access(['drive'])).access_token, 'a');
  } finally { await rm(home, { recursive: true, force: true }); }
});

test('还没配 Google 客户端：授权时告诉用户找猫窝配（技能里写了怎么配），不是只报一个文件路径', async () => {
  const { createGoogleAuth } = await import('../core/google-auth.mjs');
  const d = await mkdtemp(path.join(tmpdir(), 'gnone-'));
  try {
    const g = createGoogleAuth({ dir: d });
    await assert.rejects(() => g.authUrl(['drive'], 'http://localhost/cb'), e => /跟猫窝说/.test(e.message) && !/client\.json/.test(e.message));
    const words = await readFile(new URL('../web/i18n.js', import.meta.url), 'utf8');
    const m = /还没配 Google 客户端[^"']*/.exec((await import('node:fs')).readFileSync(new URL('../core/google-auth.mjs', import.meta.url), 'utf8'));
    assert.ok(words.includes(`"${m[0]}"`), '英文界面有对应的话');
    const skill = await readFile(new URL('../../skills/catbox-connections/SKILL.md', import.meta.url), 'utf8');
    assert.match(skill, /runtime\/connections\/google\/client\.json/, '技能里写了客户端放哪');
  } finally { await rm(d, { recursive: true, force: true }); }
});

test('安全：/api/connections/token 拒绝直接下发 gmail 令牌，且拦截空、大小写与未知 scopes 绕过', async () => {
  const { c, cleanup } = await setup({ tokens: [{ refresh_token: 'rg', scope: 'https://www.googleapis.com/auth/gmail.modify' }] });
  const ask = async qs => {
    let status = 0, payload = null;
    await c.handle({
      req: { method: 'GET', headers: { 'x-catbox': '1' } },
      url: new URL(`http://127.0.0.1:4500/api/connections/token?id=google${qs}`),
      send: (s, v) => { status = s; payload = v; },
      body: async () => ({}),
    });
    return { status, payload };
  };
  try {
    for (const qs of ['&scopes=gmail', '&scopes=GMAIL', '&scopes=%20Gmail%20']) {
      const r = await ask(qs);
      assert.equal(r.status, 400, `直接索取 ${qs} 原始令牌必须被拒绝`);
      assert.match(String(r.payload?.error || ''), /\/api\/connections\/gmail/, '提示改走受控 Gmail 代理接口');
    }
    for (const qs of ['', '&scopes=', '&scopes=foo']) {
      const r = await ask(qs);
      assert.equal(r.status, 400, `空或未知 scope (${qs}) 不得绕过拦截拿到索引 0 钥匙`);
    }
    await assert.rejects(c.google.access([]), /不认识或未指定/);
    await assert.rejects(c.google.access(['unknown']), /不认识或未指定/);
  } finally { await cleanup(); }
});

test('安全：外网配对设备（remote）调用 Google 登录或移除时直接返回 400 并提示在电脑上完成授权', async () => {
  const { c, calls, cleanup } = await setup({
    tokens: [{ refresh_token: 'r1', scope: `${DRIVE} ${PHOTOS}` }],
  });
  const post = async (endpoint, data, remote) => {
    let reply;
    await c.handle({
      req: { method: 'POST', headers: { host: 'catbox.ts.net:4502', 'x-catbox': '1' } },
      url: new URL(`https://catbox.ts.net:4502/api/connections/${endpoint}`),
      send: (status, payload) => { reply = { status, payload }; },
      body: async () => data,
      remote,
    });
    return reply;
  };
  try {
    const rLogin = await post('login', { id: 'google:drive' }, true);
    assert.equal(rLogin.status, 400);
    assert.equal(rLogin.payload.error, '请在电脑上完成 Google 授权');
    const rRemove = await post('remove', { id: 'google:drive', force: true }, true);
    assert.equal(rRemove.status, 400);
    assert.equal(rRemove.payload.error, '请在电脑上完成 Google 授权');
    assert.equal(calls.length, 0, '外网拒绝后不得触发远端 revoke');
    // 本机调用仍正常返回授权 URL
    const rLocal = await post('login', { id: 'google:drive' }, false);
    assert.equal(rLocal.status, 200);
    assert.match(String(rLocal.payload.url || ''), /^https:\/\/accounts\.google\.com\//);
  } finally { await cleanup(); }
});
