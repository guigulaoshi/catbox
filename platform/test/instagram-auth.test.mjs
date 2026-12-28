// Instagram 连接：粘贴的钥匙先问出账号才存、按时续期、续不上照用旧的、失效要说、删除只删本机、报错不带钥匙。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createConnections, parseDeclared } from '../core/connections.mjs';
import { createInstagramAuth } from '../core/instagram-auth.mjs';

const DAY = 864e5, KEY = `IGAA${'a'.repeat(40)}`, KEY2 = `IGAA${'b'.repeat(40)}`;
const me = (extra = {}) => Response.json({ user_id: '178', username: 'demo_user', ...extra });
const expired = () => Response.json({ error: { message: `bad token ${KEY}`, type: 'OAuthException', code: 190 } }, { status: 400 });
async function setup(answer, opts = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), 'ig-'));
  const clock = { t: 1e12 }, calls = [], deaths = [];
  const ig = createInstagramAuth({ dir, now: () => clock.t, onDead: d => { deaths.push(d); }, ...opts, fetch: async u => { const url = new URL(u); calls.push(url); return answer(url, calls.length); } });
  const refreshes = () => calls.filter(u => u.pathname === '/refresh_access_token');
  return { dir, clock, calls, deaths, ig, refreshes, saved: async () => JSON.parse(await readFile(path.join(dir, 'token.json'), 'utf8')), cleanup: () => rm(dir, { recursive: true, force: true }) };
}

test('粘贴钥匙：问得出账号才存，两种回话样子都认，不像钥匙的不发出去', async () => {
  for (const reply of [() => me(), () => Response.json({ data: [{ user_id: '178', username: 'demo_user' }] })]) {
    const s = await setup(reply);
    try {
      await assert.rejects(s.ig.save('随便写的'), /不像 Instagram 的钥匙/);
      assert.equal(s.calls.length, 0);
      assert.deepEqual(await s.ig.save(`  ${KEY}\n`), { account: 'demo_user' });
      assert.equal(s.calls[0].hostname, 'graph.instagram.com');
      const st = await s.ig.status();
      assert.equal(st.connected, true); assert.equal(st.account, 'demo_user');
      if (process.platform !== 'win32') assert.equal((await stat(path.join(s.dir, 'token.json'))).mode & 0o777, 0o600);
      const got = await s.ig.access();
      assert.equal(got.access_token, KEY); assert.equal(got.user_id, '178');
    } finally { await s.cleanup(); }
  }
});

test('粘贴钥匙没成：不存，说人话，不带接口原文和钥匙', async () => {
  for (const [reply, want] of [[expired, /用不了/], [() => { throw new TypeError(`fetch failed ${KEY}`); }, /没连上 Instagram/], [() => new Response('oops', { status: 502 }), /没连上 Instagram/], [() => Response.json({}), /看不到 Instagram 账号/], [() => Response.json({ error: { code: 4, message: 'limit' } }, { status: 403 }), /稍后再试/]]) {
    const s = await setup(reply);
    try {
      await assert.rejects(s.ig.save(KEY), e => want.test(e.message) && !e.message.includes(KEY));
      assert.equal((await s.ig.status()).saved, false);
      await assert.rejects(s.ig.access(), /还没连接/);
    } finally { await s.cleanup(); }
  }
});

test('续期：不满一天不续，头一次满一天续，之后每 7 天；几处同时要只续一次；换来的新钥匙存下', async () => {
  const s = await setup(u => (u.pathname === '/me' ? me() : Response.json({ access_token: KEY2, token_type: 'bearer', expires_in: 5000000 })));
  try {
    await s.ig.save(KEY);
    s.clock.t += 0.9 * DAY; await s.ig.access(); assert.equal(s.refreshes().length, 0);
    s.clock.t += 0.2 * DAY;
    const got = await Promise.all([s.ig.access(), s.ig.access(), s.ig.keep()]);
    assert.equal(s.refreshes().length, 1);
    assert.equal(s.refreshes()[0].searchParams.get('grant_type'), 'ig_refresh_token');
    assert.equal(got[0].access_token, KEY2);
    assert.equal(got[0].expires_at, s.clock.t + 5000000e3);
    assert.equal((await s.saved()).username, 'demo_user');
    s.clock.t += 6 * DAY; await s.ig.keep(); assert.equal(s.refreshes().length, 1);
    s.clock.t += 1.1 * DAY; await s.ig.keep(); assert.equal(s.refreshes().length, 2);
  } finally { await s.cleanup(); }
});

