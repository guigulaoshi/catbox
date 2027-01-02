// 测试记录：优化和模拟那两档、正在跑的、工作树里跑的；要起真命令，慢（core/test-plan.mjs）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { consumePendingRun, findPendingRun, inWorktree, patchStamp, readLive, savePendingRun, setLive } from '../core/test-plan.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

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
    run('bug', '--title', '一问', '--status', 'fixed', '--commit', 'def');
    assert.deepEqual(read()[0].bugs.map(b => [b.title, b.status, b.commit]), [['一处', 'fixed', 'abc'], ['一问', 'fixed', 'def']], '同名的改状态，不另记一条');
    run('start');
    assert.equal(read().length, 3);
    assert.equal(read()[1].running, undefined, '再开一次：上一次当中断收掉');
    run('finish');
    r = read()[0];
    assert.equal(r.running, undefined);
    assert.throws(() => run('bug', '--title', 'x', '--status', 'nope'));
  } finally { rmSync(home, { recursive: true, force: true }); }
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

test('工作树测试不污染主图：半路失败不写进主记录，通过先暂存，worktree-done 合回 main 才入账', async () => {
  assert.equal(inWorktree('/tmp/catbox/platform'), false);
  assert.equal(inWorktree('/tmp/catbox/.worktrees/feat/platform'), true);

  const home = mkdtempSync(path.join(tmpdir(), 'catbox-pending-'));
  try {
    savePendingRun(home, 'dev-tests.json', { at: 1, stamp: 'bad', ok: false, pass: 0, fail: 1, durationMs: 100 });
    assert.equal(findPendingRun(home, 'dev-tests.json', 'bad'), null, '失败的不进暂存');
    savePendingRun(home, 'dev-tests.json', { at: 2, stamp: 'good', ok: true, pass: 5, fail: 0, durationMs: 200 });
    assert.equal(findPendingRun(home, 'dev-tests.json', 'good')?.pass, 5);
    // 同一份代码后来没过：前面过的那次作废，合回时要重跑；别的代码的不动
    savePendingRun(home, 'dev-tests.json', { at: 3, stamp: 'other', ok: true, pass: 7, fail: 0, durationMs: 200 });
    savePendingRun(home, 'dev-tests.json', { at: 4, stamp: 'good', ok: false, pass: 4, fail: 1, durationMs: 200 });
    assert.equal(findPendingRun(home, 'dev-tests.json', 'good'), null, '没过的盖掉以前过的');
    assert.equal(findPendingRun(home, 'dev-tests.json', 'other')?.pass, 7);
    savePendingRun(home, 'dev-tests.json', { at: 5, stamp: 'good', ok: true, pass: 5, fail: 0, durationMs: 200 });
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
    copyFileSync(path.join(plat, 'test', '_userdirs.mjs'), path.join(repo, 'platform', 'test', '_userdirs.mjs'));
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

    // 合的那一下别的 git 命令正占着仓库：等它放开再合，不白跑
    const lock = path.join(repo, '.git', 'index.lock'); writeFileSync(lock, '');
    const okMerge = await new Promise(done => {
      const c = spawn(process.execPath, [path.join(repo, 'platform', 'bin', 'worktree-done.mjs'), 'feat'], { cwd: repo, env, stdio: ['ignore', 'pipe', 'pipe'] }), r = { stdout: '', stderr: '' };
      for (const k of ['stdout', 'stderr']) c[k].setEncoding('utf8').on('data', d => { r[k] += d; if (/正占着仓库/.test(r.stdout)) rmSync(lock, { force: true }); });
      c.on('close', status => done({ ...r, status }));
    });
    assert.match(okMerge.stdout, /正占着仓库/);
    assert.equal(okMerge.status, 0, okMerge.stderr || okMerge.stdout);
    assert.match(okMerge.stdout, /已经全过/, '复用工作树暂存的通过记录，不重跑');
    assert.equal(git(repo, 'log', '--oneline', '-1').includes('fixed'), true, '已合回 main');
    const book = JSON.parse(readFileSync(mainRecord, 'utf8'));
    assert.equal(book.runs.length, 1);
    assert.equal(book.runs[0].ok, true, '合回 main 后写入绿柱');

    // 3. 跑过提交档后 main 有不冲突新提交：worktree-done 自动无冲突 rebase 直接合回、不重跑；手动无冲突 rebase 后凭 patchStamp 也免重跑
    git(repo, 'worktree', 'add', '-q', path.join(repo, '.worktrees', 'feat2'), '-b', 'feat2');
    const wt2 = path.join(repo, '.worktrees', 'feat2');
    writeFileSync(path.join(wt2, 'templates', 'demo', 'check.mjs'), 'if (process.env.DEMO_FAIL) process.exit(1);\nconsole.log("✔ 演示通过2 (1ms)");\n');
    git(wt2, 'commit', '-qam', 'feat2 change');
    const okRun2 = spawnSync(process.execPath, ['bin/test.mjs', '--template', 'demo'], { cwd: path.join(wt2, 'platform'), env, encoding: 'utf8' });
    assert.equal(okRun2.status, 0, okRun2.stderr || okRun2.stdout);
    const pBefore = patchStamp(path.join(wt2, 'templates', 'demo'));
    // 同一份代码再跑一遍没过（这里让它照环境变量挂）：不留着刚才那次通过；再跑过了才算
    const again = ok => spawnSync(process.execPath, ['bin/test.mjs', '--template', 'demo'], { cwd: path.join(wt2, 'platform'), env: { ...env, DEMO_FAIL: ok ? '' : '1' }, encoding: 'utf8' }).status === 0;
    assert.equal(again(false), false);
    assert.equal(findPendingRun(env.CATBOX_HOME, 'dev-tests/demo.json', '', { patch: pBefore }), null, '后来没过的作数');
    assert.equal(again(true), true);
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
