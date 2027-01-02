// 导出测试的文件级检查：只看会发出去的文件；钥匙、签名、数据库、视频、个人数据目录、大文件拦下；第三方压缩代码里的误报去掉；白名单里的行不报
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { badFiles, filterByStamp, hasRepoChanges, ownRepo, publishFiles, readExportCache, realLeaks, selectTestRepos, writeExportCache } from '../core/export-review.mjs';
import { verifyCloneFiles } from '../core/release.mjs';
import { findManifests, scan } from '../bin/export-oss.mjs';

const put = (dir, rel, text = 'x') => { mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); writeFileSync(path.join(dir, rel), text); };

test('会发出去的文件：Git 忽略的（测试在导出目录里生出来的运行态）不算', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'export-review-'));
  try {
    execFileSync('git', ['init', '-q', dir]);
    put(dir, '.gitignore', '/runtime/\n');
    put(dir, 'a.js');
    put(dir, 'runtime/tls/tls.key', ['-----BEGIN', 'EC PRIVATE KEY-----'].join(' '));
    assert.deepEqual(publishFiles(dir).sort(), ['.gitignore', 'a.js']);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('不该带的文件：钥匙、签名口令、数据库、视频、模型、个人数据目录、超过 5 MB 的都拦下，占位 .gitkeep 不算', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'export-review-'));
  try {
    const list = ['ok.js', 'runtime/.gitkeep', 'runtime/devices.json', 'x/.catbox/chat.json', 'signing/README.md', 'a/tls.key', 'a/android-keystore.pass', 'a/.env', 'd/x.sqlite3', 'v/a.mp4', 'm/w.gguf', 'big.bin'];
    for (const f of list) put(dir, f);
    writeFileSync(path.join(dir, 'big.bin'), Buffer.alloc((5 << 20) + 1));
    const bad = badFiles(dir, list).map(x => x.file).sort();
    assert.deepEqual(bad, list.filter(f => !['ok.js', 'runtime/.gitkeep'].includes(f)).sort());
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('密钥扫描：第三方压缩代码里把变量名当密钥的误报去掉，别处的照报，不会发出去的文件不报', () => {
  const publish = ['src/a.js', 'lib/vendor/xterm.js'];
  const list = [
    { File: 'src/a.js', StartLine: 3, RuleID: 'github-pat' },
    { File: 'lib/vendor/xterm.js', StartLine: 1, RuleID: 'generic-api-key' },
    { File: 'lib/vendor/xterm.js', StartLine: 1, RuleID: 'private-key' },
    { File: 'runtime/tls.key', StartLine: 1, RuleID: 'private-key' },
  ];
  assert.deepEqual(realLeaks(list, publish).map(x => `${x.file} ${x.rule}`), ['src/a.js github-pat', 'lib/vendor/xterm.js private-key']);
});

test('本机路径与凭据：只查给的文件，白名单里那一段所在的行不报', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'export-review-'));
  try {
    put(dir, 'a.md', `看 ${homedir()}/x\n`);
    // 拼出来，免得这份测试自己被扫成凭据
    const cred = `{"${'access'}_token": "FAKE-${'1234'}56789"}\n`;
    put(dir, 'b.py', cred);
    put(dir, 'c.py', cred);
    const hits = scan(dir, { files: ['a.md', 'b.py'], ignore: [] });
    assert.deepEqual(hits.map(h => h.split(':')[0]).sort(), ['a.md', 'b.py']);
    assert.deepEqual(scan(dir, { files: ['a.md', 'b.py'], ignore: ['"access_token": "FAKE-'] }).map(h => h.split(':')[0]), ['a.md']);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('导出目录自成仓库：不再借用外面总仓库的 .gitignore', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'export-review-'));
  try {
    execFileSync('git', ['init', '-q', dir]);
    put(dir, '.gitignore', '*.sqlite3\n');
    const sub = path.join(dir, 'out', 'repo');
    put(sub, 'a.js');
    const ignored = () => { try { execFileSync('git', ['check-ignore', '-q', '--no-index', 'x/a.sqlite3'], { cwd: sub }); return true; } catch { return false; } };
    assert.equal(ignored(), true);
    ownRepo(sub);
    assert.equal(ignored(), false, '导出的仓库自己没写这条规则，就该查得出来');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// 各公开仓库根上的 .gitignore（清单里导到仓库根的那一份）兜底拦着数据库、视频原片、大模型和钥匙
const roots = findManifests().filter(m => m.repo).map(m => ({ repo: m.repo, from: (m.include || []).find(i => i.to === '.')?.from })).filter(r => r.from);
test('每个公开仓库的 .gitignore 都拦着数据库、视频原片、大模型、钥匙和 Python 缓存', { skip: !roots.length && '没有导出清单（导出的公开版）' }, () => {
  const root = path.resolve(import.meta.dirname, '..', '..');
  for (const { repo, from } of roots) {
    const dir = mkdtempSync(path.join(tmpdir(), 'export-ignore-'));
    try {
      execFileSync('git', ['init', '-q', dir]);
      let rules = '';
      try { rules = readFileSync(path.join(root, from, '.gitignore'), 'utf8'); } catch { /* 没有 */ }
      put(dir, '.gitignore', rules);
      for (const f of ['x/a.sqlite3', 'x/a.db', 'x/a.mp4', 'x/a.mov', 'x/a.gguf', 'x/a.safetensors', 'x/a.keystore', 'x/.env', 'x/__pycache__/a.pyc', 'x/.venv/bin/python']) {
        let ignored = true;
        try { execFileSync('git', ['check-ignore', '-q', '--no-index', f], { cwd: dir }); } catch { ignored = false; }
        assert.ok(ignored, `${repo} 的 .gitignore（${from}）该拦着 ${f}`);
      }
      // 同一清单里导出的 skills/<名> 不能被根 .gitignore 的 /skills/* 误拦
      const manifest = findManifests().find(m => m.repo === repo);
      for (const inc of manifest?.include || []) {
        if (!/^skills\/[^/]+$/.test(inc.to || '')) continue;
        let ignored = true;
        try { execFileSync('git', ['check-ignore', '-q', '--no-index', `${inc.to}/SKILL.md`], { cwd: dir }); } catch { ignored = false; }
        assert.equal(ignored, false, `${repo} 的 .gitignore（${from}）拦住了导出的技能 ${inc.to}，补一行 !/${inc.to}/`);
      }
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
});

test('导出自测只测有改动的仓库：无改动跳过，有改动或首次导出必测，--all-tests 强制全测', () => {
  const top = mkdtempSync(path.join(tmpdir(), 'export-select-'));
  const env = { ...process.env, GIT_AUTHOR_NAME: 'dev', GIT_AUTHOR_EMAIL: 'dev@users.noreply.github.com', GIT_COMMITTER_NAME: 'dev', GIT_COMMITTER_EMAIL: 'dev@users.noreply.github.com' };
  const g = (cwd, ...a) => execFileSync('git', ['-C', cwd, ...a], { env, stdio: 'ignore' });
  try {
    const clean = path.join(top, 'clean'), dirty = path.join(top, 'dirty'), fresh = path.join(top, 'fresh');
    for (const d of [clean, dirty, fresh]) { mkdirSync(d, { recursive: true }); g(d, 'init', '-q'); }
    put(clean, 'README.md', '# ok\n'); g(clean, 'add', '.'); g(clean, 'commit', '-qm', 'v1');
    put(dirty, 'README.md', '# ok\n'); g(dirty, 'add', '.'); g(dirty, 'commit', '-qm', 'v1'); put(dirty, 'a.js', '1\n');
    put(fresh, 'README.md', '# new\n');
    assert.equal(hasRepoChanges(clean), false);
    assert.equal(hasRepoChanges(dirty), true);
    assert.equal(hasRepoChanges(fresh), true);
    assert.deepEqual(selectTestRepos(['clean', 'dirty', 'fresh'], r => path.join(top, r)), { changed: ['dirty', 'fresh'], skipped: ['clean'] });
    assert.deepEqual(selectTestRepos(['clean', 'dirty', 'fresh'], r => path.join(top, r), { all: true }), { changed: ['clean', 'dirty', 'fresh'], skipped: [] });
  } finally { rmSync(top, { recursive: true, force: true }); }
});

test('推完克隆文件完整性校验：对照本机 HEAD 检出漏推、多出与缺关键文件', () => {
  const top = mkdtempSync(path.join(tmpdir(), 'export-integrity-'));
  const env = { ...process.env, GIT_AUTHOR_NAME: 'dev', GIT_AUTHOR_EMAIL: 'dev@users.noreply.github.com', GIT_COMMITTER_NAME: 'dev', GIT_COMMITTER_EMAIL: 'dev@users.noreply.github.com' };
  const g = (cwd, ...a) => execFileSync('git', ['-C', cwd, ...a], { env, stdio: 'ignore' });
  try {
    const local = path.join(top, 'local'), remote = path.join(top, 'remote');
    for (const d of [local, remote]) { mkdirSync(d, { recursive: true }); g(d, 'init', '-q'); }
    for (const d of [local, remote]) { put(d, 'README.md', '# hi\n'); put(d, 'LICENSE', 'MIT\n'); put(d, 'a.js', '1\n'); g(d, 'add', '.'); g(d, 'commit', '-qm', 'v1'); }
    assert.equal(verifyCloneFiles(local, remote).ok, true);
    put(local, 'b.js', '2\n'); g(local, 'add', '.'); g(local, 'commit', '-qm', 'v2');
    put(remote, 'extra.js', '3\n'); g(remote, 'rm', '-q', 'LICENSE'); g(remote, 'add', '.'); g(remote, 'commit', '-qm', 'bad');
    const bad = verifyCloneFiles(local, remote);
    assert.equal(bad.ok, false);
    assert.deepEqual(bad.missing, ['LICENSE', 'b.js']);
    assert.deepEqual(bad.extra, ['extra.js']);
    assert.deepEqual(bad.missingKey, ['LICENSE']);
  } finally { rmSync(top, { recursive: true, force: true }); }
});

test('导出自测指纹缓存：同指纹仓库直接跳过，改了内容或传 --all-tests 时重测', () => {
  const top = mkdtempSync(path.join(tmpdir(), 'export-cache-'));
  try {
    const file = path.join(top, 'release', 'export-cache.json');
    assert.deepEqual(readExportCache(file), { tests: {}, windows: {} });
    writeExportCache(file, { tests: { catbox: 'aaa111', cupcat: 'bbb222' }, windows: { catbox: 'aaa111' } });
    const loaded = readExportCache(file);
    assert.equal(loaded.tests.catbox, 'aaa111');
    assert.equal(loaded.windows.catbox, 'aaa111');
    // 只改了 cupcat 的指纹：catbox 复用，cupcat 和新仓重测
    assert.deepEqual(
      filterByStamp(['catbox', 'cupcat', 'travelcat'], { catbox: 'aaa111', cupcat: 'bbb999', travelcat: 'ccc333' }, loaded.tests),
      { todo: ['cupcat', 'travelcat'], reused: ['catbox'] },
    );
    // --all-tests 强制全测
    assert.deepEqual(
      filterByStamp(['catbox', 'cupcat'], { catbox: 'aaa111', cupcat: 'bbb222' }, loaded.tests, { all: true }),
      { todo: ['catbox', 'cupcat'], reused: [] },
    );
  } finally { rmSync(top, { recursive: true, force: true }); }
});
