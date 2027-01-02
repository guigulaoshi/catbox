// 项目树模板/边界、外网设备配对鉴权、外壳弹窗与多语言契约测试
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { renameRetry } from '../lib/portable.mjs';
import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import vm from 'node:vm';
import { createTree } from '../core/tree.mjs';
import { createDevices, deviceName, reachHosts } from '../lib/devices.mjs';
import { createPlatform } from '../lib/server.mjs';
import { createCatbox } from '../server.mjs';
import { methodOf } from './_java.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const platRoot = path.dirname(here);

test('树 list 模式（自媒体）：新建进 childrenIn、不脏父清单且立即刷新列表', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-newchild-')), home = path.join(top, 'home');
  const self = path.join(top, 'self'), media = path.join(top, 'media');
  await mkdir(home, { recursive: true }); await mkdir(self, { recursive: true }); await mkdir(path.join(media, 'videos/旧片/project'), { recursive: true });
  // 用一小段 node 脚本模拟 catbox-videos.mjs：扫 videos/*/project 输出草稿和 ui
  const listCmd = `node -e 'const fs=require("fs"),p=require("path");const v=path.join(process.cwd(),"videos");const out=[];for(const e of fs.readdirSync(v,{withFileTypes:true}))if(e.isDirectory()&&fs.existsSync(path.join(v,e.name,"project")))out.push({name:e.name,dir:"videos/"+e.name,group:"草稿",tabs:[{name:"剪辑",url:"http://127.0.0.1:4319/?n="+encodeURIComponent(e.name)}]});console.log(JSON.stringify(out));'`;
  await writeFile(path.join(media, 'catbox.json'), JSON.stringify({
    name: '自媒体', childrenIn: 'videos', groups: ['草稿', '定时'],
    list: listCmd,
  }, null, 2));
  await writeFile(path.join(home, 'roots.json'), JSON.stringify([{ id: 'media', dir: media }]));
  const tree = createTree({ home, self: { id: 'catbox', dir: self, name: '平台' }, trash: path.join(top, 'trash'), listMs: 60000 });

  // 先预热 list 缓存（30 秒内正常不会重跑）
  let kids = (await tree.nodes()).filter(n => n.parent === 'media');
  assert.deepEqual(kids.map(n => n.name), ['旧片']);

  // 新增下级：建进 videos/、不写 children、并立刻刷出（list 脚本认 project/，这里手动补上）
  const id = await tree.add({ parent: 'media', name: '新片测试' });
  assert.equal(id, 'media.新片测试');
  await mkdir(path.join(media, 'videos/新片测试/project'), { recursive: true });
  const manifest = JSON.parse(await readFile(path.join(media, 'catbox.json'), 'utf8'));
  assert.equal(manifest.children, undefined, '建在 childrenIn 里的不往父 catbox.json 塞 children');

  kids = (await tree.nodes()).filter(n => n.parent === 'media');
  const added = kids.find(n => n.name === '新片测试');
  assert.ok(added, 'add 后立刻清除了 list 缓存');
  assert.equal(added.group, '草稿');
  assert.equal(added.tabs[0].name, '剪辑');

  // 删除后也立刻清掉 list 缓存，不再幽灵停留 30 秒
  await tree.remove('media.新片测试');
  kids = (await tree.nodes()).filter(n => n.parent === 'media');
  assert.deepEqual(kids.map(n => n.name), ['旧片']);

  // plain 建的是上级目录下的普通子对话，不进 videos/、不套 dirs、不带剪辑页，靠 chat.json 认
  const plainId = await tree.add({ parent: 'media', name: '选题讨论', plain: true });
  assert.equal(plainId, 'media.选题讨论');
  assert.ok((await stat(path.join(media, '选题讨论/.catbox/AGENTS.md'))).isFile());
  assert.equal(await stat(path.join(media, '选题讨论/project')).catch(() => null), null, '不建视频的子目录');
  assert.equal(await stat(path.join(media, 'videos/选题讨论')).catch(() => null), null, '不进 videos/');
  const plainNode = await tree.find(plainId);
  assert.deepEqual(plainNode.tabs, [], '普通子对话没有剪辑页');
  assert.equal(JSON.parse(await readFile(path.join(media, 'catbox.json'), 'utf8')).children, undefined, '靠 chat.json 认，不写进父清单');
  assert.deepEqual({ ...JSON.parse(await readFile(path.join(media, '选题讨论/.catbox/chat.json'), 'utf8')), uid: '' }, { id: '选题讨论', uid: '' });
  assert.deepEqual((await tree.nodes()).filter(n => n.parent === 'media').map(n => n.name).sort(), ['旧片', '选题讨论'].sort());
});

test('树：坏 JSON 清单容错不崩溃', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-tpl-')), home = path.join(top, 'home');
  const self = path.join(top, 'self'), bad = path.join(top, 'bad');
  await mkdir(home, { recursive: true }); await mkdir(self, { recursive: true }); await mkdir(bad, { recursive: true });
  await writeFile(path.join(bad, 'catbox.json'), '{not valid json');
  await writeFile(path.join(home, 'roots.json'), JSON.stringify([{ id: 'bad', dir: bad }]));
  const tree = createTree({ home, self: { id: 'catbox', dir: self, name: '平台' } });
  assert.equal((await tree.find('bad')).name, 'bad');
});

test('树：列表命令给各级下级视频带分组，归档和恢复沿用原对话编号', async t => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-list-groups-'));
  t.after(() => rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
  const home = path.join(top, 'home'), self = path.join(top, 'self'), media = path.join(top, 'media');
  await mkdir(home, { recursive: true });
  await mkdir(self, { recursive: true });
  for (const [dir, id, name] of [['影片', 'parent', '影片'], ['影片/英文', 'en', '英文版'], ['影片/英文/修订', 'revision', '修订版']]) {
    const meta = path.join(media, 'videos', dir, '.catbox');
    await mkdir(meta, { recursive: true });
    await writeFile(path.join(meta, 'chat.json'), JSON.stringify({ id, name }));
  }
  await writeFile(path.join(media, 'catbox.json'), JSON.stringify({ childrenIn: 'videos', list: 'node videos.mjs' }));
  await writeFile(path.join(home, 'roots.json'), JSON.stringify([{ id: 'media', dir: media }]));
  await writeFile(path.join(media, 'videos.mjs'), `console.log(JSON.stringify(${JSON.stringify([
    { id: 'parent', name: '影片', dir: 'videos/影片', group: '草稿', children: [
      { name: '英文', dir: '英文', group: '定时', children: [{ name: '修订', dir: '修订', group: '已发布' }] },
    ] },
  ])}));`);
  const tree = createTree({ home, self: { id: 'catbox', dir: self }, trash: path.join(top, 'trash') });
  const states = async () => (await tree.nodes()).filter(n => n.id.startsWith('media.')).map(n => [n.id, n.name, n.group]);
  assert.deepEqual(await states(), [['media.parent', '影片', '草稿'], ['media.parent.en', '英文版', '定时'], ['media.parent.en.revision', '修订版', '已发布']]);
  const moved = await tree.remove('media.parent.en');
  assert.deepEqual(await states(), [['media.parent', '影片', '草稿']]);
  await tree.restore({ ...moved, id: 'media.parent.en' });
  assert.equal((await tree.find('media.parent.en.revision'))?.group, '已发布');
});

