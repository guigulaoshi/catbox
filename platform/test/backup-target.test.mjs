// 备份存到哪（core/backup-target.mjs）：文件夹要选对；没选过时 Drive 授权了算 Drive；选了拍快照的挂上猫窝三条定时，改选别的就关掉
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { applyTarget, backupHealth, backupView, belongsToBackupRepo, checkFolder, repoOf, targetStatus } from '../core/backup-target.mjs';

const fakeSchedules = () => {
  const rows = [];
  return { rows, list: async () => rows, save: async (owner, t) => { const i = rows.findIndex(x => x.id === t.id); if (i < 0) rows.push({ owner, ...t }); else rows[i] = { owner, ...t }; } };
};

test('备份记录只显示当前仓库的记录，旧格式按选定时间兼容', () => {
  const at = '2026-01-01T00:00:00Z', ms = Date.parse(at);
  assert.equal(belongsToBackupRepo({ at, repository: 'A' }, 'A', ms + 1), true);
  assert.equal(belongsToBackupRepo({ at, repository: 'A' }, 'B', ms - 1), false);
  assert.equal(belongsToBackupRepo({ at, repository: 'A' }, '', ms - 1), false);
  assert.equal(belongsToBackupRepo({ at }, 'A', ms - 1), true);
  assert.equal(belongsToBackupRepo({ at }, 'A', ms + 1), false);
});

test('备份地方：文件夹选得不对的当场说', async () => {
  const top = mkdtempSync(path.join(tmpdir(), 'bk-target-'));
  const root = path.join(top, 'CatBox'), inside = path.join(root, 'chats'), file = path.join(top, 'f.txt'), ok = path.join(top, 'disk');
  mkdirSync(inside, { recursive: true }); mkdirSync(ok); writeFileSync(file, 'x');
  try {
    assert.equal(await checkFolder('', root), '要写完整的文件夹路径');
    assert.equal(await checkFolder('disk', root), '要写完整的文件夹路径');
    assert.equal(await checkFolder(path.join(top, 'nope'), root), '这个文件夹不存在');
    assert.equal(await checkFolder(file, root), '这不是文件夹');
    assert.equal(await checkFolder(inside, root), '不能选 CatBox 里面的文件夹');
    assert.equal(await checkFolder(root, root), '不能选 CatBox 里面的文件夹');
    assert.equal(await checkFolder(ok, root), '');
  } finally { rmSync(top, { recursive: true, force: true }); }
});

test('备份地方：没选过看 Drive 授权；选了拍快照的挂上三条定时，改选整机备份全关掉，原来的时间和命令不动', async () => {
  const top = mkdtempSync(path.join(tmpdir(), 'bk-target-'));
  const data = path.join(top, 'data'), disk = path.join(top, 'disk'), root = path.join(top, 'CatBox');
  mkdirSync(data); mkdirSync(disk); mkdirSync(root);
  const s = fakeSchedules();
  const base = { dataDir: data, root, schedules: s, catboxDir: path.join(root, 'chats', '猫窝'), platformDir: path.join(root, 'platform') };
  try {
    assert.deepEqual(await targetStatus({ dataDir: data, driveAuthorized: true }), { kind: 'drive', configured: true, repo: 'rclone:cbdrive:CatBox/snapshots' });
    assert.equal((await targetStatus({ dataDir: data, driveAuthorized: false })).configured, false);
    await applyTarget({ ...base, kind: 'timemachine' });
    assert.equal((s.rows).length, 0, '没挂过的不新建一堆关着的');
    await applyTarget({ ...base, kind: 'folder', folder: disk });
    let got = s.rows;
    assert.deepEqual(got.map(t => [t.id, t.off]), [['hourly-snapshot', false], ['daily-snapshot-prune', false], ['monthly-restore-drill', false]]);
    assert.equal(got[0].command, 'node "../../platform/bin/snapshot.mjs" backup');
    assert.equal(repoOf(await targetStatus({ dataDir: data })), path.join(disk, 'catbox-snapshots'));
    got[0].when = '0 * * * *';
    await applyTarget({ ...base, kind: 'timemachine' });
    got = s.rows;
    assert.ok(got.every(t => t.off));
    assert.equal(got[0].when, '0 * * * *', '用户改过的时间留着');
    assert.equal((await targetStatus({ dataDir: data, driveAuthorized: true })).kind, 'timemachine', '选过就不再按 Drive 授权猜');
    await assert.rejects(applyTarget({ ...base, kind: 'cloud' }), /不认得/);
  } finally { rmSync(top, { recursive: true, force: true }); }
});

