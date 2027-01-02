// 快照脚本单元测试（纯函数和 stub，不依赖本机 restic / rclone）：
// 1. rclone 目录通过 withPath 拼到 PATH 最前，不引入大小写冲突的 PATH 键；
// 2. restoreFrom 遇到纯 symlink 忽略错误放行，同时出现真实 Fatal 错误时仍抛出失败。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chatDirs, excludeArgs, fullerThan, isHiddenDir, keepCopies, parseAt, pickSnapshot, resticLiteral, sizeOf, snapshotPaths, unbackedDirs, countChats, moreChats, rivals } from '../core/snapshot-plan.mjs';
import { backupSizes } from '../core/dev.mjs';
import { findCommand, withPath } from '../lib/os.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const snapshotScript = path.join(here, '..', 'bin', 'snapshot.mjs');
const runCmd = (cmd, args, opts = {}) => new Promise(resolve => {
  execFile(cmd, args, { encoding: 'utf8', maxBuffer: 8 << 20, timeout: 30e3, windowsHide: true, ...opts }, (err, stdout = '', stderr = '') => {
    resolve({ status: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout, stderr });
  });
});

function makeFakeBins(dir) {
  const rcloneDir = path.join(dir, 'rclone-bin');
  const resticDir = path.join(dir, 'restic-bin');
  mkdirSync(rcloneDir, { recursive: true });
  mkdirSync(resticDir, { recursive: true });
  const ext = process.platform === 'win32' ? '.exe' : '';
  const fakeRestic = path.join(resticDir, `restic${ext}`);
  const fakeRclone = path.join(rcloneDir, `rclone${ext}`);
  writeFileSync(fakeRestic, '');
  writeFileSync(fakeRclone, '');
  if (process.platform !== 'win32') {
    chmodSync(fakeRestic, 0o755);
    chmodSync(fakeRclone, 0o755);
  }
  return { rcloneDir, resticDir };
}

test('snapshot.mjs：rclone 目录经 withPath 置顶且不产生重复大小写 PATH 键', async () => {
  const top = mkdtempSync(path.join(tmpdir(), 'snap-path-'));
  try {
    const root = path.join(top, 'CatBox'), home = path.join(root, 'runtime');
    mkdirSync(home, { recursive: true });
    const { rcloneDir, resticDir } = makeFakeBins(top);
    const outFile = path.join(top, 'captured-env.json');
    const stub = path.join(top, 'stub.mjs');
    writeFileSync(stub, `
      import child from 'node:child_process';
      import { syncBuiltinESMExports } from 'node:module';
      import { writeFileSync } from 'node:fs';
      child.spawnSync = (_cmd, args, opts) => {
        if (args[0] === 'snapshots') {
          const pathKeys = Object.keys(opts.env || {}).filter(k => k.toUpperCase() === 'PATH');
          writeFileSync(${JSON.stringify(outFile)}, JSON.stringify({ pathKeys, value: opts.env[pathKeys[0]] || '' }));
          return { status: 0, stdout: '[]', stderr: '' };
        }
        return { status: 0, stdout: '', stderr: '' };
      };
      syncBuiltinESMExports();
    `);
    const baseEnv = { ...process.env };
    for (const k of Object.keys(baseEnv)) if (k.toUpperCase() === 'PATH') delete baseEnv[k];
    const key = process.platform === 'win32' ? 'Path' : 'PATH';
    baseEnv[key] = [resticDir, rcloneDir, process.env[key] || process.env.PATH || ''].filter(Boolean).join(path.delimiter);
    const res = await runCmd(process.execPath, ['--import', pathToFileURL(stub).href, snapshotScript, 'list'], {
      env: { ...baseEnv, CATBOX_ROOT: root, CATBOX_HOME: home, CATBOX_DATA: home, CATBOX_USER_HOME: top, CATBOX_SNAPSHOT_REPO: path.join(top, 'repo') },
    });
    assert.equal(res.status, 0, res.stderr);
    const expectedRclone = findCommand('rclone', withPath(baseEnv));
    assert.ok(expectedRclone, '测试环境应能找到 rclone（本机或假命令）');
    const captured = JSON.parse(readFileSync(outFile, 'utf8'));
    assert.deepEqual(captured.pathKeys, [key], '只应存在一个 PATH 键且保留原大小写');
    assert.equal(captured.value.split(path.delimiter)[0], path.dirname(expectedRclone), 'rclone 目录应排在 PATH 最前');
  } finally {
    rmSync(top, { recursive: true, force: true });
  }
});