test('树：没模板的对话在自己的 .catbox/chat.json 写 icon，左栏就用它', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-icon-')), home = path.join(top, 'home');
  const self = path.join(top, 'self'), up = path.join(top, 'up'), kid = path.join(up, 'kid');
  for (const d of [home, self, path.join(up, '.catbox'), path.join(kid, '.catbox')]) await mkdir(d, { recursive: true });
  await writeFile(path.join(up, '.catbox', 'chat.json'), JSON.stringify({ id: 'up', name: '上级' }));
  await writeFile(path.join(kid, '.catbox', 'chat.json'), JSON.stringify({ id: 'kid', name: '下级', icon: '.catbox/icon.svg' }));
  await writeFile(path.join(home, 'roots.json'), JSON.stringify([{ id: 'up', dir: up }]));
  const tree = createTree({ home, self: { id: 'catbox', dir: self, name: '平台' } });
  assert.equal((await tree.find('up.kid')).icon, '/raw/up.kid/.catbox/icon.svg');
  assert.equal((await tree.find('up')).icon, '', '没写的照旧没有');
});

test('设备配对与鉴权（devices.mjs）：一次性码、过期作废、移除立即失效、设备识别与地址排序', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-dev-'));
  let clock = 1_700_000_000_000;
  const devices = createDevices({ file: path.join(top, 'devices.json'), now: () => clock });

  const code1 = devices.newCode();
  const tok1 = await devices.pair(code1, '安卓 Chrome');
  assert.match(tok1, /^[0-9a-f]{64}$/);
  assert.equal(await devices.pair(code1, '重放'), '', '一次性配对码用过立刻作废');
  assert.equal((await devices.check(tok1))?.name, '安卓 Chrome');
  assert.equal(await devices.check('not-a-valid-token'), null);

  // 超过 10 分钟的配对码失效
  const code2 = devices.newCode();
  clock += 11 * 60e3;
  assert.equal(await devices.pair(code2, '超时'), '');

  // 移除设备后 Cookie 当场失效
  const list = await devices.list();
  assert.equal(list.length, 1);
  assert.equal(await devices.remove(list[0].id), true);
  assert.equal(await devices.check(tok1), null);

  // UA 识别与 Tailscale 优先排序
  assert.equal(deviceName('Mozilla/5.0 (Linux; Android 14) Chrome/120'), '安卓 Chrome');
  assert.equal(deviceName('Mozilla/5.0 (iPhone; CPU iPhone OS 17) Safari/604'), 'iPhone Safari');
  assert.equal(deviceName('Mozilla/5.0 (Linux; Android 17; Pixel 7 Pro Build/CP3A.261005; wv) AppleWebKit/537.36 Chrome/143.0 Mobile Safari/537.36'), 'Pixel 7 Pro', '安卓 App 显示机型');
  assert.equal(deviceName('Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 Chrome/120 Mobile Safari/537.36'), 'SM-S918B Chrome');
  assert.equal(deviceName('Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 Chrome/143.0 Mobile Safari/537.36'), '安卓 Chrome', '机型被浏览器藏了');
  const hosts = reachHosts({
    tun0: [{ family: 'IPv4', internal: false, address: '198.18.0.1' }, { family: 'IPv4', internal: false, address: '198.19.0.5' }],
    apipa: [{ family: 'IPv4', internal: false, address: '169.254.12.34' }],
    pub: [{ family: 'IPv4', internal: false, address: '203.0.113.10' }],
    en0: [{ family: 'IPv4', internal: false, address: '192.168.1.8' }],
    utun3: [{ family: 'IPv4', internal: false, address: '100.88.1.2' }],
  }, 'studio.local');
  assert.deepEqual(hosts, ['100.88.1.2', '192.168.1.8', '203.0.113.10', 'studio.local']);
});

