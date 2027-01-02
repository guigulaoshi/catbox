// 技能与模板：模板挂载、私有技能按对话隔离、三家软链同步
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execFile } from 'node:child_process';
import { lstat, mkdir, mkdtemp, readFile, readlink, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createSkills, parseSkillFrontmatter } from '../core/skills.mjs';
import { createTree } from '../core/tree.mjs';
import { createChats as createTalks } from '../core/chats.mjs';
import { createAgents } from '../lib/agent/agents.mjs';

const platRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

test('技能管理与模板挂载：区分模板与工具技能、继承模板配置、三家软链同步与废纸篓删除', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-skills-'));
  const home = path.join(top, 'home');
  const fakeUserHome = path.join(top, 'userhome');
  const skillsDir = path.join(top, 'skills');
  const projectsDir = path.join(top, 'projects');
  const trash = path.join(top, 'Trash');
  await mkdir(path.join(skillsDir, 'tripcat'), { recursive: true });
  await mkdir(path.join(skillsDir, 'check-inbox'), { recursive: true });
  await mkdir(projectsDir, { recursive: true });
  await mkdir(home, { recursive: true });

  // 1. 模板（templates/<名>/template.json）与同名之外的全局技能
  const templatesDir = path.join(top, 'templates');
  await mkdir(path.join(templatesDir, 'trip'), { recursive: true });
  await writeFile(path.join(skillsDir, 'tripcat', 'SKILL.md'), '---\nname: Tripcat\ndescription: 旅游行程规划技能\n---\n# Tripcat\n');
  await writeFile(path.join(templatesDir, 'trip', 'template.json'), JSON.stringify({
    name: '旅游模板',
    tabs: [{ name: '行程', url: 'http://127.0.0.1:4399/?dir={dir}&s={template}' }],
    services: [{ name: '行程服务', port: 4399, command: 'node {template}/srv.mjs' }],
  }));
  // 2. 纯工具技能
  await writeFile(path.join(skillsDir, 'check-inbox', 'SKILL.md'), '---\nname: check-inbox\ndescription: 检查邮箱未读\n---\n');

  let tree;
  const skills = createSkills({ skillsDir, templatesDir, tree: { nodes: () => tree.nodes() }, home: fakeUserHome, trash });
  tree = createTree({ home, self: { id: 'catbox', dir: platRoot, name: '平台' }, skills, trash });

  try {
    const fm = parseSkillFrontmatter('---\nname: Demo\ndescription: >\n  多行描述\n  第二行\n---\n');
    assert.equal(fm.name, 'Demo');
    assert.equal(fm.description, '多行描述 第二行');

    // 新建项目挂载 tripcat 模板
    const pid = await tree.add({ name: '东京之行', dir: path.join(projectsDir, 'tokyo'), template: 'trip' });
    const node = await tree.find(pid);
    assert.ok(node);
    assert.equal(node.template, 'trip');
    assert.equal(node.tabs.length, 1);
    assert.equal(node.tabs[0].name, '行程');
    assert.ok(node.tabs[0].url.includes(encodeURIComponent(path.join(templatesDir, 'trip'))));
    assert.equal(node.services[0].port, 4399);

    // 列表区分模板 vs 工具，并统计被哪些项目引用
    const list1 = await skills.list();
    const trip = list1.find(s => s.id === 'trip');
    const inbox = list1.find(s => s.id === 'check-inbox');
    assert.equal(trip.kind, 'template');
    assert.equal(inbox.kind, 'tool');
    assert.equal(list1.find(s => s.id === 'tripcat').kind, 'tool');
    assert.equal(trip.chats.length, 1);
    assert.equal(trip.chats[0].id, pid);

    // 同步软链到三家 Agent 目录
    const synced = await skills.sync();
    assert.equal(synced.synced, 6);
    for (const rel of ['.claude/skills', '.codex/skills', '.gemini/skills']) {
      const link = path.join(fakeUserHome, rel, 'tripcat');
      assert.equal((await lstat(link)).isSymbolicLink(), true);
      assert.equal(await readlink(link), path.join(skillsDir, 'tripcat'));
    }
    // 用户自己把同名技能接到别处（那边还在）：同步不替他换；那边没了的坏链才换回来
    const mine = path.join(home, 'my-tripcat');
    await mkdir(mine, { recursive: true });
    const codexTrip = path.join(fakeUserHome, '.codex/skills/tripcat');
    await rm(codexTrip); await symlink(mine, codexTrip);
    await skills.sync();
    assert.equal(await readlink(codexTrip), mine);
    await rm(mine, { recursive: true });
    await skills.sync();
    assert.equal(await readlink(codexTrip), path.join(skillsDir, 'tripcat'));

    // 删除技能：移进废纸篓并清掉三家软链
    const rem = await skills.remove('check-inbox');
    assert.equal(rem.removed, 'check-inbox');
    assert.equal(await stat(rem.trashed).then(s => s.isDirectory(), () => false), true);
    assert.equal(await lstat(path.join(fakeUserHome, '.claude/skills/check-inbox')).then(() => true, () => false), false);

    // 逐层继承各级对话的 AGENTS.md（对话总目录下的放在对话目录根上：projects/AGENTS.md -> 上级 -> 本级）
    await mkdir(path.join(projectsDir, '.catbox'), { recursive: true });
    await writeFile(path.join(projectsDir, 'AGENTS.md'), '# 个人跨项目背景\n');
    await writeFile(path.join(projectsDir, 'tokyo', 'AGENTS.md'), '# 东京\n');
    const childId = await tree.add({ parent: pid, name: '京都一日游' });
    const agents = createAgents({ store: { read: async () => ({}), write: async () => {} }, models: async () => ({}) });
    const talks = createTalks({ file: path.join(home, 'talks.json'), tree, agents, projectsDir });
    const notes = await talks.notes(childId);
    assert.ok(notes.includes(path.join(projectsDir, 'AGENTS.md')), '应继承 projects/AGENTS.md');
    assert.ok(notes.includes(path.join(projectsDir, 'tokyo', 'AGENTS.md')), '应继承上级对话的 AGENTS.md');
    assert.ok(!notes.includes('CatBox 根目录是'), '没给根目录不写');
    const rooted = createTalks({ file: path.join(home, 'talks.json'), tree, agents, projectsDir, rootDir: top });
    assert.ok((await rooted.notes(pid)).includes(`CatBox 根目录是 ${top}`), '挂了模板的项目告诉 Agent 相对路径的基准');
    // 模板的 SKILL.md 命令行只自动带名字和简介：开场说明叫 Agent 先整份读；没挂模板、模板没有 SKILL.md 的不提
    const READ_FIRST = /本对话挂载的模板说明（开始前先整份读；里面点名的细则，做到那一步再读）：([^。]+SKILL\.md)。/;
    await mkdir(path.join(templatesDir, 'guided'), { recursive: true });
    await writeFile(path.join(templatesDir, 'guided', 'template.json'), JSON.stringify({ name: '带说明的模板' }));
    await writeFile(path.join(templatesDir, 'guided', 'SKILL.md'), '---\nname: guided\ndescription: 示例\n---\n# 示例\n');
    const guidedId = await tree.add({ parent: pid, name: '带说明', template: 'guided' });
    assert.equal(READ_FIRST.exec(await talks.notes(guidedId))?.[1], path.join(templatesDir, 'guided', 'SKILL.md'));
    assert.doesNotMatch(await talks.notes(pid), /本对话挂载的模板说明/, '模板没有 SKILL.md 的不提');
    assert.doesNotMatch(notes, /本对话挂载的模板说明/, '没挂模板的不提');

    // 测试单技能 OSS 导出脚本（export-oss.sh --skill）
    await mkdir(path.join(skillsDir, 'tripcat', '.catbox'), { recursive: true });
    await writeFile(path.join(skillsDir, 'tripcat', '.catbox', 'secret.txt'), 'private');
    const outDir = path.join(top, 'oss-tripcat');
    await new Promise((resolve, reject) => execFile(process.execPath, [path.join(platRoot, 'bin/export-oss.mjs'), '--skill', 'tripcat', outDir], { env: { ...process.env, CATBOX_SKILLS: skillsDir, CATBOX_HOME: home } }, err => (err ? reject(err) : resolve())));
    assert.equal(await readFile(path.join(outDir, 'SKILL.md'), 'utf8').then(s => s.includes('Tripcat'), () => false), true);
    assert.equal(await stat(path.join(outDir, '.catbox')).then(() => true, () => false), false, '导出产物不应包含私有 .catbox 目录');
  } finally {
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
test('模板与共享技能架构：单模板多页签与私有 Skill 按对话隔离软链', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-tpl-'));
  const home = path.join(top, 'runtime');
  const fakeUserHome = path.join(top, 'userhome');
  const templatesDir = path.join(top, 'templates');
  const skillsDir = path.join(top, 'skills');
  const chatDir = path.join(top, 'chats', 'demo');

  await mkdir(path.join(templatesDir, 'media', 'skills', 'priv-cut'), { recursive: true });
  await mkdir(path.join(skillsDir, 'pub-skill'), { recursive: true });
  await mkdir(path.join(chatDir, '.catbox'), { recursive: true });
  await mkdir(home, { recursive: true });

  await writeFile(path.join(templatesDir, 'media', 'SKILL.md'), '---\nname: media\ndescription: 自媒体模板\n---\n');
  await writeFile(path.join(templatesDir, 'media', 'template.json'), JSON.stringify({
    name: '自媒体',
    tabs: [
      { id: 'edit', name: '剪辑', url: 'http://127.0.0.1:4991/cut?root={template}' },
      { id: 'stats', name: '数据', url: 'http://127.0.0.1:4991/stats' },
    ],
    services: [{ name: '自媒体服务', command: 'node {template}/srv.mjs', port: 4991 }],
    requiresSkills: ['pub-skill'],
  }));
  await writeFile(path.join(templatesDir, 'media', 'skills', 'priv-cut', 'SKILL.md'), '---\nname: priv-cut\n---\n');
  await writeFile(path.join(skillsDir, 'pub-skill', 'SKILL.md'), '---\nname: pub-skill\ndescription: 公有技能\n---\n');

  await writeFile(path.join(chatDir, '.catbox', 'chat.json'), JSON.stringify({
    id: 'demo',
    name: '演示对话',
    template: 'media',
  }));
  await writeFile(path.join(home, 'roots.json'), JSON.stringify([{ id: 'demo', dir: chatDir }]));

  try {
    let t;
    const sk = createSkills({ skillsDir, templatesDir, tree: { nodes: () => t.nodes() }, home: fakeUserHome });
    t = createTree({ home, self: { id: 'catbox', dir: platRoot, name: '猫窝' }, skills: sk });

    const nodes = await t.nodes();
    const demo = nodes.find(n => n.id === 'demo');
    assert.ok(demo);
    assert.equal(demo.template, 'media');
    assert.deepEqual(demo.tabs.map(u => u.name), ['剪辑', '数据'], '模板的多页签应全部挂上');
    assert.equal(demo.services.length, 1);
    assert.match(demo.services[0].command, /templates[\\/]media[\\/]srv\.mjs/, '{template} 占位符应展开为模板目录');

    await sk.syncChatSkills(chatDir, 'media');
    const privLink = await stat(path.join(chatDir, '.claude/skills/priv-cut/SKILL.md')).then(s => s.isFile(), () => false);
    assert.equal(privLink, true, '模板私有 Skill 应软链进使用该模板的对话目录');
    // 对话目录还不在时不同步，不凭空建出只有技能软链的空文件夹
    const ghost = path.join(path.dirname(chatDir), '还没建的视频');
    await sk.syncChatSkills(ghost, ['media']);
    assert.equal(await stat(ghost).then(() => true, () => false), false, '目录不在就不建');
    // 改名前留下的断链（指向 CatBox 里已经不在的 apps/）收掉；指到 CatBox 外面的断链不碰
    await symlink(path.join(path.dirname(templatesDir), 'apps', 'old-app'), path.join(chatDir, '.claude/skills/old-app'));
    await symlink('/nonexistent-elsewhere/x', path.join(chatDir, '.claude/skills/outside'));
    const sk2 = createSkills({ skillsDir, templatesDir, tree: { nodes: async () => [] }, home: fakeUserHome });
    await sk2.syncChatSkills(chatDir, 'media');
    assert.equal(await lstat(path.join(chatDir, '.claude/skills/old-app')).then(() => true, () => false), false, '旧目录的断链收掉');
    assert.equal(await lstat(path.join(chatDir, '.claude/skills/outside')).then(() => true, () => false), true, '外面的不碰');

    const linkedTop = path.join(top, 'linked'), realChat = path.join(top, 'deep', 'er', 'real-chat');
    await mkdir(realChat, { recursive: true });
    await symlink(path.join(top, 'deep', 'er'), linkedTop);
    const skReal = createSkills({ skillsDir, templatesDir: await realpath(templatesDir), tree: { nodes: async () => [] }, home: fakeUserHome });
    await skReal.syncChatSkills(path.join(linkedTop, 'real-chat'), 'media');
    assert.equal(await stat(path.join(realChat, '.claude/skills/priv-cut/SKILL.md')).then(s => s.isFile(), () => false), true, '经软链的对话目录里技能链接也能打开');

    await sk.sync();
    const pubGlobal = await stat(path.join(fakeUserHome, '.claude/skills/pub-skill/SKILL.md')).then(s => s.isFile(), () => false);
    const privGlobal = await stat(path.join(fakeUserHome, '.claude/skills/priv-cut')).then(() => true, () => false);
    assert.equal(pubGlobal, true, '公有 Skill 应同步到全局');
    assert.equal(privGlobal, false, '模板私有 Skill 不应污染全局');

    const all = await sk.list();
    assert.ok(all.some(x => x.id === 'media' && x.kind === 'template' && x.privateSkills.includes('priv-cut')));
    assert.ok(all.some(x => x.id === 'pub-skill' && x.kind === 'tool'));
  } finally {
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('共享技能自动链（开机、技能目录变了）：新装的一跑就链进三家；没有要新链、要清的就不通知（不让对话白白重载）', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-skills-quiet-'));
  const skillsDir = path.join(top, 'skills'), userHome = path.join(top, 'userhome');
  try {
    await mkdir(path.join(skillsDir, 'demo'), { recursive: true });
    await writeFile(path.join(skillsDir, 'demo', 'SKILL.md'), '---\nname: demo\ndescription: 演示\n---\n');
    const told = [];
    const sk = createSkills({ skillsDir, tree: { nodes: async () => [] }, home: userHome, onChange: r => told.push(r) });
    const first = await sk.sync({ quiet: true });
    assert.equal(first.made, 3, '三家各链一个');
    for (const rel of ['.claude/skills/demo', '.codex/skills/demo', '.gemini/skills/demo']) assert.equal(await realpath(path.join(userHome, rel)), await realpath(path.join(skillsDir, 'demo')), rel);
    assert.equal(told.length, 1, '新链了要通知');
    await sk.sync({ quiet: true });
    assert.equal(told.length, 1, '都链好了：不通知');
    await sk.sync();
    assert.equal(told.length, 2, '手点同步照样通知');
  } finally { await rm(top, { recursive: true, force: true }); }
});
