// 移动对话时数据不丢：无痕跟着走、出错全部还原、按编号记的各处一起改；彻底删除不留痕；正在变长的文件按说好的长度发
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { appendFile, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCatbox } from '../server.mjs';
import { createFiles } from '../core/files.mjs';
import { createProcs } from '../core/procs.mjs';
import { createChat } from '../chat-server.mjs';
import { IS_WIN, alive, endTreeWin, killTree, portPids } from '../lib/os.mjs';
import net from 'node:net';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const UUID = '11111111-2222-4333-8444-555555555555';

async function setup(t, options = {}) {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-move-data-')), home = path.join(top, 'home'), chats = path.join(top, 'chats');
  await mkdir(home, { recursive: true }); await mkdir(chats, { recursive: true });
  await writeFile(path.join(home, 'roots.json'), '[]');
  const none = path.join(top, 'none');
  const box = createCatbox({ home, selfDir: plat, chatsDir: chats, catboxDir: path.join(chats, '猫窝'), agentOptions: { models: async () => ({}), has: () => true },
    tokenOptions: { claudeRoot: none, codexRoot: path.join(top, 'codex'), agyRoot: none, codebuddyRoot: none, gooseDb: none }, ...options });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${box.server.address().port}`;
  t.after(async () => { box.server.closeAllConnections?.(); box.server.close(); await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
  const post = async (p, body) => { const r = await fetch(`${base}${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' }, body: JSON.stringify(body) }); return { status: r.status, ...await r.json() }; };
  const add = async (name, more = {}) => (await post('/api/tree/add', { name, ...more })).id;
  return { top, home, chats, box, base, post, add, get: p => fetch(`${base}${p}`).then(r => r.json()) };
}

test('移进无痕对话再把下级挪出去：下级还是无痕，标记一直在', async t => {
  const { box, post, add } = await setup(t);
  const a = await add('甲'), kid = await add('子', { parent: a }), secret = await add('密', { hidden: true }), plain = await add('普通');
  assert.equal((await post('/api/tree/move', { id: a, parent: secret })).status, 200);
  const moved = `${secret}.${a}.${kid.split('.').pop()}`;
  assert.ok(existsSync(path.join((await box.tree.find(moved)).dir, '.catbox-nobackup')), '下级自己也有不备份标记');
  const out = await post('/api/tree/move', { id: moved, parent: plain });
  const n = await box.tree.find(out.id);
  assert.equal(n.hidden, true);
  assert.ok(existsSync(path.join(n.dir, '.catbox-nobackup')));
});

test('新上级的清单坏了：不移动，目录、清单、会话都是原样', async t => {
  const { box, post, add } = await setup(t);
  const a = await add('甲'), b = await add('乙');
  await box.chats.setAgent(a, 'codex');
  const dirA = (await box.tree.find(a)).dir, file = path.join((await box.tree.find(b)).dir, '.catbox', 'chat.json');
  const roots = await readFile(box.tree.rootsFile, 'utf8');
  await writeFile(file, '{坏');
  const r = await post('/api/tree/move', { id: a, parent: b });
  assert.equal(r.status, 400);
  assert.match(r.error, /坏了，先修好再移动/);
  assert.ok(existsSync(dirA));
  assert.equal(await readFile(box.tree.rootsFile, 'utf8'), roots);
  assert.equal(await box.chats.ownAgent(a), 'codex');
});

test('移到一半写不上：目录挪回去，动过的清单还原', async t => {
  const { box, add } = await setup(t);
  const a = await add('甲'), b = await add('乙');
  const na = await box.tree.find(a), nb = await box.tree.find(b);
  const files = [box.tree.rootsFile, path.join(na.dir, '.catbox', 'chat.json'), path.join(nb.dir, '.catbox', 'chat.json')];
  const before = await Promise.all(files.map(f => readFile(f, 'utf8')));
  // 预检过了以后，新上级的清单才变得写不上
  await assert.rejects(box.tree.move({ id: a, parent: b, beforeMove: () => writeFile(files[2], '{坏') }));
  await writeFile(files[2], before[2]);
  assert.ok(existsSync(na.dir), '目录回到原处');
  assert.deepEqual(await Promise.all(files.map(f => readFile(f, 'utf8'))), before);
  assert.ok(await box.tree.find(a));
});

test('上级在对话总目录外面：扫出来的下级不能换上级，不会同时挂在两处', async t => {
  const { top, box, post, add } = await setup(t);
  const dir = path.join(top, 'ext', '外子');
  await mkdir(path.join(dir, '.catbox'), { recursive: true });
  await writeFile(path.join(dir, '.catbox', 'chat.json'), '{}');
  const ext = await add('外', { dir: path.join(top, 'ext') }), into = await add('明');
  const kid = (await box.tree.nodes()).find(n => n.parent === ext);
  assert.ok(kid);
  assert.equal((await post('/api/tree/move', { id: kid.id, parent: into })).status, 400);
  assert.equal((await box.tree.nodes()).filter(n => n.dir === kid.dir).length, 1);
});

test('换了编号：临时进程、待办指定的对话、定时结果和日志、用量、改名表都跟着走', async t => {
  const { top, home, box, post, add, get } = await setup(t);
  const a = await add('甲'), b = await add('乙');
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1e3)'], { stdio: 'ignore' });
  t.after(() => child.kill('SIGKILL'));
  await box.runs.adopt({ from: a, name: '服务', pid: child.pid, idle: 0 });
  await post('/api/dev/todos', { id: b, action: 'add', text: '交给甲', target: a });
  await writeFile(path.join((await box.tree.find(a)).dir, '.catbox', 'schedules.json'), JSON.stringify([{ id: 'x', name: '每天', when: '0 3 * * *', command: 'true' }]));
  await mkdir(path.join(home, 'schedules', a, 'x'), { recursive: true });
  await writeFile(path.join(home, 'schedules', a, 'x', '20260101-030000.log'), '日志');
  await writeFile(path.join(home, 'schedules', 'state.json'), JSON.stringify({ [`${a}/x`]: { history: [{ at: 1, end: 2, ok: true, summary: '结论', log: '20260101-030000' }] }, __nightly: { active: '', queue: [`${a}/x`] } }));
  const log = path.join(top, 'codex', '2026', '01', '01', `rollout-2026-01-01T00-00-00-${UUID}.jsonl`);
  await mkdir(path.dirname(log), { recursive: true });
  const usage = { input_tokens: 700, cached_input_tokens: 0, output_tokens: 300, total_tokens: 1000 };
  await writeFile(log, `${JSON.stringify({ timestamp: '2026-01-01T00:00:01Z', type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: usage, last_token_usage: usage } } })}\n`);
  await box.chats.setNative(a, 'codex', UUID, '');
  const was = await box.tokens.scan(true);
  assert.equal(was.byId[a].own.total, 1000);

  const { id, status } = await post('/api/tree/move', { id: a, parent: b });
  assert.equal(status, 200);
  await box.runs.sweep();
  assert.deepEqual((await box.runs.list()).map(r => r.from), [id], '没被当成「对话没了」收掉');
  assert.doesNotThrow(() => process.kill(child.pid, 0));
  assert.equal((await get(`/api/dev/todos?id=${encodeURIComponent(b)}`)).todos[0].target, id);
  const state = JSON.parse(await readFile(path.join(home, 'schedules', 'state.json'), 'utf8'));
  // 盘上按 uid 记，换了编号也不用改
  const { uid } = await box.tree.find(id);
  assert.equal(state[`${uid}/x`].history[0].summary, '结论');
  assert.deepEqual([state[`${a}/x`], state[`${id}/x`]], [undefined, undefined]);
  assert.deepEqual(state.__nightly.queue, [`${uid}/x`]);
  assert.equal((await box.schedules.log(id, 'x', '20260101-030000')).text, '日志');
  const now = await box.tokens.scan(true);
  assert.equal(now.grandTotal.total, was.grandTotal.total, '总量不重复数');
  assert.equal(now.byId[id].own.total, 1000);
  assert.deepEqual(now.daily.map(d => [d.day, d.total, Object.keys(d.byTalk)]), was.daily.map(d => [d.day, d.total, ['乙']]), '每天的合计不变，归到新的上级下面');
  assert.deepEqual((await get('/api/tree')).renamed, { [a]: id });
});