test('selfTls：不依赖外部 openssl 命令与 openssl.cnf，空 PATH 与中文路径下也能生成有效 X.509 证书', async t => {
  const { selfTls } = await import('../lib/tls.mjs');
  const { X509Certificate, createPrivateKey } = await import('node:crypto');
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-self-tls-'));
  t.after(() => rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const oldPath = process.env.PATH;
  process.env.PATH = '';
  try {
    const dir = path.join(top, '新 用户', 'tls');
    const tls = await selfTls(dir, 'catbox');
    const x = new X509Certificate(tls.cert);
    assert.equal(x.subject, 'CN=catbox');
    assert.equal(x.issuer, 'CN=catbox');
    assert.equal(x.ca, true);
    assert.equal(x.verify(x.publicKey), true, '自签名验签通过');
    assert.equal(x.checkPrivateKey(createPrivateKey(tls.key)), true, '证书与私钥匹配');
    assert.match(String(x.subjectAltName || ''), /DNS:localhost/);
    assert.ok(Date.parse(x.validTo) - Date.now() > 3000 * 86400e3);
    // 二次调用直接复用已落盘的同一份证书
    const again = await selfTls(dir, 'catbox');
    assert.deepEqual(again.cert, tls.cert);
    assert.deepEqual(again.key, tls.key);
  } finally {
    process.env.PATH = oldPath;
  }
});

test('平台安全边界：本机口防 Host 伪造、POST 强制 X-Catbox、配对接口外网禁止', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-sec-')), home = path.join(top, 'home');
  await mkdir(home, { recursive: true });
  const box = createCatbox({ home, selfDir: platRoot, agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const port = box.server.address().port;
  try {
    // 伪造 Host 头访问本机口应被 403 挡住（用原生 http 请求控制 Host 头）
    const http = await import('node:http');
    const badHost = await new Promise((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port, path: '/api/tree', headers: { Host: `evil.example:${port}` } }, res => { res.resume(); resolve(res.statusCode); });
      req.on('error', reject); req.end();
    });
    assert.equal(badHost, 403);

    // 本机 POST 不带 X-Catbox 被 403 挡住（含 /term/ 代理通道）
    const noMark = await fetch(`http://127.0.0.1:${port}/api/devices/pair`, { method: 'POST' });
    assert.equal(noMark.status, 403);
    const noMarkTerm = await fetch(`http://127.0.0.1:${port}/term/api/close?id=catbox`, { method: 'POST', body: '{}' });
    assert.equal(noMarkTerm.status, 403);
    const withMark = await fetch(`http://127.0.0.1:${port}/api/devices/pair`, { method: 'POST', headers: { 'X-Catbox': '1' } });
    assert.equal(withMark.status, 200);
    // HEAD 照 GET 回状态和头，不带正文
    const head = await fetch(`http://127.0.0.1:${port}/`, { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.match(head.headers.get('content-type') || '', /text\/html/);
    assert.equal(await head.text(), '');
    // POST /api/chat/resume 传入非数组 ids 不抛异常也不露原始错误
    for (const payload of [{ ids: 123 }, { ids: 'abc' }, { ids: {} }, {}]) {
      const r = await fetch(`http://127.0.0.1:${port}/api/chat/resume`, {
        method: 'POST',
        headers: { 'X-Catbox': '1', 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      assert.equal(r.status, 200);
      assert.deepEqual(await r.json(), { ok: true });
    }
    // POST /api/tree/add 禁止相对 dir 通过 .. 逃逸出工作区且不建目录；合法绝对路径仍可用；名字 ../evil 生成目录名 evil（不以 - 开头）
    const escapeTarget = path.resolve(top, 'evil-escape');
    const escRes = await fetch(`http://127.0.0.1:${port}/api/tree/add`, {
      method: 'POST',
      headers: { 'X-Catbox': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: '逃逸测试', dir: '../evil-escape' }),
    });
    assert.equal(escRes.status, 400);
    assert.match((await escRes.json()).error || '', /相对目录不能跳出工作区/);
    assert.equal(existsSync(escapeTarget), false, '被拦截的相对逃逸路径不能建目录');

    const absDir = path.join(top, 'external-ok');
    const absRes = await fetch(`http://127.0.0.1:${port}/api/tree/add`, {
      method: 'POST',
      headers: { 'X-Catbox': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: '外部绝对目录', dir: absDir }),
    });
    assert.equal(absRes.status, 200);
    const absId = (await absRes.json()).id;
    assert.ok(absId);
    assert.equal(existsSync(absDir), true, '合法绝对路径正常建目录');

    // 下级对话的相对 dir 也不允许通过 .. 向上逃逸
    const childEsc = await fetch(`http://127.0.0.1:${port}/api/tree/add`, {
      method: 'POST',
      headers: { 'X-Catbox': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ parent: absId, name: '下级逃逸', dir: '../child-evil-escape' }),
    });
    assert.equal(childEsc.status, 400);
    assert.equal(existsSync(path.join(top, 'child-evil-escape')), false, '下级相对逃逸不建目录');

    // 名字 ../evil 生成的目录名清理开头连字符，得到 evil（不以 - 开头）
    const stemRes = await fetch(`http://127.0.0.1:${port}/api/tree/add`, {
      method: 'POST',
      headers: { 'X-Catbox': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ parent: absId, name: '../evil' }),
    });
    assert.equal(stemRes.status, 200);
    const stemId = (await stemRes.json()).id;
    const stemNode = await box.tree.find(stemId);
    assert.equal(path.basename(stemNode.dir), 'evil', '../evil 生成目录名应为 evil 而非 -evil');
  } finally {
    await new Promise(r => box.server.close(r));
    await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

test('外网 4502 配对全链路：未配对 403 → 配对换 Cookie → 携带访问放行 → 移除设备立刻失效', async () => {
  const { selfTls } = await import('../lib/tls.mjs');
  const https = await import('node:https');
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-tls-')), home = path.join(top, 'home');
  await mkdir(home, { recursive: true });
  const tls = await selfTls(path.join(home, 'tls'));
  const devices = createDevices({ file: path.join(home, 'devices.json') });
  const { site } = createPlatform({
    devices, term: () => {}, root: platRoot, tls, sitePort: 4599,
    handlers: [async ({ req, url, send }) => {
      if (url.pathname === '/api/ping') { send(200, { ok: true, method: req.method }); return true; }
      return false;
    }],
  });
  await new Promise(r => site.listen(0, '127.0.0.1', r));
  const port = site.address().port;
  const reqTls = (p, { method = 'GET', headers = {} } = {}) => new Promise((resolve, reject) => {
    const r = https.request({ host: '127.0.0.1', port, path: p, method, headers, rejectUnauthorized: false }, res => {
      let data = ''; res.on('data', d => { data += d; }); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: data }));
    });
    r.on('error', reject); r.end();
  });
  try {
    // 1. 未配对拒绝
    assert.equal((await reqTls('/api/ping')).status, 403);
    // 2. 用合法配对码换 Cookie，且同码不可重放
    const code = devices.newCode();
    const paired = await reqTls(`/p/${code}`, { headers: { 'User-Agent': 'Android Chrome/120' } });
    assert.equal(paired.status, 302);
    const cookie = String(paired.headers['set-cookie']?.[0] || '').split(';')[0];
    assert.match(cookie, /^catbox_dev=[0-9a-f]{64}$/);
    // 同码再来不发凭据：没配对的转到配对页（不露 JSON 报错），已经配对过的（App 重开又拿这个地址进来）照常进去
    const replay = await reqTls(`/p/${code}`);
    assert.deepEqual([replay.status, replay.headers.location, replay.headers['set-cookie']], [302, '/', undefined]);
    const again = await reqTls(`/p/${code}`, { headers: { Cookie: cookie, 'User-Agent': 'Android Chrome/120' } });
    assert.deepEqual([again.status, again.headers.location, again.headers['set-cookie']], [302, paired.headers.location, undefined]);
    // 3. 携 Cookie GET 放行，POST 缺 X-Catbox 拦，带 X-Catbox 放行
    assert.equal((await reqTls('/api/ping', { headers: { Cookie: cookie } })).status, 200);
    assert.equal((await reqTls('/api/ping', { method: 'POST', headers: { Cookie: cookie } })).status, 403);
    assert.equal((await reqTls('/api/ping', { method: 'POST', headers: { Cookie: cookie, 'X-Catbox': '1' } })).status, 200);
    // 4. 配过对的设备也能管设备（跟本机一样）
    assert.equal((await reqTls('/api/devices', { headers: { Cookie: cookie } })).status, 200);
    // 5. 移除设备后立刻 403
    const list = await devices.list();
    await devices.remove(list[0].id);
    assert.equal((await reqTls('/api/ping', { headers: { Cookie: cookie } })).status, 403);
    // 6. 真实长 UA（>120 字符的 iPhone Safari）配对后不被截断丢失浏览器名
    const iphoneUa = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_3 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.3 Mobile/15E148 Safari/604.1';
    const c2 = devices.newCode();
    assert.equal((await reqTls(`/p/${c2}`, { headers: { 'User-Agent': iphoneUa } })).status, 302);
    assert.equal((await devices.list())[0].name, 'iPhone Safari');
  } finally {
    await new Promise(r => site.close(r));
  }
});

test('外壳弹窗与多语言契约：新建/确认弹窗回车默认点「好」不点「取消」，i18n 词条无语法错', async () => {
  const html = await readFile(path.join(platRoot, 'web/shell.html'), 'utf8');
  const askForm = html.match(/<dialog id="ask"[\s\S]*?<\/dialog>/)?.[0] || '';
  const noticeForm = html.match(/<dialog id="notice"[\s\S]*?<\/dialog>/)?.[0] || '';
  assert.match(askForm, /value="no"[^>]*type="button"/, '新建弹窗取消按钮不能是 submit');
  assert.match(askForm, /value="yes"[^>]*type="submit"/, '新建弹窗确定按钮应为 submit');
  assert.match(noticeForm, /value="no"[^>]*type="button"/, '确认弹窗取消按钮不能是 submit');
  assert.match(noticeForm, /value="yes"[^>]*type="submit"/, '确认弹窗确定按钮应为 submit');

  // 在隔离 VM 中加载 i18n.js，验证英文模式下关键翻译
  const code = await readFile(path.join(platRoot, 'web/i18n.js'), 'utf8');
  const sandbox = {
    window: { CATBOX_LANG: 'en', confirm: x => x, alert: x => x },
    document: { documentElement: { lang: '' }, readyState: 'loading', addEventListener() {} },
  };
  vm.runInNewContext(code, sandbox);
  assert.equal(sandbox.window.catboxT('正在加载记录'), 'Loading history');
  assert.equal(sandbox.window.catboxT('开发数据'), 'Dev metrics');
  assert.equal(sandbox.window.catboxT('放在「自媒体」下面'), 'Under “自媒体”');
  assert.equal(sandbox.window.catboxT('关上'), 'Close');
  assert.equal(sandbox.window.catboxT('CatBox 应用'), 'CatBox app');
  assert.equal(sandbox.window.catboxT('平台 · CatBox'), 'Platform · CatBox');
  // 主服务报的错原样弹给用户（新建、改名、归档、连接、打印、工具……）：英文界面下每一句都要有英文
  for (const f of ['server.mjs', ...(await readdir(path.join(platRoot, 'core'))).filter(x => x.endsWith('.mjs')).map(x => `core/${x}`)]) {
    const src = await readFile(path.join(platRoot, f), 'utf8');
    for (const [, msg] of src.matchAll(/new Error\('([^'$]+)'\)/g)) assert.doesNotMatch(sandbox.window.catboxT(msg), /[\u4e00-\u9fa5]/, `${f} 的「${msg}」没有英文`);
  }
  // 新建、改名、归档、恢复里带名字、个数拼出来的报错（`…${x}…`）：代进一个数字当名字和个数，也得有英文
  for (const f of ['core/tree.mjs', 'core/recycle.mjs']) {
    const src = await readFile(path.join(platRoot, f), 'utf8');
    for (const [, tpl] of src.matchAll(/new Error\(`([^`]+)`\)/g)) {
      const msg = tpl.replace(/\$\{[^}]+\}/g, '2');
      if (/[\u4e00-\u9fa5]/.test(msg)) assert.doesNotMatch(sandbox.window.catboxT(msg), /[\u4e00-\u9fa5]/, `${f} 的「${tpl}」没有英文`);
    }
  }
});

test('手机与安卓外壳的约定：连不上与离线版、记几台电脑、页面的桥、调试开关、签名口令、起服务脱离启动它的进程', async () => {
  const read = f => readFile(path.join(platRoot, f), 'utf8');
  const [shellHtml, shellJs, chatHtml, java, buildAndroidSh, startMjs] = await Promise.all(['web/shell.html', 'web/shell.js', 'lib/agent/chat.html', 'android/src/local/catbox/workbench/MainActivity.java', 'scripts/build-android.sh', 'bin/start.mjs'].map(read));
  // 离线缓存替页面连电脑没连上时 WebView 也报主页面出错：安卓壳先看外壳在不在，在就照常显示
  assert.match(methodOf(java, /void onReceivedError\(/), /checkServed\(/);
  const probe = /SERVED_JS = [^;]*getElementById\('(\w+)'\)/.exec(java)?.[1];
  assert.ok(probe && shellHtml.includes(`id="${probe}"`), `安卓认外壳用的 #${probe} 在 shell.html 里`);
  assert.match(java, /"\?boot=1"/, '存过离线版的先开存着的那份');
  // 一台手机记几台电脑：旧版只记一台的搬一次；配新电脑是加进去
  assert.match(methodOf(java, /private void migrate\(/), /contains\("hosts"\)\) return/);
  assert.match(methodOf(java, /private void savePair\(/), /putHost\(/);
  assert.match(java, /setOnClickListener\(v -> chooseHost\(\)\)/, '连不上时能换到别的电脑');
  for (const m of ['capabilities', 'callSync', 'call']) assert.match(java, new RegExp(`@JavascriptInterface public (?:String|void) ${m}\\(`));
  for (const name of ['host.list', 'host.use', 'host.add', 'host.remove', 'host.rename', 'web.debugGet', 'web.debugSet']) assert.ok(java.includes(`"${name}"`), name);
  assert.match(java, /addJavascriptInterface\([^;]*"CatboxAndroid"\)/);
  assert.match(java, /window\.catboxBack/, '返回键交给页面');
  assert.match(shellJs, /nativeSync\('ui\.setTheme'/);
  assert.doesNotMatch(java, /setWebContentsDebuggingEnabled\(true\)/, '安卓正式包不能无条件打开 WebView 调试');
  assert.match(java, /setWebContentsDebuggingEnabled\(webDebugOn\(\)\)/, '安卓 WebView 调试按设置开关控制');
  assert.match(java, /getBoolean\("webview_debug", getPackageName\(\)\.endsWith\("\.test"\)\)/, '只有测试包默认开');
  assert.doesNotMatch(buildAndroidSh, /KEYSTORE_PASS:-[^}]|ks_pass="?[A-Za-z0-9]/, 'build-android.sh 不写死签名口令');
  assert.doesNotMatch(buildAndroidSh, /^javac[^\n]*\|\| true$/m, 'javac 出错不能被 || true 吞掉、照样打出空壳 APK');
  assert.doesNotMatch(buildAndroidSh, /--ks-pass\s+pass:|-storepass\s+[^:]/, '签名口令不经命令行明文传参');
  assert.match(buildAndroidSh, /CATBOX_ANDROID_KEYSTORE_PASS/, '支持环境变量传签名口令');
  assert.match(buildAndroidSh, /android-keystore\.pass/, '支持运行目录口令文件');
  assert.match(shellHtml, /interactive-widget=resizes-content/, '键盘弹出时页面跟着缩');
  assert.match(chatHtml, /id="sure-no"[^>]*type="button"/, '回车不会点到「取消」');
  assert.match(startMjs, /spawnAway\(/, '起服务要脱离启动它的进程（lib/os.mjs 的 spawnAway）');
  assert.match(startMjs, /staleHolders\(/, '端口上目录挪走前的旧进程收掉再起');
});

test('单模板规则：requires 校验、limit 限数、childrenIn 与 dirs 自动建目录、{template}/{data} 展开', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-template-')), home = path.join(top, 'home'), self = path.join(top, 'self');
  const media = path.join(top, 'media'), life = path.join(top, 'life');
  for (const d of [home, self, media, life]) await mkdir(path.join(d, '.catbox'), { recursive: true });
  await writeFile(path.join(media, '.catbox', 'chat.json'), JSON.stringify({ id: 'media', name: '自媒体', template: 'media' }));
  await writeFile(path.join(life, '.catbox', 'chat.json'), JSON.stringify({ id: 'life', name: '生活', template: 'life' }));
  await writeFile(path.join(home, 'roots.json'), JSON.stringify([{ id: 'media', dir: media }, { id: 'life', dir: life }]));
  const manifests = {
    media: { dir: path.join(top, 't-media'), config: { name: '自媒体', childrenIn: 'videos', suggests: ['video'], tabs: [{ id: 'live', name: '直播', url: 'http://127.0.0.1:4319/live' }] } },
    video: { dir: path.join(top, 't-video'), config: { name: '视频', requires: ['media', 'video'], dirs: ['sources', 'project'], tabs: [{ id: 'edit', name: '剪辑', url: 'http://127.0.0.1:4319/vibecut/?dir={dir}&data={data}' }] } },
    live: { dir: path.join(top, 't-live'), config: { name: '直播', requires: 'media', limit: 1, tabs: [{ id: 'live', name: '直播', url: 'http://127.0.0.1:4319/live' }] } },
    life: { dir: path.join(top, 't-life'), config: { name: '生活', tabs: [{ id: 'tasks', name: '事项', url: 'http://127.0.0.1:4340/' }, { id: 'board', name: '看板', file: '{data}/index.html', empty: 'empty.html' }] } },
    tool: { dir: path.join(top, 't-tool'), config: { name: '工具箱', requiresTemplates: ['video'] } },
    broken: { dir: path.join(top, 't-broken'), config: { name: '缺件', requiresTemplates: ['video', 'gone'] } },
    study: { dir: path.join(top, 't-study'), config: { name: '学习', limit: 1, tabs: [{ id: 'plan', name: '计划', url: 'http://127.0.0.1:3100/?t={template}' }] } },
  };
  const skills = { templateManifest: async id => manifests[id] || null };
  const tree = createTree({ home, self: { id: 'catbox', dir: self, name: '猫窝' }, skills, trash: path.join(top, 'trash') });

  // requiresTemplates：要用的模板没装就建不了，说清缺哪个；装齐了照常建
  await assert.rejects(tree.add({ parent: 'life', name: '缺件', template: 'broken' }), /还要装模板「gone」才能用/);
  assert.ok(await tree.add({ parent: 'life', name: '工具箱', template: 'tool' }));
  // requires 拦截：video 只能建在 media 下面
  await assert.rejects(tree.add({ parent: 'life', name: '错放', template: 'video' }), /需要放在「自媒体」或「视频」下面/);
  // 建在 media 下面：自动放进 videos/、建 dirs、写 chat.json、展开 {data}
  const vid = await tree.add({ parent: 'media', name: '第一条', template: 'video' });
  assert.equal(vid, 'media.第一条');
  const vnode = await tree.find(vid);
  assert.equal(vnode.dir, path.join(media, 'videos', '第一条'));
  assert.equal(vnode.template, 'video');
  assert.ok((await stat(path.join(vnode.dir, 'sources'))).isDirectory());
  assert.ok((await stat(path.join(vnode.dir, 'project'))).isDirectory());
  assert.match(vnode.tabs[0].url, new RegExp(`data=${encodeURIComponent(path.join(vnode.dir, '.catbox', 'tabs', 'edit')).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
  // requires 写一组：视频下面还能再挂视频，目录建在上级视频目录里
  const sub = await tree.add({ parent: vid, name: '下级版', template: 'video' });
  assert.equal(sub, 'media.第一条.下级版');
  assert.equal((await tree.find(sub)).dir, path.join(media, 'videos', '第一条', '下级版'));
  assert.ok((await stat(path.join(media, 'videos', '第一条', '下级版', 'project'))).isDirectory());

  // 生成型页面 file 里的 {data} 拼进网址：各系统都是 /（Windows 上 path.join 会拼出反斜杠，网址成了 .catbox%5Ctabs）
  assert.equal((await tree.find('life')).tabs.find(t => t.id === 'board').url, '/raw/life/.catbox/tabs/board/index.html');

  // 也挂在 media 下、但不在 suggests 里的（直播）：放在自媒体目录下，不进 videos/
  const live = await tree.add({ parent: 'media', name: '直播', template: 'live' });
  assert.equal((await tree.find(live)).dir, path.join(media, '直播'));

  // limit 限数：同一个上级下最多 1 个 study
  const s1 = await tree.add({ parent: 'life', name: '学习一', template: 'study' });
  assert.equal((await tree.find(s1)).template, 'study');
  await assert.rejects(tree.add({ parent: 'life', name: '学习二', template: 'study' }), /最多只能建 1 个/);
  await assert.rejects(tree.add({ parent: 'life', name: '拼错', template: 'studdy' }), /没有这个模板/, '没有的模板不悄悄建成空对话');
});

test('对话靠 .catbox/chat.json 认：直接子目录和 childrenIn 里的自动挂上，层数不限', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-chatjson-')), home = path.join(top, 'home'), self = path.join(top, 'self'), life = path.join(top, 'life');
  await mkdir(home, { recursive: true }); await mkdir(self, { recursive: true });
  const chat = async (dir, t) => { await mkdir(path.join(dir, '.catbox'), { recursive: true }); await writeFile(path.join(dir, '.catbox', 'chat.json'), JSON.stringify(t)); };
  await mkdir(life, { recursive: true });
  await writeFile(path.join(life, 'catbox.json'), JSON.stringify({ name: '生活', childrenIn: 'trips' }));
  await chat(path.join(life, '读书计划'), { id: 'reading' });
  await chat(path.join(life, 'trips', '里斯本'), {});
  await chat(path.join(life, '读书计划', '数学', '速算'), { id: 'drill' });
  await chat(path.join(life, '读书计划', '数学'), { id: 'math' });
  await mkdir(path.join(life, 'personal-assistant', 'deep'), { recursive: true });
  await chat(path.join(life, 'personal-assistant', 'deep', '藏着'), {});
  await writeFile(path.join(home, 'roots.json'), JSON.stringify([{ id: 'life', dir: life }]));
  const tree = createTree({ home, self: { id: 'catbox', dir: self, name: '猫窝' } });
  const ids = async () => (await tree.nodes()).map(n => n.id).sort();
  assert.deepEqual(await ids(), ['catbox', 'life', 'life.reading', 'life.reading.math', 'life.reading.math.drill', 'life.里斯本'].sort(), '普通文件夹里不深翻');
  assert.equal((await tree.find('life.reading')).name, '读书计划', '名字是目录名');
  // 新建：写 chat.json，不写进上级清单
  assert.equal(await tree.add({ parent: 'life.reading.math', name: '应用题' }), 'life.reading.math.应用题');
  assert.deepEqual({ ...JSON.parse(await readFile(path.join(life, '读书计划/数学/应用题/.catbox/chat.json'), 'utf8')), uid: '' }, { id: '应用题', uid: '' });
  assert.equal(JSON.parse(await readFile(path.join(life, 'catbox.json'), 'utf8')).children, undefined);
});

test('猫窝：对话目录在 chats/猫窝（个人数据、下级对话），清单与系统页跟着平台代码走', async () => {
  const { createFiles } = await import('../core/files.mjs');
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-nest-')), home = path.join(top, 'home');
  const code = path.join(top, 'platform'), nest = path.join(top, 'chats', '猫窝'), kid = path.join(nest, '上线');
  await mkdir(home, { recursive: true }); await mkdir(path.join(code, 'tabs', 'x'), { recursive: true }); await mkdir(path.join(kid, '.catbox'), { recursive: true });
  await writeFile(path.join(code, 'catbox.json'), JSON.stringify({ name: '猫窝', tabs: [{ id: 'x', name: '设置', file: 'tabs/x/index.html' }] }));
  await writeFile(path.join(code, 'tabs', 'x', 'index.html'), '<p>系统页</p>');
  await writeFile(path.join(kid, '.catbox', 'chat.json'), JSON.stringify({ id: 'launch', name: '上线' }));
  await writeFile(path.join(nest, 'a.txt'), '数据');
  const tree = createTree({ home, self: { id: 'catbox', dir: nest, name: '猫窝', manifest: path.join(code, 'catbox.json') } });
  const me = await tree.find('catbox');
  assert.equal(me.dir, nest);
  assert.deepEqual(me.tabs.map(t => t.url), ['/raw/catbox/tabs/x/index.html']);
  // 在猫窝自己的对话里做出一页（记在 chat.json）：排在后面，平台自带的「设置」不被顶掉
  await mkdir(path.join(nest, '.catbox'), { recursive: true });
  await writeFile(path.join(nest, '.catbox', 'chat.json'), JSON.stringify({ id: 'catbox', tabs: [{ id: 'p', name: '预览', file: 'p.html' }] }));
  assert.deepEqual((await tree.find('catbox')).tabs.map(t => t.name), ['设置', '预览']);
  assert.deepEqual((await tree.nodes()).filter(n => n.parent === 'catbox').map(n => n.id), ['catbox.launch'], '下级对话是 chats/猫窝 的直接子目录');
  // 指定外部目录建的下级：记在 chats/猫窝 的清单里，左栏看得到，归档时从那里拿掉，平台代码里的清单不动
  const before = await readFile(path.join(code, 'catbox.json'), 'utf8'), out = path.join(top, '外面的');
  const id = await tree.add({ name: '外面的', dir: out, parent: 'catbox' });
  assert.equal((await tree.find(id))?.dir, out);
  await tree.remove(id, { into: path.join(top, 'trash') });
  assert.equal((await tree.nodes()).some(n => n.id === id), false);
  assert.deepEqual(JSON.parse(await readFile(path.join(nest, 'catbox.json'), 'utf8')).children || [], []);
  assert.equal(await readFile(path.join(code, 'catbox.json'), 'utf8'), before);
  const files = createFiles({ tree, code: { catbox: code } });
  const { realpath } = await import('node:fs/promises');
  assert.equal((await files.inside('catbox', 'tabs/x/index.html', { fallback: true }))?.real, await realpath(path.join(code, 'tabs/x/index.html')), '系统页从代码目录找到');
  assert.equal((await files.inside('catbox', 'a.txt', { fallback: true }))?.real, await realpath(path.join(nest, 'a.txt')), '数据从对话目录找到');
  assert.equal(await files.inside('catbox', 'tabs/x/index.html'), null, '浏览文件只看对话目录');
});

test('在 chat.json 里加页：原来看得到的那几页一页不少（自己清单里的、上级清单里写的），加的接在后面', async t => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-addtab-')), home = path.join(top, 'home'), up = path.join(top, '上级'), kid = path.join(up, '下级');
  t.after(() => rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  await mkdir(home, { recursive: true }); for (const d of [up, kid]) await mkdir(path.join(d, '.catbox'), { recursive: true });
  await writeFile(path.join(home, 'roots.json'), JSON.stringify([{ id: 'up', dir: up }]));
  await writeFile(path.join(up, 'catbox.json'), JSON.stringify({ name: '上级', tabs: [{ name: '总览', file: 'a.html' }], children: [{ id: 'kid', name: '下级', dir: '下级', tabs: [{ name: '进度', file: 'b.html' }] }] }));
  const tree = createTree({ home, self: { id: 'catbox', dir: path.join(top, 'nest'), name: '猫窝' } }), names = async id => (await tree.find(id)).tabs.map(x => x.name);
  assert.deepEqual([await names('up'), await names('up.kid')], [['总览'], ['进度']]);
  await writeFile(path.join(up, '.catbox', 'chat.json'), JSON.stringify({ id: 'up', tabs: [{ name: '新页', file: 'n.html' }] }));
  await writeFile(path.join(kid, '.catbox', 'chat.json'), JSON.stringify({ id: 'kid', tabs: [{ name: '新页', file: 'n.html' }] }));
  tree.invalidate?.();
  assert.deepEqual([await names('up'), await names('up.kid')], [['总览', '新页'], ['进度', '新页']]);
});

test('文件接口不给 runtime（只放行日志、上传附件、交接稿、浏览器截图）、signing/、.local、.env 和钥匙类文件，普通文件照给', async () => {
  const { createFiles } = await import('../core/files.mjs');
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-secret-')), home = path.join(top, 'home'), nest = path.join(top, 'chats', '猫窝');
  await mkdir(home, { recursive: true }); await mkdir(nest, { recursive: true });
  const put = async (rel, text = 'x') => { await mkdir(path.dirname(path.join(top, rel)), { recursive: true }); await writeFile(path.join(top, rel), text); };
  const secrets = ['runtime/connections/google/token.json', 'runtime/devices.json', 'runtime/pins.json', 'runtime/tls/key.pem', 'runtime/browser-extension-token', 'runtime/android.keystore', 'runtime/android-keystore.pass', 'signing/android.keystore', 'signing/README.md', 'signing', 'runtime/catbox.sqlite3', 'runtime/theme.json', 'runtime/trash/x/a.md', 'runtime', 'chats/a/.local/media/key.json', 'chats/a/.env', 'chats/a/release.keystore'];
  for (const s of secrets) if (s !== 'runtime' && s !== 'signing') await put(s);
  await put('runtime/logs/run.log'); await put('runtime/uploads/a.png'); await put('chats/a/notes.md');
  const tree = createTree({ home, self: { id: 'catbox', dir: nest, name: '猫窝' } });
  const files = createFiles({ tree, roots: { catbox: top } });
  for (const s of secrets) assert.equal(await files.inside('catbox', s), null, s);
  assert.ok(await files.inside('catbox', 'runtime/logs/run.log'));
  assert.ok(await files.inside('catbox', 'runtime/uploads/a.png'));
  assert.ok(await files.inside('catbox', 'chats/a/notes.md'));
});

test('猫窝的两个服务按这一套实际的端口报（试用版、另起的一套不显示正式版的状态）', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-ports-')), home = path.join(top, 'home'), code = path.join(top, 'platform'), nest = path.join(top, 'chats', '猫窝');
  await mkdir(home, { recursive: true }); await mkdir(code, { recursive: true }); await mkdir(nest, { recursive: true });
  await writeFile(path.join(code, 'catbox.json'), JSON.stringify({ name: '猫窝', services: [{ name: '主服务', port: 4500 }, { name: '对话服务', port: 4501 }] }));
  const tree = createTree({ home, self: { id: 'catbox', dir: nest, name: '猫窝', manifest: path.join(code, 'catbox.json'), ports: { 4500: 4510, 4501: 4511 } } });
  assert.deepEqual((await tree.find('catbox')).services.map(s => s.port), [4510, 4511]);
});

test('树：最上层新建的对话名字跟目录名一样（chat.json 不写 name）时，左栏显示原名，不显示编号', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-rootname-')), home = path.join(top, 'home');
  await mkdir(home, { recursive: true }); await mkdir(path.join(top, 'self'), { recursive: true });
  const tree = createTree({ home, self: { id: 'catbox', dir: path.join(top, 'self'), name: '平台' }, trash: path.join(top, 'trash') });
  const id = await tree.add({ name: '猫猫😺 旅行 2', dir: path.join(top, 'chats', '猫猫😺 旅行 2') });
  assert.notEqual(id, '猫猫😺 旅行 2', '编号是去掉怪字的');
  assert.equal((await tree.nodes()).find(n => n.id === id).name, '猫猫😺 旅行 2');
});

test('树：同一层建两个同名的，第二个往后编号用自己的目录，不覆盖第一个；名字以点开头的目录不变成看不见的；已经挂着的目录不能再挂一次', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-samename-')), home = path.join(top, 'home'), life = path.join(top, 'life');
  await mkdir(home, { recursive: true }); await mkdir(path.join(top, 'self'), { recursive: true });
  await mkdir(path.join(life, '.catbox'), { recursive: true }); await writeFile(path.join(life, '.catbox', 'chat.json'), JSON.stringify({ id: 'life', name: '生活' }));
  await writeFile(path.join(home, 'roots.json'), JSON.stringify([{ id: 'life', dir: life }]));
  const tree = createTree({ home, self: { id: 'catbox', dir: path.join(top, 'self'), name: '平台' }, trash: path.join(top, 'trash') });
  const a = await tree.add({ parent: 'life', name: '同名' }), b = await tree.add({ parent: 'life', name: '同名' });
  const ns = await tree.nodes(), na = ns.find(n => n.id === a), nb = ns.find(n => n.id === b);
  assert.ok(na && nb, '两个都在');
  assert.notEqual(na.dir, nb.dir, '各用各的目录');
  assert.equal(JSON.parse(await readFile(path.join(na.dir, '.catbox', 'chat.json'), 'utf8')).id, '同名', '第一个没被覆盖');
  const c = await tree.add({ parent: 'life', name: '../../逃出去' });
  const nc = (await tree.nodes()).find(n => n.id === c);
  assert.ok(nc, '点开头的名字建出来看得见');
  assert.ok(path.resolve(nc.dir).startsWith(path.resolve(life) + path.sep), '目录在上级里面');
  await assert.rejects(tree.add({ name: '又一个生活', dir: life }), /已经是一段对话/, '已经挂着的目录不能再挂');
});

test('树：名字里的换行、Tab 压成空格；目录名 Mac、Windows 都放得下（? * < > | " 换掉、结尾的点去掉、CON 这类保留名改掉）；最上层没给目录就放进对话总目录', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-safenames-')), home = path.join(top, 'home'), life = path.join(top, 'life'), chats = path.join(top, 'chats');
  await mkdir(home, { recursive: true }); await mkdir(path.join(top, 'self'), { recursive: true });
  await mkdir(path.join(life, '.catbox'), { recursive: true }); await writeFile(path.join(life, '.catbox', 'chat.json'), JSON.stringify({ id: 'life', name: '生活' }));
  await writeFile(path.join(home, 'roots.json'), JSON.stringify([{ id: 'life', dir: life }]));
  const tree = createTree({ home, self: { id: 'catbox', dir: path.join(top, 'self'), name: '平台' }, chatsDir: chats, trash: path.join(top, 'trash') });
  const made = async (name, parent = 'life') => { const id = await tree.add({ parent, name }); return (await tree.nodes()).find(n => n.id === id); };
  const a = await made('第一行\n第二行\t尾巴');
  assert.equal(a.name, '第一行 第二行 尾巴');
  assert.equal(path.basename(a.dir), '第一行 第二行 尾巴');
  assert.equal(path.basename((await made('a?b*c<d>e|f"g')).dir), 'a-b-c-d-e-f-g');
  assert.equal(path.basename((await made('收尾...')).dir), '收尾');
  assert.equal(path.basename((await made('CON')).dir), 'CON-');
  assert.equal(path.basename((await made('nul.txt')).dir), 'nul-.txt', '带后缀的保留名，改的是点前面那一段');
  assert.equal((await made('全角　空格')).name, '全角　空格', '全角空格是名字的一部分，不动');
  await tree.rename(a.id, '改\n名');
  assert.equal((await tree.find(a.id)).name, '改 名');
  // 最上层：没给目录放进对话总目录，目录名同一套规矩；同名的往后编号
  const t1 = await made('出差?', ''), t2 = await made('出差?', '');
  assert.equal(t1.dir, path.join(chats, '出差-'));
  assert.equal(t2.dir, path.join(chats, '出差- 2'));
});

test('安全：安卓 JS 桥注入到每一层框，能动配对、换电脑、开调试的方法都先验钥匙；麦克风/相机只给配对电脑的页面', async () => {
  const { readFile } = await import('node:fs/promises');
  const java = await readFile(new URL('../android/src/local/catbox/workbench/MainActivity.java', import.meta.url), 'utf8');
  const gateIdx = java.indexOf('if (!keyOk(k)) return errRes("unauthorized");');
  assert.ok(gateIdx > 0, '通用桥必须有统一钥匙闸门');
  const gated = java.slice(gateIdx, java.indexOf('private final class Bridge'));
  for (const name of ['host.list', 'host.choose', 'host.use', 'host.add', 'host.remove', 'host.pair', 'web.debugSet', 'overlay.show', 'notify.setMode', 'notify.setConfig', 'clipboard.read', 'location.get', 'permission.request']) {
    assert.ok(gated.includes(`case "${name}":`), `${name} 必须在钥匙闸门之后`);
  }
  assert.match(java, /if \(!failed\) giveKey\(view, loaded\)/, '钥匙只在主页面载入成功时放');
  assert.match(java, /if \(!sameSite\(from, at\)\) \{ req\.deny\(\); return; \}/, '麦克风与相机按源授权');
});

test('安全：安卓 App 不走明文（只放行本机自己）、挡混合内容、证书只认配对时钉住的指纹', async () => {
  const { readFile } = await import('node:fs/promises');
  const read = p => readFile(new URL(`../android/${p}`, import.meta.url), 'utf8');
  const [manifest, net, java] = await Promise.all([read('AndroidManifest.xml'), read('res/xml/net.xml'), read('src/local/catbox/workbench/MainActivity.java')]);
  assert.match(manifest, /android:networkSecurityConfig="@xml\/net"/, '用这份网络安全配置');
  assert.doesNotMatch(manifest, /usesCleartextTraffic="true"/);
  assert.match(net, /<base-config cleartextTrafficPermitted="false"/, '默认不许明文');
  const open = [...net.matchAll(/<domain[^>]*>([^<]+)<\/domain>/g)].map(m => m[1].trim()).sort();
  assert.deepEqual(open, ['127.0.0.1', 'localhost'], '明文只放行本机');
  assert.match(java, /setMixedContentMode\(WebSettings\.MIXED_CONTENT_NEVER_ALLOW\)/);
  const ssl = java.slice(java.indexOf('onReceivedSslError'), java.indexOf('onPageStarted'));
  assert.match(ssl, /if \(sb\.toString\(\)\.equalsIgnoreCase\(pin\)\) \{ handler\.proceed\(\); return; \}/, '只有指纹对上才放行');
  assert.match(ssl, /\} catch \(Exception ignored\) \{ \}\s*handler\.cancel\(\);\s*\}/, '别的一律拒绝');
  assert.equal((ssl.match(/proceed\(\)/g) || []).length, 1);
});

test('对话页样式表没加载成功：重试几次，每次的地址都是「?_r=」或原有参数后「&_r=」，不会拼成没有问号的', async () => {
  const html = await readFile(path.join(platRoot, 'lib/agent/chat.html'), 'utf8');
  const code = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]).find(c => c.includes('catboxCss'));
  const hrefs = [];
  const link = href => ({ href, cloneNode() { return link(this.href); }, replaceWith(n) { hrefs.push(n.href); } });
  const ctx = { document: { documentElement: { classList: { add() {}, contains: () => false } }, querySelectorAll: () => [] }, sessionStorage: { getItem: () => null, setItem() {} }, location: { reload() {} }, addEventListener() {}, setTimeout: fn => fn(), Date, WeakSet };
  ctx.window = ctx;
  vm.runInNewContext(code, ctx);
  for (const start of ['http://x/chat.css', 'http://x/chat.css?v=2']) {
    hrefs.length = 0;
    let n = link(start);
    for (let i = 0; i < 3; i++) { ctx.window.catboxCss(n); n = link(hrefs.at(-1)); }
    for (const h of hrefs) assert.match(h, start.includes('?') ? /^http:\/\/x\/chat\.css\?v=2&_r=\d+$/ : /^http:\/\/x\/chat\.css\?_r=\d+$/, h);
  }
});

test('安卓壳存文件、收通知的证书校验带主机名：网络安全配置分了域名时，不带的会把正规证书也拒掉', async () => {
  const src = await readFile(path.join(platRoot, 'android/src/local/catbox/workbench/Saver.java'), 'utf8');
  assert.match(src, /X509TrustManagerExtensions\(sys\)/);
  assert.match(src, /byHost\.checkServerTrusted\(chain, auth, host\)/);
  assert.doesNotMatch(src, /base\.checkServerTrusted/);
});

// 本机有 JDK 才跑（安卓壳打包也要它）
const jdkBin = [process.env.JAVA_HOME, '/opt/homebrew/opt/openjdk@17', '/usr/lib/jvm/default-java'].filter(Boolean).map(d => path.join(d, 'bin')).find(d => existsSync(path.join(d, 'javac')));
test('安卓壳存 data: 地址的文件：百分号逐字节解，「+」不变空格，不成 UTF-8 的字节原样留', { skip: jdkBin ? false : '没装 JDK' }, async () => {
  const src = await readFile(path.join(platRoot, 'android/src/local/catbox/workbench/Saver.java'), 'utf8');
  const fn = src.match(/  static byte\[\] percentBytes\(String s\) \{[\s\S]*?\n  \}\n/)?.[0];
  assert.ok(fn, '有 percentBytes');
  assert.match(src, /: percentBytes\(body\);/, 'data: 地址用它解');
  const dir = await mkdtemp(path.join(tmpdir(), 'catbox-java-'));
  try {
    await writeFile(path.join(dir, 'T.java'), `import java.io.ByteArrayOutputStream;\nimport java.nio.charset.StandardCharsets;\npublic class T {\n${fn}\n  public static void main(String[] a) { StringBuilder o = new StringBuilder(); for (byte b : percentBytes(a[0])) o.append(String.format("%02x", b & 0xff)); System.out.print(o); }\n}\n`);
    const c = spawnSync(path.join(jdkBin, 'javac'), ['-d', dir, path.join(dir, 'T.java')], { encoding: 'utf8' });
    assert.equal(c.status, 0, c.stderr);
    const hex = s => spawnSync(path.join(jdkBin, 'java'), ['-cp', dir, 'T', s], { encoding: 'utf8' }).stdout;
    assert.equal(hex('a+b%20c'), Buffer.from('a+b c').toString('hex'));
    assert.equal(hex('%FF%00x'), 'ff0078');
    assert.equal(hex('中%E6%96%87'), Buffer.from('中文').toString('hex'));
    assert.equal(hex('100%'), Buffer.from('100%').toString('hex'), '不成对的 % 照原样');
  } finally { await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
});

test('独立 Git 仓库对话挂载/创建自动排除 .catbox/（兼容根、子目录、worktree，幂等且不动总仓）', async t => {
  const { excludeCatboxInGit } = await import('../core/chat-agents.mjs');
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-git-excl-'));
  t.after(() => rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const home = path.join(top, 'home'), selfDir = path.join(top, 'self');
  const repo = path.join(top, 'ext-repo'), sub = path.join(repo, 'packages', 'app'), wt = path.join(top, 'ext-wt');
  for (const d of [home, selfDir, repo, sub]) await mkdir(d, { recursive: true });
  await writeFile(path.join(home, 'roots.json'), '[]');

  const git = (cwd, ...args) => {
    const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
    assert.equal(r.status, 0, `git ${args.join(' ')} failed: ${r.stderr}`);
    return r.stdout;
  };
  git(repo, 'init');
  git(repo, 'config', 'user.email', 'test@example.com');
  git(repo, 'config', 'user.name', 'Test');
  await writeFile(path.join(repo, 'README.md'), '# ext\n');
  git(repo, 'add', 'README.md');
  git(repo, 'commit', '-m', 'init');

  const tree = createTree({ home, self: { id: 'catbox', dir: selfDir, name: '猫窝' }, trash: path.join(top, 'trash') });
  await tree.add({ name: '外部仓库', dir: repo });

  const excludePath = path.join(repo, '.git', 'info', 'exclude');
  const excl1 = await readFile(excludePath, 'utf8');
  assert.match(excl1, /^\/\.catbox\/$/m, '仓库根挂载自动写入 /.catbox/');
  assert.equal(git(repo, 'status', '--short').trim(), '', 'git status 不出现未跟踪 .catbox/');

  // 幂等：重复调用不重复追加
  assert.equal(await excludeCatboxInGit(repo), false);
  const excl2 = await readFile(excludePath, 'utf8');
  assert.equal(excl2, excl1, '重复调用幂等不重复写入');

  // 子目录挂载：先清掉根级规则测试子目录精确规则 /packages/app/.catbox/
  await writeFile(excludePath, '# clean\n');
  assert.equal(await excludeCatboxInGit(sub), true);
  await mkdir(path.join(sub, '.catbox'), { recursive: true });
  await writeFile(path.join(sub, '.catbox', 'AGENTS.md'), '# sub\n');
  const exclSub = await readFile(excludePath, 'utf8');
  assert.match(exclSub, /^\/packages\/app\/\.catbox\/$/m, '子目录写入相对路径规则');
  assert.equal(await excludeCatboxInGit(sub), false, '子目录规则同样幂等');
  assert.equal(git(repo, 'status', '--short', 'packages').trim(), '', '子目录 .catbox/ 已被排除');

  // worktree：.git 是文件，commondir 指向共享 .git，写入共享 info/exclude
  git(repo, 'worktree', 'add', '-b', 'wt-branch', wt);
  await writeFile(excludePath, '# wt-test'); // 故意不带末尾换行，顺便验换行规范
  await tree.add({ name: '工作树仓库', dir: wt });
  const exclWt = await readFile(excludePath, 'utf8');
  assert.equal(exclWt, '# wt-test\n/.catbox/\n', 'worktree 写入共享 info/exclude 且补齐换行');
  assert.equal(git(wt, 'status', '--short').trim(), '', 'worktree 内 git status 为空');

  // 不改动 CatBox 总仓自己的 .git/info/exclude
  assert.equal(await excludeCatboxInGit(platRoot), false, '跳过 CatBox 总仓自身');
});

test('外部目录缺失时保留自定义对话名（add 与 rename 缓存进 roots.json，missing 不回退目录名）', async t => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-missing-name-'));
  let box;
  t.after(async () => {
    if (box) { box.server.closeAllConnections?.(); box.server.close(); }
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const home = path.join(top, 'home'), chats = path.join(top, 'chats'), nest = path.join(chats, '猫窝');
  const extDir = path.join(top, 'raw-folder-name');
  for (const d of [home, nest, extDir]) await mkdir(d, { recursive: true });
  await writeFile(path.join(home, 'roots.json'), '[]');

  box = createCatbox({ home, selfDir: platRoot, bundleDir: top, chatsDir: chats, catboxDir: nest, agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${box.server.address().port}`;

  const id = await box.tree.add({ name: '我的自定义项目', dir: extDir });
  // 挪走外部目录模拟暂时缺失
  const movedAway = path.join(top, 'moved-away');
  const { rename } = await import('node:fs/promises');
  await renameRetry(extDir, movedAway);

  let data = await fetch(`${base}/api/tree`).then(r => r.json());
  let node = data.nodes.find(n => n.id === id);
  assert.equal(node?.missing, true);
  assert.equal(node?.name, '我的自定义项目', 'add 挂载后目录缺失仍保留自定义名称');

  // 挪回来改名，再挪走，仍保留改后的名字
  await renameRetry(movedAway, extDir);
  await box.tree.rename(id, '改名后的项目');
  await renameRetry(extDir, movedAway);

  data = await fetch(`${base}/api/tree`).then(r => r.json());
  node = data.nodes.find(n => n.id === id);
  assert.equal(node?.missing, true);
  assert.equal(node?.name, '改名后的项目', 'rename 改名后目录缺失仍保留新名称');
});

test('防暴力限流 HTTP 429 不触发 onError 错误日志，5xx 仍照常记录', async t => {
  const { selfTls } = await import('../lib/tls.mjs');
  const https = await import('node:https');
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-429-'));
  t.after(() => rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
  const tls = await selfTls(path.join(top, 'tls'));
  const devices = {
    async check() { return null; },
    async pair() { return ''; },
    async pairPassword() { return { ok: false, locked: true, retryAfter: 45 }; },
    async webInfo() { return { enabled: true }; },
  };
  const errors = [];
  const { site, server } = createPlatform({
    devices, term: () => {}, root: platRoot, tls, sitePort: 4598,
    onError: (err, ctx) => errors.push({ message: err.message, status: ctx.status, path: ctx.path }),
    handlers: [async ({ url, send }) => {
      if (url.pathname === '/api/boom') { send(500, { error: '测试内部故障' }); return true; }
      return false;
    }],
  });
  t.after(() => { site.closeAllConnections?.(); site.close(); server.closeAllConnections?.(); server.close(); });
  await new Promise(r => site.listen(0, '127.0.0.1', r));
  await new Promise(r => server.listen(0, '127.0.0.1', r));

  const port = site.address().port;
  const loginRes = await new Promise((resolve, reject) => {
    const r = https.request({
      host: '127.0.0.1', port, path: '/api/devices/login', method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' },
      rejectUnauthorized: false,
    }, res => {
      let data = ''; res.on('data', d => { data += d; });
      res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(data) }));
    });
    r.on('error', reject);
    r.end(JSON.stringify({ password: 'wrong' }));
  });
  assert.equal(loginRes.status, 429);
  assert.equal(loginRes.body.retryAfter, 45);
  assert.deepEqual(errors, [], '429 防暴力限流不应记入 onError 错误日志');

  const boom = await fetch(`http://127.0.0.1:${server.address().port}/api/boom`);
  assert.equal(boom.status, 500);
  assert.equal(errors.length, 1);
  assert.equal(errors[0].status, 500);
});
