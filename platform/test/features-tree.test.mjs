// 对话树与文件：相对路径、新建、改名、选模板、文件浏览、图标与动法
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { lstat, mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCatbox } from '../server.mjs';
import { createSkills } from '../core/skills.mjs';
import { createTree } from '../core/tree.mjs';
import { chatPageServer, openBrowser } from './_browser.mjs';

const browser = await openBrowser();
test.after(() => browser?.close());

const platRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

test('相对路径可迁移性（tree.mjs）：roots.json 相对 CatBox 根目录解析与写入，兼容外部绝对路径', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-relroot-'));
  const bundle = path.join(top, 'MyCatBox');
  const home = path.join(bundle, 'runtime');
  const projLife = path.join(bundle, 'projects', 'life');
  const extDir = path.join(top, 'outside-proj');
  await mkdir(home, { recursive: true });
  await mkdir(projLife, { recursive: true });
  await mkdir(extDir, { recursive: true });
  await writeFile(path.join(projLife, 'catbox.json'), JSON.stringify({ name: '示例猫' }));
  await writeFile(path.join(extDir, 'catbox.json'), JSON.stringify({ name: '外部项目' }));
  await writeFile(path.join(home, 'roots.json'), JSON.stringify([
    { id: 'life', dir: 'projects/life' },
    { id: 'ext', dir: extDir },
  ]));
  try {
    const t = createTree({ home, self: { id: 'catbox', dir: path.join(bundle, 'platform'), name: '猫窝' }, rootDir: bundle });
    const list = await t.nodes();
    assert.equal(list.find(n => n.id === 'life')?.dir, projLife, '相对路径应基于 CatBox 根目录解析');
    assert.equal(list.find(n => n.id === 'ext')?.dir, extDir, '外部绝对路径应保持兼容');

    // 新增在 bundle 内部的项目时，自动以相对路径写入 roots.json
    const newId = await t.add({ name: '新项目', dir: path.join(bundle, 'projects', 'fresh') });
    const raw = JSON.parse(await readFile(path.join(home, 'roots.json'), 'utf8'));
    assert.equal(raw.find(r => r.id === newId)?.dir, 'projects/fresh', '落入 CatBox 根目录内的项目应存相对路径');
  } finally {
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
test('tree.add() 按模板的 dirs 建子目录、建进上级的 childrenIn，并写 .catbox/chat.json 而不动上级清单', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-tpladd-'));
  const home = path.join(top, 'runtime');
  const templatesDir = path.join(top, 'templates');
  const projDir = path.join(top, 'chats', 'media');
  await mkdir(home, { recursive: true });
  await mkdir(path.join(templatesDir, 'studio'), { recursive: true });
  await mkdir(path.join(templatesDir, 'clip'), { recursive: true });
  await mkdir(path.join(projDir, '.catbox'), { recursive: true });
  await writeFile(path.join(templatesDir, 'studio', 'template.json'), JSON.stringify({ name: '自媒体模板', childrenIn: 'videos', suggests: ['clip'] }));
  await writeFile(path.join(templatesDir, 'clip', 'template.json'), JSON.stringify({ name: '视频', requires: 'studio', dirs: ['sources', 'drafts', '../../escaped'] }));
  await writeFile(path.join(home, 'roots.json'), JSON.stringify([{ id: 'media', dir: projDir }]));
  await writeFile(path.join(projDir, '.catbox', 'chat.json'), JSON.stringify({ id: 'media', name: '自媒体', template: 'studio' }));

  const skills = createSkills({ skillsDir: path.join(top, 'skills'), templatesDir, tree: { nodes: async () => [] } });
  const tree = createTree({ home, self: { id: 'catbox', dir: platRoot, name: '猫窝' }, skills });
  try {
    const id = await tree.add({ parent: 'media', name: '测试新视频', template: 'clip' });
    assert.equal(id, 'media.测试新视频');
    const kid = path.join(projDir, 'videos', '测试新视频');
    assert.ok((await stat(path.join(kid, 'sources'))).isDirectory(), '应按模板 dirs 创建子目录');
    assert.ok((await stat(path.join(kid, 'drafts'))).isDirectory());
    assert.equal(await stat(path.join(projDir, 'escaped')).catch(() => null), null, '路径穿越被拦截');
    assert.equal(JSON.parse(await readFile(path.join(kid, '.catbox', 'chat.json'), 'utf8')).template, 'clip');
    assert.equal(await stat(path.join(projDir, 'catbox.json')).then(() => true, () => false), false, '建在 childrenIn 里的下级靠 chat.json 认，不写上级清单');
    assert.equal((await tree.find(id))?.template, 'clip');
  } finally {
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
test('项目树改名（tree.rename）：支持顶层项目、显式子项目与自动列出子项目，且保留编号与目录', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-rename-'));
  const selfDir = path.join(top, 'platform');
  const pDir = path.join(top, 'p1');
  const autoSub = path.join(pDir, 'auto', 'draft-a');
  await mkdir(selfDir, { recursive: true });
  await mkdir(path.join(autoSub, '.catbox'), { recursive: true });
  await writeFile(path.join(autoSub, '.catbox', 'chat.json'), JSON.stringify({ id: 'draft-a' }));
  const tree = createTree({ self: { id: 'catbox', name: '猫窝', dir: selfDir }, home: top, trash: path.join(top, 'trash') });
  try {
    const pid = await tree.add({ name: '旧项目', dir: pDir });
    // 配置 childrenIn 自动列出子对话
    await writeFile(path.join(pDir, 'catbox.json'), JSON.stringify({ name: '旧项目', childrenIn: 'auto' }, null, 2));
    const cid = await tree.add({ parent: pid, name: '旧子项' });

    // 1. 顶层改名
    await tree.rename(pid, '新项目');
    assert.equal((await tree.find(pid))?.name, '新项目');

    // 2. 显式子项目改名（不改 id）
    await tree.rename(cid, '新子项');
    assert.equal((await tree.find(cid))?.name, '新子项');

    // 3. 自动列出（chat.json）子项目改名
    const autoId = `${pid}.draft-a`;
    assert.equal((await tree.find(autoId))?.name, 'draft-a');
    await tree.rename(autoId, '草稿新名');
    assert.equal((await tree.find(autoId))?.name, '草稿新名');

    // 4. 平台自身与空名拦截
    await assert.rejects(() => tree.rename('catbox', '别的'), /不能改名/);
    await assert.rejects(() => tree.rename(pid, '   '), /名字不能空/);
    // 只有看不见的字（零宽空格、BOM）也算空；改文字方向的控制符去掉；表情里的连字符留着
    await assert.rejects(() => tree.rename(pid, '\u200b\ufeff'), /名字不能空/);
    await tree.rename(pid, '\u202e反向\u200b名');
    assert.equal((await tree.find(pid))?.name, '反向名');
    await tree.rename(pid, '家\u{1F468}\u200d\u{1F469}');
    assert.equal((await tree.find(pid))?.name, '家\u{1F468}\u200d\u{1F469}');
  } finally {
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
test('新建对话选模板：写进 .catbox/chat.json 并按对话挂上模板技能', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-tpladd-'));
  const templatesDir = path.join(top, 'templates'), skillsDir = path.join(top, 'skills'), home = path.join(top, 'home');
  await mkdir(path.join(templatesDir, 'trip'), { recursive: true });
  await mkdir(skillsDir, { recursive: true });
  await writeFile(path.join(templatesDir, 'trip', 'SKILL.md'), '---\nname: trip\ndescription: 旅行\n---\n');
  await writeFile(path.join(templatesDir, 'trip', 'template.json'), JSON.stringify({ name: 'Trip', tabs: [{ id: 'itinerary', name: '行程', file: 'site/index.html' }] }));
  let tree;
  const skills = createSkills({ skillsDir, templatesDir, tree: { nodes: () => tree.nodes() }, home: path.join(top, 'user') });
  tree = createTree({ home, self: { id: 'catbox', dir: platRoot, name: '猫窝' }, skills });
  try {
    const id = await tree.add({ name: '京都', dir: path.join(top, 'chats', 'kyoto'), template: 'trip' });
    const saved = JSON.parse(await readFile(path.join(top, 'chats', 'kyoto', '.catbox', 'chat.json'), 'utf8'));
    assert.match(saved.uid, /^[0-9a-f-]{36}$/);
    assert.deepEqual(saved, { uid: saved.uid, id: '京都', name: '京都', template: 'trip' });
    const node = await tree.find(id);
    assert.equal(node.template, 'trip');
    assert.equal(node.tabs[0].name, '行程');
    await skills.syncChatSkills(node.dir, node.template);
    assert.ok((await lstat(path.join(node.dir, '.agents', 'skills', 'trip'))).isSymbolicLink());
  } finally {
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
test('平台文件浏览整个 CatBox 根目录并/raw/catbox/tabs/ 回退到平台目录与越界拦截', async t => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-files-root-'));
  const bundle = path.join(top, 'CatBox');
  const plat = path.join(bundle, 'platform');
  const home = path.join(top, 'home');
  await mkdir(path.join(plat, 'tabs', 'skills'), { recursive: true });
  await mkdir(path.join(bundle, 'chats'), { recursive: true });
  await mkdir(path.join(bundle, 'skills'), { recursive: true });
  await mkdir(home, { recursive: true });
  await writeFile(path.join(top, 'outside.txt'), 'secret');
  await writeFile(path.join(bundle, 'AGENTS.md'), '# CatBox Root\n');
  await writeFile(path.join(plat, 'tabs', 'skills', 'index.html'), '<h1>Skills App</h1>');
  // 目录链接用 junction，Windows 上不要权限；文件链接建不成的，那一组单独跳过
  await mkdir(path.join(top, 'outdir'));
  await symlink(path.join(top, 'outdir'), path.join(bundle, 'escdir'), 'junction');
  let noLink = false;
  try {
    await symlink(path.join(top, 'outside.txt'), path.join(bundle, 'escape.txt'));
    await symlink(path.join(bundle, 'nonexistent-target'), path.join(bundle, 'broken.txt'));
    await symlink(path.join(bundle, 'AGENTS.md'), path.join(bundle, 'inside-link.md'));
  } catch (e) {
    if (process.platform !== 'win32') throw e;
    noLink = 'Windows 上没开开发者模式，建不了文件链接';
  }

  const box = createCatbox({ home, selfDir: plat, skillsDir: path.join(bundle, 'skills'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${box.server.address().port}`;
  try {
    const listed = await fetch(`${base}/api/files?id=catbox`).then(r => r.json());
    const names = listed.entries.map(e => e.name);
    assert.ok(names.includes('AGENTS.md'), '应列出 CatBox 根目录的 AGENTS.md');
    assert.ok(names.includes('platform'), '应列出 platform 目录');
    assert.ok(names.includes('chats'), '应列出 chats 目录');
    assert.ok(names.includes('skills'), '应列出 skills 目录');
    assert.ok(!names.includes('escdir'), '指向根目录外的目录链接不应出现在文件列表里');

    const rootMd = await fetch(`${base}/raw/catbox/AGENTS.md`);
    assert.equal(rootMd.status, 200);
    assert.match(await rootMd.text(), /CatBox Root/);

    // /raw/catbox/tabs/... 未命中根目录时回退到 platform/tabs/...
    const appHtml = await fetch(`${base}/raw/catbox/tabs/skills/index.html`);
    assert.equal(appHtml.status, 200);
    assert.match(await appHtml.text(), /Skills App/);

    // 越界路径被拦截
    const escaped = await fetch(`${base}/raw/catbox/..%2Foutside.txt`);
    assert.equal(escaped.status, 404);

    await t.test('指到根目录外的软链、坏链不列出，目录内的照常', { skip: noLink }, () => {
      assert.ok(!names.includes('escape.txt'));
      assert.ok(!names.includes('broken.txt'));
      assert.ok(names.includes('inside-link.md'));
    });

    // /api/file/read：允许读取 CatBox 内文件并解析行号范围，拦截根目录外文件
    const mdRead = await fetch(`${base}/api/file/read?path=${encodeURIComponent(path.join(bundle, 'AGENTS.md') + '#L1-L2')}`).then(r => r.json());
    assert.equal(mdRead.exists, true);
    assert.equal(mdRead.kind, 'markdown');
    assert.deepEqual(mdRead.lines, [1, 2]);
    assert.match(mdRead.text, /CatBox Root/);

    // 文件名里本来就带 #：整个路径是一个文件就原样用；后面再跟行号也认
    await writeFile(path.join(bundle, 'a#b.md'), '# 井号\n第二行\n');
    const hashRead = await fetch(`${base}/api/file/read?path=${encodeURIComponent(path.join(bundle, 'a#b.md'))}`).then(r => r.json());
    assert.equal(hashRead.exists, true, '文件名带 # 的点得开');
    assert.equal(hashRead.lines, null);
    const hashLine = await fetch(`${base}/api/file/read?path=${encodeURIComponent(path.join(bundle, 'a#b.md') + '#L2')}`).then(r => r.json());
    assert.deepEqual([hashLine.exists, hashLine.lines], [true, [2, 2]]);

    // 超过 2 GB 的日志（稀疏文件，不真占地方）：照样给开头一段，不报原始错误；截在一个汉字中间就退到它前面
    const { open: openFile } = await import('node:fs/promises');
    const huge = await openFile(path.join(bundle, 'huge.log'), 'w');
    await huge.write(Buffer.from('啊'.repeat(200000)), 0); await huge.truncate(2362232013); await huge.close();
    const hugeRead = await fetch(`${base}/api/file/read?path=${encodeURIComponent(path.join(bundle, 'huge.log'))}`).then(r => r.json());
    assert.equal(hugeRead.exists, true, JSON.stringify(hugeRead).slice(0, 120));
    assert.equal(hugeRead.truncated, true);
    assert.ok(!hugeRead.text.includes('\ufffd') && /^啊+$/.test(hugeRead.text), '开头一段是完整的字');
    await rm(path.join(bundle, 'huge.log'));

    // Windows 上存的文本：中文 Excel 导出的 GBK 表格、记事本存的 UTF-16，照样认出字来；UTF-8 里混了个坏字节的照旧按 UTF-8
    const { decodeText } = await import('../core/files.mjs');
    const gbk = Buffer.from('d0d5c3fb2cd3efcec40ad5c5c8fd2c3930', 'hex');
    await writeFile(path.join(bundle, 'gbk.csv'), gbk);
    await writeFile(path.join(bundle, 'u16.txt'), Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('会议纪要\r\n第一条', 'utf16le')]));
    const gbkRead = await fetch(`${base}/api/file/read?path=${encodeURIComponent(path.join(bundle, 'gbk.csv'))}`).then(r => r.json());
    assert.equal(gbkRead.text, '姓名,语文\n张三,90');
    const u16Read = await fetch(`${base}/api/file/read?path=${encodeURIComponent(path.join(bundle, 'u16.txt'))}`).then(r => r.json());
    assert.equal(u16Read.text, '会议纪要\r\n第一条');
    assert.equal(decodeText(Buffer.concat([Buffer.from('日志第一行，一切正常\n'), Buffer.from([0xff]), Buffer.from('\n第三行')])), '日志第一行，一切正常\n\ufffd\n第三行');
    assert.equal(decodeText(Buffer.from('\ufeff标题', 'utf8')), '标题', 'UTF-8 的 BOM 去掉');

    const outsideRead = await fetch(`${base}/api/file/read?path=${encodeURIComponent(path.join(top, 'outside.txt'))}`);
    assert.equal(outsideRead.status, 404);

    // Claude 后台任务的输出（对话页「后台在等」点开看）能读；同目录下别的文件不行（Claude 只在 Mac / Linux 上放 /tmp/claude-<用户号>）
    const taskDir = process.getuid ? path.join(`/tmp/claude-${process.getuid()}`, `catbox-test-${process.pid}`, 'sess', 'tasks') : '';
    if (taskDir) await mkdir(taskDir, { recursive: true });
    if (taskDir) try {
      await writeFile(path.join(taskDir, 'bg1.output'), '上传到第 3 个\n');
      await writeFile(path.join(taskDir, 'secret.txt'), 'x');
      const outRead = await fetch(`${base}/api/file/read?path=${encodeURIComponent(path.join(taskDir, 'bg1.output'))}`).then(r => r.json());
      assert.equal(outRead.kind, 'code');
      assert.match(outRead.text, /上传到第 3 个/);
      assert.equal((await fetch(`${base}/api/file/read?path=${encodeURIComponent(path.join(taskDir, 'secret.txt'))}`)).status, 404);
    } finally { await rm(path.dirname(path.dirname(taskDir)), { recursive: true, force: true }); }
    // Windows 上没有 /tmp：Claude 放在系统临时目录下的 claude*/ 里，照样能读；临时目录里别处的 .output 不给读
    const winTop = path.join(tmpdir(), `claude-catbox-test-${process.pid}`), winDir = path.join(winTop, 'C--Users-a b-proj', 'sess', 'tasks');
    await mkdir(winDir, { recursive: true });
    try {
      await writeFile(path.join(winDir, 'bg2.output'), '第二个\n');
      const r2 = await fetch(`${base}/api/file/read?path=${encodeURIComponent(path.join(winDir, 'bg2.output'))}`).then(r => r.json());
      assert.match(r2.text, /第二个/);
      const stray = path.join(tmpdir(), `stray-${process.pid}`, 'x', 'y', 'tasks');
      await mkdir(stray, { recursive: true });
      await writeFile(path.join(stray, 'z.output'), 'x');
      try { assert.equal((await fetch(`${base}/api/file/read?path=${encodeURIComponent(path.join(stray, 'z.output'))}`)).status, 404); }
      finally { await rm(path.join(tmpdir(), `stray-${process.pid}`), { recursive: true, force: true }); }
    } finally { await rm(winTop, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
  } finally {
    await new Promise(r => box.server.close(r));
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
test('图标体系：技能清单 icon 接口、项目继承与覆盖、{up} 展开', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-icons-'));
  const home = path.join(top, 'home');
  const skillsDir = path.join(top, 'skills');
  const projA = path.join(top, 'proj-a');
  const projB = path.join(top, 'proj-b');
  const projBSub = path.join(projB, 'trip', 'tokyo');
  const tplRoot = path.join(top, 'templates');
  await mkdir(path.join(tplRoot, 'travelcat'), { recursive: true });
  await mkdir(projA, { recursive: true });
  await mkdir(projBSub, { recursive: true });
  await mkdir(home, { recursive: true });

  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"/></svg>';
  await writeFile(path.join(tplRoot, 'travelcat', 'SKILL.md'), '---\nname: TravelCat\n---\n');
  await writeFile(path.join(tplRoot, 'travelcat', 'icon.svg'), svg);
  await writeFile(path.join(tplRoot, 'travelcat', 'template.json'), JSON.stringify({ name: '旅行模板', icon: 'icon.svg', iconMotion: { layers: [{ src: 'icon-base.png' }, { src: 'icon-head.png', motion: 'shake', origin: '42% 47%', clip: 'polygon(0% 0%, 100% 0%, 100% 40%, 0% 40%)' }] } }));
  await writeFile(path.join(tplRoot, 'travelcat', 'icon-base.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  await writeFile(path.join(tplRoot, 'travelcat', 'icon-head.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  const projC = path.join(top, 'proj-c');
  await mkdir(projC, { recursive: true });
  await writeFile(path.join(projC, 'catbox.json'), JSON.stringify({ name: '自选预设', template: 'travelcat', iconMotion: 'bounce' }));

  await writeFile(path.join(projA, 'catbox.json'), JSON.stringify({ name: '继承模板图标', template: 'travelcat' }));
  await writeFile(path.join(projB, 'trip', 'icon.svg'), svg);
  await writeFile(path.join(projB, 'own.svg'), svg);
  await writeFile(path.join(projB, 'catbox.json'), JSON.stringify({
    name: '自定覆盖图标',
    template: 'travelcat',
    icon: 'own.svg',
    children: [{ id: 'tokyo', name: '东京', dir: 'trip/tokyo', icon: '{up}/trip/icon.svg' }],
  }));
  await writeFile(path.join(home, 'roots.json'), JSON.stringify([
    { id: 'a', dir: projA },
    { id: 'b', dir: projB },
    { id: 'c', dir: projC },
  ]));

  const box = createCatbox({ home, selfDir: platRoot, skillsDir, templatesDir: tplRoot, agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${box.server.address().port}`;
  try {
    // 技能列表含 icon 地址且可直接获取 SVG
    const sk = await fetch(`${base}/api/skills`).then(r => r.json());
    const tc = sk.skills.find(s => s.id === 'travelcat');
    assert.match(tc.icon, /^\/api\/templates\/icon\/travelcat\?v=\d+$/, '带版本号，没换就不重取');
    const iconRes = await fetch(`${base}${tc.icon}`);
    assert.equal(iconRes.status, 200);
    assert.match(iconRes.headers.get('content-type') || '', /image\/svg\+xml/);
    assert.match(await iconRes.text(), /<svg/);
    assert.equal((await fetch(`${base}/api/templates/icon/missing`)).status, 404);

    // 项目树：继承技能 icon、自身覆盖 icon、子项目 {up} 展开
    const tr = await fetch(`${base}/api/tree`).then(r => r.json());
    assert.match(tr.nodes.find(n => n.id === 'a')?.icon, /^\/api\/templates\/icon\/travelcat\?v=\d+$/);
    assert.equal(tr.nodes.find(n => n.id === 'b')?.icon, '/raw/b/own.svg');
    assert.equal(tr.nodes.find(n => n.id === 'b.tokyo')?.icon, '/raw/b/trip/icon.svg');

    // 图标悬停动法 iconMotion：跟着图标继承，分层各层从同一个图标接口取；自己换了图标不沿用模板分层；自己可选预设
    const motionA = tr.nodes.find(n => n.id === 'a')?.iconMotion;
    assert.deepEqual(motionA?.layers?.map(l => l.src.replace(/\?v=\d+$/, '')), ['/api/templates/icon/travelcat/icon-base.png', '/api/templates/icon/travelcat/icon-head.png']);
    assert.ok(motionA.layers.every(l => /\?v=\d+$/.test(l.src)), '各层带文件改动时间，图层重新生成后左栏换新图');
    assert.equal(motionA.layers[1].motion, 'shake');
    assert.equal(tr.nodes.find(n => n.id === 'b')?.iconMotion, undefined, '项目换了自己的图标就不沿用模板的分层动法');
    assert.equal(tr.nodes.find(n => n.id === 'c')?.iconMotion, 'bounce');
    assert.equal((await fetch(`${base}/api/templates/icon/travelcat/icon-head.png`)).status, 200);
    assert.equal((await fetch(`${base}/api/templates/icon/travelcat/SKILL.md`)).status, 404, '图层接口只给图片');
    assert.equal((await fetch(`${base}/api/templates/icon/travelcat/%2E%2E%2Fescape.png`)).status, 404, '图层接口不许跳出目录');

    assert.equal(tr.nodes.find(n => n.id === 'catbox')?.name, '猫窝', '顶部标题应为猫窝');
    const defCat = await fetch(`${base}/cat-default.svg`);
    assert.equal(defCat.status, 200);
    assert.match(defCat.headers.get('content-type') || '', /image\/svg\+xml/);
    assert.match(await defCat.text(), /<svg/);
  } finally {
    await new Promise(r => box.server.close(r));
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
test('左栏与对话页：顶栏猫窝跟一级项目同高同大，只有做完没看的亮点；额度圈在模型钮里，每条消息都能复制', { skip: browser ? false : '这台机器没装 Playwright' }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-shell-ui-')), home = path.join(top, 'home'), dir = path.join(top, 'a');
  await mkdir(path.join(dir, '.catbox'), { recursive: true }); await mkdir(home, { recursive: true });
  await writeFile(path.join(dir, '.catbox', 'chat.json'), JSON.stringify({ id: 'a', name: '甲' }));
  await mkdir(path.join(dir, 'b', '.catbox'), { recursive: true });
  await writeFile(path.join(dir, 'b', '.catbox', 'chat.json'), JSON.stringify({ id: 'b', name: '乙' }));
  await writeFile(path.join(home, 'roots.json'), JSON.stringify([{ id: 'a', dir }]));
  const box = createCatbox({ home, selfDir: platRoot, catboxDir: path.join(top, 'nest'), templatesDir: path.join(top, 'templates'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const chat = await chatPageServer(async (req, res, p) => {
    if (p === '/term/api/open') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{"kind":"chat"}'); }
    if (p === '/term/api/agent/stream') { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write(`data: ${JSON.stringify({ op: 'reset', items: [{ k: 'me', text: '问', at: 1 }, { k: 'ai', text: '答', at: 2 }], phase: 'idle', now: Date.now() })}\n\n`); }
  });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  try {
    await page.route('**/term/**', r => r.fulfill({ contentType: 'text/html', body: '<p>话</p>' }));
    await page.goto(`http://127.0.0.1:${box.server.address().port}/`);
    await page.waitForSelector('.node[data-id="a"] .picon');
    await page.waitForSelector('#home .logo img');
    const size = await page.evaluate(() => { const b = s => document.querySelector(s).getBoundingClientRect(); return { row: [b('.home').height, b('.node[data-id="a"]').height], icon: [b('.home .logo').width, b('.node[data-id="a"] .picon').width] }; });
    assert.equal(size.row[0], size.row[1], '同高');
    assert.equal(size.icon[0], size.icon[1], '图标同大');
    const dot = phase => page.$eval('.node[data-id="a"]', (e, phase) => { e.setAttribute('data-phase', phase); const d = e.querySelector('.dot'); d.getAnimations().forEach(a => a.finish()); const c = getComputedStyle(d); return c.display !== 'none' && c.visibility !== 'hidden' && c.backgroundColor !== 'rgba(0, 0, 0, 0)'; }, phase);
    assert.equal(await dot('run'), false, '在干活只扫光，不亮点');
    assert.equal(await dot('done'), true, '做完没看的亮点');

    // 下级对话的简介页只列本级的文档，上级的不重复列
    await page.goto(`http://127.0.0.1:${box.server.address().port}/raw/catbox/tabs/context/index.html?id=a.b&view=about&lang=zh`);
    await page.waitForSelector('#levels .lv-name');
    assert.deepEqual(await page.locator('#levels .lv-name').allTextContents(), ['乙']);

    await page.unroute('**/term/**');
    await page.goto(`${chat.base}/term/chat?id=a`);
    await page.waitForSelector('.row.ai .msgacts button');
    assert.ok(await page.$('.row.me .msgacts button'), '自己发的也能复制');
    assert.ok(await page.$('#model-btn #usage'), '额度圈在模型钮里');
  } finally {
    await page.close(); chat.close();
    box.server.closeAllConnections?.(); await new Promise(r => box.server.close(r));
    await rm(top, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});

test('图标悬停动法规矩：仓库里各模板写的 iconMotion 合法，分层用到的图都在', async (t) => {
  const { normIconMotion } = await import('../core/tree.mjs');
  const repo = path.resolve(platRoot, '..');
  const found = [];
  const root = path.join(repo, 'templates');
  for (const id of await readdir(root).catch(() => [])) {
    const cfg = await readFile(path.join(root, id, 'template.json'), 'utf8').then(JSON.parse, () => null);
    if (!cfg || cfg.iconMotion === undefined) continue;
    found.push(`templates/${id}`);
    const m = normIconMotion(cfg.iconMotion);
    assert.ok(m, `templates/${id} 的 iconMotion 不合法`);
    for (const l of m.layers || []) await stat(path.join(root, id, l.src)).catch(() => assert.fail(`templates/${id} 缺图层 ${l.src}`));
  }
  if (!found.length) { t.skip('独立导出的 platform 仓库不含 templates/'); return; }
  assert.ok(found.includes('templates/media'), '自媒体模板（哈基杯）应带摇头分层动法');
});

test('对话写着的模板不在了（改了名、删了）：照空对话显示，报一次；模板在的不报', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-ghost-'));
  const a = path.join(top, 'a'), b = path.join(top, 'b');
  for (const [d, tpl] of [[a, '已经删了的模板'], [b, 'trip']]) { await mkdir(path.join(d, '.catbox'), { recursive: true }); await writeFile(path.join(d, '.catbox', 'chat.json'), JSON.stringify({ id: path.basename(d), name: path.basename(d), template: tpl })); }
  await writeFile(path.join(top, 'roots.json'), JSON.stringify([{ id: 'a', dir: a }, { id: 'b', dir: b }]));
  const told = [];
  const skills = { templateManifest: async id => (id === 'trip' ? { dir: path.join(top, 'tpl-trip'), config: { tabs: [] } } : null) };
  const tree = createTree({ home: top, self: { id: 'catbox', dir: path.join(top, 'self'), name: '猫窝' }, skills, trash: path.join(top, 'trash'), onNoTemplate: x => told.push(x) });
  try {
    assert.ok(await tree.find('a'), '照样挂在列表里');
    await tree.nodes(); await tree.nodes();
    assert.deepEqual(told.map(x => [x.id, x.template]), [['a', '已经删了的模板']], '只报写错的那段，只报一次');
  } finally { await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});

test('在访达里拷贝了对话文件夹（chat.json 带着一样的编号）：两段都挂着，原来那段编号不变，拷出来的换新编号写回它自己的 chat.json', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-dupid-'));
  const selfDir = path.join(top, 'platform'), pDir = path.join(top, 'proj');
  await mkdir(selfDir, { recursive: true });
  const tree = createTree({ self: { id: 'catbox', name: '猫窝', dir: selfDir }, home: top, trash: path.join(top, 'trash') });
  try {
    const pid = await tree.add({ name: '项目', dir: pDir });
    const orig = path.join(pDir, 'orig');
    await mkdir(path.join(orig, '.catbox'), { recursive: true });
    await writeFile(path.join(orig, '.catbox', 'chat.json'), JSON.stringify({ id: 'pic', name: '看图' }));
    assert.equal((await tree.find(`${pid}.pic`))?.dir, orig);
    // 拷出来的那份名字排在原来的前面（最容易抢走编号的情形）
    const copy = path.join(pDir, 'a copy');
    await mkdir(path.join(copy, '.catbox'), { recursive: true });
    await writeFile(path.join(copy, '.catbox', 'chat.json'), JSON.stringify({ id: 'pic', name: '看图' }));
    const kids = (await tree.nodes()).filter(n => n.parent === pid);
    assert.equal(kids.length, 2, JSON.stringify(kids.map(k => [k.id, k.dir])));
    assert.equal(kids.find(k => k.id === `${pid}.pic`)?.dir, orig, '原来那段编号不变');
    const newId = JSON.parse(await readFile(path.join(copy, '.catbox', 'chat.json'), 'utf8')).id;
    assert.ok(newId && newId !== 'pic', `拷出来的写了新编号：${newId}`);
    assert.equal(kids.find(k => k.dir === copy)?.id, `${pid}.${newId}`);
    // 再列一遍不变
    const again = (await tree.nodes()).filter(n => n.parent === pid).map(k => [k.id, k.dir]).sort();
    assert.deepEqual(again, kids.map(k => [k.id, k.dir]).sort());
  } finally { await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
});


test('名字很长的对话也能建：目录名按字节截短，名字照旧完整（不报 ENAMETOOLONG）', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-longname-'));
  const home = path.join(top, 'runtime'), chatsDir = path.join(top, 'chats');
  await mkdir(home, { recursive: true }); await mkdir(chatsDir, { recursive: true });
  const tree = createTree({ home, chatsDir, self: { id: 'catbox', dir: path.join(top, 'platform'), name: '猫窝' } });
  const long = '很长'.repeat(150);
  try {
    const pid = await tree.add({ name: long });
    const p = await tree.find(pid);
    assert.equal(p?.name, long, '名字完整保留');
    assert.ok(Buffer.byteLength(path.basename(p.dir)) <= 120, '顶层目录名不超过 120 字节');
    const cid = await tree.add({ parent: pid, name: long + '下级' });
    const c = await tree.find(cid);
    assert.equal(c?.name, long + '下级');
    assert.ok(Buffer.byteLength(path.basename(c.dir)) <= 120, '下级目录名不超过 120 字节');
    const cid2 = await tree.add({ parent: pid, name: long + '下级' });
    assert.notEqual((await tree.find(cid2))?.dir, c.dir, '同名再建往后编号，不共用目录');
  } finally {
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('对话名正好是快照按名字排除的（依赖目录名、.log、视频后缀）：目录名补个 -，整段对话照样进备份', async () => {
  const { backupSkipsName } = await import('../core/snapshot-plan.mjs');
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-skipname-'));
  const home = path.join(top, 'runtime'), chatsDir = path.join(top, 'chats');
  await mkdir(home, { recursive: true }); await mkdir(chatsDir, { recursive: true });
  const tree = createTree({ home, chatsDir, self: { id: 'catbox', dir: path.join(top, 'platform'), name: '猫窝' } });
  try {
    const pid = await tree.add({ name: '上级' });
    for (const name of ['node_modules', 'venv', '__pycache__', '周末.MOV', '笔记.log', 'a.tmp']) {
      const n = await tree.find(await tree.add({ parent: pid, name }));
      assert.equal(n?.name, name, '名字照旧');
      assert.equal(backupSkipsName(path.basename(n.dir)), false, `${name} 的目录 ${path.basename(n.dir)} 不被快照排除`);
    }
    assert.equal(path.basename((await tree.find(await tree.add({ parent: pid, name: '普通' }))).dir), '普通', '普通名字不动');
  } finally {
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