test('正在跑定时任务的对话不能移动，会话不收', async t => {
  const { home, box, post, add } = await setup(t);
  const a = await add('甲'), b = await add('乙');
  await mkdir(path.join(home, 'schedules'), { recursive: true });
  await writeFile(path.join(home, 'schedules', 'state.json'), JSON.stringify({ [`${a}/x`]: { run: { talk: true, at: Date.now(), mark: '【' } } }));
  const r = await post('/api/tree/move', { id: a, parent: b });
  assert.equal(r.status, 400);
  assert.match(r.error, /正在干活/);
  assert.ok(await box.tree.find(a));
});

test('彻底删除无痕对话：本机数据里搜不到它的编号和结论；下面有无痕对话的不归档', async t => {
  const { home, box, post, add } = await setup(t);
  const top = await add('明处'), id = await add('SecretBox', { parent: top, hidden: true });
  const r = await post('/api/tree/remove', { id: top });
  assert.equal(r.status, 400);
  assert.match(r.error, /下面有无痕对话/);
  assert.ok(await box.tree.find(id));
  await mkdir(path.join(home, 'schedules', id, 'x'), { recursive: true });
  await writeFile(path.join(home, 'schedules', 'state.json'), JSON.stringify({ [`${id}/x`]: { history: [{ summary: '秘密结论' }] } }));
  await post('/api/chat/seen', { id });
  await mkdir(path.join(home, 'logs'), { recursive: true });
  await writeFile(path.join(home, 'logs', `${id}.ui.log`), 'x');
  assert.equal((await post('/api/tree/remove', { id })).purged, true);
  for (const f of await readdir(home, { recursive: true })) {
    assert.ok(!f.includes('SecretBox'), f);
    const p = path.join(home, f);
    if ((await stat(p)).isFile()) assert.ok(!/SecretBox|秘密结论/.test(await readFile(p, 'latin1').then(s => Buffer.from(s, 'latin1').toString('utf8'))), f);
  }
});

