// 离线缓存（web/sw.js）的规矩：现拼的脚本不当成没变；对话整段记录不存、没了的对话清干净；超量时留住平台自己的；补存时换了版本不标错
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const code = await readFile(new URL('../web/sw.js', import.meta.url), 'utf8'), ORIGIN = 'https://box.test';
// timers：给了就不真计时，由测试 tick(毫秒) 拨到那一刻
async function worker(net, rows = new Map(), timers = null, { onLine = true, said = [], marks = new Set() } = {}) {
  const on = {}, asked = [];
  const url = k => new URL(typeof k === 'string' ? k : k.url, ORIGIN).href;
  const read = [];
  const cache = { match: async k => { read.push(url(k)); return rows.get(url(k))?.clone(); }, put: async (k, r) => { const u = url(k); rows.delete(u); rows.set(u, r); }, delete: async k => rows.delete(url(k)), keys: async () => [...rows.keys()].map(u => ({ url: u })) };
  const self = { location: { origin: ORIGIN }, navigator: { onLine }, addEventListener: (t, f) => (on[t] ||= []).push(f), skipWaiting() {}, clients: { claim: async () => {}, matchAll: async () => [{ postMessage: m => said.push(m.catbox) }] } };
  const fetch = async r => { const u = new URL(typeof r === 'string' ? r : r.url, ORIGIN); asked.push(u.pathname); const res = await net(u); if (!res) throw new TypeError('断了'); Object.defineProperty(res, 'type', { value: 'basic' }); const clone = res.clone.bind(res); res.clone = () => { const c = clone(); Object.defineProperty(c, 'type', { value: 'basic' }); return c; }; return res; };
  vm.runInNewContext(code, { self, caches: { open: async () => cache, match: cache.match, has: async k => marks.has(k) }, fetch, URL, Response, Headers, AbortSignal, setTimeout: (f, ms) => (timers ? timers.push({ f, ms }) : setTimeout(f, ms).unref()), clearTimeout, console, Promise, Date });
  const fire = async (type, e) => { const wait = []; for (const f of on[type]) f({ ...e, waitUntil: p => wait.push(p), ports: [] }); await Promise.all(wait); };
  const get = async (p, dest = '', mode = 'cors', after = true, heads = {}) => {
    let out; const wait = [];
    for (const f of on.fetch) f({ request: { url: ORIGIN + p, method: 'GET', mode, destination: dest, headers: new Headers(heads) }, respondWith: r => { out = r; }, waitUntil: x => wait.push(x) });
    const res = out ? await out : null; if (after) await Promise.all(wait); return res;
  };
  return { rows, asked, read, get, cache, stamp: c => fire('message', { data: { catbox: 'stamp', code: c } }), keep: urls => fire('message', { data: { catbox: 'keep', urls } }), activate: () => fire('activate', {}), offline: off => fire('message', { data: { catbox: 'net', off } }) };
}
// 到下一毫秒：分得出谁先去要的
const nextMs = async () => { for (const t = Date.now(); Date.now() === t;) await new Promise(r => setImmediate(r)); };
const js = (text, head = {}) => new Response(text, { headers: { 'Content-Type': 'text/javascript', ...head } });

test('模板服务的脚本没变不再问；现拼的（X-Catbox-Live）每次都是新的', async () => {
  let n = 0;
  const w = await worker(u => (u.pathname === '/svc/99/live.js' ? js(`v${++n}`, { 'X-Catbox-Live': '1' }) : js('静态')));
  await w.stamp({ shell: 's', chat: 'c', tpl: 't', ports: [99] });
  for (const want of ['v1', 'v2']) assert.equal(await (await w.get('/svc/99/live.js')).text(), want);
  await w.get('/svc/99/a.js'); await w.get('/svc/99/a.js');
  assert.equal(w.asked.filter(p => p === '/svc/99/a.js').length, 1);
});

