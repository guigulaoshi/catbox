// 设备被移除以后清掉存着的对话（web/wipe.js、web/sw.js、web/outbox.js、lib/devices.mjs）：清什么留什么、离线缓存不写回来、过多久都说得出原因。整条走一遍的在 ui-device-wipe.push.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import https from 'node:https';
import path from 'node:path';
import vm from 'node:vm';
import { createDevices } from '../lib/devices.mjs';
import { selfTls } from '../lib/tls.mjs';
import { shellBox } from './_shell.mjs';
import { createOutbox } from '../web/outbox.js';

const read = f => readFile(new URL(`../web/${f}`, import.meta.url), 'utf8');
const ORIGIN = 'https://box.test', MARK = 'catbox-wiped';

test('留下的只有草稿、没交的和不含对话内容的设置；没登记的一律清', async () => {
  const src = (await read('wipe.js')).replace(/^import .*$/gm, '');
  const { keeps, program } = await import(`data:text/javascript,${encodeURIComponent(src)}`);
  for (const k of ['catbox-draft:aa', 'catbox.lostDrafts', 'catbox.write.rescue:doc:u|稿.md', 'kidstudy.draft./x', 'cupcat.cues.v1', 'catbox.wechat.newContact:/x', 'catbox.lang', 'catbox.tone', 'catbox.showHidden', 'vibecut-keys', 'catbox-wiped']) assert.ok(keeps(k), k);
  for (const k of ['catbox-items', 'catbox-items:aa', 'catbox-said:aa', 'catbox-ahead:aa', 'catbox-lit', 'catbox.tune.aa', 'catbox.tab.aa', 'catbox.pick', 'catbox.lastView', 'catbox.seenDone', 'catbox.closed', 'catbox.uids', 'catbox.usageCache', 'catbox-todo-open', 'cupcat.details.v1|a', 'cupcat-skills-cache', '以后新加的']) assert.ok(!keeps(k), k);
  for (const p of ['/', '/shell.js', '/term/chat', '/term/chat.js', '/raw/catbox/tabs/write/index.html', '/theme.css']) assert.ok(program(ORIGIN + p), p);
  for (const p of ['/api/tree', '/term/api/agent/image?id=aa', '/raw/aa/.catbox/tabs/x/index.html', '/raw/catbox/tabs/dev/index.html?id=aa', '/svc/99/a.js', '/raw/catbox/chats/x.md']) assert.ok(!program(ORIGIN + p), p);
});

// 离线缓存那一层放进假的浏览器里：marks 是有没有「被移除」的记号，net 是电脑怎么回
async function worker(net) {
  const clock = { ahead: 0 }, Clock = class extends Date { static now() { return Date.now() + clock.ahead; } };
  const on = {}, rows = new Map(), marks = new Set(), timers = [], href = k => new URL(typeof k === 'string' ? k : k.url, ORIGIN).href;
  const cache = { match: async k => rows.get(href(k))?.clone(), put: async (k, r) => void rows.set(href(k), r), delete: async k => rows.delete(href(k)), keys: async () => [...rows.keys()].map(url => ({ url })) };
  const self = { location: { origin: ORIGIN }, navigator: {}, addEventListener: (t, f) => (on[t] ||= []).push(f), skipWaiting() {}, clients: { claim: async () => {}, matchAll: async () => [] } };
  const fetch = async r => { const res = await net(new URL(typeof r === 'string' ? r : r.url, ORIGIN)); if (!res) throw new TypeError('断了'); Object.defineProperty(res, 'type', { value: 'basic' }); return res; };
  vm.runInNewContext(await read('sw.js'), { self, caches: { open: async () => cache, match: cache.match, has: async k => marks.has(k) }, fetch, URL, Response, Headers, AbortSignal, setTimeout: (f, ms) => timers.push({ f, ms }), clearTimeout() {}, console, Promise, Date: Clock });
  const fire = async (type, e = {}) => { const wait = []; for (const f of on[type]) f({ ...e, waitUntil: p => wait.push(p), ports: [] }); await Promise.all(wait); };
  // 回 { res 回给页面的, saved 等它存完 }
  const ask = (p, mode = 'cors') => { let out; const wait = []; for (const f of on.fetch) f({ request: { url: ORIGIN + p, method: 'GET', mode, destination: '', headers: new Headers() }, respondWith: r => { out = r; }, waitUntil: x => wait.push(x) }); return { res: Promise.resolve(out), saved: async () => { await out; await Promise.all(wait); } }; };
  return { rows, marks, timers, clock, ask, fire, wipe: () => fire('message', { data: { catbox: 'wipe' } }) };
}
const json = x => new Response(JSON.stringify(x), { headers: { 'Content-Type': 'application/json' } });
const nextMs = async () => { for (const t = Date.now(); Date.now() === t;) await new Promise(r => setImmediate(r)); };

