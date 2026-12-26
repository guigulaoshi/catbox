// 试用版跟正式版隔开：数据落在正式版里就不让起；staging.mjs 起的一套对话、数据、端口全是临时的，带好示例；复制进来查的只读原件
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import http from 'node:http';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { inside, leak } from '../lib/isolate.mjs';
import { foreign } from '../lib/own-port.mjs';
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
    assert.equal(await main({ fetchImpl: say({ ok: true, tag: homeTag(top) }) }), false);
    assert.equal(await main({ fetchImpl: say({ ok: true, tag: 'other' }) }), true, '另一套');
    const dead = async () => { throw new Error('x'); };
    assert.equal(await main({ fetchImpl: dead, command: async () => 'node /x/server.mjs' }), false, '自己的卡死了');
    assert.equal(await main({ fetchImpl: dead, command: async () => 'python -m http.server' }), true, '别的程序');
    assert.equal(await chat({ fetchImpl: async () => ({ ok: false, status: 401 }) }), true);
    assert.equal(await chat({ fetchImpl: async () => ({ ok: true }) }), false);
    for (const f of ['bin/start.mjs', 'bin/down.mjs']) assert.match(await readFile(path.join(plat, f), 'utf8'), /await foreign\(/, f);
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

test('起一套：示例各种情形都在、全在临时目录；复制进来的不带 .local、软链和下级，原件没动；停了删干净', { skip: WIN ? '要建软链，Windows 上默认没有权限' : false }, async () => {
  const top = await temp(), real = path.join(top, 'real');
  for (const d of ['.catbox', '.local', 'kid/.catbox']) await mkdir(path.join(real, d), { recursive: true });
  await writeFile(path.join(real, '.catbox', 'chat.json'), '{"id":"real","name":"真的"}'); await writeFile(path.join(real, 'kid', '.catbox', 'chat.json'), '{"id":"kid"}');
  await writeFile(path.join(real, 'a.md'), '原文'); await writeFile(path.join(real, '.local', 'x'), 'x'); await symlink(path.join(real, 'a.md'), path.join(real, 'link'));
  const prod = http.createServer((req, res) => { res.end(JSON.stringify({ nodes: [{ id: 'life.real', name: '真的', dir: real }] })); });
  await new Promise(r => prod.listen(0, '127.0.0.1', r));
  const env = { ...process.env, CATBOX_STAGING_DIR: path.join(top, 'instances'), CATBOX_PROD_API: `http://127.0.0.1:${prod.address().port}`, CATBOX_EDIT_ID: '' };
  const run = (...a) => new Promise(r => execFile(process.execPath, [path.join(plat, 'bin', 'staging.mjs'), ...a], { env, timeout: 60000 }, (e, out, err) => r({ code: e?.code || 0, out, err })));
  try {
    const up = await run('--copy', 'life.real');
    assert.equal(up.code, 0, up.err);
    const info = JSON.parse((await run('info')).out), base = `http://127.0.0.1:${info.port}`;
    const get = async p => (await fetch(base + p)).json();
    const { nodes } = await get('/api/tree');
    assert.deepEqual(nodes.filter(n => !n.dir.startsWith(info.chats)).map(n => n.id), [], '没有一段在外面');
    assert.ok(nodes.length > 25);
    const want = { busy: 'run', done: 'done', ask: 'ask', error: 'error', 'group.kid': 'done' };
    let got = {};
    for (const end = Date.now() + 15000; Date.now() < end && JSON.stringify(got) !== JSON.stringify(want);) { const t = (await get('/api/tree')).nodes; got = Object.fromEntries(Object.keys(want).map(id => [id, t.find(n => n.id === id)?.phase])); await new Promise(r => setTimeout(r, 100)); }
    assert.deepEqual(got, want);
    const copy = path.join(info.chats, 'copy-real');
    assert.deepEqual([JSON.parse(await readFile(path.join(copy, '.catbox', 'chat.json'), 'utf8')).name, await readFile(path.join(copy, 'a.md'), 'utf8')], ['副本：真的', '原文']);
    for (const f of ['.local', 'link', 'kid']) assert.equal(existsSync(path.join(copy, f)), false, f);
    assert.equal(await readFile(path.join(real, '.catbox', 'chat.json'), 'utf8'), '{"id":"real","name":"真的"}');
    assert.match(await readFile(path.join(plat, 'bin', 'staging.mjs'), 'utf8'), /k !== 'CATBOX_PROCS'/, '要测按需服务时传得进去');
    await run('stop');
    assert.equal(existsSync(info.home), false);
    assert.equal(await fetch(`${base}/api/ping`).then(() => true, () => false), false, '停了');
  } finally { await run('stop'); prod.closeAllConnections(); prod.close(); await clean(top); }
});

test('几份试用版同时起：看中同一组空端口时，没抢到的换一组接着起', async () => {
  const top = await temp(), runs = ['a', 'b', 'c'].map(d => {
    const env = { ...process.env, CATBOX_STAGING_DIR: path.join(top, d), CATBOX_EDIT_ID: '' };
    return (...a) => new Promise(r => execFile(process.execPath, [path.join(plat, 'bin', 'staging.mjs'), ...a], { env, timeout: 120000 }, (e, out, err) => r({ code: e?.code || 0, out, err })));
  });
  try {
    for (const r of await Promise.all(runs.map(run => run()))) assert.equal(r.code, 0, r.err);
    const cards = (await Promise.all(runs.map(run => run('info')))).map(r => JSON.parse(r.out));
    assert.equal(new Set(cards.map(c => c.port)).size, 3);
  } finally { await Promise.all(runs.map(run => run('stop'))); await clean(top); }
});

test('「猫窝测试」App：包名另起一个，不覆盖正式 App；只有它默认开 WebView 调试', async () => {
  const sh = await readFile(path.join(plat, 'scripts/build-android.sh'), 'utf8'), java = await readFile(path.join(plat, 'android/src/local/catbox/workbench/MainActivity.java'), 'utf8');
  assert.match(sh, /--rename-manifest-package "\$app_id"/);
  assert.match(sh, /am start -n "\$app_id\/local\.catbox\.workbench\.Pair" --es direct/);
  assert.match(java, /getBoolean\("webview_debug", getPackageName\(\)\.endsWith\("\.test"\)\)/);
});