test('/i18n.js 平时不带 ?t= 走缓存一趟不跑；切换语言带 ?t= 立刻刷新缓存并供后续与离线使用', async () => {
  let lang = 'zh', up = true;
  const w = await worker(u => (!up ? null : u.pathname === '/i18n.js' ? js(`window.CATBOX_LANG=${JSON.stringify(lang)};`) : js('静态')));
  await w.stamp({ shell: 's', chat: 'c' });
  assert.match(await (await w.get('/i18n.js')).text(), /"zh"/);
  lang = 'en';
  const before = w.asked.filter(p => p === '/i18n.js').length;
  assert.match(await (await w.get('/i18n.js')).text(), /"zh"/, '没带 ?t= 且代码没变时一趟不跑');
  assert.equal(w.asked.filter(p => p === '/i18n.js').length, before);
  assert.match(await (await w.get('/i18n.js?t=1')).text(), /"en"/, '切换语言带 ?t= 立刻拉取最新');
  assert.match(await (await w.get('/i18n.js')).text(), /"en"/, '刷新缓存后无参访问即得新语言');
  up = false;
  assert.match(await (await w.get('/i18n.js')).text(), /"en"/, '离线时照样拿最新存下的 /i18n.js');
});

test('navigator.onLine 卡在 false 但真实网络可达时，不锁死在旧缓存（Issue #31）', async () => {
  let n = 0;
  const w = await worker(u => (u.pathname === '/api/demo' ? new Response(`v${++n}`, { headers: { 'Content-Type': 'text/plain' } }) : js('静态')));
  assert.equal(await (await w.get('/api/demo')).text(), 'v1');
  // 模拟安卓 WebView 切网后 self.navigator.onLine 持续假阴性，但服务端实际可达
  const w2 = await worker(u => (u.pathname === '/api/demo' ? new Response(`v${++n}`, { headers: { 'Content-Type': 'text/plain' } }) : js('静态')), w.rows, null, { onLine: false });
  assert.equal(await (await w2.get('/api/demo')).text(), 'v2');
});

test('对话整段记录不进缓存，以前存下的清掉；对话没了，它在 /term/api/ 下存的也清', async () => {
  const tree = ids => new Response(JSON.stringify({ nodes: ids.map(id => ({ id, dir: `/d/${id}` })) }), { headers: { 'Content-Type': 'application/json' } });
  let ids = ['catbox', 'a'];
  const w = await worker(u => (u.pathname === '/api/tree' ? tree(ids) : new Response('图', { headers: { 'Content-Type': 'image/png' } })));
  assert.equal(await w.get('/term/api/agent/snapshot?id=a&last=80'), null, '不经这一层');
  w.rows.set(`${ORIGIN}/term/api/agent/snapshot?id=a&last=80`, js('正文'));
  await w.activate();
  assert.ok(![...w.rows.keys()].some(k => k.includes('snapshot')));
  await w.get('/api/tree'); await w.get('/term/api/agent/image?id=a&path=/x.png', 'image');
  assert.ok([...w.rows.keys()].some(k => k.includes('agent/image')));
  ids = ['catbox'];
  await w.get('/api/tree');
  assert.ok(![...w.rows.keys()].some(k => k.includes('id=a')));
});

test('存得太多时先删别的，外壳和对话页的脚本留着', async () => {
  const w = await worker(() => js('x'));
  await w.cache.put('/term/chat.js', js('对话页')); await w.cache.put('/shell.js', js('外壳'));
  for (let i = 0; i < 1505; i++) await w.cache.put(`/raw/a/${i}.html`, js('x'));
  await w.get('/raw/a/new.html');
  const left = [...w.rows.keys()];
  assert.ok(left.length <= 1500);
  assert.ok(left.includes(`${ORIGIN}/term/chat.js`) && left.includes(`${ORIGIN}/shell.js`));
});

