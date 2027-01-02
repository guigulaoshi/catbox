// 发布：放弃没发完的一版只改本机（清待发布、删没推上去的本机标签，线上不动）；导出和发布互斥；导出默认锁上次推送的提交。全在临时目录里的假仓库上跑
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { abortPending, lastPushed, releaseLock } from '../core/release.mjs';

const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
const g = (dir, ...a) => execFileSync('git', ['-C', dir, ...a], { encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'pipe'] }).trim();

test('放弃待发布：推上去的记进已发，没推的删本机标签；锁只给一个', () => {
  const top = mkdtempSync(path.join(tmpdir(), 'release-abort-'));
  try {
    const pending = {};
    for (const r of ['sent', 'unsent']) {
      const bare = path.join(top, `${r}.git`), dir = path.join(top, 'oss', r);
      mkdirSync(bare); mkdirSync(dir, { recursive: true });
      g(bare, 'init', '-q', '--bare');
      g(dir, 'init', '-q'); g(dir, 'remote', 'add', 'origin', bare);
      writeFileSync(path.join(dir, 'a'), r); g(dir, 'add', 'a'); g(dir, 'commit', '-qm', 'a');
      g(dir, 'tag', '-a', 'v0.0.1', '-m', 'v0.0.1');
      if (r === 'sent') g(dir, 'push', '-q', 'origin', 'v0.0.1');
      pending[r] = { version: 'v0.0.1', head: g(dir, 'rev-parse', 'HEAD') };
    }
    const { state, done } = abortPending({ commit: 'c', ok: true, pending }, path.join(top, 'oss'));
    assert.deepEqual(state.pending, {});
    assert.equal(state.ok, null);
    assert.deepEqual(state.releases, { sent: { version: 'v0.0.1', commit: 'c' } });
    assert.deepEqual(done.map(x => x.online), [true, false]);
    assert.equal(g(path.join(top, 'oss', 'sent'), 'tag'), 'v0.0.1');
    assert.equal(g(path.join(top, 'oss', 'unsent'), 'tag'), '');
    assert.equal(g(path.join(top, 'sent.git'), 'tag'), 'v0.0.1');

    const lock = path.join(top, 'lock'), unlock = releaseLock(lock);
    assert.ok(unlock);
    assert.equal(releaseLock(lock), null);
    unlock();
    assert.equal(existsSync(lock), false);
    writeFileSync(lock, '999999999'); // 占锁的进程没了
    releaseLock(lock)();
  } finally { rmSync(top, { recursive: true, force: true }); }
});

test('导出默认锁上次推送的提交：main 上还没推送的不带，没推送过说不知道', () => {
  const top = mkdtempSync(path.join(tmpdir(), 'release-pushed-'));
  try {
    const bare = path.join(top, 'hive.git'), dir = path.join(top, 'hive');
    mkdirSync(bare); mkdirSync(dir);
    g(bare, 'init', '-q', '--bare');
    g(dir, 'init', '-q', '-b', 'main'); g(dir, 'remote', 'add', 'origin', bare);
    const commit = name => { writeFileSync(path.join(dir, 'a'), name); g(dir, 'add', 'a'); g(dir, 'commit', '-qm', name); return g(dir, 'rev-parse', 'HEAD'); };
    const ask = (...a) => { try { return g(dir, ...a); } catch { return null; } };
    const pushed = commit('one');
    assert.equal(lastPushed(ask), '');
    g(dir, 'push', '-qu', 'origin', 'main');
    commit('two');
    assert.equal(lastPushed(ask), pushed);
    g(dir, 'checkout', '-qb', 'other');
    assert.equal(lastPushed(ask), pushed);
  } finally { rmSync(top, { recursive: true, force: true }); }
});
