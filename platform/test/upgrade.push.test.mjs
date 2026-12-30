// 由 Agent 更新猫窝：摸清事实、留原样、交给 Agent、自己核对；做不成换一家、退回原样；重启后不对劲由它接着修，修不好才退。公开仓库用本机仓库代替，Agent 是替身。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { back, finish } from '../bin/self-update.mjs';
import { run } from '../bin/upgrade.mjs';
import { createSelfUpdate, runFile } from '../core/self-update.mjs';
import { guideOf, handCommand, readState, setState, stateFile, taskText } from '../core/upgrade.mjs';
import { createCatbox } from '../server.mjs';
import { openBrowser } from './_browser.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
process.env.CATBOX_TEST = '1'; process.env.CATBOX_PORT = '1';   // 收尾喊主服务的那一声不能喊到正式版
const browser = await openBrowser(); test.after(() => browser?.close());
const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' }; for (const k of Object.keys(env)) if (/^GIT_(DIR|WORK_TREE|INDEX_FILE|PREFIX)$/.test(k)) delete env[k];
const g = (dir, ...a) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', ...a], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const put = async (dir, f, text) => { await mkdir(path.dirname(path.join(dir, f)), { recursive: true }); await writeFile(path.join(dir, f), text); }, text = (...p) => readFile(path.join(...p), 'utf8');
const release = async (src, tag, files) => { for (const [f, t] of Object.entries(files)) await put(src, f, t); g(src, 'add', '-A'); g(src, 'commit', '-qm', tag); g(src, 'tag', '-a', tag, '-m', tag); };
const truncateFile = async (dir, f, n) => { await writeFile(path.join(dir, f), ''); await truncate(path.join(dir, f), n); };
async function world(t) {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-upgrade-')), src = path.join(top, 'src'), root = path.join(top, 'CatBox'), home = path.join(top, 'home'); t.after(() => rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  await mkdir(src); await mkdir(home); g(src, 'init', '-q', '-b', 'main'); g(src, 'config', 'core.autocrlf', 'false');
  await release(src, 'v0.0.9', { 'platform/a.txt': 'one\n', 'INSTALL.md': '老说明\n' });
  execFileSync('git', ['clone', '-q', '-c', 'core.autocrlf=false', '-c', 'user.name=t', '-c', 'user.email=t@example.com', src, root], { env, stdio: 'ignore' });
  g(root, 'config', `url.${src.replaceAll('\\', '/')}.insteadOf`, 'https://github.com/guigulaoshi/catbox.git'); g(root, 'remote', 'set-url', 'origin', 'https://github.com/guigulaoshi/catbox.git');
  await release(src, 'v0.0.10', { 'platform/a.txt': 'two\n', 'platform/new.txt': 'new\n', 'INSTALL.md': '新说明\n' });
  const start = async (hands = [{ id: 'claude' }, { id: 'codex' }]) => setState(home, { phase: 'look', was: (await readState(home))?.phase || '', hands, hand: hands[0], lang: 'zh' });
  return { top, src, root, home, start, up: path.join(home, 'upgrade') };
}
// 替身 Agent：照 fn 做事，把回的写进 result.json
const agent = (w, fn, calls = []) => async (command, prompt, { env: e }) => { calls.push(command.split(' ')[0]); const got = await fn({ task: await text(w.up, 'task.md'), env: e }); if (got) await writeFile(path.join(w.up, 'result.json'), JSON.stringify(got)); return '说了几句'; };
// 照规矩合：先提交本地改动，冲突两边都留
const merge = async root => { if (g(root, 'status', '--porcelain', '-uno')) g(root, 'commit', '-qam', '我的改动'); try { g(root, 'merge', '-q', '--no-edit', 'v0.0.10'); } catch { await put(root, 'platform/a.txt', 'two+mine\n'); g(root, 'add', '-A'); g(root, 'commit', '-qm', '合好'); } };