test('补存到一半换了版本：下到的旧内容不标成新版', async () => {
  let w; w = await worker(async u => { if (u.pathname === '/term/chat.js') await w.stamp({ chat: 'new' }); return js('旧内容'); });
  await w.stamp({ chat: 'old' });
  await w.keep(['/term/chat.js']);
  assert.equal((await w.cache.match('/term/chat.js')).headers.get('X-Catbox-Tag'), 'old');
});

test('对话删掉前发出去、删完才回来的旧清单和旧内容，不再存回来；上一份清单丢了也照样清', async () => {
  const tree = ids => new Response(JSON.stringify({ nodes: ids.map(id => ({ id, dir: `/d/${id}` })) }), { headers: { 'Content-Type': 'application/json' } });
  let ids = ['catbox', 'a'], gate = null;
  const w = await worker(async u => { const res = u.pathname === '/api/tree' ? tree(ids) : new Response('秘密', { headers: { 'Content-Type': 'text/markdown' } }); if (gate) await gate; return res; });
  const has = () => [...w.rows.keys()].filter(k => /\/raw\/a\/|\/d\/a/.test(decodeURIComponent(k)));
  await w.get('/api/tree'); await w.get('/raw/a/n.md'); await w.get('/api/file/read?path=/d/a/n.md');
  assert.equal(has().length, 2);
  let go; gate = new Promise(r => { go = r; });
  const late = [w.get('/api/tree'), w.get('/raw/a/n.md'), w.get('/api/file/read?path=/d/a/n.md')];
  await new Promise(r => setImmediate(r));
  gate = null; ids = ['catbox'];
  await nextMs();
  await w.cache.delete('/api/tree');
  await w.get('/api/tree');
  assert.deepEqual(has(), []);
  go(); await Promise.all(late);
  assert.deepEqual(has(), []);
  assert.deepEqual((await (await w.cache.match('/api/tree')).json()).nodes.map(n => n.id), ['catbox']);
  await w.get('/raw/b/x.md');
  assert.ok([...w.rows.keys()].some(k => k.includes('/raw/b/')), '别的照存');
});

const treeOf = nodes => new Response(JSON.stringify({ nodes }), { headers: { 'Content-Type': 'application/json' } });
const names = w => [...w.rows.keys()].map(k => decodeURIComponent(k.slice(ORIGIN.length)));

test('离线也打得开无痕对话的页面外壳：跟别的对话用同一份', async () => {
  let up = true;
  const w = await worker(u => (up ? (u.pathname === '/api/tree' ? treeOf([{ id: 'catbox' }, { id: 'h', dir: '/d/h', hidden: true }]) : new Response('对话页', { headers: { 'Content-Type': 'text/html' } })) : null));
  await w.get('/api/tree'); await w.get('/term/chat?id=a&tone=dark&lang=zh', '', 'navigate');
  up = false;
  const r = await w.get('/term/chat?id=h&tone=dark&lang=zh&hidden=1', '', 'navigate');
  assert.equal(await r.text(), '对话页');
});

test('这一层被系统收掉再起来，还认得哪些是无痕对话：它们的东西照样不存', async () => {
  const net = u => (u.pathname === '/api/tree' ? treeOf([{ id: 'catbox' }, { id: 'h', dir: '/d/h', hidden: true }]) : new Response('秘密', { headers: { 'Content-Type': 'text/markdown' } }));
  const a = await worker(net); await a.get('/api/tree');
  const b = await worker(net, a.rows);
  await b.get('/raw/h/n.md'); await b.get('/api/file/read?path=/d/h/n.md'); await b.keep(['/api/files?id=h']);
  assert.deepEqual(names(b), ['/api/tree']);
});

