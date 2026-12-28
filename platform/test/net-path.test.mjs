// 外来的网络路径（Windows 的 \\主机\共享）不许碰文件系统；平台发出去的页面不许别的网站嵌
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCatbox } from '../server.mjs';
import { createDev } from '../core/dev.mjs';
import { imageIn } from '../lib/agent/host.mjs';
import { backgroundOf } from '../lib/agent/phase.mjs';
import { createPlatform } from '../lib/server.mjs';
import { IS_WIN, strayNetPath } from '../lib/portable.mjs';
import { sandboxCsp, selfFramed } from '../lib/csp.mjs';
import { selfTls } from '../lib/tls.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const js = v => JSON.stringify(v);

test('strayNetPath：各种写法的网络路径都认得，本机路径不误拦，登记过的目录里的放行', () => {
  const stray = (p, roots) => strayNetPath(p, roots, true);
  for (const p of ['\\\\host\\s\\a.png', '//host/s/a.png', '\\/host/s/a.png', '/\\host\\s', '\\\\?\\UNC\\host\\s\\a', '\\\\.\\pipe\\x', '\\??\\UNC\\host\\s', '//host']) assert.equal(stray(p), true, p);
  for (const p of ['C:\\a\\b.png', 'C:/a//b.png', '/a/b.png', '\\a\\b', 'a//b.png', '', null, undefined]) assert.equal(stray(p), false, String(p));
  const roots = ['', undefined, 'C:\\work', '\\\\NAS\\proj\\'];
  assert.equal(stray('//nas/proj/a.png', roots), false);
  assert.equal(stray('\\\\nas\\proj', roots), false);
  assert.equal(stray('\\\\nas\\project2\\a.png', roots), true, '名字只是开头一样的不算');
  assert.equal(stray('\\\\nas\\proj\\..\\..\\other\\..\\..\\a', ['\\\\nas\\proj\\sub']), true);
  assert.equal(stray('\\\\nas\\proj\\sub\\..\\a', ['\\\\nas\\proj\\sub']), true, '.. 绕出去的不算在里面');
  assert.equal(strayNetPath('//host/s', [], false), false, '别的系统上双斜杠就是本机路径');
});

test('后台命令的输出文件写成网络路径的不要（平台会去看这个文件在不在）', () => {
  const at = new Date().toISOString();
  const outOf = f => js(backgroundOf([
    { type: 'assistant', timestamp: at, message: { role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'x', run_in_background: true } }] } },
    { type: 'user', timestamp: at, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: `Command running in background with ID: bg1. Output is being written to: ${f}` }] } },
  ].map(js), { now: Date.now(), startedAt: 0 }));
  assert.match(outOf('/tmp/x/bg1.output'), /bg1\.output/);
  if (IS_WIN) assert.doesNotMatch(outOf('//192.0.2.50/s/bg1.output'), /192\.0\.2\.50/);
});

