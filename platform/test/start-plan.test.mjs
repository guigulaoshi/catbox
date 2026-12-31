// 起停服务前的判断（lib/start-plan.mjs，Mac / Windows 共用）：端口上的旧进程认不认得出、代码新不新过在跑的服务。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { busySessions, goneScript, holdsBack, NO_ANSWER, mustLeaveTree, stale, underAny } from '../lib/start-plan.mjs';
import { createServer } from 'node:http';
import { waitingProbe } from '../chat-server.mjs';

test('goneScript：脚本路径不在了才算旧进程，带引号和带空格的路径都认得', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-plan-'));
  try {
    const here = path.join(top, 'a b', 'server.mjs');
    await mkdir(path.dirname(here), { recursive: true });
    await writeFile(here, '');
    assert.equal(goneScript(`node ${path.join(top, 'gone', 'server.mjs')}`, 'server.mjs'), true, '目录挪走了：旧的');
    assert.equal(goneScript(`"C:\\node.exe" "${here}"`, 'server.mjs'), false, '带引号的路径还在：不收');
    assert.equal(goneScript(`node "${path.join(top, 'x y', 'server.mjs')}" --port 1`, 'server.mjs'), true, '带引号的路径不在了：旧的');
    assert.equal(goneScript('node server.mjs', 'server.mjs'), false, '相对路径不判断');
    assert.equal(goneScript(`node ${path.join(top, 'gone', 'chat-server.mjs')}`, 'server.mjs'), false, '别的脚本不算');
    assert.equal(goneScript('', 'server.mjs'), false);
  } finally { await rm(top, { recursive: true, force: true }); }
});

test('stale：代码比在跑的服务新才要重启对话服务；测试、外壳、依赖不算', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-plan-'));
  const plat = path.join(top, 'platform'), home = path.join(top, 'home');
  try {
    for (const d of ['lib', 'test', 'app', 'node_modules/x', 'run']) await mkdir(path.join(d === 'run' ? home : plat, d), { recursive: true });
    const old = new Date(Date.now() - 60_000), now = new Date();
    for (const f of ['lib/a.mjs', 'server.mjs']) { await writeFile(path.join(plat, f), f === 'server.mjs' ? "import './lib/a.mjs';" : ''); await utimes(path.join(plat, f), old, old); }
    assert.equal(stale({ plat, home }), true, '没起过：算旧');
    for (const s of ['main', 'chat']) await writeFile(path.join(home, 'run', `${s}.started`), '');
    assert.equal(stale({ plat, home }), false, '代码都比起服务早');
    for (const f of ['test/t.mjs', 'app/main.mjs', 'node_modules/x/i.mjs', 'lib/readme.md']) await writeFile(path.join(plat, f), '');
    await utimes(path.join(home, 'run', 'main.started'), old, old); await utimes(path.join(home, 'run', 'chat.started'), old, old);
    for (const f of ['test/t.mjs', 'app/main.mjs', 'node_modules/x/i.mjs', 'lib/readme.md']) await utimes(path.join(plat, f), now, now);
    await utimes(path.join(plat, 'lib/a.mjs'), new Date(old - 1000), new Date(old - 1000)); await utimes(path.join(plat, 'server.mjs'), new Date(old - 1000), new Date(old - 1000));
    assert.equal(stale({ plat, home }), false, '只改了测试、外壳、依赖和文档：不算');
    await utimes(path.join(plat, 'lib/a.mjs'), now, now);
    assert.equal(stale({ plat, home }), true, '改了服务代码：算旧');
  } finally { await rm(top, { recursive: true, force: true }); }
});

test('在对话里重启、停对话服务：起停脚本先挪出对话服务的进程树（不然连它一起收，两个服务停了没人再起）', async () => {
  const inChat = { CATBOX_EDIT_ID: 'catbox' };
  for (const cmd of ['all', 'restart', 'boot', 'fresh', 'stop', 'down']) assert.equal(mustLeaveTree({ env: inChat, cmd }), true, cmd);
  for (const cmd of ['', 'main']) assert.equal(mustLeaveTree({ env: inChat, cmd }), false, `${cmd || '起没在跑的'}不碰对话服务，不用挪`);
  assert.equal(mustLeaveTree({ env: {}, cmd: 'all' }), false, '桌面外壳、命令行直接调的不在树里');
  assert.equal(mustLeaveTree({ env: { ...inChat, CATBOX_START_OUT: '1' }, cmd: 'all' }), false, '挪出来的那一份不再挪');
  // 每处收对话服务、或在树里干等这一轮之前都先挪
  const src = await readFile(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'start.mjs'), 'utf8');
  const body = src.slice(src.indexOf('let cmd = process.argv[2]'));
  const spots = [...body.matchAll(/await stop\(cport\)|for \(const until = [^;]+; busy\.length/g)];
  assert.ok(spots.some(m => m[0].startsWith('for')) && spots.some(m => m[0].startsWith('await')), '收对话服务和等空下来的地方都认得出');
  for (const m of spots) {
    const before = body.slice(Math.max(0, body.lastIndexOf('\n}', m.index)), m.index);
    assert.match(before, /leaveTree\(\)/, `「${m[0]}」之前没先挪出进程树`);
  }
});