test('目录名开头一样的别的对话照常存；Windows 的反斜杠路径也认得出是无痕的', async () => {
  let nodes = [{ id: 'catbox' }, { id: 'h', dir: '/d/日记', hidden: true }, { id: 'n', dir: '/d/日记本' }, { id: 'wh', dir: 'C:\\d\\记', hidden: true }, { id: 'old', dir: '/d/旅' }, { id: 'olds', dir: '/d/旅行' }];
  const w = await worker(u => (u.pathname === '/api/tree' ? treeOf(nodes) : u.pathname === '/api/sum' ? new Response('{"at":"/d/旅行/a"}', { headers: { 'Content-Type': 'application/json' } }) : new Response('字', { headers: { 'Content-Type': 'text/markdown' } })));
  await w.get('/api/tree'); await nextMs();
  for (const p of ['/d/日记/a.md', '/d/日记', '/d/日记本/a.md', 'C:\\d\\记\\a.md', 'C:/d/记/a.md', 'C:\\d\\记事\\a.md', '/d/旅/a.md', '/d/旅行/a.md']) await w.get(`/api/file/read?path=${encodeURIComponent(p)}`);
  await w.get('/api/sum');
  const read = () => names(w).filter(k => k.startsWith('/api/file/')).map(k => k.split('path=')[1]);
  assert.deepEqual(read(), ['/d/日记本/a.md', 'C:\\d\\记事\\a.md', '/d/旅/a.md', '/d/旅行/a.md']);
  nodes = nodes.filter(n => n.id !== 'old');   // 「旅」没了，「旅行」的不受牵连
  await w.get('/api/tree');
  assert.deepEqual(read(), ['/d/日记本/a.md', 'C:\\d\\记事\\a.md', '/d/旅行/a.md']);
  assert.ok(names(w).includes('/api/sum'));
});

test('正在路上时清掉过对话、没存进去的接口：下一份马上照存，不等半分钟', async () => {
  let nodes = [{ id: 'catbox' }, { id: 'h', dir: '/d/h' }], gate = null;
  const w = await worker(async u => { if (u.pathname === '/api/tree') return treeOf(nodes); if (gate) await gate; return new Response('{"todos":[]}', { headers: { 'Content-Type': 'application/json' } }); });
  await w.get('/api/tree'); await nextMs();
  let go; gate = new Promise(r => { go = r; });
  const late = w.get('/api/dev/todos');
  await nextMs(); nodes = nodes.map(n => (n.id === 'h' ? { ...n, hidden: true } : n));
  await w.get('/api/tree');
  go(); await late;
  assert.ok(!names(w).includes('/api/dev/todos'));
  await nextMs();
  await w.get('/api/dev/todos');
  assert.ok(names(w).includes('/api/dev/todos'));
});

test('有无痕对话时存左栏清单不反复全扫：只在新变成无痕那次扫一遍，提到它的汇总和同时在取的接口照存', async () => {
  let nodes = [{ id: 'catbox' }, { id: 'h', dir: '/d/h', hidden: true }, { id: 'n', dir: '/d/n' }], gate = null;
  const w = await worker(async u => { if (u.pathname === '/api/tree') return treeOf(nodes); if (gate) await gate; return new Response('{"todos":[{"owner":"h"},{"owner":"n"}]}', { headers: { 'Content-Type': 'application/json' } }); });
  await w.get('/api/tree'); await nextMs();
  await w.get('/api/dev/todos');
  let go; gate = new Promise(r => { go = r; });
  const late = w.get('/api/schedules');
  w.read.length = 0;
  await w.get('/api/tree');
  assert.ok(!w.read.some(k => k.includes('/api/dev/todos')), '没人新变成无痕：不翻别的存货');
  go(); await late;
  assert.deepEqual(names(w).filter(k => k !== '/api/tree').sort(), ['/api/dev/todos', '/api/schedules']);
  for (const k of ['/api/dev/todos', '/api/schedules']) assert.deepEqual(await (await w.rows.get([...w.rows.keys()].find(x => x.endsWith(k))).clone()).json(), { todos: [{ owner: 'n' }] }, '无痕对话的那几条不存');
  await nextMs(); gate = null; nodes = nodes.map(n => (n.id === 'n' ? { ...n, hidden: true } : n));
  await w.get('/api/tree');
  assert.deepEqual(names(w), ['/api/tree'], '新变成无痕的：扫一遍，提到它的清掉');
});