test('离线缓存：清掉以后，正在路上的、记号还在时来的都不写回去；撤了记号又照常存；程序文件留着', async () => {
  let free; const gate = new Promise(r => { free = r; });
  const w = await worker(async u => { if (u.pathname === '/api/slow') await gate; return u.pathname.endsWith('.js') ? new Response('1', { headers: { 'Content-Type': 'text/javascript' } }) : json({ say: '机密' }); });
  for (const p of ['/api/todos', '/raw/aa/x.md', '/shell.js']) await w.ask(p).saved();
  assert.equal(w.rows.size, 3);
  const slow = w.ask('/api/slow');   // 清之前就去要的
  w.marks.add(MARK);
  await w.wipe();
  assert.deepEqual([...w.rows.keys()], [`${ORIGIN}/shell.js`]);
  await w.ask('/api/todos').saved();
  w.marks.delete(MARK);   // 重新连上了：清之前要的那份这时才回来，照样不存
  free(); await slow.saved();
  assert.deepEqual([...w.rows.keys()], [`${ORIGIN}/shell.js`]);
  await nextMs();
  await w.ask('/api/todos').saved();
  assert.ok(w.rows.has(`${ORIGIN}/api/todos`));
});

test('离线缓存：页面要了、还没真去取的工夫里被清掉：取回来的照样不存', async () => {
  let free, began; const gate = new Promise(r => { free = r; }), gone = new Promise(r => { began = r; });
  const w = await worker(async u => { if (u.pathname === '/api/slow') { began(); await gate; } return json({ say: '机密' }); });
  const slow = w.ask('/api/slow');
  w.clock.ahead = 50; await gone;       // 准备了一阵才真去取
  w.clock.ahead = 20; w.marks.add(MARK); await w.wipe(); w.marks.delete(MARK);   // 清的时刻落在「来要」和「真去取」之间
  free(); await slow.saved();
  assert.deepEqual([...w.rows.keys()], []);
  w.clock.ahead = 100; await w.ask('/api/todos').saved(); assert.ok(w.rows.has(`${ORIGIN}/api/todos`), '以后要的照常存');
});

test('离线缓存：攒着等到点补存的那份，清掉以后不再补', async () => {
  const w = await worker(async () => json({ say: '机密' }));
  await w.ask('/api/todos').saved(); await w.ask('/api/todos').saved();   // 第二份太密，攒着
  w.marks.add(MARK); await w.wipe(); w.marks.delete(MARK);
  for (const t of w.timers) await t.f();
  await w.ask('/shell.js').saved();   // 排在前面的都写完了
  assert.ok(!w.rows.has(`${ORIGIN}/api/todos`));
});

