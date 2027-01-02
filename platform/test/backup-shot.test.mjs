// 马上拍一张（core/backup-shot.mjs）：选好位置、Drive 授权好、点「立刻备份」都跑「每小时快照」那条定时；工具没装好的等装好。
// 定时里的命令换成假的快照脚本（写 snapshot-status.json），不碰真的仓库。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createShots } from '../core/backup-shot.mjs';
import { createDev } from '../core/dev.mjs';
import { createCatbox } from '../server.mjs';
import { until } from './_until.mjs';

const plat = path.dirname(import.meta.dirname);
const gate = () => { let open; const p = new Promise(r => { open = r; }); return { p, open }; };
// 假的定时：记下叫了什么
const fake = ({ running = false, start = async () => ({ started: true }) } = {}) => {
  const calls = [];
  return { calls, list: async () => [{ owner: 'catbox', id: 'hourly-snapshot', running }], stop: async () => { calls.push('stop'); running = false; }, start: async (_o, id, o) => { calls.push(`start ${id} ${!!o.timer}`); return start(); } };
};
const idle = s => until(() => !s.state().busy, '拍的那一下起来了');

test('工具没装好的等装好再拍；装不上也照样跑，让脚本说缺什么', async () => {
  const g = gate(), s = fake(), asked = [];
  const shots = createShots({ schedules: s, tools: { install: async id => { asked.push(id); if (id === 'rclone') throw new Error('要用户自己装'); return { ok: true, done: g.p }; } } });
  shots.take({ kind: 'drive', timer: true });
  await until(() => asked.length === 1, '开始装第一样');
  await new Promise(setImmediate);   // 该往下走的都走完了：还停在第一样
  assert.deepEqual([shots.state().busy, asked, s.calls], [true, ['restic'], []], '还在装：算正在拍，没真跑');
  g.open(true);
  await idle(shots);
  assert.deepEqual([asked, s.calls], [['restic', 'rclone'], ['start hourly-snapshot true']]);
});

test('装工具的工夫改选了：只拍最后选的那个；改成整机备份就不拍了；等着的时候再点不重来', async () => {
  const g = gate(), s = fake(), asked = [];
  const shots = createShots({ schedules: s, tools: { install: async id => { asked.push(id); return { done: g.p }; } } });
  shots.take({ kind: 'folder', timer: true });
  shots.take({ kind: 'drive', timer: true, moved: true });
  shots.take({ kind: 'drive' });
  g.open(true);
  await idle(shots);
  assert.deepEqual([asked, s.calls], [['restic', 'restic', 'rclone'], ['start hourly-snapshot true']]);

  const g2 = gate(), s2 = fake(), seen = [];
  const other = createShots({ schedules: s2, tools: { install: async id => { seen.push(id); return { done: g2.p }; } } });
  other.take({ kind: 'folder', timer: true });
  other.cancel(); g2.open(true);
  other.take({ kind: 'folder' });   // 再来一次当信号：前一次要是没取消，这里会多跑一遍
  await idle(other);
  assert.deepEqual(s2.calls, ['start hourly-snapshot false']);
});

test('换了地方：还在往旧地方拍的先停掉再拍；没换地方的接着等那一张', async () => {
  for (const [moved, want] of [[true, ['stop', 'start hourly-snapshot true']], [false, ['start hourly-snapshot true']]]) {
    const s = fake({ running: true }), shots = createShots({ schedules: s });
    shots.take({ kind: 'folder', timer: true, moved });
    await idle(shots);
    assert.deepEqual(s.calls, want);
  }
});

test('没跑起来：记下原因、叫页面重取；再点一次就清掉', async () => {
  let bad = true, told = 0;
  const shots = createShots({ schedules: fake({ start: async () => { if (bad) throw new Error('起不来'); return { started: true }; } }), onChange: () => told++ });
  shots.take({ kind: 'folder' });
  await idle(shots);
  assert.deepEqual([shots.state().failed.error, told], ['起不来', 1]);
  bad = false; shots.take({ kind: 'folder' });
  assert.equal(shots.state().failed, null);
  await idle(shots);
});

