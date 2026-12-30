// 别人做的模板和技能：贴 GitHub 链接装、更新、移除。GitHub 用本机仓库代替（insteadOf），不联网
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createAddons, parseRepo } from '../core/addons.mjs';

for (const k of Object.keys(process.env)) if (/^GIT_(DIR|WORK_TREE|INDEX_FILE|PREFIX)$/.test(k)) delete process.env[k];
const g = (dir, ...a) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const put = async (dir, files) => { for (const [n, t] of Object.entries(files)) { await mkdir(path.dirname(path.join(dir, n)), { recursive: true }); await writeFile(path.join(dir, n), t); } };
const push = async (dir, files, msg = 'x') => { await put(dir, files); g(dir, 'add', '-A'); g(dir, 'commit', '-qm', msg); };
const tpl = (name, more = {}) => JSON.stringify({ name, en: { name: `${name} en` }, ...more });

async function world(t) {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-addons-')), hub = path.join(top, 'hub'), root = path.join(top, 'CatBox'), env = process.env.GIT_CONFIG_GLOBAL;
  await mkdir(hub); await mkdir(root); g(root, 'init', '-q', '-b', 'main');
  await writeFile(path.join(top, 'gitconfig'), `[url "${hub.replaceAll('\\', '/')}/"]\n\tinsteadOf = https://github.com/\n[core]\n\tautocrlf = false\n`);
  process.env.GIT_CONFIG_GLOBAL = path.join(top, 'gitconfig');
  t.after(async () => { if (env === undefined) delete process.env.GIT_CONFIG_GLOBAL; else process.env.GIT_CONFIG_GLOBAL = env; await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
  const repo = async (slug, files) => { const dir = path.join(hub, `${slug}.git`); await mkdir(dir, { recursive: true }); g(dir, 'init', '-q', '-b', 'main'); await push(dir, files); return dir; };
  const seen = { chats: [], restarted: [], changes: [], synced: 0 }, templatesDir = path.join(root, 'templates'), skillsDir = path.join(root, 'skills');
  const make = () => createAddons({ templatesDir, skillsDir, root, file: path.join(top, 'addons.json'), trash: path.join(top, 'trash'), nodes: async () => seen.chats, restart: async id => { seen.restarted.push(id); }, syncSkills: async () => { seen.synced++; }, onChange: w => seen.changes.push(w),
    removeSkill: async id => { await rm(path.join(skillsDir, id), { recursive: true, force: true, maxRetries: 5 }); } });
  const box = make(), go = async (what, x) => (await box[what](x)).done, items = async () => (await box.view()).items.map(i => [i.kind, i.id, i.name, i.slug, i.available]);
  return { top, root, hub, repo, box, go, items, seen, templatesDir, skillsDir };
}

test('认得出的仓库写法；带子目录的、别的网站、想混进参数和路径的都不认', () => {
  for (const s of ['https://github.com/some-one/cat.toys', 'http://www.github.com/some-one/cat.toys/', 'github.com/some-one/cat.toys.git', 'git@github.com:some-one/cat.toys.git', 'some-one/cat.toys', ' https://github.com/some-one/cat.toys?tab=readme#x ']) assert.equal(parseRepo(s), 'some-one/cat.toys', s);
  for (const s of ['', 'cat', 'https://github.com/some-one', 'https://github.com/some-one/cat/tree/main/x', 'https://example.com/a/b', 'https://github.com.example.com/a/b', '--upload-pack=x/y', 'a/..', '../b', 'a/b c', 'file:///a/b', 'https://github.com/a/b;ls']) assert.equal(parseRepo(s), '', s);
});

test('装模板：编号取 SKILL.md 的 name，记进忽略清单，不留半截；有新版查得到、点了才换，跑着的服务跟着重启；没人用了才能移除', async t => {
  const w = await world(t), src = await w.repo('ann/paper-crane', { 'template.json': tpl('折纸'), 'SKILL.md': '---\nname: origami\ndescription: 折\n---\n', 'a.txt': '一' });
  assert.deepEqual((await w.go('install', 'https://github.com/ann/paper-crane')).name, '折纸');
  assert.deepEqual(await w.items(), [['template', 'origami', '折纸', 'ann/paper-crane', false]]);
  assert.equal(g(w.root, 'status', '--porcelain'), '', '不会被总目录一起提交');
  assert.deepEqual((await readdir(w.templatesDir)), ['origami']); assert.ok(w.seen.changes.includes('install'));
  await assert.rejects(w.box.install('ann/Paper-Crane'), /已经装过/);

  await w.box.check(); assert.equal((await w.items())[0][4], false);
  await push(src, { 'a.txt': '二' }); await w.box.check(); assert.equal((await w.items())[0][4], true, '有新版');
  assert.equal(await readFile(path.join(w.templatesDir, 'origami', 'a.txt'), 'utf8'), '一', '没点不换');
  assert.equal((await w.go('update', 'template:origami')).ok, true);
  assert.equal(await readFile(path.join(w.templatesDir, 'origami', 'a.txt'), 'utf8'), '二'); assert.deepEqual(w.seen.restarted, ['origami']); assert.equal((await w.items())[0][4], false);

  // 新版坏了：不换
  await push(src, { 'template.json': '{坏的' }); assert.match((await w.go('update', 'template:origami')).error, /没有能用的/); assert.match(await readFile(path.join(w.templatesDir, 'origami', 'template.json'), 'utf8'), /折纸/);

  w.seen.chats = [{ id: 'c', template: 'origami' }]; assert.match((await w.go('remove', 'template:origami')).error, /还有对话在用/);
  w.seen.chats = []; await put(w.templatesDir, { 'other/template.json': tpl('别的', { requiresTemplates: ['origami'] }) });
  assert.match((await w.go('remove', 'template:origami')).error, /别的模板还要用/); await rm(path.join(w.templatesDir, 'other'), { recursive: true });
  assert.equal((await w.go('remove', 'template:origami')).ok, true); assert.deepEqual(await w.items(), []); assert.ok(existsSync(path.join(w.top, 'trash', 'origami', 'a.txt')), '在废纸篓里');
});

test('本机改过的不覆盖：没提交的先不更新；自己提交过的合进新版，合不上就原样不动', async t => {
  const w = await world(t), src = await w.repo('ann/kit', { 'template.json': tpl('工具'), 'a.txt': '一\n', 'b.txt': '一\n' }), dir = path.join(w.templatesDir, 'kit'), read = f => readFile(path.join(dir, f), 'utf8');
  await w.go('install', 'ann/kit'); await put(dir, { 'b.txt': '我的\n' }); await push(src, { 'a.txt': '二\n' });
  assert.match((await w.go('update', 'template:kit')).error, /还没提交/); assert.deepEqual([await read('a.txt'), await read('b.txt')], ['一\n', '我的\n']);
  g(dir, 'commit', '-qam', '我的'); assert.equal((await w.go('update', 'template:kit')).ok, true); assert.deepEqual([await read('a.txt'), await read('b.txt')], ['二\n', '我的\n']);
  await push(src, { 'b.txt': '三\n' }); assert.match((await w.go('update', 'template:kit')).error, /合不上/); assert.equal(await read('b.txt'), '我的\n'); assert.equal(g(dir, 'status', '--porcelain'), '');
});

test('装技能：进共享技能目录并链给各家；模板靠着它时不能移除', async t => {
  const w = await world(t); await w.repo('bob/skill-folding', { 'SKILL.md': '---\nname: folding\ndescription: 折\n---\n' });
  assert.equal((await w.go('install', 'bob/skill-folding')).ok, true); assert.deepEqual((await w.items())[0].slice(0, 2), ['skill', 'folding']); assert.equal(w.seen.synced, 1); assert.deepEqual(await readdir(w.templatesDir), []);
  await put(w.templatesDir, { 'other/template.json': tpl('别的', { requiresSkills: ['folding'] }) }); assert.match((await w.go('remove', 'skill:folding')).error, /别的模板还要用/);
  await rm(path.join(w.templatesDir, 'other'), { recursive: true }); assert.equal((await w.go('remove', 'skill:folding')).ok, true); assert.deepEqual(await w.items(), []);
});

test('装不了的说清原因，不留半截：没这个仓库、里面没东西、要自己跑安装程序、读不懂、重名；一次只做一件', async t => {
  const w = await world(t); await w.repo('a/none', { 'README.md': 'x' }); await w.repo('a/own', { 'install.mjs': '' }); await w.repo('a/bad', { 'template.json': '[]' }); await w.repo('a/one', { 'template.json': tpl('一') }); await w.repo('b/one', { 'template.json': tpl('二') });
  for (const [slug, why] of [['a/nope', /没下载下来|没有这个仓库/], ['a/none', /没有模板，也没有技能/], ['a/own', /自己的安装程序/], ['a/bad', /读不懂/]]) assert.match((await w.go('install', slug)).error, why, slug);
  const first = await w.box.install('a/one'); await assert.rejects(w.box.install('b/one'), /等它做完/); assert.equal((await w.box.view()).job.target, 'a/one'); await first.done;
  assert.match((await w.go('install', 'b/one')).error, /同名/); assert.deepEqual(await readdir(w.templatesDir), ['one']);
  await assert.rejects(w.box.install('https://example.com/a/b'), /GitHub/); await assert.rejects(w.box.remove('template:../x'), /没装/);
});

test('不归这里的不列：链进来的、自己写的；官方的只列不单独更新', async t => {
  const w = await world(t); await w.repo('guigulaoshi/demo', { 'template.json': tpl('官方的') }); await w.go('install', 'guigulaoshi/demo');
  await put(w.templatesDir, { 'mine/template.json': tpl('自己的') }); await symlink(path.join(w.hub, 'guigulaoshi', 'demo.git'), path.join(w.templatesDir, 'linked'), 'junction');
  await w.box.check(); const { items } = await w.box.view(); assert.deepEqual(items.map(i => [i.id, i.official, i.available]), [['demo', true, false]]); await assert.rejects(w.box.update('template:demo'), /跟着猫窝/);
});