test('本地改过、有冲突、有同名文件的也能升：Agent 看得到事实和新版的说明；做完平台核对过才往下走', async t => {
  const w = await world(t); await put(w.root, 'platform/a.txt', 'mine\n'); await put(w.root, 'platform/new.txt', '我自己的\n'); await w.start(); let went = 0, seen;
  const got = await run({ ...w, next: async () => { went++; }, runner: agent(w, async ({ env: e }) => {
    seen = { facts: JSON.parse(await text(w.up, 'survey.json')), guide: await text(w.up, 'guide.md'), env: e }; await writeFile(path.join(w.up, 'plan.md'), '方案'); await rm(path.join(w.root, 'platform/new.txt')); await merge(w.root);
    return { status: 'ok', summary: '升好了', after: ['看一眼'] };
  }) });
  assert.deepEqual([got, went], ['ok', 1]); const [r] = seen.facts.repos; assert.deepEqual([r.version, r.tag, r.localChanges.length, r.untrackedInTheWay, r.upToDate, r.mergesCleanly], ['v0.0.9', 'v0.0.10', 1, ['platform/new.txt'], false, false], '没提交的改动会冲突也算');
  assert.equal(seen.guide.trim(), '新说明', '照新版带的说明，不照本机老的'); assert.equal(seen.env.CATBOX_HOME, w.home); assert.equal(await text(w.root, 'platform/a.txt'), 'two+mine\n');
  const f = JSON.parse(await text(runFile(w.home))); assert.deepEqual([f.phase, f.repos.length, f.repos[0].tag], ['applied', 1, 'v0.0.10']); const s = await readState(w.home); assert.deepEqual([s.phase, s.summary, s.after], ['wait', '升好了', ['看一眼']]); assert.equal(await text(s.kept[0].files[0].copy), '我自己的\n');
});

test('说做完了其实没换成：指出来再做一回；还不行换下一家；都不行退回原样，本地改动、同名文件都在', async t => {
  const w = await world(t); await put(w.root, 'platform/a.txt', 'mine\n'); await put(w.root, 'platform/new.txt', '我自己的\n'); const head = g(w.root, 'rev-parse', 'HEAD'); await w.start(); const calls = [], tasks = [];
  const got = await run({ ...w, next: async () => assert.fail('不该往下走'), runner: agent(w, async ({ task }) => { tasks.push(task); await put(w.root, 'platform/a.txt', '弄乱了\n'); await rm(path.join(w.root, 'platform/new.txt'), { force: true }); if (calls.length === 3) throw new Error('额度用完了'); return { status: 'ok', summary: '好了' }; }, calls) });
  assert.equal(got, 'failed'); assert.deepEqual(calls, ['claude', 'claude', 'codex']); assert.doesNotMatch(tasks[0], /上一次没做成/); assert.match(tasks[1], /上一次没做成：guigulaoshi\/catbox 还没换到 v0\.0\.10/);
  assert.equal(g(w.root, 'rev-parse', 'HEAD'), head); assert.equal(await text(w.root, 'platform/a.txt'), 'mine\n'); assert.equal(await text(w.root, 'platform/new.txt'), '我自己的\n');
  const f = JSON.parse(await text(runFile(w.home))); assert.equal(f.phase, 'failed'); assert.match(f.error, /Codex：额度用完了.*已经退回原来的样子/); assert.match(g(w.root, 'show', 'refs/catbox/failed-upgrade:platform/a.txt'), /弄乱了/, '换坏的样子留着好查');
});

test('要用户定的：不动代码，报进猫窝问；丢了本机提交的不算做完', async t => {
  const w = await world(t); await put(w.root, 'mine.txt', 'x'); g(w.root, 'add', '-A'); g(w.root, 'commit', '-qm', 'mine'); const head = g(w.root, 'rev-parse', 'HEAD'), sent = [];
  await w.start(); assert.equal(await run({ ...w, runner: agent(w, async () => ({ status: 'ask', question: '留你的还是用新版的？' })) }), 'ask'); assert.equal(g(w.root, 'rev-parse', 'HEAD'), head);
  const tell = createSelfUpdate({ root: w.root, home: w.home, report: async x => sent.push(x) }); await tell.reportFailure(); assert.match(sent[0].title, /要你定/); assert.match(sent[0].text, /留你的还是用新版的/); assert.match(sent[0].ask, /plan\.md/); assert.doesNotMatch(sent[0].text, /命令行 Agent/);
  await w.start([{ id: 'claude' }]); assert.equal(await run({ ...w, next: async () => assert.fail('丢了提交'), runner: agent(w, async () => { g(w.root, 'reset', '-q', '--hard', 'v0.0.10'); return { status: 'ok' }; }) }), 'failed'); assert.equal(g(w.root, 'rev-parse', 'HEAD'), head); assert.match((await readState(w.home)).error, /本机原来的提交不见了/);
});

