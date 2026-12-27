// 每小时快照：默认整个根目录都备，能重装的、有副本的（视频原片）、Agent 的登录钥匙不备；能回到某个时间点；恢复演练能跑通
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { drillPart, pickSnapshot, snapshotPaths } from '../core/snapshot-plan.mjs';
import { findCommand, processRows, withPath } from '../lib/os.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const hasRestic = !!findCommand('restic', withPath(process.env));
const runCmd = (cmd, args, opts = {}) => new Promise(resolve => {
  execFile(cmd, args, { encoding: 'utf8', maxBuffer: 16 << 20, timeout: 120e3, windowsHide: true, ...opts }, (err, stdout = '', stderr = '') => {
    resolve({ status: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout, stderr });
  });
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

const resticOpt = { skip: hasRestic ? false : '没装 restic' };

describe('快照 restic 集成', { concurrency: 4 }, () => {
test('快照：拍、改、再拍，能回到改之前；视频、依赖、tools、runtime、标了不备的都不进；恢复演练通过', resticOpt, async () => {
  const top = mkdtempSync(path.join(tmpdir(), 'snap-'));
  const root = path.join(top, 'CatBox'), home = path.join(root, 'runtime'), user = path.join(top, 'user'), repo = path.join(top, 'repo');
  const put = (f, s = 'x') => { mkdirSync(path.dirname(f), { recursive: true }); writeFileSync(f, s); };
  put(path.join(root, 'chats/猫窝/AGENTS.md'), '第一版');
  put(path.join(root, 'chats/猫窝/.catbox/history/2026-12/talk.jsonl'), '{}'); // 演练要连子目录一起核对
  put(path.join(root, 'chats/cupcat/videos/a/project/edit.json'), '{"cuts":1}');
  put(path.join(root, 'chats/cupcat/videos/a/sources/raw.MOV'), 'video');
  put(path.join(root, 'chats/cupcat/.local/tool/node_modules/x.js'));
  put(path.join(root, 'chats/cupcat/.local/fx/venv/lib/big.so'));
  put(path.join(root, 'chats/小游戏/旧版/.catbox-nobackup'), '');
  put(path.join(root, 'chats/小游戏/旧版/game.js'));
  put(path.join(root, 'tools/model/weights.bin'));
  put(path.join(root, 'runtime/catbox.sqlite3'));
  put(path.join(user, '.claude/projects/p/memory/m.md'), '记忆');
  put(path.join(user, '.codex/auth.json'), '钥匙');
  const env = { ...process.env, CATBOX_ROOT: root, CATBOX_HOME: home, CATBOX_USER_HOME: user, CATBOX_SNAPSHOT_REPO: repo };
  const run = (...a) => runCmd(process.execPath, [path.join(here, '..', 'bin', 'snapshot.mjs'), ...a], { env });
  try {
    let p = await run('backup');
    assert.equal(p.status, 0, p.stderr);
    assert.match(p.stdout, /拍了快照/);
    const names = (await runCmd(findCommand('restic', withPath(process.env)), ['ls', 'latest', '--no-lock', '--no-cache'], { env: { ...process.env, RESTIC_REPOSITORY: repo, RESTIC_PASSWORD: 'catbox' } })).stdout;
    assert.ok(names.includes('猫窝') && !names.includes('旧版'), '标了不备的，目录名也不进');
    assert.notEqual((await run('restore', path.join(top, 'none'), path.join(root, 'chats/没有这个'))).status, 0, '快照里没有的不说恢复好了');
    assert.equal(new Set(Array.from({ length: 20 }, (_, i) => drillPart(new Date(2026, i, 1)))).size, 20, '二十个月轮完一遍');
    // 「回到改之前」：拿第一张自己记的时间当 --at（第二张一定比它晚：拍完第一张才开始改、再拍）
    const restic = findCommand('restic', withPath(process.env));
    const between = JSON.parse((await runCmd(restic, ['snapshots', '--json', '--no-lock', '--no-cache'], { env: { ...process.env, RESTIC_REPOSITORY: repo, RESTIC_PASSWORD: 'catbox' } })).stdout)[0].time;
    writeFileSync(path.join(root, 'chats/猫窝/AGENTS.md'), '第二版');
    assert.equal((await run('backup')).status, 0);
    // 回到改之前
    const back = path.join(top, 'back');
    p = await run('restore', back, '--at', between);
    assert.equal(p.status, 0, p.stderr);
    const at = f => path.join(back, root, f);
    assert.equal(readFileSync(at('chats/猫窝/AGENTS.md'), 'utf8'), '第一版');
    assert.ok(existsSync(at('chats/cupcat/videos/a/project/edit.json')), '剪辑文件要备');
    for (const f of ['chats/cupcat/videos/a/sources/raw.MOV', 'chats/cupcat/.local/tool/node_modules/x.js', 'chats/cupcat/.local/fx/venv/lib/big.so', 'chats/小游戏/旧版/game.js', 'tools/model/weights.bin', 'runtime/catbox.sqlite3']) assert.equal(existsSync(at(f)), false, `${f} 不该备`);
    assert.equal(readFileSync(path.join(back, user, '.claude/projects/p/memory/m.md'), 'utf8'), '记忆');
    assert.equal(existsSync(path.join(back, user, '.codex/auth.json')), false, '登录钥匙不备');
    // 最新一张
    p = await run('restore', path.join(top, 'now'));
    assert.equal(readFileSync(path.join(top, 'now', root, 'chats/猫窝/AGENTS.md'), 'utf8'), '第二版');
    // 清理和演练
    assert.equal((await run('prune')).status, 0);
    p = await run('drill');
    assert.equal(p.status, 0, p.stderr);
    assert.match(p.stdout, /恢复演练通过/);
    assert.equal(JSON.parse(readFileSync(path.join(home, 'snapshot-status.json'), 'utf8')).drill.ok, true);
  } finally { rmSync(top, { recursive: true, force: true }); }
});

test('快照：走 rclone 的仓库（Drive 就是这种）能拍能恢复', { skip: hasRestic && findCommand('rclone', withPath(process.env)) ? false : '没装 restic 或 rclone' }, async () => {
  const top = mkdtempSync(path.join(tmpdir(), 'snap-rclone-'));
  const root = path.join(top, 'CatBox'), home = path.join(root, 'runtime'), user = path.join(top, 'user');
  mkdirSync(path.join(root, 'chats/猫窝/.catbox'), { recursive: true });
  mkdirSync(home, { recursive: true });
  mkdirSync(user, { recursive: true });
  writeFileSync(path.join(root, 'chats/猫窝/.catbox/chat.json'), '{}');
  const env = { ...process.env, CATBOX_ROOT: root, CATBOX_HOME: home, CATBOX_USER_HOME: user, CATBOX_SNAPSHOT_REPO: 'rclone:cbtest:repo', RCLONE_CONFIG_CBTEST_TYPE: 'alias', RCLONE_CONFIG_CBTEST_REMOTE: top };
  const run = (...a) => runCmd(process.execPath, [path.join(here, '..', 'bin', 'snapshot.mjs'), ...a], { env });
  try {
    let p = await run('backup');
    assert.equal(p.status, 0, p.stderr);
    assert.ok(existsSync(path.join(top, 'repo', 'config')), '仓库建在 rclone 那头');
    p = await run('drill');
    assert.equal(p.status, 0, p.stderr);
  } finally { rmSync(top, { recursive: true, force: true }); }
});

test('快照：选的备份文件夹不见了就报错，不在原路径另建空仓库', resticOpt, async () => {
  const top = mkdtempSync(path.join(tmpdir(), 'snap-'));
  const root = path.join(top, 'CatBox'), home = path.join(root, 'runtime'), folder = path.join(top, '盘', '备份');
  mkdirSync(path.join(root, 'chats', '.catbox'), { recursive: true });
  writeFileSync(path.join(root, 'chats', '.catbox', 'backup.json'), JSON.stringify({ kind: 'folder', folder }));
  const env = { ...process.env, CATBOX_ROOT: root, CATBOX_HOME: home, CATBOX_USER_HOME: path.join(top, 'user') };
  for (const k of ['CATBOX_SNAPSHOT_REPO', 'CATBOX_DATA', 'CATBOX_CHATS']) delete env[k];
  try {
    const p = await runCmd(process.execPath, [path.join(here, '..', 'bin', 'snapshot.mjs'), 'backup'], { env });
    assert.notEqual(p.status, 0);
    assert.match(p.stderr, /备份文件夹不见了/);
    assert.ok(!existsSync(path.join(top, '盘')), '没有另建');
  } finally { rmSync(top, { recursive: true, force: true }); }
});

test('快照：恢复演练时快照里那一块一个文件都没有，照样记成演练失败（不带堆栈崩掉）', resticOpt, async () => {
  const top = mkdtempSync(path.join(tmpdir(), 'snap-'));
  const root = path.join(top, 'CatBox'), home = path.join(root, 'runtime'), user = path.join(top, 'user'), repo = path.join(top, 'repo');
  mkdirSync(path.join(root, 'chats/猫窝/.catbox'), { recursive: true });   // 演练要核对的这块是空的
  mkdirSync(user, { recursive: true });
  writeFileSync(path.join(root, 'chats/猫窝/AGENTS.md'), 'x');
  const env = { ...process.env, CATBOX_ROOT: root, CATBOX_HOME: home, CATBOX_USER_HOME: user, CATBOX_SNAPSHOT_REPO: repo };
  const run = (...a) => runCmd(process.execPath, [path.join(here, '..', 'bin', 'snapshot.mjs'), ...a], { env });
  try {
    assert.equal((await run('backup')).status, 0);
    const p = await run('drill');
    assert.equal(p.status, 1, p.stderr);
    assert.match(p.stderr, /快照里找不到/);
    assert.doesNotMatch(p.stderr, /\n\s+at /, '不带堆栈');
    const st = JSON.parse(readFileSync(path.join(home, 'snapshot-status.json'), 'utf8')).drill;
    assert.equal(st.ok, false);
    assert.match(st.error, /快照里找不到/);
  } finally { rmSync(top, { recursive: true, force: true }); }
});

test('快照：统计失败不改写成功的备份和清理，恢复失败后收掉部分文件', resticOpt, async () => {
  const top = mkdtempSync(path.join(tmpdir(), 'snap-fail-'));
  const root = path.join(top, 'catbox'), home = path.join(root, 'runtime');
  const source = path.join(root, 'seed'), dest = path.join(top, 'dest');
  const snapshotPath = source.replace(/^([A-Za-z]):/, '/$1').replace(/\\/g, '/');
  const fake = path.join(top, 'restic-stub.mjs');
  mkdirSync(home, { recursive: true });
  mkdirSync(path.dirname(source), { recursive: true });
  mkdirSync(source, { recursive: true });
  writeFileSync(fake, `
    import child from 'node:child_process';
    import { syncBuiltinESMExports } from 'node:module';
    import { mkdirSync, writeFileSync } from 'node:fs';
    import path from 'node:path';
    const source = ${JSON.stringify(snapshotPath)};
    const reply = value => ({ status: 0, stdout: JSON.stringify(value), stderr: '' });
    child.spawnSync = (_cmd, args) => {
      if (args.includes('stats')) return { status: 1, stderr: '统计故障' };
      if (args.includes('snapshots')) return reply([{ id: 'first', time: '2026-01-01T00:00:00Z', paths: [source] }]);
      if (args.includes('find')) return reply([{ snapshot: 'first', matches: [{ type: 'dir', path: source }] }]);
      if (args.includes('ls')) return reply({ type: 'file', path: source + '/data.txt', size: 1 });
      if (args.includes('restore')) {
        const dest = args[args.indexOf('--target') + 1];
        mkdirSync(dest, { recursive: true });
        writeFileSync(path.join(dest, 'partial.txt'), '还原中');
        return { status: 1, stderr: '还原故障' };
      }
      return reply({ message_type: 'summary', snapshot_id: 'first' });
    };
    syncBuiltinESMExports();
  `);
  const env = { ...process.env, CATBOX_ROOT: root, CATBOX_HOME: home, CATBOX_DATA: home, CATBOX_USER_HOME: top, CATBOX_SNAPSHOT_REPO: path.join(top, 'repo'), CATBOX_TEST_TMP: top, TMPDIR: top };
  const run = (...args) => runCmd(process.execPath, ['--import', pathToFileURL(fake).href, path.join(here, '..', 'bin', 'snapshot.mjs'), ...args], { env, timeout: 20e3 });
  try {
    for (const op of ['backup', 'prune']) {
      const result = await run(op);
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stderr, /备份统计没算成.*统计故障/);
    }
    assert.equal((await run('stats')).status, 1);
    assert.equal((await run('drill')).status, 1);
    assert.equal((await run('pull', dest, source)).status, 1);
    assert.deepEqual(readdirSync(top).sort(), ['catbox', 'restic-stub.mjs']);
    const status = JSON.parse(readFileSync(path.join(home, 'snapshot-status.json'), 'utf8'));
    assert.deepEqual([status.backup.ok, status.prune.ok, status.stats.ok, status.drill.ok, status.pull.ok], [true, true, false, false, false]);
    assert.match(status.drill.error, /还原故障/);
    assert.match(status.pull.error, /还原故障/);
  } finally { rmSync(top, { recursive: true, force: true }); }
});

test('快照：find 查出历史里的钥匙，scrub 从所有快照里剔掉，别的文件照在', resticOpt, async () => {
  const top = mkdtempSync(path.join(tmpdir(), 'snap-scrub-'));
  const root = path.join(top, 'CatBox'), home = path.join(root, 'runtime'), user = path.join(top, 'user'), repo = path.join(top, 'repo');
  const put = (f, s = 'x') => { mkdirSync(path.dirname(f), { recursive: true }); writeFileSync(f, s); };
  put(path.join(root, 'chats/a/.catbox/todos.json'), '上下文');
  put(path.join(root, 'chats/a/old/drive-token.json'), '钥匙');
  put(path.join(root, 'chats/a/old/push/live.key'), '推流码');
  put(path.join(root, 'chats/a/.catbox/chat.json'), JSON.stringify({ id: 'a', backup: { keep: ['.local/works.txt'] } }));
  put(path.join(root, 'chats/a/.local/works.txt'), '作品库');
  put(path.join(root, 'chats/a/.local/deps.txt'), '依赖');
  mkdirSync(user, { recursive: true });
  const env = { ...process.env, CATBOX_ROOT: root, CATBOX_HOME: home, CATBOX_USER_HOME: user, CATBOX_SNAPSHOT_REPO: repo };
  const run = (...a) => runCmd(process.execPath, [path.join(here, '..', 'bin', 'snapshot.mjs'), ...a], { env });
  try {
    assert.equal((await run('backup')).status, 0);
    writeFileSync(path.join(root, 'chats/a/.catbox/todos.json'), '第二版');
    assert.equal((await run('backup')).status, 0);
    let p = await run('find', 'works.txt', 'deps.txt');
    assert.match(p.stdout, /\/chats\/a\/\.catbox\/keep\/local\/works\.txt\t在 2 张快照里/, 'keep 拷贝真进了快照');
    assert.match(p.stdout, /共 1 个路径/, '.local 本身不进快照');
    p = await run('find', '*-token.json', '*.key');
    assert.equal(p.status, 0, p.stderr);
    assert.match(p.stdout, /drive-token\.json\t在 2 张快照里/);
    assert.match(p.stdout, /live\.key/);
    p = await run('scrub', '*-token.json', '*.key');
    assert.equal(p.status, 0, p.stderr);
    assert.match(p.stdout, /还剩 2 张快照/);
    assert.match((await run('find', '*-token.json', '*.key')).stdout, /共 0 个路径/);
    p = await run('restore', path.join(top, 'back'));
    assert.equal(readFileSync(path.join(top, 'back', root, 'chats/a/.catbox/todos.json'), 'utf8'), '第二版');
    assert.equal(existsSync(path.join(top, 'back', root, 'chats/a/old/drive-token.json')), false);
  } finally { rmSync(top, { recursive: true, force: true }); }
});

test('快照：pull 按候选路径从最近一张有它的快照里取回一个目录（连 keep 拷回 .local）；都找不到就报错；拍完写备份统计', resticOpt, async () => {
  const top = mkdtempSync(path.join(tmpdir(), 'snap-pull-'));
  const root = path.join(top, 'CatBox'), home = path.join(root, 'runtime'), user = path.join(top, 'user'), repo = path.join(top, 'repo');
  const put = (f, s = 'x') => { mkdirSync(path.dirname(f), { recursive: true }); writeFileSync(f, s); };
  const old = path.join(root, 'chats/.catbox/trash/t1/海边'), now = path.join(root, 'chats/.catbox/archived/t1/海边');
  const reused = path.join(root, 'chats/同名对话');
  put(path.join(old, '行程.md'), '第一天');
  put(path.join(old, '.catbox/chat.json'), JSON.stringify({ backup: { keep: ['.local/works.txt'] } }));
  put(path.join(old, '.local/works.txt'), '作品库');
  put(path.join(reused, '内容.md'), '原对话');
  mkdirSync(user, { recursive: true });
  const env = { ...process.env, CATBOX_ROOT: root, CATBOX_HOME: home, CATBOX_USER_HOME: user, CATBOX_SNAPSHOT_REPO: repo };
  const run = (...a) => runCmd(process.execPath, [path.join(here, '..', 'bin', 'snapshot.mjs'), ...a], { env });
  try {
    assert.equal((await run('backup')).status, 0);
    rmSync(path.join(root, 'chats/.catbox/trash'), { recursive: true, force: true });
    put(path.join(root, 'chats/a/新.md'), '新的');
    put(path.join(reused, '内容.md'), '同路径的新对话');
    let p = await run('backup');
    assert.equal(p.status, 0, p.stderr);
    const stats = JSON.parse(readFileSync(path.join(root, 'chats/.catbox/backup-stats.json'), 'utf8'));
    assert.equal(stats.snapshots.length, 2);
    assert.equal(stats.history.length, 2);
    assert.ok(stats.repo.size > 0 && stats.snapshots[1].bytes > 0 && stats.snapshots[0].added > 0, JSON.stringify(stats.repo));
    p = await run('pull', now, now, old);
    assert.equal(p.status, 0, p.stderr);
    assert.equal(JSON.parse(p.stdout.trim().split('\n').at(-1)).from.endsWith('/trash/t1/海边'), true, '新位置没有，取的是改名前的位置');
    assert.equal(readFileSync(path.join(now, '行程.md'), 'utf8'), '第一天');
    assert.equal(readFileSync(path.join(now, '.local/works.txt'), 'utf8'), '作品库', '.local 里声明要留的也拷回来');
    const fallback = path.join(top, 'fallback');
    const cutoff = Date.parse(stats.snapshots[0].time);
    p = await run('pull', fallback, '--original-before', String(cutoff), reused);
    assert.equal(p.status, 0, p.stderr);
    assert.equal(readFileSync(path.join(fallback, '内容.md'), 'utf8'), '原对话');
    p = await run('pull', now, old);
    assert.notEqual(p.status, 0, '目标已经有了不覆盖');
    p = await run('pull', path.join(top, 'x'), path.join(root, 'chats/没有过'));
    assert.notEqual(p.status, 0);
    assert.match(p.stderr, /找不到/);
    assert.equal(existsSync(path.join(top, 'x')), false, '没取到不留半截');
    p = await run('stats');
    assert.equal(p.status, 0, p.stderr);
    assert.equal(JSON.parse(readFileSync(path.join(root, 'chats/.catbox/backup-stats.json'), 'utf8')).history.length, 3);
  } finally { rmSync(top, { recursive: true, force: true }); }
});

test('快照存到设置里选的地方：选文件夹就建在它下面的 catbox-snapshots/；选整机备份或还没选就不拍、退出码 2', resticOpt, async () => {
  const top = mkdtempSync(path.join(tmpdir(), 'snap-target-'));
  const root = path.join(top, 'CatBox'), home = path.join(root, 'runtime'), data = path.join(top, 'data'), user = path.join(top, 'user'), disk = path.join(top, 'disk');
  for (const d of [path.join(root, 'chats/a/.catbox'), data, user, disk, home]) mkdirSync(d, { recursive: true });
  writeFileSync(path.join(root, 'chats/a/.catbox/todos.json'), '上下文');
  const env = { ...process.env, CATBOX_ROOT: root, CATBOX_HOME: home, CATBOX_USER_HOME: user, CATBOX_DATA: data };
  delete env.CATBOX_SNAPSHOT_REPO;
  const run = (...a) => runCmd(process.execPath, [path.join(here, '..', 'bin', 'snapshot.mjs'), ...a], { env });
  try {
    writeFileSync(path.join(data, 'backup.json'), JSON.stringify({ kind: 'folder', folder: disk }));
    let p = await run('backup');
    assert.equal(p.status, 0, p.stderr);
    assert.ok(existsSync(path.join(disk, 'catbox-snapshots', 'config')), '仓库建在选的文件夹里');
    writeFileSync(path.join(data, 'backup.json'), JSON.stringify({ kind: 'timemachine' }));
    p = await run('backup');
    assert.equal(p.status, 2);
    assert.match(p.stderr, /整机备份/);
    writeFileSync(path.join(data, 'backup.json'), JSON.stringify({ kind: 'none' }));
    p = await run('backup');
    assert.equal(p.status, 2);
    assert.match(p.stderr, /还没选备份存到哪/);
  } finally { rmSync(top, { recursive: true, force: true }); }
});

test('快照：进程被半路收掉留下的死锁不挡清理', resticOpt, async () => {
  const top = mkdtempSync(path.join(tmpdir(), 'snap-lock-'));
  const root = path.join(top, 'CatBox'), home = path.join(root, 'runtime'), user = path.join(top, 'user'), repo = path.join(top, 'repo');
  mkdirSync(path.join(root, 'chats/a/.catbox'), { recursive: true }); writeFileSync(path.join(root, 'chats/a/.catbox/todos.json'), 'x');
  mkdirSync(user, { recursive: true });
  const env = { ...process.env, CATBOX_ROOT: root, CATBOX_HOME: home, CATBOX_USER_HOME: user, CATBOX_SNAPSHOT_REPO: repo, CATBOX_SNAPSHOT_RETRY_LOCK: '2s' };
  const run = (...a) => runCmd(process.execPath, [path.join(here, '..', 'bin', 'snapshot.mjs'), ...a], { env });
  const restic = findCommand('restic', withPath(process.env));
  const renv = { ...process.env, RESTIC_REPOSITORY: repo, RESTIC_PASSWORD: 'catbox' };
  let held;
  try {
    assert.equal((await run('backup')).status, 0);
    // 一个拿着锁的 restic 被 kill -9：等着读标准输入的 backup 一直拿着锁
    held = spawn(restic, ['backup', '--stdin', '--stdin-filename', 'x'], { env: renv, stdio: ['pipe', 'ignore', 'ignore'] });
    const locks = async () => (await runCmd(restic, ['list', 'locks', '--no-lock'], { env: renv })).stdout.trim();
    for (let i = 0; i < 50 && !(await locks()); i++) await new Promise(r => setTimeout(r, 200));
    assert.ok(await locks(), '测试前提：仓库里有锁');
    held.kill('SIGKILL');
    await new Promise(r => held.once('exit', r));
    assert.ok(await locks(), '进程没了锁还在');
    const p = await run('prune');
    assert.equal(p.status, 0, p.stderr);
    assert.match(p.stdout, /清理完了/);
  } finally {
    if (held && held.exitCode === null && held.signalCode === null) { try { held.kill('SIGKILL'); } catch { /* ignore */ } await new Promise(r => held.once('exit', r)); }
    rmSync(top, { recursive: true, force: true });
  }
});

test('快照：清理开头锁的主人还活着、等锁时死了，留下的过期锁也不挡清理（再清一次重试）', resticOpt, async () => {
  const top = mkdtempSync(path.join(tmpdir(), 'snap-lock2-'));
  const root = path.join(top, 'CatBox'), home = path.join(root, 'runtime'), user = path.join(top, 'user'), repo = path.join(top, 'repo');
  mkdirSync(path.join(root, 'chats/a/.catbox'), { recursive: true }); writeFileSync(path.join(root, 'chats/a/.catbox/todos.json'), 'x');
  mkdirSync(user, { recursive: true });
  const env = { ...process.env, CATBOX_ROOT: root, CATBOX_HOME: home, CATBOX_USER_HOME: user, CATBOX_SNAPSHOT_REPO: repo, CATBOX_SNAPSHOT_RETRY_LOCK: '6s' };
  const restic = findCommand('restic', withPath(process.env));
  const renv = { ...process.env, RESTIC_REPOSITORY: repo, RESTIC_PASSWORD: 'catbox' };
  let held, prune;
  try {
    assert.equal((await runCmd(process.execPath, [path.join(here, '..', 'bin', 'snapshot.mjs'), 'backup'], { env })).status, 0);
    held = spawn(restic, ['backup', '--stdin', '--stdin-filename', 'x'], { env: renv, stdio: ['pipe', 'ignore', 'ignore'] });
    const locks = async () => (await runCmd(restic, ['list', 'locks', '--no-lock'], { env: renv })).stdout.trim();
    for (let i = 0; i < 50 && !(await locks()); i++) await new Promise(r => setTimeout(r, 200));
    assert.ok(await locks(), '测试前提：仓库里有锁');
    // 清理开始时锁的主人还活着（开头清死锁清不掉它），等锁的时候被 kill -9
    prune = spawn(process.execPath, [path.join(here, '..', 'bin', 'snapshot.mjs'), 'prune'], { env });
    let out = '', err = '';
    prune.stdout.on('data', d => { out += d; }); prune.stderr.on('data', d => { err += d; });
    // 清理开头先清死锁（锁主人活着，清不掉），然后起 restic forget 等锁：看到它起来了再杀锁的主人，就是「等锁时死了」
    for (const end = Date.now() + 30000; !(await processRows()).some(x => x.ppid === prune.pid && /\bforget\b/.test(x.cmd));) { if (Date.now() > end) assert.fail(`等不到：清理起 restic forget 等锁\n${err}`); await new Promise(r => setTimeout(r, 50)); }
    held.kill('SIGKILL');
    const code = await new Promise(r => prune.once('exit', r));
    assert.equal(code, 0, err);
    assert.match(out, /清理完了/);
    assert.match(err, /过期的锁/, '撞上过期锁时再清一次重试');
  } finally {
    for (const p of [held, prune]) {
      if (p && p.exitCode === null && p.signalCode === null) { try { p.kill('SIGKILL'); } catch { /* ignore */ } await new Promise(r => p.once('exit', r)); }
    }
    rmSync(top, { recursive: true, force: true });
  }
});

test('快照：目录名带方括号的照样能排除、取回、按路径恢复、演练', resticOpt, async () => {
  const top = mkdtempSync(path.join(tmpdir(), 'snap-br-'));
  const root = path.join(top, '[Cat]Box'), home = path.join(root, 'runtime'), user = path.join(top, 'user'), dir = path.join(root, 'chats', '甲[1]');
  const put = (f, s = 'x') => { mkdirSync(path.dirname(f), { recursive: true }); writeFileSync(f, s); };
  put(path.join(dir, '内容.md'), '在'); put(path.join(root, 'chats/猫窝/.catbox/todos.json')); put(path.join(root, 'tools/big.bin')); mkdirSync(user, { recursive: true });
  const env = { ...process.env, CATBOX_ROOT: root, CATBOX_HOME: home, CATBOX_USER_HOME: user, CATBOX_SNAPSHOT_REPO: path.join(top, 'repo') };
  const run = (...a) => runCmd(process.execPath, [path.join(here, '..', 'bin', 'snapshot.mjs'), ...a], { env });
  try {
    assert.equal((await run('backup')).status, 0);
    assert.match((await run('find', 'big.bin')).stdout, /共 0 个路径/, 'tools/ 排除掉了');
    let p = await run('pull', path.join(top, 'back'), dir);
    assert.equal(p.status, 0, p.stderr);
    assert.equal(readFileSync(path.join(top, 'back', '内容.md'), 'utf8'), '在');
    p = await run('restore', path.join(top, 'only'), dir);
    assert.equal(p.status, 0, p.stderr);
    assert.ok(existsSync(path.join(top, 'only', dir, '内容.md')));
    p = await run('drill');
    assert.equal(p.status, 0, p.stderr);
  } finally { rmSync(top, { recursive: true, force: true }); }
});

test('快照：有文件读不了、有库坏了，快照照拍；第一行 ⚠️ 说清楚，同样的问题不每小时重复提醒', { skip: !hasRestic ? '没装 restic' : process.platform === 'win32' ? 'Windows 上 chmod 挡不住读' : false }, async () => {
  const top = mkdtempSync(path.join(tmpdir(), 'snap-warn-'));
  const root = path.join(top, 'CatBox'), home = path.join(root, 'runtime'), user = path.join(top, 'user');
  const put = (f, s = 'x') => { mkdirSync(path.dirname(f), { recursive: true }); writeFileSync(f, s); };
  put(path.join(root, 'chats/a/.catbox/chat.json'), JSON.stringify({ id: 'a', name: '甲', backup: { keep: ['.local/bad.sqlite3'] } }));
  put(path.join(root, 'chats/a/.local/bad.sqlite3'), '坏掉的库');
  const locked = path.join(root, 'chats/a/锁住.txt'); put(locked); chmodSync(locked, 0);
  put(path.join(root, 'chats/b/好的.txt')); mkdirSync(home, { recursive: true }); mkdirSync(user, { recursive: true });
  const env = { ...process.env, CATBOX_ROOT: root, CATBOX_HOME: home, CATBOX_USER_HOME: user, CATBOX_SNAPSHOT_REPO: path.join(top, 'repo') };
  const run = (...a) => runCmd(process.execPath, [path.join(here, '..', 'bin', 'snapshot.mjs'), ...a], { env });
  const state = () => JSON.parse(readFileSync(path.join(home, 'snapshot-status.json'), 'utf8')).backup;
  try {
    let p = await run('backup');
    assert.equal(p.status, 0, p.stderr);
    assert.match(p.stdout, /^⚠️ 拍了快照 .*2 项没备好/m);
    assert.equal(state().ok, true);
    assert.ok(state().warnings.some(w => /锁住\.txt/.test(w)) && state().warnings.some(w => /bad\.sqlite3/.test(w)), state().warnings.join('\n'));
    assert.match((await run('find', '好的.txt')).stdout, /在 1 张快照里/);
    p = await run('backup');
    assert.doesNotMatch(p.stdout, /⚠️/, '同样的问题 12 小时内不再提醒');
    assert.match(p.stdout, /2 项没备好/);
    chmodSync(locked, 0o600); rmSync(path.join(root, 'chats/a/.local/bad.sqlite3'));
    p = await run('backup');
    assert.doesNotMatch(p.stdout, /没备好/);
    assert.equal(state().warnings, undefined);
  } finally { try { chmodSync(locked, 0o600); } catch { /* 已经没了 */ } rmSync(top, { recursive: true, force: true }); }
});

test('快照：自包含发行版（对话和个人数据都不在应用包里）拍、演练、取回归档都对；钥匙不进快照', resticOpt, async () => {
  const top = mkdtempSync(path.join(tmpdir(), 'snap-app-'));
  const root = path.join(top, 'App/catbox'), user = path.join(top, 'user'), home = path.join(user, '.catbox'), chats = path.join(user, 'CatBox/chats');
  const put = (f, s = 'x') => { mkdirSync(path.dirname(f), { recursive: true }); writeFileSync(f, s); };
  const old = path.join(home, 'archived/t1/海边');
  put(path.join(root, 'platform/x.mjs')); put(path.join(chats, '猫窝/.catbox/todos.json'), '待办'); put(path.join(chats, 'a/稿子.md'), '稿子');
  put(path.join(old, '行程.md'), '第一天'); put(path.join(home, 'roots.json'), '[]');
  put(path.join(home, 'tls/key.pem'), '钥匙'); put(path.join(home, 'devices.json'), '钥匙'); put(path.join(home, 'connections/google/token.json'), '钥匙');
  const env = { ...process.env, CATBOX_ROOT: root, CATBOX_HOME: home, CATBOX_DATA: home, CATBOX_CHATS: chats, CATBOX_USER_HOME: user, CATBOX_SNAPSHOT_REPO: path.join(top, 'repo') };
  const run = (...a) => runCmd(process.execPath, [path.join(here, '..', 'bin', 'snapshot.mjs'), ...a], { env });
  try {
    let p = await run('backup');
    assert.equal(p.status, 0, p.stderr);
    assert.match((await run('find', 'todos.json', '稿子.md', 'roots.json')).stdout, /共 3 个路径/);
    assert.match((await run('find', 'key.pem', 'devices.json', 'token.json')).stdout, /共 0 个路径/);
    p = await run('drill');
    assert.equal(p.status, 0, p.stderr);
    assert.match(p.stdout, /恢复出 1 个文件/, '演练核对的是猫窝的个人数据，不是应用包');
    rmSync(old, { recursive: true });
    p = await run('pull', old, old);
    assert.equal(p.status, 0, p.stderr);
    assert.equal(readFileSync(path.join(old, '行程.md'), 'utf8'), '第一天');
    p = await run('restore', path.join(top, 'back'));
    assert.equal(p.status, 0, p.stderr);
    assert.equal(readFileSync(path.join(top, 'back', chats, 'a/稿子.md'), 'utf8'), '稿子');
  } finally { rmSync(top, { recursive: true, force: true }); }
});

test('快照：Agent 设置里的密钥不进仓库，原件不动；整份恢复、只恢复那一份、取回一段对话都放回原处并说出要重填哪些', resticOpt, async () => {
  const top = mkdtempSync(path.join(tmpdir(), 'snap-keys-'));
  const root = path.join(top, 'CatBox'), home = path.join(root, 'runtime'), user = path.join(top, 'user'), repo = path.join(top, 'repo');
  const put = (f, s = 'x') => { mkdirSync(path.dirname(f), { recursive: true }); writeFileSync(f, s); return f; };
  const key = n => `FAKE${n}x9y8z7w6v5u4t3s2r1q0`;
  mkdirSync(home, { recursive: true });
  put(path.join(root, 'chats/猫窝/.catbox/chat.json'), '{}'); put(path.join(root, 'chats/a/.catbox/chat.json'), '{"id":"a"}');
  put(path.join(root, 'chats/.catbox/theme.json'), '{"mode":"dark","lang":"en"}');
  const claude = put(path.join(user, '.claude.json'), JSON.stringify({ n: 1, mcpServers: { x: { command: 'npx', env: { A: key(1) } } } }));
  const codex = put(path.join(user, '.codex/config.toml'), `model = "m"\n[mcp_servers.y.env]\nB = "${key(2)}"\n`);
  const chat = put(path.join(root, 'chats/a/.mcp.json'), JSON.stringify({ mcpServers: { z: { url: `https://example.com/?token=${key(3)}` } } }));
  const env = { ...process.env, CLAUDE_CONFIG_DIR: '', CODEX_HOME: '', CATBOX_ROOT: root, CATBOX_HOME: home, CATBOX_USER_HOME: user, CATBOX_SNAPSHOT_REPO: repo };
  const run = (...a) => runCmd(process.execPath, [path.join(here, '..', 'bin', 'snapshot.mjs'), ...a], { env });
  const all = d => readdirSync(d, { recursive: true, withFileTypes: true }).filter(e => e.isFile()).map(e => readFileSync(path.join(e.parentPath, e.name), 'utf8')).join('\n');
  const inBack = (dest, f) => path.join(dest, f.replace(/^([A-Za-z]):/, '/$1'));
  try {
    const was = [claude, codex, chat].map(f => readFileSync(f, 'utf8'));
    let p = await run('backup');
    assert.equal(p.status, 0, p.stderr); assert.doesNotMatch(p.stdout, /没备好/);
    assert.deepEqual([claude, codex, chat].map(f => readFileSync(f, 'utf8')), was, '原件不动');
    const restic = findCommand('restic', withPath(process.env)), raw = path.join(top, 'raw');
    assert.equal((await runCmd(restic, ['restore', 'latest', '--target', raw, '--no-cache'], { env: { ...process.env, RESTIC_REPOSITORY: repo, RESTIC_PASSWORD: 'catbox' } })).status, 0);
    assert.doesNotMatch(all(raw), /FAKE\d/, '仓库里一个密钥都没有');
    const dest = path.join(top, 'back');
    p = await run('restore', dest);
    assert.equal(p.status, 0, p.stderr);
    assert.match(p.stdout, /要重新填[\s\S]*mcpServers › x › env › A/);
    for (const x of ['mcp_servers › y › env › B', 'mcpServers › z › url']) assert.ok(readFileSync(path.join(dest, '要重新填的密钥.txt'), 'utf8').includes(x), x);
    assert.deepEqual(JSON.parse(readFileSync(inBack(dest, claude), 'utf8')), { n: 1, mcpServers: { x: { command: 'npx', env: { A: 'REMOVED-FROM-BACKUP' } } } });
    assert.match(readFileSync(inBack(dest, codex), 'utf8'), /^model = "m"\n/);
    assert.equal(readFileSync(inBack(dest, path.join(root, 'chats/.catbox/theme.json')), 'utf8'), '{"mode":"dark","lang":"en"}', '选的皮肤和语言跟着恢复');
    const one = path.join(top, 'one');
    p = await run('restore', one, claude);
    assert.equal(p.status, 0, p.stderr);
    assert.ok(existsSync(inBack(one, claude)) && !existsSync(inBack(one, codex)), '只恢复那一份');
    p = await run('pull', path.join(top, 'a2'), path.join(root, 'chats/a'));
    assert.equal(p.status, 0, p.stderr);
    assert.match(readFileSync(path.join(top, 'a2/.mcp.json'), 'utf8'), /token=REMOVED-FROM-BACKUP/);
    assert.match(JSON.parse(p.stdout.trim().split('\n').at(-1)).refill, /mcpServers › z › url/);
    assert.equal((await run('drill')).status, 0);
  } finally { rmSync(top, { recursive: true, force: true }); }
});

test('快照：仅凭 chat.json hidden:true（无 .catbox-nobackup）的无痕对话及子目录（含方括号目录名）100% 不进真实快照', resticOpt, async () => {
  const top = mkdtempSync(path.join(tmpdir(), 'snap-hidden-real-'));
  const root = path.join(top, 'CatBox'), home = path.join(root, 'runtime'), user = path.join(top, 'user'), repo = path.join(top, 'repo');
  const put = (f, s = 'x') => { mkdirSync(path.dirname(f), { recursive: true }); writeFileSync(f, s); };
  put(path.join(root, 'chats/普通/.catbox/chat.json'), JSON.stringify({ id: 'normal' }));
  put(path.join(root, 'chats/普通/可见.md'), '正常内容');
  // 缺少 .catbox-nobackup，仅靠 chat.json hidden:true 标记的无痕对话 + 子对话 + 方括号目录名
  put(path.join(root, 'chats/私密[1]/.catbox/chat.json'), JSON.stringify({ id: 'sec', hidden: true, backup: { keep: ['.local/k.txt'] } }));
  put(path.join(root, 'chats/私密[1]/机密.md'), 'secret-parent');
  put(path.join(root, 'chats/私密[1]/.local/k.txt'), 'secret-keep');
  put(path.join(root, 'chats/私密[1]/子密室/.catbox/chat.json'), JSON.stringify({ id: 'sub' }));
  put(path.join(root, 'chats/私密[1]/子密室/子机密.md'), 'secret-child');
  mkdirSync(home, { recursive: true });
  mkdirSync(user, { recursive: true });
  const env = { ...process.env, CATBOX_ROOT: root, CATBOX_HOME: home, CATBOX_USER_HOME: user, CATBOX_SNAPSHOT_REPO: repo };
  const run = (...a) => runCmd(process.execPath, [path.join(here, '..', 'bin', 'snapshot.mjs'), ...a], { env });
  try {
    let p = await run('backup');
    assert.equal(p.status, 0, p.stderr);
    assert.equal(existsSync(path.join(root, 'chats/私密[1]/.catbox/keep')), false, '无痕目录不应生成 keep 拷贝');
    const restic = findCommand('restic', withPath(process.env));
    const listed = (await runCmd(restic, ['ls', 'latest', '--no-lock', '--no-cache'], { env: { ...process.env, RESTIC_REPOSITORY: repo, RESTIC_PASSWORD: 'catbox' } })).stdout;
    assert.ok(listed.includes('可见.md'), '普通对话文件应进快照');
    for (const forbidden of ['私密[1]', '机密.md', '子密室', '子机密.md', 'k.txt']) {
      assert.ok(!listed.includes(forbidden), `无痕内容 ${forbidden} 绝不能进入快照`);
    }
    assert.match((await run('find', '机密.md', '子机密.md', 'k.txt')).stdout, /共 0 个路径/);
    // restore 目标为已存在的普通文件时返回中文提示
    const badDest = path.join(top, 'not-a-dir.txt');
    writeFileSync(badDest, 'file');
    p = await run('restore', badDest);
    assert.notEqual(p.status, 0);
    assert.match(p.stderr, /目标路径不是目录/);
  } finally { rmSync(top, { recursive: true, force: true }); }
});
});