test('正在变长的文件：发出去的字节数等于说好的长度', async t => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-grow-'));
  t.after(() => rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
  const file = path.join(top, 'a.txt');
  await writeFile(file, Buffer.alloc(300000, 97));
  const files = createFiles({ tree: { find: async id => ({ id, dir: top }), nodes: async () => [{ id: 'x', dir: top }] } });
  const { PassThrough } = await import('node:stream');
  const res = new PassThrough({ highWaterMark: 1024 });
  let want = 0, got = 0;
  res.writeHead = (_s, h) => { want = Number(h['Content-Length']); };
  await files.handle({ req: { method: 'GET', headers: {} }, res, url: new URL('http://x/raw/x/a.txt'), send: () => assert.fail('没找到文件') });
  await appendFile(file, Buffer.alloc(200000, 98));
  for await (const c of res) got += c.length;
  assert.equal(want, 300000);
  assert.equal(got, want);
});

const freePort = () => new Promise(r => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => r(port)); }); });
const until = async (ok, what) => { for (let i = 0; i < 600; i++) { if (await ok()) return; await new Promise(r => setTimeout(r, 25)); } assert.fail(`等不到：${what}`); };
const json = async f => JSON.parse(await readFile(f, 'utf8'));

test('等额度恢复按对话的 uid 认：移走的到点照样接着做，归档的不发给新建的同名对话，恢复回来不补发', async t => {
  const { top, home, box, base, post, add } = await setup(t);
  const sent = [];
  const driver = (o, emit) => ({ kind: 'acp', id: () => 'native-0001', async start() {}, async history() { return []; }, answer() { return false; }, interrupt() {}, close() {},
    send(text) { sent.push([path.basename(o.cwd), text]); emit({ t: 'ai', text: '好' }); emit({ t: 'turn', phase: 'done' }); } });
  const chat = await createChat({ mainPort: Number(new URL(base).port), port: 0, runtimeDir: path.join(home, 'run'), archiveDir: path.join(top, 'hist'), uploadsDir: path.join(top, 'up'), drivers: { claude: driver, codex: driver, antigravity: driver } });
  t.after(() => chat.close());
  const a = await add('甲'), b = await add('乙'), up = await add('上级'), at = Date.now() - 1000;
  // 没带 uid 的老记录
  await writeFile(path.join(home, 'limit-waits.json'), JSON.stringify(Object.fromEntries([a, b].map(id => [id, { at, due: at + 10, resetAt: at + 5 }]))));
  await writeFile(path.join(home, 'run', 'limits.json'), JSON.stringify(Object.fromEntries([a, b].map(id => [id, { at, resetAt: at + 5 }]))));
  await writeFile(path.join(home, 'run', 'agent-modes.json'), JSON.stringify({ [a]: 'chat', [b]: 'chat' }));
  assert.equal(await box.limits.isLimited(b), true);
  assert.equal(await chat.agents.modeOf(b), 'chat');
  const uid = (await box.tree.find(a)).uid, ub = (await box.tree.find(b)).uid;
  assert.deepEqual(Object.keys(await json(path.join(home, 'run', 'limits.json'))).sort(), [uid, ub].sort(), '老记录补上 uid');
  const { tid } = await post('/api/tree/remove', { id: a });
  assert.equal(await add('甲'), a, '新建的同名对话占着同一个编号');
  const moved = (await post('/api/tree/move', { id: b, parent: up })).id;
  assert.notEqual(moved, b);
  await box.limits.resume();
  const waits = () => json(path.join(home, 'limit-waits.json'));
  await until(async () => { const w = await waits(); return w[uid].parked && w[ub].due === 0; }, '两条都到点处理完');
  assert.deepEqual(sent.map(x => x[0]), ['乙'], '只发给移走的那段');
  assert.match(sent[0][1], /额度应该恢复了/);
  // 新的那段归档掉，把原来的恢复回来、打开：过了点的不补发
  await post('/api/tree/remove', { id: a });
  assert.equal((await post('/api/trash/restore', { tid })).status, 200);
  assert.equal((await fetch(`${base}/term/api/open?id=${encodeURIComponent(a)}`, { method: 'POST', headers: { 'X-Catbox': '1' }, body: '{"page":"chat","bg":true}' })).status, 200);
  assert.equal(chat.agents.get(a).limit()?.at, at, '额度的记号还在');
  await box.limits.check();
  assert.equal((await waits())[uid].due, 0);
  assert.equal(sent.length, 1);
  box.limits.stop();
});

