// 移动对话时数据不丢：无痕跟着走、出错全部还原、按编号记的各处一起改；彻底删除不留痕；正在变长的文件按说好的长度发
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { appendFile, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCatbox } from '../server.mjs';
import { createFiles } from '../core/files.mjs';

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
  assert.equal((await get(`/api/dev/todos?id=${encodeURIComponent(b)}`)).items?.[0]?.target ?? JSON.parse(await readFile(path.join((await box.tree.find(b)).dir, '.catbox', 'todos.json'), 'utf8')).items[0].target, id);
  const state = JSON.parse(await readFile(path.join(home, 'schedules', 'state.json'), 'utf8'));
  assert.equal(state[`${id}/x`].history[0].summary, '结论');
  assert.equal(state[`${a}/x`], undefined);
  assert.deepEqual(state.__nightly.queue, [`${id}/x`]);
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