test('续不上：断网照用旧的、一小时内不再试；接口说钥匙不行才记失效并提醒一次；到期了不再去续', async () => {
  let mode = 'net';
  const s = await setup(u => { if (u.pathname === '/me') return me(); if (mode === 'net') throw new TypeError('fetch failed'); return expired(); });
  try {
    await s.ig.save(KEY);
    s.clock.t += 2 * DAY;
    assert.equal((await s.ig.access()).access_token, KEY);
    await s.ig.access(); assert.equal(s.refreshes().length, 1);
    s.clock.t += 2 * 36e5; mode = 'dead';
    await assert.rejects(s.ig.access(), /失效了，重新粘贴/);
    await assert.rejects(s.ig.access(), /失效了/);
    assert.equal(s.deaths.length, 1); assert.equal(s.refreshes().length, 2);
    assert.equal(JSON.stringify(s.deaths).includes(KEY), false);
    await s.ig.save(KEY2);
    assert.equal((await s.ig.status()).connected, true, '重新粘贴就好了');
    s.clock.t += 61 * DAY;
    await assert.rejects(s.ig.access(), /到期了/); assert.equal(s.refreshes().length, 2);
    await assert.rejects(s.ig.access(), /到期了/); assert.equal(s.deaths.length, 2, '到期也提醒，只一次');
  } finally { await s.cleanup(); }
});

test('续的工夫用户换了钥匙或删掉了：不盖掉、不写回来；试用版不续', async () => {
  let during = async () => {};
  const s = await setup(async u => { if (u.pathname === '/me') return me(); await during(); return Response.json({ access_token: `${KEY}old`, expires_in: 100 }); });
  try {
    await s.ig.save(KEY); s.clock.t += 2 * DAY;
    during = () => s.ig.save(KEY2);
    await s.ig.keep(); assert.equal((await s.saved()).access_token, KEY2);
    s.clock.t += 2 * DAY; during = () => s.ig.remove();
    await s.ig.keep(); assert.equal((await s.ig.status()).saved, false);
  } finally { await s.cleanup(); }
  const t = await setup(() => me(), { renew: false });
  try { await t.ig.save(KEY); t.clock.t += 30 * DAY; assert.equal((await t.ig.access()).access_token, KEY); assert.equal(t.refreshes().length, 0); } finally { await t.cleanup(); }
});

test('Unified Login 的钥匙：问 graph.facebook.com 认账号，钥匙不进网址；不续期，每天问一次，限流断网不算失效，明说不行才记失效', async () => {
  const KEY3 = `EAA${'c'.repeat(60)}`; let mode = 'ok';
  const s = await setup((u, n) => {
    assert.ok(!u.href.includes(KEY3), '钥匙不进网址');
    assert.equal(u.origin + u.pathname, 'https://graph.facebook.com/v27.0/me/assigned_instagram_accounts');
    if (mode === 'net') throw new TypeError('fetch failed');
    return mode === 'busy' ? Response.json({ error: { code: 4 } }, { status: 403 }) : mode === 'dead' ? expired() : Response.json({ data: [{ id: '1784', username: 'demo_user' }] });
  });
  try {
    assert.deepEqual(await s.ig.save(KEY3), { account: 'demo_user' });
    const got = await s.ig.access();
    assert.deepEqual([got.api, got.user_id, got.expires_at], ['https://graph.facebook.com', '1784', 0]);
    assert.equal(s.calls.length, 1);
    s.clock.t += 90 * DAY; await s.ig.access(); await s.ig.access(); assert.equal(s.calls.length, 2, '不按 60 天算到期，一天只问一次');
    for (const m of ['busy', 'net']) { mode = m; s.clock.t += 1.1 * DAY; assert.equal((await s.ig.access()).access_token, KEY3, m); }
    mode = 'dead'; s.clock.t += 1.1 * DAY;
    await assert.rejects(s.ig.access(), /失效了/);
    assert.equal(s.deaths.length, 1);
  } finally { await s.cleanup(); }
  // 账号解绑（空列表）或权限撤销（非限流 403）：按失效处理并触发 onDead
  for (const [label, failReply] of [['解绑', () => Response.json({ data: [] })], ['撤权', () => Response.json({ error: { code: 200, message: 'perm' } }, { status: 403 })]]) {
    let broken = false;
    const u = await setup(() => (broken ? failReply() : Response.json({ data: [{ id: '1784', username: 'demo_user' }] })));
    try {
      await u.ig.save(KEY3);
      broken = true; u.clock.t += 1.1 * DAY;
      await assert.rejects(u.ig.access(), /失效了/, label);
      assert.equal(u.deaths.length, 1, `${label} 触发 onDead`);
    } finally { await u.cleanup(); }
  }
});