test('停在半路（断电）再点：原样还是第一次留的那份，方案留着接着做', async t => {
  const w = await world(t); const head = g(w.root, 'rev-parse', 'HEAD'); await w.start([{ id: 'claude' }]);
  await run({ ...w, next: async () => {}, runner: agent(w, async () => { await writeFile(path.join(w.up, 'plan.md'), '第一次的方案'); await merge(w.root); return { status: 'ok' }; }) });
  // 当成换到一半就断了
  const s = await readState(w.home); await writeFile(stateFile(w.home), JSON.stringify({ ...s, phase: 'agent', look: '', pid: 0, pidAt: 0, at: 1 })); await rm(runFile(w.home)); await put(w.root, 'platform/a.txt', '半成品\n');
  const v = await createSelfUpdate({ root: w.root, home: w.home }).view(); assert.match(v.error, /停了，再点一次/);
  let plan; assert.equal(await run({ ...w, runner: agent(w, async () => { plan = await text(w.up, 'plan.md'); return { status: 'fail', summary: '修不了' }; }) }), 'failed'); assert.equal(plan, '第一次的方案'); assert.equal(g(w.root, 'rev-parse', 'HEAD'), head); assert.equal(await text(w.root, 'platform/a.txt'), 'one\n');
});

test('重启后不对劲：它接着修，修好照常收尾、做完重启后的几步；修不好退回原样；等的时候别人又改过的不退', async t => {
  const w = await world(t); await put(w.root, 'platform/a.txt', 'mine\n'); const head = g(w.root, 'rev-parse', 'HEAD'); t.after(() => { process.exitCode = 0; });
  const upgrade = async () => { await w.start([{ id: 'claude' }]); assert.equal(await run({ ...w, next: async () => {}, runner: agent(w, async () => { await merge(w.root); return { status: 'ok', summary: '换好了', after: ['装依赖'] }; }) }), 'ok'); };
  await upgrade(); let sickNow = '对话打不开：缺东西'; const starts = [], tasks = [];
  await finish({ ...w, start: async a => { starts.push(a.join(' ')); if (a[0] === 'restart') sickNow = ''; return 0; }, check: async () => sickNow, shell: async () => {}, runner: agent(w, async ({ task }) => { tasks.push(task); }) }); process.exitCode = 0;
  assert.deepEqual(starts, ['all --wait', 'restart']); assert.match(tasks[0], /出了问题：对话打不开：缺东西/); assert.equal(g(w.root, 'rev-parse', 'HEAD'), head); assert.equal(await text(w.root, 'platform/a.txt'), 'mine\n', '没提交的改动也回来了'); assert.match(JSON.parse(await text(runFile(w.home))).error, /已经自动退回/);

  await upgrade(); sickNow = '对话打不开：缺东西'; starts.length = tasks.length = 0; let shells = 0;
  await finish({ ...w, start: async a => { starts.push(a.join(' ')); return 0; }, check: async () => sickNow, shell: async ({ done }) => { if (!shells++) throw new Error('桌面外壳没换新：缺依赖'); await done(); }, runner: agent(w, async ({ task }) => { tasks.push(task); sickNow = ''; return { status: 'ok', summary: `第 ${tasks.length} 轮` }; }) });
  assert.deepEqual(starts, ['all --wait']); assert.equal(tasks.length, 3); assert.match(tasks[1], /- 装依赖/); assert.match(tasks[2], /桌面外壳没换新：缺依赖/); assert.equal(JSON.parse(await text(runFile(w.home))).phase, 'done'); const s = await readState(w.home); assert.deepEqual([s.phase, s.settled], ['done', 'done']); assert.match(s.summary, /换好了\n第 1 轮/); assert.equal(await text(w.root, 'platform/a.txt'), 'two+mine\n');

  await release(w.src, 'v0.0.11', { 'b.txt': 'b\n' }); await w.start([{ id: 'claude' }]); await run({ ...w, next: async () => {}, runner: agent(w, async () => { g(w.root, 'merge', '-q', '--no-edit', 'v0.0.11'); return { status: 'ok' }; }) });
  await finish({ ...w, start: async () => { await put(w.root, 'later.txt', 'x'); g(w.root, 'add', '-A'); g(w.root, 'commit', '-qm', '后来的'); return 0; }, check: async () => '主服务没起来', shell: async () => {}, runner: agent(w, async () => null) }); process.exitCode = 0;
  assert.ok(existsSync(path.join(w.root, 'later.txt'))); assert.match(JSON.parse(await text(runFile(w.home))).error, /没能自动退回/);
});