test('snapshot.mjs restoreFrom：纯 symlink 忽略错误放行，混入真实 Fatal 错误时必须失败', async () => {
  const top = mkdtempSync(path.join(tmpdir(), 'snap-restore-'));
  try {
    const root = path.join(top, 'CatBox'), home = path.join(root, 'runtime'), srcDir = path.join(root, 'chats', 'a');
    mkdirSync(home, { recursive: true });
    mkdirSync(srcDir, { recursive: true });
    const { resticDir } = makeFakeBins(top);
    const inRepo = srcDir.replace(/^([A-Za-z]):/, '/$1').replace(/\\/g, '/');
    const stub = path.join(top, 'stub.mjs');
    writeFileSync(stub, `
      import child from 'node:child_process';
      import { syncBuiltinESMExports } from 'node:module';
      import { mkdirSync, writeFileSync } from 'node:fs';
      import path from 'node:path';
      const source = ${JSON.stringify(inRepo)};
      child.spawnSync = (_cmd, args) => {
        if (args[0] === 'snapshots') return { status: 0, stdout: JSON.stringify([{ id: 's1', short_id: 's1', time: '2026-01-01T00:00:00Z', paths: [source] }]), stderr: '' };
        if (args[0] === 'restore') {
          const dest = args[args.indexOf('--target') + 1];
          mkdirSync(dest, { recursive: true });
          writeFileSync(path.join(dest, 'ok.txt'), 'ok');
          return { status: 1, stdout: '', stderr: process.env.TEST_RESTORE_STDERR || '' };
        }
        return { status: 0, stdout: '', stderr: '' };
      };
      syncBuiltinESMExports();
    `);
    const baseEnv = { ...process.env };
    const key = process.platform === 'win32' ? (Object.keys(baseEnv).find(k => k.toUpperCase() === 'PATH') || 'Path') : 'PATH';
    baseEnv[key] = [resticDir, baseEnv[key] || ''].filter(Boolean).join(path.delimiter);
    const runRestore = (targetName, stderr) => runCmd(process.execPath, ['--import', pathToFileURL(stub).href, snapshotScript, 'restore', path.join(top, targetName)], {
      env: { ...baseEnv, CATBOX_ROOT: root, CATBOX_HOME: home, CATBOX_DATA: home, CATBOX_USER_HOME: top, CATBOX_SNAPSHOT_REPO: path.join(top, 'repo'), TEST_RESTORE_STDERR: stderr },
    });

    // 仅 symlink 忽略错误 + 汇总 Fatal: There were 1 errors → 放行
    const ok = await runRestore('out-ok', 'ignoring error for /a/link: symlink ../b /a/link: A required privilege is not held by the client.\nFatal: There were 1 errors\n');
    assert.equal(ok.status, 0, ok.stderr);
    assert.match(ok.stderr, /有 1 个链接没建成/);

    // 同时有 symlink 忽略错误和真实 Fatal 错误 → 必须失败
    const bad = await runRestore('out-bad', 'ignoring error for /a/link: symlink ../b /a/link: privilege error\nFatal: unable to save file: no space left on device\n');
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /no space left on device/);

    // 同时有 symlink 忽略错误和其他非 symlink 忽略错误 → 必须失败
    const bad2 = await runRestore('out-bad2', 'ignoring error for /a/link: symlink ../b /a/link: privilege error\nignoring error for /a/file: permission denied\nFatal: There were 2 errors\n');
    assert.equal(bad2.status, 1);
    assert.match(bad2.stderr, /permission denied/);
  } finally {
    rmSync(top, { recursive: true, force: true });
  }
});

