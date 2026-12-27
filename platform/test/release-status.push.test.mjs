// 发布状态（core/release.mjs）：版本号只认 v主.次.修订、每个有改动的仓库按自己最大的版本加 0.0.1、没改动的不涨；本机导出克隆和线上的关系（一致、导出了没发、本机提交没推、线上有本机没有的）；
// 上次导出锁的哪个提交、之后 main 又多了几个；正在导出的从 tests-live.json 读
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { collectActions, githubSlug, latestVersion, nextVersion, parseVersion, prepareClone, releaseStatus, tagHeads } from '../core/release.mjs';
import { readFileSync } from 'node:fs';

test('版本号：只认 v主.次.修订，下一版是给的标签里最大的那个加 0.0.1，没有就从 v0.0.1 起', () => {
  assert.deepEqual(parseVersion('v1.2.3'), [1, 2, 3]);
  assert.equal(parseVersion('1.2.3'), null);
  assert.equal(parseVersion('v1.2'), null);
  assert.equal(latestVersion(['v0.0.9', 'v0.0.10', 'v0.1.0-rc', 'nightly']), 'v0.0.10');
  assert.equal(nextVersion(['v0.0.9', 'v0.0.10']), 'v0.0.11');
  assert.equal(nextVersion(['v0.2.0', 'v0.1.7']), 'v0.2.1');
  assert.equal(nextVersion([]), 'v0.0.1');
  assert.equal(githubSlug('https://github.com/someone/thing.git'), 'someone/thing');
  assert.equal(githubSlug('git@github.com:someone/thing'), 'someone/thing');
  assert.equal(githubSlug('/tmp/bare.git'), '');
  assert.deepEqual([...tagHeads('a\trefs/tags/v0.0.1\nb\trefs/tags/v0.0.1^{}\nc\trefs/tags/v0.0.2\n')], [['v0.0.1', 'b'], ['v0.0.2', 'c']]);
});

test('GitHub 需关注项汇总：收集 CI 失败、CI 待批、主分支 CI 失败、未关 Issue 与未合 PR', () => {
  const actions = collectActions([
    {
      name: 'catbox',
      remote: {
        ci: { name: 'test', conclusion: 'action_required', url: 'https://example.com/run/1', at: '2026-12-24T01:00:00Z' },
        mainCi: { name: 'test', conclusion: 'failure', url: 'https://example.com/run/0', at: '2026-12-24T00:00:00Z' },
        issues: [{ number: 12, title: 'enable security', user: 'alice', url: 'https://example.com/i/12', at: '2026-12-24T01:00:00Z' }],
        prs: [{ number: 15, title: 'fix win', user: 'bob', url: 'https://example.com/p/15', at: '2026-12-24T02:00:00Z' }],
      },
    },
    {
      name: 'travelcat',
      remote: { ci: { name: 'test', conclusion: 'failure', url: 'https://example.com/run/2', at: '2026-12-23T01:00:00Z' } },
    },
    { name: 'cupcat', remote: { ci: { name: 'test', conclusion: 'success', url: 'https://example.com/run/3' } } },
  ]);
  assert.deepEqual(actions.map(a => [a.kind, a.repo, a.number ?? a.title]), [
    ['ci_approve', 'catbox', 'test'],
    ['ci_fail', 'catbox', 'test (main)'],
    ['issue', 'catbox', 12],
    ['pr', 'catbox', 15],
    ['ci_fail', 'travelcat', 'test'],
  ]);
});

const g = (dir, ...a) => execFileSync('git', ['-C', dir, ...a], { encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } }).trim();

