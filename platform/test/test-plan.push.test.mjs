// 自动测试怎么分档、怎么排、提交时挑哪些推送档测试（core/test-plan.mjs）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { affectedPushTests, changedLines, chatServerFiles, consumePendingRun, coveredLines, findPendingRun, inWorktree, listTests, orderByDuration, patchStamp, readLive, savePendingRun, setLive } from '../core/test-plan.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

test('测试用 Node 临时目录独立，宿主 TEMP 和 TMP 保持原值', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'plan-temp-'));
  try {
    const native = path.join(dir, 'native'), scratch = path.join(dir, 'scratch');
    mkdirSync(native); mkdirSync(scratch);
    const probe = 'import os from "node:os"; console.log(JSON.stringify([os.tmpdir(), process.env.TEMP, process.env.TMP]));';
    const preload = pathToFileURL(path.join(plat, 'test', '_tmp.mjs')).href;
    const out = execFileSync(process.execPath, ['--import', preload, '--input-type=module', '-e', probe], {
      env: { ...process.env, CATBOX_TEST_TMP: scratch, TEMP: native, TMP: native }, encoding: 'utf8',
    });
    assert.deepEqual(JSON.parse(out), [scratch, native, native]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('分档：带 .push 的归推送档，别的归提交档', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'plan-'));
  try {
    mkdirSync(path.join(dir, 'test'));
    for (const f of ['a.test.mjs', 'b.push.test.mjs', '_helper.mjs', 'c.test.mjs']) writeFileSync(path.join(dir, 'test', f), '');
    assert.deepEqual(listTests(dir), { commit: ['a.test.mjs', 'c.test.mjs'], push: ['b.push.test.mjs'] });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('排序：上次慢的先跑，没记过的最先', () => {
  assert.deepEqual(orderByDuration(['a', 'b', 'c', 'd'], { a: 10, b: 900, d: 50 }), ['c', 'b', 'd', 'a']);
});

test('跑到的行：里层没跑的函数不算，空行不算', () => {
  const src = 'const a = 1;\nfunction f() {\n  return 2;\n}\n\nf2();\nfunction f2() { return 3; }\n';
  const at = s => src.indexOf(s);
  const fns = [
    { ranges: [{ startOffset: 0, endOffset: src.length, count: 1 }] },
    { ranges: [{ startOffset: at('function f()'), endOffset: at('}\n') + 1, count: 0 }] },
    { ranges: [{ startOffset: at('function f2'), endOffset: src.length - 1, count: 1 }] },
  ];
  assert.deepEqual(coveredLines(src, fns), [[1, 1], [6, 7]]);
});

test('挑推送档测试：改的行跟它跑到的行有交集、整个文件算的、测试自己改了的才挑', () => {
  const touch = {
    'x.push.test.mjs': { 'platform/core/a.mjs': [[10, 20]], 'platform/web/shell.js': true },
    'y.push.test.mjs': { 'platform/core/a.mjs': [[40, 50]] },
    'z.push.test.mjs': {},
  };
  const files = Object.keys(touch);
  assert.deepEqual(affectedPushTests(files, { 'platform/core/a.mjs': [[18, 18]] }, touch), ['x.push.test.mjs']);
  assert.deepEqual(affectedPushTests(files, { 'platform/core/a.mjs': [[25, 30]] }, touch), []);
  assert.deepEqual(affectedPushTests(files, { 'platform/core/a.mjs': true }, touch), ['x.push.test.mjs', 'y.push.test.mjs']);
  assert.deepEqual(affectedPushTests(files, { 'platform/web/shell.js': [[1, 1]] }, touch), ['x.push.test.mjs']);
  assert.deepEqual(affectedPushTests(files, { 'platform/test/z.push.test.mjs': true }, touch), ['z.push.test.mjs']);
});

test('改了哪几行：分支相对 main 加上没提交的，按改之前的行号；新文件整个算', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'plan-git-'));
  const git = (...a) => execFileSync('git', ['-C', dir, ...a], { stdio: 'ignore' });
  try {
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 't@t'); git('config', 'user.name', 't');
    writeFileSync(path.join(dir, 'a.mjs'), Array.from({ length: 10 }, (_, i) => `l${i + 1}`).join('\n') + '\n');
    git('add', '-A'); git('commit', '-qm', 'base');
    git('checkout', '-qb', 'feat');
    writeFileSync(path.join(dir, 'a.mjs'), Array.from({ length: 10 }, (_, i) => (i === 2 ? 'X' : `l${i + 1}`)).join('\n') + '\n');
    git('commit', '-qam', 'change line 3');
    writeFileSync(path.join(dir, 'b.mjs'), 'new\n');
    const ch = changedLines(dir);
    assert.deepEqual(ch['a.mjs'], [[3, 3]]);
    assert.equal(ch['b.mjs'], true);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('模板自己的测试：读 template.json 的 test，{template} 换成模板目录，跟对话走的不算', async () => {
  const { templateTests, changedTemplates } = await import('../core/test-plan.mjs');
  const root = mkdtempSync(path.join(tmpdir(), 'plan-tpl-'));
  try {
    const put = (name, tpl) => { mkdirSync(path.join(root, 'templates', name), { recursive: true }); writeFileSync(path.join(root, 'templates', name, 'template.json'), JSON.stringify(tpl)); };
    put('a', { name: '甲', test: { command: 'npm test', cwd: '{template}/sub', push: 'npm run test:all' } });
    put('b', { name: '乙', test: 'node --test' });
    put('c', { name: '丙', test: { command: 'npm test', cwd: '{dir}' } });
    put('d', { name: '丁' });
    const got = templateTests(root);
    assert.deepEqual(got.map(t => [t.template, t.name, path.relative(root, t.cwd), t.command, t.push, t.file]), [
      ['a', '甲', path.join('templates', 'a', 'sub'), 'npm test', 'npm run test:all', 'dev-tests/a.json'],
      ['b', '乙', path.join('templates', 'b'), 'node --test', 'node --test', 'dev-tests/b.json'],
    ]);
    assert.deepEqual(changedTemplates({ 'templates/a/x.js': true, 'platform/y.mjs': true, 'templates/b/z': [[1, 1]] }), ['a', 'b']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('审核、模拟的记录：按类各记一份，开一次、记几项和几个问题、收尾，测试页那根柱子跟着变', async () => {
  const home = mkdtempSync(path.join(tmpdir(), 'plan-export-'));
  const log = (tier, ...a) => execFileSync(process.execPath, [path.join(import.meta.dirname, '..', 'bin', 'test-log.mjs'), '--tier', tier, ...a], { env: { ...process.env, CATBOX_HOME: home, CATBOX_EDIT_ID: 'catbox.export' }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const run = (...a) => log('tester', ...a);
  const read = () => JSON.parse(readFileSync(path.join(home, 'release-tests.json'), 'utf8')).runs;
  try {
    assert.throws(() => execFileSync(process.execPath, [path.join(import.meta.dirname, '..', 'bin', 'test-log.mjs'), 'start'], { env: { ...process.env, CATBOX_HOME: home }, stdio: 'pipe' }), '不写哪一类不记');
    assert.throws(() => log('commit', 'start'), '提交、推送是脚本自己记的，不归它');
    // 审核记在自己那份，跟模拟互不相干
    assert.match(log('review', 'since'), /还没做过/, '头一回优化没有上次');
    log('review', 'start'); log('review', 'item', '--name', '审规范', '--ok');
    assert.match(log('review', 'since'), /还没做过/, '正在跑的这次不算上次');
    const rv = JSON.parse(readFileSync(path.join(home, 'review-tests.json'), 'utf8')).runs[0];
    assert.deepEqual([rv.kind, rv.running, rv.items.map(i => i.name)], ['review', true, ['审规范']]);
    assert.match(rv.head, /^[0-9a-f]{40}$/, '开始时记下起点提交，下次优化上溯到这里');
    log('review', 'finish');
    assert.match(log('review', 'since'), new RegExp(`起点提交 ${rv.head.slice(0, 9)}；从那以后 \\d+ 个提交`), '收了尾的那次就是下次上溯的起点');
    run('start', '--stop', '额度剩一成或找到十个问题');
    assert.equal(read()[0].stopWhen, '额度剩一成或找到十个问题', '停止条件照原话记下');
    run('start');
    assert.equal(read()[0].stopWhen, undefined, '没写就一直跑到喊停');
    assert.equal(read()[0].running, true, '跑着');
    assert.equal(read()[0].chat, 'catbox.export', '记下负责导出测试的对话');
    assert.ok(read()[0].updatedAt > 0, '记下更新时间');
    run('item', '--name', '甲', '--ok');
    run('item', '--name', '乙', '--fail', '--note', '没过');
    run('item', '--name', '丙', '--skip', '--note', '没连上');
    run('bug', '--title', '一处', '--status', 'fixed', '--commit', 'abc');
    run('bug', '--title', '一问', '--status', 'triage');
    let r = read()[0];
    assert.deepEqual([r.pass, r.fail, r.skipped, r.ok, r.bugs.length], [1, 1, 1, false, 2]);
    run('start');
    assert.equal(read().length, 3);
    assert.equal(read()[1].running, undefined, '再开一次：上一次当中断收掉');
    run('finish');
    r = read()[0];
    assert.equal(r.running, undefined);
    assert.throws(() => run('bug', '--title', 'x', '--status', 'nope'));
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('超没超时只看机器不忙时跑的：最近三次不忙的取中位数，都忙就不算；提交档目标两分钟内', async () => {
  const { COMMIT_GOAL_MS, COMMIT_LIMIT_MS, calmMedian } = await import('../core/test-plan.mjs');
  assert.equal(COMMIT_GOAL_MS, 120_000);
  assert.equal(COMMIT_LIMIT_MS, 130_000);
  const r = (s, load) => ({ durationMs: s * 1000, load });
  assert.equal(calmMedian([r(120, 40), r(50, 3), r(80, 5), r(55, 2), r(200, 1)], 10), 55000);
  assert.equal(calmMedian([r(120, 40), r(90, 30)], 10), null);
  assert.equal(calmMedian([r(90, undefined)], 10), null, '没记负载的旧记录不算');
});

test('开发页：配了测试的模板对话看自己的提交、推送两排，点开看得到那一次', async () => {
  const { createDev } = await import('../core/dev.mjs');
  const top = mkdtempSync(path.join(tmpdir(), 'plan-dev-'));
  try {
    const plat = path.join(top, 'platform'), home = path.join(top, 'runtime');
    mkdirSync(plat, { recursive: true }); mkdirSync(path.join(home, 'dev-tests'), { recursive: true });
    mkdirSync(path.join(top, 'templates', 'tplx'), { recursive: true });
    writeFileSync(path.join(top, 'templates', 'tplx', 'template.json'), JSON.stringify({ name: '某模板', test: { command: 'npm test', push: 'npm run test:all' } }));
    const at = 1_700_000_000_000;
    writeFileSync(path.join(home, 'dev-tests', 'tplx.json'), JSON.stringify({ runs: [
      { at: at + 2, ok: true, pass: 9, fail: 0, durationMs: 9000, tier: 'push', cases: [] },
      { at: at + 1, ok: false, pass: 3, fail: 1, durationMs: 3000, cases: [{ ok: false, name: '某条没过', ms: 5 }] },
    ] }));
    const dev = createDev({ home, selfDir: plat, tree: { nodes: async () => [{ id: 'demo', name: '演示', template: 'tplx', dir: top }] } });
    const call = async url => { let out; await dev.handle({ req: { method: 'GET' }, res: {}, url: new URL(url, 'http://x'), send: (code, body) => { out = { code, body }; }, body: async () => ({}) }); return out; };
    const st = (await call('/api/dev?id=demo')).body;
    assert.deepEqual(st.tests.tiers.map(t => [t.id, t.name, t.runs.length, t.last?.ok]), [['commit', '提交', 1, false], ['push', '推送', 1, true]]);
    assert.deepEqual(st.tests.tiers[0].last.failed, ['某条没过']);
    const one = await call(`/api/dev/test-run?id=demo&tier=commit&at=${at + 1}`);
    assert.equal(one.code, 200);
    assert.deepEqual(one.body.failedCases.map(c => c.name), ['某条没过']);
    for (const t of ['review', 'tester']) assert.equal((await call(`/api/dev/test-run?id=demo&tier=${t}&at=${at + 1}`)).code, 404, '模板没有审核、模拟两排');
  } finally { rmSync(top, { recursive: true, force: true }); }
});

test('正在跑的测试：按档记正在测什么，跑完摘掉，进程没了的不算；审核、模拟 now 记上、item 摘掉', async () => {
  const home = mkdtempSync(path.join(tmpdir(), 'catbox-live-'));
  try {
    setLive(home, 'commit', '核心那批', { chat: 'catbox' });
    setLive(home, 'commit', ['test/a.test.mjs'], { chat: 'catbox' });
    const live = readLive(home, () => true);
    assert.deepEqual(live.commit.doing, ['test/a.test.mjs']);
    assert.equal(live.commit.pid, process.pid);
    assert.equal(live.commit.chat, 'catbox');
    assert.deepEqual(Object.keys(readLive(home, () => false)), [], '进程没了的不算');
    setLive(home, 'commit', null);
    assert.deepEqual(readLive(home, () => true), {}, '跑完摘掉');
    // 审核、模拟：now 记进跑着的那次的 doing，item 摘掉，finish 清空
    const log = (...a) => execFileSync(process.execPath, [path.join(plat, 'bin/test-log.mjs'), '--tier', 'tester', ...a], { env: { ...process.env, CATBOX_HOME: home } });
    const cur = () => JSON.parse(readFileSync(path.join(home, 'release-tests.json'), 'utf8')).runs[0];
    log('start'); log('now', '--name', '甲'); log('now', '--name', '乙');
    assert.deepEqual(cur().doing, ['甲', '乙']);
    log('item', '--name', '甲', '--ok');
    assert.deepEqual(cur().doing, ['乙']);
    log('finish');
    assert.equal(cur().doing, undefined);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('工作树测试不污染主图：半路失败不写进主记录，通过先暂存，worktree-done 合回 main 才入账', () => {
  assert.equal(inWorktree('/tmp/catbox/platform'), false);
  assert.equal(inWorktree('/tmp/catbox/.worktrees/feat/platform'), true);

  const home = mkdtempSync(path.join(tmpdir(), 'catbox-pending-'));
  try {
    savePendingRun(home, 'dev-tests.json', { at: 1, stamp: 'bad', ok: false, pass: 0, fail: 1, durationMs: 100 });
    assert.equal(findPendingRun(home, 'dev-tests.json', 'bad'), null, '失败的不进暂存');
    savePendingRun(home, 'dev-tests.json', { at: 2, stamp: 'good', ok: true, pass: 5, fail: 0, durationMs: 200 });
    assert.equal(findPendingRun(home, 'dev-tests.json', 'good')?.pass, 5);
    consumePendingRun(home, 'dev-tests.json', 'good');
    assert.equal(findPendingRun(home, 'dev-tests.json', 'good'), null, '入账后清掉暂存');
  } finally { rmSync(home, { recursive: true, force: true }); }

  // 真实工作树端到端：模板在工作树里先挂后过，只有合回 main 才写进 dev-tests/demo.json
  const repo = mkdtempSync(path.join(tmpdir(), 'catbox-wt-gate-'));
  const git = (cwd, ...a) => execFileSync('git', ['-C', cwd, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const env = { ...process.env, CATBOX_HOME: path.join(repo, 'runtime') };
  delete env.CATBOX_TEST_NO_RECORD;
  try {
    mkdirSync(path.join(repo, 'runtime'), { recursive: true });
    mkdirSync(path.join(repo, 'platform', 'bin'), { recursive: true });
    mkdirSync(path.join(repo, 'platform', 'test'), { recursive: true });
    mkdirSync(path.join(repo, 'templates', 'demo'), { recursive: true });
    writeFileSync(path.join(repo, 'platform', 'test', '.gitkeep'), '');
    copyFileSync(path.join(plat, 'test', '_tmp.mjs'), path.join(repo, 'platform', 'test', '_tmp.mjs'));
    symlinkSync(path.join(plat, 'core'), path.join(repo, 'platform', 'core'), 'dir');
    symlinkSync(path.join(plat, 'lib'), path.join(repo, 'platform', 'lib'), 'dir');
    copyFileSync(path.join(plat, 'bin', 'test.mjs'), path.join(repo, 'platform', 'bin', 'test.mjs'));
    copyFileSync(path.join(plat, 'bin', 'worktree-done.mjs'), path.join(repo, 'platform', 'bin', 'worktree-done.mjs'));
    writeFileSync(path.join(repo, '.gitignore'), 'runtime/\n.worktrees/\n');
    writeFileSync(path.join(repo, 'templates', 'demo', 'template.json'), JSON.stringify({ name: '演示模板', test: { command: 'node check.mjs', cwd: '{template}' } }));
    writeFileSync(path.join(repo, 'templates', 'demo', 'check.mjs'), 'process.exit(0);\n');
    git(repo, 'init', '-q', '-b', 'main');
    git(repo, 'config', 'user.email', 't@t'); git(repo, 'config', 'user.name', 't');
    git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'init');

    const wt = path.join(repo, '.worktrees', 'feat');
    git(repo, 'worktree', 'add', '-q', wt, '-b', 'feat');
    const mainRecord = path.join(repo, 'runtime', 'dev-tests', 'demo.json');

    // 1. 故意改坏测试：跑测试挂掉、并树被拦，主记录完全不被写红
    writeFileSync(path.join(wt, 'templates', 'demo', 'check.mjs'), 'process.exit(1);\n');
    git(wt, 'commit', '-qam', 'broken');
    const badRun = spawnSync(process.execPath, ['bin/test.mjs', '--template', 'demo'], { cwd: path.join(wt, 'platform'), env, encoding: 'utf8' });
    assert.notEqual(badRun.status, 0, '坏代码测试应失败');
    assert.equal(existsSync(mainRecord), false, '工作树失败不污染主记录');
    const badMerge = spawnSync(process.execPath, [path.join(repo, 'platform', 'bin', 'worktree-done.mjs'), 'feat'], { cwd: repo, env, encoding: 'utf8' });
    assert.notEqual(badMerge.status, 0, '没过不许并树');
    assert.equal(git(repo, 'log', '--oneline', '-1').includes('broken'), false, 'main 没合入坏提交');
    assert.equal(existsSync(mainRecord), false, '并树被拦也不写红柱');

    const templateDir = path.join(wt, 'templates', 'demo');
    const checkFile = path.join(templateDir, 'check.mjs');
    writeFileSync(checkFile, 'process.exit(0);\n');
    const dirtyMerge = spawnSync(process.execPath, [path.join(repo, 'platform', 'bin', 'worktree-done.mjs'), 'feat'], { cwd: repo, env, encoding: 'utf8' });
    assert.notEqual(dirtyMerge.status, 0);
    assert.match(dirtyMerge.stderr, /工作树有未提交的改动/);
    assert.equal(git(repo, 'log', '-1', '--format=%s'), 'init');

    writeFileSync(checkFile, `import { writeFileSync } from 'node:fs';\nwriteFileSync('check.mjs', 'process.exit(1);\\n');\n`);
    git(wt, 'commit', '-qam', 'change during test');
    const staleRun = spawnSync(process.execPath, ['bin/test.mjs', '--template', 'demo'], { cwd: path.join(wt, 'platform'), env, encoding: 'utf8' });
    assert.notEqual(staleRun.status, 0);
    assert.match(staleRun.stderr, /测试期间代码有变动/);
    assert.equal(findPendingRun(env.CATBOX_HOME, 'dev-tests/demo.json', '', { patch: patchStamp(templateDir) }), null);

    // 2. 修好测试再跑：先暂存、还没写进主记录；worktree-done 合回 main 后才写入绿柱且不重跑
    writeFileSync(path.join(wt, 'templates', 'demo', 'check.mjs'), 'console.log("✔ 演示通过 (1ms)");\n');
    git(wt, 'commit', '-qam', 'fixed');
    const okRun = spawnSync(process.execPath, ['bin/test.mjs', '--template', 'demo'], { cwd: path.join(wt, 'platform'), env, encoding: 'utf8' });
    assert.equal(okRun.status, 0, okRun.stderr || okRun.stdout);
    assert.equal(existsSync(mainRecord), false, '没并树之前主记录仍干净');

    const okMerge = spawnSync(process.execPath, [path.join(repo, 'platform', 'bin', 'worktree-done.mjs'), 'feat'], { cwd: repo, env, encoding: 'utf8' });
    assert.equal(okMerge.status, 0, okMerge.stderr || okMerge.stdout);
    assert.match(okMerge.stdout, /已经全过/, '复用工作树暂存的通过记录，不重跑');
    assert.equal(git(repo, 'log', '--oneline', '-1').includes('fixed'), true, '已合回 main');
    const book = JSON.parse(readFileSync(mainRecord, 'utf8'));
    assert.equal(book.runs.length, 1);
    assert.equal(book.runs[0].ok, true, '合回 main 后写入绿柱');

    // 3. 跑过提交档后 main 有不冲突新提交：worktree-done 自动无冲突 rebase 直接合回、不重跑；手动无冲突 rebase 后凭 patchStamp 也免重跑
    git(repo, 'worktree', 'add', '-q', path.join(repo, '.worktrees', 'feat2'), '-b', 'feat2');
    const wt2 = path.join(repo, '.worktrees', 'feat2');
    writeFileSync(path.join(wt2, 'templates', 'demo', 'check.mjs'), 'console.log("✔ 演示通过2 (1ms)");\n');
    git(wt2, 'commit', '-qam', 'feat2 change');
    const okRun2 = spawnSync(process.execPath, ['bin/test.mjs', '--template', 'demo'], { cwd: path.join(wt2, 'platform'), env, encoding: 'utf8' });
    assert.equal(okRun2.status, 0, okRun2.stderr || okRun2.stdout);
    const pBefore = patchStamp(path.join(wt2, 'templates', 'demo'));
    assert.ok(pBefore, '算出补丁指纹');
    // main 上同时推进一个不冲突的新提交
    writeFileSync(path.join(repo, 'templates', 'demo', 'other.txt'), 'main moved\n');
    git(repo, 'add', '-A');
    git(repo, 'commit', '-qm', 'main advance');
    const autoMerge = spawnSync(process.execPath, [path.join(repo, 'platform', 'bin', 'worktree-done.mjs'), 'feat2'], { cwd: repo, env, encoding: 'utf8' });
    assert.equal(autoMerge.status, 0, autoMerge.stderr || autoMerge.stdout);
    assert.match(autoMerge.stdout, /已经全过/, '复用已通过记录不重跑');
    assert.match(autoMerge.stdout, /自动无冲突 rebase/, '自动无冲突 rebase 直接合回');
    assert.equal(git(repo, 'log', '--oneline', '-1').includes('feat2 change'), true, 'feat2 已合回 main');

    // 4. 先手动无冲突 rebase main 再跑 worktree-done：patchStamp 不变，同样免重跑直接合回
    git(repo, 'worktree', 'add', '-q', path.join(repo, '.worktrees', 'feat3'), '-b', 'feat3');
    const wt3 = path.join(repo, '.worktrees', 'feat3');
    writeFileSync(path.join(wt3, 'templates', 'demo', 'check.mjs'), 'console.log("✔ 演示通过3 (1ms)");\n');
    git(wt3, 'commit', '-qam', 'feat3 change');
    const okRun3 = spawnSync(process.execPath, ['bin/test.mjs', '--template', 'demo'], { cwd: path.join(wt3, 'platform'), env, encoding: 'utf8' });
    assert.equal(okRun3.status, 0, okRun3.stderr || okRun3.stdout);
    const p3Before = patchStamp(path.join(wt3, 'templates', 'demo'));
    writeFileSync(path.join(repo, 'templates', 'demo', 'other2.txt'), 'main moved again\n');
    git(repo, 'add', '-A');
    git(repo, 'commit', '-qm', 'main advance 2');
    git(wt3, 'rebase', 'main');
    assert.equal(patchStamp(path.join(wt3, 'templates', 'demo')), p3Before, '无冲突 rebase 后 patchStamp 不变');
    const rbMerge = spawnSync(process.execPath, [path.join(repo, 'platform', 'bin', 'worktree-done.mjs'), 'feat3'], { cwd: repo, env, encoding: 'utf8' });
    assert.equal(rbMerge.status, 0, rbMerge.stderr || rbMerge.stdout);
    assert.match(rbMerge.stdout, /已经全过/, '手动无冲突 rebase 后凭 patchStamp 免重跑');
    assert.equal(git(repo, 'log', '--oneline', '-1').includes('feat3 change'), true, 'feat3 已合回 main');
  } finally { rmSync(repo, { recursive: true, force: true }); }
});

test('单测收敛进程数：bin/test.mjs 限制 --test-concurrency，CATBOX_TEST=1 下 /api/chat/usage 不拉起真实 CLI', async () => {
  const testMjs = readFileSync(path.join(plat, 'bin', 'test.mjs'), 'utf8');
  assert.match(testMjs, /--test-concurrency=/, '提交档显式限制并发进程数');
  assert.match(testMjs, /CATBOX_TEST_CONCURRENCY/, '支持环境变量覆盖并发度');
  const { createCatbox } = await import('../server.mjs');
  const top = mkdtempSync(path.join(tmpdir(), 'catbox-test-usage-'));
  const home = path.join(top, 'home');
  mkdirSync(home, { recursive: true });
  writeFileSync(path.join(home, 'roots.json'), '[]');
  const prev = process.env.CATBOX_TEST;
  process.env.CATBOX_TEST = '1';
  const box = createCatbox({ home, selfDir: plat, catboxDir: path.join(top, 'nest'), templatesDir: path.join(top, 'templates') });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  try {
    const t0 = Date.now();
    const res = await fetch(`http://127.0.0.1:${box.server.address().port}/api/chat/usage?agent=claude&model=sonnet`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.deepEqual(body.windows, [], 'CATBOX_TEST=1 下不拉起真实 claude -p /usage');
    assert.ok(Date.now() - t0 < 2000, '应瞬间返回而非等待外部 CLI');
  } finally {
    if (prev == null) delete process.env.CATBOX_TEST; else process.env.CATBOX_TEST = prev;
    box.server.closeAllConnections?.(); box.server.close();
    rmSync(top, { recursive: true, force: true });
  }
});

test('saveDurations 与 saveTouch 在运行数据目录尚不存在时自动建目录，不抛 ENOENT', async () => {
  const { readDurations, readTouch, saveDurations, saveTouch } = await import('../core/test-plan.mjs');
  const top = mkdtempSync(path.join(tmpdir(), 'catbox-tp-mkdir-'));
  const missing = path.join(top, 'nested', 'runtime');
  try {
    saveDurations(missing, { 'a.test.mjs': 123 });
    assert.deepEqual(readDurations(missing), { 'a.test.mjs': 123 });
    saveTouch(missing, { 'b.push.test.mjs': { 'platform/a.mjs': true } });
    assert.deepEqual(readTouch(missing), { 'b.push.test.mjs': { 'platform/a.mjs': true } });
  } finally {
    rmSync(top, { recursive: true, force: true });
  }
});

test('合回以后该重启哪个服务：对话服务引到的 core、lib 文件也算它的', () => {
  const files = chatServerFiles(fileURLToPath(new URL('..', import.meta.url)));
  for (const f of ['platform/chat-server.mjs', 'platform/core/tree.mjs', 'platform/lib/os.mjs', 'platform/lib/term/service.mjs']) assert.ok(files.has(f), f);
  assert.ok(!files.has('platform/server.mjs'));
});

test('只改模板时跑的那几份：都在；平台里照仓库文件清单查模板的测试，一份不漏', async () => {
  const { TEMPLATE_GUARDS } = await import('../core/test-plan.mjs'), dir = path.dirname(fileURLToPath(import.meta.url));
  for (const f of TEMPLATE_GUARDS) assert.ok(existsSync(path.join(dir, path.basename(f))), f);
  const scan = readdirSync(dir).filter(f => f.endsWith('.test.mjs') && !f.endsWith('.push.test.mjs') && /ls-files[^\n]*(?:templates|'-z'\]|'-z', '\*)/.test(readFileSync(path.join(dir, f), 'utf8')));
  assert.deepEqual(scan.filter(f => !TEMPLATE_GUARDS.includes(`test/${f}`)), []);
});
