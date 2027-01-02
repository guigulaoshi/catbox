// 每小时快照：默认整个根目录都备，能重装的、有副本的（视频原片）、Agent 的登录钥匙不备；能回到某个时间点；恢复演练能跑通
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { drillPart } from '../core/snapshot-plan.mjs';
import { findCommand, processRows, withPath } from '../lib/os.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const hasRestic = !!findCommand('restic', withPath(process.env));
const runCmd = (cmd, args, opts = {}) => new Promise(resolve => {
  execFile(cmd, args, { encoding: 'utf8', maxBuffer: 16 << 20, timeout: 120e3, windowsHide: true, ...opts }, (err, stdout = '', stderr = '') => {
    resolve({ status: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout, stderr });
  });
});

const resticOpt = { skip: hasRestic ? false : '没装 restic' };

describe('快照 restic 集成', { concurrency: 4 }, () => {
// 一份建好的空仓库，各条复制着用，省掉每条建仓库的那几秒（建仓库本身由走 rclone、存到选的文件夹那两条走到）
const blank = mkdtempSync(path.join(tmpdir(), 'snap-blank-')), seed = repo => cpSync(path.join(blank, 'repo'), repo, { recursive: true });
before(async () => {
  if (!hasRestic) return;
  const made = await runCmd(findCommand('restic', withPath(process.env)), ['init'], { env: { ...process.env, RESTIC_REPOSITORY: path.join(blank, 'repo'), RESTIC_PASSWORD: 'catbox' } });
  assert.equal(made.status, 0, made.stderr);
});
after(() => rmSync(blank, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

test('快照：拍、改、再拍，能回到改之前；视频、依赖、tools、runtime、标了不备的都不进；目录名带方括号的照样能排除、取回、按路径恢复；恢复演练通过', resticOpt, async () => {
  const top = mkdtempSync(path.join(tmpdir(), 'snap-'));
  const root = path.join(top, '[Cat]Box'), home = path.join(root, 'runtime'), user = path.join(top, 'user'), repo = path.join(top, 'repo'), odd = path.join(root, 'chats', '甲[1]');
  const put = (f, s = 'x') => { mkdirSync(path.dirname(f), { recursive: true }); writeFileSync(f, s); };
  seed(repo);
  put(path.join(odd, '内容.md'), '在');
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
    let got = await run('pull', path.join(top, 'pulled'), odd);
    assert.equal(got.status, 0, got.stderr);
    assert.equal(readFileSync(path.join(top, 'pulled', '内容.md'), 'utf8'), '在');
    got = await run('restore', path.join(top, 'only'), odd);
    assert.equal(got.status, 0, got.stderr);
    assert.ok(existsSync(path.join(top, 'only', odd, '内容.md')));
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
    assert.doesNotMatch(p.stdout, /另抽一段对话/, '没有别的对话，只核对猫窝的');
  } finally { rmSync(top, { recursive: true, force: true }); }
});

test('快照：新电脑拍了张空的以后恢复，停下给出该用哪张；一块数据坏了别处照样恢复；没选备份地方时直接指文件夹', resticOpt, async () => {
  const top = mkdtempSync(path.join(tmpdir(), 'snap-new-')), repo = path.join(top, 'bk', 'catbox-snapshots');
  const put = (f, s = 'x') => { mkdirSync(path.dirname(f), { recursive: true }); writeFileSync(f, s); };
  const cli = (box, args, extra = {}) => runCmd(process.execPath, [path.join(here, '..', 'bin', 'snapshot.mjs'), ...args], { env: { ...process.env, CATBOX_ROOT: path.join(top, box, 'CatBox'), CATBOX_HOME: path.join(top, box, 'CatBox', 'runtime'), CATBOX_USER_HOME: path.join(top, box, 'user'), CATBOX_CHATS: '', CATBOX_DATA: '', ...extra } });
  try {
    mkdirSync(path.join(top, 'bk'));
    for (let i = 0; i < 80; i++) put(path.join(top, 'old', 'CatBox', 'chats', '甲', `${i}.md`), `第 ${i} 份`);
    put(path.join(top, 'old', 'user', '.codex', 'config.toml'), 'model = "x"\n');
    for (const box of ['old', 'new']) mkdirSync(path.join(top, box, 'CatBox', 'runtime'), { recursive: true });
    put(path.join(top, 'new', 'CatBox', 'chats', '猫窝', 'AGENTS.md'), '新装的');
    let r = await cli('old', ['backup'], { CATBOX_SNAPSHOT_REPO: repo }); assert.equal(r.status, 0, r.stderr);
    r = await cli('new', ['backup'], { CATBOX_SNAPSHOT_REPO: repo }); assert.equal(r.status, 0, r.stderr);
    const out = path.join(top, 'out');
    r = await cli('new', ['restore', out, '--repo', path.join(top, 'bk')]);
    assert.equal(r.status, 3, r.stdout + r.stderr); assert.match(r.stderr, /少了一大半/); assert.equal(existsSync(out), false, '没恢复出一份空的');
    const at = /--at "([^"]+)"/.exec(r.stderr)[1];
    r = await cli('new', ['restore', out, '--repo', path.join(top, 'bk'), '--at', at]); assert.equal(r.status, 0, r.stderr);
    const names = d => readdirSync(d, { recursive: true }).map(String);
    assert.equal(names(out).filter(f => f.endsWith('.md')).length, 80);
    r = await cli('new', ['restore', path.join(top, 'out2'), '--repo', path.join(top, 'bk'), '--latest']); assert.equal(r.status, 0, r.stderr);
    r = await cli('new', ['restore', path.join(top, 'out3')]); assert.match(r.stderr, /什么都没恢复/); assert.doesNotMatch(r.stderr, /快照没拍/);
    assert.match((await cli('new', ['list', '--repo', path.join(top, 'bk')])).stdout, /8\d 个文件/);
  } finally { rmSync(top, { recursive: true, force: true }); }
});

test('快照：两台电脑备到同一个地方，清理各算各的，谁也不顶掉谁；以前没记号的自成一组；--dry-run 只说不动', resticOpt, async () => {
  const top = mkdtempSync(path.join(tmpdir(), 'snap-two-')), repo = path.join(top, 'repo');
  const cli = async (box, ...args) => { const r = await runCmd(process.execPath, [path.join(here, '..', 'bin', 'snapshot.mjs'), ...args], { env: { ...process.env, CATBOX_ROOT: path.join(top, box), CATBOX_HOME: path.join(top, box, 'runtime'), CATBOX_USER_HOME: path.join(top, 'user'), CATBOX_SNAPSHOT_REPO: repo, CATBOX_CHATS: '', CATBOX_DATA: '' } }); assert.equal(r.status, 0, r.stdout + r.stderr); return r.stdout; };
  const env = { ...withPath(process.env), RESTIC_PASSWORD: 'catbox', RESTIC_REPOSITORY: repo }, restic = (...a) => runCmd(findCommand('restic', withPath(process.env)), a, { env });
  const count = async () => { const n = { 这台电脑: 0, 别的电脑: 0, 没有记号: 0 }; for (const l of (await cli('a', 'list')).trim().split('\n')) for (const k of Object.keys(n)) if (l.includes(k)) n[k]++; return n; };
  try {
    for (const box of ['a', 'b']) { mkdirSync(path.join(top, box, 'chats', '甲'), { recursive: true }); mkdirSync(path.join(top, box, 'runtime')); writeFileSync(path.join(top, box, 'chats', '甲', `${box}.md`), box); }
    await restic('init');
    for (let i = 0; i < 2; i++) assert.equal((await restic('backup', '--host', 'catbox', '--tag', 'catbox', path.join(top, 'a', 'chats'))).status, 0);   // 以前的版本拍的
    for (let i = 0; i < 2; i++) for (const box of ['a', 'b']) await cli(box, 'backup');   // 同一个小时里轮着拍
    assert.deepEqual(await count(), { 这台电脑: 2, 别的电脑: 2, 没有记号: 2 });
    const dry = await cli('b', 'prune', '--dry-run'); assert.equal(dry.match(/会删 \d+ 张/g).length, 3, dry);
    assert.deepEqual(await count(), { 这台电脑: 2, 别的电脑: 2, 没有记号: 2 }, '只说不动');
    await cli('b', 'prune');
    const left = await count(); for (const [k, n] of Object.entries(left)) assert.ok(n >= 1, `${k}的还留着：${JSON.stringify(left)}`);
    // b 最后清理的，a 的照样取得回来
    const other = /别的电脑 ([0-9a-f]{8})/.exec(await cli('b', 'list'))[1], out = path.join(top, 'out');
    assert.match(await cli('b', 'restore', out, '--from', other), /别的电脑/);
    assert.ok(readdirSync(out, { recursive: true }).some(f => String(f).endsWith('a.md')));
    assert.match(readFileSync(path.join(top, 'a', 'runtime', 'snapshot-owner'), 'utf8'), /^on-[0-9a-f]{8}\n$/);
  } finally { rmSync(top, { recursive: true, force: true }); }
});

test('快照：仓库里坏了一块，恢复不半路停掉：别的文件和 Agent 设置照样回来，说清有没恢复全的', resticOpt, async () => {
  const top = mkdtempSync(path.join(tmpdir(), 'snap-bad-')), root = path.join(top, 'CatBox'), user = path.join(top, 'user'), repo = path.join(top, 'repo');
  const put = (f, s = 'x') => { mkdirSync(path.dirname(f), { recursive: true }); writeFileSync(f, s); };
  const cli = (...args) => runCmd(process.execPath, [path.join(here, '..', 'bin', 'snapshot.mjs'), ...args], { env: { ...process.env, CATBOX_ROOT: root, CATBOX_HOME: path.join(root, 'runtime'), CATBOX_USER_HOME: user, CATBOX_SNAPSHOT_REPO: repo, CATBOX_CHATS: '', CATBOX_DATA: '' } });
  const packs = () => readdirSync(path.join(repo, 'data'), { recursive: true }).map(f => path.join(repo, 'data', String(f))).filter(f => statSync(f).isFile());
  seed(repo);
  try {
    mkdirSync(path.join(root, 'runtime'), { recursive: true });
    put(path.join(root, 'chats', '甲', 'a.md'), '好的'); put(path.join(user, '.codex', 'config.toml'), '[mcp_servers.x.env]\nTOKEN = "abc123"\n');
    let r = await cli('backup'); assert.equal(r.status, 0, r.stderr);
    const had = new Set(packs());
    put(path.join(root, 'chats', '甲', 'big.bin'), randomBytes(3 << 20)); r = await cli('backup'); assert.equal(r.status, 0, r.stderr);
    const bad = packs().filter(f => !had.has(f) && statSync(f).size > 1 << 20); assert.ok(bad.length);
    for (const f of bad) { const b = readFileSync(f); b.fill(0, 1000, b.length - 5000); chmodSync(f, 0o600); writeFileSync(f, b); }
    const out = path.join(top, 'out'); r = await cli('restore', out);
    assert.notEqual(r.status, 0); assert.match(r.stderr, /处没恢复全，别的都恢复了/); assert.match(r.stdout, /恢复了一部分/);
    const got = readdirSync(out, { recursive: true }).map(String);
    assert.ok(got.some(f => f.endsWith('a.md')), '同一处里好的文件在'); assert.ok(got.some(f => f.endsWith('config.toml')), 'Agent 设置照样放回'); assert.ok(got.some(f => /要重新填的密钥/.test(f)), '要重填的清单也写了');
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
  seed(repo);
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

test('恢复演练：猫窝的之外，另抽一段别的对话恢复 chat.json 和聊天记录，不带它别的文件；英文界面结论、清单、报错都说英文', resticOpt, async () => {
  const top = mkdtempSync(path.join(tmpdir(), 'snap-drill-')), root = path.join(top, 'CatBox'), home = path.join(root, 'runtime'), repo = path.join(top, 'repo'), data = path.join(root, 'chats', '.catbox');
  const put = (f, s = 'x') => { mkdirSync(path.dirname(f), { recursive: true }); writeFileSync(f, s); };
  const run = (...a) => runCmd(process.execPath, [path.join(here, '..', 'bin', 'snapshot.mjs'), ...a], { env: { ...process.env, CATBOX_ROOT: root, CATBOX_HOME: home, CATBOX_USER_HOME: path.join(top, 'user'), CATBOX_SNAPSHOT_REPO: repo, CATBOX_CHATS: '', CATBOX_DATA: '' } });
  const HAN = /[\u4e00-\u9fff]/;
  mkdirSync(home, { recursive: true }); mkdirSync(path.join(top, 'user')); seed(repo);
  put(path.join(root, 'chats/猫窝/.catbox/chat.json'), '{}');
  // 有聊天记录的先抽；归档里的、没聊过的轮不到
  put(path.join(root, 'chats/甲/.catbox/chat.json'), '{"id":"a"}');
  put(path.join(root, 'chats/甲/.catbox/history/2026-12/talk.jsonl'), '{}\n{}\n');
  put(path.join(root, 'chats/甲/.catbox/docs/长文.md'), 'x'.repeat(5000));
  put(path.join(root, 'chats/甲/成品.md'), 'x'.repeat(5000));
  put(path.join(root, 'chats/乙/.catbox/chat.json'), '{"id":"b"}');
  put(path.join(data, 'archived/t1/丙/.catbox/chat.json'), '{"id":"c"}');
  put(path.join(data, 'archived/t1/丙/.catbox/history/2026-12/talk.jsonl'), '{}');
  try {
    let p = await run('backup'); assert.equal(p.status, 0, p.stderr);
    p = await run('drill'); assert.equal(p.status, 0, p.stderr);
    assert.match(p.stdout, /那张恢复出 1 个文件.*另抽一段对话恢复出 2 个文件/);
    put(path.join(data, 'theme.json'), '{"lang":"en"}');
    for (const [args, want] of [[['backup'], /^Snapshot \w+: \d+ files/], [['drill'], /^Restore drill passed.*plus 2 files/], [['list'], /this computer/], [['prune'], /^Cleaned up/], [['stats'], /^Repository/]]) {
      p = await run(...args);
      assert.equal(p.status, 0, p.stderr); assert.match(p.stdout, want); assert.doesNotMatch(p.stdout + p.stderr, HAN, args[0]);
    }
    p = await run('pull', path.join(top, 'out'), path.join(root, 'chats', 'none')); assert.equal(p.status, 1); assert.match(p.stderr, /isn’t in any snapshot/); assert.doesNotMatch(p.stderr, HAN);
    // 记下来给「设置 › 备份」显示的也是英文
    assert.doesNotMatch(JSON.stringify(JSON.parse(readFileSync(path.join(home, 'snapshot-status.json'), 'utf8'))), HAN);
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
  seed(repo);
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
  seed(repo);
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
  seed(repo);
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

test('快照：仓库被独占着时，拍和看清单都照实说被占着、不去新建仓库；占着的进程死了，看清单不干等', resticOpt, async () => {
  const top = mkdtempSync(path.join(tmpdir(), 'snap-excl-'));
  const root = path.join(top, 'CatBox'), home = path.join(root, 'runtime'), user = path.join(top, 'user'), repo = path.join(top, 'repo');
  mkdirSync(path.join(root, 'chats/a/.catbox'), { recursive: true }); writeFileSync(path.join(root, 'chats/a/.catbox/todos.json'), randomBytes(300000));
  mkdirSync(user, { recursive: true });
  const env = { ...process.env, CATBOX_ROOT: root, CATBOX_HOME: home, CATBOX_USER_HOME: user, CATBOX_SNAPSHOT_REPO: repo };
  const run = (op, wait) => runCmd(process.execPath, [path.join(here, '..', 'bin', 'snapshot.mjs'), op], { env: { ...env, CATBOX_SNAPSHOT_RETRY_LOCK: wait } });
  const restic = findCommand('restic', withPath(process.env)), renv = { ...process.env, RESTIC_REPOSITORY: repo, RESTIC_PASSWORD: 'catbox' };
  let held;
  seed(repo);
  try {
    assert.equal((await run('backup', '2s')).status, 0);
    // 读得很慢的检查：一直拿着独占锁
    held = spawn(restic, ['check', '--read-data', '--limit-download', '1', '--no-cache'], { env: renv, stdio: 'ignore' });
    const locks = async () => (await runCmd(restic, ['list', 'locks', '--no-lock', '--no-cache'], { env: renv })).stdout.trim();
    for (let i = 0; i < 50 && !(await locks()); i++) await new Promise(r => setTimeout(r, 200));
    assert.equal(held.exitCode, null, '测试前提：检查还在跑');
    for (const op of ['backup', 'list']) {
      const p = await run(op, '1s');
      assert.equal(p.status, 1, op);
      assert.match(p.stderr, /正被另一个快照操作占着/);
      assert.doesNotMatch(p.stderr, /init/);
    }
    held.kill('SIGKILL');
    await new Promise(r => held.once('exit', r));
    assert.ok(await locks(), '进程没了锁还在');
    const from = Date.now(), p = await run('list', '60s');
    assert.equal(p.status, 0, p.stderr);
    assert.ok(Date.now() - from < 30000, '不等满');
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
  seed(repo);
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
  seed(path.join(top, 'repo'));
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
  seed(path.join(top, 'repo'));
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
  seed(repo);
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
  seed(repo);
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
  } finally { rmSync(top, { recursive: true, force: true }); }
});

// 一台假电脑：cli 跑脚本，put 写文件，chat 建一段对话。选的备份文件夹写在 backup.json 里（folder 不给就不写）
function machine(top, name, folder = '') {
  const root = path.join(top, name, 'CatBox'), chats = path.join(root, 'chats'), home = path.join(root, 'runtime');
  const env = { ...process.env, CATBOX_ROOT: root, CATBOX_HOME: home, CATBOX_USER_HOME: path.join(top, name, 'user') };
  for (const k of ['CATBOX_SNAPSHOT_REPO', 'CATBOX_DATA', 'CATBOX_CHATS', 'CATBOX_SNAPSHOT_PASSWORD', 'CATBOX_STAGING']) delete env[k];
  const put = (f, text = 'x') => { const at = path.join(root, f); mkdirSync(path.dirname(at), { recursive: true }); writeFileSync(at, text); return at; };
  mkdirSync(home, { recursive: true });
  const choose = f => { const at = put('chats/.catbox/backup.json', JSON.stringify({ kind: 'folder', folder: f })); return at; };
  if (folder) { const at = choose(folder), past = new Date(Date.now() - 3600e3); utimesSync(at, past, past); }
  const status = path.join(home, 'snapshot-status.json');
  return { root, chats, home, put, choose, status: () => JSON.parse(readFileSync(status, 'utf8')), setStatus: j => writeFileSync(status, JSON.stringify(j)),
    chat: (id, dir = `chats/${id}`) => put(`${dir}/.catbox/chat.json`, JSON.stringify({ id, uid: `uid-${id}` })),
    cli: (args, extra = {}) => runCmd(process.execPath, [path.join(here, '..', 'bin', 'snapshot.mjs'), ...args], { env: { ...env, ...extra } }) };
}
const scratch = t => { const top = mkdtempSync(path.join(tmpdir(), 'snap 备份-')); t.after(() => rmSync(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })); return top; };
// 照脚本打印的现成命令原样跑（交给 shell，引号、空格都按人粘贴的样子）
const paste = (text, m) => { const line = text.split('\n').find(l => /^\s+node "/.test(l)).trim(); return m.cli([...line.matchAll(/"([^"]*)"|(\S+)/g)].map(x => x[1] ?? x[2]).slice(2)); };

test('恢复：新电脑的空壳文件数跟旧电脑差不多（光程序就几千个），按对话数认出来停下；照给的命令能取回旧的；--at、--latest、--from 照做', resticOpt, async t => {
  const top = scratch(t), bk = path.join(top, 'bk'), old = machine(top, 'old', bk), fresh = machine(top, 'new', bk), out = path.join(top, '取 回');
  seed(path.join(bk, 'catbox-snapshots'));
  for (const m of [old, fresh]) { for (let i = 0; i < 60; i++) m.put(`platform/p${i}.js`, `${i}`); m.chat('catbox', 'chats/猫窝'); }
  old.chat('甲'); old.chat('乙', 'chats/甲/乙');
  let r = await old.cli(['backup']); assert.equal(r.status, 0, r.stderr);
  r = await fresh.cli(['backup']); assert.equal(r.status, 0, r.stderr);
  r = await fresh.cli(['restore', out]);
  assert.equal(r.status, 3, r.stdout + r.stderr); assert.match(r.stderr, /对话少/); assert.match(r.stderr, /2 段对话/); assert.equal(existsSync(out), false, '没恢复出一份空的');
  const got = await paste(r.stderr, fresh);
  assert.equal(got.status, 0, got.stderr); assert.ok(existsSync(path.join(out, old.chats, '甲', '乙', '.catbox', 'chat.json')));
  for (const more of [['--latest'], ['--at', new Date(Date.now() + 1000).toISOString()], ['--from', readFileSync(path.join(fresh.home, 'snapshot-owner'), 'utf8').trim()]]) {
    r = await fresh.cli(['restore', path.join(top, more[0]), ...more]);
    assert.equal(r.status, 0, `${more[0]} 说明了要哪张，照做：${r.stderr}`); assert.ok(existsSync(path.join(top, more[0], fresh.chats, '猫窝')));
  }
});

test('仓库没了：在这台拍成过的停下报错、不另建空的；失败过几次照样认得；重新选一次地方就从头开始', resticOpt, async t => {
  const top = scratch(t), bk = path.join(top, 'bk'), repo = path.join(bk, 'catbox-snapshots'), m = machine(top, 'a', bk);
  m.chat('甲'); mkdirSync(bk);
  let r = await m.cli(['backup']); assert.equal(r.status, 0, `头一次照常新建：${r.stderr}`); assert.match(r.stdout, /新建了快照仓库/);
  renameSync(repo, path.join(top, '挪走'));
  for (let i = 0; i < 2; i++) { r = await m.cli(['backup']); assert.equal(r.status, 2, r.stdout); assert.match(r.stderr, /以前的快照仓库不见了/); assert.equal(existsSync(repo), false, '没另建'); }
  mkdirSync(repo); r = await m.cli(['backup']); assert.match(r.stderr, /以前的快照仓库不见了/, '只剩一个空文件夹也算没了'); rmSync(repo, { recursive: true });
  renameSync(path.join(top, '挪走'), repo);
  r = await m.cli(['backup']); assert.equal(r.status, 0, `放回去就好：${r.stderr}`);
  rmSync(repo, { recursive: true }); const later = new Date(Date.now() + 5000); utimesSync(m.choose(bk), later, later);
  r = await m.cli(['backup']); assert.equal(r.status, 0, `重新选过：${r.stderr}`); assert.match(r.stdout, /新建了快照仓库/);
});

test('仓库没了：换了备份地方、老版本没记仓库地址、只记着失败的，都照旧新建，不误报', resticOpt, async t => {
  const top = scratch(t), at = new Date().toISOString();
  const cases = {
    没有记录: null,
    老版本没记地址: { backup: { at, ok: true, id: 'abc' } },
    只有失败: repo => ({ backup: { at, ok: false, error: 'x', repository: repo } }),
    拍成的是别处: { backup: { at, ok: true, id: 'abc', repository: '/别处/catbox-snapshots' }, made: { '/别处/catbox-snapshots': { at, id: 'abc' } } },
  };
  await Promise.all(Object.entries(cases).map(async ([name, was], i) => {
    const bk = path.join(top, `bk${i}`), m = machine(top, `m${i}`, bk); mkdirSync(bk); m.chat('甲');
    if (was) m.setStatus(typeof was === 'function' ? was(path.join(bk, 'catbox-snapshots')) : was);
    const r = await m.cli(['backup']); assert.equal(r.status, 0, `${name}：${r.stderr}`); assert.match(r.stdout, /新建了快照仓库/, name);
  }));
  // 0.0.20 这样只在 backup 里记着地址的，也认得
  const bk = path.join(top, 'bk-v'), m = machine(top, 'mv', bk); mkdirSync(bk); m.chat('甲'); m.setStatus({ backup: { at, ok: true, id: 'abc', repository: path.join(bk, 'catbox-snapshots') } });
  assert.match((await m.cli(['backup'])).stderr, /以前的快照仓库不见了/);
});

test('仓库没了：走 rclone 的（Drive 就是这种），列得出来确实没有才说没了；连不上的照原因报，不说没了、也不另建', { skip: hasRestic && findCommand('rclone', withPath(process.env)) ? false : '没装 restic 或 rclone' }, async t => {
  const top = scratch(t), far = path.join(top, 'far'), m = machine(top, 'a'); m.chat('甲'); mkdirSync(far);
  const env = { CATBOX_SNAPSHOT_REPO: 'rclone:cbtest:repo', RCLONE_CONFIG_CBTEST_TYPE: 'alias', RCLONE_CONFIG_CBTEST_REMOTE: far };
  let r = await m.cli(['backup'], env); assert.equal(r.status, 0, r.stderr);
  // 同一个地址，远端连不上：没有监听的端口
  r = await m.cli(['backup'], { ...env, RCLONE_CONFIG_CBTEST_TYPE: 'webdav', RCLONE_CONFIG_CBTEST_URL: 'http://127.0.0.1:9', RCLONE_RETRIES: '1', RCLONE_LOW_LEVEL_RETRIES: '1' });
  assert.notEqual(r.status, 0); assert.doesNotMatch(r.stderr, /快照仓库不见了/); assert.doesNotMatch(r.stdout, /新建/);
  rmSync(path.join(far, 'repo'), { recursive: true });
  r = await m.cli(['backup'], env); assert.equal(r.status, 2, r.stdout); assert.match(r.stderr, /以前的快照仓库不见了/); assert.equal(existsSync(path.join(far, 'repo')), false);
});

test('放备份的文件夹、要恢复到的文件夹写不进去：说没有权限，不说被别的快照占着、也不说仓库没了；一处没恢复不说恢复了一部分', { skip: !hasRestic ? '没装 restic' : process.platform === 'win32' ? 'Windows 上 chmod 挡不住写' : false }, async t => {
  const top = scratch(t), bk = path.join(top, 'bk'), m = machine(top, 'a', bk); m.chat('甲'); mkdirSync(bk);
  assert.equal((await m.cli(['backup'])).status, 0);
  const mode = (d, on) => { chmodSync(d, on ? 0o755 : 0o555); for (const e of readdirSync(d, { withFileTypes: true })) if (e.isDirectory()) mode(path.join(d, e.name), on); };
  mode(bk, false);
  try { const r = await m.cli(['backup']); assert.notEqual(r.status, 0); assert.match(r.stderr, /放备份的地方没有权限/); assert.doesNotMatch(r.stderr, /占着|不见了/); } finally { mode(bk, true); }
  const out = path.join(top, 'out'); mkdirSync(out); chmodSync(out, 0o555);
  try { const r = await m.cli(['restore', out]); assert.notEqual(r.status, 0); assert.match(r.stderr, /写不进去.*什么都没恢复/); assert.doesNotMatch(r.stdout + r.stderr, /恢复了一部分|别的都恢复了|--at/); } finally { chmodSync(out, 0o755); }
});

test('按路径恢复、最新那张里已经没有：给出最近一张有它的和现成命令，照着跑取得回来；哪张都没有的说清楚', resticOpt, async t => {
  const top = scratch(t), bk = path.join(top, 'bk'), m = machine(top, 'a', bk), file = m.put('chats/甲/菜谱 一.md', '三步'); m.chat('甲');
  seed(path.join(bk, 'catbox-snapshots'));
  assert.equal((await m.cli(['backup'])).status, 0);
  rmSync(file); assert.equal((await m.cli(['backup'])).status, 0);
  let r = await m.cli(['restore', path.join(top, '取 回'), file]);
  assert.notEqual(r.status, 0); assert.match(r.stderr, /最近一张有它的/);
  const got = await paste(r.stderr, m); assert.equal(got.status, 0, got.stderr);
  assert.equal(readFileSync(path.join(top, '取 回', file), 'utf8'), '三步');
  r = await m.cli(['restore', path.join(top, 'x'), path.join(m.root, 'chats/从没有过.md')]);
  assert.notEqual(r.status, 0); assert.match(r.stderr, /别的快照里也没有/);
});

test('备份文件夹不在时，看清单、恢复、取回、查归档都说清是哪个文件夹、怎么办', resticOpt, async t => {
  const top = scratch(t), bk = path.join(top, '没挂上的盘'), m = machine(top, 'a', bk);
  for (const args of [['list'], ['restore', path.join(top, 'o')], ['pull', path.join(top, 'p'), m.chats], ['has', m.chats]]) {
    const r = await m.cli(args); assert.notEqual(r.status, 0); assert.match(r.stderr, /备份文件夹不见了（.*没挂上的盘）.*把盘接上/, args[0]);
  }
  assert.match((await m.cli(['list', '--repo', bk])).stderr, /没有这个文件夹：.*没挂上的盘/);
});

test('has：归档以后拍到的是一点不缺；只有归档以前拍的说出时间；没备份过、原来的位置上是另一段同名的都说没有；只查不动', resticOpt, async t => {
  const top = scratch(t), bk = path.join(top, 'bk'), m = machine(top, 'a', bk), was = path.join(m.chats, '甲'), kept = path.join(m.chats, '.catbox/archived/t1/甲');
  seed(path.join(bk, 'catbox-snapshots')); m.chat('甲');
  const ask = async (uid = 'uid-甲') => { const r = await m.cli(['has', '--uid', uid, '--original-before', String(Date.now() + 1000), was, kept]); assert.equal(r.status, 0, r.stderr); return JSON.parse(r.stdout.trim().split('\n').at(-1)); };
  assert.deepEqual(await ask(), { ok: true, at: null, whole: false });
  assert.equal((await m.cli(['backup'])).status, 0);
  const before = readFileSync(path.join(m.home, 'snapshot-status.json'), 'utf8');
  let j = await ask(); assert.ok(j.at); assert.equal(j.whole, false);
  assert.equal((await ask('另一段')).at, null, '同名的另一段不算');
  mkdirSync(path.dirname(kept), { recursive: true }); renameSync(was, kept);
  assert.equal((await m.cli(['backup'])).status, 0);
  j = await ask(); assert.ok(j.at); assert.equal(j.whole, true);
  assert.notEqual(before, '', '有记录'); assert.equal(m.status().has, undefined, '查一下不记成一次备份操作');
});
});