const service = async (dir, port, command) => { await writeFile(path.join(dir, 'catbox.json'), JSON.stringify({ services: [{ name: '小站', command, port, cwd: '.' }] })); };
const serve = port => `"${process.execPath.replace(/\\/g, '/')}" -e "require('node:http').createServer((q, r) => r.end('ok')).listen(${port}, '127.0.0.1')"`;

test('归档时停掉它起的服务；别的对话也在用同一个服务的不停、交给那段；移动的跟着走', async t => {
  const { home, box, post, add } = await setup(t);
  const port = await freePort(), book = () => json(path.join(home, 'procs.json'));
  const a = await add('甲'), b = await add('乙'), up = await add('上级');
  for (const id of [a, b]) { const { dir } = await box.tree.find(id); await service(dir, port, serve(port)); }
  assert.equal((await post('/api/procs/wake', { port, wait: 20000 })).up, true);
  const running = async () => Object.values(await book())[0]?.pid, pid = await running(), listening = async () => (await portPids(port)).length;
  t.after(async () => { for (const p of [pid, await running().catch(() => 0), ...await portPids(port)]) if (p) killTree(p, 'SIGKILL'); });
  assert.deepEqual(Object.keys(await book()), [`${a}/小站`]);
  const gone = await post('/api/tree/remove', { id: a });
  assert.equal(gone.status, 200, gone.error);
  // Windows 上目录里停着进程挪不动：停了在乙的目录里重新起一份，别的系统上一直是原来那个
  await until(listening, '乙还在用');
  if (!IS_WIN) assert.equal(await running(), pid);
  assert.deepEqual(Object.keys(await book()), [`${b}/小站`]);
  const moved = (await post('/api/tree/move', { id: b, parent: up })).id;
  assert.deepEqual(Object.keys(await book()), [`${moved}/小站`]);
  await until(listening, '移动以后还在');
  const last = await running();
  assert.equal((await post('/api/tree/remove', { id: moved })).status, 200);
  assert.equal(alive(last), false, '没人用了就停');
  assert.equal(await listening(), 0, '里面真正在听的那个也停了');
  assert.deepEqual(await book(), {});
});