test('搬过的数据跟着退回去；备份目录外的拷贝不认；下一次更新把上次的整个留着', async t => {
  const w = await world(t), old = path.join(w.top, 'chats', 'context.md'); await put(w.top, 'chats/context.md', '记着的'); await w.start([{ id: 'claude' }]);
  const move = extra => agent(w, async () => { await merge(w.root); const copy = path.join(w.up, 'backup', 'context.md'); await writeFile(copy, await text(old)); await rm(old); await writeFile(path.join(w.up, 'moved.json'), JSON.stringify([{ from: old, copy }, ...extra])); await writeFile(path.join(w.up, 'plan.md'), '第一回'); return { status: 'fail', summary: '迁移以后不对' }; });
  assert.equal(await run({ ...w, runner: move([]) }), 'failed'); assert.equal(await text(old), '记着的'); assert.match((await readState(w.home)).error, /已经退回原来的样子/);
  await w.start([{ id: 'claude' }]); await run({ ...w, runner: move([{ from: path.join(w.top, 'x'), copy: path.join(w.src, 'INSTALL.md') }]) }); assert.equal(existsSync(path.join(w.top, 'x')), false); assert.equal(await text(old), '记着的'); assert.match((await readState(w.home)).error, /没放回去：.*x$/); assert.equal(await text(`${w.up}-last`, 'plan.md'), '第一回');
});

test('退到不认 uid 的旧版：服务停好以后，把换之前的那份记录放回去', async t => {
  const w = await world(t); t.after(() => { process.exitCode = 0; delete process.env.CATBOX_DATA; }); const data = process.env.CATBOX_DATA = path.join(w.top, 'data'); await mkdir(data);
  await w.start([{ id: 'claude' }]); await run({ ...w, next: async () => {}, runner: agent(w, async () => { await merge(w.root); return { status: 'ok' }; }) });
  await put(w.home, 'seen.json', '新'); await put(w.home, 'catbox.sqlite3-wal', '新'); await put(w.home, 'before-uid/seen.json', '旧'); await put(w.home, 'before-uid/state.json', '旧定时'); await put(w.home, 'before-uid/pins.json', '旧置顶'); let bad = '对话打不开'; const starts = [];
  await finish({ ...w, start: async a => { starts.push(a.join(' ')); if (a[0] === 'restart') { assert.equal(await text(w.home, 'seen.json'), '旧', '起之前就放好'); bad = ''; } return 0; }, check: async () => bad, shell: async () => {}, runner: agent(w, async () => null) });
  assert.deepEqual(starts, ['all --wait', 'stop', 'restart']); assert.deepEqual([await text(w.home, 'schedules/state.json'), await text(data, 'pins.json'), existsSync(path.join(w.home, 'catbox.sqlite3-wal')), existsSync(path.join(w.home, 'before-uid'))], ['旧定时', '旧置顶', false, false]);
});