test('用哪个接口是问出来的，不按钥匙开头猜；两边都不认才说用不了', async () => {
  const odd = `EAA${'d'.repeat(60)}`;
  const s = await setup(u => (u.hostname === 'graph.facebook.com' ? expired() : me()));
  try { await s.ig.save(odd); assert.equal((await s.ig.access()).api, 'https://graph.instagram.com'); assert.deepEqual(s.calls.map(u => u.hostname), ['graph.facebook.com', 'graph.instagram.com']); } finally { await s.cleanup(); }
  const t = await setup(u => (u.hostname === 'graph.instagram.com' ? expired() : Response.json({ data: [{ id: '9', username: 'x' }] })));
  try { await t.ig.save(KEY); assert.equal((await t.ig.access()).api, 'https://graph.facebook.com'); } finally { await t.cleanup(); }
});

test('平台接口：列表有 Instagram 一行、算谁在用；粘贴和取钥匙都要本机标记；列表不露钥匙；删除清掉本机那份', async () => {
  assert.deepEqual(parseDeclared(['instagram']), [{ id: 'instagram', scopes: [] }]);
  const home = await mkdtemp(path.join(tmpdir(), 'ig-'));
  const events = [];
  const c = createConnections({ home, rootDir: home, tree: { nodes: async () => [{ id: 'm', name: '示例', template: 'demo' }] }, skills: { templateManifest: async () => ({ config: { name: '示例模板', connections: ['instagram'] } }) }, events: { emit: (t, d) => events.push([t, d]) }, platformUses: [], fetch: async () => me() });
  const ask = async (method, route, data, marked = true) => {
    let reply;
    await c.handle({ req: { method, headers: { host: '127.0.0.1', ...(marked && { 'x-catbox': '1' }) } }, url: new URL(`http://127.0.0.1/api/connections${route}`), send: (status, j) => { reply = { status, j }; }, body: async () => data });
    return reply;
  };
  const row = async () => (await ask('GET', '')).j.list.find(x => x.id === 'instagram');
  try {
    let r = await row();
    assert.equal(r.connected, false); assert.equal(r.removable, false); assert.equal(r.users[0].byName, '示例模板');
    assert.equal((await ask('POST', '/key', { id: 'instagram', key: KEY }, false)).status, 403);
    assert.equal((await ask('GET', '/token?id=instagram', null, false)).status, 403);
    assert.equal((await ask('POST', '/key', { id: 'bilibili', key: KEY })).status, 400);
    assert.equal((await ask('GET', '/token?id=instagram')).status, 400);
    assert.deepEqual((await ask('POST', '/key', { id: 'instagram', key: KEY })).j, { ok: true, account: 'demo_user' });
    assert.ok(events.some(([t]) => t === 'connections'));
    r = await row();
    assert.equal(r.connected, true); assert.equal(r.account, 'demo_user'); assert.equal(JSON.stringify(r).includes(KEY), false);
    assert.equal((await ask('GET', '/token?id=instagram')).j.access_token, KEY);
    assert.equal((await ask('POST', '/remove', { id: 'instagram' })).status, 400, '还有对话在用，要确认');
    assert.equal((await ask('POST', '/remove', { id: 'instagram', force: true })).status, 200);
    assert.equal((await row()).connected, false);
  } finally { await rm(home, { recursive: true, force: true }); }
});