test('无痕对话仅凭 chat.json hidden:true（无 .catbox-nobackup）：unbackedDirs、chatDirs、excludeArgs、keepCopies、sizeOf 与 backupSizes 全部排除', async () => {
  const top = mkdtempSync(path.join(tmpdir(), 'snap-hidden-only-'));
  try {
    const root = path.join(top, 'CatBox'), chats = path.join(root, 'chats'), data = path.join(chats, '.catbox');
    const put = (f, s = 'x') => { mkdirSync(path.dirname(f), { recursive: true }); writeFileSync(f, s); };
    const normal = path.join(chats, '普通');
    const hidden = path.join(chats, '私密[1]');
    const hiddenChild = path.join(hidden, '子对话');
    put(path.join(normal, '.catbox', 'chat.json'), JSON.stringify({ id: 'normal', backup: { keep: ['.local/ok.txt'] } }));
    put(path.join(normal, '.local', 'ok.txt'), 'ok');
    put(path.join(normal, 'note.md'), 'normal-content');
    // 无痕目录及子目录均不写 .catbox-nobackup，仅父目录 chat.json 声明 hidden: true
    put(path.join(hidden, '.catbox', 'chat.json'), JSON.stringify({ id: 'secret', hidden: true, backup: { keep: ['.local/secret.txt'] } }));
    put(path.join(hidden, '.local', 'secret.txt'), 'top-secret');
    put(path.join(hidden, 'secret.md'), 'x'.repeat(2048));
    put(path.join(hiddenChild, '.catbox', 'chat.json'), JSON.stringify({ id: 'child', backup: { keep: ['.local/child.txt'] } }));
    put(path.join(hiddenChild, '.local', 'child.txt'), 'child-secret');
    put(path.join(hiddenChild, 'child.md'), 'y'.repeat(1024));

    assert.equal(isHiddenDir(normal), false);
    assert.equal(isHiddenDir(hidden), true);

    const unbacked = unbackedDirs([chats]);
    assert.ok(unbacked.includes(hidden), 'unbackedDirs 必须找出仅靠 hidden:true 标记的目录');
    assert.ok(!unbacked.includes(normal), '普通目录不应被 unbackedDirs 排除');

    const dirs = chatDirs(chats);
    assert.ok(dirs.includes(normal), 'chatDirs 保留普通对话');
    assert.ok(!dirs.includes(hidden) && !dirs.includes(hiddenChild), 'chatDirs 必须跳过无痕对话及其子目录');

    const args = excludeArgs(root, [chats]);
    const wantEx = resticLiteral(hidden);
    const idx = args.indexOf(wantEx);
    assert.ok(idx > 0 && args[idx - 1] === '--exclude', 'excludeArgs 必须包含转义后的无痕目录 --exclude 参数');

    const kept = await keepCopies({ chatsDir: chats, templatesDir: path.join(root, 'templates'), root, dataDir: data });
    assert.deepEqual(kept.map(x => x.dir), [normal], 'keepCopies 只扫描普通对话，不碰无痕对话及其子目录');
    assert.equal(existsSync(path.join(hidden, '.catbox', 'keep')), false);
    assert.equal(existsSync(path.join(hiddenChild, '.catbox', 'keep')), false);

    assert.equal(await sizeOf(hidden), 0, 'sizeOf 对无痕目录返回 0');
    assert.equal(await sizeOf(chats), await sizeOf(normal), 'sizeOf(chats) 不统计无痕目录及其子目录');

    const sizes = await backupSizes(data, [
      { id: 'normal', name: '普通', dir: normal, backup: { keep: ['.local/ok.txt'] } },
      { id: 'secret', name: '私密', dir: hidden, backup: { keep: ['.local/secret.txt'] } },
    ]);
    assert.deepEqual(sizes.chats.map(x => x.name), ['普通'], 'backupSizes 排除仅靠 chat.json hidden:true 标记的无痕目录');
  } finally {
    rmSync(top, { recursive: true, force: true });
  }
});