// 一套真服务，「每小时快照」换成假脚本：等 go 文件出现才写结果；fail 文件在就报错退出
async function server(t, devOptions) {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-shot-')), home = path.join(top, 'home'), nest = path.join(top, 'nest'), disk = path.join(top, 'disk');
  for (const d of [path.join(home, 'connections', 'google'), path.join(nest, '.catbox'), disk]) await mkdir(d, { recursive: true });
  await writeFile(path.join(home, 'roots.json'), '[]');
  await writeFile(path.join(home, 'connections', 'google', 'client.json'), JSON.stringify({ installed: { client_id: 'c', client_secret: 's' } }));
  const script = path.join(top, 'fake.mjs'), count = path.join(top, 'count');
  await writeFile(script, `import { appendFileSync, writeFileSync, readFileSync } from 'node:fs';
const t = JSON.parse(readFileSync(${JSON.stringify(path.join(home, 'backup.json'))}, 'utf8'));
const repository = t.kind === 'drive' ? 'rclone:cbdrive:CatBox/snapshots' : t.folder + ${JSON.stringify(path.sep)} + 'catbox-snapshots', at = new Date().toISOString();
appendFileSync(${JSON.stringify(count)}, 'x');
writeFileSync(${JSON.stringify(path.join(home, 'snapshot-status.json'))}, JSON.stringify({ backup: { ok: true, at, repository }, made: { [repository]: { at } } }));
`);
  await writeFile(path.join(nest, '.catbox', 'schedules.json'), JSON.stringify([{ id: 'hourly-snapshot', name: '每小时快照', when: '7 * * * *', command: `node "${script.split(path.sep).join('/')}"` }]));
  const fetchImpl = async () => Response.json({ refresh_token: 'r', access_token: 'a', expires_in: 3600, scope: 'https://www.googleapis.com/auth/drive' });
  const box = createCatbox({ home, selfDir: plat, catboxDir: nest, templatesDir: path.join(top, 'templates'), fetchImpl, agentOptions: { models: async () => ({}) }, toolsOptions: { registry: [] }, devOptions });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  t.after(async () => { box.server.closeAllConnections?.(); box.server.close(); await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
  const base = `http://127.0.0.1:${box.server.address().port}`;
  const get = async p => (await fetch(base + p)).json();
  const post = async (p, body = {}) => { const r = await fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' }, body: JSON.stringify(body) }); return { status: r.status, ...(await r.json()) }; };
  const shots = async () => (await readFile(count, 'utf8').catch(() => '')).length;
  const settled = n => until(async () => { const b = (await get('/api/dev/integrations')).backup; return await shots() === n && !b.running && b; }, `拍完第 ${n} 张`);
  return { get, post, base, disk, shots, settled };
}

test('选好文件夹马上拍第一张，拍成了才算拍成过；立刻备份再拍一张；改选整机备份不拍', async t => {
  const { get, post, disk, shots, settled } = await server(t, { snapshots: true });
  assert.equal((await post('/api/dev/backup-now')).error, '还没选备份存到哪');
  assert.equal((await post('/api/dev/backup-target', { kind: 'folder', folder: disk })).ok, true);
  const first = (await get('/api/dev/integrations')).backup;
  assert.ok(first.running || first.made, '选完就在拍');
  const b = await settled(1);
  assert.deepEqual([b.made, b.last.ok], [true, true]);
  assert.equal((await post('/api/dev/backup-now')).ok, true);
  await settled(2);
  assert.equal((await post('/api/dev/backup-target', { kind: 'timemachine' })).ok, true);
  const tm = (await get('/api/dev/backup-stats'));
  assert.deepEqual([tm.made, tm.running, tm.runs.backup, await shots()], [false, false, null, 2]);
});

test('先选 Drive、后授权：授权好了自己拍第一张', async t => {
  const { get, post, base, shots, settled } = await server(t, { snapshots: true });
  await post('/api/dev/backup-target', { kind: 'drive' });
  const b = (await get('/api/dev/integrations')).backup;
  assert.deepEqual([b.configured, b.running, await shots()], [false, false, 0], '没授权先不拍');
  assert.match((await post('/api/dev/backup-now')).error, /还没授权/);
  const { url } = await post('/api/connections/login', { id: 'google:drive' }); assert.equal((await fetch(`${base}/api/connections/google/callback?code=x&state=${new URL(url).searchParams.get('state')}`)).status, 200);
  assert.equal((await settled(1)).made, true);
});

test('授权了 Google：选过 Drive、一张都没拍成的才补拍；没选过、选了别的、拍成过的都不拍', async () => {
  const home = await mkdtemp(path.join(tmpdir(), 'catbox-shot-auth-')), put = (f, j) => writeFile(path.join(home, f), JSON.stringify(j));
  try {
    await mkdir(path.join(home, 'drive')); await put('drive/drive-token.json', { refresh_token: 'r' }); await put('drive/youtube-client.json', { client_id: 'c' });
    const tries = async () => {
      const s = fake(), dev = createDev({ home, selfDir: plat, tree: { nodes: async () => [], find: async () => null }, schedules: s, events: { addWatcher() {}, emit: topic => s.calls.push(topic) }, snapshots: true });
      await dev.firstShot();
      return s.calls[0] || '';
    };
    assert.equal(await tries(), '', '没选过');
    await put('backup.json', { kind: 'timemachine' }); assert.equal(await tries(), '');
    await put('backup.json', { kind: 'drive' }); assert.match(await tries(), /^start|^schedules/);
    await put('snapshot-status.json', { made: { 'rclone:cbdrive:CatBox/snapshots': { at: new Date().toISOString() } } }); assert.equal(await tries(), '', '拍成过');
  } finally { await rm(home, { recursive: true, force: true }); }
});

test('试用版和测试：不拍，「立刻备份」也不动', async t => {
  const { get, post, disk, shots } = await server(t, {});
  await post('/api/dev/backup-target', { kind: 'folder', folder: disk });
  const r = await post('/api/dev/backup-now');
  assert.deepEqual([r.status, r.error], [403, '试用版不碰备份']);
  const b = (await get('/api/dev/integrations')).backup;
  assert.deepEqual([b.running, b.made, await shots()], [false, false, 0]);
});