test('没进 Git 的文件被 Agent 一起提交了：退回时放回来；换到一半的样子留成分支；目录里再多没跟踪的文件也认得出挡路的', async t => {
  const w = await world(t); await put(w.root, 'templates/mine/SKILL.md', '我的技能\n'); await put(w.root, 'platform/new.txt', '挡路的\n'); await put(w.root, '.git/info/exclude', 'platform/new.txt\n'); await w.start([{ id: 'claude' }]);
  await run({ ...w, runner: agent(w, async () => { assert.deepEqual(JSON.parse(await text(w.up, 'survey.json')).repos[0].untrackedInTheWay, ['platform/new.txt'], '忽略着的也算'); await rm(path.join(w.root, 'platform/new.txt')); g(w.root, 'add', '-A'); g(w.root, 'commit', '-qm', '都提交了'); await merge(w.root); await put(w.root, '别人刚写的.txt', 'x'); g(w.root, 'add', '-A'); g(w.root, 'commit', '-qm', '别的对话提交的'); return { status: 'fail', summary: '不行' }; }) });
  assert.equal(await text(w.root, 'templates/mine/SKILL.md'), '我的技能\n'); assert.equal(await text(w.root, 'platform/new.txt'), '挡路的\n');
  const { saved } = await readState(w.home); assert.equal(saved.length, 1); assert.equal(g(w.root, 'show', `${saved[0].split('：')[1]}:别人刚写的.txt`), 'x', '更新那阵子别处提交的还找得到');
});

test('上次的原样用完就作废：收尾成功以后再来新版没做成，退到这次更新前，不是上次那时候；已经有人在做的让开', async t => {
  const w = await world(t); t.after(() => { process.exitCode = 0; }); await w.start([{ id: 'claude' }]); const tasks = [], up = createSelfUpdate({ root: w.root, home: w.home });
  await run({ ...w, next: async () => {}, runner: agent(w, async () => { await merge(w.root); return { status: 'ok', summary: '换好了', after: ['装依赖'] }; }) });
  // 对话忙满了没重启成：再点一次接着收尾，重启后的几步也做
  const end = code => finish({ ...w, start: async () => code, check: async () => '', shell: async ({ done }) => done(), runner: agent(w, async ({ task }) => { tasks.push(task); return { status: 'ok' }; }) });
  await end(1); process.exitCode = 0; let f = JSON.parse(await text(runFile(w.home))); assert.match(f.error, /服务没重启/); assert.equal(tasks.length, 0); await writeFile(runFile(w.home), JSON.stringify({ ...f, phase: 'applied' })); assert.equal(await up.takeFinish(), true); await end(0);
  assert.equal(tasks.length, 1); assert.match(tasks[0], /- 装依赖/); assert.equal((await readState(w.home)).settled, 'done');
  await put(w.root, 'mine.txt', '后来的'); g(w.root, 'add', '-A'); g(w.root, 'commit', '-qm', '后来的'); await put(w.root, 'platform/a.txt', '后来改的\n'); const head = g(w.root, 'rev-parse', 'HEAD'); await release(w.src, 'v0.0.11', { 'b.txt': 'b\n' });
  await w.start([{ id: 'claude' }]); assert.equal(await run({ ...w, runner: agent(w, async () => { throw new Error('额度用完了'); }) }), 'failed'); assert.equal(g(w.root, 'rev-parse', 'HEAD'), head); assert.equal(await text(w.root, 'platform/a.txt'), '后来改的\n');
  await setState(w.home, { phase: 'agent', pid: process.ppid, pidAt: Date.now() }); assert.equal(await run({ ...w, runner: async () => assert.fail('不该再起一个') }), 'busy');
});

