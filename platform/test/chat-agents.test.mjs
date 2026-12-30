// 对话的 AGENTS.md 放哪（core/chat-agents.mjs）和把旧的 .catbox/context.md 挪过去（bin/chat-agents-migrate.mjs）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { lstat, mkdir, mkdtemp, readFile, readlink, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { chatAgentsFile, ensureChatAgents, excludeCatboxInGit } from '../core/chat-agents.mjs';
// 迁移脚本的备份照原来的绝对路径摆（Windows 盘符变成一层目录）
const bakOf = (dir, file) => { const { root } = path.parse(file); return path.join(dir, root.replace(/[:\\/]/g, ''), file.slice(root.length)); };

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const run = promisify(execFile);

test('独立 Git 仓库并发挂载子目录时保留排除规则，按目录名中的方括号精确匹配', async () => {
  const repo = await mkdtemp(path.join(tmpdir(), 'catbox-exclude-'));
  try {
    const git = (...args) => run('git', args, { cwd: repo });
    await git('init', '-q');
    const exclude = path.join(repo, '.git', 'info', 'exclude');
    const original = '# existing rule\n/ignored/';
    await writeFile(exclude, original);
    const names = ['资料 [第一章]', '草稿 [1]', '并发甲', '并发乙', '并发丙'];
    const dirs = names.map(name => path.join(repo, name));
    for (const dir of dirs) {
      await mkdir(path.join(dir, '.catbox'), { recursive: true });
      await writeFile(path.join(dir, '.catbox', 'AGENTS.md'), '# test\n');
    }
    assert.deepEqual(await Promise.all(dirs.map(dir => excludeCatboxInGit(dir))), names.map(() => true));
    const rules = await readFile(exclude, 'utf8');
    assert.ok(rules.startsWith(`${original}\n`));
    assert.equal(rules.trimEnd().split('\n').length, names.length + 2);
    assert.deepEqual(await Promise.all(dirs.map(dir => excludeCatboxInGit(dir))), names.map(() => false));
    assert.equal(await readFile(exclude, 'utf8'), rules);
    for (const name of names) await git('check-ignore', '--quiet', '--', `${name}/.catbox/AGENTS.md`);
    await assert.rejects(git('check-ignore', '--quiet', '--', '草稿 1/.catbox/AGENTS.md'), { code: 1 });
  } finally { await rm(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});

test('放法：对话总目录下的放根上并软链 CLAUDE.md、GEMINI.md；在外面的或自己是 Git 仓库的放 .catbox/', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'chat-agents-'));
  try {
    const chats = path.join(top, 'chats'), a = path.join(chats, '甲'), repo = path.join(chats, '仓库'), far = path.join(top, 'outside');
    await mkdir(path.join(repo, '.git'), { recursive: true });
    assert.equal(chatAgentsFile(chats, chats), path.join(chats, 'AGENTS.md'));
    assert.equal(chatAgentsFile(a, chats), path.join(a, 'AGENTS.md'));
    assert.equal(chatAgentsFile(repo, chats), path.join(repo, '.catbox', 'AGENTS.md'));
    assert.equal(chatAgentsFile(far, chats), path.join(far, '.catbox', 'AGENTS.md'));
    assert.equal(chatAgentsFile(a, ''), path.join(a, '.catbox', 'AGENTS.md'), '没有对话总目录时一律放 .catbox/');
    await ensureChatAgents(a, chats, '甲');
    assert.equal(await readFile(path.join(a, 'AGENTS.md'), 'utf8'), '# 甲\n');
    for (const n of ['CLAUDE.md', 'GEMINI.md']) assert.equal(await readlink(path.join(a, n)), 'AGENTS.md');
    await writeFile(path.join(a, 'AGENTS.md'), '# 甲\n\n## 现状\n- 写过了\n');
    await ensureChatAgents(a, chats, '甲');
    assert.match(await readFile(path.join(a, 'AGENTS.md'), 'utf8'), /写过了/, '已有的不覆盖');
    await ensureChatAgents(repo, chats, '仓库');
    assert.ok(existsSync(path.join(repo, '.catbox', 'AGENTS.md')));
    assert.equal(existsSync(path.join(repo, 'AGENTS.md')) || existsSync(path.join(repo, 'CLAUDE.md')), false, '仓库根上不动');
  } finally { await rm(top, { recursive: true, force: true }); }
});