test('备份文件夹写 ~/ 开头的：换成用户主目录下的，不是根目录下的', async () => {
  const { expandHome } = await import('../core/backup-target.mjs');
  const { homedir } = await import('node:os');
  assert.equal(expandHome('~/备份'), path.join(homedir(), '备份'));
  assert.equal(expandHome(' ~ '), homedir());
  assert.equal(expandHome('/Volumes/盘/~x'), '/Volumes/盘/~x');
  assert.notEqual(await checkFolder('~', '/nonexistent-root'), '要写完整的文件夹路径');
});

test('备份地方：自定义 chats 目录或运行数据目录在代码根之外时，同样拦住不能选进去', async () => {
  const top = mkdtempSync(path.join(tmpdir(), 'bk-custom-'));
  const root = path.join(top, 'code'), chats = path.join(top, 'custom-chats'), catbox = path.join(chats, '猫窝'), data = path.join(top, 'custom-home'), sub = path.join(chats, 'sub'), ok = path.join(top, 'ext');
  mkdirSync(catbox, { recursive: true }); mkdirSync(data, { recursive: true }); mkdirSync(sub, { recursive: true }); mkdirSync(ok, { recursive: true }); mkdirSync(root, { recursive: true });
  const s = fakeSchedules();
  const base = { dataDir: data, root, extraRoots: [chats], schedules: s, catboxDir: catbox, platformDir: path.join(root, 'platform') };
  try {
    await assert.rejects(applyTarget({ ...base, kind: 'folder', folder: chats }), /不能选 CatBox 里面的文件夹/);
    await assert.rejects(applyTarget({ ...base, kind: 'folder', folder: sub }), /不能选 CatBox 里面的文件夹/);
    await assert.rejects(applyTarget({ ...base, kind: 'folder', folder: data }), /不能选 CatBox 里面的文件夹/);
    await applyTarget({ ...base, kind: 'folder', folder: ok });
    assert.equal(repoOf(await targetStatus({ dataDir: data })), path.join(ok, 'catbox-snapshots'));
  } finally { rmSync(top, { recursive: true, force: true }); }
});