test('重启后的几步没做成：不说成功，留着能重试；有一个数据文件放不回去，代码照退、照样重启、说清是哪个', async t => {
  const w = await world(t); t.after(() => { process.exitCode = 0; }); const upgrade = async (extra = async () => {}) => { await w.start([{ id: 'claude' }]); await run({ ...w, next: async () => {}, runner: agent(w, async () => { await merge(w.root); await extra(); return { status: 'ok', after: ['装依赖'] }; }) }); }, last = async () => JSON.parse(await text(runFile(w.home))), up = createSelfUpdate({ root: w.root, home: w.home });
  await upgrade(); await finish({ ...w, start: async () => 0, check: async () => '', shell: async ({ done }) => done(), runner: async () => { throw new Error('没登录'); } });
  let f = await last(); assert.equal(f.phase, 'app'); assert.match(f.error, /重启以后的几步没做完/); assert.match((await up.view()).appOld, /没做完/); assert.deepEqual((await readState(w.home)).after, ['装依赖']);
  await writeFile(runFile(w.home), JSON.stringify({ ...f, phase: 'applied', appOnly: true })); await up.takeFinish(); await finish({ ...w, start: async () => assert.fail('不用再重启'), check: async () => '', shell: async ({ done }) => done(), runner: agent(w, async () => ({ status: 'ok' })) }); assert.equal((await last()).phase, 'done');
  await release(w.src, 'v0.0.11', { 'b.txt': 'b\n' }); await w.start([{ id: 'claude' }]); const head = g(w.root, 'rev-parse', 'HEAD'), starts = []; let bad = '打不开';
  await run({ ...w, next: async () => {}, runner: agent(w, async () => { g(w.root, 'merge', '-q', '--no-edit', 'v0.0.11'); await writeFile(path.join(w.up, 'moved.json'), JSON.stringify([{ from: path.join(w.top, 'x.md'), copy: path.join(w.up, 'backup', '没有.md') }])); return { status: 'ok' }; }) });
  await finish({ ...w, start: async a => { starts.push(a[0]); if (a[0] === 'restart') bad = ''; return 0; }, check: async () => bad, shell: async () => {}, runner: agent(w, async () => null) });
  assert.deepEqual(starts, ['all', 'restart']); assert.equal(g(w.root, 'rev-parse', 'HEAD'), head); assert.match((await last()).error, /已经自动退回.*没放回去：.*x\.md/);
});

test('手动退回一版（back）：停服务、退代码、放回那版读得懂的数据再起来，退掉的留成分支；有没提交的改动不动', async t => {
  const w = await world(t); t.after(() => { delete process.env.CATBOX_DATA; }); process.env.CATBOX_DATA = w.home; const was = g(w.root, 'rev-parse', 'HEAD'); g(w.root, 'fetch', '-q', 'origin', 'tag', 'v0.0.10'); g(w.root, 'merge', '-q', 'v0.0.10'); await put(w.home, 'seen.json', '新'); await put(w.home, 'before-uid/seen.json', '旧'); const starts = [], start = async a => { starts.push(a[0]); return 0; };
  await put(w.root, 'platform/a.txt', '改着\n'); await assert.rejects(back({ ...w, to: was, start }), /有本地改动/); g(w.root, 'checkout', '-q', '--', '.'); await assert.rejects(back({ ...w, to: 'nope', start }), /没有这个提交/); assert.deepEqual(starts, []);
  const branch = await back({ ...w, to: was, start }); assert.deepEqual(starts, ['stop', 'restart']); assert.equal(g(w.root, 'rev-parse', 'HEAD'), was); assert.equal(await text(w.home, 'seen.json'), '旧'); assert.equal(g(w.root, 'show', `${branch}:platform/a.txt`), 'two');
});

test('退回不丢东西：合到冲突时别处又改的留成分支；存不下来就不退；一个大文件不挤掉后面的小文件', async t => {
  const w = await world(t); await put(w.root, 'platform/b.txt', 'b\n'); await put(w.root, 'platform/a.txt', '本机的\n'); g(w.root, 'add', '-A'); g(w.root, 'commit', '-qm', '本机'); const head = g(w.root, 'rev-parse', 'HEAD');
  await truncateFile(w.root, '0-录像.bin', 600 << 20); await put(w.root, 'z-笔记.txt', '小的\n'); await w.start([{ id: 'claude' }]);
  assert.equal(await run({ ...w, runner: agent(w, async () => {
    assert.throws(() => g(w.root, 'merge', '-q', '--no-edit', 'v0.0.10')); await put(w.root, 'platform/b.txt', '这期间别的对话改的\n'); await rm(path.join(w.root, 'z-笔记.txt')); return { status: 'fail', summary: '解不开' };
  }) }), 'failed');
  assert.equal(g(w.root, 'rev-parse', 'HEAD'), head); assert.equal(await text(w.root, 'platform/b.txt'), 'b\n'); assert.equal(await text(w.root, 'z-笔记.txt'), '小的\n');
  const undone = g(w.root, 'branch', '--list', 'catbox-undone-*', '--format=%(refname:short)'); assert.equal(g(w.root, 'show', `${undone}:platform/b.txt`), '这期间别的对话改的'); assert.equal((await readState(w.home)).saved.length, 1);
});

