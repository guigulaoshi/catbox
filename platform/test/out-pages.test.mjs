// 对话目录里的网页（core/out-pages.mjs）：声明的生成页面和它同文件夹里的照旧同源直出；别的转到一次性地址、带 CSP sandbox，
// 框里不给开；一次性地址只给同文件夹里网页用得上的文件，换口子、设备移除、瞎编的票都不认；外壳各端都交给系统浏览器
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { frameNav } from '../app/nav-guard.mjs';
import { createOutPages } from '../core/out-pages.mjs';
import { shellBox } from './_shell.mjs';
import { methodOf } from './_java.mjs';

const put = async (dir, files) => { for (const [f, text] of Object.entries(files)) { await mkdir(path.dirname(path.join(dir, f)), { recursive: true }); await writeFile(path.join(dir, f), text); } };
const page = '<!doctype html><script src="a.js"></script>';

test('/raw 的网页：声明的页面和同文件夹的照旧，别的隔离着给；一次性地址只给网页用得上的', async t => {
  const s = await shellBox([
    { id: 'a', name: '甲', tabs: [{ id: 'trip', name: '行程', file: '.catbox/tabs/trip/index.html' }, { id: 'dir', name: '目录页', url: '/raw/a/print/' }] },
    { id: 'b', name: '乙', tabs: [{ id: 'home', name: '首页', file: 'index.html' }] },
  ]);
  const get = (p, headers = {}) => fetch(s.base + p, { headers, redirect: 'manual' });
  const csp = r => r.headers.get('content-security-policy') || '';
  try {
    const a = path.join(s.top, 'a'), b = path.join(s.top, 'b');
    await put(a, { '.catbox/tabs/trip/index.html': page, '.catbox/tabs/trip/sub/more.html': page, '.catbox/tabs/other/index.html': page, 'print/index.html': page, 'print/b.html': page, '.catbox/history/x.html': page,
      'report/r e.html': page, 'report/a.js': 'window.ok=1', 'report/pic.png': 'x', 'report/data.json': '{}', 'report/notes.md': 'x', 'report/.hid/x.js': 'x', 'report/z.svg': '<svg xmlns="http://www.w3.org/2000/svg"/>', 'top.html': page, 'secret.js': 'x' });
    await put(b, { 'index.html': page, 'saved.html': page });
    let noLink = false;
    try { await symlink(path.join(a, 'secret.js'), path.join(a, 'report/link.js')); } catch (e) { if (process.platform !== 'win32') throw e; noLink = 'Windows 上没开开发者模式，建不了文件链接'; }
    for (const p of ['/raw/a/.catbox/tabs/trip/index.html', '/raw/a/.catbox/tabs/trip/sub/more.html', '/raw/a/print/', '/raw/a/print/b.html', '/raw/b/index.html', '/raw/catbox/tabs/file/index.html'])
      for (const dest of ['iframe', 'document']) { const r = await get(p, { 'Sec-Fetch-Dest': dest }); assert.equal(r.status, 200, p); assert.doesNotMatch(csp(r), /sandbox/, p); assert.doesNotMatch(await r.text(), /要在浏览器里打开/); }
    // 声明的文件在对话目录最上层：只认它自己
    for (const p of ['/raw/a/report/r%20e.html', '/raw/a/top.html', '/raw/a/.catbox/tabs/other/', '/raw/b/saved.html']) {
      const f = await get(p, { 'Sec-Fetch-Dest': 'iframe' });
      assert.equal(f.status, 200); assert.match(await f.text(), /这个网页要在浏览器里打开/); assert.equal(f.headers.get('x-catbox-missing'), '1');
      const r = await get(`${p}?x=1`);
      assert.equal(r.status, 302, p); assert.match(r.headers.get('location'), /^\/page\/[0-9a-f]{40}\/[^/]+\.html\?x=1$/);
      const out = await get(r.headers.get('location'));
      assert.equal(out.status, 200); assert.equal(await out.text(), page);
      assert.match(csp(out), /^sandbox allow-scripts/); assert.doesNotMatch(csp(out), /allow-same-origin/); assert.match(csp(out), /frame-ancestors 'none'/);
      assert.equal(out.headers.get('referrer-policy'), 'no-referrer'); assert.equal(out.headers.get('access-control-allow-origin'), null);
    }
    // 聊天记录里存的：脚本照旧一律不跑，框里也不开
    const old = await get('/raw/a/.catbox/history/x.html');
    assert.equal(old.status, 200); assert.match(csp(old), /default-src 'none'.*sandbox;/);
    assert.match(await (await get('/raw/a/.catbox/history/x.html', { 'Sec-Fetch-Dest': 'iframe' })).text(), /要在浏览器里打开/);

    const at = (await get('/raw/a/report/r%20e.html')).headers.get('location'), dir = at.replace(/[^/]+$/, '');
    const js = await get(`${dir}a.js`);
    assert.equal(js.status, 200); assert.equal(js.headers.get('access-control-allow-origin'), '*', '模块脚本按跨域取');
    const png = await get(`${dir}pic.png`);
    assert.equal(png.status, 200); assert.equal(png.headers.get('access-control-allow-origin'), null, '图片读不出内容');
    assert.match(csp(await get(`${dir}z.svg`)), /default-src 'none'.*sandbox/);
    for (const p of ['data.json', 'notes.md', '.hid/x.js', '..%2Ftop.html', '..%2Fsecret.js', '%2Fetc%2Fhosts', 'no.js']) assert.equal((await get(dir + p)).status, 404, p);
    await t.test('同文件夹里指向别处脚本的软链不给', { skip: noLink }, async () => { assert.equal((await get(`${dir}link.js`)).status, 404); });
    assert.equal((await get(`/page/${'0'.repeat(40)}/r.html`)).status, 410);
    assert.equal((await get('/page/x')).status, 410);
    assert.equal((await get('/raw/a/report/r%20e.html')).headers.get('location'), at, '再点一次还是那个地址');
    // 离线缓存代发时认不出是框里的，转到一次性地址后才认出来：给提示页，点它的钮拿回同一个地址；瞎编的票不给
    const inner = await get(at, { 'Sec-Fetch-Dest': 'iframe' });
    assert.equal(inner.status, 200); assert.match(await inner.text(), /这个网页要在浏览器里打开/); assert.match(csp(inner), /frame-ancestors 'self'/);
    assert.equal((await get(`/api/page/go?url=${encodeURIComponent(at)}`)).headers.get('location'), at);
    assert.equal((await get(`/api/page/go?url=/page/${'0'.repeat(40)}/r.html`)).status, 404);

    // 外壳按文件路径要地址；读不到的、不是网页的不给
    const ask = (body, headers = { 'X-Catbox': '1' }) => fetch(`${s.base}/api/page/open`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
    assert.equal((await (await ask({ path: path.join(a, 'report/r e.html') })).json()).url, at);
    assert.equal((await (await ask({ url: '/raw/a/print/index.html' })).json()).url, '/raw/a/print/index.html', '声明的页面本机照旧开原地址');
    for (const body of [{ path: path.join(a, 'secret.js') }, { path: '/etc/hosts' }, { path: path.join(s.top, 'home', 'x.html') }, { url: 'https://out.example/x.html' }, {}]) assert.equal((await ask(body)).status, 404);
    assert.equal((await ask({ path: path.join(a, 'top.html') }, {})).status, 403);
    // 隔离的网页发来的（来源是空）：改东西的接口一律不收
    assert.equal((await ask({ path: path.join(a, 'top.html') }, { 'X-Catbox': '1', Origin: 'null' })).status, 403);
    const go = await get(`/api/page/go?path=${encodeURIComponent(path.join(a, 'top.html'))}`);
    assert.equal(go.status, 302); assert.match(go.headers.get('location'), /^\/page\//);
    assert.equal((await get('/api/page/go?path=/etc/hosts')).status, 404);
  } finally { await s.close(); }
});

test('手机点开：配过对的设备拿到地址，没有设备 Cookie 的系统浏览器也打得开；别的地址照旧要配对，移除设备当场作废', async () => {
  const { default: https } = await import('node:https'), { selfTls } = await import('../lib/tls.mjs'), dir = await mkdtemp(path.join(tmpdir(), 'catbox-out-tls-'));
  const s = await shellBox([{ id: 'a', name: '甲' }], { tls: await selfTls(dir), sitePort: 4597 });
  await new Promise(r => s.box.site.listen(0, '127.0.0.1', r));
  const port = s.box.site.address().port;
  const get = (p, headers = {}) => new Promise((resolve, reject) => https.get({ host: '127.0.0.1', port, path: p, rejectUnauthorized: false, agent: false, headers }, r => { let b = ''; r.on('data', d => { b += d; }); r.on('end', () => resolve({ status: r.statusCode, headers: r.headers, body: b })); }).on('error', reject));
  const local = (p, body) => fetch(s.base + p, { ...(body ? { method: 'POST', headers: { 'X-Catbox': '1', 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}) }).then(r => r.json());
  try {
    await put(path.join(s.top, 'a'), { 'r/x.html': page, 'r/a.js': 'x' });
    const code = new URL((await local('/api/devices/pair', {})).links[0]).pathname;
    const Cookie = (await get(code, { 'User-Agent': 'phone' })).headers['set-cookie'][0].split(';')[0];
    const go = await get(`/api/page/go?path=${encodeURIComponent(path.join(s.top, 'a/r/x.html'))}`, { Cookie });
    assert.equal(go.status, 302);
    const at = go.headers.location, seen = await get(at);
    assert.equal(seen.status, 200); assert.equal(seen.body, page); assert.match(seen.headers['content-security-policy'], /^sandbox allow-scripts/);
    assert.equal((await get(at.replace('x.html', 'a.js'))).status, 200);
    assert.equal((await get('/raw/a/r/x.html')).status, 403); assert.equal((await get('/api/tree')).status, 403);
    assert.equal((await fetch(s.base + at)).status, 410, '只在发它的那个口认');
    await local('/api/devices/remove', { id: (await local('/api/devices')).devices[0].id });
    assert.equal((await get(at)).status, 410);
  } finally { s.box.site.closeAllConnections(); s.box.site.close(); await s.close(); await rm(dir, { recursive: true, force: true }); }
});

test('一次性地址：外网口发的只在外网口认，设备移除、过了时限就作废', async () => {
  const s = await shellBox([{ id: 'a', name: '甲' }]);
  let t = 1000, alive = true;
  try {
    const real = path.join(s.top, 'a', 'x.html');
    await writeFile(real, page);
    const pages = createOutPages({ find: async () => ({ real }), sendRaw: (q, r) => { r.writeHead(200); r.end(); }, deviceAlive: async () => alive, now: () => t });
    const hit = async (url, remote) => { let code = 0; await pages.serve({ req: { headers: {} }, res: { writeHead: c => { code = c; }, end() {} }, url: new URL(url, 'http://x'), remote }); return code; };
    const issue = () => realpath(real).then(r => pages.issue(r, { remote: true, deviceId: 'd' }));
    const url = await issue();
    assert.equal(await hit(url, true), 200);
    assert.equal(await hit(url, false), 410);
    assert.equal(await hit(url, true), 200, '别的口子问过不作废');
    alive = false; assert.equal(await hit(url, true), 410);
    alive = true; const again = await issue();
    assert.notEqual(again, url);
    t += 13 * 3600e3; assert.equal(await hit(again, true), 410);
  } finally { await s.close(); }
});

test('桌面和安卓外壳：转到一次性地址的一律交给系统浏览器，页面自己嵌的不弹', async () => {
  const origin = 'http://127.0.0.1:4500', inside = u => u.startsWith(origin), url = `${origin}/page/${'a'.repeat(40)}/x.html`;
  assert.equal(frameNav({ url, from: `${origin}/raw/a/i.html`, origin, inside, redirect: true }), 'external');
  assert.equal(frameNav({ url, from: `${origin}/`, main: true, origin, inside, redirect: true }), 'external');
  assert.equal(frameNav({ url, from: '', origin, inside }), 'block');
  assert.equal(frameNav({ url: `${origin}/raw/a/i.html`, from: `${origin}/`, origin, inside }), 'allow');
  const java = await readFile(new URL('../android/src/local/catbox/workbench/MainActivity.java', import.meta.url), 'utf8');
  assert.match(methodOf(java, /boolean shouldOverrideUrlLoading\(/), /isForMainFrame\(\)[^;{]*ours\([^;{]*startsWith\("\/page\/"\)[^;{]*\{\s*openExternalLink\(\w+\);\s*return true;/);
});