test('备份命令：猫窝目录经过软链也指得到脚本；以前写错的重选时换掉，用户自己的命令不动', { skip: process.platform === 'win32' && 'Windows 上普通用户建不了软链' }, async () => {
  const top = await realpath(await mkdtemp(path.join(tmpdir(), 'catbox-bt-link-')));
  try {
    const platformDir = path.join(top, 'CatBox', 'platform'), deep = path.join(top, 'disk', 'a', 'b', 'chats', '猫窝');
    await mkdir(path.join(platformDir, 'bin'), { recursive: true }); await writeFile(path.join(platformDir, 'bin', 'snapshot.mjs'), ''); await mkdir(deep, { recursive: true }); await mkdir(path.join(top, 'bk'));
    await symlink(path.join(top, 'disk', 'a', 'b', 'chats'), path.join(top, 'CatBox', 'chats'));
    const saved = new Map([['hourly-snapshot', { owner: 'catbox', id: 'hourly-snapshot', command: 'node "../../没有/snapshot.mjs" backup' }], ['daily-snapshot-prune', { owner: 'catbox', id: 'daily-snapshot-prune', command: 'sh my-prune.sh' }]]);
    const schedules = { list: async () => [...saved.values()], save: async (_o, t) => { saved.set(t.id, { owner: 'catbox', ...t }); } };
    await mkdir(path.join(top, 'data')); await applyTarget({ dataDir: path.join(top, 'data'), root: path.join(top, 'CatBox'), schedules, catboxDir: path.join(top, 'CatBox', 'chats', '猫窝'), platformDir, kind: 'folder', folder: path.join(top, 'bk') });
    for (const id of ['hourly-snapshot', 'monthly-restore-drill']) assert.equal(existsSync(path.resolve(deep, /"([^"]+)"/.exec(saved.get(id).command)[1])), true, `${id}：在真实目录里跑得到脚本`);
    assert.equal(saved.get('daily-snapshot-prune').command, 'sh my-prune.sh');
  } finally { await rm(top, { recursive: true, force: true }); }
});

test('备份状态：定时没跑起来、很久没拍成都不算好；脚本后来又拍成了就好', () => {
  const now = Date.parse('2026-06-10T12:00:00Z'), h = 3600e3, ok = at => ({ ok: true, at: new Date(at).toISOString() });
  assert.equal(backupHealth({ since: now - h, now }), null, '刚选好还没到点');
  assert.equal(backupHealth({ last: ok(now - h), task: { last: { ok: true, at: now - h } }, now }).ok, true);
  assert.equal(backupHealth({ last: ok(now - 3 * h), task: { last: { ok: false, at: now - h } }, now }).ok, false, '脚本没起来，只有定时知道');
  assert.equal(backupHealth({ last: ok(now - h), task: { last: { ok: false, at: now - 3 * h } }, now }).ok, true);
  assert.match(backupHealth({ last: ok(now - 3 * h), task: { last: { ok: false, at: now - h, cut: true } }, now }).error, /拍到一半被打断/);
  assert.match(backupHealth({ last: ok(now - 72 * h), now }).error, /3 天没拍成/);
  assert.deepEqual([backupHealth({ since: now - 72 * h, now }).ok, backupHealth({ since: now - 72 * h, now }).stale], [false, true]);
});

test('拍成过没有：只认这台往现在这个地方拍成的；没拍成过的带着原因，正在拍的认得出', () => {
  const now = Date.parse('2026-06-10T12:00:00Z'), iso = ms => new Date(ms).toISOString(), target = { kind: 'folder', folder: '/盘' }, repo = repoOf(target), since = now - 3600e3;
  const see = (runs, more = {}) => { const v = backupView({ target, runs, selectedAt: since, now, ...more }); return [v.made, v.running, v.last?.ok ?? null, v.last?.error || '']; };
  assert.deepEqual(see({}), [false, false, null, '']);
  assert.deepEqual(see({}, { task: { running: true } }), [false, true, null, '']);
  assert.deepEqual(see({}, { shot: { busy: true } }), [false, true, null, ''], '在等工具装好也算正在拍');
  const fail = { ok: false, at: iso(now - 60e3), repository: repo, error: '没权限' };
  assert.deepEqual(see({ backup: fail }), [false, false, false, '没权限']);
  assert.deepEqual(see({ backup: fail, made: { [repo]: { at: iso(since) } } }), [true, false, false, '没权限'], '以前拍成过，这次没成');
  assert.deepEqual(see({ backup: fail, prune: { ok: true, at: iso(now), repository: repo } })[0], true, '老版本没留 made');
  assert.deepEqual(see({ backup: { ok: true, at: iso(now), repository: '/别处' } }), [false, false, null, ''], '别处拍成的不算');
  assert.deepEqual(see({ backup: { ok: true, at: iso(now), repository: '/别处' }, made: { [repo]: { at: iso(now - 7200e3) } } }), [true, false, true, ''], '换走又换回来');
  assert.deepEqual(see({}, { shot: { busy: false, failed: { at: now, error: '起不来' } } }), [false, false, false, '起不来']);
  assert.deepEqual(see({}, { task: { last: { ok: false, at: now, summary: '出错了：没有 node' } } }), [false, false, false, '出错了：没有 node'], '脚本没起来：写定时记下的原因');
  assert.deepEqual(backupView({ target: { kind: 'timemachine' }, runs: { backup: fail } }), { last: null, made: false, running: false });
});