test('在对话里停别的一套（试用版、测试起的）不挪到后台：只有要停的对话服务是自己的上级才挪', () => {
  const inChat = { CATBOX_EDIT_ID: 'x' };
  assert.equal(mustLeaveTree({ env: inChat, cmd: 'stop', hosts: false }), false, '停的不是自己这套，就地做完');
  assert.equal(mustLeaveTree({ env: inChat, cmd: 'stop', hosts: true }), true);
  const rows = [{ pid: 1, ppid: 0 }, { pid: 100, ppid: 1 }, { pid: 200, ppid: 100 }, { pid: 300, ppid: 200 }, { pid: 900, ppid: 1 }];
  assert.equal(underAny(rows, 300, [100]), true, '对话服务 → Agent → 本进程');
  assert.equal(underAny(rows, 300, [900]), false, '别的一套的对话服务不在上级链里');
  assert.equal(underAny(rows, 300, []), false);
  // 中间那层 shell 先退了：上级变成 1，进程组还是 Agent 那一组，照样会被一起收
  const cut = [{ pid: 100, ppid: 1, pgid: 100 }, { pid: 200, ppid: 100, pgid: 200 }, { pid: 300, ppid: 1, pgid: 200 }, { pid: 400, ppid: 1, pgid: 400 }];
  assert.equal(underAny(cut, 300, [100]), true, '同一进程组的组长在对话服务底下');
  assert.equal(underAny(cut, 400, [100]), false, '自成一组、上级也断了：收不到它');
});

test('CLI：start/setup/chat-migrate/tools 的 --help 返回 0，非法子命令或空 --lang= 返回 2 且不启动服务', async () => {
  const { spawnSync } = await import('node:child_process');
  const binDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin');
  const run = (script, args) => spawnSync(process.execPath, [path.join(binDir, script), ...args], { encoding: 'utf8', timeout: 8000 });
  for (const s of ['start.mjs', 'setup.mjs', 'chat-migrate.mjs', 'tools.mjs', 'snapshot.mjs', 'phone.mjs']) {
    const r = run(s, ['--help']);
    assert.equal(r.status, 0, `${s} --help 应返回 0，实际 ${r.status}：${r.stderr}`);
    assert.match(r.stdout, /用法/);
  }
  assert.equal(run('snapshot.mjs', ['bogus-cmd']).status, 2, 'snapshot.mjs 非法子命令应直接返回 2');
  const badStart = run('start.mjs', ['bogus-cmd']);
  assert.equal(badStart.status, 2, 'start.mjs 非法子命令应返回 2 且不拉起服务');
  assert.match(badStart.stderr, /不认识的命令/);
  const badLang = run('setup.mjs', ['--lang=', '--check']);
  assert.equal(badLang.status, 2, 'setup.mjs --lang= 空值应返回 2');
  const badTools = run('tools.mjs', ['bogus-cmd']);
  assert.equal(badTools.status, 2, 'tools.mjs 非法子命令应直接返回 2');
  const offMigrate = run('chat-migrate.mjs', ['--api', 'http://127.0.0.1:1']);
  assert.equal(offMigrate.status, 1, 'chat-migrate.mjs 连不上服务应友好退出 1');
  assert.match(offMigrate.stderr, /连不上主服务/);
  assert.doesNotMatch(offMigrate.stderr, /TypeError/);
});

test('收闲着的对话：后台命令在等的不收，只等别的对话回话的照收，问不到当在等', async () => {
  assert.equal(holdsBack([{ kind: 'relay' }]), false);
  assert.equal(holdsBack([{ kind: 'relay' }, { kind: 'bash' }]), true);
  assert.equal(holdsBack(undefined), false);
  const replies = { a: [{ kind: 'relay' }], b: [{ kind: 'monitor' }], c: [] };
  const srv = createServer((req, res) => { const id = new URL(req.url, 'http://x').searchParams.get('id'); res.end(JSON.stringify({ items: replies[id] || [] })); });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  try {
    const probe = waitingProbe(`http://127.0.0.1:${srv.address().port}`);
    assert.equal(await probe('a'), false);
    assert.equal(await probe('b'), true);
    assert.equal(await probe('c'), false);
    assert.equal(await waitingProbe('http://127.0.0.1:1')('a'), true);
  } finally { srv.close(); }
});