// 假的进程表和 taskkill：说的话照真的写，每行都带上级的号；onKill 收之前先出点事
const fakeWin = (list, onKill = () => {}) => {
  const table = new Map(list), asked = [];
  return { table, asked, rows: async () => [...table].map(([pid, ppid]) => ({ pid, ppid })), taskkill: async pids => {
    asked.push(pids); onKill(table, pids);
    const said = pids.map(p => (table.has(p) ? `SUCCESS: The process with PID ${p} (child process of PID ${table.get(p)}) has been terminated.` : `ERROR: The process "${p}" not found.`));
    for (const p of pids) table.delete(p);
    return said.join('\r\n');
  } };
};
test('Windows 收一整棵：起它的那个早退了，同一个上级起的别的服务不碰', async () => {
  // 100 是退掉的旧主服务；200 要停，300、400 是它起的别的服务
  const w = fakeWin([[200, 100], [201, 200], [202, 201], [300, 100], [301, 300], [400, 100]]);
  assert.deepEqual((await endTreeWin(200, w)).sort((a, b) => a - b), [200, 201, 202]);
  assert.deepEqual([...w.table.keys()], [300, 301, 400]);
});
test('Windows 收一整棵：进程表没拿到时交给系统连带收，不只收外层', async () => {
  const asked = []; assert.deepEqual(await endTreeWin(200, { rows: async () => [], taskkill: async (...a) => { asked.push(a); } }), [200]); assert.deepEqual(asked, [[[200], true]]);
});
test('Windows 收一整棵：名单定完才冒出来的子进程也收掉，不相干的不碰', async () => {
  const w = fakeWin([[10, 1], [11, 10], [20, 1], [21, 20], [30, 99]], (t, pids) => {
    if (pids.includes(10)) t.set(12, 11).set(14, 12).set(31, 99);   // 收之前 11 又起了一个、它也起了一个；别处同时也起了一个
    if (pids.includes(12)) t.set(13, 12);
  });
  assert.deepEqual((await endTreeWin(10, w)).sort((a, b) => a - b), [10, 11, 12, 13, 14]);
  assert.deepEqual(w.asked, [[10, 11], [12, 14], [13]]);
  assert.deepEqual([...w.table.keys()], [20, 21, 30, 31]);
});
test('Windows 实机：旧上级已经退了，停它起的一个服务，另一个连同子进程都还在', { skip: IS_WIN ? false : '只在 Windows 上' }, async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'catbox-endtree-')), files = ['a', 'b'].map(n => path.join(dir, n)), pids = [];
  t.after(async () => { for (const p of pids) killTree(p, 'SIGKILL'); await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });
  // 服务：再起一个子进程，把两个号写下来
  const svc = path.join(dir, 'svc.cjs'), top = path.join(dir, 'top.cjs');
  await writeFile(svc, "const c = require('child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1e3)'], { stdio: 'ignore', windowsHide: true }), fs = require('fs'), f = process.argv[2]; fs.writeFileSync(f + '.tmp', JSON.stringify([process.pid, c.pid])); fs.renameSync(f + '.tmp', f); setInterval(() => {}, 1e3);");
  await writeFile(top, `for (const f of process.argv.slice(2)) require('child_process').spawn(process.execPath, [${JSON.stringify(svc)}, f], { detached: true, stdio: 'ignore', windowsHide: true }).unref();`);
  execFileSync(process.execPath, [top, ...files], { windowsHide: true });
  const two = async f => { await until(() => json(f).then(() => true, () => false), '服务起来'); const x = await json(f); pids.push(...x); return x; };
  const a = await two(files[0]), b = await two(files[1]);
  const ended = await endTreeWin(a[0]);   // 名单里还会有系统给它配的 conhost
  assert.deepEqual([a.every(p => ended.includes(p)), b.some(p => ended.includes(p))], [true, false]);
  await until(() => !a.some(alive), '停掉的那个和它的子进程都没了');
  assert.deepEqual(b.map(alive), [true, true]);
});

