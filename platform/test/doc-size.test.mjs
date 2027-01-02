// 「文档 › 大小」统计与界面测试：验证六类分类、Git 历史采样、非 Git 本地快照、软链与无痕过滤，以及中英文窄屏界面
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDocStats, indexBytes, programKind } from '../core/doc-stats.mjs';
import { createCatbox } from '../server.mjs';
import { openBrowser } from './_browser.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const browser = await openBrowser();
test.after(() => browser?.close());
const skip = browser ? false : '这台机器没装 Playwright';

test('分类：平台、模板、技能里的分 AGENTS.md、技能、通用文档', () => {
  for (const [rel, kind] of Object.entries({ 'skills/x/references/a.md': 'skill', 'templates/a/skills/b/docs/c.md': 'skill', 'templates/a/SKILL.md': 'skill', 'templates/a/docs/b.md': 'docs', 'skills/README.md': 'docs' })) assert.equal(programKind(rel), kind, rel);
  for (const [rel, kind] of Object.entries({ 'AGENTS.md': 'agents', 'skills/todo/SKILL.md': 'skill', 'DESIGN.md': 'docs', 'platform/docs/security.md': 'docs', 'templates/a/engine/x/y/z.md': 'docs', 'README.md': 'docs', 'templates/a/oss/root/AGENTS.md': 'docs', 'templates/a/compat/notes.md': 'docs' })) assert.equal(programKind(rel), kind, rel);
});

