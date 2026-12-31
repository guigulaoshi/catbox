// 由 Agent 更新猫窝：摸清事实、留原样、交给 Agent、自己核对；做不成换一家、退回原样；重启后不对劲由它接着修，修不好才退。公开仓库用本机仓库代替，Agent 是替身。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { existsSync } from 'node:fs';
import { rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { finish } from '../bin/self-update.mjs';
import { run } from '../bin/upgrade.mjs';
import { createSelfUpdate, runFile } from '../core/self-update.mjs';
import { readState, setState, stateFile } from '../core/upgrade.mjs';
import { env, g, put, text, release, truncateFile, world, agent, merge } from './_upgrade.mjs';

process.env.CATBOX_TEST = '1'; process.env.CATBOX_PORT = '1';   // 收尾喊主服务的那一声不能喊到正式版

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

test('退回不丢东西：合到冲突时别处又改的留成分支；存不下来就不退；一个大文件不挤掉后面的小文件', async t => {
  const w = await world(t); await put(w.root, 'platform/b.txt', 'b\n'); await put(w.root, 'platform/a.txt', '本机的\n'); g(w.root, 'add', '-A'); g(w.root, 'commit', '-qm', '本机'); const head = g(w.root, 'rev-parse', 'HEAD');
  await truncateFile(w.root, '0-录像.bin', 600 << 20); await put(w.root, 'z-笔记.txt', '小的\n'); await w.start([{ id: 'claude' }]);
  assert.equal(await run({ ...w, runner: agent(w, async () => {
    assert.throws(() => g(w.root, 'merge', '-q', '--no-edit', 'v0.0.10')); await put(w.root, 'platform/b.txt', '这期间别的对话改的\n'); await rm(path.join(w.root, 'z-笔记.txt')); return { status: 'fail', summary: '解不开' };
  }) }), 'failed');
  assert.equal(g(w.root, 'rev-parse', 'HEAD'), head); assert.equal(await text(w.root, 'platform/b.txt'), 'b\n'); assert.equal(await text(w.root, 'z-笔记.txt'), '小的\n');
  const undone = g(w.root, 'branch', '--list', 'catbox-undone-*', '--format=%(refname:short)'); assert.equal(g(w.root, 'show', `${undone}:platform/b.txt`), '这期间别的对话改的'); assert.equal((await readState(w.home)).saved.length, 1);
});