test('接着上次做的：上次没管到、现在也要换的仓库补留原样；上一版欠着的几步一起交代', async t => {
  const w = await world(t), two = path.join(w.root, 'templates', 'mine'); await w.start([{ id: 'claude' }]);
  await run({ ...w, next: async () => {}, runner: agent(w, async () => { await merge(w.root); return { status: 'ok', after: ['把数据迁一下'] }; }) });
  const s = await readState(w.home); await writeFile(stateFile(w.home), JSON.stringify({ ...s, phase: 'owed', settled: 'done', pid: 0, pidAt: 0, at: 1 })); await rm(runFile(w.home));
  await release(w.src, 'v0.0.11', { 'platform/a.txt': 'three\n' }); await w.start([{ id: 'claude' }]); let facts;
  await run({ ...w, next: async () => {}, runner: agent(w, async () => { facts = JSON.parse(await text(w.up, 'survey.json')); return { status: 'fail', summary: '先不做' }; }) });
  assert.ok(facts.notes.some(n => /把数据迁一下/.test(n)), JSON.stringify(facts.notes));
  // 补留的放在后面的目录，不盖掉头一个
  const { keep } = await import('../core/upgrade.mjs'); execFileSync('git', ['clone', '-q', w.src, two], { env, stdio: 'ignore' }); await put(two, '我的.txt', '乙\n');
  const [k] = await keep([{ dir: two, slug: 'x/y', sha: g(two, 'rev-parse', 'HEAD') }], w.home, 1); assert.match(k.files[0].copy, /repo-1/);
});

test('收尾：勾了「每步先问」的不起 Agent；记成失败、还欠着几步的不当做完；旧数据放不回去也把服务起回来、说清', async t => {
  const w = await world(t), data = path.join(w.top, 'data'), was = process.env.CATBOX_DATA; process.env.CATBOX_DATA = data; t.after(() => { if (was === undefined) delete process.env.CATBOX_DATA; else process.env.CATBOX_DATA = was; process.exitCode = 0; });
  await mkdir(data); await w.start([{ id: 'claude' }]); await run({ ...w, next: async () => {}, runner: agent(w, async () => { await merge(w.root); return { status: 'ok', after: ['看一眼'] }; }) });
  await writeFile(path.join(data, 'agents.json'), '{"askBeforeAct":true}'); let asked = 0; const go = () => finish({ ...w, start: async () => 0, check: async () => '', shell: async () => {}, runner: async () => { asked++; } });
  await go(); assert.equal(asked, 0); assert.deepEqual([(await readState(w.home)).phase, JSON.parse(await text(runFile(w.home))).phase], ['owed', 'app']); assert.match(JSON.parse(await text(runFile(w.home))).error, /每步先问/);
  await writeFile(path.join(data, 'agents.json'), '{}'); await setState(w.home, { phase: 'failed', settled: 'stuck' }); await go(); assert.equal(asked, 0); assert.match(JSON.parse(await text(runFile(w.home))).error, /看一眼/); assert.equal((await readState(w.home)).phase, 'owed');
  // 手动退：旧份放不回去（占位的是个目录）
  await mkdir(path.join(w.home, 'before-uid')); await writeFile(path.join(w.home, 'before-uid', 'chats.json'), '{"旧":1}'); await writeFile(path.join(w.home, 'before-uid', 'seen.json'), '{}'); await writeFile(path.join(w.home, 'chats.json'), '{"新":1}'); await mkdir(path.join(w.home, 'seen.json'));
  const calls = []; await back({ root: w.root, home: w.home, to: 'v0.0.9', start: async a => { calls.push(a[0]); } }); assert.deepEqual(calls, ['stop', 'restart']); assert.equal(await text(w.home, 'before-back', 'chats.json'), '{"新":1}', '退之前的留着'); assert.equal(await text(w.home, 'chats.json'), '{"旧":1}', '一份放不了不耽误别的'); assert.equal(existsSync(path.join(w.home, 'before-uid', 'seen.json')), true);
});

test('给 Agent 的说明只留跟升级有关的几节；现在这份安装说明分得出来', async () => {
  const got = guideOf(await text(plat, 'oss', 'root', 'INSTALL.md')); for (const k of ['## 升级', '### 1. 查现状', '### 4. 重启和核对', '### 各版要多做的', '## 出了问题', '## 速查']) assert.ok(got.includes(k), k);
  for (const k of ['## 卸载', '## 1. 拿代码', '## English', '## 桌面发行版']) assert.ok(!got.includes(k), k); assert.equal(guideOf('没有分节'), '没有分节');
});

