import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createTermProxy } from '../lib/term-proxy.mjs';
import { createSvcProxy } from '../lib/svc-proxy.mjs';
import { createAgents } from '../lib/agent/agents.mjs';
import { createSwitch } from '../lib/agent/switch.mjs';
import { createProcs } from '../core/procs.mjs';
import { createSkills } from '../core/skills.mjs';
import { createInventory } from '../core/inventory.mjs';
import { createRuns } from '../core/runs.mjs';
import { createDev } from '../core/dev.mjs';
import { createFiles } from '../core/files.mjs';
import { keepCopies } from '../core/snapshot-plan.mjs';
import { createCatbox } from '../server.mjs';

const call = async (mod, { method = 'POST', pathname, body = {}, remote = false } = {}) => {
  let status = 0, payload = null;
  const handled = await mod.handle({
    req: { method, headers: { 'x-catbox': '1' } },
    res: null,
    url: new URL(`http://127.0.0.1:4500${pathname}`),
    send: (s, v) => { status = s; payload = v; },
    body: async () => body,
    remote,
  });
  return { handled, status, payload };
};

test('安全：/term/api/quit 禁止经主服务代理转发，不触达对话服务', async () => {
  let hit = 0;
  const upstream = http.createServer((req, res) => { hit++; res.writeHead(200); res.end('ok'); });
  await new Promise(r => upstream.listen(0, '127.0.0.1', r));
  const upPort = upstream.address().port;
  const proxy = createTermProxy({ termInfo: async () => ({ port: upPort, token: 'secret' }) });
  const front = http.createServer((req, res) => proxy(req, res, new URL(req.url, 'http://127.0.0.1')));
  await new Promise(r => front.listen(0, '127.0.0.1', r));
  try {
    const fPort = front.address().port;
    const r1 = await fetch(`http://127.0.0.1:${fPort}/term/api/quit`, { method: 'POST' });
    assert.equal(r1.status, 403);
    const r2 = await fetch(`http://127.0.0.1:${fPort}/term/api/quit/now`, { method: 'POST' });
    assert.equal(r2.status, 403);
    // 双斜杠、反斜杠开头的写法对话服务会当成主机名吃掉，剩下的正好是被拦的路径
    for (const p of ['/term//x/api/quit', '/term//x/api/agent/note', '/term/\\x/api/quit']) await new Promise((done, bad) => http.request({ host: '127.0.0.1', port: fPort, path: p, method: 'POST' }, r => { r.resume(); r.on('end', done); }).on('error', bad).end());
    assert.equal(hit, 0, '绝不能转发到上游 chat-server');
    const r3 = await fetch(`http://127.0.0.1:${fPort}/term/api/sessions`);
    assert.equal(r3.status, 200);
    assert.equal(hit, 1);
  } finally {
    front.close();
    upstream.close();
  }
});

