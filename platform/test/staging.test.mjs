// 试用版跟正式版隔开：数据落在正式版里就不让起；staging.mjs 起的一套对话、数据、端口全是临时的，带好示例；复制进来查的只读原件
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import http from 'node:http';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { inside, leak, NO_PRINTER, quitWhenGone, quitWhenIdle, quitWithMain } from '../lib/isolate.mjs';
import { foreign, ownPids } from '../lib/own-port.mjs';
import { homeTag } from '../lib/home-tag.mjs';
import { createTree } from '../core/tree.mjs';
import { agentEnv } from '../lib/agent/proc.mjs';
import { findCommand } from '../lib/os.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const temp = () => mkdtemp(path.join(tmpdir(), 'catbox-staging-'));
const clean = d => rm(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
const WIN = process.platform === 'win32';

test('护栏：数据目录、个人数据、对话目录、清单里的对话，有一处在正式版里就不让起，软链指过去的也算；两个服务启动时都查', async () => {
  const top = await temp();
  try {
    const root = path.join(top, 'CatBox'), prod = [path.join(root, 'runtime'), path.join(root, 'chats')], own = path.join(top, 'own');
    for (const d of [...prod, own, path.join(root, 'chats', 'a')]) await mkdir(d, { recursive: true });
    const ok = { prod, home: path.join(own, 'home'), dataDir: own, chatsDir: path.join(own, 'chats') };
    assert.equal(leak(ok), '');
    for (const k of ['home', 'dataDir', 'chatsDir']) assert.match(leak({ ...ok, [k]: path.join(root, 'chats', '还没建的') }), /目录/, k);
    assert.equal(inside(path.join(top, 'CatBox', 'chats2'), prod[1]), false, '名字开头一样的不算');
    if (!WIN) { await symlink(prod[1], path.join(own, 'link')); assert.match(leak({ ...ok, chatsDir: path.join(own, 'link', 'x') }), /对话目录/, '软链'); }
    for (const dir of [path.join(root, 'chats', 'a'), 'chats/a']) { await writeFile(path.join(own, 'roots.json'), JSON.stringify([{ id: 'a', dir }])); assert.match(leak(ok), /对话「a」/, dir); }
    for (const f of ['server.mjs', 'chat-server.mjs']) assert.match(await readFile(path.join(plat, f), 'utf8'), /if \(process\.env\.CATBOX_STAGING\) assertIsolated\(/, f);
  } finally { await clean(top); }
});

test('停服务前先认：端口后来给了别人的不收；自己卡住不回话的照收', async () => {
  const top = await temp();
  try {
    const say = body => async () => ({ ok: true, json: async () => body }), base = { home: top, plat, pids: async () => [42] };
    const main = x => foreign(1, { ...base, kind: 'main', ...x }), chat = x => foreign(1, { ...base, kind: 'chat', ...x });
    assert.equal(await main({ pids: async () => [] }), false, '没人在听');
    // 认的时候没人在听、紧接着别人占上了：要收的只是认过的那一份，不能再查一遍端口
    let asked = 0;
    assert.deepEqual(await ownPids(1, { ...base, kind: 'main', pids: async () => (asked++ ? [43] : []) }), []);
    assert.deepEqual(await ownPids(1, { ...base, kind: 'main', fetchImpl: say({ ok: true, tag: homeTag(top) }) }), [42]);
    assert.equal(await ownPids(1, { ...base, kind: 'main', fetchImpl: say({ ok: true, tag: 'other' }) }), null);
    assert.equal(await main({ fetchImpl: say({ ok: true, tag: homeTag(top) }) }), false);
    assert.equal(await main({ fetchImpl: say({ ok: true, tag: 'other' }) }), true, '另一套');
    const dead = async () => { throw new Error('x'); };
    assert.equal(await main({ fetchImpl: dead, command: async () => 'node /x/server.mjs' }), false, '自己的卡死了');
    assert.equal(await main({ fetchImpl: dead, command: async () => 'python -m http.server' }), true, '别的程序');
    assert.equal(await chat({ fetchImpl: async () => ({ ok: false, status: 401 }) }), true);
    assert.equal(await chat({ fetchImpl: async () => ({ ok: true }) }), false);
    // 口令记录没有、又是默认数据目录（新装）时看跑的脚本在哪份代码里：另一份还在的是别人的，路径带空格也认得
    const copy = path.join(top, 'other copy', 'platform');
    await mkdir(copy, { recursive: true });
    await writeFile(path.join(copy, 'chat-server.mjs'), '');
    for (const line of [`node ${path.join(copy, 'chat-server.mjs')}`, `"C:\\nodejs\\node.exe" "${path.join(copy, 'chat-server.mjs')}" `]) assert.equal(await chat({ fetchImpl: dead, command: async () => line }), true, line);
    assert.equal(await chat({ fetchImpl: dead, command: async () => `node ${path.join(plat, 'chat-server.mjs')}` }), false, '这一份的');
    assert.equal(await chat({ fetchImpl: dead, command: async () => `node ${path.join(top, 'gone', 'chat-server.mjs')}` }), false, '目录已经挪走的照收');
    for (const f of ['bin/start.mjs', 'bin/down.mjs']) assert.match(await readFile(path.join(plat, f), 'utf8'), /await ownPids\(/, f);
  } finally { await clean(top); }
});

test('试用版挂对话：正式版的目录怎么写（~、相对、绝对、软链）都不让挂，也不建目录', async () => {
  const top = await temp();
  try {
    const root = path.join(top, 'CatBox'), prod = path.join(root, 'chats'), own = path.join(top, 'own');
    for (const d of [prod, own]) await mkdir(d, { recursive: true });
    if (!WIN) await symlink(prod, path.join(own, 'link'));
    const tree = createTree({ home: own, self: { id: 'catbox', dir: path.join(own, 'nest'), name: '猫窝' }, rootDir: root, chatsDir: path.join(own, 'chats'), deny: d => (inside(d, prod) ? '不能挂' : '') });
    for (const dir of [path.join(prod, 'x'), 'chats/x', `~/${path.relative(homedir(), prod)}/x`, ...(WIN ? [] : [path.join(own, 'link', 'x')])]) await assert.rejects(tree.add({ name: 'x', dir }), /不能挂/, dir);
    await assert.rejects(tree.add({ name: 'x', parent: 'catbox', dir: path.join(prod, 'x') }), /不能挂/);
    assert.equal(existsSync(path.join(prod, 'x')), false);
    assert.match(await readFile(path.join(plat, 'server.mjs'), 'utf8'), /deny: dir => \(process\.env\.CATBOX_STAGING && prodDirs/);
  } finally { await clean(top); }
});

test('试用版里打印到不了真打印机', { skip: WIN ? 'Windows 上没有 lpstat' : false }, async () => {
  assert.match(await readFile(path.join(plat, 'bin', 'staging.mjs'), 'utf8'), /\.\.\.NO_PRINTER/);
  const out = await new Promise(r => execFile('lpstat', ['-p'], { env: { ...process.env, ...NO_PRINTER } }, (e, o) => r(e && e.code === 'ENOENT' ? '' : o)));
  assert.doesNotMatch(out, /^printer /m);
});

test('假 Agent 只在试用版里用；试用版里的对话到正式版拿手机的锁', () => {
  const key = Object.keys(process.env).find(k => k.toUpperCase() === 'PATH');
  const first = e => agentEnv({ [key]: '/usr/bin', ...e })[key].split(path.delimiter)[0];
  assert.equal(first({ CATBOX_STAGING: '1', CATBOX_FAKE_BIN: '/fake' }), '/fake');
  assert.notEqual(first({ CATBOX_FAKE_BIN: '/fake' }), '/fake', '正式版设了也不认');
  assert.equal(agentEnv({ CATBOX_STAGING: '1' }).CATBOX_LOCK_API, 'http://127.0.0.1:4500');
  assert.equal(agentEnv({}).CATBOX_LOCK_API, undefined);
  const fake = path.join(plat, 'bin', 'fake-agent');
  assert.equal(path.dirname(findCommand('claude', agentEnv({ ...process.env, CATBOX_STAGING: '1', CATBOX_FAKE_BIN: fake }))), fake, '这个系统上找到的是假的，不会落到真 Agent 花额度');
});

test('「猫窝测试」App：包名另起一个，不覆盖正式 App', async () => {
  const sh = await readFile(path.join(plat, 'scripts/build-android.sh'), 'utf8');
  assert.match(sh, /--rename-manifest-package "\$app_id"/);
  assert.match(sh, /am start -n "\$app_id\/local\.catbox\.workbench\.Pair" --es direct/);
});

test('试用版启动异常清理、冲突日志与错误日志覆盖 .err.log', async () => {
  const stagingSrc = await readFile(path.join(plat, 'bin', 'staging.mjs'), 'utf8');
  const startSrc = await readFile(path.join(plat, 'bin', 'start.mjs'), 'utf8');
  assert.match(stagingSrc, /'main\.log',\s*'main\.err\.log',\s*'chat\.log',\s*'chat\.err\.log'/);
  assert.match(startSrc, /\.err\.log/);
  // 启动中途抛错（例如 --copy 指定不存在的对话）时，临时目录与 instance.json 应被清掉不残留
  const top = await temp();
  const srv = http.createServer((req, res) => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ nodes: [] })); });
  try {
    await new Promise(r => srv.listen(0, '127.0.0.1', r));
    const { port } = srv.address();
    const res = await new Promise(resolve => execFile(process.execPath, [path.join(plat, 'bin', 'staging.mjs'), 'start', '--copy', 'nonexistent-chat'], {
      env: { ...process.env, CATBOX_STAGING_DIR: top, CATBOX_PROD_API: `http://127.0.0.1:${port}` },
      timeout: 30e3,
    }, (err, stdout, stderr) => resolve({ err, stdout, stderr })));
    assert.ok(res.err, '应因找不到对话而失败');
    assert.match(res.stderr, /正式版里没有这段对话/);
    const name = path.basename(path.dirname(path.dirname(plat))) === '.worktrees' ? path.basename(path.dirname(plat)) : 'main';
    assert.equal(existsSync(path.join(top, name)), false, '抛错后不应残留临时目录或 instance.json');
  } finally {
    await new Promise(r => srv.close(r));
    await clean(top);
  }
});