test('本机导出克隆和线上：一致、导出了没发、本机提交没推、线上有本机没有的；锁定的提交和之后 main 多出来的', async () => {
  const top = mkdtempSync(path.join(tmpdir(), 'release-status-'));
  try {
    const clones = path.join(top, 'oss'), home = path.join(top, 'home'), root = path.join(top, 'root');
    mkdirSync(clones, { recursive: true }); mkdirSync(path.join(home, 'release'), { recursive: true }); mkdirSync(root);
    // 四个仓库各一个裸仓库当 GitHub
    for (const r of ['same', 'pending', 'ahead', 'behind']) {
      const bare = path.join(top, `${r}.git`);
      execFileSync('git', ['init', '-q', '--bare', '-b', 'main', bare]);
      const dir = path.join(clones, r);
      execFileSync('git', ['clone', '-q', bare, dir], { stdio: 'ignore' });
      writeFileSync(path.join(dir, 'a.txt'), '1');
      g(dir, 'add', '-A'); g(dir, 'commit', '-qm', 'v0.0.1'); g(dir, 'tag', '-a', 'v0.0.1', '-m', 'v0.0.1'); g(dir, 'push', '-q', 'origin', 'HEAD:main', 'v0.0.1');
    }
    writeFileSync(path.join(clones, 'pending', 'b.txt'), '2');
    writeFileSync(path.join(clones, 'ahead', 'b.txt'), '2'); g(path.join(clones, 'ahead'), 'add', '-A'); g(path.join(clones, 'ahead'), 'commit', '-qm', 'x');
    // 线上有别人合进来的提交
    const other = path.join(top, 'other');
    execFileSync('git', ['clone', '-q', path.join(top, 'behind.git'), other], { stdio: 'ignore' });
    writeFileSync(path.join(other, 'c.txt'), '3'); g(other, 'add', '-A'); g(other, 'commit', '-qm', 'pr'); g(other, 'push', '-q', 'origin', 'HEAD:main');
    // 私有总仓库：锁在第一个提交，之后又多了两个（只改 f，不改 other）
    g(root, 'init', '-q', '-b', 'main');
    writeFileSync(path.join(root, 'other'), '0');
    for (const n of ['1', '2', '3']) { writeFileSync(path.join(root, 'f'), n); g(root, 'add', '-A'); g(root, 'commit', '-qm', `c${n}`); }
    const frozen = g(root, 'rev-parse', 'HEAD~2');
    writeFileSync(path.join(home, 'release', 'state.json'), JSON.stringify({
      commit: frozen, ok: true, at: 1,
      published: { at: 6, commit: frozen, repos: [{ name: 'same', version: 'v0.0.1' }] },
      releases: { same: { version: 'v0.0.1', commit: frozen }, pending: { version: 'v0.0.1', commit: frozen } },
    }));
    writeFileSync(path.join(home, 'export-tests.json'), JSON.stringify({ runs: [{ at: 5, ok: false, failed: ['逐文件审查'], commit: frozen }] }));
    writeFileSync(path.join(home, 'tests-live.json'), JSON.stringify({ export: { pid: process.pid, at: 7, doing: ['私人词'] } }));

    const manifests = [{ repo: 'same', include: [{ from: 'f' }] }, { repo: 'pending', include: [{ from: 'other' }] }];
    const s = await releaseStatus({ root, home, repos: ['same', 'pending', 'ahead', 'behind', 'missing'], clones, gh: false, alive: pid => pid === process.pid, manifests });
    const by = Object.fromEntries(s.repos.map(r => [r.name, r]));
    assert.equal(by.same.sync, 'same');
    assert.equal(by.pending.sync, 'pending');
    assert.equal(by.pending.local.pending, 1);
    assert.equal(by.ahead.sync, 'ahead');
    assert.equal(by.behind.sync, 'behind');
    assert.equal(by.missing.sync, 'none');
    assert.equal(by.same.remote.version, 'v0.0.1');
    assert.equal(by.same.local.version, 'v0.0.1');
    assert.equal(by.same.local.atVersion, true);
    assert.equal(by.ahead.local.atVersion, false);
    assert.equal(by.ahead.next, 'v0.0.2', '有没推的提交：按它自己的版本加 0.0.1');
    assert.equal(by.same.next, '', '跟线上一样：不发、不涨号');
    assert.equal(by.behind.next, '');
    assert.equal(by.same.behindMain, 2, '只算改到这个仓库导出源的提交');
    assert.equal(by.pending.behindMain, 0, '没改到这个仓库导出源就是 0');
    assert.equal(by.ahead.behindMain, null, '没有清单或上次发布提交时为 null');
    assert.deepEqual({ commit: s.export.frozen.commit, ok: s.export.frozen.ok, subject: s.export.frozen.subject, mainAhead: s.export.frozen.mainAhead }, { commit: frozen, ok: true, subject: 'c1', mainAhead: 2 });
    assert.equal(s.published.mainAhead, 2, '上次发布记录带距上次推送后 main 新增的提交数');
    assert.deepEqual(s.export.last, { at: 5, ok: false, failed: ['逐文件审查'], partial: false, commit: frozen });
    assert.deepEqual(s.export.live.doing, ['私人词']);
  } finally { rmSync(top, { recursive: true, force: true }); }
});

