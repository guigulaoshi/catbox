import net from 'node:net';
// CatBox 自己这一层要的结果：树照清单长出来、能加能减；对话接得上、换了 Agent 记得住；文件只给项目里面的；服务起得来停得掉；平台层不引外面的代码。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, writeFile, symlink, rm, stat, realpath } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { createTree, idOk } from '../core/tree.mjs';
import { createChats as createTalks } from '../core/chats.mjs';
import { createFiles } from '../core/files.mjs';
import { createProcs } from '../core/procs.mjs';
import { nextAfter } from '../core/schedules.mjs';
import { createCatbox } from '../server.mjs';
import { linkDir, shellArgv } from '../lib/os.mjs';
import { until } from './_until.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
async function world() {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-')), home = path.join(top, 'home'), self = path.join(top, 'self'), life = path.join(top, 'life');
  await mkdir(path.join(life, 'trip/海边'), { recursive: true }); await mkdir(path.join(life, 'kid'), { recursive: true }); await mkdir(self, { recursive: true }); await mkdir(home, { recursive: true });
  await writeFile(path.join(life, 'catbox.json'), JSON.stringify({ name: '生活', childrenIn: 'trip', children: [
    { id: 'kid', name: '辅导功课', dir: 'kid', tabs: [{ name: '学习', url: 'http://127.0.0.1:3100/' }], services: [{ name: '睡觉', command: 'sleep 30', port: 0 }] },
    { id: 'mail', name: '收件箱', children: [{ id: 'school', name: '工作' }] },
    { id: 'seaside', name: '海边旅游', dir: 'trip/海边', group: '旅行' },
  ] }));
  await writeFile(path.join(life, 'trip/海边/catbox.json'), JSON.stringify({ name: '海边周末', tabs: [{ name: '行程', file: 'site/index.html' }] }));
  await writeFile(path.join(home, 'roots.json'), JSON.stringify([{ id: 'life', dir: life }]));
  const tree = createTree({ home, self: { id: 'catbox', dir: self, name: '平台' }, trash: path.join(top, 'trash') });
  return { top, home, self, life, tree };
}
const fakeAgents = (now = { id: 'claude' }) => ({ first: async () => ({ id: now.id, sure: true }), shell: async want => ({ id: want || now.id, tune: {}, start: `${want || now.id} go`, resume: '' }) });

test('树：平台排第一，子项目照清单长出来，子项目自己的清单为准', async () => {
  const { tree, life } = await world();
  const nodes = await tree.nodes();
  assert.deepEqual(nodes.map(n => n.id), ['catbox', 'life', 'life.kid', 'life.mail', 'life.mail.school', 'life.seaside']);
  assert.equal(nodes[0].name, '平台');
  const t = nodes.at(-1);
  assert.equal(t.name, '海边周末'); assert.equal(t.group, '旅行'); assert.equal(t.dir, path.join(life, 'trip/海边'));
  assert.deepEqual(t.tabs, [{ id: '行程', name: '行程', url: '/raw/life.seaside/site/index.html' }]);
  // 没写目录的：上级目录下面用自己的 id 当名字，不和上级共用
  assert.equal(nodes.find(n => n.id === 'life.mail.school').dir, path.join(life, 'mail/school'));
  assert.equal(nodes.find(n => n.id === 'life.kid').services[0].cwd, path.join(life, 'kid'));
  assert.ok(idOk('life.海边-2') && !idOk('life/../x') && !idOk('') && !idOk('a..b'));
});

test('树：list 命令列出来的当子项目，跟清单里写的、自动列的合在一起按分组排', async () => {
  const { tree, home, top } = await world();
  const media = path.join(top, 'media2');
  await mkdir(path.join(media, 'videos/甲/project'), { recursive: true });
  await writeFile(path.join(media, 'list.json'), JSON.stringify([{ name: '丁', dir: 'videos/丁', group: '定时', tabs: [{ name: '发布', url: 'http://x/sheet' }] }, { name: '甲', dir: 'videos/甲', group: '草稿' }]));
  await writeFile(path.join(media, 'catbox.json'), JSON.stringify({ name: '自媒体', groups: ['草稿', '定时'], list: 'cat list.json' }));
  await writeFile(path.join(home, 'roots.json'), JSON.stringify([{ id: 'media', dir: media }]));
  const kids = (await tree.nodes()).filter(n => n.parent === 'media');
  assert.deepEqual(kids.map(n => [n.group, n.name, n.dir]), [['草稿', '甲', path.join(media, 'videos/甲')], ['定时', '丁', path.join(media, 'videos/丁')]]);
  assert.equal(kids[1].tabs[0].url, 'http://x/sheet');
});

test('对话：子项目头一回开，接上这个目录以前在 Claude 里聊过的那段，以后一直是它', async () => {
  const { earlier } = await import('../core/chats.mjs');
  const home = await mkdtemp(path.join(tmpdir(), 'catbox-home-')), dir = '/x/媒体/videos/甲';
  const proj = path.join(home, '.claude', 'projects', dir.replace(/[^A-Za-z0-9]/g, '-'));
  await mkdir(proj, { recursive: true });
  await writeFile(path.join(proj, 'aaaaaaaa-1111.jsonl'), JSON.stringify({ type: 'user', cwd: dir }) + '\n');
  await writeFile(path.join(proj, 'bbbbbbbb-2222.jsonl'), JSON.stringify({ type: 'user', cwd: '/x/别处' }) + '\n');
  assert.deepEqual((await earlier(dir, { home }))?.native, 'aaaaaaaa-1111');
  assert.equal(await earlier('/x/没聊过', { home }), null);
  // 记录里的 cwd 是 JSON 转义过的：带反斜杠（Windows 路径）、引号的目录也要认得出
  for (const odd of ['C:\\Users\\甲\\videos', '/x/"引号"目录']) {
    const p2 = path.join(home, '.claude', 'projects', odd.replace(/[^A-Za-z0-9]/g, '-'));
    await mkdir(p2, { recursive: true });
    await writeFile(path.join(p2, 'cccccccc-3333.jsonl'), JSON.stringify({ type: 'user', cwd: odd }) + '\n');
    assert.equal((await earlier(odd, { home }))?.native, 'cccccccc-3333', odd);
  }
});

test('树：能加能减，写回对应的清单', async () => {
  const { tree, life, top } = await world();
  // 上级有自己的清单：目录建在 childrenIn 下面
  const a = await tree.add({ parent: 'life', name: '东京 旅游', id: 'tokyo' });
  assert.equal(a, 'life.tokyo');
  assert.equal((await tree.find(a)).dir, path.join(life, 'trip/东京 旅游'));
  assert.equal(await readFile(path.join(life, 'trip/东京 旅游/.catbox/AGENTS.md'), 'utf8'), '# 东京 旅游\n');
  // 子项目下面还能再建：建在子项目目录里，挂在它下面
  const deep = await tree.add({ parent: 'life.tokyo', name: '第一天' });
  assert.equal(deep, 'life.tokyo.第一天');
  assert.equal((await tree.find(deep)).parent, 'life.tokyo');
  assert.equal((await tree.find(deep)).dir, path.join(life, 'trip/东京 旅游/第一天'));
  await tree.remove(deep);
  await assert.rejects(tree.add({ parent: 'life', name: '共用', dir: '.' }), /自己的目录/);
  // 重名的编号往后排
  assert.equal(await tree.add({ parent: 'life', name: '别的', id: 'tokyo', dir: 'kid2' }), 'life.tokyo-2');
  // 指定的目录已经是别的对话了：不跟它共用
  await assert.rejects(tree.add({ parent: 'life', name: '挤进来', dir: 'kid' }), /已经是一段对话/);
  // 旧清单里两项写了同一个目录
  const man = JSON.parse(await readFile(path.join(life, 'catbox.json'), 'utf8'));
  man.children.push({ id: 'twin', name: '同住', dir: 'kid' });
  await writeFile(path.join(life, 'catbox.json'), JSON.stringify(man));
  // 删：目录挪进废纸篓，下面的子项目一起走
  await mkdir(path.join(life, 'mail/school'), { recursive: true });
  const gone = await tree.remove('life.mail');
  assert.deepEqual(gone.ids, ['life.mail', 'life.mail.school']);
  assert.equal(gone.trashed, path.join(top, 'trash/mail'));
  assert.ok(!(await readdir(life)).includes('mail') && (await readdir(path.join(top, 'trash/mail'))).includes('school'));
  assert.equal(await tree.find('life.mail.school'), null);
  // 目录里还住着树上别的项目（旧清单里 twin 用的也是 kid）：只摘不删
  assert.equal((await tree.remove('life.kid')).trashed, '');
  assert.ok((await readdir(life)).includes('kid'));
  // 最上面一层
  const r = await tree.add({ name: '自媒体', id: 'media', dir: path.join(top, 'media') });
  assert.equal(r, 'media'); assert.equal((await tree.find('media')).name, '自媒体');
  // 最上面一层只摘不删
  assert.equal((await tree.remove('media')).trashed, ''); assert.equal(await tree.find('media'), null); assert.ok((await readdir(top)).includes('media'));
  await assert.rejects(tree.remove('catbox'), /删不掉/);
});

