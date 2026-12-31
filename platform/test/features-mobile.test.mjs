// 手机与配对：服务反代、手机布局、设备在线、已读同步、页面过滤
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCatbox } from '../server.mjs';

const platRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

test('移动端本机服务反代（/svc/<port>）：端口白名单、HTML 路径改写、Referer 兜底与 Cookie 隔离', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-svc-'));
  const home = path.join(top, 'home'), proj = path.join(top, 'media');
  await mkdir(home, { recursive: true });
  await mkdir(proj, { recursive: true });

  // 起一个假项目本机服务（模拟 4319 剪辑服务），记录收到的请求头和路径
  const seen = [];
  const upstream = http.createServer((req, res) => {
    seen.push({ method: req.method, url: req.url, cookie: req.headers.cookie || '', host: req.headers.host || '' });
    if (req.url === '/edit/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'X-Frame-Options': 'DENY' });
      return res.end('<!doctype html><html><head><link rel="stylesheet" href="/app.css"></head><body><script src="/app.js"></script></body></html>');
    }
    if (req.url === '/app.js') {
      res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' });
      return res.end('console.log("ok")');
    }
    if (req.url === '/api/save' && req.method === 'POST') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ saved: true }));
    }
    res.writeHead(404); res.end();
  });
  await new Promise(r => upstream.listen(0, '127.0.0.1', r));
  const upPort = upstream.address().port;

  // 登记到项目清单里
  await writeFile(path.join(home, 'roots.json'), JSON.stringify([{ id: 'media', dir: proj }]));
  await writeFile(path.join(proj, 'catbox.json'), JSON.stringify({
    name: '自媒体',
    tabs: [{ name: '剪辑', url: `http://127.0.0.1:${upPort}/edit/` }],
  }));

  const box = createCatbox({ home, selfDir: platRoot, agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${box.server.address().port}`;
  try {
    // 1. 白名单放行 + HTML 重写 + 剥离 X-Frame-Options + 隔离 catbox_dev Cookie
    const r1 = await fetch(`${base}/svc/${upPort}/edit/`, { headers: { Cookie: 'catbox_dev=secret123' } });
    assert.equal(r1.status, 200);
    assert.equal(r1.headers.get('x-frame-options'), null, '应剥离 X-Frame-Options');
    assert.equal(r1.headers.get('referrer-policy'), 'same-origin', '应设 same-origin 便于 Referer 兜底');
    const html = await r1.text();
    assert.match(html, new RegExp(`href="/svc/${upPort}/app\\.css"`), 'CSS 根路径应改写');
    assert.match(html, new RegExp(`src="/svc/${upPort}/app\\.js"`), 'JS 根路径应改写');
    assert.match(html, /window\.fetch/, '应注入 fetch/XHR/EventSource 改写脚本');
    assert.equal(seen[0].cookie, '', '绝不能把 catbox_dev Cookie 透传给上游项目服务');

    // 2. Referer 兜底：动态加载根路径 /app.js 和 POST /api/save 自动转给 upPort
    const r2 = await fetch(`${base}/app.js`, { headers: { Referer: `${base}/svc/${upPort}/edit/` } });
    assert.equal(r2.status, 200);
    assert.match(await r2.text(), /console\.log/);

    const r3 = await fetch(`${base}/api/save`, { method: 'POST', headers: { Referer: `${base}/svc/${upPort}/edit/`, Origin: base }, body: '{}' });
    assert.equal(r3.status, 200);
    assert.deepEqual(await r3.json(), { saved: true });

    // 3. 跨站 POST 拦截
    const rCross = await fetch(`${base}/svc/${upPort}/api/save`, { method: 'POST', headers: { Origin: 'https://evil.example' }, body: '{}' });
    assert.equal(rCross.status, 403);

    // 4. 未在项目树里登记的端口返回 403
    const rBlocked = await fetch(`${base}/svc/${upPort === 59999 ? 59998 : 59999}/`);
    assert.equal(rBlocked.status, 403);
  } finally {
    await new Promise(r => box.server.close(r));
    await new Promise(r => upstream.close(r));
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
// 手机布局、页签过滤这些照行为测（ui-tab-reload、ui-mobile-shell、ui-fullscreen）；这里只守住跑不到的两处
test('外壳：安卓壳经 127.0.0.1 连本机时也走 /svc/ 反代；「系统」里有开发页', async () => {
  const shellJs = await readFile(path.join(platRoot, 'web/shell.js'), 'utf8');
  assert.match(shellJs, /const isRemoteHost = .*window\.CatboxAndroid/);
  assert.match(shellJs, /\{ key: 'dev',[^}]*tabs\/dev\/index\.html/);
});
test('设备配对去重与在线状态（devices.mjs）：同设备重配对原地替换不堆积，超 15 分钟自动置为非在线', async () => {
  const { createDevices } = await import('../lib/devices.mjs');
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-dev-'));
  let clock = 1_700_000_000_000;
  try {
    const d = createDevices({ file: path.join(top, 'devices.json'), now: () => clock });
    const c1 = d.newCode();
    const t1 = await d.pair(c1, '安卓 Chrome', { fp: '安卓 Chrome|Pixel7' });
    assert.ok(t1);
    let list = await d.list();
    assert.equal(list.length, 1);
    assert.equal(list[0].online, true);

    // 同设备再次配对（带旧 cookie）：应原地替换而不是多出第二条
    const c2 = d.newCode();
    const t2 = await d.pair(c2, '安卓 Chrome', { fp: '安卓 Chrome|Pixel7', oldToken: t1 });
    assert.ok(t2 && t2 !== t1);
    list = await d.list();
    assert.equal(list.length, 1, '同设备重配对应替换旧记录，不堆积重复条目');
    assert.equal(await d.check(t1), null, '旧凭据应立即失效');
    assert.ok(await d.check(t2), '新凭据应有效');

    // 另一台同型号手机（无旧 cookie）：不应顶掉第一台
    const c3 = d.newCode();
    const t3 = await d.pair(c3, '安卓 Chrome', { fp: '安卓 Chrome|Pixel7' });
    assert.ok(t3);
    list = await d.list();
    assert.equal(list.length, 2, '同型号另一台设备不应顶掉已有设备');
    assert.ok(await d.check(t2), '第一台凭据仍应有效');

    // 20 分钟无请求后应显示非在线（不再常亮绿灯）
    clock += 20 * 60e3;
    list = await d.list();
    assert.equal(list[0].online, false, '超过 15 分钟无活跃应标记为非在线');
  } finally {
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
test('跨端已读状态同步（POST /api/talk/seen）：桌面端标已读后服务端持久化 seenAt，手机端拉 /api/tree 自动同步', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-seen-'));
  const home = path.join(top, 'runtime');
  await mkdir(home, { recursive: true });
  const box = createCatbox({ home, selfDir: platRoot });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${box.server.address().port}`;
  try {
    const t0 = await fetch(`${base}/api/tree`).then(r => r.json());
    assert.equal(t0.nodes.find(n => n.id === 'catbox')?.seenAt, 0);

    const mark = await fetch(`${base}/api/talk/seen`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' },
      body: JSON.stringify({ id: 'catbox', at: 1797050000000 }),
    });
    assert.equal(mark.status, 200);
    assert.equal((await mark.json()).seenAt, 1797050000000);

    const t1 = await fetch(`${base}/api/tree`).then(r => r.json());
    assert.equal(t1.nodes.find(n => n.id === 'catbox')?.seenAt, 1797050000000, '其它端拉取 /api/tree 应立即拿到已读时间戳');
  } finally {
    await new Promise(r => box.server.close(r));
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
test('页签的 mobile: false 随 /api/tree 带给外壳', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-mobtab-'));
  const home = path.join(top, 'runtime');
  const templatesDir = path.join(top, 'templates');
  const tplDir = path.join(templatesDir, 'cup');
  const projDir = path.join(top, 'projects', 'media');
  await mkdir(home, { recursive: true });
  await mkdir(tplDir, { recursive: true });
  await mkdir(projDir, { recursive: true });
  await writeFile(path.join(tplDir, 'SKILL.md'), '---\nname: cup\ndescription: demo\n---\n');
  await writeFile(path.join(tplDir, 'template.json'), JSON.stringify({
    name: '自媒体模板',
    tabs: [
      { name: '直播', url: 'http://127.0.0.1:4319/live', mobile: false },
      { name: '数据', url: 'http://127.0.0.1:4319/accounts' },
    ],
  }));
  await writeFile(path.join(home, 'roots.json'), JSON.stringify([{ id: 'media', dir: projDir }]));
  await writeFile(path.join(projDir, 'catbox.json'), JSON.stringify({ name: '自媒体', template: 'cup' }));

  const box = createCatbox({ home, selfDir: platRoot, skillsDir: path.join(top, 'skills'), templatesDir });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${box.server.address().port}`;
  try {
    const tr = await fetch(`${base}/api/tree`).then(r => r.json());
    const media = tr.nodes.find(n => n.id === 'media');
    assert.equal(media?.tabs?.find(u => u.name === '直播')?.mobile, false, '应透传 tab 项的 mobile: false');
    assert.equal(media?.tabs?.find(u => u.name === '数据')?.mobile, undefined);
  } finally {
    await new Promise(r => box.server.close(r));
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
