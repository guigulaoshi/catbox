// 真起几套试用版（慢，推送档）：示例齐、全在临时目录、停了删干净；几份同时起不撞端口
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import http from 'node:http';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const temp = () => mkdtemp(path.join(tmpdir(), 'catbox-staging-'));
const clean = d => rm(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });

test('起一套：示例各种情形都在、全在临时目录；复制进来的不带 .local、软链和下级，原件没动；停了删干净', async () => {
  const top = await temp(), real = path.join(top, 'real');
  for (const d of ['.catbox', '.local', 'kid/.catbox']) await mkdir(path.join(real, d), { recursive: true });
  await writeFile(path.join(real, '.catbox', 'chat.json'), '{"id":"real","name":"真的"}'); await writeFile(path.join(real, 'kid', '.catbox', 'chat.json'), '{"id":"kid"}');
  await writeFile(path.join(real, 'a.md'), '原文'); await writeFile(path.join(real, '.local', 'x'), 'x');
  // 指到外面的目录软链；Windows 上用目录联接，不要管理员权限
  await mkdir(path.join(top, 'outside')); await symlink(path.join(top, 'outside'), path.join(real, 'link'), 'junction');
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
    assert.match(await readFile(path.join(plat, 'bin', 'staging.mjs'), 'utf8'), /!\['CATBOX_PROCS', 'CATBOX_SITE'\]\.includes\(k\)/, '要测按需服务时传得进去');
    await run('stop');
    assert.equal(existsSync(info.home), false);
    assert.equal(await fetch(`${base}/api/ping`).then(() => true, () => false), false, '停了');
  } finally { await run('stop'); prod.closeAllConnections(); prod.close(); await clean(top); }
});

test('几份试用版同时起：看中同一组空端口时，没抢到的换一组接着起', async () => {
  const top = await temp(), runs = ['a', 'b', 'c'].map(d => {
    // 这条只看端口：起出来的服务不记覆盖率（上一条起的那套记着），省掉大半时间
    const env = { ...process.env, CATBOX_STAGING_DIR: path.join(top, d), CATBOX_EDIT_ID: '', NODE_V8_COVERAGE: '' };
    return (...a) => new Promise(r => execFile(process.execPath, [path.join(plat, 'bin', 'staging.mjs'), ...a], { env, timeout: 120000 }, (e, out, err) => r({ code: e?.code || 0, out, err })));
  });
  try {
    for (const r of await Promise.all(runs.map(run => run()))) assert.equal(r.code, 0, r.err);
    const cards = (await Promise.all(runs.map(run => run('info')))).map(r => JSON.parse(r.out));
    assert.equal(new Set(cards.map(c => c.port)).size, 3);
  } finally { await Promise.all(runs.map(run => run('stop'))); await clean(top); }
});


test('没抢到端口的几种说法都认：对话服务说「已经有对话服务在跑」也换一组，不当成起不来', async () => {
  const src = await readFile(path.join(plat, 'bin', 'staging.mjs'), 'utf8'), chat = await readFile(path.join(plat, 'chat-server.mjs'), 'utf8');
  const lost = new RegExp(/const lost = \/(.+)\/;/.exec(src)[1]);
  const said = /端口 \$\{port\} ([^`]*在跑[^`]*)`/.exec(chat);
  assert.ok(said, '对话服务那句话改了说法：staging.mjs 的 lost 跟着改');
  assert.match(`端口 4511 ${said[1]}`, lost);
  assert.match('Error: listen EADDRINUSE: address already in use', lost);
  assert.doesNotMatch('SyntaxError: Unexpected token', lost);
});