test('试用版的数据目录整个没了：服务自己退；只是一时看不到的不退', async () => {
  const seen = [true, false, true, false, false], left = Promise.withResolvers(); let looks = 0;
  const t = quitWhenGone('/demo', { every: 1, exists: () => seen[looks++], quit: () => left.resolve(looks) }); t.ref();
  assert.equal(await left.promise, 5);
  const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
  for (const f of ['server.mjs', 'chat-server.mjs']) assert.match(await readFile(path.join(plat, f), 'utf8'), /if \(process\.env\.CATBOX_STAGING\) quitWhenGone\(/, f);
});

test('试用版没人用就自己退：开着的页面、有对话在干活、刚有人用过都不退；自家服务来问的不算；主服务没了对话服务也退', async () => {
  let at = 0, busy = true, asks = 0, quit = false; const held = [];
  const srv = http.createServer((q, r) => { if (q.url === '/api/events') held.push(r); else r.end('ok'); }); await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`, until = async f => { for (const end = Date.now() + 5000; !f();) { if (Date.now() > end) assert.fail('等不到'); await new Promise(r => setImmediate(r)); } };
  const t = quitWhenIdle(srv, { idleMs: 100, every: 1, now: () => at, busy: async () => { asks++; return busy; }, quit: () => { quit = true; } });
  let w = null;
  try {
    const page = new AbortController(); fetch(`${base}/api/events`, { signal: page.signal }).catch(() => {}); await until(() => held.length);
    at = 1000; await fetch(`${base}/api/ping`); assert.equal(asks, 0, '页面开着：问都不问');
    page.abort(); await until(() => held[0].destroyed); await fetch(`${base}/api/tree`).then(r => r.text());
    at = 1050; await fetch(`${base}/api/ping`); assert.equal(asks, 0, '刚用过');
    at = 1200; await fetch(`${base}/api/chat/waiting?id=a`); await until(() => asks === 1); assert.equal(quit, false, '有对话在干活');
    busy = false; at = 1290; await fetch(`${base}/api/ping`); assert.equal(quit, false, '从干活那会儿重新算');
    at = 1400; await until(() => quit); assert.equal(asks, 2);
    let left = false; w = quitWithMain(base, { every: 1, times: 3, quit: () => { left = true; } }); w.ref();
    await fetch(`${base}/api/ping`); assert.equal(left, false);
    srv.closeAllConnections(); srv.close(); await until(() => left);
  } finally { clearInterval(t); if (w) clearInterval(w); srv.closeAllConnections(); srv.close(); }
});

test('不认识的开关只打用法，不真起一套', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'catbox-staging-help-'));
  try {
    const r = await new Promise(done => execFile(process.execPath, [path.join(plat, 'bin', 'staging.mjs'), '--help'], { env: { ...process.env, CATBOX_STAGING_DIR: dir } }, (e, _out, err) => done({ code: e?.code, err })));
    assert.equal(r.code, 2); assert.match(r.err, /用法/); assert.deepEqual(await readdir(dir), []);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