test('目录里停着进程就挪不动的系统：移动、归档前先停，挪完在新位置起回来；挪不成的在原处起回来', async t => {
  const home = await mkdtemp(path.join(tmpdir(), 'catbox-pin-')), port = await freePort(), was = path.join(home, 'was'), then = path.join(home, 'then'), far = path.join(home, 'was2');
  for (const d of [was, then, far]) await mkdir(d);
  const at = (id, dir) => ({ id, uid: 'uid-a', name: 'a', dir, services: [{ name: '小站', command: serve(port), port, cwd: dir }] });
  let nodes = [at('a', was)];
  const procs = createProcs({ home, pins: true, tree: { nodes: async () => nodes, find: async id => nodes.find(n => n.id === id), trail: async () => [], uidFor: async () => 'uid-a' } });
  const entry = async () => Object.entries(await json(path.join(home, 'procs.json')));
  t.after(async () => { for (const [, e] of await entry()) killTree(e.pid, 'SIGKILL'); await rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); });
  await procs.start('a', '小站');
  const [[, first]] = await entry();
  await (await procs.unpin([far]))();
  assert.equal(alive(first.pid), true, '名字开头一样的别的目录不算');
  const back = await procs.unpin([was]);
  assert.equal(alive(first.pid), false); assert.deepEqual(await entry(), []);
  nodes = [at('b.a', then)];
  await back();
  const [[key, second]] = await entry();
  assert.equal(key, 'b.a/小站'); assert.equal(second.cwd, then); assert.equal(alive(second.pid), true);
  const gone = await procs.unpin([then]);
  nodes = [];
  await gone();
  assert.deepEqual(await entry(), [], '对话没了的不起回来');
});

test('对话已经不在、服务还开着的：有人用着不动，闲够了收掉；进程号给了别的程序的不碰', async t => {
  const home = await mkdtemp(path.join(tmpdir(), 'catbox-left-')), port = await freePort();
  let now = Date.now(), nodes = [{ id: 'a', uid: 'uid-a', name: 'a', dir: home, services: [{ name: '小站', command: serve(port), port, cwd: home }] }];
  const procs = createProcs({ home, now: () => now, links: async () => [], tree: { nodes: async () => nodes, find: async id => nodes.find(n => n.id === id), trail: async () => [], uidFor: async id => nodes.find(n => n.id === id)?.uid || '' } });
  t.after(() => rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
  await procs.start('a', '小站');
  const file = path.join(home, 'procs.json'), { pid } = (await json(file))['a/小站'];
  t.after(() => killTree(pid, 'SIGKILL'));
  nodes = [{ id: 'a', uid: 'uid-new', name: 'a', dir: home, services: [] }];   // 归档了，又新建了同名的
  await procs.tick();
  now += 14 * 60e3; procs.touch(port); await procs.tick();
  now += 14 * 60e3; await procs.tick();
  assert.equal(alive(pid), true, '刚有人用过，还没闲够');
  now += 2 * 60e3; await procs.tick();
  assert.equal(alive(pid), false);
  assert.deepEqual(await json(file), {});
  const other = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1e3)'], { stdio: 'ignore' });
  t.after(() => other.kill('SIGKILL'));
  await writeFile(file, JSON.stringify({ 'z/小站': { pid: other.pid, at: 1000, uid: 'uid-z', port } }));
  await procs.tick();
  assert.equal(alive(other.pid), true);
  assert.deepEqual(await json(file), {});
});

test('服务连着崩到熔断：对话在忙、定时到点都不再叫醒，用户打开它的页面照起', async t => {
  const { home, box, post, add } = await setup(t);
  const a = await add('甲'), port = await freePort(), { dir } = await box.tree.find(a);
  await service(dir, port, 'exit 3');
  const crashes = async () => (await json(path.join(home, 'crash-history.json')).catch(() => ({ events: [] }))).events.length;
  const told = async () => (await readFile(path.join(dir, '.catbox', 'todos.json'), 'utf8').catch(() => '')).includes('已停止自动拉起');
  await box.procs.start(a, '小站');
  await until(told, '熔断的提示');
  const pid = async () => (await json(path.join(home, 'procs.json')))[`${a}/小站`].pid, was = await pid();
  await box.procs.wakeFor(a);
  assert.equal(await pid(), was, '平台不再自己叫醒');
  await post('/api/procs/wake', { port });
  assert.notEqual(await pid(), was, '用户打开页面照起');
  await until(async () => await crashes() >= 5, '这一次的退出也记下');
});