test('技能拆成两笔：SKILL.md 开头的名字和简介算索引，正文算内容；历史上每一天也照当时的拆', async () => {
  const head = '---\nname: a\ndescription: 中文简介\n---\n', n = Buffer.byteLength(head);
  assert.deepEqual([indexBytes(`${head}正文`), indexBytes(head.replace(/\n/g, '\r\n')), indexBytes('没有开头\n---\na\n---\n'), indexBytes('')], [n, n + 4, 0, 0]);
  const repo = await mkdtemp(path.join(tmpdir(), 'catbox-doc-skill-')), at = path.join(repo, 'skills', 'a', 'SKILL.md');
  try {
    const git = (date, ...a) => execFileSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=T', '-c', 'core.autocrlf=false', ...a], { cwd: repo, stdio: 'pipe', env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } });
    await mkdir(path.join(path.dirname(at), 'references'), { recursive: true }); git('', 'init', '-b', 'main');
    await writeFile(at, `${head}${'x'.repeat(100)}`); git('2026-12-20T10:00:00Z', 'add', '.'); git('2026-12-20T10:00:00Z', 'commit', '-m', '1');
    await writeFile(at, `${head.replace('a\n', 'abc\n')}${'x'.repeat(40)}`); await writeFile(path.join(repo, 'skills', 'a', 'references', 'r.md'), 'r'.repeat(9)); git('2026-12-22T10:00:00Z', 'add', '.'); git('2026-12-22T10:00:00Z', 'commit', '-m', '2');
    const [u] = (await createDocStats({ now: () => Date.parse('2026-12-23T12:00:00Z') }).collect({ root: repo, isPlatform: true, keep: '' })).units;
    assert.deepEqual(u.series.map(p => [p.date, p.index, p.skill, p.total]), [['2026-12-20', n, 100, n + 100], ['2026-12-22', n + 2, 49, n + 51], ['2026-12-23', n + 2, 49, n + 51]]);
    assert.deepEqual([u.summary.kinds.index.bytes, u.summary.kinds.skill.bytes], [n + 2, 49]);
  } finally { await rm(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});

test('doc-stats 合并 Git 历史采样与本地非 Git 文档，跳过软链与无痕目录', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-doc-stats-'));
  const home = path.join(top, 'home');
  const repo = path.join(top, 'repo');
  try {
    await mkdir(path.join(repo, 'skills', 'demo'), { recursive: true });
    await mkdir(path.join(repo, 'chats', '公开'), { recursive: true });
    await mkdir(path.join(repo, 'chats', '无痕'), { recursive: true });
    await mkdir(home, { recursive: true });

    const git = (args, env = {}) => execFileSync('git', args, {
      cwd: repo,
      stdio: 'pipe',
      encoding: 'utf8',
      env: { ...process.env, ...env },
    });
    git(['init', '-b', 'main']);
    git(['config', 'user.email', 'test@example.com']);
    git(['config', 'user.name', 'Test']);

    // 第 1 天提交
    await writeFile(path.join(repo, 'AGENTS.md'), 'a'.repeat(1000));
    await writeFile(path.join(repo, 'DESIGN.md'), 'b'.repeat(2000));
    git(['add', 'AGENTS.md', 'DESIGN.md']);
    git(['commit', '-m', 'day1'], { GIT_AUTHOR_DATE: '2026-12-20T10:00:00Z', GIT_COMMITTER_DATE: '2026-12-20T10:00:00Z' });

    // 第 2 天提交：AGENTS.md 变大，新增 SKILL.md
    await writeFile(path.join(repo, 'AGENTS.md'), 'a'.repeat(9000));
    await writeFile(path.join(repo, 'skills', 'demo', 'SKILL.md'), 's'.repeat(3000));
    git(['add', 'AGENTS.md', 'skills/demo/SKILL.md']);
    git(['commit', '-m', 'day2'], { GIT_AUTHOR_DATE: '2026-12-25T10:00:00Z', GIT_COMMITTER_DATE: '2026-12-25T10:00:00Z' });

    // 本地非 Git 文档（chats/公开/AGENTS.md），无痕目录（chats/无痕/AGENTS.md），以及软链 CLAUDE.md
    await writeFile(path.join(repo, 'chats', '公开', 'AGENTS.md'), 'c'.repeat(500));
    await writeFile(path.join(repo, 'chats', '无痕', 'AGENTS.md'), 'x'.repeat(4000));
    await symlink(path.join(repo, 'AGENTS.md'), path.join(repo, 'CLAUDE.md')).catch(() => {});

    // 下级对话「公开」用 demo 模板，模板在仓库里有历史
    await mkdir(path.join(repo, 'templates', 'demo'), { recursive: true });
    await writeFile(path.join(repo, 'templates', 'demo', 'SKILL.md'), 't'.repeat(700));
    git(['add', 'templates']);
    git(['commit', '-m', 'tpl'], { GIT_AUTHOR_DATE: '2026-12-26T10:00:00Z', GIT_COMMITTER_DATE: '2026-12-26T10:00:00Z' });
    await mkdir(path.join(repo, 'chats', '猫窝'), { recursive: true });
    await writeFile(path.join(repo, 'chats', '猫窝', 'AGENTS.md'), 'n'.repeat(50));

    let day = '2026-12-27';
    const stats = createDocStats({ home, now: () => Date.parse(`${day}T12:00:00Z`) });
    const open = { dir: path.join(repo, 'chats', '公开'), template: 'demo', id: 'open', name: '公开' }, hiddenDirs = [path.join(repo, 'chats', '无痕')];
    const whole = () => stats.collect({ root: repo, home: path.join(repo, 'chats', '猫窝'), name: '猫窝', isPlatform: true, below: [open], hiddenDirs });
    await whole();
    await writeFile(path.join(repo, 'chats', '公开', 'AGENTS.md'), 'c'.repeat(800));
    day = '2026-12-28';
    const got = await whole(), [self, rest] = got.units;

    // 猫窝：本身（平台、技能、猫窝那段对话）一块，最上层一段对话连同它用的模板一块；无痕的、软链不算
    assert.deepEqual(got.units.map(u => [u.id, u.name]), [['self', ''], ['c:open', '公开']]);
    assert.deepEqual(got.files.filter(f => f.unit === 'self').map(f => f.path).sort(), ['AGENTS.md', 'DESIGN.md', 'chats/猫窝/AGENTS.md', 'skills/demo/SKILL.md'].sort());
    assert.equal(self.summary.totalBytes, 9000 + 3000 + 2000 + 50);
    assert.equal(rest.summary.totalBytes, 800 + 700);
    assert.ok(!got.files.some(f => /无痕|CLAUDE/.test(f.path)));
    // 个人文档头一笔在 27 日：以前的日子照头一笔算，不从 0 跳上去；28 日才看得出真的变大
    const at = (v, d, k = 'total') => v.series.find(x => x.date === d)?.[k];
    assert.deepEqual([at(self, '2026-12-20'), at(self, '2026-12-25'), at(self, '2026-12-28')], [3050, 14050, 14050]);
    assert.deepEqual(['2026-12-20', '2026-12-26', '2026-12-27', '2026-12-28'].map(d => at(rest, d)), [500, 1200, 1200, 1500]);
    assert.equal(got.since, '2026-12-27');
    assert.equal(rest.delta7d.total, 1500 - 500);

    // 对话自己的 AGENTS.md 单算一类（每次都读），别的都是个人文档；对话里别处的 AGENTS.md 没人读，也算个人文档
    const solo = path.join(top, '单独');
    await mkdir(path.join(solo, '.catbox', 'docs'), { recursive: true }); await mkdir(path.join(solo, '旧稿'), { recursive: true });
    await writeFile(path.join(solo, 'AGENTS.md'), '规矩');
    for (const f of ['.catbox/docs/规范.md', '旧稿/AGENTS.md', '调研.md']) await writeFile(path.join(solo, ...f.split('/')), 'x');
    const kinds = Object.fromEntries((await stats.collect({ home: solo, keep: '' })).files.map(f => [f.path, f.kind]));
    assert.deepEqual(kinds, { 'AGENTS.md': 'mine', '.catbox/docs/规范.md': 'notes', '旧稿/AGENTS.md': 'notes', '调研.md': 'notes' });

    // 看一段上级对话：名下的模板都算它自己的（自己用的、推荐的、要挂在它下面的，没人用的也算），别家的不算；下级的内容只在连同下级里
    for (const [id, j] of Object.entries({ hub: { name: '总台', suggests: ['clip'] }, clip: { name: '片子' }, show: { name: '节目', requires: 'hub' }, demo: { name: '别家' } })) {
      await mkdir(path.join(repo, 'templates', id), { recursive: true });
      await writeFile(path.join(repo, 'templates', id, 'template.json'), JSON.stringify(j));
      if (id !== 'demo') await writeFile(path.join(repo, 'templates', id, 'SKILL.md'), 'k'.repeat(100));
    }
    const hub = path.join(repo, 'chats', '总台');
    await mkdir(path.join(hub, 'videos', '甲', '乙'), { recursive: true });
    await writeFile(path.join(hub, 'AGENTS.md'), 'h'.repeat(10)); await writeFile(path.join(hub, 'videos', '甲', 'a.md'), 'v'.repeat(20)); await writeFile(path.join(hub, 'videos', '甲', '乙', 'b.md'), 'w'.repeat(30));
    const at2 = (...x) => path.join(hub, 'videos', ...x), none = path.join(hub, '散的');
    await mkdir(none, { recursive: true }); await writeFile(path.join(none, 'c.md'), 'c'.repeat(5));
    const fam = await stats.collect({ root: repo, home: hub, name: '总台', template: 'hub', keep: '', below: [{ dir: at2('甲'), template: 'clip', name: '甲' }, { dir: at2('甲', '乙'), template: 'clip', name: '乙' }, { dir: none, template: '', name: '散的' }] });
    assert.deepEqual(fam.units.map(u => [u.id, u.name, u.summary.totalBytes]), [['self', '', 110], ['t:clip', '片子', 150], ['t:show', '节目', 100], [`c:${none}`, '散的', 5]], '按模板分：模板自己的文档加上用它的对话的');
    // 看猫窝只分到下一级：最上层一段对话一块，下级（目录在别处的也算）和它们用的整套模板都算它的；猫窝的下级算本身；没人用的模板另一块
    const loose = path.join(repo, 'chats', '编程'), chat = path.join(top, '别处', '聊天'), pub = path.join(repo, 'chats', '猫窝', '发布');
    for (const [d, n] of [[loose, 7], [chat, 11], [pub, 13]]) { await mkdir(d, { recursive: true }); await writeFile(path.join(d, 'd.md'), 'd'.repeat(n)); }
    for (const id of ['talk', 'idle']) { await mkdir(path.join(repo, 'templates', id), { recursive: true }); await writeFile(path.join(repo, 'templates', id, 'template.json'), '{}'); await writeFile(path.join(repo, 'templates', id, 'SKILL.md'), 'z'.repeat(id === 'talk' ? 40 : 3)); }
    const nest = await stats.collect({ root: repo, home: path.join(repo, 'chats', '猫窝'), name: '猫窝', isPlatform: true, keep: '', hiddenDirs, below: [open, { id: 'hub', dir: hub, template: 'hub', name: '我的总台' }, { id: 'hub.a', dir: at2('甲'), template: 'clip', name: '甲' }, { id: 'hub.b', dir: none, template: '', name: '散的' }, { id: 'code', dir: loose, template: '', name: '编程' }, { id: 'code.talk', dir: chat, template: 'talk', name: '聊天' }, { id: 'catbox.pub', dir: pub, template: '', name: '发布' }] });
    assert.deepEqual(nest.units.slice(1).map(u => [u.id, u.name, u.summary.totalBytes]), [['c:open', '公开', 1500], ['c:hub', '我的总台', 365], ['c:code', '编程', 58], ['rest', '', 3]]);
    assert.ok(nest.files.some(f => f.unit === 'self' && f.path.endsWith('发布/d.md')));
    // 看最底下那段：只有一块
    assert.deepEqual((await stats.collect({ root: repo, home: at2('甲', '乙'), template: 'clip', keep: '' })).units.map(u => [u.id, u.summary.totalBytes]), [['self', 130]]);
  } finally {
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('文档统计的归属和历史：按 uid 认、改名后接得上、忘掉时连上级本子一起清；模板归自己那一家；沿主线按提交日期；软链、无痕、跳过的目录两边口径一样；Git 失败一次不留着错的', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-doc-own-')), home = path.join(top, 'home'), repo = path.join(top, 'repo'), book = path.join(home, 'doc-sizes.json');
  const put = async (rel, n) => { const f = path.join(repo, ...rel.split('/')); await mkdir(path.dirname(f), { recursive: true }); await writeFile(f, typeof n === 'string' ? n : 'x'.repeat(n)); };
  const git = (date, ...a) => execFileSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=T', '-c', 'core.autocrlf=false', ...a], { cwd: repo, stdio: 'pipe', encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_DATE: '2026-12-01T12:00:00Z', GIT_COMMITTER_DATE: `${date}T12:00:00Z`, TZ: 'UTC' } }).trim();
  const commit = (date, msg) => { git(date, 'add', '-A'); git(date, 'commit', '-m', msg); };
  try {
    await mkdir(home, { recursive: true }); await mkdir(repo, { recursive: true });
    git('2026-12-20', 'init', '-b', 'main');
    await put('.gitignore', 'chats/\n');
    for (const [id, j, n] of [['hub', { suggests: ['clip'] }, 100], ['clip', {}, 50], ['one', { suggests: ['two'] }, 7], ['two', { suggests: ['one'] }, 9]]) { await put(`templates/${id}/template.json`, JSON.stringify(j)); await put(`templates/${id}/SKILL.md`, n); }
    await put('AGENTS.md', 1000); commit('2026-12-20', '1');
    // 支线上改小，24 日提交、26 日才并进主线：24 日那天看的是主线
    git('2026-12-24', 'checkout', '-q', '-b', 'side'); await put('AGENTS.md', 10); commit('2026-12-24', 'side');
    git('2026-12-24', 'checkout', '-q', 'main'); await put('big.md', 500); commit('2026-12-25', '2');
    git('2026-12-26', 'merge', '--no-ff', '-m', 'm', 'side');
    const oid = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: repo, input: 'AGENTS.md', encoding: 'utf8' }).trim();
    git('2026-12-27', 'update-index', '--add', '--cacheinfo', `120000,${oid},CLAUDE.md`); git('2026-12-27', 'commit', '-m', 'link');
    await put('chats/总台/AGENTS.md', 20); await put('chats/另外一段名字很长的剪辑/AGENTS.md', 30); await put('chats/tools/AGENTS.md', 40); await put('chats/双/AGENTS.md', 5);
    const at = (...x) => path.join(repo, 'chats', ...x);
    let day = '2026-12-28';
    const stats = createDocStats({ home, now: () => Date.parse(`${day}T12:00:00Z`) });
    const hub = { id: '总台', uid: 'u1', dir: at('总台'), template: 'hub', name: '总台' }, rest = [{ id: '剪', uid: 'u2', dir: at('另外一段名字很长的剪辑'), template: 'clip', name: '剪' }, { id: 'tools', uid: 'u3', dir: at('tools'), name: 'tools' }, { id: '双', uid: 'u4', dir: at('双'), template: 'two', name: '双' }];
    const nest = (chats, more = {}) => stats.collect({ root: repo, home: at('猫窝'), isPlatform: true, below: chats, ...more });
    const sizes = d => Object.fromEntries(d.units.map(u => [u.id, u.summary.totalBytes]));
    const got = await nest([rest[0], hub, ...rest.slice(1)]);
    // 一套模板归用最上面那个模板的那段；互相推荐的算一家；叫 tools 的对话照样列
    assert.deepEqual(sizes(got), { self: 510, 'c:u1': 170, 'c:u2': 30, 'c:u3': 40, 'c:u4': 21 });
    assert.deepEqual(got.units[0].series.map(p => [p.date, p.total]), [['2026-12-20', 1000], ['2026-12-25', 1500], ['2026-12-26', 510], ['2026-12-27', 510], ['2026-12-28', 510]]);

    // 盘上只有 uid；改了编号，历史接得上
    assert.ok(!/总台|tools/.test(await readFile(book, 'utf8')));
    day = '2027-01-06';
    const moved = await nest([{ ...hub, id: '新名字', name: '新名字' }, ...rest]), unit = moved.units.find(u => u.id === 'c:u1');
    assert.deepEqual([unit.name, unit.delta7d.mine], ['新名字', 0]);
    // 彻底删掉：上级本子里它那一块每一天都清
    await stats.forget(['u3']);
    assert.ok(!(await readFile(book, 'utf8')).includes('c:u3') && (await readFile(book, 'utf8')).includes('c:u2'));
    // 以前的记录少一类：当 0，别的照用；认不出的那天留着不动
    const kept = JSON.parse(await readFile(book, 'utf8')); delete kept.catbox['2026-12-28'].units['c:u1'].index; kept.catbox['2026-12-27'] = { old: 1 }; await writeFile(book, JSON.stringify(kept));
    const again = await nest([hub, ...rest]);
    assert.ok(again.units.find(u => u.id === 'c:u1').series.some(p => p.date === '2026-12-28' && p.mine === 20));
    assert.deepEqual(JSON.parse(await readFile(book, 'utf8')).catbox['2026-12-27'], { old: 1 });

    // 自己是仓库的对话，里面提交过的无痕目录，历史里也不算
    const own = path.join(top, 'own'), sub = path.join(own, '藏着');
    await mkdir(sub, { recursive: true }); await writeFile(path.join(own, 'AGENTS.md'), 'x'.repeat(8)); await writeFile(path.join(sub, 'a.md'), 'x'.repeat(777));
    for (const a of [['init', '-b', 'main'], ['add', '-A'], ['commit', '-m', '1']]) execFileSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=T', ...a], { cwd: own, stdio: 'pipe' });
    assert.ok((await stats.collect({ home: own, keep: '', hiddenDirs: [sub] })).units[0].series.every(p => p.total === 8));
  } finally { await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});

test('文档统计：取历史时 Git 有一步没做成，这次不画成 0，下次重新取', async () => {
  const repo = await mkdtemp(path.join(tmpdir(), 'catbox-doc-git-')), git = (date, ...a) => execFileSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=T', '-c', 'core.autocrlf=false', ...a], { cwd: repo, stdio: 'pipe', encoding: 'utf8', env: { ...process.env, GIT_COMMITTER_DATE: date } }).trim();
  try {
    git('', 'init', '-b', 'main');
    for (const [d, n] of [['2026-12-20', 100], ['2026-12-22', 200]]) { await writeFile(path.join(repo, 'AGENTS.md'), 'x'.repeat(n)); git(`${d}T12:00:00Z`, 'add', '-A'); git(`${d}T12:00:00Z`, 'commit', '-m', d); }
    const stats = createDocStats({ now: () => Date.parse('2026-12-23T12:00:00Z') }), days = async () => (await stats.collect({ root: repo, isPlatform: true, keep: '' })).units[0].series.map(p => p.total);
    // 头一个提交的目录对象暂时拿走：那一天的清单取不出来
    const oid = git('', 'rev-parse', 'HEAD~1^{tree}'), at = path.join(repo, '.git', 'objects', oid.slice(0, 2), oid.slice(2)), aside = path.join(repo, '.git', 'aside');
    await rename(at, aside);
    assert.deepEqual(await days(), [200, 200]);
    await rename(aside, at);
    assert.deepEqual(await days(), [100, 200, 200]);
  } finally { await rm(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});

test('文档统计：对话目录在仓库外不算进仓库；中文名认得出；每日记录并发不互相盖、无痕的不落盘、删掉的清掉、文件坏了不盖', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-doc-scope-'));
  const home = path.join(top, 'home'), repo = path.join(top, 'repo'), far = path.join(top, 'far'), book = path.join(home, 'doc-sizes.json');
  try {
    for (const d of [home, far, path.join(repo, '文档')]) await mkdir(d, { recursive: true });
    const git = (...a) => execFileSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=T', ...a], { cwd: repo, stdio: 'pipe' });
    await writeFile(path.join(repo, 'AGENTS.md'), 'a'.repeat(1000));
    await writeFile(path.join(repo, '文档', '说明.md'), 'b'.repeat(300));
    git('init', '-b', 'main'); git('add', '.'); git('commit', '-m', 'x');
    await writeFile(path.join(far, 'AGENTS.md'), 'c'.repeat(20));
    const stats = createDocStats({ home });
    const whole = await stats.collect({ root: repo, isPlatform: true, keep: '' });
    assert.deepEqual(whole.files.map(f => f.path), ['AGENTS.md', '文档/说明.md']);
    assert.equal(whole.files[1].tracked, true);
    assert.equal(whole.units[0].series.at(-1).total, 1300);

    const one = keep => stats.collect({ root: repo, home: far, keep });
    const out = await one('u1');
    assert.deepEqual(out.files.map(f => [f.path, f.tracked]), [['AGENTS.md', false]]);
    assert.equal(out.units[0].series.length, 1, '仓库的历史不算给它');
    await Promise.all(['u2', 'u3', 'u4'].map(one));
    assert.equal((await one('')).files.length, 1, '无痕对话照样看得到');
    const kept = async () => Object.keys(JSON.parse(await readFile(book, 'utf8'))).sort();
    assert.deepEqual(await kept(), ['u1', 'u2', 'u3', 'u4']);
    await stats.forget(['u2', 'nobody']);
    assert.deepEqual(await kept(), ['u1', 'u3', 'u4']);
    await writeFile(book, '{坏了');
    assert.equal((await one('u1')).files.length, 1);
    assert.equal(await readFile(book, 'utf8'), '{坏了');
  } finally { await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});

test('文档 › 大小 页面在中英文与 390px 窄屏下正常渲染趋势图，无中文残留与横向溢出', { timeout: 60000, skip }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-doc-size-ui-'));
  const home = path.join(top, 'home'), chats = path.join(top, 'chats');
  for (const d of [home, chats]) await mkdir(d, { recursive: true });
  await writeFile(path.join(home, 'roots.json'), '[]');
  // 看的是自己造的仓库（隔几天提交过三次），不看真仓库：导出的仓库只有一个提交，画不出曲线
  const repo = path.join(top, 'repo'), put = async (rel, n) => { const f = path.join(repo, ...rel.split('/')); await mkdir(path.dirname(f), { recursive: true }); await writeFile(f, 'x'.repeat(n)); };
  await mkdir(path.join(chats, '猫窝'), { recursive: true }); await writeFile(path.join(chats, '猫窝', 'AGENTS.md'), 'x'.repeat(800));
  await mkdir(path.join(repo, 'platform'), { recursive: true });
  const git = (days, ...a) => { const at = new Date(Date.now() - days * 86400e3).toISOString(); execFileSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=T', ...a], { cwd: repo, stdio: 'pipe', env: { ...process.env, GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: at } }); };
  git(25, 'init', '-b', 'main');
  for (const [days, n] of [[25, 3000], [12, 9000], [3, 7000]]) { await put('AGENTS.md', n); await put('platform/docs/a.md', n * 2); await put('skills/one/SKILL.md', n + 500); git(days, 'add', '-A'); git(days, 'commit', '-m', `${days}`); }
  const box = createCatbox({
    home,
    selfDir: plat,
    devOptions: { selfDir: path.join(repo, 'platform') },
    chatsDir: chats,
    catboxDir: path.join(chats, '猫窝'),
    templatesDir: path.join(top, 'empty-tpls'),
    agentOptions: { models: async () => ({}) },
  });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${box.server.address().port}`;
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();
  try {
    // 1. 中文界面点击「文档」子页
    await page.goto(`${base}/raw/catbox/tabs/context/index.html?id=catbox&lang=zh&view=size`);
    await page.waitForSelector('.doc-chart-card .doc-kind-row', { timeout: 15000 });
    const zhCheck = await page.evaluate(() => ({
      first: document.querySelector('#pane-size .doc-card')?.classList.contains('doc-chart-card'),
      kinds: [...document.querySelectorAll('.doc-kind-row')].map(r => r.dataset.kind),
      overflow: document.documentElement.scrollWidth > window.innerWidth,
      activeTab: document.querySelector('#subtabs [aria-selected="true"]')?.dataset.tab,
    }));
    assert.equal(zhCheck.activeTab, 'size');
    assert.equal(zhCheck.first, true, '图在最上面');
    assert.ok(zhCheck.kinds.includes('agents') && zhCheck.kinds.includes('docs'), zhCheck.kinds.join());
    assert.equal(zhCheck.overflow, false, '中文 390px 窄屏不应横向溢出');

    // 两组各一张图；每一类是什么写在小字里，窄屏也不截断
    assert.equal(await page.$$eval('.doc-panel', x => x.length), 2);
    assert.deepEqual(await page.$$eval('.doc-kind-name small', x => x.filter(e => !e.textContent || e.scrollWidth > e.clientWidth).map(e => e.textContent)), []);

    // 点一类：大数、图都只剩它，再点放开
    await page.click('.doc-kind-row[data-kind="agents"]');
    const only = await page.evaluate(() => ({ big: document.querySelector('.doc-big').textContent, row: document.querySelector('[data-kind="agents"] .doc-size').textContent }));
    assert.equal(only.big, only.row);
    // 回得来：图上面、那几行上面都有「看全部」，返回键也退得回来，再点一次那行也行
    const all = () => page.evaluate(() => ({ on: document.querySelectorAll('.doc-kind-row[aria-pressed="true"]').length, back: document.querySelectorAll('.doc-back').length }));
    assert.deepEqual(await all(), { on: 1, back: 2 });
    for (const out of [() => page.click('.doc-stat .doc-back'), () => page.click('.doc-svg-wrap + .doc-back'), () => page.evaluate(() => window.catboxPageBack()), () => page.click('.doc-kind-row[data-kind="agents"]')]) {
      await out();
      assert.deepEqual(await all(), { on: 0, back: 0 });
      await page.click('.doc-kind-row[data-kind="agents"]');
    }
    await page.click('.doc-stat .doc-back');
    assert.equal(await page.evaluate(() => window.catboxPageBack()), false, '已经在全部：返回键不归这里管');

    // 建一段下级对话：分成本身、最上层一段对话一块，各带大小；点哪块整页只看哪块，再点回全部
    const kid = path.join(chats, '下级');
    await mkdir(path.join(kid, '.catbox'), { recursive: true });
    await writeFile(path.join(kid, '.catbox', 'chat.json'), JSON.stringify({ id: 'kid', name: '下级' }));
    await writeFile(path.join(kid, 'AGENTS.md'), '# 下级对话自己的'.repeat(900));
    assert.equal((await page.request.post(`${base}/api/tree/add`, { headers: { 'X-Catbox': '1' }, data: { dir: kid, name: '下级' } })).ok(), true);
    const { nodes } = await (await page.request.get(`${base}/api/tree`)).json(), key = `c:${nodes.find(n => n.name === '下级').uid}`;
    await page.reload();
    await page.waitForSelector(`.doc-units [data-key="${key}"]`);
    const bar = await page.$$eval('.doc-units .doc-seg-btn', bs => bs.map(b => [b.dataset.key, b.getAttribute('aria-pressed')]));
    assert.deepEqual(bar[0], ['self', 'true'], '没有合起来的「全部」，打开先看本身');
    assert.ok(bar.slice(1).every(([k, on]) => (k === key || k === 'rest') && on === 'false'), bar.join());
    const big = () => page.$$eval('.doc-big', x => x.at(-1).textContent), sizeOf = key => page.$eval(`.doc-units [data-key="${key}"] b`, x => x.textContent);
    for (const k of [key, 'self', key]) {
      await page.click(`.doc-units [data-key="${k}"]`);
      assert.equal(await big(), await sizeOf(k), `${k}：大数跟着换`);
    }
    assert.notEqual(await sizeOf('self'), await sizeOf(key));
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    await page.click('.doc-units [data-key="self"]');

    // 别处改了文档：自己换上新的数
    const was = await sizeOf(key);
    await writeFile(path.join(kid, 'AGENTS.md'), '# 下级对话自己的'.repeat(3000));
    const two = path.join(chats, '又一段');
    await mkdir(path.join(two, '.catbox'), { recursive: true }); await writeFile(path.join(two, '.catbox', 'chat.json'), JSON.stringify({ id: 'two', name: '又一段' }));
    await page.request.post(`${base}/api/tree/add`, { headers: { 'X-Catbox': '1' }, data: { dir: two, name: '又一段' } });
    await page.waitForFunction(([k, w]) => document.querySelector(`.doc-units [data-key="${k}"] b`).textContent !== w, [key, was]);

    // 图不压扁；按住拖着换日期时还是同一张图
    const same = await page.evaluate(() => {
      const svg = document.querySelector('.doc-svg'), b = svg.getBoundingClientRect(), v = svg.viewBox.baseVal;
      const at = x => new PointerEvent('pointerdown', { clientX: b.left + x, bubbles: true, pointerId: 1 });
      const dates = [60, b.width * 0.6].map(x => { try { svg.dispatchEvent(at(x)); } catch { /* 造的事件抓不住指针 */ } return document.querySelector('.doc-tip-date').textContent; });
      return { kept: document.contains(svg), dates, ratio: (b.width / v.width) / (b.height / v.height) };
    });
    assert.equal(same.kept, true);
    assert.notEqual(same.dates[0], same.dates[1]);
    assert.ok(Math.abs(same.ratio - 1) < 0.05, `横竖比例 ${same.ratio}`);

    // 换时间范围、开关图例都在原地换，不跳回页面顶上
    for (const pick of ['.doc-chart-card .doc-seg-btn[aria-pressed="false"]', '.doc-chart-card .doc-seg-btn[aria-pressed="false"]', '.doc-kind-row', '.doc-kind-row']) {
      const [was, now, max] = await page.evaluate(sel => {
        const b = document.querySelector(sel); b.scrollIntoView({ block: 'start' });
        const pos = () => (function up(e) { return e ? e.scrollTop + up(e.parentElement) : 0; })(document.querySelector('.doc-chart-card'));
        const was = pos(); b.click(); void document.body.offsetHeight;
        const end = (function up(e) { return e ? e.scrollHeight - e.clientHeight + up(e.parentElement) : 0; })(document.scrollingElement);
        return [was, pos(), end];
      }, pick);
      assert.ok(was > 0 && Math.abs(now - Math.min(was, max)) < 60, `${pick}：${was} → ${now}，页面最多滚到 ${max}`);   // 换完内容短了，滚到底为止
    }

    // 读过以后切走再切回来时断了：画上回的，不一直转圈
    await page.click('#subtabs [data-tab="rules"]');
    await page.route('**/api/dev/docs*', r => r.abort());
    await page.click('#subtabs [data-tab="size"]');
    await page.waitForSelector('.doc-kind-row', { timeout: 5000 });
    assert.equal(await page.$('#pane-size .cb-loading'), null);
    await page.unroute('**/api/dev/docs*');

    // 2. 英文界面 390px 窄屏检查无残留中文（跳过 translate="no" 用户路径）且无横向溢出
    await page.goto(`${base}/raw/catbox/tabs/context/index.html?id=catbox&lang=en&view=size`);
    await page.waitForSelector('.doc-kind-row', { timeout: 15000 });

    const enCheck = await page.evaluate(() => {
      const hasHan = [];
      const walk = node => {
        if (node.nodeType === 1) {
          if (node.getAttribute('translate') === 'no' || node.hidden) return;
          for (const c of node.childNodes) walk(c);
        } else if (node.nodeType === 3) {
          const t = node.textContent.trim();
          if (/[\u4e00-\u9fff]/.test(t)) hasHan.push(t);
        }
      };
      walk(document.body);
      return {
        hasHan,
        overflow: document.documentElement.scrollWidth > window.innerWidth,
        tabText: document.querySelector('#subtabs [data-tab="size"]')?.textContent?.trim(),
      };
    });
    assert.deepEqual(enCheck.hasHan, [], `英文界面不应残留中文: ${enCheck.hasHan.join(', ')}`);
    assert.equal(enCheck.overflow, false, '英文 390px 窄屏不应横向溢出');
    assert.equal(enCheck.tabText, 'Size');
  } finally {
    await ctx.close();
    box.server.closeAllConnections?.();
    await new Promise(r => box.server.close(r));
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