test('迁移：默认空跑不动文件；--write 挪到该放的地方、改 docs/ 路径、换软链、合并已有的、备份原样', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'chat-agents-mig-'));
  try {
    const chats = path.join(top, 'chats'), plain = path.join(chats, '普通'), linked = path.join(chats, '软链'), merged = path.join(chats, '合并'), repo = path.join(chats, '仓库'), far = path.join(top, 'outside'), bak = path.join(top, 'bak');
    for (const d of [chats, plain, linked, merged, repo, far]) await mkdir(path.join(d, '.catbox'), { recursive: true });
    await mkdir(path.join(repo, '.git'));
    await writeFile(path.join(chats, 'AGENTS.md'), '# 机制说明\n');
    await writeFile(path.join(chats, '.catbox', 'context.md'), '# 共享\n\n## 规范\n- 一律中文\n');
    await writeFile(path.join(chats, '.catbox', 'roots.json'), JSON.stringify([{ id: 'far', dir: far }]));
    await writeFile(path.join(plain, '.catbox', 'context.md'), '# 普通\n\n## 资料\n- 档案 — docs/档案.md — 写稿时\n- 另一份 — `.catbox/docs/b.md`\n');
    await writeFile(path.join(top, 'platform-guide.md'), '# 平台\n');
    await symlink(path.join(top, 'platform-guide.md'), path.join(linked, 'AGENTS.md'));
    await writeFile(path.join(linked, '.catbox', 'context.md'), '# 软链\n');
    await writeFile(path.join(merged, 'AGENTS.md'), '# 合并\n\n已有的规矩\n');
    await writeFile(path.join(merged, '.catbox', 'context.md'), '# 合并\n\n## 现状\n- 新的\n');
    await writeFile(path.join(repo, 'AGENTS.md'), '# 代码规矩\n');
    await writeFile(path.join(repo, '.catbox', 'context.md'), '# 仓库\n\n见 docs/a.md\n');
    await writeFile(path.join(far, '.catbox', 'context.md'), '# 外面\n');
    const cli = (...a) => run(process.execPath, [path.join(plat, 'bin', 'chat-agents-migrate.mjs'), '--chats', chats, '--backup', bak, ...a]);

    const dry = (await cli()).stdout;
    assert.match(dry, /空跑：要改 6 段/);
    assert.ok(existsSync(path.join(plain, '.catbox', 'context.md')) && !existsSync(path.join(plain, 'AGENTS.md')), '空跑不动文件');

    const out = (await cli('--write')).stdout;
    assert.match(out, /改了 6 段/);
    assert.equal(await readFile(path.join(chats, 'AGENTS.md'), 'utf8'), '# 共享\n\n## 规范\n- 一律中文\n', '对话总目录那份换掉');
    assert.equal(await readFile(path.join(plain, 'AGENTS.md'), 'utf8'), '# 普通\n\n## 资料\n- 档案 — .catbox/docs/档案.md — 写稿时\n- 另一份 — `.catbox/docs/b.md`\n', '根上的 docs/ 改成 .catbox/docs/，已经写对的不重复');
    for (const n of ['CLAUDE.md', 'GEMINI.md']) assert.equal(await readlink(path.join(plain, n)), 'AGENTS.md');
    assert.equal((await lstat(path.join(linked, 'AGENTS.md'))).isSymbolicLink(), false, '软链换成真文件');
    assert.equal(await readFile(path.join(top, 'platform-guide.md'), 'utf8'), '# 平台\n', '软链指向的那份不动');
    assert.equal(await readFile(path.join(merged, 'AGENTS.md'), 'utf8'), '# 合并\n\n已有的规矩\n\n## 现状\n- 新的\n');
    assert.equal(await readFile(path.join(repo, 'AGENTS.md'), 'utf8'), '# 代码规矩\n', '仓库根上的不动');
    assert.equal(await readFile(path.join(repo, '.catbox', 'AGENTS.md'), 'utf8'), '# 仓库\n\n见 docs/a.md\n', '.catbox/ 里的 docs/ 路径照旧');
    assert.ok(existsSync(path.join(far, '.catbox', 'AGENTS.md')), 'roots.json 里登记在外面的也挪');
    for (const d of [chats, plain, linked, merged, repo, far]) assert.equal(existsSync(path.join(d, '.catbox', 'context.md')), false);
    assert.equal(await readFile(bakOf(bak, path.join(merged, 'AGENTS.md')), 'utf8'), '# 合并\n\n已有的规矩\n', '合并前原样备份');
    assert.match((await cli()).stdout, /没有要改的对话/, '再跑没有要改的');
  } finally { await rm(top, { recursive: true, force: true }); }
});

