// 「系统 › 技能」：一个项目用到的技能沿继承链收集（应用本身、应用私有、依赖的共享技能、项目自己的），文件只许读技能目录里的 .md。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lstat, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createSkills } from '../core/skills.mjs';

test('技能页：子对话继承上级模板与技能，文件不许读出技能目录', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'psk-'));
  const skillsDir = path.join(root, 'skills'), templatesDir = path.join(root, 'templates');
  const w = async (f, t) => { await mkdir(path.dirname(f), { recursive: true }); await writeFile(f, t); };
  await w(path.join(skillsDir, 'cover', 'SKILL.md'), '---\nname: cover\ndescription: 封面\n---\n');
  await w(path.join(skillsDir, 'unused', 'SKILL.md'), '---\nname: unused\n---\n');
  await w(path.join(templatesDir, 'cut', 'template.json'), JSON.stringify({ name: '剪辑', requiresSkills: ['cover'] }));
  await w(path.join(templatesDir, 'cut', 'SKILL.md'), '# 剪辑\n');
  await w(path.join(templatesDir, 'cut', 'docs', '时间轴.md'), '时间轴');
  await w(path.join(templatesDir, 'cut', 'src', 'x.md'), '代码目录不列');
  await w(path.join(templatesDir, 'cut', 'LICENSE.md'), '不列');
  await w(path.join(templatesDir, 'cut', 'skills', 'clips', 'SKILL.md'), '---\nname: clips\n---\n');
  await w(path.join(root, 'secret.md'), '不该读到');
  const media = path.join(root, 'media'), video = path.join(media, 'v1');
  await w(path.join(video, '.claude', 'skills', '本片技法', 'SKILL.md'), '技法');
  const nodes = [{ id: 'media', name: '自媒体', dir: media, parent: '', template: 'cut' }, { id: 'media.v1', name: '视频一', dir: video, parent: 'media', template: '' }];
  const s = createSkills({ skillsDir, templatesDir, tree: { nodes: async () => nodes }, home: root });
  try {
    const list = await s.forChat('media.v1');
    assert.deepEqual(list.map(x => x.src), ['template:cut', 'template:cut/clips', 'skill:cover', 'local:media.v1/本片技法']);
    assert.deepEqual(list[0].files, ['SKILL.md', path.join('docs', '时间轴.md')]);
    assert.equal(list[0].name, '剪辑');
    assert.equal((await s.readSkillFile('template:cut', 'docs/时间轴.md')).text, '时间轴');
    assert.equal((await s.readSkillFile('local:media.v1/本片技法', 'SKILL.md')).text, '技法');
    await assert.rejects(s.readSkillFile('template:cut', '../../secret.md'), /没有这份文件/);
    await assert.rejects(s.readSkillFile('skill:../secret', 'SKILL.md'), /没有这份文件/);
    await assert.rejects(s.readSkillFile('template:cut', 'template.json'), /没有这份文件/);
    await assert.rejects(s.forChat('nope'), /没有这个对话/);
    assert.ok((await s.forPlatform()).some(x => x.src === 'skill:unused'), '猫窝列全部技能');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('对话框打「/」：列项目（含上级）.claude/skills 与用户级技能，名字取 SKILL.md 的 name，重名只留项目的', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'slash-'));
  const w = async (f, t) => { await mkdir(path.dirname(f), { recursive: true }); await writeFile(f, t); };
  try {
    const top = path.join(root, 'p'), sub = path.join(top, 'sub');
    await w(path.join(sub, '.claude', 'skills', 'cut', 'SKILL.md'), '---\nname: video-cut\ndescription: 剪辑\n---\n');
    await w(path.join(top, '.claude', 'skills', 'pub', 'SKILL.md'), '---\nname: publish\ndescription: |\n  发布到\n  各平台\n---\n');
    await w(path.join(root, '.claude', 'skills', 'inbox', 'SKILL.md'), '---\nname: check-inbox\ndescription: 收件箱\n---\n');
    await w(path.join(root, '.claude', 'skills', 'dup', 'SKILL.md'), '---\nname: publish\ndescription: 用户级同名\n---\n');
    await mkdir(path.join(root, '.claude', 'skills', 'empty'), { recursive: true });
    const nodes = [{ id: 'p', dir: top }, { id: 'p/sub', parent: 'p', dir: sub }];
    const s = createSkills({ skillsDir: path.join(root, 'skills'), tree: { nodes: async () => nodes }, home: root });
    const got = await s.slashFor('p/sub');
    assert.deepEqual(got.map(x => [x.name, x.own]), [['video-cut', true], ['publish', true], ['check-inbox', false]]);
    assert.equal(got[1].description, '发布到 各平台');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('对话挂的模板技能跟着模板变：新加的私有技能挂上，撤掉模板后收掉', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-chatskills-'));
  const templatesDir = path.join(top, 'templates'), chat = path.join(top, 'chat');
  const put = async (f, s) => { await mkdir(path.dirname(f), { recursive: true }); await writeFile(f, s); };
  try {
    await put(path.join(templatesDir, 'demo', 'template.json'), '{"name":"demo"}');
    await put(path.join(templatesDir, 'demo', 'skills', 'one', 'SKILL.md'), '---\nname: one\n---\n');
    await mkdir(chat, { recursive: true });
    const s = createSkills({ skillsDir: path.join(top, 'skills'), templatesDir, tree: { nodes: async () => [] }, home: top });
    const has = id => lstat(path.join(chat, '.claude', 'skills', id)).then(() => true, () => false);
    await s.syncChatSkills(chat, 'demo');
    assert.equal(await has('one'), true);
    await put(path.join(templatesDir, 'demo', 'skills', 'two', 'SKILL.md'), '---\nname: two\n---\n');
    await s.syncChatSkills(chat, 'demo');
    assert.equal(await has('two'), true, '新加的私有技能挂上');
    await s.syncChatSkills(chat, '');
    assert.deepEqual([await has('one'), await has('two')], [false, false], '撤了模板就收掉');
  } finally { await rm(top, { recursive: true, force: true }); }
});

test('两次共享技能同步撞在一起：都做完，不因为链接已经建好而中断', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-skillsync-'));
  try {
    for (const n of ['a', 'b', 'c']) { await mkdir(path.join(top, 'skills', n), { recursive: true }); await writeFile(path.join(top, 'skills', n, 'SKILL.md'), `---\nname: ${n}\n---\n`); }
    const s = createSkills({ skillsDir: path.join(top, 'skills'), tree: { nodes: async () => [] }, home: path.join(top, 'home') });
    const got = await Promise.all([s.sync(), s.sync()]);
    assert.equal(got[0].synced, got[1].synced);
    for (const n of ['a', 'b', 'c']) assert.ok(await lstat(path.join(top, 'home', '.claude', 'skills', n)));
  } finally { await rm(top, { recursive: true, force: true }); }
});