test('busySessions：服务没在跑才算没人忙；卡住、出错、问不到在不在等，都当在忙不打断', async () => {
  const home = await mkdtemp(path.join(tmpdir(), 'catbox-busy-'));
  let mode = 'ok', wait = 'ok';
  const chat = createServer((req, res) => { if (mode === 'hang') return; res.writeHead(mode === 'ok' ? 200 : 500); res.end(JSON.stringify({ sessions: [{ id: 'a', phase: 'run' }, { id: 'b', phase: 'done' }, { id: 'me', phase: 'run' }] })); });
  const main = createServer((req, res) => { res.writeHead(wait === 'ok' ? 200 : 500); res.end('{"items":[]}'); });
  await Promise.all([chat, main].map(s => new Promise(r => s.listen(0, '127.0.0.1', r))));
  const ask = () => busySessions({ home, port: main.address().port, self: 'me', tries: 2, waitMs: 80 });
  try {
    assert.deepEqual(await ask(), [], '没登记：没在跑');
    await mkdir(path.join(home, 'run'));
    await writeFile(path.join(home, 'run', 'term.json'), JSON.stringify({ port: chat.address().port, token: 't' }));
    assert.deepEqual(await ask(), ['a']);
    wait = 'bad'; assert.deepEqual(await ask(), ['a', 'b']);
    for (mode of ['hang', 'bad']) assert.deepEqual(await ask(), [NO_ANSWER], mode);
    chat.closeAllConnections(); await new Promise(r => chat.close(r));
    assert.deepEqual(await ask(), [], '连接被拒：服务真没了');
    // 对话服务在、主服务没在跑：问不到 b 在不在后台等，当在忙
    mode = 'ok'; wait = 'ok';
    await new Promise(r => chat.listen(0, '127.0.0.1', r));
    await writeFile(path.join(home, 'run', 'term.json'), JSON.stringify({ port: chat.address().port, token: 't' }));
    const gone = main.address().port; main.closeAllConnections(); await new Promise(r => main.close(r));
    assert.deepEqual(await busySessions({ home, port: gone, self: 'me', tries: 2, waitMs: 80 }), ['a', 'b']);
    // 已经试过、确认主服务起不来：只看对话服务自己报的，闲着的不算忙，不然永远重启不了
    assert.deepEqual(await busySessions({ home, port: gone, self: 'me', tries: 2, waitMs: 80, mainDead: true }), ['a']);
  } finally { for (const s of [chat, main]) { s.closeAllConnections(); s.close(); } await rm(home, { recursive: true, force: true }); }
});

test('应用包里的那套：外壳给的数据目录记下来，对话里重启时补回；别的代码、已经有的不动', async () => {
  const home = await mkdtemp(path.join(tmpdir(), 'catbox-inst-'));
  const { readInstanceEnv, writeInstanceEnv } = await import('../lib/instance-env.mjs');
  try {
    writeInstanceEnv({ home, plat: '/app/platform', env: { CATBOX_CHATS: '/u/chats', CATBOX_BUNDLED: '1', PATH: 'x' } });
    assert.deepEqual(readInstanceEnv({ home, plat: '/app/platform', env: {} }), { CATBOX_CHATS: '/u/chats', CATBOX_BUNDLED: '1' });
    assert.deepEqual(readInstanceEnv({ home, plat: '/别处/platform', env: {} }), {});
    assert.deepEqual(readInstanceEnv({ home, plat: '/app/platform', env: { CATBOX_CHATS: '/x' } }), {});
  } finally { await rm(home, { recursive: true, force: true }); }
});

test('重启对话服务先请它自己退；对话服务发现端口上已经有一份就不起、不收别人的 Agent；关机不算崩溃', async () => {
  const plat = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
  const [start, chat, main] = await Promise.all(['bin/start.mjs', 'chat-server.mjs', 'app/main.mjs'].map(f => readFile(path.join(plat, f), 'utf8')));
  assert.match(start, /askChatQuit\([^\n]*await stop\(cport\)/);
  assert.ok(chat.indexOf('if (taken)') > 0 && chat.indexOf('if (taken)') < chat.indexOf('reapStale(pids)'));
  assert.match(main, /'session-end', \(\) => \{[^\n]*markCleanExit/);
});

test('重开外壳的脚本：旧的没退出就报错，不接着打开', { skip: process.platform !== 'darwin' && '只有 Mac 用' }, async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'catbox-reopen-')), { chmod } = await import('node:fs/promises'), { spawnSync } = await import('node:child_process');
  const fake = async (name, body) => { await writeFile(path.join(dir, name), `#!/bin/sh\n${body}\n`); await chmod(path.join(dir, name), 0o755); };
  try {
    await fake('osascript', 'exit 0'); await fake('curl', 'echo "{}"'); await fake('sleep', 'exit 0'); await fake('pgrep', 'exit 0'); await fake('open', `touch ${dir}/opened`);
    const run = () => spawnSync('/bin/zsh', ['-f', path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'reopen-app.sh'), '/x/CatBox.app'], { env: { ...process.env, PATH: `${dir}:${process.env.PATH}` }, encoding: 'utf8' });
    assert.equal(run().status, 1);
    await assert.rejects(readFile(path.join(dir, 'opened')));
    await fake('pgrep', 'exit 1');
    assert.equal(run().status, 0);
    await readFile(path.join(dir, 'opened'));
  } finally { await rm(dir, { recursive: true, force: true }); }
});