test('迁移：对话总目录可由 CATBOX_CHATS 环境变量给，不传 --chats 也扫对目录', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'chat-agents-env-'));
  try {
    const chats = path.join(top, 'chats'), one = path.join(chats, '甲'), bak = path.join(top, 'bak');
    await mkdir(path.join(one, '.catbox'), { recursive: true });
    await mkdir(path.join(chats, '.catbox'), { recursive: true });
    await writeFile(path.join(chats, '.catbox', 'roots.json'), '[]');
    await writeFile(path.join(one, '.catbox', 'context.md'), '# 甲\n');
    const cli = (...a) => run(process.execPath, [path.join(plat, 'bin', 'chat-agents-migrate.mjs'), '--backup', bak, ...a], { env: { ...process.env, CATBOX_CHATS: chats } });
    assert.match((await cli()).stdout, /空跑：要改 1 段/, '认 CATBOX_CHATS 指向的目录');
    assert.match((await cli('--write')).stdout, /改了 1 段/);
    assert.equal(await readFile(path.join(one, 'AGENTS.md'), 'utf8'), '# 甲\n');
    // 再跑一遍：一段都没得改，不提备份、也不建备份目录
    await rm(bak, { recursive: true, force: true });
    const again = (await cli('--write')).stdout;
    assert.match(again, /没有要改的对话/);
    assert.doesNotMatch(again, /备份/);
    assert.equal(existsSync(bak), false);
  } finally { await rm(top, { recursive: true, force: true }); }
});

test('同一段对话经软链写成两种路径（roots.json 里登记的是软链那条）：放哪认成一样；迁移只迁一次、不崩', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-agents-link-'));
  try {
    const realTop = path.join(top, 'real'), link = path.join(top, 'link');
    const chats = path.join(realTop, 'chats'), bak = path.join(top, 'bak');
    await mkdir(path.join(chats, 'media', '.catbox'), { recursive: true });
    await symlink(realTop, link);
    await writeFile(path.join(chats, 'media', '.catbox', 'context.md'), '# 自媒体\n\n- 一条规矩\n');
    await mkdir(path.join(chats, '.catbox'), { recursive: true });
    await writeFile(path.join(chats, '.catbox', 'roots.json'), JSON.stringify([{ id: 'media', dir: path.join(link, 'chats', 'media') }]));
    // 平台拿软链那条路径问放哪：跟真实路径一样放根上
    assert.equal(chatAgentsFile(path.join(link, 'chats', 'media'), chats), path.join(link, 'chats', 'media', 'AGENTS.md'));
    const r = await run(process.execPath, [path.join(plat, 'bin', 'chat-agents-migrate.mjs'), '--chats', chats, '--backup', bak, '--write']);
    assert.equal((r.stdout.match(/context\.md/g) || []).length >= 1, true, r.stdout);
    assert.match(await readFile(path.join(chats, 'media', 'AGENTS.md'), 'utf8'), /一条规矩/);
    assert.equal(existsSync(path.join(chats, 'media', '.catbox', 'context.md')), false);
  } finally { await rm(top, { recursive: true, force: true }); }
});

test('给人看的路径：只把开头的家目录换成 ~，中间碰巧含着家目录的（/private/tmp/…）不换', async () => {
  const { tildify } = await import('../lib/home.mjs');
  assert.equal(tildify('/tmp/u/CatBox', '/tmp/u'), '~/CatBox');
  assert.equal(tildify('/tmp/u', '/tmp/u'), '~');
  assert.equal(tildify('/private/tmp/u/CatBox', '/tmp/u'), '/private/tmp/u/CatBox');
  assert.equal(tildify('/tmp/u2/x', '/tmp/u'), '/tmp/u2/x', '名字前缀一样的别的目录不换');
  assert.equal(tildify('C:\\Users\\a\\CatBox', 'C:\\Users\\a'), '~\\CatBox');
});

test('起来时自动搬长期上下文：老版本登记在运行数据目录、在对话总目录外面的也搬；只搬一次；退回老版本能放回去，搬完又改过的留着', async t => {
  const { moveOnce, putAgentsBack, agentsBackup } = await import('../core/agents-move.mjs');
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-move-')); t.after(() => rm(top, { recursive: true, force: true })); const chatsDir = path.join(top, 'chats'), home = path.join(top, 'home'), dataDir = path.join(chatsDir, '.catbox'), out = path.join(top, '外面'), at = { chatsDir, home, dataDir };
  for (const [d, s] of [[path.join(chatsDir, '甲'), '# 甲\n蓝色\n'], [path.join(chatsDir, '乙'), '红色\n'], [out, '绿色\n']]) { await mkdir(path.join(d, '.catbox'), { recursive: true }); await writeFile(path.join(d, '.catbox', 'context.md'), s); }
  await mkdir(home); await writeFile(path.join(home, 'roots.json'), JSON.stringify([{ id: 'w', dir: out }])); await writeFile(path.join(chatsDir, '乙', 'AGENTS.md'), '# 乙\n');
  const read = (...p) => readFile(path.join(...p), 'utf8');
  assert.equal((await moveOnce(at)).length, 3); assert.equal(await read(out, '.catbox', 'AGENTS.md'), '绿色\n'); assert.equal(await read(chatsDir, '乙', 'AGENTS.md'), '# 乙\n\n红色\n'); assert.deepEqual(await moveOnce(at), []);
  await writeFile(path.join(out, '.catbox', 'AGENTS.md'), '绿色\n后来加的\n'); assert.equal(await putAgentsBack(home), true);
  assert.deepEqual([await read(chatsDir, '甲', '.catbox', 'context.md'), await read(out, '.catbox', 'context.md'), await read(chatsDir, '乙', 'AGENTS.md'), await read(out, '.catbox', 'AGENTS.md')], ['# 甲\n蓝色\n', '绿色\n', '# 乙\n', '绿色\n后来加的\n']);
  const { existsSync } = await import('node:fs'); assert.equal(existsSync(path.join(chatsDir, '甲', 'AGENTS.md')), false); assert.equal(existsSync(agentsBackup(home)), false);
});

