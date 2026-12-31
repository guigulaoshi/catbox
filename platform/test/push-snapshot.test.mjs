// 推送前测的是要推的那个提交：另检出一份，测的工夫 main 上合了新的、工作区改着东西都不搅进来；测完收掉，退出码照给
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { SNAPSHOT_ENV, inSnapshot, mainSha } from '../lib/push-snapshot.mjs';

test('测的是要推的提交，不掺后来合进来的和没提交的；过没过都收干净，上次留下的先清', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'push-snap-')), home = path.join(root, 'runtime');
  const git = (...a) => execFileSync('git', ['-C', root, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const out = path.join(home, 'seen.json');
  try {
    mkdirSync(path.join(root, 'platform', 'bin'), { recursive: true }); mkdirSync(home);
    // 冒充整套测试：先在原来那份里合一笔新的，再记下自己看到的
    writeFileSync(path.join(root, 'platform', 'bin', 'push-test.mjs'), `import { execFileSync } from 'node:child_process'; import { readFileSync, writeFileSync } from 'node:fs';
const root = ${JSON.stringify(root)}, g = (...a) => execFileSync('git', ['-C', root, ...a], { stdio: 'ignore' });
writeFileSync(root + '/platform/code.txt', '后来合的'); g('commit', '-qam', '后来'); writeFileSync(root + '/platform/code.txt', '还没提交的');
writeFileSync(${JSON.stringify(out)}, JSON.stringify({ code: readFileSync('code.txt', 'utf8'), head: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(), env: process.env.${SNAPSHOT_ENV}, home: process.env.CATBOX_HOME, args: process.argv.slice(2), git: process.env.GIT_DIR || '' }));
process.exit(7);\n`);
    writeFileSync(path.join(root, 'platform', 'code.txt'), '要推的'); writeFileSync(path.join(root, '.gitignore'), 'runtime/\n.worktrees/\n');
    git('init', '-q', '-b', 'main'); git('config', 'user.email', 't@t'); git('config', 'user.name', 't'); git('add', '-A'); git('commit', '-qm', '要推的');
    const head = git('rev-parse', 'HEAD'), gone = spawnSync(process.execPath, ['-e', '']).pid;
    git('worktree', 'add', '-q', '--detach', path.join(root, '.worktrees', `push-${gone}`), head);   // 上次被强杀留下的
    mkdirSync(path.join(root, '.worktrees', 'mine'));   // 别人的工作树不碰
    assert.equal(await inSnapshot({ root, head, home, env: { ...process.env, GIT_DIR: '.git' } }), 7, '没过的退出码照给');
    assert.deepEqual(JSON.parse(readFileSync(out, 'utf8')), { code: '要推的', head, env: '1', home, args: ['--hook'], git: '' });
    assert.deepEqual(readdirSync(path.join(root, '.worktrees')), ['mine']);
    assert.equal(git('worktree', 'list').split('\n').length, 1); assert.ok(existsSync(root));
    assert.notEqual(git('rev-parse', 'HEAD'), head, '这期间 main 照常往前走');
  } finally { rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});

test('只有推到远端 main 的那个提交测过以后拿去换装实机，推别的分支只测', () => {
  const a = 'a'.repeat(40), b = 'b'.repeat(40), z = '0'.repeat(40);
  assert.equal(mainSha(`refs/heads/try ${a} refs/heads/try ${z}\nrefs/heads/main ${b} refs/heads/main ${a}\n`), b);
  assert.equal(mainSha(`refs/heads/try ${a} refs/heads/try ${z}\n`), '');
  assert.equal(mainSha(`(delete) ${z} refs/heads/main ${a}\n`), '');
  assert.equal(mainSha(''), null, '手动跑的看不出来');
});