test('snapshot.mjs restore：目标路径是已存在的普通文件时返回中文友好提示并退出非零', async () => {
  const top = mkdtempSync(path.join(tmpdir(), 'snap-restore-file-'));
  try {
    const root = path.join(top, 'CatBox'), home = path.join(root, 'runtime');
    mkdirSync(home, { recursive: true });
    const { resticDir } = makeFakeBins(top);
    const destFile = path.join(top, 'existing.txt');
    writeFileSync(destFile, 'already a file');
    const stub = path.join(top, 'stub.mjs');
    writeFileSync(stub, `
      import child from 'node:child_process';
      import { syncBuiltinESMExports } from 'node:module';
      child.spawnSync = () => { throw new Error('should not invoke restic when target is a regular file'); };
      syncBuiltinESMExports();
    `);
    const baseEnv = { ...process.env };
    const key = process.platform === 'win32' ? (Object.keys(baseEnv).find(k => k.toUpperCase() === 'PATH') || 'Path') : 'PATH';
    baseEnv[key] = [resticDir, baseEnv[key] || ''].filter(Boolean).join(path.delimiter);
    const res = await runCmd(process.execPath, ['--import', pathToFileURL(stub).href, snapshotScript, 'restore', destFile], {
      env: { ...baseEnv, CATBOX_ROOT: root, CATBOX_HOME: home, CATBOX_DATA: home, CATBOX_USER_HOME: top, CATBOX_SNAPSHOT_REPO: path.join(top, 'repo') },
    });
    assert.notEqual(res.status, 0);
    assert.match(res.stderr, /目标路径不是目录/);
    assert.doesNotMatch(res.stderr, /cannot create target directory/i);
  } finally {
    rmSync(top, { recursive: true, force: true });
  }
});

test('备份页的聊天记录：猫窝这一段带 root，页面照界面语言译它的名字', async () => {
  const top = mkdtempSync(path.join(tmpdir(), 'snap-root-name-'));
  try {
    const nodes = ['catbox', 'mine'].map(id => ({ id, name: id === 'catbox' ? '猫窝' : '我的', dir: path.join(top, id) }));
    for (const n of nodes) { mkdirSync(path.join(n.dir, '.catbox', 'history', '2026-12'), { recursive: true }); }
    const { archive } = await backupSizes(path.join(top, 'data'), nodes);
    assert.deepEqual(archive.map(a => [a.name, !!a.root]), [['猫窝', true], ['我的', false]]);
    assert.match(readFileSync(new URL('../tabs/settings/data.js', import.meta.url), 'utf8'), /user: !a\.root/);
  } finally { rmSync(top, { recursive: true, force: true }); }
});

test('--at：只写日期算到那天结束，写得不对不当成「那之前没有快照」', () => {
  assert.equal(+parseAt('2026-03-05'), +new Date(2026, 2, 5, 23, 59, 59));
  assert.equal(+parseAt('2026-03-05 14:30'), +new Date(2026, 2, 5, 14, 30, 0));
  assert.equal(+parseAt('2026-03-05T00:00:07'), +new Date(2026, 2, 5, 0, 0, 7));
  assert.equal(+parseAt('2026-03-05T14:30:01.123456-08:00'), Date.parse('2026-03-05T22:30:01.123Z'));
  for (const bad of ['', '昨天', '2026-13-01', '2026-02-30', '2026-03-05 25:00', '03-05']) assert.equal(parseAt(bad), null, bad);
});

test('快照：回到某个时间取那之前最近的一张', () => {
  const list = [{ id: 'a', time: '2026-12-16T10:00:00Z' }, { id: 'b', time: '2026-12-16T11:00:00Z' }, { id: 'c', time: '2026-12-16T12:00:00Z' }];
  assert.equal(pickSnapshot(list).id, 'c');
  assert.equal(pickSnapshot(list, '2026-12-16T11:30:00Z').id, 'b');
  assert.equal(pickSnapshot(list, '2026-12-16T09:00:00Z'), null);
});