test('搬长期上下文：换好了、原件没删掉的，下次只补删，不再接一遍；退回还是原来的样子', { skip: process.platform === 'win32' && 'Windows 上改权限拦不住删除' }, async t => {
  const { moveOnce, putAgentsBack } = await import('../core/agents-move.mjs'), { chmod } = await import('node:fs/promises');
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-move-')), chatsDir = path.join(top, 'chats'), home = path.join(top, 'home'), at = { chatsDir, home, dataDir: path.join(chatsDir, '.catbox') }, d = path.join(chatsDir, '甲'), box = path.join(d, '.catbox');
  t.after(async () => { await chmod(box, 0o755).catch(() => {}); await rm(top, { recursive: true, force: true }); });
  await mkdir(box, { recursive: true }); await mkdir(home); await writeFile(path.join(box, 'context.md'), '红色\n'); await writeFile(path.join(d, 'AGENTS.md'), '# 甲\n'); await chmod(box, 0o555);
  for (let i = 0; i < 3; i++) assert.ok((await moveOnce(at))[0].error);
  assert.equal(await readFile(path.join(d, 'AGENTS.md'), 'utf8'), '# 甲\n\n红色\n'); await writeFile(path.join(d, 'AGENTS.md'), '# 甲\n\n红色\n后来加的\n');
  await chmod(box, 0o755); assert.equal((await moveOnce(at))[0].how, '补删原件'); assert.equal(await readFile(path.join(d, 'AGENTS.md'), 'utf8'), '# 甲\n\n红色\n后来加的\n'); assert.deepEqual(await moveOnce(at), []);
  await writeFile(path.join(d, 'AGENTS.md'), '# 甲\n\n红色\n'); assert.equal(await putAgentsBack(home), true); assert.equal(await readFile(path.join(d, 'AGENTS.md'), 'utf8'), '# 甲\n');
});

test('搬长期上下文：一段搬不动不挡别的，下次再试；外置盘没插的插上后再搬；恢复归档的当场搬', async t => {
  const { moveOnce, moveBack, moveAgents } = await import('../core/agents-move.mjs');
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-move-')); t.after(() => rm(top, { recursive: true, force: true })); const chatsDir = path.join(top, 'chats'), home = path.join(top, 'home'), at = { chatsDir, home, dataDir: path.join(chatsDir, '.catbox') }, disk = path.join(top, '外置盘');
  const old = async (d, s) => { await mkdir(path.join(d, '.catbox'), { recursive: true }); await writeFile(path.join(d, '.catbox', 'context.md'), s); }, has = (...p) => existsSync(path.join(...p));
  await mkdir(home); await writeFile(path.join(home, 'roots.json'), JSON.stringify([{ id: 'w', dir: disk }])); await mkdir(path.join(chatsDir, 'a', '.catbox', 'context.md'), { recursive: true }); await old(path.join(chatsDir, 'b'), '乙\n');
  let got = await moveOnce(at); assert.deepEqual(got.map(x => !!x.error), [true, false]); assert.ok(has(chatsDir, 'b', 'AGENTS.md'));
  await old(disk, '盘里的\n'); await rm(path.join(chatsDir, 'a', '.catbox', 'context.md'), { recursive: true }); await old(path.join(chatsDir, 'a'), '甲\n'); got = await moveOnce(at); assert.equal(got.filter(x => !x.error).length, 2); assert.ok(has(disk, '.catbox', 'AGENTS.md') && has(chatsDir, 'a', 'AGENTS.md')); assert.deepEqual(await moveOnce(at), []);
  await old(path.join(chatsDir, 'c'), '丙\n'); await moveBack({ ...at, dir: path.join(chatsDir, 'c') }); assert.ok(has(chatsDir, 'c', 'AGENTS.md')); assert.deepEqual(await moveAgents({ chatsDir, backup: path.join(top, 'x') }), []);
});
