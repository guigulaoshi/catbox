// 平台测试管到哪些代码、步骤怎么汇总、合并后没测过的认得出：改了技能也要重跑，没过的不能当过
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { codeStamp, commitStamp } from '../core/dev.mjs';
import { mayDeploy, patchStamp, platformTouched, redLine, tally } from '../core/test-plan.mjs';
import { prepareClone, untestedMerge } from '../core/release.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' };
const g = (dir, ...a) => execFileSync('git', ['-C', dir, '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...a], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const put = async (dir, f, t) => { await mkdir(path.dirname(path.join(dir, f)), { recursive: true }); await writeFile(path.join(dir, f), t); };
const temp = async fn => { const d = await mkdtemp(path.join(tmpdir(), 'catbox-cover-')); try { await fn(d); } finally { await rm(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } };

test('平台的指纹带上技能和总规范：改了就不算测过；改模板不动它；提交里的跟工作区的能对上', () => temp(async d => {
  g(d, 'init', '-q', '-b', 'main');
  for (const f of ['platform/a.mjs', 'skills/s/SKILL.md', 'AGENTS.md', 'templates/t/x.mjs']) await put(d, f, '1');
  g(d, 'add', '-A'); g(d, 'commit', '-qm', 'a');
  const p = path.join(d, 'platform'), was = codeStamp(p);
  assert.ok(was); assert.equal(commitStamp(p, 'HEAD'), was);
  await put(d, 'templates/t/x.mjs', '2'); assert.equal(codeStamp(p), was); assert.equal(patchStamp(p), '');
  for (const f of ['skills/s/SKILL.md', 'AGENTS.md', 'platform/a.mjs']) { await put(d, f, '2'); assert.notEqual(codeStamp(p), was, f); assert.notEqual(patchStamp(p), '', f); await put(d, f, '1'); }
  await put(d, 'skills/new/run.mjs', 'x'); assert.notEqual(codeStamp(p), was, '没提交的新文件也算'); assert.notEqual(patchStamp(p), '');
  assert.deepEqual([['skills/s/SKILL.md'], ['AGENTS.md'], ['.githooks/pre-push'], ['platform/x'], ['templates/t/x'], ['README.md']].map(platformTouched), [true, true, true, true, false, false]);
}));

test('步骤汇总：有一步没过退出码就是 1，跳过的不算；没全跑、有没过的不换装；红线没过不往下跑', () => {
  const ok = { id: 'a', name: '甲', ok: true }, bad = { id: 'words', name: '乙', ok: false }, skip = { id: 'c', name: '丙', ok: false, skipped: true };
  assert.deepEqual(tally([ok, bad, skip]), { pass: 1, fail: 1, skipped: 1, ok: false, failed: ['乙'], code: 1 });
  assert.equal(tally([ok, skip]).code, 0);
  assert.deepEqual([mayDeploy({ results: [ok, skip] }), mayDeploy({ results: [ok, bad] }), mayDeploy({ only: ['unit'], results: [ok] })], [true, false, false]);
  assert.deepEqual([redLine([ok, bad]), redLine([ok, skip]), redLine([{ ...bad, id: 'tests' }])], [true, false, false]);
});

test('两个脚本真用这套汇总：退出码、换装、红线、合并后先测', async () => {
  const [push, review, release, done] = await Promise.all(['push-test', 'export-review', 'release', 'worktree-done'].map(f => readFile(path.join(plat, 'bin', `${f}.mjs`), 'utf8')));
  for (const s of [push, review]) { assert.match(s, /\bcode \} = tally\(results\)/); assert.match(s, /process\.exit\(code\);\s*$/); }
  assert.match(push, /localAllOkResolve\(unitOk && mayDeploy\(/); assert.match(review, /if \(redLine\(results\)\)/);
  assert.match(release, /untestedMerge\([\s\S]{0,300}test-export\.mjs[\s\S]{0,200}die\([\s\S]{0,200}winCheck\([\s\S]{0,900}await checkFirst\(/, '合出来的那份本机和 Windows 测过，才推去 GitHub 上跑');
  assert.match(release, /verifyCloneFiles\(path[^\n]*\);[\s\S]{0,300}if \(!integrity\.ok\)/);
  assert.match(done, /finalEntry = \{ \.\.\.p\.entry \}/, '记的是真测过的那份，不盖上合并后的指纹');
});

test('跟线上合出来的一份：没测过认得出，测过、没有合并的不用测', () => temp(async d => {
  const online = path.join(d, 'online.git'), a = path.join(d, 'a'), b = path.join(d, 'b');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', online]);
  execFileSync('git', ['clone', '-q', online, a], { stdio: 'ignore' }); g(a, 'config', 'user.name', 't'); g(a, 'config', 'user.email', 't@example.com');
  await put(a, 'x', '1'); g(a, 'add', '-A'); g(a, 'commit', '-qm', '1'); g(a, 'push', '-q', 'origin', 'HEAD:main');
  execFileSync('git', ['clone', '-q', online, b], { stdio: 'ignore' });
  await put(a, 'y', '1'); g(a, 'fetch', '-q'); assert.equal(prepareClone(a, 'v0.0.2').push, true);
  assert.equal(untestedMerge(a), '', '没有线上改动：导出时测的就是它');
  await put(b, 'z', '1'); g(b, 'add', '-A'); g(b, 'commit', '-qm', '线上'); g(b, 'push', '-q', 'origin', 'HEAD:main');
  g(a, 'fetch', '-q'); assert.equal(prepareClone(a, 'v0.0.2').push, true);
  const head = g(a, 'rev-parse', 'HEAD');
  assert.equal(untestedMerge(a), head); assert.equal(untestedMerge(a, head), '');
}));