test('网页版密码和临时令牌的回应不进缓存', async () => {
  const w = await worker(() => new Response('{"password":"p","token":"t"}', { headers: { 'Content-Type': 'application/json' } }));
  for (const p of ['/api/devices/web', '/api/connections/token?id=google']) await w.get(p);
  await w.get('/api/dev/todos');
  assert.deepEqual(names(w), ['/api/dev/todos']);
});

test('/api/file/read 不走 30 秒节流：同名文件刚改过，紧接着再读立刻更新缓存', async () => {
  let n = 0;
  const w = await worker(() => new Response(`v${++n}`, { headers: { 'Content-Type': 'text/plain' } }));
  const p = `/api/file/read?path=${encodeURIComponent('/d/a/n.md')}`;
  await w.get(p);
  await w.get(p);
  assert.equal(await (await w.cache.match(p)).text(), 'v2');
});

test('汇总接口剔除无痕对话：覆盖 /api/sync(chat)、/api/runs(from)、/api/tokens(byId)', async () => {
  const nodes = [{ id: 'catbox', dir: '/d/catbox' }, { id: 'h', dir: '/d/h', hidden: true }, { id: 'n', dir: '/d/n' }];
  const replies = {
    '/api/sync': { items: [{ chat: 'h', text: '密' }, { chat: 'n', text: '明' }] },
    '/api/runs': { runs: [{ id: 'r1', from: 'h', name: '密进程' }, { id: 'r2', from: 'n', name: '明进程' }], orphans: [] },
    '/api/tokens': { grandTotal: { total: 300 }, byId: { h: { own: { total: 100 } }, n: { own: { total: 200 } } } },
  };
  const w = await worker(u => (u.pathname === '/api/tree' ? treeOf(nodes) : new Response(JSON.stringify(replies[u.pathname]), { headers: { 'Content-Type': 'application/json' } })));
  await w.get('/api/tree');
  await nextMs();
  for (const p of Object.keys(replies)) await w.get(p);
  assert.deepEqual(await (await w.cache.match('/api/sync')).json(), { items: [{ chat: 'n', text: '明' }] });
  assert.deepEqual(await (await w.cache.match('/api/runs')).json(), { runs: [{ id: 'r2', from: 'n', name: '明进程' }], orphans: [] });
  assert.deepEqual(await (await w.cache.match('/api/tokens')).json(), { grandTotal: { total: 300 }, byId: { n: { own: { total: 200 } } } });
});

// 让排着的异步都走完
const flush = async () => { for (let i = 0; i < 20; i++) await new Promise(r => setImmediate(r)); };
// 网可以拨：fast 马上回，slow 挂着等 go()，hang 一直不回，cut 连不上；ping 单独拨
async function dial() {
  const at = { page: 'fast', ping: 'fast' }, timers = []; let n = 0, go;
  const gate = new Promise(r => { go = r; });
  const w = await worker(async u => {
    const how = u.pathname === '/api/ping' ? at.ping : u.pathname.startsWith('/svc/') ? at.page : at.api || 'fast';
    if (how === 'cut') return null;
    if (how === 'hang') await new Promise(() => {});
    if (how === 'slow') await gate;
    return new Response(u.pathname === '/api/ping' ? '{}' : `v${++n}`, { headers: { 'Content-Type': 'text/html' } });
  }, new Map(), timers);
  // 拨到第几毫秒：这时候该响的都响
  const tick = async ms => { for (const t of timers.splice(0)) if (t.ms <= ms) t.f(); else timers.push(t); await flush(); };
  return { w, at, tick, go };
}
const got = p => { const x = { text: '' }; void p.then(async r => { x.text = await r.text(); }, () => { x.text = '出错'; }); return x; };