test('快照：Agent 只带设置和记忆，不带登录钥匙和会话记录', () => {
  const home = mkdtempSync(path.join(tmpdir(), 'snap-home-'));
  try {
    for (const f of ['.claude/projects/p1/memory/a.md', '.claude/projects/p1/s.jsonl', '.claude/projects/p2/x.jsonl', '.codex/config.toml', '.codex/auth.json', '.gemini/oauth_creds.json', '.gemini/settings.json']) {
      mkdirSync(path.dirname(path.join(home, f)), { recursive: true }); writeFileSync(path.join(home, f), 'x');
    }
    assert.deepEqual(snapshotPaths({ root: '/r', home }), [path.resolve('/r'), ...['.claude/projects/p1/memory', '.codex/config.toml', '.gemini/settings.json'].map(f => path.join(home, f))]);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('备份占用的历史：一周内全留，更早的每天留最后一笔，五年前的扔掉', async () => {
  const { thinHistory } = await import('../core/snapshot-plan.mjs');
  const now = Date.parse('2026-06-30T12:00:00Z'), h = 3600e3;
  const pts = [
    { at: new Date(now - 6 * 366 * 86400e3).toISOString(), size: 1 },
    { at: '2026-06-01T01:00:00Z', size: 2 }, { at: '2026-06-01T23:00:00Z', size: 3 },
    { at: new Date(now - 2 * h).toISOString(), size: 4 }, { at: new Date(now - h).toISOString(), size: 5 },
  ];
  assert.deepEqual(thinHistory(pts, now).map(p => p.size), [3, 4, 5]);
});

test('恢复前看一眼：最新一张不到前面的一半才停；没记文件数的、小仓库不管', () => {
  const s = (id, n, h) => ({ id, time: new Date(Date.UTC(2026, 5, 1, h)).toISOString(), ...(n ? { summary: { total_files_processed: n } } : {}) });
  assert.equal(fullerThan([s('a', 900, 1), s('b', 1000, 2), s('c', 20, 3)], s('c', 20, 3)).id, 'b');
  assert.equal(fullerThan([s('a', 900, 1), s('c', 600, 3)], s('c', 600, 3)), null);
  assert.equal(fullerThan([s('a', 40, 1), s('c', 3, 3)], s('c', 3, 3)), null); assert.equal(fullerThan([s('a', 900, 1), s('c', 0, 3)], s('c', 0, 3)), null);
  // 新电脑的空壳拍了几百张：旧电脑那张照样比得到；同一台自己很久以前的不翻
  const at = (id, n, i, tag) => ({ id, time: new Date(Date.UTC(2026, 0, 1) + i * 3600e3).toISOString(), hostname: 'x', tags: [tag], summary: { total_files_processed: n } });
  const shells = Array.from({ length: 300 }, (_, i) => at(`n${i}`, 20, i + 10, '新')), last = shells.at(-1);
  assert.equal(fullerThan([at('old', 1000, 1, '旧'), at('old2', 1000, 2, '旧'), ...shells], last).id, 'old2');
  assert.equal(fullerThan([at('was', 1000, 1, '新'), ...shells], last), null);
});

test('每月恢复演练默认时间错开每日快照', async () => {
  const { SNAPSHOT_TASKS } = await import('../core/backup-target.mjs');
  const drill = SNAPSHOT_TASKS.find(t => t.id === 'monthly-restore-drill');
  assert.ok(drill && drill.when !== '0 5 1 * *', '每月恢复演练默认时间应错开 05:00 的每日快照');
});

test('恢复前看一眼：数对话只数对话总目录里的，归档、猫窝、别处的不算；别的电脑的对话更多就停，这台自己的要多出一倍', () => {
  const f = p => `/Users/x/CatBox/${p}/.catbox/chat.json`;
  assert.equal(countChats([f('chats/猫窝'), f('chats/甲'), f('chats/甲/乙'), f('chats/.catbox/archived/t/丙'), f('templates/a/chats/样例'), '/Users/x/CatBox/chats/甲/chat.json']), 2);
  assert.equal(countChats([f('chats/甲')]), 1, '猫窝还没有 chat.json 的'); assert.equal(countChats([f('chats/猫窝')]), 0); assert.equal(countChats([]), 0);
  assert.equal(countChats(['/C/Users/x/CatBox/chats/猫窝/.catbox/chat.json', '/C/Users/x/CatBox/chats/甲/.catbox/chat.json']), 1);
  const s = (id, h, tag) => ({ id, time: new Date(2026, 5, 1, h).toISOString(), hostname: 'x', tags: [tag] });
  const list = [s('o1', 1, '旧'), s('o2', 2, '旧'), s('n1', 30, '新'), s('n2', 54, '新'), s('n3', 55, '新')], pick = list.at(-1);
  assert.deepEqual(rivals(list, pick).map(x => x.id), ['n2', 'n1', 'o2'], '别的电脑取最近一张，自己的每天一张');
  const more = o => moreChats(list, pick, new Map(Object.entries(o)))?.id;
  assert.equal(more({ n3: 0, o2: 1 }), 'o2'); assert.equal(more({ n3: 5, o2: 6 }), 'o2'); assert.equal(more({ n3: 6, o2: 6 }), undefined);
  assert.equal(more({ n3: 3, n2: 6 }), undefined); assert.equal(more({ n3: 2, n2: 6 }), 'n2'); assert.equal(more({ n3: 0, n2: 0, o2: 0 }), undefined);
});