test('对话：头一次新开，记下编号以后接着；跨 Agent 切换一律新开一段不再停放复接旧会话；重开归档', async () => {
  const { tree, home, life } = await world();
  let lang = 'zh';
  const talks = createTalks({ file: path.join(home, 'talks.json'), tree, agents: fakeAgents(), guide: '/平台/AGENTS.md', lang: async () => lang });
  let w = await talks.resolve('life.seaside');
  assert.equal(w.cwd, path.join(life, 'trip/海边')); assert.equal(w.spec.agent, 'claude'); assert.equal(w.spec.resume, undefined);
  assert.match(w.spec.notes, /生活 › 海边周末/); assert.ok(w.spec.notes.includes(path.join(life, 'trip/海边/.catbox/AGENTS.md')));
  // 回复语言写在系统说明第一句，跟着设置里的「语言」走
  assert.match(w.spec.notes.split('\n')[0], /^回复用户一律用中文/);
  lang = 'en';
  assert.match((await talks.resolve('life.seaside')).spec.notes.split('\n')[0], /^Reply to the user in English/);
  assert.equal(await talks.setNative('life.seaside', 'claude', 'aaaaaaaa-1111'), true);
  assert.equal((await talks.resolve('life.seaside')).spec.resume, 'aaaaaaaa-1111');
  // 接不上了报空编号：划掉，下次新开；再记新的照常
  assert.equal(await talks.setNative('life.seaside', 'claude', ''), true);
  assert.equal((await talks.resolve('life.seaside')).spec.resume, undefined);
  await talks.setNative('life.seaside', 'claude', 'aaaaaaaa-1111');
  assert.equal(await talks.resolve('life.nope'), null);
  // 目录还没有的，开对话时建
  assert.equal((await talks.resolve('life.mail.school')).cwd, path.join(life, 'mail/school'));
  assert.ok((await readdir(path.join(life, 'mail'))).includes('school'));
  // 换给 Codex：无缝切换，交接说明静默并入 handoff 并保留界面历史，不再停放复接旧会话
  await talks.setAgent('life.seaside', 'codex');
  await talks.setHandoff('life.seaside', { to: 'codex', command: 'codex go', prompt: '先读交接稿', file: '/交接.md', cli: '', resume: '' });
  w = await talks.resolve('life.seaside');
  assert.equal(w.spec.agent, 'codex'); assert.equal(w.spec.prompt, undefined); assert.equal(w.spec.keepHistory, true); assert.ok(w.spec.handoff.includes('先读交接稿')); assert.ok(!w.spec.notes.includes('先读交接稿')); assert.equal(w.spec.resume, undefined);
  await talks.setNative('life.seaside', 'codex', 'bbbbbbbb-2222');
  await talks.doneHandoff('life.seaside');
  assert.equal((await talks.resolve('life.seaside')).spec.resume, 'bbbbbbbb-2222');
  assert.deepEqual((await talks.parkedOf('life.seaside')).parked, {}, '跨 Agent 切换不再停放旧会话');
  // 换回 Claude：走交接新开一段，不复接旧编号
  await talks.setAgent('life.seaside', 'claude');
  await talks.setHandoff('life.seaside', { to: 'claude', command: 'claude go', prompt: '先读交接稿2', file: '/交接2.md', cli: 'cccccccc-3333', resume: '' });
  w = await talks.resolve('life.seaside');
  assert.equal(w.spec.resume, undefined);
  assert.equal(w.spec.sessionId, 'cccccccc-3333');
  await talks.doneHandoff('life.seaside');
  assert.equal((await talks.resolve('life.seaside')).spec.resume, 'cccccccc-3333');
  // 生图用哪家单独选；Agent 从说明里知道去哪问；重开一段选的还在，清掉回设置
  assert.match((await talks.resolve('life.seaside')).spec.notes, /api\/chat\/image\?id=life\.seaside/);
  await talks.setImage('life.seaside', 'antigravity');
  await talks.reset('life.seaside');
  assert.equal(await talks.ownImage('life.seaside'), 'antigravity');
  await talks.setImage('life.seaside', '');
  assert.equal(await talks.ownImage('life.seaside'), '');
  w = await talks.resolve('life.seaside');
  assert.equal(w.spec.agent, 'claude'); assert.equal(w.spec.resume, undefined);
  // 一条是前面接不上划掉的，一条是跨 Agent 替换归档的，一条是重开归档的
  assert.deepEqual((await talks.all())['life.seaside'].past.map(p => !!p.lost), [true, false, false]);
});

test('对话：子项目接过目录里以前那段之后，清空重开是空白一段，不会又把刚归档的接回来', async () => {
  const { tree, home, life } = await world();
  const dir = path.join(life, 'trip/海边');
  const proj = path.join(home, '.claude', 'projects', dir.replace(/[^A-Za-z0-9]/g, '-'));
  await mkdir(proj, { recursive: true });
  await writeFile(path.join(proj, 'aaaaaaaa-1111.jsonl'), JSON.stringify({ type: 'user', cwd: dir }) + '\n');
  const talks = createTalks({ file: path.join(home, 'talks.json'), tree, agents: fakeAgents(), home });
  assert.equal((await talks.resolve('life.seaside')).spec.resume, 'aaaaaaaa-1111');
  await talks.reset('life.seaside');
  assert.equal((await talks.resolve('life.seaside')).spec.resume, undefined);
  assert.equal((await talks.all())['life.seaside'].past.length, 1);
  // runtime/chats.json 损坏时 resolve 仍能降级返回可用配置，不抛 500 阻断打开对话
  await writeFile(path.join(home, 'talks.json'), '{bad');
  assert.equal((await talks.resolve('life.seaside')).spec.agent, 'claude');
});

test('文件：看得到项目里的，绕不出项目目录', async () => {
  const { tree, life, top } = await world();
  await mkdir(path.join(life, 'trip/海边/site'), { recursive: true });
  await writeFile(path.join(life, 'trip/海边/site/index.html'), '<h1>行程</h1>');
  await writeFile(path.join(top, 'secret.txt'), '别给');
  await symlink(path.join(top, 'secret.txt'), path.join(life, 'trip/海边/link.txt'));
  const files = createFiles({ tree });
  assert.deepEqual((await files.list('life.seaside', '')).entries.map(e => e.name), ['site', 'catbox.json']);
  assert.ok(await files.inside('life.seaside', 'site/index.html'));
  assert.equal(await files.inside('life.seaside', '../../secret.txt'), null);
  assert.equal(await files.inside('life.seaside', 'link.txt'), null);
  assert.equal(await files.list('nope', ''), null);
});

test('服务：平台起得来、停得掉、日志看得到，子项目看得到上级的', async () => {
  const { tree, home, life } = await world();
  const m = JSON.parse(await readFile(path.join(life, 'catbox.json'), 'utf8'));
  m.services = [{ name: '打招呼', command: 'echo 起来了; sleep 30' }];
  await writeFile(path.join(life, 'catbox.json'), JSON.stringify(m));
  const procs = createProcs({ home, tree, shell: shellArgv({ login: false }) });
  assert.deepEqual((await procs.list('life.kid')).map(s => [s.owner, s.name, s.running]), [['life', '打招呼', false], ['life.kid', '睡觉', false]]);
  const owners = new Set((await procs.list('catbox')).map(s => s.owner));
  assert.ok(owners.has('life') && owners.has('life.kid'), '猫窝看得到全部项目（含子项目）的服务');
  // 起了就一定收：断言失败也停掉，不留孤儿进程
  try {
    await procs.start('life', '打招呼');
    await until(async () => (await procs.tail('life', '打招呼')).includes('起来了'), '服务打出日志');
    assert.match(await procs.tail('life', '打招呼'), /起来了/);
    assert.equal((await procs.list('life'))[0].running, true);
    await procs.stop('life', '打招呼');
    assert.equal((await procs.list('life'))[0].running, false);
    await assert.rejects(procs.start('life', '没有'), /不归平台起/);
  } finally { await procs.stop('life', '打招呼').catch(() => {}); }
});

