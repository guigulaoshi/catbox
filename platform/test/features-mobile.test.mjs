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
test('手机端统一布局与 Token Meter 前端契约：顶部三主 Tab + 底部功能 UI Tab 栏 + 令牌汇总', async () => {
  const [shellHtml, shellCss, shellJs, chatHtml, chatJs] = await Promise.all([
    readFile(path.join(platRoot, 'web/shell.html'), 'utf8'),
    readFile(path.join(platRoot, 'web/shell.css'), 'utf8'),
    readFile(path.join(platRoot, 'web/shell.js'), 'utf8'),
    readFile(path.join(platRoot, 'lib/agent/chat.html'), 'utf8'),
    readFile(path.join(platRoot, 'lib/agent/chat.js'), 'utf8'),
  ]);
  assert.match(shellHtml, /id="mtop"/, '外壳应包含手机顶部三主 Tab 栏');
  assert.equal(/mtop-ico|mtop-add/.test(shellHtml), false, '手机顶栏不应放多余的左侧 logo 或右侧加号');
  assert.match(shellHtml, /id="mtop-refresh"/, '手机顶栏右上角应包含极简刷新按钮');
  assert.match(shellHtml, /data-pane="left"[\s\S]*data-pane="mid"[\s\S]*data-pane="right"/, '顶部三主 Tab 应依次为项目/对话/界面');
  assert.equal(/id="tokbar"/.test(shellHtml), false, '左栏不应堆叠 Token 汇总栏，应统一收进设置页');
  assert.match(shellCss, /\.right\s*>\s*#tabs\s*\{[^}]*order:\s*2/, '手机端功能 UI 页签应统一固定在底部 Tab 栏');
  assert.match(shellJs, /function tabIconSvg\(/, '底部功能 UI 页签应带统一图标');
  assert.match(shellJs, /setMtopPane\s*=/, '顶部三主 Tab 应与左右滑动双向同步');
  assert.match(shellJs, /d\?\.catbox === 'swipe'/, '外壳应响应对话与界面 iframe 穿透上来的左右滑动手势');
  assert.match(shellJs, /key:\s*'dev',\s*name:\s*'开发'/, '平台与项目设置侧边栏均应包含「开发」（代码、后台、数据库、日志、依赖）');
  assert.doesNotMatch(shellJs, /key: 'procs'/, '「后台」在「开发」里，「系统」菜单不再单列');
  assert.match(shellJs, /const isRemoteHost = .*window\.CatboxAndroid/, '安卓壳经 127.0.0.1（adb reverse）连本机时也应走 /svc/ 同源反代');
  assert.match(chatJs, /catbox:\s*'swipe'/, '对话页 iframe 应把左右滑动手势传给外壳切换三栏');
  assert.match(chatJs, /isMobileUa[\s\S]*isNarrowTop/, '对话页应自检测手机 UA 与顶层窄视口，不依赖一次性 phone=1 参数');
  assert.equal(/id="tokmeter"/.test(chatHtml), false, '对话底栏不应放 Token 数字，统一收进设置 › Token');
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
test('手机端页面过滤与深浅色同步：透传 ui.mobile:false，窄屏按声明隐藏，「系统」每一级都在，并主动同步 catboxTone', async () => {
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
    const shellJs = await readFile(path.join(platRoot, 'web/shell.js'), 'utf8');
    assert.match(shellJs, /u\.mobile !== false/, '手机端 tabsOf 应过滤 mobile: false 的页签');
    assert.doesNotMatch(shellJs, /mobileSettings/, '「系统」每一级都有，手机上也不隐藏');
    assert.match(shellJs, /function syncFrameTone\(/, '外壳应主动同步深浅色给同源子框');
  } finally {
    await new Promise(r => box.server.close(r));
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
