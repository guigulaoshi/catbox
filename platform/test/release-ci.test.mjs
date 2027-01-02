// 发布前先在 GitHub 上跑过：全过才放行；没过谁都不发、临时分支收掉、本机提交放回；排不上机器的自动重跑。GitHub 是假的，仓库在临时目录
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { checkFirst, ciKey, ciOf, verdict } from '../core/release-ci.mjs';

const g = (dir, ...a) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const job = (name, conclusion, steps = 5) => ({ id: name.length, name, status: conclusion ? 'completed' : 'queued', conclusion: conclusion || null, steps: Array(steps).fill({}) });

function repo(top, name, on = "['release-check/**']") {
  const bare = path.join(top, `${name}.git`), dir = path.join(top, name);
  mkdirSync(bare); g(bare, 'init', '-q', '--bare', '-b', 'main'); mkdirSync(dir); g(dir, 'init', '-q', '-b', 'main'); g(dir, 'remote', 'add', 'origin', bare);
  if (on) { mkdirSync(path.join(dir, '.github/workflows'), { recursive: true }); writeFileSync(path.join(dir, '.github/workflows/test.yml'), `on:\n  push:\n    branches: ${on}\n`); }
  writeFileSync(path.join(dir, 'a'), '1'); g(dir, 'add', '-A'); g(dir, 'commit', '-qm', 'v0.0.1'); g(dir, 'push', '-q', 'origin', 'main'); g(dir, 'fetch', '-q', 'origin');
  writeFileSync(path.join(dir, 'a'), '2'); g(dir, 'commit', '-qam', 'v0.0.2');
  return { name, dir, bare, slug: `me/${name}`, version: 'v0.0.2', head: g(dir, 'rev-parse', 'HEAD') };
}
// 假 GitHub：每个仓库给一串，问一次往后走一格（到底停住）；临时分支没推上去时没有记录
function hub(repos, plan) {
  const at = {}, calls = [];
  const gh = async args => {
    calls.push(args.join(' '));
    if (args[0] === 'run') return '';
    const x = repos.find(r => args[1].startsWith(`repos/${r.slug}/`));
    if (/\/logs$/.test(args[1])) return '2026-01-01T00:00:00.0Z ✔ 好的\n2026-01-01T00:00:00.0Z ✖ 坏的那条\n2026-01-01T00:00:00.0Z   原因';
    const pushed = g(x.bare, 'branch', '--list', 'release-check/v0.0.2');
    const steps = plan[x.name], jobs = steps[Math.min(at[x.name] || 0, steps.length - 1)];
    if (/\/jobs/.test(args[1])) { at[x.name] = (at[x.name] || 0) + 1; return JSON.stringify({ jobs }); }
    assert.ok(args[1].includes(`head_sha=${x.head}`));
    const done = jobs.every(j => j.status === 'completed');
    return JSON.stringify({ workflow_runs: pushed ? [{ id: 7, run_attempt: 1 + calls.filter(c => c.startsWith('run rerun') && c.includes(x.slug)).length, status: done ? 'completed' : 'queued', conclusion: !done ? null : jobs.every(j => j.conclusion === 'success') ? 'success' : 'failure' }] : [] });
  };
  return { gh, calls };
}
const box = async fn => { const top = mkdtempSync(path.join(tmpdir(), 'release-ci-')); try { await fn(top); } finally { rmSync(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } };
const fast = { sleep: async () => {} };

test('判断：有一项真挂了马上算没过；一步没跑就被取消的要重跑；超时被取消的算没过；没开始的接着等', () => {
  const run = (jobs, status = 'completed', conclusion = 'failure') => [{ id: 1, attempt: 1, status, conclusion, jobs: jobs.map(j => ({ ...j, conclusion: j.conclusion || '', steps: j.steps.length })) }];
  assert.equal(verdict([]).state, 'wait');
  assert.equal(verdict(run([job('win', 'failure'), job('mac', '')], 'in_progress', '')).state, 'fail');
  assert.equal(verdict(run([job('win', 'success'), job('mac', '')], 'in_progress', '')).state, 'wait');
  assert.equal(verdict(run([job('win', 'success'), job('mac', 'cancelled', 0)])).state, 'again');
  assert.equal(verdict(run([job('mac', 'cancelled', 4)])).state, 'fail');
  assert.equal(verdict(run([job('mac', 'success'), job('x', 'skipped', 0)], 'completed', 'success')).state, 'pass');
  assert.equal(verdict(run([], 'completed', 'startup_failure')).state, 'fail');
});

test('全过才放行：主分支还没动，临时分支上跑的就是要发的提交；排不上机器的自动重跑；没有工作流的不等；续发不再跑一遍', () => box(async top => {
  const a = repo(top, 'aa'), b = repo(top, 'bb'), c = repo(top, 'cc', ''), log = [];
  const { gh, calls } = hub([a, b, c], { aa: [[job('win', ''), job('mac', '')], [job('win', 'success'), job('mac', 'cancelled', 0)], [job('win', 'success'), job('mac', 'success')]], bb: [[job('win', 'success')]] });
  assert.deepEqual(await checkFirst([a, b, c], { gh, log: m => log.push(m), ...fast }), { ok: true });
  assert.equal(calls.filter(x => x.startsWith('run rerun 7 -R me/aa')).length, 1);
  assert.equal(g(a.bare, 'rev-parse', 'release-check/v0.0.2'), a.head);
  assert.notEqual(g(a.bare, 'rev-parse', 'main'), a.head, '这一关不碰主分支');
  assert.equal(g(c.bare, 'branch', '--list', 'release-check/*'), '');
  assert.ok(log.some(l => /cc：没有 GitHub 测试/.test(l)));
  log.length = 0;
  assert.equal((await checkFirst([a], { gh, log: m => log.push(m), ...fast })).ok, true);
  assert.deepEqual(log, ['aa：GitHub 上已经过了']);
}));

test('有一个没过：谁都不发，打出没过的那条，临时分支收掉，本机提交放回工作区', () => box(async top => {
  const a = repo(top, 'aa'), b = repo(top, 'bb'), log = [];
  const { gh } = hub([a, b], { aa: [[job('win', 'success')]], bb: [[job('win', 'failure'), job('mac', '')]] });
  const got = await checkFirst([a, b], { gh, log: m => log.push(m), ...fast });
  assert.equal(got.ok, false); assert.equal(got.failed, true);
  assert.match(log.join('\n'), /✖ bb · win[\s\S]*✖ 坏的那条\n {2}原因/);
  assert.doesNotMatch(log.join('\n'), /好的/);
  for (const x of [a, b]) {
    assert.equal(g(x.bare, 'branch', '--list'), '* main'); assert.notEqual(g(x.bare, 'rev-parse', 'main'), x.head);
    assert.equal(g(x.dir, 'rev-parse', 'HEAD'), g(x.dir, 'rev-parse', 'origin/main')); assert.equal(readFileSync(path.join(x.dir, 'a'), 'utf8'), '2', '改动还在');
  }
}));

test('等不到、断网、工作流不在临时分支上跑：都不发，也不当成没过', () => box(async top => {
  const a = repo(top, 'aa'), old = repo(top, 'old', '[main]'); let t = 0;
  const { gh } = hub([a], { aa: [[job('mac', '')]] });
  const late = await checkFirst([a], { gh, now: () => (t += 1000), limitMs: 20e3, ...fast });
  assert.equal(late.ok, false); assert.equal(late.failed, undefined); assert.match(late.why, /接着等/);
  assert.equal(g(a.dir, 'rev-parse', 'HEAD'), a.head); assert.equal(g(a.bare, 'rev-parse', 'release-check/v0.0.2'), a.head);
  const off = await checkFirst([a], { gh: async () => { throw new Error('断网'); }, now: () => (t += 1000), limitMs: 20e3, ...fast });
  assert.equal(off.ok, false); assert.equal(off.failed, undefined);
  assert.equal(ciOf(old.dir, old.head), 'deaf');
  assert.match((await checkFirst([old], { gh, ...fast })).why, /先改源码/);
}));

test('连续排不上机器达到重跑上限后停止重跑并按失败返回', () => box(async top => {
  const a = repo(top, 'aa'), log = [];
  const { gh, calls } = hub([a], { aa: [[job('win', 'success'), job('mac', 'cancelled', 0)]] });
  const got = await checkFirst([a], { gh, log: m => log.push(m), ...fast });
  assert.equal(got.ok, false);
  assert.equal(got.failed, true);
  assert.equal(calls.filter(x => x.startsWith('run rerun 7 -R me/aa')).length, 3);
  assert.ok(log.some(l => /连续 3 次重跑仍被取消/.test(l)));
  assert.equal(g(a.bare, 'branch', '--list'), '* main', '失败后删掉临时分支');
  assert.equal(g(a.dir, 'rev-parse', 'HEAD'), g(a.dir, 'rev-parse', 'origin/main'), '失败后本机提交放回工作区');
}));

test('公开仓库的工作流都在主分支、临时分支和 PR 上跑；发布脚本先过这一关才推主分支', () => {
  const root = path.resolve(import.meta.dirname, '..', '..');
  for (const f of ['platform/oss/root', 'templates/media/oss/root', 'templates/trip-planner/oss/root', '.'].map(d => path.join(root, d, '.github/workflows/test.yml'))) {
    if (!existsSync(f)) continue;
    const s = readFileSync(f, 'utf8');
    assert.match(s, /branches: \[main, 'release-check\/\*\*'\]/, f); assert.match(s, /pull_request:/, f);
  }
  const bin = path.join(root, 'platform/bin/release.mjs');
  if (existsSync(bin)) { const s = readFileSync(bin, 'utf8'); assert.ok(s.indexOf('await checkFirst(') > 0 && s.indexOf('await checkFirst(') < s.indexOf(':refs/heads/main`'));
    assert.ok(s.indexOf("'build-release-app.mjs'") < s.indexOf(':refs/heads/main`'), '安装包在推主分支之前打好'); }
});

test('某仓失败重跑时：已全绿且文件树与线上基准未变的仓直接复用 CI，不再重推临时分支；内容一改就重新跑', () => box(async top => {
  const a = repo(top, 'aa'), b = repo(top, 'bb'), passed = {}, log = [];
  // 第 1 轮：aa 全绿，bb 失败；aa 的 ciKey 通过 onPass 记下，两个仓的临时分支和本地 commit 都被撤销
  const h1 = hub([a, b], { aa: [[job('win', 'success')]], bb: [[job('win', 'failure')]] });
  const r1 = await checkFirst([a, b], { gh: h1.gh, log: m => log.push(m), passed, onPass: (n, k) => { passed[n] = k; }, ...fast });
  assert.equal(r1.ok, false);
  assert.equal(r1.failed, true);
  assert.ok(passed.aa && !passed.bb, 'aa 已通过被记住，bb 没通过不记');

  // 模拟重新提交（新的 commit SHA，但 aa 文件内容一字未改，bb 修好了改动）
  g(a.dir, 'commit', '-qm', 'v0.0.2 retry');
  a.head = g(a.dir, 'rev-parse', 'HEAD');
  assert.equal(ciKey(a.dir, a.head), passed.aa, '新 SHA 但文件树和基准没变，ciKey 一致');
  writeFileSync(path.join(b.dir, 'a'), '3');
  g(b.dir, 'add', '-A'); g(b.dir, 'commit', '-qm', 'v0.0.2 fixed');
  b.head = g(b.dir, 'rev-parse', 'HEAD');

  // 第 2 轮：aa 直接复用不推临时分支、不调 gh；只推 bb 跑 CI
  log.length = 0;
  const h2 = hub([a, b], { aa: [[job('win', 'failure')]], bb: [[job('win', 'success')]] });
  const r2 = await checkFirst([a, b], { gh: h2.gh, log: m => log.push(m), passed, onPass: (n, k) => { passed[n] = k; }, ...fast });
  assert.deepEqual(r2, { ok: true });
  assert.ok(log.some(l => /aa：内容未变，复用本轮已通过的 GitHub CI/.test(l)));
  assert.equal(g(a.bare, 'branch', '--list', 'release-check/*'), '', 'aa 没有重推临时分支');
  assert.equal(h2.calls.some(c => c.includes('me/aa')), false, 'aa 没有重复调 GitHub CI');
  assert.equal(passed.bb, ciKey(b.dir, b.head), 'bb 通过后也记住了');

  // 如果 aa 内容真改了，ciKey 变化，必须重新推临时分支并跑 CI
  writeFileSync(path.join(a.dir, 'a'), '99');
  g(a.dir, 'add', '-A'); g(a.dir, 'commit', '-qm', 'v0.0.2 changed');
  a.head = g(a.dir, 'rev-parse', 'HEAD');
  assert.notEqual(ciKey(a.dir, a.head), passed.aa);
  const h3 = hub([a], { aa: [[job('win', 'success')]] });
  assert.deepEqual(await checkFirst([a], { gh: h3.gh, passed, ...fast }), { ok: true });
  assert.equal(h3.calls.some(c => c.includes('me/aa')), true, '内容变了必须重跑 CI');
}));