test('按需起停的服务：开机不起；对话在跑、打开页就叫醒；闲够了就睡；手动停的不自己叫醒', async () => {
  const { tree, home, life } = await world();
  const port = await new Promise(r => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
  const m = JSON.parse(await readFile(path.join(life, 'catbox.json'), 'utf8'));
  m.services = [{ name: '小站', command: `exec node -e "require('http').createServer().listen(${port}, '127.0.0.1')"`, port, ensure: true }];
  m.tabs = [{ name: '小站页', url: `http://127.0.0.1:${port}/` }];
  await writeFile(path.join(life, 'catbox.json'), JSON.stringify(m));
  let clock = 1_000_000, busy = new Set(), links = [];
  const procs = createProcs({ home, tree, shell: shellArgv({ login: false }), now: () => clock, busy: async () => busy, links: async () => links, rows: async () => [{ pid: 4242, cmd: '/Applications/CatBox.app/Contents/MacOS/CatBox' }] });
  const svc = async () => (await procs.list('life')).find(s => s.name === '小站');
  const up = want => until(async () => (await svc()).up === want, `服务 up=${want}`);
  // 起了就一定收：断言失败也停掉，不留孤儿进程
  try {
    await procs.tick();
    assert.equal((await svc()).up, false, '开机不再一律起');
    assert.equal((await svc()).asleep, true);
    // 用它的对话（登记它的项目或下级）在跑：叫醒
    busy = new Set(['life.kid']);
    await procs.tick();
    assert.ok(await up(true));
    // 对话停了：闲不够 15 分钟不睡；外壳主进程连着它不算在用
    busy = new Set();
    links = [{ pid: 4242, local: { host: '127.0.0.1', port: 50001 }, remote: { host: '127.0.0.1', port } }];
    clock += 10 * 60e3; await procs.tick();
    assert.equal((await svc()).up, true);
    clock += 6 * 60e3; await procs.tick();
    assert.ok(await up(false), '闲了 15 分钟睡了');
    assert.equal((await svc()).asleep, true);
    // 打开它的页：叫醒，等它听上
    const r = await procs.wake({ url: `http://127.0.0.1:${port}/x`, wait: 10000 });
    assert.deepEqual([r.managed, r.up, r.woke], [true, true, true]);
    // 有别的程序连着（比如页面里的长连接）、或看着的页报了心跳：一直算在用
    links = [{ pid: 777, local: { host: '127.0.0.1', port: 50002 }, remote: { host: '127.0.0.1', port } }];
    clock += 30 * 60e3; await procs.tick(); clock += 30 * 60e3; await procs.tick();
    assert.equal((await svc()).up, true, '有连接连着不睡');
    links = [];
    procs.touch(port); clock += 60e3; await procs.tick();
    clock += 14 * 60e3; await procs.tick();
    assert.equal((await svc()).up, true, '心跳后从头算 15 分钟');
    // 手动停：对话在跑也不自己叫醒；打开页才再起
    await procs.stop('life', '小站');
    assert.ok(await up(false));
    busy = new Set(['life']); await procs.tick();
    // tick 要叫醒是当场起进程（running 马上变真），不用等它听上再看
    assert.equal((await svc()).running, false, '手动停的不自己叫醒');
    assert.equal((await svc()).up, false, '手动停的不自己叫醒');
    assert.equal((await svc()).asleep, false);
    assert.equal((await procs.wake({ port, wait: 10000 })).up, true, '打开页就再起');
  } finally { await procs.stop('life', '小站').catch(() => {}); }
});

test('对话的 chat.json 手改坏了：不从列表里消失，按目录名先当空对话挂着、报一次；改名不拿新内容盖掉它', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-broken-')), self = path.join(top, 'self');
  await mkdir(path.join(self, '手改的', '.catbox'), { recursive: true });
  const file = path.join(self, '手改的', '.catbox', 'chat.json');
  await writeFile(file, '{"id":"hand","name":"手改的","template":"life",');
  const told = [];
  const tree = createTree({ home: path.join(top, 'home'), self: { id: 'catbox', dir: self, name: '平台' }, trash: path.join(top, 'trash'), onBroken: x => told.push(x) });
  try {
    const n = (await tree.nodes()).find(x => x.dir === path.join(self, '手改的'));
    assert.ok(n, '还在列表里');
    assert.equal(n.name, '手改的');
    await tree.nodes();
    assert.equal(told.length, 1, '只报一次');
    assert.equal(told[0].file, file);
    await assert.rejects(tree.rename(n.id, '新名字'), /chat\.json 坏了/);
    assert.equal(await readFile(file, 'utf8'), '{"id":"hand","name":"手改的","template":"life",', '坏文件原样留着');
    // 修好了就照常
    await writeFile(file, '{"id":"hand","name":"修好了"}');
    assert.equal((await tree.nodes()).find(x => x.id === 'catbox.hand')?.name, '修好了');
  } finally { await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
});

test('请求体是 null、数组、数字：当空对象，不回「读 null 的属性」这种原始报错；读不懂的回 400', async () => {
  const box = createCatbox({ home: await mkdtemp(path.join(tmpdir(), 'catbox-body-')), selfDir: here.replace(/\/test$/, ''), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${box.server.address().port}`;
  try {
    for (const ep of ['/api/procs/wake', '/api/procs/seen', '/api/schedules/save', '/api/schedules/toggle', '/api/runs/kill', '/api/dev/db/query']) {
      for (const b of ['null', '[]', '7', '"x"']) {
        const r = await fetch(base + ep, { method: 'POST', headers: { 'X-Catbox': '1', 'Content-Type': 'application/json' }, body: b });
        const t = await r.text();
        assert.doesNotMatch(t, /Cannot read|undefined|TypeError/, `${ep} 发 ${b}：${t}`);
        assert.ok(r.status < 500, `${ep} 发 ${b} 回 ${r.status}`);
      }
    }
    const p = await fetch(base + '/api/print', { method: 'POST', headers: { 'X-Catbox': '1', 'Content-Type': 'application/json' }, body: 'not json' });
    assert.equal(p.status, 400, '读不懂的请求是 400，不是 500');
  } finally { box.server.closeAllConnections?.(); box.server.close(); }
});

test('下级对话按显示的名字排，数字按大小：第 2 期在第 10 期前面，改过名的跟着新名字走', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-order-')), self = path.join(top, 'self');
  const mk = async (dir, name) => { await mkdir(path.join(self, dir, '.catbox'), { recursive: true }); await writeFile(path.join(self, dir, '.catbox', 'chat.json'), JSON.stringify({ id: dir, name })); };
  await mk('e10', '第10期'); await mk('e2', '第2期'); await mk('e1', '第1期'); await mk('zz', '第3期'); await mk('e100', '第100期');
  const tree = createTree({ home: path.join(top, 'home'), self: { id: 'catbox', dir: self, name: '平台' }, trash: path.join(top, 'trash') });
  try {
    assert.deepEqual((await tree.nodes()).filter(n => n.parent === 'catbox').map(n => n.name), ['第1期', '第2期', '第3期', '第10期', '第100期']);
  } finally { await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
});

test('最上层清单 roots.json 写坏了：报一次；新建最上层对话、归档停下说清楚，不拿只剩新的一条的清单盖掉它', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-rootsbad-')), home = path.join(top, 'home'), self = path.join(top, 'self'), life = path.join(top, 'life');
  await mkdir(home, { recursive: true }); await mkdir(self, { recursive: true }); await mkdir(life, { recursive: true });
  const rootsFile = path.join(home, 'roots.json'), bad = JSON.stringify([{ id: 'life', dir: life }]).replace(']', ',]');
  await writeFile(rootsFile, bad);
  const told = [];
  const tree = createTree({ home, self: { id: 'catbox', dir: self, name: '平台' }, chatsDir: path.join(top, 'chats'), trash: path.join(top, 'trash'), onBroken: x => told.push(x) });
  try {
    await tree.nodes(); await tree.nodes();
    assert.deepEqual(told.map(x => x.file), [rootsFile], '只报一次');
    await assert.rejects(tree.add({ name: '新的' }), /清单文件.*坏了/);
    assert.equal(await readFile(rootsFile, 'utf8'), bad, '坏文件原样留着');
    await writeFile(rootsFile, bad.replace(',]', ']'));
    assert.ok((await tree.nodes()).some(n => n.id === 'life'), '修好了照常');
  } finally { await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
});

test('最上层对话删掉连目录一起归档，再建同名对话是空的；恢复回到原处；总目录外面的目录不动；残留目录不接上', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-rootrm-')), home = path.join(top, 'home'), self = path.join(top, 'self'), chats = path.join(top, 'chats'), outside = path.join(top, 'repo'), trash = path.join(top, 'trash');
  await mkdir(home, { recursive: true }); await mkdir(self, { recursive: true }); await mkdir(outside, { recursive: true });
  const tree = createTree({ home, self: { id: 'catbox', dir: self, name: '平台' }, chatsDir: chats, trash });
  try {
    const id = await tree.add({ name: '新对话' }), dir = path.join(chats, '新对话');
    await mkdir(path.join(dir, '.catbox', 'history'), { recursive: true }); await writeFile(path.join(dir, '.catbox', 'history', 'talk.jsonl'), '{"k":"me","text":"旧的"}\n');
    const r = await tree.remove(id);
    assert.ok(r.trashed, '目录挪进归档');
    assert.equal(await stat(dir).then(() => true, () => false), false, '原位置没了');
    const again = await tree.add({ name: '新对话' });
    assert.equal(await stat(path.join(dir, '.catbox', 'history')).then(() => true, () => false), false, '同名新对话没有旧记录');
    await tree.remove(again);
    await tree.restore({ id, ...r });
    assert.match(await readFile(path.join(dir, '.catbox', 'history', 'talk.jsonl'), 'utf8'), /旧的/, '恢复回原处');
    assert.ok((await tree.nodes()).some(n => n.id === id), '恢复后回到清单');
    const ext = await tree.add({ name: '仓库', dir: outside });
    const r2 = await tree.remove(ext);
    assert.equal(r2.trashed, '', '总目录外面的不挪');
    assert.ok(await stat(outside).then(() => true, () => false), '外面的目录还在');
    await mkdir(path.join(chats, '残留', '.catbox'), { recursive: true });
    await tree.add({ name: '残留' });
    assert.ok((await tree.nodes()).some(n => n.dir === path.join(chats, '残留 2')), '磁盘上有同名目录就往后编号');
  } finally { await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
});

test('定时遇上夏令时：春天拨快跳过的那一小时里的任务跑在跳过以后，不整天跳过；秋天拨回重来的那一小时不跑两遍', () => {
  const was = process.env.TZ; process.env.TZ = 'America/Los_Angeles';
  try {
    const at = s => new Date(s).getTime(), wall = t => { const d = new Date(t); return `${d.getMonth() + 1}/${d.getDate()} ${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`; };
    // 2026 年 3 月 8 日 2:00 拨到 3:00
    assert.equal(wall(nextAfter('30 2 * * *', at('2026-03-07T12:00:00-08:00'))), '3/8 3:30', '跳过的 2:30 跑在 3:30');
    assert.equal(wall(nextAfter('30 2 * * *', at('2026-03-08T03:30:00-07:00'))), '3/9 2:30', '第二天照常');
    // 2026 年 11 月 1 日 2:00 拨回 1:00：1:30 只跑一次
    const first = nextAfter('30 1 * * *', at('2026-10-31T12:00:00-07:00'));
    assert.equal(wall(first), '11/1 1:30');
    assert.equal(wall(nextAfter('30 1 * * *', first)), '11/2 1:30', '重来的 1:30 不再跑');
    const hourly = [at('2026-11-01T00:30:00-07:00')]; for (let i = 0; i < 3; i++) hourly.push(nextAfter('0 * * * *', hourly.at(-1)));
    assert.deepEqual(hourly.slice(1).map(wall), ['11/1 1:00', '11/1 2:00', '11/1 3:00']);
  } finally { if (was == null) delete process.env.TZ; else process.env.TZ = was; }
});

test('一段对话里两页同名（chat.json 加了一页跟已有的同名）：编号不重样，两页都开得到', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-tabdup-')), self = path.join(top, 'self');
  await mkdir(path.join(self, 'r', '.catbox'), { recursive: true });
  await writeFile(path.join(self, 'r', '.catbox', 'chat.json'), JSON.stringify({ id: 'r', name: '报告', tabs: [{ name: '报告', file: 'a.html' }, { name: '报告', file: 'b.html' }, { id: '报告', name: '又一页', file: 'c.html' }] }));
  const tree = createTree({ home: path.join(top, 'home'), self: { id: 'catbox', dir: self, name: '平台' }, trash: path.join(top, 'trash') });
  try {
    const n = (await tree.nodes()).find(x => x.id === 'catbox.r');
    assert.deepEqual(n.tabs.map(t => [t.id, t.url.split('/').pop()]), [['报告', 'a.html'], ['报告-2', 'b.html'], ['报告-3', 'c.html']]);
  } finally { await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
});

test('试用版和测试另起的一套不起模板服务：端口跟正在用的那份是同一个，起了正式版会连上测试数据', async () => {
  const { tree, home, life } = await world();
  const port = await new Promise(r => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
  const m = JSON.parse(await readFile(path.join(life, 'catbox.json'), 'utf8'));
  m.services = [{ name: '小站', command: `exec node -e "require('http').createServer().listen(${port}, '127.0.0.1')"`, port }];
  await writeFile(path.join(life, 'catbox.json'), JSON.stringify(m));
  const procs = createProcs({ home, tree, shell: shellArgv({ login: false }), busy: async () => new Set(['life']), canStart: false });
  try {
    const r = await procs.wake({ port, wait: 1500 });
    assert.deepEqual([r.up, r.woke], [false, false], '打开页不叫醒');
    await procs.wakeFor('life'); await procs.tick();
    await assert.rejects(procs.start('life', '小站'), /试用版不起模板服务/);
    // 起进程是当场的：几条路都走完了还没有进程，就是没起
    assert.deepEqual([(await procs.list('life'))[0].running, (await procs.list('life'))[0].up], [false, false], '哪条路都没起');
  } finally { await procs.stop('life', '小站').catch(() => {}); }
  // 主服务按 CATBOX_STAGING 关掉（CATBOX_PROCS=1 才开）
  const was = process.env.CATBOX_STAGING; process.env.CATBOX_STAGING = '1';
  const box = createCatbox({ home: await mkdtemp(path.join(tmpdir(), 'catbox-procsafe-')), selfDir: here.replace(/\/test$/, ''), agentOptions: { models: async () => ({}) } });
  try {
    let got = null;
    await box.procs.handle({ req: { method: 'POST' }, url: new URL('http://x/api/procs/start'), send: (status, j) => { got = { status, ...j }; }, body: async () => ({ owner: 'life', name: '小站' }) });
    assert.equal(got?.status, 400);
    assert.match(got.error, /试用版不起模板服务/);
  } finally { if (was == null) delete process.env.CATBOX_STAGING; else process.env.CATBOX_STAGING = was; await box.server.close(); }
});

test('主服务：只认本机地址，改东西要带本机标记，树和页面拿得到', async () => {
  const { home, self, tree } = await world();
  await writeFile(path.join(self, 'AGENTS.md'), '');
  const box = createCatbox({ home, selfDir: here.replace(/\/test$/, ''), agentOptions: { models: async () => ({}), has: () => true } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${box.server.address().port}`;
  try {
    const j = await (await fetch(`${base}/api/tree`)).json();
    assert.ok(j.nodes[0].id === 'catbox' && j.nodes.some(n => n.id === 'life'));
    assert.equal((await fetch(`${base}/`)).status, 200);
    assert.equal((await fetch(`${base}/api/tree/add`, { method: 'POST', body: '{}' })).status, 403);
    const add = await fetch(`${base}/api/tree/add`, { method: 'POST', headers: { 'X-Catbox': '1', 'Content-Type': 'application/json' }, body: JSON.stringify({ parent: 'life', name: '新的', id: 'fresh' }) });
    assert.deepEqual(await add.json(), { id: 'life.fresh' });
    assert.ok(await tree.find('life.fresh'));
    const where = await (await fetch(`${base}/api/chat/resolve?id=life.fresh`)).json();
    assert.equal(where.spec.agent, 'antigravity', '全新安装没有可沿用的对话：用第一个可用且已登录的');
    assert.equal((await fetch(`${base}/raw/life/catbox.json`)).status, 200);
    assert.equal((await fetch(`${base}/raw/life/..%2F..%2Fhome%2Froots.json`)).status, 404);
  } finally { await new Promise(r => box.server.close(r)); }
});

test('主服务关了把用量库也关上（Windows 上开着的库文件删不掉、挪不动）', async () => {
  const { home } = await world();
  const box = createCatbox({ home, selfDir: here.replace(/\/test$/, ''), agentOptions: { models: async () => ({}), has: () => true } });
  let closed = 0;
  const real = box.tokens.close;
  box.tokens.close = () => { closed++; return real(); };
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  await new Promise(r => box.server.close(r));
  assert.equal(closed, 1);
});

test('平台层不引外面的代码', async () => {
  const dir = path.join(here, '..', 'lib'), files = [];
  const walk = async d => { for (const e of await readdir(d, { withFileTypes: true })) { const f = path.join(d, e.name); if (e.isDirectory()) await walk(f); else if (/\.(mjs|js)$/.test(e.name)) files.push(f); } };
  await walk(dir);
  const out = [];
  for (const f of files) for (const [, spec] of (await readFile(f, 'utf8')).matchAll(/(?:from|import\()\s*['"]([^'"]+)['"]/g)) {
    if (spec.startsWith('node:')) continue;
    if (!spec.startsWith('.') || !path.resolve(path.dirname(f), spec).startsWith(dir + path.sep)) out.push(`${path.relative(dir, f)} → ${spec}`);
  }
  assert.deepEqual(out, []);
});

test('皮肤：浅色深色两种，存了就出样式，乱填的不认，没存就是空的', async () => {
  const { themeCss } = await import('../core/theme.mjs');
  for (const t of [null, { mode: 'red;}x' }]) assert.doesNotMatch(themeCss(t), /--paper|color-scheme|red/);
  const css = themeCss({ mode: 'dark' });
  assert.match(css, /color-scheme: dark/);
  const paper = x => /--paper: (#[0-9a-f]{6})/.exec(x)[1];
  assert.notEqual(paper(css), paper(themeCss({ mode: 'light' })), '深色的底色跟浅色的不是一个');
});

test('存储页：Agent 命令行算整个安装，不算启动脚本', async () => {
  const { installRoot } = await import('../core/inventory.mjs');
  assert.equal(installRoot('/opt/homebrew/lib/node_modules/@openai/codex/bin/codex.js'), '/opt/homebrew/lib/node_modules/@openai/codex');
  assert.equal(installRoot('/usr/local/lib/node_modules/foo/bin/foo.js'), '/usr/local/lib/node_modules/foo');
  assert.equal(installRoot('/opt/homebrew/Caskroom/antigravity-cli/1.5.11,6132547114106880/.homebrew-command-wrappers/agy'), '/opt/homebrew/Caskroom/antigravity-cli/1.5.11,6132547114106880');
  assert.equal(installRoot('/opt/homebrew/Cellar/gh/2.60.0/bin/gh'), '/opt/homebrew/Cellar/gh/2.60.0');
  assert.equal(installRoot('C:\\Users\\a\\AppData\\Roaming\\npm\\node_modules\\@openai\\codex\\bin\\codex.js'), 'C:\\Users\\a\\AppData\\Roaming\\npm\\node_modules\\@openai\\codex', 'Windows 路径也认得');
  assert.equal(installRoot('/Users/me/.local/bin/claude'), '/Users/me/.local/bin/claude');
});

test('存储页：模型写上是干什么的', async () => {
  const { kindOf, kindByName } = await import('../core/inventory.mjs');
  assert.equal(kindOf({ pipeline_tag: 'text-generation' }), '对话大模型');
  assert.equal(kindOf({ pipeline_tag: 'image-to-3d' }), '图片生成 3D 模型');
  assert.equal(kindOf({ pipeline_tag: 'text-to-speech', tags: ['singing-voice-synthesis'] }), '歌声合成');
  assert.equal(kindOf({}, 'Soul-AILab/SoulX-Singer-Preprocess'), '歌声合成的预处理');
  assert.equal(kindByName('ACE-Step/Ace-Step1.5'), '生成音乐');
  assert.equal(kindByName('someone/whatever'), '');
});

test('存储：按项目查时平台看全部、最上层看自己、子项目看自己目录里的', async () => {
  const { createInventory } = await import('../core/inventory.mjs');
  const { tree, home, life } = await world();
  const note = path.join(life, 'trip/海边/plan.txt'), big = path.join(life, 'kid/hw.txt');
  await writeFile(note, 'hello world');
  await writeFile(big, 'abc');
  const invFile = path.join(home, 'inventory.json');
  await writeFile(invFile, JSON.stringify({
    at: Date.now(),
    disk: { total: 1000, free: 400 },
    sections: [
      { id: 'catbox', owner: '平台', size: 100, groups: [{ name: '平台', size: 100, items: [{ name: '数据', path: home, size: 100 }] }] },
      { id: 'life', owner: '生活', size: 50, groups: [{ name: '缓存', size: 50, items: [{ name: '行程缓存', path: note, size: 50, cache: true }] }] },
    ],
  }));
  const inv = createInventory({ home, tree });
  assert.deepEqual((await inv.get()).sections.map(s => s.owner), ['平台', '生活']);
  assert.deepEqual((await inv.get('catbox')).sections.map(s => s.owner), ['平台', '生活']);
  assert.deepEqual((await inv.get('life')).sections.map(s => s.owner), ['生活']);
  const seaside = await inv.get('life.seaside');
  assert.equal(seaside.sections.length, 1);
  assert.equal(seaside.sections[0].owner, '海边周末');
  assert.ok(seaside.sections[0].groups.some(g => g.name === '缓存' && g.items[0].path === note));
  const kid = await inv.get('life.kid');
  assert.equal(kid.sections.length, 1);
  assert.equal(kid.sections[0].groups[0].name, '文件');
  assert.ok(kid.sections[0].groups[0].items.some(i => i.name === 'hw.txt'));
});

test('存储：数完以后归档、改名了的对话，不再列没了的那一段和条目', async () => {
  const { createInventory } = await import('../core/inventory.mjs');
  const { tree, home, life } = await world();
  const gone = path.join(life, 'trip/gone.bin'), kept = path.join(life, 'kept.bin');
  await writeFile(kept, 'x');
  await writeFile(path.join(home, 'inventory.json'), JSON.stringify({ at: Date.now(), disk: { total: 1000, free: 400 }, sections: [
    { id: 'life', owner: 'Old name', size: 90, groups: [{ name: '缓存', size: 60, items: [{ name: 'a', path: gone, size: 50, cache: true }, { name: 'b', path: kept, size: 10 }] }] },
    { id: 'archived', owner: 'Archived', size: 30, groups: [{ name: '缓存', size: 30, items: [{ name: 'c', path: kept, size: 30 }] }] },
  ] }));
  const { sections } = await createInventory({ home, tree }).get();
  assert.deepEqual(sections.map(s => [s.owner, s.size, s.groups[0].size, s.groups[0].items.map(i => i.name)]), [['生活', 40, 10, ['b']]]);
});

test('存储：Agent 命令行是 npm 启动小脚本（Windows 的 .cmd、sh 包装）时算它启动的那个包', async () => {
  const { shimTarget } = await import('../core/inventory.mjs');
  const bin = await mkdtemp(path.join(tmpdir(), 'catbox-shim-'));
  try {
    await mkdir(path.join(bin, 'node_modules/@acme/agent-cli'), { recursive: true });
    await mkdir(path.join(bin, 'node_modules/plain-cli'), { recursive: true });
    await writeFile(path.join(bin, 'agent.cmd'), '@ECHO off\r\n"%_prog%"  "%dp0%\\node_modules\\@acme\\agent-cli\\bin\\run.js" %*\r\n');
    await writeFile(path.join(bin, 'plain'), '#!/bin/sh\nexec node  "$basedir/node_modules/plain-cli/bin/run.js" "$@"\n');
    await writeFile(path.join(bin, 'other'), '#!/bin/sh\necho hi\n');
    assert.equal(await shimTarget(path.join(bin, 'agent.cmd')), path.join(bin, 'node_modules', '@acme', 'agent-cli'));
    assert.equal(await shimTarget(path.join(bin, 'plain')), path.join(bin, 'node_modules', 'plain-cli'));
    assert.equal(await shimTarget(path.join(bin, 'other')), path.join(bin, 'other'), '不是 npm 小脚本的照旧');
    assert.equal(await shimTarget(path.join(bin, 'nope')), path.join(bin, 'nope'));
  } finally { await rm(bin, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
});

test('存储：命令跑不起来（Windows 上直接跑 .cmd 会当场抛 EINVAL）当没输出，整次扫描不跟着失败', async () => {
  const { runQuiet } = await import('../core/inventory.mjs');
  assert.equal(await runQuiet('/no/such/command-' + Date.now(), ['--version']), '');
  assert.equal(await runQuiet('node', ['--version'], { cwd: '\u0000bad' }), '', '参数不合法当场抛错也接住');
});

test('存储：已定位的 Windows 批处理用原路径查版本，失败时不启动 Git Bash 的同名脚本', async () => {
  const { agentVersion } = await import('../core/inventory.mjs');
  const bin = 'C:/Tools/npm/example-agent.cmd';
  const calls = [];
  const run = async (...args) => { calls.push(args); return ''; };
  assert.equal(await agentVersion('example-agent', bin, run), '');
  assert.deepEqual(calls, [[bin, ['--version'], { timeout: 8000 }]]);
});

test('存储：路径归属认 Windows 的反斜杠', async () => {
  const { inside } = await import('../core/inventory.mjs');
  assert.equal(inside('C:\\Users\\a\\CatBox\\tools\\x', 'C:\\Users\\a\\CatBox\\tools'), true);
  assert.equal(inside('/a/b/c', '/a/b'), true);
  assert.equal(inside('/a/bc', '/a/b'), false);
});

test('存储：总数只算 CatBox 装的和自己的数据，别处装的另列，一条不少', async () => {
  const { createInventory } = await import('../core/inventory.mjs');
  const { tree, home, life, top: made } = await world();
  const top = await realpath(made), toolsDir = path.join(top, 'tools');
  const at = async p => { await mkdir(path.dirname(p), { recursive: true }); await writeFile(p, 'x'); return p; };
  const item = async (name, p, size) => ({ name, path: await at(p), size });
  const group = (name, ...items) => ({ name, items, size: items.reduce((t, i) => t + i.size, 0) });
  const groups = [
    group('Agent 命令行', await item('agent', path.join(top, 'sys/agent'), 100)),
    group('命令行工具（Homebrew）', await item('mine-brew', path.join(top, 'sys/mine-brew'), 7), await item('their-brew', path.join(top, 'sys/their-brew'), 200)),
    group('模型', await item('shared', path.join(toolsDir, 'm/w'), 5), await item('cached', path.join(top, 'sys/hf'), 300)),
    group('缓存', await item('npm 缓存', path.join(top, 'sys/npm'), 400)),
    group('平台', await item('平台的数据', path.join(home, 'data'), 3)),
  ];
  const size = groups.reduce((t, g) => t + g.size, 0);
  const lifeGroups = [group('缓存', await item('mine', path.join(life, 'cache.bin'), 11))];
  await writeFile(path.join(home, 'tools-installed.json'), JSON.stringify({ x: { run: 'brew install mine-brew' }, y: { run: 'brew install --cask some-app' } }));
  await writeFile(path.join(home, 'inventory.json'), JSON.stringify({ at: Date.now(), disk: { total: 10000, free: 400 }, sections: [{ id: 'catbox', owner: '猫窝', size, groups }, { id: 'life', owner: '生活', size: 11, groups: lifeGroups }] }));
  const res = await createInventory({ home, tree, toolsDir }).get('catbox');
  assert.deepEqual(res.sections.map(s => [s.owner, s.size]), [['平台', 15], ['生活', 11]], '合计只剩自己的');
  assert.deepEqual(res.sections[0].groups.map(g => [g.name, g.size, g.items.map(i => i.name)]), [['命令行工具（Homebrew）', 7, ['mine-brew']], ['模型', 5, ['shared']], ['平台', 3, ['平台的数据']]]);
  assert.deepEqual(res.others.map(g => [g.name, g.size, g.items.map(i => i.name)]), [['Agent 命令行', 100, ['agent']], ['命令行工具（Homebrew）', 200, ['their-brew']], ['模型', 300, ['cached']], ['缓存', 400, ['npm 缓存']]]);
  assert.equal((await createInventory({ home, tree, toolsDir }).get('life')).others, undefined, '别的对话自己的清单没有「其他」那一段');
  // tools/ 整个挪走、原位留软链：按解开后的路径记的条目照样算自己的
  const linked = path.join(top, 'tools-link');
  await linkDir(toolsDir, linked);
  assert.deepEqual((await createInventory({ home, tree, toolsDir: linked }).get('catbox')).sections[0].groups.map(g => g.name), ['命令行工具（Homebrew）', '模型', '平台']);
});

test('临时文件清理：运行目录里超过期限的 uploads 和 handoffs 自动清掉，新的保留', async () => {
  const { cleanTemp } = await import('../server.mjs');
  const { utimes } = await import('node:fs/promises');
  const home = await mkdtemp(path.join(tmpdir(), 'catbox-tmp-'));
  const upOld = path.join(home, 'uploads/catbox/old.png'), upNew = path.join(home, 'uploads/catbox/new.png');
  const hoOld = path.join(home, 'handoffs/life/old.md');
  await mkdir(path.dirname(upOld), { recursive: true });
  await mkdir(path.dirname(hoOld), { recursive: true });
  // 无头浏览器的输出、临时进程的旧日志也清；别的日志不碰
  const brOld = path.join(home, 'browser-output/page-1.yml'), runOld = path.join(home, 'logs/run-rabc123.log'), mainLog = path.join(home, 'logs/main.log');
  await mkdir(path.dirname(brOld), { recursive: true }); await mkdir(path.dirname(runOld), { recursive: true });
  await writeFile(upOld, 'x'); await writeFile(upNew, 'y'); await writeFile(hoOld, 'z');
  await writeFile(brOld, 'b'); await writeFile(runOld, 'r'); await writeFile(mainLog, 'm');
  const now = Date.now(), fourDaysAgo = new Date(now - 4 * 86400e3);
  for (const f of [upOld, hoOld, brOld, runOld, mainLog]) await utimes(f, fourDaysAgo, fourDaysAgo);
  const removed = await cleanTemp(home, { maxAgeMs: 3 * 86400e3, now: () => now });
  assert.equal(removed, 4);
  assert.deepEqual(await readdir(path.join(home, 'logs')), ['main.log']);
  assert.deepEqual(await readdir(path.join(home, 'browser-output')), []);
  assert.deepEqual(await readdir(path.join(home, 'uploads/catbox')), ['new.png']);
  assert.deepEqual(await readdir(path.join(home, 'handoffs')), [], '空子目录一并清掉');
});

test('对话服务：支持上传任意文件（PDF/文档保留原名）与语音转文字接口', async () => {
  const { createTerm } = await import('../lib/term/service.mjs');
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-term-')), run = path.join(top, 'run'), up = path.join(top, 'uploads');
  let heard = 0;
  const fakeDriver = (_o, emit) => ({ history: async () => [], start: async () => emit({ type: 'ready' }), send() {}, interrupt() {}, close() {} });
  const svc = await createTerm({
    port: 0, runtimeDir: run,
    resolve: async id => ({ cwd: top, spec: { agent: 'claude', command: 'echo hi' } }),
    uploadDir: (_cwd, id) => path.join(up, id),
    transcribe: async bytes => { heard = bytes.length; return '语音测试通过'; },
    drivers: { claude: fakeDriver },
  });
  try {
    const auth = { Authorization: `Bearer ${svc.token}` };
    // 先起一个假会话让 /api/file 可用
    await fetch(`http://127.0.0.1:${svc.port}/api/open?id=catbox`, { method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' }, body: JSON.stringify({ page: 'chat' }) });
    const r1 = await fetch(`http://127.0.0.1:${svc.port}/api/file?id=catbox`, {
      method: 'POST',
      headers: { ...auth, 'Content-Type': 'application/pdf', 'X-File-Name': encodeURIComponent('合同.pdf') },
      body: Buffer.from('%PDF-1.4 test'),
    });
    const j1 = await r1.json();
    assert.equal(r1.status, 200);
    assert.equal(j1.kind, 'pdf');
    assert.match(j1.file, /合同\.pdf$/);
    const r2 = await fetch(`http://127.0.0.1:${svc.port}/api/file?id=catbox`, {
      method: 'POST',
      headers: { ...auth, 'Content-Type': 'text/markdown', 'X-File-Name': encodeURIComponent('notes.md') },
      body: Buffer.from('# hi'),
    });
    const j2 = await r2.json();
    assert.equal(r2.status, 200);
    assert.equal(j2.kind, 'file');
    assert.match(j2.file, /notes\.md$/);
    // 名字很长的中文文件（下载的文档常这样）：存盘名不能超过 255 字节，照样收下、扩展名还在
    const longName = '关于'.repeat(60) + '的通知（最终版）.docx';
    const rLong = await fetch(`http://127.0.0.1:${svc.port}/api/file?id=catbox`, { method: 'POST', headers: { ...auth, 'Content-Type': 'application/octet-stream', 'X-File-Name': encodeURIComponent(longName) }, body: Buffer.from('x') });
    const jLong = await rLong.json();
    assert.equal(rLong.status, 200, JSON.stringify(jLong));
    assert.ok(Buffer.byteLength(path.basename(jLong.file)) <= 255 && jLong.file.endsWith('.docx'), jLong.file);
    assert.equal(jLong.name, longName);
    // iPhone 的 HEIC 照片：Mac 上转一份 JPEG 当图交出去（Agent 看图不认 HEIC）
    if (process.platform === 'darwin') {
      const { execFileSync } = await import('node:child_process');
      const png = fileURLToPath(new URL('../web/icons/icon-192.png', import.meta.url)), heic = path.join(tmpdir(), `catbox-heic-${process.pid}.heic`);
      execFileSync('/usr/bin/sips', ['-s', 'format', 'heic', png, '--out', heic], { stdio: 'ignore' });
      const rh = await fetch(`http://127.0.0.1:${svc.port}/api/file?id=catbox`, { method: 'POST', headers: { ...auth, 'Content-Type': 'image/heic', 'X-File-Name': encodeURIComponent('IMG_0001.HEIC') }, body: await readFile(heic) });
      const jh = await rh.json();
      await rm(heic, { force: true });
      assert.equal(jh.kind, 'image', JSON.stringify(jh));
      assert.match(jh.file, /IMG_0001\.jpg$/);
      assert.deepEqual([...(await readFile(jh.file)).subarray(0, 2)], [0xff, 0xd8], '转出来的是 JPEG');
    }
    // 手机拍的视频：几十 MB 照收（边收边写盘），原样存下
    const big = Buffer.alloc(40 << 20, 7);
    const rb = await fetch(`http://127.0.0.1:${svc.port}/api/file?id=catbox`, { method: 'POST', headers: { ...auth, 'Content-Type': 'video/mp4', 'X-File-Name': encodeURIComponent('clip.mp4') }, body: big });
    const jb = await rb.json();
    assert.equal(rb.status, 200, JSON.stringify(jb));
    assert.equal((await stat(jb.file)).size, big.length);
    // 说了超过上限的：回 413 带原因，不收
    const { UPLOAD_MAX } = await import('../lib/term/service.mjs');
    const tooBig = await new Promise(resolve => {
      const rq = http.request({ host: '127.0.0.1', port: svc.port, path: '/api/file?id=catbox', method: 'POST', headers: { ...auth, 'Content-Type': 'video/mp4', 'Content-Length': String(UPLOAD_MAX + 1) } }, res => {
        let b = ''; res.on('data', d => { b += d; });
        // 回完服务那头要把这条没传完的连接断掉，不然关服务时一直等它（Windows 上整个测试卡死）
        res.on('end', () => { const t = setTimeout(() => { rq.destroy(); resolve({ status: res.statusCode, body: b, closed: false }); }, 3000); rq.socket.once('close', () => { clearTimeout(t); resolve({ status: res.statusCode, body: b, closed: true }); }); });
      });
      rq.on('error', () => {});
      rq.write('x');
    });
    assert.equal(tooBig.status, 413);
    assert.equal(tooBig.closed, true, '回了 413 就断开没传完的连接');
    assert.match(JSON.parse(tooBig.body).error, /太大/);
    const r3 = await fetch(`http://127.0.0.1:${svc.port}/api/voice?id=catbox`, {
      method: 'POST',
      headers: { ...auth, 'Content-Type': 'audio/webm' },
      body: Buffer.alloc(512, 1),
    });
    const j3 = await r3.json();
    assert.equal(r3.status, 200);
    assert.equal(j3.text, '语音测试通过');
    assert.equal(heard, 512);
  } finally {
    await svc.close();
  }
});

test('开发数据：解析测试耗时，慢的排在前面', async () => {
  const { parseTestOutput } = await import('../core/dev.mjs');
  const parsed = parseTestOutput('✔ 快测试 (1.5ms)\n✔ 慢测试 (120.4ms)\nℹ pass 2\nℹ fail 0\nℹ duration_ms 130.2\n');
  assert.deepEqual([parsed.ok, parsed.pass, parsed.fail, parsed.durationMs, parsed.cases[0].name], [true, 2, 0, 130, '慢测试']);
});

test('定时：cron 和一次性的时间算得对', async () => {
  const { nextAfter, parseWhen } = await import('../core/schedules.mjs');
  const at = (y, mo, d, h, mi) => new Date(y, mo - 1, d, h, mi).getTime();
  assert.equal(nextAfter('30 5 * * *', at(2026, 12, 10, 6, 0)), at(2026, 12, 11, 5, 30));
  assert.equal(nextAfter('30 5 * * *', at(2026, 12, 10, 5, 0)), at(2026, 12, 10, 5, 30));
  assert.equal(nextAfter('0 */3 * * *', at(2026, 12, 10, 7, 10)), at(2026, 12, 10, 9, 0));
  assert.equal(nextAfter('*/10 * * * *', at(2026, 12, 10, 7, 10) + 30e3), at(2026, 12, 10, 7, 20));
  assert.equal(nextAfter('0 9 * * 1', at(2026, 12, 10, 12, 0)), at(2026, 12, 14, 9, 0), '周四往后的周一');
  assert.equal(nextAfter('0 0 1 1 *', at(2026, 12, 10, 12, 0)), at(2027, 1, 1, 0, 0));
  assert.equal(nextAfter('2026-12-13 11:50', at(2026, 12, 10, 12, 0)), at(2026, 12, 13, 11, 50));
  assert.equal(nextAfter('2026-12-13 11:50', at(2026, 12, 14, 0, 0)), 0, '一次性的过了就没有下次');
  for (const bad of ['', '5 * *', '61 * * * *', '* 24 * * *', 'a b c d e']) assert.equal(parseWhen(bad), null, bad);
});

test('定时：只看列表不算变了（页面收到「变了」会重新取列表，每次都说就死循环）', async () => {
  const { createSchedules } = await import('../core/schedules.mjs');
  const { tree, home } = await world();
  let changes = 0;
  const s = createSchedules({ home, tree, shell: shellArgv({ login: false }), onChange: () => { changes++; }, notify: () => {}, now: () => new Date(2026, 11, 10, 5, 0).getTime() });
  await s.save('life.seaside', { name: '查票', when: '30 5 * * *', command: 'true' });
  const before = changes;
  for (let i = 0; i < 5; i++) await s.list('catbox');
  assert.equal(changes, before, '光看列表不发「变了」');
});

test('定时：不存在的日子和时刻不收；新写的时间已经过了、永远到不了、截止日已过都说清；跑完的旧任务照样能开关', async () => {
  const { createSchedules } = await import('../core/schedules.mjs');
  const { tree, home } = await world();
  let clock = new Date(2026, 11, 10, 5, 0).getTime();
  const s = createSchedules({ home, tree, shell: shellArgv({ login: false }), notify: () => {}, now: () => clock });
  const save = (when, extra = {}) => s.save('life.seaside', { name: `试${when}`, when, prompt: '看看', ...extra });
  for (const bad of ['2026-13-01 09:00', '2026-02-30 09:00', '2026-12-18 25:00', '2026-12-18 09:60']) await assert.rejects(save(bad), /时间写得不对/, bad);
  await assert.rejects(save('2020-01-01 09:00'), /已经过了/);
  await assert.rejects(save('0 9 31 2 *'), /永远到不了/);
  await assert.rejects(save('0 9 * * *', { until: '2026-02-30' }), /截止日期写得不对/);
  await assert.rejects(save('0 9 * * *', { until: '2026-12-01' }), /截止日期已经过了/);
  const one = await save('2026-12-11 09:00');
  assert.ok((await s.list('life.seaside')).find(t => t.id === one.id).next, '明天的一次性任务照收');
  clock = new Date(2026, 11, 12, 5, 0).getTime();
  await s.toggle('life.seaside', one.id, true);
  assert.ok((await s.list('life.seaside')).find(t => t.id === one.id).off, '时间过了的旧任务照样能关');
});

test('定时：同时存几条、同时开关几条（手机电脑各点一下）不互相盖掉', async () => {
  const { createSchedules } = await import('../core/schedules.mjs');
  const { tree, home } = await world();
  const s = createSchedules({ home, tree, shell: shellArgv({ login: false }), notify: () => {}, now: () => new Date(2026, 11, 10, 5, 0).getTime() });
  const made = await Promise.all(Array.from({ length: 6 }, (_, i) => s.save('life.seaside', { name: `提醒${i}`, when: '0 9 * * *', prompt: '看看' })));
  assert.equal((await s.list('life.seaside')).length, 6, '六条都存下');
  await Promise.all(made.map(m => s.toggle('life.seaside', m.id, true)));
  assert.ok((await s.list('life.seaside')).every(t => t.off), '六条都关上');
  await Promise.all(made.slice(0, 3).map(m => s.remove('life.seaside', m.id)));
  assert.equal((await s.list('life.seaside')).length, 3, '同时删三条，剩三条');
});

test('定时：配过对的手机跟本机一样能写、改跑命令的任务', async () => {
  const { createSchedules } = await import('../core/schedules.mjs');
  const { tree, home } = await world();
  const s = createSchedules({ home, tree, shell: shellArgv({ login: false }), notify: () => {}, now: () => new Date(2026, 11, 10, 5, 0).getTime() });
  const call = async (task, remote) => { let code = 0; await s.handle({ req: { method: 'POST' }, url: new URL('http://x/api/schedules/save'), send: c => { code = c; }, body: async () => ({ owner: 'life.seaside', task }), remote }); return code; };
  assert.equal(await call({ name: '查票', when: '30 5 * * *', command: 'true' }, true), 200, '手机能新写命令');
  assert.equal(await call({ id: '查票', name: '查票', when: '0 6 * * *', command: 'echo hi' }, true), 200, '手机能改命令');
  assert.equal(await call({ name: '提醒', when: '0 7 * * *', prompt: '看看' }, true), 200);
  assert.equal((await s.list('life.seaside')).find(t => t.id === '查票').command, 'echo hi');
});

test('定时：任务存在项目里，平台看全部、子项目看自己的；到点跑、记下结果、要提醒的发通知', async () => {
  const { createSchedules } = await import('../core/schedules.mjs');
  const { tree, home, life } = await world();
  let clock = new Date(2026, 11, 10, 5, 0).getTime();
  const told = [];
  const woke = [];
  const s = createSchedules({ home, tree, shell: shellArgv({ login: false }), wake: async id => { woke.push(id); }, notify: (t, x) => told.push([t, x]), now: () => clock });
  await assert.rejects(s.save('life.seaside', { name: '查票', when: '明天' }), /时间写得不对/);
  await assert.rejects(s.save('life.seaside', { name: '查票', when: '30 5 * * *' }), /要么/);
  const gate = path.join(home, 'go');
  const cmd = `"${process.execPath}" -e "const fs=require('fs'),t=Date.now();(function w(){if(fs.existsSync(process.argv[1])||Date.now()-t>60000){console.log('⚠️ 滑冰只剩 2 场');console.log('细节');return;}setTimeout(w,20);})()" "${gate}"`;
  const { id } = await s.save('life.seaside', { name: '查票', when: '30 5 * * *', command: cmd });
  assert.equal(id, '查票');
  assert.ok(JSON.parse(await readFile(path.join(life, 'trip/海边/.catbox/schedules.json'), 'utf8')).some(t => t.id === '查票'), '写在项目自己的 .catbox 里');
  assert.deepEqual((await s.list('catbox')).map(t => t.owner), ['life.seaside']);
  assert.deepEqual((await s.list('life')).map(t => t.owner), ['life.seaside']);
  assert.deepEqual(await s.list('life.kid'), []);
  const done = () => until(async () => (await s.check()).length, '定时任务跑完');
  // 头一回看到只记下次；到点才跑
  assert.deepEqual(await s.tick(), []);
  assert.equal((await s.list('catbox'))[0].next, new Date(2026, 11, 10, 5, 30).getTime());
  clock = new Date(2026, 11, 10, 5, 31).getTime();
  assert.deepEqual(await s.tick(), [['life.seaside', '查票']]);
  assert.deepEqual(woke, ['life.seaside'], '开跑前先叫醒这个项目要的服务');
  assert.equal((await s.list('catbox'))[0].running, true);
  await writeFile(gate, '1');
  await done();
  const t = (await s.list('catbox'))[0];
  assert.equal(t.last.ok, true); assert.equal(t.last.summary, '⚠️ 滑冰只剩 2 场'); assert.equal(t.next, new Date(2026, 11, 11, 5, 30).getTime());
  assert.deepEqual(told, [['海边周末 · 查票', '滑冰只剩 2 场']]);
  assert.match((await s.log('life.seaside', '查票')).text, /细节/);
  // 出错的记成失败，不发通知；暂停的不跑；电脑关着错过太久的不补
  await s.save('life.seaside', { id: '查票', name: '查票', when: '30 5 * * *', command: 'echo 坏了 >&2; exit 3' });
  await s.start('life.seaside', '查票'); await done();
  assert.equal((await s.list('catbox'))[0].last.ok, false); assert.match((await s.list('catbox'))[0].last.summary, /^出错了：坏了$/);
  assert.equal(told.length, 1);
  await s.toggle('life.seaside', '查票', true);
  clock = new Date(2026, 11, 12, 6, 0).getTime();
  assert.deepEqual(await s.tick(), []); assert.equal((await s.list('catbox'))[0].next, 0);
  await s.toggle('life.seaside', '查票', false); await s.tick();
  clock = new Date(2026, 11, 13, 18, 0).getTime();
  assert.deepEqual(await s.tick(), [], '错过十二小时以上的不补');
  clock = new Date(2026, 11, 15, 6, 0).getTime();
  assert.deepEqual(await s.tick(), [['life.seaside', '查票']], '昨天的错过太久、今天的刚错过：补今天这次'); await done();
  await s.remove('life.seaside', '查票');
  assert.deepEqual(await s.list('catbox'), []);
});

test('定时：交给 Agent 的发进这个项目已有的对话，结果留在对话里，最后一条回答的第一行当结论', async () => {
  const { createSchedules } = await import('../core/schedules.mjs');
  const { tree, home, life } = await world();
  // 假对话服务：记下开了哪段、发了什么；对话里的条目和状态由测试摆
  const talk = { items: [], phase: 'idle', opened: [], busy: false };
  const reply = (status, j) => ({ ok: status < 300, status, json: async () => j });
  const chat = {
    ensure: async id => { talk.opened.push(id); return talk.busy ? { ok: false, busy: true } : { ok: true, kind: 'chat' }; },
    term: async (api, { body } = {}) => {
      if (api === 'agent/send') { talk.items.push({ k: 'me', text: body.text }); talk.phase = 'run'; return reply(200, {}); }
      if (api === 'agent/snapshot') return reply(200, { items: talk.items });
      if (api === 'sessions') return reply(200, { sessions: [{ id: 'life.seaside', phase: talk.phase }] });
      return reply(404, {});
    },
  };
  const told = [];
  let clock = new Date(2026, 11, 10, 5, 0).getTime();
  const s = createSchedules({ home, tree, chat, notify: (t, x) => told.push([t, x]), now: () => clock });
  // 以前写的 agent 不再存：用的是这段对话现在的那家
  await s.save('life.seaside', { name: '查票', when: '0 5 * * *', prompt: '查 12/27 的滑冰', agent: 'codex' });
  assert.equal(JSON.parse(await readFile(path.join(life, 'trip/海边/.catbox/schedules.json'), 'utf8'))[0].agent, undefined);
  assert.deepEqual(await s.start('life.seaside', '查票', { timer: true }), { started: true });
  assert.deepEqual(talk.opened, ['life.seaside']);
  const sent = talk.items[0].text;
  assert.match(sent, /^【定时任务「查票」12月10日 05:00】/); assert.match(sent, /不要问问题/); assert.match(sent, /⚠️/); assert.match(sent, /查 12\/27 的滑冰/);
  assert.deepEqual(await s.start('life.seaside', '查票'), { running: true }, '还在做的不再发一次');
  // 还在干：不算完
  talk.items.push({ k: 'ai', text: '我先去看看' });
  assert.deepEqual(await s.check(), []);
  // 停下来了：最后一条回答的第一行当结论，⚠️ 的发通知
  talk.items.push({ k: 'tools', text: '' }, { k: 'ai', text: '⚠️ 12/27 滑冰只剩 2 场\n细节……' });
  talk.phase = 'done';
  assert.equal((await s.check()).length, 1);
  let t = (await s.list('life.seaside'))[0];
  assert.equal(t.running, false); assert.equal(t.last.ok, true); assert.equal(t.last.summary, '⚠️ 12/27 滑冰只剩 2 场');
  assert.deepEqual(told, [['海边周末 · 查票', '12/27 滑冰只剩 2 场']]);
  // 认的是这一次发的那条后面的回答，前面那次的不算
  clock += 3600e3; await s.start('life.seaside', '查票');
  talk.phase = 'done'; clock += 120e3;
  await s.check();
  assert.equal((await s.list('life.seaside'))[0].last.summary, '做完了，结果在对话里');
  // 手动点的、对话正开在 Claude 应用里：当场回原因记成失败，不另发通知、不另开会话
  talk.busy = true; clock += 3600e3;
  assert.match((await s.start('life.seaside', '查票')).failed, /Claude 应用/);
  t = (await s.list('life.seaside'))[0];
  assert.equal(t.last.ok, false); assert.equal(told.length, 1);
});

test('归档：子项目归档后能原样恢复（清单位置、目录、对话记录都回来）；从本地删和过期都留一条只在备份里有的记录', async () => {
  const { createRecycle } = await import('../core/recycle.mjs');
  const { tree, home, life } = await world();
  await writeFile(path.join(life, 'trip/海边/行程.md'), '第一天');
  const book = { 'life.seaside': { agent: 'claude', native: { claude: 'sess-1' } }, 'life.kid': { agent: 'codex' } };
  const talks = { all: async () => ({ ...book }), forget: async ids => { for (const id of ids) delete book[id]; }, putBack: async recs => { for (const [k, v] of Object.entries(recs)) book[k] ||= v; } };
  let clock = Date.now();
  const bin = createRecycle({ home, tree, talks, now: () => clock, log: () => {} });

  const r = await bin.put('life.seaside');
  assert.equal(await tree.find('life.seaside'), null);
  assert.equal(book['life.seaside'], undefined, '对话记录拿走');
  assert.ok(r.trashed.startsWith(path.join(home, 'archived')), '目录进的是平台自己的归档');
  const [it] = await bin.items();
  assert.equal(it.name, '海边周末'); assert.equal(it.until - it.at, 30 * 86400e3);

  await bin.restore(it.tid);
  const back = await tree.find('life.seaside');
  assert.equal(back?.name, '海边周末');
  assert.equal(await readFile(path.join(life, 'trip/海边/行程.md'), 'utf8'), '第一天');
  assert.deepEqual(JSON.parse(await readFile(path.join(life, 'catbox.json'), 'utf8')).children.map(c => c.id), ['kid', 'mail', 'seaside'], '插回原来的位置');
  assert.equal(book['life.seaside'].native.claude, 'sess-1', '接得上原来那段对话');
  assert.equal((await bin.items()).length, 0);

  // 中间的那条删了再恢复，回到中间
  const mail = await bin.put('life.mail');
  assert.ok(mail.ids.includes('life.mail.school'));
  await bin.restore((await bin.items())[0].tid);
  assert.deepEqual((await tree.nodes()).filter(n => n.parent === 'life').map(n => n.id), ['life.kid', 'life.mail', 'life.seaside']);

  // 最上面一层只摘不删，恢复就是放回去
  await bin.put('life');
  assert.equal(await tree.find('life'), null);
  await bin.restore((await bin.items())[0].tid);
  assert.ok(await tree.find('life.kid'));

  // 马上从本地删：目录没了，留一条「只在备份里有」的记录，不能恢复；再删一次才把记录拿掉
  await bin.put('life.kid');
  const kidTid = (await bin.items())[0].tid;
  await bin.purge(kidTid);
  const [kid] = await bin.items();
  assert.ok(kid.gone, '留着记录，标本地已删');
  assert.equal(kid.from, path.join(life, 'kid'), '记着原来在哪，好去备份里找');
  await assert.rejects(bin.restore(kidTid), /先从备份取回/);
  await bin.purge(kidTid);
  assert.equal((await bin.items()).length, 0);
  await assert.rejects(bin.restore(kidTid), /没有这一条/);
  // 30 天过期：从本地删掉，记录留着，之后不再重复处理
  await bin.put('life.seaside');
  clock += 31 * 86400e3;
  assert.equal(await bin.sweep(), 1);
  assert.equal(await bin.sweep(), 0);
  assert.deepEqual(await readdir(path.join(home, 'archived')), ['index.json']);
  const [old] = await bin.items();
  assert.equal(old.name, '海边周末'); assert.ok(old.gone);
});

test('归档：本地删了的能从备份取回再恢复到原处；记下的绝对路径过时了（归档目录搬过家）也照样恢复', async () => {
  const { createRecycle } = await import('../core/recycle.mjs');
  const { cp } = await import('node:fs/promises');
  const { tree, home, life } = await world();
  await writeFile(path.join(life, 'trip/海边/行程.md'), '第一天');
  const book = {};
  const talks = { all: async () => ({}), forget: async () => {}, putBack: async () => {} };
  const saved = path.join(home, '..', 'saved');
  const asked = [];
  const entered = Promise.withResolvers(), proceed = Promise.withResolvers();
  // 假的快照：取回时把先前存的一份拷到目标目录
  const pull = async (dest, cands, fallback) => {
    asked.push({ dest, cands, fallback });
    entered.resolve();
    await proceed.promise;
    await cp(saved, dest, { recursive: true });
    return { ok: true };
  };
  const bin = createRecycle({ home, tree, talks, pull, log: () => {} });
  const r = await bin.put('life.seaside');
  await cp(r.trashed, saved, { recursive: true });
  const tid = (await bin.items())[0].tid;
  await bin.purge(tid);
  let [it] = await bin.items();
  assert.ok(it.gone && it.canFetch, '本地删了的能取回');
  const fetching = bin.fetchBack(tid);
  await entered.promise;
  try {
    await assert.rejects(bin.purge(tid), /正在处理这条归档/);
    await assert.rejects(bin.restore(tid), /正在处理这条归档/);
  } finally {
    proceed.resolve();
    await fetching;
  }
  assert.equal(asked[0].dest, r.trashed, '取回到归档里原来的位置');
  assert.equal(asked[0].fallback.original, path.join(life, 'trip/海边'), '按原路径找时只取归档前的快照');
  assert.equal(asked[0].fallback.originalBefore, Number.parseInt(tid.split('-')[0], 36));
  [it] = await bin.items();
  assert.ok(!it.gone && !it.canFetch, '取回后跟刚归档的一样');
  await bin.restore(tid);
  assert.equal(await readFile(path.join(life, 'trip/海边/行程.md'), 'utf8'), '第一天');
  assert.equal((await tree.find('life.seaside'))?.name, '海边周末', '清单里那一条也放回去了');
  await assert.rejects(bin.fetchBack(tid), /没有这一条/);

  // 归档目录搬过家：index.json 里记的还是老位置，照样按编号找到
  const r2 = await bin.put('life.seaside');
  const idx = path.join(home, 'archived', 'index.json');
  const list = JSON.parse(await readFile(idx, 'utf8'));
  list[0].trashed = path.join('/nowhere/runtime/trash', list[0].tid, path.basename(r2.trashed));
  await writeFile(idx, JSON.stringify(list));
  await bin.restore(list[0].tid);
  assert.equal(await readFile(path.join(life, 'trip/海边/行程.md'), 'utf8'), '第一天');
  void book;
});

test('归档：本地删了再从备份取回、恢复，还用原来的 Agent、模型和强度；会话编号不留', async () => {
  const { createRecycle } = await import('../core/recycle.mjs');
  const { cp } = await import('node:fs/promises');
  const { tree, home } = await world();
  const own = { agent: 'claude', tunes: { claude: { model: 'haiku', effort: 'low' } }, image: 'codex' };
  const book = { 'life.seaside': { ...own, natives: { claude: 'sess-1' }, past: [{ at: 1, natives: { claude: 'sess-0' } }] } };
  const talks = { all: async () => ({ ...book }), forget: async ids => { for (const id of ids) delete book[id]; }, putBack: async recs => { for (const [k, v] of Object.entries(recs || {})) book[k] ||= v; } };
  const saved = path.join(home, '..', 'saved');
  const bin = createRecycle({ home, tree, talks, pull: async dest => { await cp(saved, dest, { recursive: true }); return { ok: true }; }, log: () => {} });
  const r = await bin.put('life.seaside');
  await cp(r.trashed, saved, { recursive: true });
  const { tid } = (await bin.items())[0];
  await bin.purge(tid);
  assert.doesNotMatch(await readFile(path.join(home, 'archived', 'index.json'), 'utf8'), /sess-/, '本地删了就不留会话编号');
  await bin.fetchBack(tid);
  await bin.restore(tid);
  assert.deepEqual(book['life.seaside'], own);
  // 无痕的彻底删，一条记录都不留
  book['life.kid'] = { ...own };
  const meta = path.join((await tree.find('life.kid')).dir, '.catbox', 'chat.json');
  await mkdir(path.dirname(meta), { recursive: true });
  await writeFile(meta, JSON.stringify({ ...JSON.parse(await readFile(meta, 'utf8').catch(() => '{}')), hidden: true }));
  assert.ok((await tree.find('life.kid')).hidden);
  await bin.put('life.kid');
  assert.equal(book['life.kid'], undefined);
  assert.deepEqual(await bin.items(), []);
});

test('归档：先归档下级再归档上级，先点恢复下级：说先恢复上级，下级留在归档里；上级恢复后下级照样能恢复', async () => {
  const { createRecycle } = await import('../core/recycle.mjs');
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-')), home = path.join(top, 'home'), box = path.join(top, 'box');
  await mkdir(home, { recursive: true }); await mkdir(path.join(box, '.catbox'), { recursive: true });
  await writeFile(path.join(box, '.catbox/chat.json'), JSON.stringify({ id: 'box', name: '箱子' }));
  await writeFile(path.join(home, 'roots.json'), JSON.stringify([{ id: 'box', dir: box }]));
  const tree = createTree({ home, self: { id: 'catbox', dir: path.join(top, 'self'), name: '平台' }, trash: path.join(top, 'trash') });
  const talks = { all: async () => ({}), forget: async () => {}, putBack: async () => {} };
  const bin = createRecycle({ home, tree, talks, log: () => {} });
  const up = await tree.add({ parent: 'box', name: '上级' });
  const kid = await tree.add({ parent: up, name: '下级' });
  await bin.put(kid); await bin.put(up);
  const tidOf = async id => (await bin.items()).find(i => i.id === id)?.tid;
  await assert.rejects(bin.restore(await tidOf(kid)), /上级.*先恢复/);
  assert.ok(await tidOf(kid), '下级还在归档里');
  await bin.restore(await tidOf(up));
  assert.ok(await tree.find(up), '上级恢复得了');
  await bin.restore(await tidOf(kid));
  assert.ok(await tree.find(kid), '下级接着恢复');
});

test('归档：只能有一份的模板（直播），归档后又新建了一个，再恢复旧的：说先把现在那个归档，不弄出两个', async () => {
  const { createRecycle } = await import('../core/recycle.mjs');
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-')), home = path.join(top, 'home'), box = path.join(top, 'box');
  await mkdir(home, { recursive: true }); await mkdir(path.join(box, '.catbox'), { recursive: true });
  await writeFile(path.join(box, '.catbox/chat.json'), JSON.stringify({ id: 'box', name: '箱子' }));
  await writeFile(path.join(home, 'roots.json'), JSON.stringify([{ id: 'box', dir: box }]));
  const skills = { templateManifest: async id => (id === 'live' ? { dir: path.join(top, 'tpl-live'), config: { name: '直播', limit: 1, tabs: [] } } : null) };
  const tree = createTree({ home, self: { id: 'catbox', dir: path.join(top, 'self'), name: '平台' }, skills, trash: path.join(top, 'trash') });
  const bin = createRecycle({ home, tree, talks: { all: async () => ({}), forget: async () => {}, putBack: async () => {} }, log: () => {} });
  const first = await tree.add({ parent: 'box', name: '直播间', template: 'live' });
  await bin.put(first);
  const second = await tree.add({ parent: 'box', name: '新直播间', template: 'live' });
  const tid = (await bin.items())[0].tid;
  await assert.rejects(bin.restore(tid), /最多只能有 1 个「直播」/);
  assert.equal((await bin.items()).length, 1, '旧的还在归档里');
  await bin.put(second);
  await bin.restore(tid);
  assert.ok(await tree.find(first), '现在那个归档了，旧的恢复得了');
});

test('定时出错的一句：Google 授权过期直接说怎么办，别的挑报错那行、不露堆栈', async () => {
  const { failLine } = await import('../core/schedules.mjs');
  assert.equal(failLine('x\nError: Google 授权失效了：invalid_grant\n    at foo (a.mjs:1:2)\nNode.js v26'), 'Google 授权过期了，去「设置 › 连接」重新授权');
  assert.equal(failLine('Traceback (most recent call last):\n  File "w.py", line 52, in _token\n    urllib.request.urlopen("http://127.0.0.1:4500/api/connections/token?id=google")\nurllib.error.HTTPError: HTTP Error 400: Bad Request'), 'Google 授权过期了，去「设置 › 连接」重新授权');
  assert.match(failLine('  File "w.py", line 52\n    urlopen("http://127.0.0.1:4500/api/connections/token?id=google")\nurllib.error.HTTPError: HTTP Error 503: Service Unavailable'), /HTTP Error 503/, '谷歌一时没回应不叫人重新授权');
  assert.equal(failLine('Traceback (most recent call last):\n  File "x.py", line 1\nKeyError: \'a\''), "KeyError: 'a'");
  assert.equal(failLine('rsync: 断了'), 'rsync: 断了');
});

test('猫窝下面的子项目：建在 projects/猫窝/ 下、从目录自动列出，不写进进库的 platform/catbox.json；猫窝照旧不能改名、删除', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-nest-')), self = path.join(top, 'platform'), home = path.join(top, 'runtime');
  await mkdir(self, { recursive: true }); await mkdir(home, { recursive: true });
  const manifest = { name: '猫窝', childrenIn: '../projects/猫窝' };
  await writeFile(path.join(self, 'catbox.json'), JSON.stringify(manifest));
  const tree = createTree({ home, self: { id: 'catbox', dir: self, name: '猫窝' }, trash: path.join(top, 'trash') });
  assert.deepEqual((await tree.nodes()).map(n => n.id), ['catbox'], '刚拿到的猫窝下面是空的');
  const id = await tree.add({ parent: 'catbox', name: '读书笔记' });
  assert.equal(id, 'catbox.读书笔记');
  const kid = await tree.find(id);
  assert.equal(kid.dir, path.join(top, 'projects', '猫窝', '读书笔记'));
  assert.equal(kid.parent, 'catbox');
  assert.deepEqual(JSON.parse(await readFile(path.join(self, 'catbox.json'), 'utf8')), manifest, '平台清单一个字不动');
  await assert.rejects(tree.rename('catbox', '别的'), /不能改名/);
  await assert.rejects(tree.remove('catbox'), /删不掉/);
});

test('归档：没设备份或靠整机备份的，本地删掉后不给「从备份取回」，也不说只在备份里有', async () => {
  const { createRecycle } = await import('../core/recycle.mjs');
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-')), home = path.join(top, 'home'), box = path.join(top, 'box');
  await mkdir(home, { recursive: true }); await mkdir(path.join(box, '.catbox'), { recursive: true });
  await writeFile(path.join(box, '.catbox/chat.json'), JSON.stringify({ id: 'box', name: '箱子' }));
  await writeFile(path.join(home, 'roots.json'), JSON.stringify([{ id: 'box', dir: box }]));
  const tree = createTree({ home, self: { id: 'catbox', dir: path.join(top, 'self'), name: '平台' }, trash: path.join(top, 'trash') });
  const talks = { all: async () => ({}), forget: async () => {}, putBack: async () => {} };
  let kind = 'none';
  const bin = createRecycle({ home, tree, talks, pull: async () => {}, backup: async () => kind, log: () => {} });
  const id = await tree.add({ parent: 'box', name: '删掉的' });
  const { tid } = await bin.put(id);
  await bin.purge(tid);
  for (const k of ['none', 'timemachine']) {
    kind = k;
    const [it] = await bin.items();
    assert.equal(it.canFetch, false);
    assert.equal(it.backup, k);
  }
  kind = 'drive';
  const [it] = await bin.items();
  assert.equal(it.canFetch, true);
  assert.equal(it.backup, undefined);
});

test('归档：从本地删之前查备份里有没有；没备份过的删了写明找不回来、不给取回；查过的不再查一遍；没查成不挡删', async () => {
  const { createRecycle } = await import('../core/recycle.mjs');
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-')), home = path.join(top, 'home'), box = path.join(top, 'box');
  await mkdir(home, { recursive: true }); await mkdir(path.join(box, '.catbox'), { recursive: true });
  await writeFile(path.join(box, '.catbox/chat.json'), JSON.stringify({ id: 'box', name: '箱子' }));
  await writeFile(path.join(home, 'roots.json'), JSON.stringify([{ id: 'box', dir: box }]));
  const tree = createTree({ home, self: { id: 'catbox', dir: path.join(top, 'self'), name: '平台' }, trash: path.join(top, 'trash') });
  const talks = { all: async () => ({}), forget: async () => {}, putBack: async () => {} };
  let found, asked = [], kind = 'folder';
  const bin = createRecycle({ home, tree, talks, pull: async () => {}, backup: async () => kind, log: () => {}, saved: async (...a) => { asked.push(a); if (found instanceof Error) throw found; return found; } });
  const look = async tid => { let got; await bin.handle({ req: { method: 'POST' }, url: new URL('http://x/api/trash/check'), send: (code, j) => { got = { code, ...j }; }, body: async () => ({ tid }) }); return got; };
  const at = '2026-06-01T01:00:00.000Z';
  for (const [name, answer, state, canFetch] of [['全的', { at, whole: true }, 'full', true], ['旧的', { at, whole: false }, 'old', true], ['没有', { at: null, whole: false }, 'none', false], ['查不成', new Error('断网'), 'unknown', true]]) {
    found = answer; asked = [];
    const { tid } = await bin.put(await tree.add({ parent: 'box', name })), got = await look(tid);
    assert.equal(got.state, state); if (state === 'old') assert.equal(got.at, Date.parse(at));
    assert.equal((await bin.items()).find(x => x.tid === tid).gone, 0, '只查，没删');
    assert.ok(asked[0][2].uid, '带上编号，原来的位置上同名的另一段不算');
    await bin.purge(tid);
    assert.equal(asked.length, 1, '刚查过的不再查');
    const it = (await bin.items()).find(x => x.tid === tid);
    assert.ok(it.gone); assert.equal(it.saved, state); assert.equal(it.canFetch, canFetch);
  }
  // 直接删的（旧页面、过期清理）自己查一次
  found = { at: null }; const { tid } = await bin.put(await tree.add({ parent: 'box', name: '直接删' }));
  await bin.purge(tid); assert.equal((await bin.items()).find(x => x.tid === tid).saved, 'none');
  kind = 'none'; const last = await bin.put(await tree.add({ parent: 'box', name: '没设' })); asked = [];
  assert.equal((await look(last.tid)).state, 'unset'); assert.equal(asked.length, 0);
});

test('归档：主服务按备份设置告诉归档页能不能取回（没设备份的不给取回）', async t => {
  const home = await mkdtemp(path.join(tmpdir(), 'catbox-trashapi-'));
  await writeFile(path.join(home, 'backup.json'), JSON.stringify({ kind: 'none' }));
  await mkdir(path.join(home, 'archived'), { recursive: true });
  await writeFile(path.join(home, 'archived', 'index.json'), JSON.stringify([{ tid: 'a-1', id: 'gone', name: '删掉的', at: Date.now(), gone: Date.now(), trashed: path.join(home, 'x'), from: '' }]));
  const box = createCatbox({ home, selfDir: here.replace(/\/test$/, ''), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  t.after(() => new Promise(r => box.server.close(r)));
  const j = await (await fetch(`http://127.0.0.1:${box.server.address().port}/api/trash`)).json();
  assert.equal(j.items[0].canFetch, false);
  assert.equal(j.items[0].backup, 'none');
});