test('模板服务的页慢、电脑还在：接口照样要新的，不拿存货；慢的那页也等到真的', async () => {
  const { w, at, tick, go } = await dial();
  await w.get('/svc/99/'); await w.get('/api/x');   // v1、v2
  at.page = 'slow';
  const page = got(w.get('/svc/99/', '', 'navigate'));
  await flush(); await tick(4000);
  assert.equal(page.text, '', '电脑在：接着等');
  assert.equal(await (await w.get('/api/x')).text(), 'v3');
  go(); await flush();
  assert.equal(page.text, 'v4');
});

test('模板服务卡死、电脑还在：页面从头等到二十五秒就给存着的；接口不拿旧的', async () => {
  const { w, at, tick } = await dial();
  await w.get('/svc/99/'); await w.get('/svc/99/api/x');
  at.page = 'hang';
  const page = got(w.get('/svc/99/', '', 'navigate', false)), api = got(w.get('/svc/99/api/x', '', 'cors', false));
  await flush(); await tick(12000);
  assert.equal(page.text, '', '电脑在：先等着');
  await tick(25000);
  assert.deepEqual([page.text, api.text], ['v1', '']);
});

test('接口过了十二秒没回、电脑还在：接着等新的；只是这一次断了就再取一次', async () => {
  const { w, at, tick, go } = await dial();
  await w.get('/api/x');
  at.api = 'slow';
  const slow = got(w.get('/api/x'));
  await flush(); await tick(12000);
  assert.equal(slow.text, '');
  go(); await flush();
  assert.match(slow.text, /^v[23]$/, '等到的是新的（等满十二秒会另发一次，谁先回用谁的）');
  at.api = 'cut';
  await assert.rejects(w.get('/api/x'), /断了/, '电脑在、接口没读到：照实说，不给旧的');
});

test('接口那条连接断了、等不来回音（手机睡醒、换了网）：电脑还在就另发一次；存没存过都一样，只多发一次', async () => {
  for (const kept of [true, false]) {
    const { w, at, tick } = await dial();
    if (kept) await w.get('/api/x');
    at.api = 'hang';
    const stuck = got(w.get('/api/x', '', 'cors', false));
    await flush();
    at.api = 'fast';   // 新开的连接是好的，挂住的那次一直不回
    const n = w.asked.filter(p => p === '/api/x').length;
    await tick(11999);
    assert.equal(stuck.text, '', '没到十二秒不另发');
    await tick(12000);
    assert.equal(stuck.text, kept ? 'v2' : 'v1', kept ? '存过的' : '没存过的');
    assert.equal(w.asked.filter(p => p === '/api/x').length, n + 1);
  }
});

test('电脑真连不上：连接被拒的马上给存货；一直没回音的，页面等到四秒，后面的接口不再等；电脑回来马上是新的', async () => {
  const { w, at, tick } = await dial();
  await w.get('/svc/99/'); await w.get('/api/x');
  Object.assign(at, { page: 'cut', api: 'cut', ping: 'cut' });
  assert.equal(await (await w.get('/api/x')).text(), 'v2');
  assert.equal(await (await w.get('/svc/99/', '', 'navigate')).text(), 'v1');
  Object.assign(at, { page: 'fast', api: 'fast', ping: 'fast' });
  await w.get('/svc/99/');
  Object.assign(at, { page: 'hang', api: 'hang' });
  const page = got(w.get('/svc/99/', '', 'navigate'));
  await flush(); at.ping = 'cut'; await tick(4000);
  assert.equal(page.text, 'v3', '电脑也没回音：四秒就给存着的页');
  const api = got(w.get('/api/x', '', 'cors', false)); await flush();   // 后台那次还挂着，不等它
  assert.equal(api.text, 'v2', '已经问出连不上：接口不用再等');
});