// 192.0.2.0/24 是文档专用的保留地址，没有主机会应答：碰了就要等 SMB 连接超时（好几秒），没碰当场就回
test('网络路径在碰文件系统之前就拦下：看文件、对话图片、待办配图', { skip: IS_WIN ? false : '只有 Windows 有这种路径' }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-net-')), home = path.join(top, 'home'), nest = path.join(top, 'nest');
  await mkdir(home, { recursive: true }); await mkdir(path.join(nest, '.catbox'), { recursive: true });
  const box = createCatbox({ home, selfDir: plat, catboxDir: nest, agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${box.server.address().port}`;
  const dev = createDev({ home, selfDir: plat, tree: { nodes: async () => [{ id: 'catbox', name: '猫窝', dir: nest }] }, todoFile: path.join(top, 'todos.json') });
  const quick = async (what, fn) => { const at = performance.now(); const got = await fn(); const ms = performance.now() - at; assert.ok(ms < 2000, `${what} 用了 ${Math.round(ms)} 毫秒：去连那台主机了`); return got; };
  try {
    await quick('热身', () => fetch(`${base}/api/file/read?path=${encodeURIComponent(path.join(top, 'no.txt'))}`));
    let n = 1;
    for (const make of [h => `//${h}/s/x.png`, h => `\\\\${h}\\s\\x.png`, h => `file://${h}/s/x.png`, h => `file:////${h}/s/x.png`, h => `\\\\${h}\\s\\x.png#L3`]) {
      const p = make(`192.0.2.${n++}`);
      assert.equal((await quick(`看文件 ${p}`, () => fetch(`${base}/api/file/read?path=${encodeURIComponent(p)}`))).status, 404);
      assert.equal(await quick(`对话图片 ${p}`, () => imageIn(p, [undefined, nest])), '');
      assert.equal((await quick(`待办图片 ${p}`, () => fetch(`${base}/api/dev/todo-img?id=catbox&p=${encodeURIComponent(p)}`))).status, 404);
    }
    assert.equal(await quick('编码过的双斜杠', () => imageIn('/%2F192.0.2.20/s/x.png', [nest])), '');
    await quick('新建对话的目录', async () => assert.equal((await fetch(`${base}/api/tree/add`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' }, body: JSON.stringify({ name: '远', dir: '//192.0.2.30/s/d' }) })).status, 400));
    await quick('临时进程工作目录', async () => assert.equal((await fetch(`${base}/api/runs`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' }, body: JSON.stringify({ command: 'echo 1', cwd: '//192.0.2.31/s/d' }) })).status, 400));
    await quick('备份目标文件夹', async () => assert.equal((await fetch(`${base}/api/dev/backup-target`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' }, body: JSON.stringify({ kind: 'folder', folder: '//192.0.2.32/s/d' }) })).status, 400));
    await quick('待办配图', () => assert.rejects(dev.mutateTodo({ id: 'catbox', action: 'add', text: '看图', images: ['//192.0.2.21/s/x.png'] }), /不能当配图/));
  } finally {
    box.server.closeAllConnections(); box.server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('平台发的页面都带 frame-ancestors：/raw 的设置页、还没生成的页、文件直读、打不开的地址、转发的服务页', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-frame-')), home = path.join(top, 'home'), nest = path.join(top, 'nest');
  await mkdir(home, { recursive: true }); await mkdir(path.join(nest, '.catbox'), { recursive: true });
  for (const [f, t] of [['a.svg', '<svg xmlns="http://www.w3.org/2000/svg"/>'], ['a.xml', '<a/>'], ['a.html', '<p>a</p>']]) await writeFile(path.join(nest, f), t);
  const box = createCatbox({ home, selfDir: plat, catboxDir: nest, agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${box.server.address().port}`;
  const csp = async (p, headers = {}) => { const r = await fetch(base + p, { headers: { Accept: 'text/html', ...headers }, redirect: 'manual' }); await r.arrayBuffer(); return { status: r.status, tag: r.headers.get('etag'), csp: r.headers.get('content-security-policy') || '' }; };
  try {
    const LOCAL = /frame-ancestors 'self' http:\/\/127\.0\.0\.1:\* http:\/\/localhost:\*/;
    const settings = await csp('/raw/catbox/tabs/settings/index.html');
    assert.equal(settings.status, 200);
    for (const p of ['/raw/catbox/tabs/settings/index.html', '/raw/catbox/a.svg', '/raw/catbox/a.xml', '/raw/catbox/a.html', '/raw/catbox/none.html', '/no-such-page', `/api/file/read?raw=1&path=${encodeURIComponent(path.join(nest, 'a.html'))}`]) assert.match((await csp(p)).csp, LOCAL, p);
    const same = await csp('/raw/catbox/tabs/settings/index.html', { 'If-None-Match': settings.tag });
    assert.equal(same.status, 304);
    assert.match(same.csp, LOCAL, '浏览器里存着旧的那份也换成带这个头的');
    assert.match((await csp('/')).csp, /frame-ancestors 'none'/, '首页自己写的更严，不被默认的盖掉');
    // 上传的附件是外面来的：直接打开不许跑脚本，浏览器拿存着的那份时也一样
    await mkdir(path.join(nest, 'runtime', 'uploads'), { recursive: true }); await writeFile(path.join(nest, 'runtime', 'uploads', 'x.html'), '<script>1</script>');
    const up = await csp('/raw/catbox/runtime/uploads/x.html');
    assert.equal(up.status, 200);
    assert.match(up.csp, /sandbox/);
    assert.match((await csp('/raw/catbox/runtime/uploads/x.html', { 'If-None-Match': up.tag })).csp, /sandbox/);
    assert.equal((await csp('/raw/catbox/a.html')).status, 302, '没声明的网页换成隔离的一次性地址（test/out-pages.test.mjs）');
    // 转发的别的服务自己带了内容安全策略、没写 frame-ancestors 的补上，写了别的换成只许自己
    assert.equal(selfFramed("default-src 'self'"), "default-src 'self'; frame-ancestors 'self'");
    assert.equal(selfFramed("frame-ancestors *; img-src data:"), "frame-ancestors 'self'; img-src data:");
  } finally {
    box.server.closeAllConnections(); box.server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('外面的口只许自己嵌：连本机地址的页面也不行', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-frame-site-')), { default: https } = await import('node:https');
  const { server, site } = createPlatform({ devices: { check: async () => ({ id: 'd', name: 'd' }) }, term: () => {}, root: plat, tls: await selfTls(path.join(top, 'tls')), handlers: [({ res }) => { res.writeHead(200, { 'Content-Type': 'text/html' }); res.end(js('ok')); return true; }] });
  await new Promise(r => site.listen(0, '127.0.0.1', r));
  try {
    const got = await new Promise((resolve, reject) => https.get({ host: '127.0.0.1', port: site.address().port, path: '/x', rejectUnauthorized: false, agent: false }, r => { r.resume(); r.on('end', () => resolve(r.headers['content-security-policy'])); }).on('error', reject));
    assert.equal(got, "frame-ancestors 'self'");
    assert.match(sandboxCsp(true), /frame-ancestors 'self'$/);
    assert.doesNotMatch(sandboxCsp(true), /127\.0\.0\.1/);
    assert.match(sandboxCsp(false), /frame-ancestors 'self' http:\/\/127\.0\.0\.1:\*/);
  } finally {
    site.closeAllConnections(); site.close(); server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