test('发之前先跟线上合并：线上改了别的文件就合进来并报出来，同一处都改了停下报冲突，解决了再跑接着提交；没改动不推', () => {
  const top = mkdtempSync(path.join(tmpdir(), 'release-merge-'));
  try {
    const bare = path.join(top, 'r.git'), dir = path.join(top, 'oss', 'r'), web = path.join(top, 'web');
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', bare]);
    execFileSync('git', ['clone', '-q', bare, dir], { stdio: 'ignore' });
    for (const d of [dir]) { g(d, 'config', 'user.name', 't'); g(d, 'config', 'user.email', 't@t'); }
    writeFileSync(path.join(dir, 'a.txt'), 'a1\n'); writeFileSync(path.join(dir, 'b.txt'), 'b1\n');
    g(dir, 'add', '-A'); g(dir, 'commit', '-qm', 'v0.0.1'); g(dir, 'push', '-q', 'origin', 'HEAD:main');
    assert.deepEqual(prepareClone(dir, 'v0.0.2'), { push: false, online: [], conflicts: [] }, '没改动、线上也没变：不推');
    writeFileSync(path.join(dir, '待提交.txt'), '仍在本地');
    const indexLock = path.join(dir, '.git', 'index.lock');
    writeFileSync(indexLock, '');
    try { assert.throws(() => prepareClone(dir, 'v0.0.2'), /没有提交成功/); }
    finally { rmSync(indexLock); rmSync(path.join(dir, '待提交.txt')); }
    // 在网页上改了 a.txt；这次导出改了 b.txt
    execFileSync('git', ['clone', '-q', bare, web], { stdio: 'ignore' });
    writeFileSync(path.join(web, 'a.txt'), 'a-web\n'); g(web, 'commit', '-qam', 'web'); g(web, 'push', '-q', 'origin', 'HEAD:main');
    writeFileSync(path.join(dir, 'b.txt'), 'b2\n');
    g(dir, 'fetch', '-q', 'origin');
    assert.deepEqual(prepareClone(dir, 'v0.0.2'), { push: true, online: ['a.txt'], conflicts: [] });
    assert.equal(readFileSync(path.join(dir, 'a.txt'), 'utf8'), 'a-web\n', '线上的改动留着');
    assert.equal(readFileSync(path.join(dir, 'b.txt'), 'utf8'), 'b2\n', '这次导出的也在');
    g(dir, 'push', '-q', 'origin', 'HEAD:main');
    // 同一处两边都改了：停下报冲突
    g(web, 'pull', '-q', '--no-rebase'); writeFileSync(path.join(web, 'b.txt'), 'b-web\n'); g(web, 'commit', '-qam', 'web2'); g(web, 'push', '-q', 'origin', 'HEAD:main');
    writeFileSync(path.join(dir, 'b.txt'), 'b3\n');
    g(dir, 'fetch', '-q', 'origin');
    assert.deepEqual(prepareClone(dir, 'v0.0.3'), { push: false, online: ['b.txt'], conflicts: ['b.txt'] });
    // 解决了（git add）再跑：把合并提交上，接着推
    writeFileSync(path.join(dir, 'b.txt'), 'b3\n'); g(dir, 'add', 'b.txt');
    assert.deepEqual(prepareClone(dir, 'v0.0.3'), { push: true, online: [], conflicts: [] });
    assert.equal(g(dir, 'merge-base', '--is-ancestor', 'origin/main', 'HEAD'), '', '线上的提交都在本机历史里，推上去不用强推');
  } finally { rmSync(top, { recursive: true, force: true }); }
});