test('电脑一直没回音：外壳刚打开时，左栏清单一问出来不在就给存着的（带 kept 记号），不等满十二秒——外壳只等十五秒；电脑在的照样等新的', async () => {
  const timers = []; let hang = false, ping = 'ok', letGo;
  const tree = v => new Response(JSON.stringify({ v, nodes: [{ id: 'catbox', dir: '/c' }] }), { headers: { 'Content-Type': 'application/json' } });
  const w = await worker(async u => (u.pathname === '/api/ping' ? (ping === 'ok' ? new Response('{}') : null) : hang ? new Promise(r => { letGo = () => r(tree(2)); }) : tree(1)), new Map(), timers);
  const tick = async ms => { for (const t of timers.splice(0)) if (t.ms <= ms) t.f(); else timers.push(t); for (let i = 0; i < 20; i++) await new Promise(r => setImmediate(r)); };
  await w.get('/api/tree'); timers.length = 0;
  hang = true;
  let out = null; void w.get('/api/tree', '', 'cors', false).then(async r => { out = await r.json(); });
  await tick(0); await tick(1000);
  assert.equal(out, null, '电脑有回音：接着等新的');
  letGo(); await tick(0);
  assert.deepEqual([out.v, out.kept], [2, undefined]);
  timers.length = 0; ping = 'cut'; out = null; const first = { 'X-Catbox-First': '1' };
  void w.get('/api/tree', '', 'cors', false, first).then(async r => { out = await r.json(); });
  await tick(0); await tick(1000);
  assert.deepEqual([out?.v, out?.kept], [2, true], '没回音：当场给存着的');
  // 外壳手上已经有清单的：网慢（心跳也慢）时等新的，不塞旧的给它
  ping = 'ok'; hang = false; await w.get('/api/tree'); hang = true; timers.length = 0; ping = 'cut'; out = null;
  void w.get('/api/tree', '', 'cors', false).then(async r => { out = await r.json(); });
  await tick(0); await tick(1000); assert.equal(out, null, '还等着');
  letGo(); await tick(0); assert.deepEqual([out?.v, out?.kept], [2, undefined], '等到的是新的');
});

test('接口短时间里连着变：不一直写，但最后一次改动留得住——到点补存，马上断网也拿得到', async () => {
  let n = 0, up = true; const timers = [];
  const w = await worker(u => (up ? new Response(JSON.stringify({ model: `m${++n}` }), { headers: { 'Content-Type': 'application/json' } }) : null), new Map(), timers);
  const ask = async () => (await (await w.get('/api/chat/model?id=a')).json()).model;
  const kept = async () => { const r = [...w.rows].find(([k]) => k.includes('/api/chat/model')); return JSON.parse(await r[1].clone().text()).model; };
  await ask(); await nextMs(); await ask(); await nextMs(); await ask();
  assert.equal(await kept(), 'm1', '短时间里只写一次');
  for (const t of timers.splice(0).filter(t => t.ms > 0 && t.ms <= 5000)) t.f();
  for (let i = 0; i < 1000 && await kept() !== 'm3'; i++) await new Promise(r => setImmediate(r));
  assert.equal(await kept(), 'm3', '到点补存的是最新那份');
  await nextMs(); await ask();
  up = false; await w.offline(true);
  assert.equal(await ask(), 'm4', '还没到点就断网：给的也是最新那份');
});

test('大文件边下边报「还连着」，小的不报；断在半路不出错', async () => {
  const said = [], big = new Uint8Array(70000);
  let fail;
  const w = await worker(u => new Response(u.pathname === '/raw/a/small.png' ? '小图' : u.pathname === '/raw/a/cut.png'
    ? new ReadableStream({ start(c) { c.enqueue(big); fail = () => c.error(new TypeError('断了')); } }) : big,
  { headers: { 'Content-Type': 'image/png', ...(u.pathname === '/raw/a/small.png' ? { 'Content-Length': '6' } : {}) } }), new Map(), null, { said });
  await w.get('/raw/a/small.png', 'image');
  assert.deepEqual(said, []);
  await w.get('/raw/a/big.png', 'image');
  assert.ok(said.includes('net-alive'));
  const cut = w.get('/raw/a/cut.png', 'image', 'cors', false);
  await cut; fail();
});