test('配过对的设备能改 Agent 命令；试用版不碰宿主（全局技能、残留进程、备份目标、模板服务）', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'cb-sec-'));
  try {
    let saved = { current: 'claude', overrides: {}, custom: [] };
    const agents = createAgents({
      store: { read: async () => saved, write: async v => { saved = v; } },
      has: () => true,
      models: async () => ({}),
    });
    // 配过对的设备跟本机一样能改 Agent 命令
    const rCmd = await call(agents, { pathname: '/api/agents', body: { overrides: { claude: 'my-claude' } }, remote: true });
    assert.equal(rCmd.status, 200);
    assert.equal(saved.overrides.claude, 'my-claude');

    const sw = createSwitch({
      agents,
      chat: { term: async () => null, ensure: async () => ({ ok: false }) },
      store: { find: async () => null },
      dir: path.join(dir, 'handoffs'),
      usage: { forModel: async () => [], authNeeded: async () => false },
    });

    const tree = { nodes: async () => [{ id: 'catbox', name: '猫窝', dir, services: [] }], find: async () => ({ id: 'catbox', name: '猫窝', dir, services: [] }), trail: async () => [] };
    const skills = createSkills({ tree, skillsDir: path.join(dir, 'skills'), tplDir: path.join(dir, 'tpls'), rootDir: dir });

    const inv = createInventory({ home: dir, tree, toolsDir: path.join(dir, 'tools') });

    const runs = createRuns({ home: dir, tree, rootDir: dir });

    const dev = createDev({ home: dir, dataDir: dir, tree, selfDir: dir });

    // 试用版隔离：CATBOX_STAGING 下不准同步全局技能、杀宿主残留、改备份目标、停模板服务
    const prevStaging = process.env.CATBOX_STAGING;
    process.env.CATBOX_STAGING = '1';
    try {
      assert.equal((await call(skills, { pathname: '/api/skills/sync' })).status, 403);
      assert.equal((await call(runs, { pathname: '/api/runs/kill', body: { pid: 999999 } })).status, 403);
      assert.equal((await call(dev, { pathname: '/api/dev/backup-target', body: { kind: 'off' } })).status, 403);
    } finally {
      if (prevStaging === undefined) delete process.env.CATBOX_STAGING;
      else process.env.CATBOX_STAGING = prevStaging;
    }

    const procs = createProcs({ home: dir, tree, canStart: false });
    await assert.rejects(() => procs.stop('catbox', 'svc'), /试用版不停模板服务/);
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

test('安全：文件视图屏蔽扩展凭据文件名，offlineFiles 与 backup.keep 拦截反斜杠穿越', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'cb-file-sec-'));
  try {
    const chatDir = path.join(dir, 'chats', 'demo');
    const localDir = path.join(chatDir, '.local');
    const rtLogs = path.join(dir, 'runtime', 'logs');
    await mkdir(localDir, { recursive: true });
    await mkdir(rtLogs, { recursive: true });
    await mkdir(path.join(chatDir, '.catbox', 'tabs', 'page'), { recursive: true });
    await writeFile(path.join(chatDir, '.catbox', 'chat.json'), JSON.stringify({ id: 'demo', backup: { keep: ['..\\secret.txt', '/etc/passwd', 'a\\b.txt', '.local/ok.txt'] } }));
    await writeFile(path.join(dir, 'chats', 'secret.txt'), 'nope');
    // 防护没了就真拿得到的两个目标：Mac 上是名字带反斜杠的文件和目录，Windows 上反斜杠当分隔符
    await mkdir(path.join(chatDir, 'a'), { recursive: true });
    await writeFile(path.join(chatDir, 'a\\b.txt'), 'nope');
    await mkdir(path.join(chatDir, 'etc'), { recursive: true });
    await writeFile(path.join(chatDir, 'etc', 'passwd'), 'nope');
    for (const page of ['page', 'a\\b']) {
      await mkdir(path.join(chatDir, '.catbox', 'tabs', page), { recursive: true });
      await writeFile(path.join(chatDir, '.catbox', 'tabs', page, 'data.json'), '{}');
    }
    await writeFile(path.join(localDir, 'ok.txt'), 'ok');
    await writeFile(path.join(chatDir, 'id_rsa'), 'PRIVATE KEY');
    await writeFile(path.join(chatDir, 'id_ed25519'), 'PRIVATE KEY');
    await writeFile(path.join(chatDir, 'id_rsa.pub'), 'PUBLIC KEY');
    await writeFile(path.join(chatDir, 'tokens.json'), '{"access_token":"secret"}');
    await writeFile(path.join(chatDir, 'credentials.json'), '{"secret":"1"}');
    await writeFile(path.join(localDir, 'tokens.json'), '{}');
    await writeFile(path.join(localDir, 'google-token.json'), '{}');
    await writeFile(path.join(localDir, 'devices.json'), '{}');
    await writeFile(path.join(localDir, 'android-keystore.pass'), 'pw');
    await writeFile(path.join(localDir, 'state.db'), 'sqlite');
    await writeFile(path.join(rtLogs, 'app.log'), 'hello');
    await writeFile(path.join(rtLogs, 'devices.json'), '{}');

    const tree = {
      nodes: async () => [{ id: 'demo', name: '示例', dir: chatDir, tabs: [], services: [] }],
      find: async id => (id === 'demo' ? { id: 'demo', name: '示例', dir: chatDir, tabs: [], services: [] } : null),
      trail: async () => [],
    };
    const files = createFiles({ tree, roots: { root: dir }, home: path.join(dir, 'runtime') });
    const listLocal = await files.list('demo', '.local', { scope: 'chat' });
    assert.deepEqual(listLocal.entries.map(e => e.name), ['ok.txt']);
    const listRoot = await files.list('demo', '', { scope: 'chat' });
    const rootNames = listRoot.entries.map(e => e.name);
    assert.ok(!rootNames.includes('id_rsa') && !rootNames.includes('id_ed25519'), '无后缀 SSH 私钥不应出现在文件列表');
    assert.ok(!rootNames.includes('tokens.json') && !rootNames.includes('credentials.json'), '凭据 JSON 不应出现在文件列表');
    assert.ok(rootNames.includes('id_rsa.pub'), 'SSH 公钥 .pub 仍允许查看');
    const listNoScope = await files.list('demo', '');
    assert.ok(!listNoScope.entries.map(e => e.name).includes('tokens.json'), '无 scope 列表同样屏蔽 tokens.json');
    let rKey = 0, rTok = 0;
    await files.handle({ req: { method: 'GET', headers: {} }, res: null, url: new URL(`http://127.0.0.1:4500/api/file/read?path=${encodeURIComponent(path.join(chatDir, 'id_rsa'))}`), send: s => { rKey = s; } });
    await files.handle({ req: { method: 'GET', headers: {} }, res: null, url: new URL(`http://127.0.0.1:4500/api/file/read?path=${encodeURIComponent(path.join(chatDir, 'tokens.json'))}`), send: s => { rTok = s; } });
    assert.equal(rKey, 404);
    assert.equal(rTok, 404, '/api/file/read 同样拒绝 tokens.json');

    const listRt = await files.list('demo', 'runtime/logs', { scope: 'root' }).catch(() => null);
    // 直接校验 /api/file/read 拒绝 runtime/logs/devices.json，放行 runtime/logs/app.log
    let rBad = 0, rGood = 0;
    await files.handle({ req: { method: 'GET', headers: {} }, res: null, url: new URL(`http://127.0.0.1:4500/api/file/read?path=${encodeURIComponent(path.join(rtLogs, 'devices.json'))}`), send: s => { rBad = s; } });
    await files.handle({ req: { method: 'GET', headers: {} }, res: null, url: new URL(`http://127.0.0.1:4500/api/file/read?path=${encodeURIComponent(path.join(rtLogs, 'app.log'))}`), send: s => { rGood = s; } });
    assert.equal(rBad, 404);
    assert.equal(rGood, 200);
    assert.equal(listRt, null);

    // offlineFiles 拦截含反斜杠的页面路径；正常那一页照样列得出来
    const offline = async page => {
      let got = null;
      await files.handle({ req: { method: 'GET', headers: {} }, res: null, url: new URL(`http://127.0.0.1:4500/api/offline/files?page=${encodeURIComponent(page)}`), send: (_, v) => { got = v; } });
      return got?.files;
    };
    assert.equal((await offline('/raw/demo/.catbox/tabs/page/index.html')).length, 1);
    assert.deepEqual(await offline('/raw/demo/.catbox/tabs/a\\b/index.html'), []);

    // keepCopies 不认反斜杠和绝对路径的声明，只拷正常的那条
    const copied = await keepCopies({ chatsDir: path.join(dir, 'chats'), templatesDir: path.join(dir, 'tpls') });
    assert.deepEqual(copied.map(x => x.rel), ['.local/ok.txt']);
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

test('安全：wait.js 仅放行同源路径或本机 http，shell.js popup 拒绝 /\\ 开头的路径', async () => {
  const { readFile } = await import('node:fs/promises');
  const waitSrc = await readFile(new URL('../tabs/wait/wait.js', import.meta.url), 'utf8');
  const m = /const safeTarget = u => ([^;]+);/.exec(waitSrc);
  assert.ok(m, 'wait.js 应定义 safeTarget');
  const safeTarget = new Function('u', `return (${m[1]});`);
  assert.equal(safeTarget('/svc/4500/app'), '/svc/4500/app');
  assert.equal(safeTarget('http://127.0.0.1:4500/'), 'http://127.0.0.1:4500/');
  assert.equal(safeTarget('http://localhost:3100/x'), 'http://localhost:3100/x');
  assert.equal(safeTarget('data:text/html,<script>alert(1)</script>'), '');
  assert.equal(safeTarget('javascript:alert(1)'), '');
  assert.equal(safeTarget('//evil.example/x'), '');
  assert.equal(safeTarget('/\\evil.example/x'), '');
  assert.equal(safeTarget('https://evil.example/x'), '');

  const shellSrc = await readFile(new URL('../web/shell.js', import.meta.url), 'utf8');
  assert.match(shellSrc, /\/\^\\\/\(\?!\[\/\\\\\]\)\/\.test\(d\.url\)/);
});

test('安全：向主服务发 GET // 畸形路径回 400 不崩进程；备份文件夹校验拦截软链指向 CatBox 内部', async () => {
  const { createPlatform } = await import('../lib/server.mjs');
  const { checkFolder } = await import('../core/backup-target.mjs');
  const { symlink } = await import('node:fs/promises');
  const net = await import('node:net');
  const root = await mkdtemp(path.join(tmpdir(), 'cb-dos-'));
  const srv = createPlatform({ devices: { check: async () => null }, term: () => {}, handlers: [() => false], root });
  try {
    await new Promise(r => srv.server.listen(0, '127.0.0.1', r));
    const port = srv.server.address().port;
    const raw = await new Promise((resolve, reject) => {
      const sock = net.connect(port, '127.0.0.1', () => sock.end('GET // HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n'));
      let data = '';
      sock.on('data', d => { data += d; });
      sock.on('end', () => resolve(data));
      sock.on('error', reject);
    });
    assert.match(raw, /^HTTP\/1\.1 400 /);
    // 进程仍存活可响应正常请求
    const ok = await fetch(`http://127.0.0.1:${port}/`);
    assert.ok(ok.status > 0);
    // 软链绕过 checkFolder 拦截
    const inside = path.join(root, 'chats');
    await mkdir(inside, { recursive: true });
    const link = path.join(tmpdir(), `cb-link-${Date.now()}-${Math.random().toString(16).slice(2)}`);
    try {
      await symlink(inside, link);
      assert.equal(await checkFolder(link, root), '不能选 CatBox 里面的文件夹');
    } finally {
      await rm(link, { force: true });
    }
  } finally {
    await new Promise(r => srv.server.close(r));
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

test('安全：/svc 反代不转到平台自己的端口（就算有页面登记了它），否则请求从 127.0.0.1 进来会被当成本机', async () => {
  let hits = 0;
  const up = http.createServer((q, r) => { hits++; r.end('ok'); });
  await new Promise(r => up.listen(0, '127.0.0.1', r));
  const port = up.address().port;
  try {
    const call = async own => {
      const proxy = createSvcProxy({ allowedPorts: async () => new Set([port]), ownPorts: async () => own });
      const out = { status: 0, body: '' };
      const res = { writeHead(s) { out.status = s; return this; }, setHeader() {}, end(b) { out.body = String(b || ''); out.done(); }, on() {}, once() {}, emit() {}, write() { return true; } };
      const done = new Promise(r => { out.done = r; });
      const req = Object.assign(new (await import('node:events')).EventEmitter(), { method: 'GET', url: `/svc/${port}/`, headers: { host: 'x' }, pipe(d) { d.end(); return d; } });
      const handled = proxy.handle ? proxy.handle(req, res, new URL(`http://x/svc/${port}/`)) : proxy(req, res, new URL(`http://x/svc/${port}/`));
      // 等反代给出回话（res.end）；超时只当失败报出来，不当作等够了
      void Promise.resolve(handled).catch(() => {});
      await Promise.race([done, new Promise((_, j) => setTimeout(() => j(new Error('等不到：反代给出回话')), 10000).unref())]);
      return out;
    };
    const blocked = await call([port]);
    assert.equal(blocked.status, 403, '平台端口必须拒绝');
    assert.equal(hits, 0, '不能转发过去');
  } finally { up.close(); }
});

test('安全：直读 SVG/HTML（/api/file/read?raw=1、todo-img、about/asset）带沙箱 CSP 防同源执行脚本', async () => {
  const { createCatbox } = await import('../server.mjs');
  const plat = path.dirname(path.dirname(new URL(import.meta.url).pathname));
  const top = await mkdtemp(path.join(tmpdir(), 'cb-svgcsp-'));
  const home = path.join(top, 'home'), nest = path.join(top, 'nest');
  await mkdir(path.join(nest, '.catbox'), { recursive: true });
  await mkdir(home, { recursive: true });
  const svgFile = path.join(nest, 'icon.svg');
  const htmlFile = path.join(nest, 'note.html');
  const pngFile = path.join(nest, 'dot.png');
  await writeFile(svgFile, '<svg xmlns="http://www.w3.org/2000/svg"><script>window.__xss=1</script></svg>');
  await writeFile(htmlFile, '<html><body><script>window.__xss=2</script></body></html>');
  await writeFile(pngFile, Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082', 'hex'));
  const box = createCatbox({ home, selfDir: plat, catboxDir: nest, agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${box.server.address().port}`;
  try {
    const rSvg = await fetch(`${base}/api/file/read?raw=1&path=${encodeURIComponent(svgFile)}`);
    assert.equal(rSvg.status, 200);
    assert.match(rSvg.headers.get('content-security-policy') || '', /sandbox/, '/api/file/read?raw=1 的 SVG 必须带 sandbox CSP');
    const rHtml = await fetch(`${base}/api/file/read?raw=1&path=${encodeURIComponent(htmlFile)}`);
    assert.equal(rHtml.status, 200);
    assert.match(rHtml.headers.get('content-security-policy') || '', /sandbox/, '/api/file/read?raw=1 的 HTML 必须带 sandbox CSP');
    const rPng = await fetch(`${base}/api/file/read?raw=1&path=${encodeURIComponent(pngFile)}`);
    assert.equal(rPng.status, 200);
    assert.doesNotMatch(rPng.headers.get('content-security-policy') || '', /sandbox/, 'PNG 不需要 sandbox CSP');
    // 对话目录里的 SVG（待办配图拷进来的、下载的附件）从 /raw 直接打开也不许跑脚本，304 照样带着
    const rRaw = await fetch(`${base}/raw/catbox/icon.svg`);
    assert.equal(rRaw.status, 200);
    assert.match(rRaw.headers.get('content-security-policy') || '', /sandbox/, '/raw 的 SVG 必须带 sandbox CSP');
    const again = await fetch(`${base}/raw/catbox/icon.svg`, { headers: { 'If-None-Match': rRaw.headers.get('etag') } });
    assert.match(again.headers.get('content-security-policy') || '', /sandbox/);
    const rTodo = await fetch(`${base}/api/dev/todo-img?id=catbox&p=${encodeURIComponent(svgFile)}`);
    assert.equal(rTodo.status, 200);
    assert.equal(rTodo.headers.get('x-content-type-options'), 'nosniff');
    assert.match(rTodo.headers.get('content-security-policy') || '', /sandbox/, 'todo-img 的 SVG 必须带 sandbox CSP');
  } finally {
    box.server.closeAllConnections?.();
    box.server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

test('安全：超过 12MB 请求体返回完整 HTTP 413 JSON 响应而非粗暴断连', async () => {
  const { createPlatform } = await import('../lib/server.mjs');
  const root = await mkdtemp(path.join(tmpdir(), 'cb-413-'));
  const srv = createPlatform({
    devices: { check: async () => null },
    term: () => {},
    handlers: [async ctx => { if (ctx.url.pathname === '/api/echo') { await ctx.body(); ctx.send(200, { ok: true }); return true; } return false; }],
    root,
  });
  try {
    await new Promise(r => srv.server.listen(0, '127.0.0.1', r));
    const port = srv.server.address().port;
    const chunk = Buffer.alloc(1024 * 1024, 97);
    for (let round = 0; round < 5; round++) {
      const res = await new Promise((resolve, reject) => {
        const req = http.request({ host: '127.0.0.1', port, path: '/api/echo', method: 'POST', headers: { 'X-Catbox': '1', 'Content-Type': 'application/json' } }, r => {
          let data = '';
          r.on('data', c => { data += c; });
          r.on('end', () => resolve({ status: r.statusCode, body: data }));
        });
        req.on('error', reject);
        for (let i = 0; i < 13; i++) req.write(chunk);
        req.end();
        setTimeout(() => reject(new Error('413 响应超时')), 5000).unref();
      });
      assert.equal(res.status, 413);
      assert.deepEqual(JSON.parse(res.body), { error: '请求太大' });
    }
  } finally {
    srv.server.closeAllConnections?.();
    await new Promise(r => srv.server.close(r));
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

test('安全：/api/devices/* 写接口同样校验 Origin，拦截恶意跨站与 Origin: null', async () => {
  const { createPlatform } = await import('../lib/server.mjs');
  const root = await mkdtemp(path.join(tmpdir(), 'cb-dev-origin-'));
  const srv = createPlatform({
    devices: {
      check: async () => null,
      list: async () => [],
      newCode: () => '0123456789abcdef01',
      pinOf: () => '123456',
      remove: async () => false,
      setWeb: async () => ({ enabled: false }),
    },
    term: async () => {},
    root,
  });
  try {
    await new Promise(r => srv.server.listen(0, '127.0.0.1', r));
    const port = srv.server.address().port;
    for (const ep of ['/api/devices/pair', '/api/devices/web', '/api/devices/remove']) {
      for (const origin of ['https://evil.example', 'null']) {
        const r = await fetch(`http://127.0.0.1:${port}${ep}`, {
          method: 'POST',
          headers: { 'X-Catbox': '1', 'Content-Type': 'application/json', Origin: origin },
          body: '{}',
        });
        assert.equal(r.status, 403, `${ep} 应拦截 Origin=${origin}`);
      }
    }
  } finally {
    srv.server.closeAllConnections?.();
    await new Promise(r => srv.server.close(r));
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

test('安全：createCatbox 使用临时 home 且未传 chatsDir 时，新建顶层对话自动隔离到临时目录，绝不写进真实 chats/', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'cb-chats-iso-'));
  const home = path.join(top, 'home');
  await mkdir(home, { recursive: true });
  const plat = path.dirname(import.meta.dirname);
  const realChats = path.resolve(path.dirname(plat), 'chats');
  const box = createCatbox({ home, selfDir: plat, catboxDir: path.join(top, 'nest'), agentOptions: { models: async () => ({}) } });
  try {
    await new Promise(r => box.server.listen(0, '127.0.0.1', r));
    const port = box.server.address().port;
    const res = await fetch(`http://127.0.0.1:${port}/api/tree/add`, {
      method: 'POST',
      headers: { 'X-Catbox': '1', 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'fresh' }),
    });
    assert.equal(res.status, 200);
    const { id } = await res.json();
    const { nodes } = await (await fetch(`http://127.0.0.1:${port}/api/tree`)).json();
    const node = nodes.find(n => n.id === id);
    assert.ok(node?.dir, '应返回新建对话的目录');
    const dir = path.resolve(node.dir);
    assert.ok(dir.startsWith(path.resolve(path.join(home, 'chats')) + path.sep), `新建目录应落在临时 home/chats 下，实际：${dir}`);
    assert.ok(!dir.startsWith(realChats + path.sep), `绝不能落盘到真实 chats/：${dir}`);
  } finally {
    box.server.closeAllConnections?.();
    await new Promise(r => box.server.close(r));
    await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});