test('发版说明素材：只挑上次发版以来、改到这个仓库导出目录的私有提交；没记过上次就按线上最新版本的时间', async () => {
  const { noteSources } = await import('../core/release.mjs');
  const { execFileSync } = await import('node:child_process');
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const root = mkdtempSync(path.join(tmpdir(), 'notes-src-'));
  const g = (...a) => execFileSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...a], { encoding: 'utf8' }).trim();
  const put = (f, msg, date) => { mkdirSync(path.join(root, path.dirname(f)), { recursive: true }); writeFileSync(path.join(root, f), msg); g('add', '-A'); execFileSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', 'commit', '-qm', msg], { env: { ...process.env, GIT_COMMITTER_DATE: date, GIT_AUTHOR_DATE: date } }); return g('rev-parse', 'HEAD'); };
  try {
    g('init', '-q');
    const first = put('app/a.txt', '上一版的改动', '2026-01-01T00:00:00Z');
    put('other/b.txt', '别的仓库的改动', '2026-01-02T00:00:00Z');
    const to = put('app/c.txt', '这一版修好的问题', '2026-01-03T00:00:00Z');
    const include = [{ from: 'app', to: '.' }];
    assert.deepEqual(noteSources({ root, include, from: first, to }).map(l => l.split(' ').slice(1).join(' ')), ['这一版修好的问题']);
    assert.deepEqual(noteSources({ root, include, since: '2026-01-02T12:00:00Z', to }).map(l => l.split(' ').slice(1).join(' ')), ['这一版修好的问题']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('发版说明：没写、空的、上次导出前写的都不让推；发布脚本照它建 Release，推完记下每个仓库这一版锁的提交', async () => {
  const { notesProblem } = await import('../core/release.mjs');
  const { mkdtempSync, writeFileSync, rmSync, readFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const d = mkdtempSync(path.join(tmpdir(), 'notes-ok-'));
  try {
    const f = path.join(d, 'x.md');
    assert.match(notesProblem(f, 0), /还没写/);
    writeFileSync(f, '  \n');
    assert.match(notesProblem(f, 0), /空的/);
    writeFileSync(f, '修好了一处问题');
    assert.match(notesProblem(f, Date.now() + 60e3), /上次导出前/);
    assert.equal(notesProblem(f, Date.now() - 60e3), '');
    const src = readFileSync(path.join(import.meta.dirname, '..', 'bin', 'release.mjs'), 'utf8');
    assert.match(src, /'--notes-file', notesFile\(r\)/);
    assert.match(src, /leak-scan\.mjs'\), scan/);
    assert.match(src, /releases\[r\] = \{ version, commit: st\.commit \}/);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('复查没过时打出挂了的那套：从第一处 ✖ 往后全打、不打跳过的，没有 ✖ 才打尾巴', async () => {
  const { failedPart } = await import('../core/release.mjs');
  const text = ['✔ a：过 1', '✖ b：过 1，挂 1，跳过 1', '    跳过：某条', '    挂了：某个测试', ...Array.from({ length: 30 }, (_, i) => `✔ c${i}：过 1`)].join('\n');
  const out = failedPart(text);
  assert.match(out, /^✖ b/);
  assert.match(out, /挂了：某个测试/);
  assert.doesNotMatch(out, /跳过：某条/);
  assert.equal(failedPart(Array.from({ length: 20 }, (_, i) => `行${i}`).join('\n')).split('\n').length, 15);
});