test('离线缓存：记号在时打开页面，电脑在就用它的，断了、出错、没回音都给说明页，不拿存着的；换了新版接着清', async () => {
  let mode = 'up';
  const w = await worker(u => (mode === 'up' ? new Response('登录页', { headers: { 'Content-Type': 'text/html', 'X-Catbox-Missing': '1' } }) : mode === '502' ? new Response('坏网关', { status: 502 }) : mode === 'hang' && u.pathname === '/' ? new Promise(() => {}) : null));
  w.rows.set(`${ORIGIN}/`, new Response('存着的外壳')); w.rows.set(`${ORIGIN}/api/tree`, json({ nodes: [] }));
  w.marks.add(MARK);
  await w.fire('activate');
  assert.ok(!w.rows.has(`${ORIGIN}/api/tree`), '上次没清完的，这一层重起时接着清');
  assert.equal(await (await w.ask('/', 'navigate').res).text(), '登录页');
  for (mode of ['down', '502', 'hang']) {
    w.timers.length = 0;
    const r = w.ask('/?boot=1', 'navigate').res;
    if (mode === 'hang') { while (!w.timers.some(t => t.ms === 4000)) await new Promise(x => setImmediate(x)); for (const t of w.timers.splice(0)) t.f(); }
    const res = await r, text = await res.text();
    assert.equal(res.status, 503); assert.match(text, /已经从电脑上移除/); assert.match(text, /removed on your computer/); assert.doesNotMatch(text, /存着的外壳/);
  }
});

test('待交箱：预存的稿子清掉；改过没交的、离线新建的那段、要发的话都留着', async () => {
  const rows = new Map(), store = { all: async () => Object.fromEntries(rows), put: async (k, v) => void rows.set(k, v), del: async k => void rows.delete(k) };
  const off = async () => { throw new Error('没连上'); }, box = createOutbox({ store, get: off, post: off });
  await box.adopt({ uid: 'u1', id: 'aa', path: '稿.md' }, '电脑上的稿');
  await box.adopt({ uid: 'u2', id: 'bb', path: '稿.md' }, '原来的'); await box.edit({ uid: 'u2', id: 'bb', path: '稿.md' }, '改过没交');
  const made = await box.newChat({ name: '新的', docs: [{ path: '口播.md', name: '口播' }] });
  await box.say({ id: 'aa', text: '没交的话' });
  const was = box.waiting().length;
  await box.forget();
  assert.equal(box.waiting().length, was);
  assert.deepEqual([...rows.keys()].filter(k => k.startsWith('doc:')).sort(), ['doc:u2|稿.md', `doc:${made.uid}|口播.md`].sort());
});

test('移除过的设备隔了大半年再连上，也说得出是被移除的；一年以后、没移除过的不说', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'wipe-'));
  try {
    let t = Date.now();
    const d = createDevices({ file: path.join(top, 'devices.json'), now: () => t });
    const a = await d.pair(d.newCode(), '手机'), b = await d.pair(d.newCode(), '平板');
    await d.remove((await d.check(a)).id);
    t += 300 * 86400e3;
    assert.deepEqual([await d.whyOut(a), await d.whyOut(b), await d.whyOut('f'.repeat(64))], ['removed', '', '']);
    t += 100 * 86400e3;
    assert.equal(await d.whyOut(a), '');
  } finally { await rm(top, { recursive: true, force: true }); }
});

test('没配对的拿得到清对话要用的几个程序文件，外壳本身拿不到', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'wipe-tls-')), s = await shellBox([{ id: 'a', name: '甲' }], { tls: await selfTls(top), sitePort: 4596 });
  try {
    await new Promise(r => s.box.site.listen(0, '127.0.0.1', r));
    const code = p => new Promise((ok, no) => https.get({ host: '127.0.0.1', port: s.box.site.address().port, path: p, rejectUnauthorized: false }, r => { r.resume(); ok(r.statusCode); }).on('error', no));
    for (const p of ['/pair.js', '/wipe.js', '/outbox.js', '/android-bridge.js', '/sw.js']) assert.equal(await code(p), 200, p);
    for (const p of ['/shell.js', '/api/tree']) assert.equal(await code(p), 403, p);
  } finally { s.box.site.closeAllConnections(); s.box.site.close(); await s.close(); await rm(top, { recursive: true, force: true }); }
});