test('交给 Agent 的话：路径、规矩、语言都写着；命令不停下来问权限、不带账户级连接器', () => {
  const zh = taskText('upgrade', { home: '/h', lang: 'zh' }), en = taskText('after', { home: '/h', lang: 'en', after: ['x'] });
  for (const k of ['survey.json', 'guide.md', 'plan.md', 'result.json', 'progress.txt', 'backup']) assert.ok(zh.includes(path.join('/h', 'upgrade', k)), k); assert.match(zh, /写好再动手[\s\S]*不要自己重启服务/); assert.match(en, /用英文写给用户看/);
  assert.match(handCommand({ id: 'claude', tune: { model: 'opus', effort: 'high' } }), /^claude .*--strict-mcp-config.* -p .*--dangerously-skip-permissions.*--effort high/); assert.match(handCommand({ id: 'codex' }), /^codex .*exec/); assert.match(handCommand({ id: 'antigravity' }), /\{prompt\}/);
});

test('设置 › 通用：写明由谁来更新；更新时看得到做到哪和方案；要用户定的写出来；手机宽度中英文都不撑破', { skip: browser ? false : '这台机器没装 Playwright' }, async t => {
  const w = await world(t); await writeFile(path.join(w.home, 'roots.json'), '[]');
  const box = createCatbox({ home: w.home, selfDir: plat, catboxDir: path.join(w.top, 'nest'), templatesDir: path.join(w.top, 'templates'), agentOptions: { models: async () => ({}) }, selfUpdateOptions: { root: w.root } }); await createSelfUpdate({ root: w.root, home: w.home }).check(); await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${box.server.address().port}`, page = await browser.newPage({ viewport: { width: 320, height: 700 } }); page.setDefaultTimeout(10000);
  try {
    await fetch(`${base}/api/agents`, { method: 'POST', headers: { 'X-Catbox': '1', 'Content-Type': 'application/json' }, body: '{"askBeforeAct":true}' });
    const real = await (await fetch(`${base}/api/update`)).json(); assert.deepEqual([real.available, real.hand], [true, ''], '选了每步先问的：不起没人看着的 Agent'); let v = { ...real, hand: 'Claude' }; await page.route('**/api/update', r => r.fulfill({ json: v })); const ver = page.locator('#self-version'), open = lang => page.goto(`${base}/raw/catbox/tabs/settings/index.html?lang=${lang}#general`), fits = async () => assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    for (const [lang, re] of [['zh', /更新由它来做：Claude。先查清.*不停下来问权限/], ['en', /Updated by Claude\. It checks/]]) { await open(lang); await ver.getByText('Claude').waitFor(); assert.match(await ver.textContent(), re); await fits(); }
    await mkdir(w.up, { recursive: true }); await writeFile(path.join(w.up, 'plan.md'), '# 方案\n1. 换代码'); await writeFile(path.join(w.up, 'progress.txt'), '查现状\n正在合代码\n');
    await setState(w.home, { phase: 'agent', hands: [{ id: 'claude' }], hand: { id: 'claude' }, pid: process.pid, pidAt: Date.now() }); v = await (await fetch(`${base}/api/update`)).json(); assert.deepEqual([v.running, v.upgrade.step, v.error], [true, '正在合代码', '']);
    await open('zh'); await ver.getByText('正在合代码').waitFor(); assert.equal(await ver.getByRole('button').count(), 0); await ver.getByText('看升级方案').click(); await ver.getByText('1. 换代码').waitFor(); await fits();
    v = { ...v, running: false, ask: true, error: '留你的还是用新版的？', upgrade: { ...v.upgrade, active: false, phase: 'ask' } }; await open('zh'); await ver.getByText('要你定一件事').waitFor(); assert.match(await ver.textContent(), /留你的还是用新版的/); assert.equal(await ver.getByText('更新失败').count(), 0);
  } finally { await page.close(); box.tokens.close(); box.server.closeAllConnections?.(); box.server.close(); }
});
