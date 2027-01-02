#!/usr/bin/env node
// 每小时快照：整个 CatBox（除了能重装、有副本的）加三家 Agent 的设置和记忆，用 restic 增量去重存到 Google Drive CatBox/snapshots/，
// 能回到任意一张快照的时间点（两天内每小时、一个月内每天、三个月内每周、再往前每月）。备什么、留多久见 core/snapshot-plan.mjs。
//
//   snapshot.mjs backup                              拍一张（每小时，定时任务）
//   snapshot.mjs prune [--dry-run]                   按保留规则删旧的、回收空间（每天）；每台电脑的快照各算各的。--dry-run 只说会删几张，不动
//   snapshot.mjs drill                               恢复演练：抽查一部分数据，再挑一个目录恢复到临时目录核对（每月）
//   snapshot.mjs list                                列出所有快照，写明是哪台电脑拍的（这台、别的电脑的记号、以前没记号的）
//   snapshot.mjs restore <目标目录> [--at "2026-12-16 14:00"] [路径…]   把那个时间以前最近一张（不写就是最新一张）恢复到目标目录
//                                                 最新那张比以前的少一大半、或对话没有别的电脑拍的多时停下让人挑：--at 指明，或 --latest 就要它；--from <记号> 只在那台电脑拍的里挑
//   list、restore 可加 --repo <文件夹>              新电脑上还没选备份地方时，直接指着放备份的文件夹（选文件夹时的那个，或它下面的 catbox-snapshots/）
//   snapshot.mjs pull <目标目录> <候选路径…>          按顺序找第一个在快照里出现过的目录，从最近一张有它的快照里把它的内容恢复成目标目录（归档里「从备份取回」用）
//   snapshot.mjs has <目录> [--uid <编号>] [--original-before <毫秒> <原来的位置>] <候选路径…>   只查不动：快照里有没有这段对话，打印 { at, whole }（最近一张有它的时间，没有是 null；whole：在归档里的位置拍到的）（从本地删归档之前用）
//   snapshot.mjs stats                               重算备份统计（拍快照和清理后自动算），写进个人数据目录的 backup-stats.json，「设置 › 备份」画图用
//
// 仓库密码固定写在这里、也写在 Drive 的说明里：这份备份防的是硬盘坏、误删、丢电脑，不防 Google 账号本身，
// 好处是换电脑只要 Google 账号就能恢复，不会因为忘了密码整份备份打不开。
// 测试或别处用：CATBOX_SNAPSHOT_REPO 指定仓库（比如本地目录），CATBOX_HOME 指定运行目录，CATBOX_USER_HOME 指定用户目录。
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync, readFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AGENT_CONFIG, cleanCopies, readManifest, REFILL_FILE, refillText, restoreConfigs } from '../core/agent-config.mjs';
import { agentConfigs, countChats, drillPart, excludeArgs, externalRootDirs, fullerThan, hiddenDirs, keepArgs, keepCopies, moreChats, parseAt, pickSnapshot, resticLiteral, restoreKeeps, rivals, snapshotPaths, thinHistory } from '../core/snapshot-plan.mjs';
import { findCommand, withPath, withSystemProxy } from '../lib/os.mjs';
import { cliSay } from '../core/cli-lang.mjs';
import { belongsToBackupRepo, expandHome, FOLDER_SUB, readTarget, repoOf, targetFile } from '../core/backup-target.mjs';

const self = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const root = path.resolve(process.env.CATBOX_ROOT || path.dirname(self));
const home = process.env.CATBOX_HOME || path.join(root, 'runtime');
const userHome = process.env.CATBOX_USER_HOME || homedir();
const normPath = p => { try { return realpathSync.native(p); } catch { return path.resolve(p); } };
const defaultRt = path.join(root, 'runtime');
// 对话总目录：自包含发行版的不在根目录里（CATBOX_CHATS）
const chatsDir = process.env.CATBOX_CHATS || path.join(root, 'chats');
// 存到哪：用户在「设置 › 连接 › 备份与仓库」选的（个人数据目录的 backup.json，见 core/backup-target.mjs）；没选过就是 Drive
const dataDir = process.env.CATBOX_DATA || (normPath(home) !== normPath(defaultRt) ? home : path.join(root, 'chats', '.catbox'));
// 说中文还是英文跟界面语言走：出错和结论会原样显示在「设置 › 备份」、任务记录里
const T = cliSay({ home, data: dataDir }), LOCALE = T('zh-CN', 'en-US');
const target = (await readTarget(dataDir)) || { kind: 'drive' };
const argv = process.argv.slice(2), repoAt = argv.indexOf('--repo');
const given = repoAt >= 0 && ['list', 'restore'].includes(argv[0]) ? path.resolve(expandHome(argv.splice(repoAt, 2)[1] || '')) : '';
const REPO = given ? (existsSync(path.join(given, 'config')) ? given : path.join(given, FOLDER_SUB)) : process.env.CATBOX_SNAPSHOT_REPO || repoOf(target);
// restic 开源默认本地占位口令，可由环境变量 CATBOX_SNAPSHOT_PASSWORD 覆盖
const PASSWORD = process.env.CATBOX_SNAPSHOT_PASSWORD || 'catbox';
const statusFile = path.join(home, 'snapshot-status.json');
const statsFile = path.join(dataDir, 'backup-stats.json');
const [op = 'backup', ...rest] = argv;
if (op === '--help' || op === '-h' || op === 'help' || rest.includes('--help') || rest.includes('-h')) {
  console.log(T('用法：node platform/bin/snapshot.mjs [backup | prune | drill | list | stats | restore <目标目录> [--at 时间 | --latest] [--from 记号] [--repo 文件夹] | pull <目标目录> <候选路径…> | find <模式…> | scrub <模式…>]',
    'Usage: node platform/bin/snapshot.mjs [backup | prune | drill | list | stats | restore <target folder> [--at time | --latest] [--from mark] [--repo folder] | pull <target folder> <candidate paths…> | find <patterns…> | scrub <patterns…>]'));
  process.exit(0);
}
const UNKNOWN = T(`不认得「${op}」：backup / prune / drill / list / stats / restore / pull / find / scrub`, `Unknown command "${op}": backup / prune / drill / list / stats / restore / pull / find / scrub`);
if (!['backup', 'prune', 'drill', 'list', 'stats', 'restore', 'pull', 'has', 'find', 'scrub'].includes(op)) {
  console.error(UNKNOWN);
  process.exit(2);
}

const fail = (msg, code = 1) => { console.error(msg); record(op, { ok: false, error: msg }); process.exit(code); };
const allRuns = () => { try { return JSON.parse(readFileSync(statusFile, 'utf8')); } catch { return {}; } };   // 第一次还没有
const lastRun = name => allRuns()[name] || {};
function record(name, entry) {
  const all = allRuns();
  if (given || name === 'has') return;   // 指着别处的仓库看一眼、取回来，不算这一套的备份记录
  all[name] = { at: new Date().toISOString(), repository: REPO, ...entry };
  // 每个仓库最近一次拍成是什么时候：后来失败了也留着，仓库没了才认得出「以前拍过」（madeBefore）
  if (name === 'backup' && entry.ok) all.made = { ...all.made, [REPO]: { at: all[name].at, id: entry.id || '' } };
  try { writeFileSync(statusFile, `${JSON.stringify(all, null, 2)}\n`); } catch { /* 记不下不影响 */ }
}

// 做不成的是哪件事：只有拍快照才说「快照没拍」
const undone = { backup: T('快照没拍', 'no snapshot was taken'), prune: T('没清理', 'nothing was cleaned up'), drill: T('没演练', 'the restore drill did not run'), restore: T('什么都没恢复', 'nothing was restored'), pull: T('什么都没取回', 'nothing was fetched'), has: T('没查成', 'the check did not run'), list: T('看不到有哪些快照', 'snapshots cannot be listed') }[op] || T('没做成', 'nothing was done');
const byRepo = ['restore', 'list'].includes(op);
const NO_DRIVE = T(`Drive 没授权（或授权失效）：${undone}，去「设置 › 连接」重新授权 Google${byRepo ? '；备份放在文件夹里的，加 --repo <那个文件夹>' : ''}`, `Google Drive is not authorized (or the authorization expired): ${undone}. Authorize Google again in Settings › Connections${byRepo ? '; if the backup is in a folder, add --repo <that folder>' : ''}`);
const env = withSystemProxy(withPath(process.env));
const restic = findCommand('restic', env), rclone = findCommand('rclone', env);
if (!REPO) fail(target.kind === 'timemachine' ? T('备份选的是整机备份（Time Machine 等），平台不拍快照', 'Backup is set to a whole-computer backup (such as Time Machine), so CatBox takes no snapshots') : T('还没选备份存到哪：去「设置 › 连接 › 备份与仓库」选一个', 'No backup location chosen yet: pick one in Settings › Connections › Backup & repository'), 2);
if (!restic) fail(T('缺 restic：node platform/bin/tools.mjs ensure restic', 'restic is missing: node platform/bin/tools.mjs ensure restic'));
if (REPO.startsWith('rclone:') && !rclone) fail(T('缺 rclone：node platform/bin/tools.mjs ensure rclone', 'rclone is missing: node platform/bin/tools.mjs ensure rclone'));

// 连 Drive：用平台「设置 › 连接」里的 Google 授权，交给 rclone（只放进这个进程的环境变量，不落盘）
async function driveEnv() {
  if (!REPO.startsWith('rclone:cbdrive:')) return {};
  const { createGoogleAuth, GOOGLE_SCOPES } = await import('../core/google-auth.mjs');
  const g = createGoogleAuth({ dir: path.join(home, 'connections', 'google') });
  const c = await g.client(), need = GOOGLE_SCOPES.drive.urls;
  const t = (await g.tokens()).find(x => need.every(u => String(x.scope || '').split(/\s+/).includes(u)));
  if (!c || !t) fail(NO_DRIVE, 2);
  let a;
  try {
    a = await g.access(['drive']);
  } catch (e) {
    const msg = String(e?.message || e || '');
    if (/没授权|授权失效|invalid_grant|重新授权/.test(msg)) fail(NO_DRIVE, 2);
    fail(T(`连不上 Google 刷新授权（请检查网络或系统代理）：${msg}`, `Could not reach Google to refresh the authorization (check the network or system proxy): ${msg}`), 1);
  }
  if (!a) fail(NO_DRIVE, 2);
  return {
    RCLONE_CONFIG_CBDRIVE_TYPE: 'drive', RCLONE_CONFIG_CBDRIVE_SCOPE: 'drive',
    RCLONE_CONFIG_CBDRIVE_CLIENT_ID: c.id, RCLONE_CONFIG_CBDRIVE_CLIENT_SECRET: c.secret,
    RCLONE_CONFIG_CBDRIVE_TOKEN: JSON.stringify({ access_token: a.access_token, token_type: 'Bearer', refresh_token: t.refresh_token, expiry: new Date(a.expires_at).toISOString() }),
  };
}
// rclone 由 restic 按 PATH 自己找（把 rclone 所在目录拼在 PATH 前面）：-o rclone.program 会按命令行拆，Windows 路径的反斜杠和空格会把它拆断
const runEnv = { ...(rclone ? withPath(env, { first: [path.dirname(rclone)] }) : env), ...(await driveEnv()), RESTIC_PASSWORD: PASSWORD, RESTIC_REPOSITORY: REPO, RESTIC_CACHE_DIR: path.join(home, 'cache', 'restic') };
// 常见的几种毛病翻成一句人话（原文进日志，页面上不露整段英文）
const NO_ACCESS = /permission denied|operation not permitted|access is denied|read-only file system/i;
const BAD_DATA = T('备份里有一块数据坏了，读不出来', 'Part of the backup data is damaged and cannot be read');
const PLAIN = [
  [/no space left|disk full|not enough space/i, op === 'restore' || op === 'pull' ? T('磁盘满了，腾出空间再来', 'The disk is full. Free some space and try again') : T('放备份的地方满了，腾出空间再来', 'The backup location is full. Free some space and try again')],
  [/ciphertext verification failed|invalid data returned|pack .* (?:damaged|corrupt)|load.*unexpected EOF/i, BAD_DATA],
  // 权限在锁前面：写不进去时 restic 说的是「建不了锁：没有权限」，不是被谁占着
  [NO_ACCESS,  op === 'restore' || op === 'pull' ? T('没有权限：看看要恢复到的文件夹写不写得进、放备份的地方读不读得到', 'No permission: check that the target folder is writable and the backup location is readable') : T('放备份的地方没有权限', 'No permission for the backup location')],
  [/already locked|unable to create lock/i, T('备份仓库正被另一个快照操作占着，过一会儿再试', 'Another snapshot operation is using the backup repository. Try again in a while')],
  [/wrong password|no key found/i, T('仓库密码不对', 'Wrong repository password')],
  [/unable to open config file|is there a repository|repository does not exist/i, T('那里没有快照仓库', 'There is no snapshot repository there')],
  [/dial tcp|no such host|connection (?:refused|reset)|i\/o timeout|TLS handshake/i, T('连不上放备份的地方，看看网络', 'Could not reach the backup location. Check the network')],
];
const plainWhy = text => PLAIN.find(([re]) => re.test(text))?.[1] || '';
// 仓库被别的快照操作占着就等：后台的（拍、清理、演练）等一小时，人在等的（看清单、恢复、取回）等两分钟
const RETRY = process.env.CATBOX_SNAPSHOT_RETRY_LOCK || (['backup', 'prune', 'drill', 'scrub'].includes(op) ? '1h' : '2m');
// 后台的各自在动手前清死锁；人在等的这几样头一回用仓库时先清，不干等一把没人要的锁
let toUnlock = ['list', 'stats', 'restore', 'pull', 'has', 'find'].includes(op);
const r = (args, { json = false, quiet = false, again = null, ok = [0] } = {}) => {
  if (toUnlock) { toUnlock = false; unlockStale(); }
  const wait = ['init', 'unlock'].includes(args[0]) ? [] : ['--retry-lock', RETRY];
  // again：上一回已经跑过、失败了的结果，直接拿它报错，不再跑一遍
  const p = again || spawnSync(restic, [args[0], ...wait, ...args.slice(1), ...(json ? ['--json'] : [])], { env: runEnv, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  if (!ok.includes(p.status) && !quiet) {
    const detail = p.stderr || p.stdout || p.error?.message || p.signal || '';
    const why = plainWhy(detail);
    if (why) console.error(detail.trim().slice(-2000));
    throw new Error(why || `${T(`restic ${args[0]} 出错了：`, `restic ${args[0]} failed: `)}${detail.trim().split('\n').slice(-3).join(' / ').slice(0, 400)}`);
  }
  return p;
};
const lines = s => String(s || '').split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
// 快照里的路径一律是 / 开头的（Windows 的 C:\x 记成 /C/x）：查、恢复都用这种写法，给 C:\x 的话 restic 查不了、恢复出 0 个文件还不报错
const inRepo = p => String(p || '').replace(/^([A-Za-z]):/, '/$1').replace(/\\/g, '/').replace(/\/+$/, '');
const mb = n => `${(Number(n || 0) / 1048576).toFixed(1)} MB`;
// 恢复：只因为链接建不了（Windows 普通用户没这个权限）的不算失败，技能链接平台启动时会重建；别的错照常报
const restoreFrom = args => {
  const p = r(['restore', ...args], { quiet: true });
  if (p.status === 0) return;
  const stderrLines = (p.stderr || '').split(/\r?\n/);
  const errs = stderrLines.filter(l => l.startsWith('ignoring error for '));
  let totalErrors = null;
  const hasOtherFatal = stderrLines.some(l => {
    const t = l.trim();
    if (!/^Fatal:/.test(t)) return false;
    const m = /^Fatal:\s+There were (\d+) errors?$/.exec(t);
    if (!m) return true;
    totalErrors = Number(m[1]);
    return false;
  });
  if (hasOtherFatal || !errs.length || errs.some(l => !/: symlink /.test(l)) || (totalErrors !== null && totalErrors !== errs.length)) {
    r(['restore', ...args], { again: p });
  }
  console.error(T(`有 ${errs.length} 个链接没建成（系统不让普通用户建），文件都恢复了；技能链接猫窝启动时会自己补上`, `Links not created: ${errs.length} (the system does not let regular users create them). All files were restored; CatBox recreates skill links when it starts`));
};
// 每台电脑（每套猫窝）一个记号，拍的快照带着它：几台备到同一个地方时，清理各算各的，不会互相顶掉。
// 记号随机、存在运行目录（不进快照），换了电脑、重装就是新的；以前拍的没有记号，自成一组
const ownerFile = path.join(home, 'snapshot-owner');
const OWNER = /^on-[0-9a-f]{8}$/;
const savedOwner = () => { try { const v = readFileSync(ownerFile, 'utf8').trim(); return OWNER.test(v) ? v : ''; } catch { return ''; } };
function ownerTag() {
  const had = savedOwner();
  if (had) return had;
  const tag = `on-${randomBytes(4).toString('hex')}`;
  mkdirSync(home, { recursive: true });
  // 存不下就不拍：每次换一个记号，清理时每张自成一组，旧的永远删不掉
  try { writeFileSync(ownerFile, `${tag}\n`, { flag: existsSync(ownerFile) ? 'w' : 'wx' }); } catch (e) { const now = savedOwner(); if (now) return now; throw new Error(T(`记不下这台电脑的备份记号（${ownerFile}）：${e.message}`, `Could not save this computer's backup mark (${ownerFile}): ${e.message}`)); }
  return tag;
}
const ownerOf = s => (s.tags || []).find(t => OWNER.test(t)) || '';
const ownerName = s => { const t = ownerOf(s); return !t ? T('没有记号（以前拍的）', 'no mark (older snapshot)') : t === savedOwner() ? T('这台电脑', 'this computer') : T(`别的电脑 ${t.slice(3)}`, `another computer ${t.slice(3)}`); };
const snapshots = () => JSON.parse(r(['snapshots'], { json: true }).stdout || '[]');
// 拍快照、清理的进程被半路收掉（重启、退出 CatBox）会在仓库里留一把锁，之后要独占的清理一直拿不到锁。
// 动手前先清掉死锁：restic unlock 只删过期的（半小时没续、或本机上那个进程已经没了），正在跑的不碰
const unlockStale = () => {
  const p = r(['unlock'], { quiet: true });
  if (p.status !== 0 && !/unable to open config file|repository does not exist/i.test(p.stderr || '')) console.error(`${T('清死锁没成功：', 'Could not clear stale locks: ')}${(p.stderr || p.stdout || '').trim().split('\n').slice(-2).join(' / ').slice(0, 300)}`);
  return p;
};
// 要独占的（forget --prune、rewrite）等锁时撞上的是过期的锁（开头清的时候主人还活着、等着等着死了，或者头一回没清掉）：
// 再清一次死锁、重试一次；别的错照常报
const STALE_LOCK = /command can be used to remove stale locks/;
const rLocked = args => {
  const p = r(args, { quiet: true });
  if (p.status === 0) return p;
  if (!STALE_LOCK.test(p.stderr || '')) return r(args, { again: p });
  console.error(T('撞上了过期的锁：再清一次死锁，重试一次', 'Hit a stale lock: clearing it and retrying once'));
  unlockStale();
  return r(args);
};
// 备份统计：仓库占多大、留着哪几张快照（每张多少文件、多大、新传了多少）、占用随时间怎么涨（history 每次记一笔，一周以前的每天只留最后一笔）
// 统计没算成不影响拍快照本身
function writeStats({ optional = false } = {}) {
  try {
    const list = snapshots().sort((a, b) => +new Date(a.time) - +new Date(b.time));
    const raw = JSON.parse(r(['stats', '--mode', 'raw-data'], { json: true }).stdout || '{}');
    const old = (() => { try { return JSON.parse(readFileSync(statsFile, 'utf8')); } catch { return {}; } })();
    const selectedAt = statSync(targetFile(dataDir), { throwIfNoEntry: false })?.mtimeMs || 0;
    const prior = belongsToBackupRepo(old, REPO, selectedAt) && Array.isArray(old.history) ? old.history : [];
    const latest = list.at(-1)?.summary || {};
    const point = { at: new Date().toISOString(), size: raw.total_size || 0, local: latest.total_bytes_processed || 0 };
    const history = thinHistory([...prior, point]);
    const out = {
      at: point.at,
      repository: REPO,
      repo: { size: raw.total_size || 0, raw: raw.total_uncompressed_size || 0, count: list.length },
      snapshots: list.map(s => ({ time: s.time, id: s.short_id, files: s.summary?.total_files_processed ?? null, bytes: s.summary?.total_bytes_processed ?? null, added: s.summary?.data_added_packed ?? s.summary?.data_added ?? null })),
      history,
    };
    writeFileSync(statsFile, `${JSON.stringify(out)}\n`);
    return out;
  } catch (e) {
    const error = new Error(T(`备份统计没算成：${e.message || e}`, `Backup statistics failed: ${e.message || e}`));
    if (!optional) throw error;
    console.error(error.message);
    return null;
  }
}
const LOCKED = { test: t => /already locked|unable to create lock/i.test(t) && !NO_ACCESS.test(t) };
// 选的文件夹改名、删掉、盘没挂上：说清是哪个、怎么办，不让 restic 报一句「没有仓库」
const needFolder = () => {
  if (given && !existsSync(given)) fail(T(`没有这个文件夹：${given}，${undone}`, `No such folder: ${given}; ${undone}`), 2);
  if (!given && !process.env.CATBOX_SNAPSHOT_REPO && target.kind === 'folder' && !existsSync(target.folder)) fail(T(`备份文件夹不见了（${target.folder}）：${undone}。把盘接上或把文件夹放回去，或去「设置 › 连接 › 备份与仓库」重新选`, `The backup folder is gone (${target.folder}): ${undone}. Reconnect the disk or put the folder back, or choose again in Settings › Connections › Backup & repository`), 2);
};
// 在这台电脑上往这个仓库拍成过。又选过一次备份地方（backup.json 更新）的算从头开始；老版本没记仓库地址的不算
const madeBefore = () => {
  const all = allRuns(), b = all.backup, at = Date.parse(all.made?.[REPO]?.at || (b?.ok && b.id && b.repository === REPO ? b.at : ''));
  return at > (statSync(targetFile(dataDir), { throwIfNoEntry: false })?.mtimeMs || 0);
};
// 仓库确实没了：上一层读得到、它自己不在或是空的。断网、没权限、读不出来都不算
const surelyGone = () => {
  if (path.isAbsolute(REPO)) {
    try { readdirSync(path.dirname(REPO)); } catch { return false; }
    try { return !readdirSync(REPO).length; } catch (e) { return e.code === 'ENOENT'; }
  }
  if (!REPO.startsWith('rclone:')) return false;
  const q = spawnSync(rclone, ['lsf', REPO.slice('rclone:'.length)], { env: runEnv, encoding: 'utf8', timeout: 120e3, windowsHide: true });
  return q.status === 3 || (q.status === 0 && !q.stdout.trim());   // 3：目录不存在（连得上、列得出才会这么说）
};
const ensureRepo = () => {
  needFolder();
  const p = r(['cat', 'config'], { quiet: true }), why = p.stderr || '';
  if (p.status !== 0 && (LOCKED.test(why) || NO_ACCESS.test(why))) r(['cat', 'config'], { again: p });   // 仓库在，只是一直被占着、或没权限：照实报，不当成没有去新建
  // 以前拍成过、现在读不到：不在原处悄悄另建一个空的（看着一切正常，以前的快照却没了）。拿得准没了才说没了，拿不准的照原因报
  if (p.status !== 0 && madeBefore()) {
    if (surelyGone()) {
      const where = REPO.replace(/^rclone:cbdrive:/, 'Google Drive › ');
      fail(T(`以前的快照仓库不见了（${where}）：${undone}，也没另建空的。盘没接好就接上，挪走了就放回去；不要以前的了，去「设置 › 连接 › 备份与仓库」把备份地方重新选一次，就从头开始拍`,
        `The previous snapshot repository is gone (${where}): ${undone}, and no empty one was created. Reconnect the disk, or put the repository back if it was moved. To start over without the old snapshots, choose the backup location again in Settings › Connections › Backup & repository`), 2);
    }
    r(['cat', 'config'], { again: p });
  }
  if (p.status !== 0) { r(['init']); console.log(T(`新建了快照仓库：${REPO}`, `Created a snapshot repository: ${REPO}`)); }
};

// 几张快照里各有几段对话：快照编号 → 数。查不出来回 null（不因为这个不让恢复）
function chatCounts(list) {
  try {
    const out = new Map(list.map(s => [s.id, 0]));
    for (const g of JSON.parse(r(['find', '--json', ...list.flatMap(s => ['--snapshot', s.id]), 'chat.json']).stdout || '[]')) {
      const id = list.find(s => s.id === g.snapshot || s.id.startsWith(g.snapshot))?.id;
      if (id) out.set(id, countChats((g.matches || []).map(m => inRepo(m.path))));
    }
    return out;
  } catch (e) { console.error(T(`没比成对话数：${e.message}`, `Could not compare the number of chats: ${e.message}`)); return null; }
}
// 写给人照抄的 --at：那张快照拍下的下一秒（取「那之前最近一张」正好是它）
const atOf = s => { const d = new Date(Math.floor(+new Date(s.time) / 1000) * 1000 + 1000), p2 = n => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}`; };
const restoreCmd = (s, dest, only) => ['node', `"${fileURLToPath(import.meta.url)}"`, 'restore', `"${dest}"`, ...(given ? ['--repo', `"${given}"`] : []), '--at', `"${atOf(s)}"`, ...(ownerOf(s) ? ['--from', ownerOf(s).slice(3)] : []), ...only.map(p => `"${path.resolve(p)}"`)].join(' ');
// 有这些路径（文件或目录）的快照，新的在前：[{ id, time, path }]；只要 before 以前的
function holding(p, { dirOnly = false, before = Infinity, list }) {
  const want = inRepo(path.resolve(p)), by = new Map(list.map(s => [s.id, s]));
  return JSON.parse(r(['find', '--json', resticLiteral(want)]).stdout || '[]').filter(g => (g.matches || []).some(m => (!dirOnly || m.type === 'dir') && inRepo(m.path) === want))
    .map(g => by.get(g.snapshot)).filter(s => s && +new Date(s.time) <= before).sort((a, b) => +new Date(b.time) - +new Date(a.time)).map(s => ({ id: s.id, time: s.time, path: want, snap: s }));
}

// 一张快照里抹过密钥的 Agent 设置：{ files, read(拷贝名) }；老快照没有清单，就是空的
const inside = (dir, p) => p === dir || p.startsWith(`${dir}/`);
function cleanedIn(id) {
  const mine = inRepo(path.join(dataDir, AGENT_CONFIG, 'manifest.json'));
  const hit = JSON.parse(r(['find', '--json', '--snapshot', id, 'manifest.json']).stdout || '[]').flatMap(g => g.matches || []).map(m => ({ ...m, at: inRepo(m.path) })).filter(m => m.at.endsWith(`/.catbox/${AGENT_CONFIG}/manifest.json`) || m.at === mine)
    .sort((a, b) => (b.at === mine) - (a.at === mine) || a.at.length - b.at.length)[0];   // 这一套自己的先；换了电脑路径不同的，取最外层那份（对话里可能夹着别处拷来的）
  if (!hit) return { files: [], read: () => '' };
  const dump = p => r(['dump', id, p]).stdout, file = inRepo(hit.path);
  return { files: readManifest(dump(file)), read: name => dump(path.posix.join(path.posix.dirname(file), name)) };
}

// 恢复演练抽哪段对话：这张快照里猫窝以外的（归档里的不算），先挑有聊天记录的，每月换一段；没有回空
function drillChat(id) {
  const top = inRepo(chatsDir), found = JSON.parse(r(['find', '--json', '--snapshot', id, 'chat.json', 'talk.jsonl']).stdout || '[]').flatMap(g => g.matches || []).map(m => inRepo(m.path)).filter(p => inside(top, p));
  const dirs = [...new Set(found.filter(p => p.endsWith('/.catbox/chat.json')).map(p => p.slice(0, -'/.catbox/chat.json'.length)))].filter(d => d !== top && d !== `${top}/猫窝` && !`${d.slice(top.length)}/`.includes('/.catbox/')).sort();
  const talked = dirs.filter(d => found.some(p => p.startsWith(`${d}/.catbox/history/`))), from = talked.length ? talked : dirs, now = new Date();
  return from[(now.getFullYear() * 12 + now.getMonth()) % from.length] || '';
}

async function runCommand() {
  if (!['backup', 'prune', 'stats'].includes(op)) needFolder();   // 这几样由 ensureRepo 看
  if (op === 'backup') {
    ensureRepo();
    unlockStale();
    const warnings = [];
    await keepCopies({ onWarn: w => warnings.push(w), say: T, chatsDir, templatesDir: process.env.CATBOX_TEMPLATES || path.join(root, 'templates'), root, dataDir });
    // Agent 设置里写着密钥的：原件不进快照，备抹掉密钥的那份拷贝
    const extra = [process.env.CATBOX_TEMPLATES, process.env.CATBOX_SKILLS].filter(Boolean);
    const { exclude } = cleanCopies({ files: agentConfigs({ root, home: userHome, dataDir, tops: [root, chatsDir, ...extra, ...externalRootDirs(root, dataDir, existsSync, chatsDir)] }), dir: dataDir, hidden: hiddenDirs({ root, chatsDir, dataDir, runDir: home }), onWarn: w => warnings.push(w), say: T });
    const paths = snapshotPaths({ root, home: userHome, chatsDir, dataDir, runDir: home, extra }).filter(p => !exclude.includes(p));
    const p = r(['backup', '--host', 'catbox', '--tag', 'catbox', '--tag', ownerTag(), ...excludeArgs(root, [chatsDir, ...paths]), ...exclude.flatMap(f => ['--exclude', resticLiteral(f)]), ...paths], { json: true, ok: [0, 3] });
    const s = lines(p.stdout).find(x => x.message_type === 'summary') || {};
    // 退出码 3：快照拍成了，有文件没读到（没权限、被占着）。扫到一半正好删掉的不算
    if (p.status === 3) {
      if (!s.snapshot_id) r(['backup'], { again: p });
      for (const x of lines(p.stderr)) if (x.message_type === 'error' && !/no such file|cannot find the (file|path)/i.test(x.error?.message || '')) warnings.push(`${x.item || ''}${T('：', ': ')}${String(x.error?.message || T('没读到', 'could not be read')).slice(0, 160)}`);
    }
    // 同样的问题 12 小时内只用 ⚠️ 提醒一次（定时任务照第一行的 ⚠️ 发通知）
    const last = lastRun('backup'), same = last.warnings?.join('\n') === warnings.join('\n') && Date.now() - +new Date(last.warnedAt) < 12 * 3600e3;
    const made = { id: String(s.snapshot_id || '').slice(0, 8), files: s.total_files_processed ?? '?', added: s.files_new ?? 0, changed: s.files_changed ?? 0, up: mb(s.data_added_packed ?? s.data_added), missed: warnings.length };
    const summary = `${warnings.length && !same ? '⚠️ ' : ''}${T(`拍了快照 ${made.id}：${made.files} 个文件，新的 ${made.added}、改了 ${made.changed}，上传 ${made.up}${made.missed ? `；有 ${made.missed} 项没备好，别的都备了` : ''}`,
      `Snapshot ${made.id}: ${made.files} files, ${made.added} new, ${made.changed} changed, ${made.up} uploaded${made.missed ? `; ${made.missed} not backed up, everything else is` : ''}`)}`;
    record('backup', { ok: true, summary, id: s.snapshot_id || '', ...(warnings.length ? { warnings, warnedAt: same ? last.warnedAt : new Date().toISOString() } : {}) });
    console.log([summary, ...warnings].join('\n'));
    writeStats({ optional: true });
  } else if (op === 'prune') {
    if (!rest.includes('--dry-run')) ensureRepo();   // 只说不动的不替人建仓库
    // 按电脑分组：每一组各自照保留规则留
    const rule = ['forget', '--group-by', 'host,tags', ...keepArgs()];
    if (rest.includes('--dry-run')) {
      for (const g of JSON.parse(r([...rule, '--dry-run'], { json: true }).stdout || '[]')) { const who = ownerName({ tags: g.tags }), keep = (g.keep || []).length, drop = (g.remove || []).length; console.log(T(`${who}：留 ${keep} 张，会删 ${drop} 张`, `${who}: keeps ${keep}, would delete ${drop}`)); }
      return;
    }
    unlockStale();
    rLocked([...rule, '--prune']);
    const stats = writeStats({ optional: true });
    const summary = stats ? T(`按保留规则清理完了，还剩 ${stats.repo.count} 张快照`, `Cleaned up by the retention rules; snapshots left: ${stats.repo.count}`) : T('按保留规则清理完了', 'Cleaned up by the retention rules');
    record('prune', { ok: true, summary });
    console.log(summary);
  } else if (op === 'drill') {
    // 抽查二十分之一的数据块（每次换一批），再从最新一张里恢复猫窝的个人数据和一段别的对话（chat.json 和聊天记录，每月换一段），和快照里记的文件数、大小对一遍
    unlockStale();
    rLocked(['check', '--read-data-subset', `${drillPart()}/20`]);
    const all = snapshots(), mine = all.filter(s => ownerOf(s) && ownerOf(s) === savedOwner());   // 几台电脑备在一起时，演练这台自己的
    const last = pickSnapshot(mine.length ? mine : all);
    if (!last) fail(T('恢复演练：仓库里还没有快照', 'Restore drill: the repository has no snapshots yet'));
    const ownData = path.join(chatsDir, '猫窝', '.catbox'), want = [ownData, root].find(p => last.paths.some(x => inRepo(p).startsWith(inRepo(x))) && existsSync(p)) || last.paths[0];
    // 快照里 dir 下的文件（only：只要这几样）恢复到临时目录核对，回 { n, size }
    const verify = (dir, only = []) => {
      const ours = p => p === dir || (only.length ? only.some(x => inside(`${dir}/${x}`, p)) : inside(dir, p));
      const listed = lines(r(['ls', '--long', '--recursive', last.id, dir], { json: true }).stdout).filter(x => x.type === 'file' && ours(inRepo(x.path)));
      if (!listed.length) fail(T(`恢复演练：快照里找不到 ${dir} 下的文件`, `Restore drill: the snapshot has no files under ${dir}`));   // 不在下面的 try 里：直接 throw 会带堆栈退出、也不记进 snapshot-status.json
      const tmp = mkdtempSync(path.join(tmpdir(), 'catbox-drill-'));
      try {
        restoreFrom([`${last.id}:${dir}`, '--target', tmp, ...only.flatMap(x => ['--include', `/${x}`])]);
        let n = 0, size = 0;
        const walk = d => { for (const e of readdirSync(d, { withFileTypes: true })) { const f = path.join(d, e.name); if (e.isDirectory()) walk(f); else if (e.isFile()) { n++; size += statSync(f).size; } } };
        walk(tmp);
        const wantSize = listed.reduce((a, x) => a + (x.size || 0), 0);
        if (n !== listed.length || size !== wantSize) throw new Error(T(`恢复演练对不上：快照里 ${listed.length} 个文件 ${mb(wantSize)}，恢复出来 ${n} 个 ${mb(size)}`, `Restore drill mismatch: the snapshot has ${listed.length} files (${mb(wantSize)}), ${n} were restored (${mb(size)})`));
        return { n, size };
      } finally { rmSync(tmp, { recursive: true, force: true }); }
    };
    const own = verify(inRepo(want)), other = want === ownData ? drillChat(last.id) : '', chat = other ? verify(`${other}/.catbox`, ['chat.json', 'history']) : null;
    const when = last.time.slice(0, 16).replace('T', ' ');
    const summary = T(`恢复演练通过：抽查了一部分数据块，从 ${when} 那张恢复出 ${own.n} 个文件（${mb(own.size)}）${chat ? `，另抽一段对话恢复出 ${chat.n} 个文件（${mb(chat.size)}）` : ''}，和快照里记的一致`,
      `Restore drill passed: checked part of the data and restored ${own.n} files (${mb(own.size)}) from the ${when} snapshot${chat ? `, plus ${chat.n} files (${mb(chat.size)}) of one other chat` : ''}, all matching its records`);
    record('drill', { ok: true, summary });
    console.log(summary);
  } else if (op === 'list') {
    for (const s of snapshots()) console.log(`${s.short_id}  ${new Date(s.time).toLocaleString(LOCALE, { hour12: false })}  ${s.summary?.total_files_processed != null ? T(`${s.summary.total_files_processed} 个文件`, `${s.summary.total_files_processed} files`) : T(`${s.paths.length} 个路径`, `${s.paths.length} paths`)}  ${ownerName(s)}`);
  } else if (op === 'restore') {
    const atI = rest.indexOf('--at'), at = atI >= 0 ? rest[atI + 1] || '' : null;
    const args = rest.filter((_, i) => i !== atI && i !== atI + 1 || atI < 0).filter(x => x !== '--latest');
    const fromI = args.indexOf('--from'), from = fromI >= 0 ? String(args.splice(fromI, 2)[1] || '').replace(/^(?:on-)?/, 'on-') : '';
    const [target, ...only] = args;
    if (!target) fail(T('用法：snapshot.mjs restore <目标目录> [--at "YYYY-MM-DD HH:mm"] [路径…]', 'Usage: snapshot.mjs restore <target folder> [--at "YYYY-MM-DD HH:mm"] [paths…]'));
    const dest = path.resolve(target);
    if (existsSync(dest) && !statSync(dest).isDirectory()) fail(T(`目标路径不是目录：${dest}`, `The target is not a folder: ${dest}`));
    const until = at === null ? null : parseAt(at);
    if (at !== null && !until) fail(T(`时间「${at}」认不出来，写成 "YYYY-MM-DD HH:mm" 或 "YYYY-MM-DD"（只写日期算到那天结束）`, `Cannot read the time "${at}". Write "YYYY-MM-DD HH:mm" or "YYYY-MM-DD" (a date alone means the end of that day)`));
    const every = snapshots(), all = from ? every.filter(s => ownerOf(s) === from) : every;
    if (from && !all.length) fail(T(`没有哪张快照是 ${from.slice(3)} 拍的，记号看 snapshot.mjs list`, `No snapshot was taken by ${from.slice(3)}. See the marks with snapshot.mjs list`));
    const s = pickSnapshot(all, until);
    // 没指明要哪张、最新一张又比以前的少：多半是新电脑刚拍的空壳，停下让人挑
    if (s && at === null && !rest.includes('--latest')) {
      const near = rivals(all, s), counts = near.length ? chatCounts([s, ...near]) : null;
      const byChats = counts && moreChats(all, s, counts), fuller = byChats || fullerThan(all, s);
      if (fuller) {
        const row = x => `  ${new Date(x.time).toLocaleString(LOCALE, { hour12: false })}  ${counts?.has(x.id) ? T(`${counts.get(x.id)} 段对话  `, `${counts.get(x.id)} chats  `) : ''}${x.summary?.total_files_processed ?? '?'} ${T('个文件', 'files')}  ${ownerName(x)}`;
        fail(T(`最新一张比以前${byChats ? '的对话少' : '少了一大半'}，多半是新装的电脑刚拍的，先没恢复：\n${row(s)}（最新）\n${row(fuller)}（在它之前、比较全的）\n要比较全的那张，跑：\n  ${restoreCmd(fuller, dest, only)}\n就要最新这张：加 --latest。全部快照看 snapshot.mjs list`,
          `The latest snapshot has ${byChats ? 'fewer chats' : 'less than half the files'} than before, probably because a newly set up computer took it. Nothing was restored yet:\n${row(s)} (latest)\n${row(fuller)} (earlier, more complete)\nTo use the more complete one, run:\n  ${restoreCmd(fuller, dest, only)}\nTo use the latest one anyway, add --latest. See all snapshots with snapshot.mjs list`), 3);
      }
    }
    if (!s) fail(at !== null ? T(`${at} 以前没有快照`, `No snapshot before ${at}`) : T('仓库里还没有快照', 'The repository has no snapshots yet'));
    const cleaned = cleanedIn(s.id), wants = only.map(p => inRepo(path.resolve(p)));
    const has = p => lines(r(['ls', s.id, p], { json: true }).stdout).some(x => x.struct_type === 'node' || x.type);
    for (const [i, p] of only.entries()) if (!has(wants[i]) && !cleaned.files.some(x => inside(wants[i], inRepo(x.from)))) {
      const had = holding(p, { list: all })[0];
      const at = had && new Date(had.time).toLocaleString(LOCALE, { hour12: false });
      fail(had ? T(`这张快照里没有 ${path.resolve(p)}，什么都没恢复。最近一张有它的是 ${at}（${ownerName(had.snap)}），跑：\n  ${restoreCmd(had.snap, dest, only)}`, `This snapshot does not contain ${path.resolve(p)}; nothing was restored. The latest one that does is from ${at} (${ownerName(had.snap)}). Run:\n  ${restoreCmd(had.snap, dest, only)}`)
        : T(`这张快照里没有 ${path.resolve(p)}，什么都没恢复。别的快照里也没有：换了电脑的写它在旧电脑上的路径，用 snapshot.mjs find <文件名> 查`, `This snapshot does not contain ${path.resolve(p)}; nothing was restored. No other snapshot has it either: if you changed computers, give its path on the old computer (look it up with snapshot.mjs find <file name>)`));
    }
    // 先试一下写不写得进：不然每一处都报没恢复全，看不出是这边的毛病
    try { mkdirSync(dest, { recursive: true }); rmSync(mkdtempSync(path.join(dest, '.try-')), { recursive: true, force: true }); }
    catch (e) {
      const full = e.code === 'ENOSPC';
      fail(T(`要恢复到的文件夹写不进去（${dest}）：什么都没恢复。${full ? '磁盘满了，腾出空间再来' : '换一个写得进的文件夹，或改好它的权限'}`, `The target folder is not writable (${dest}): nothing was restored. ${full ? 'The disk is full. Free some space and try again' : 'Choose a writable folder or fix its permissions'}`));
    }
    const broken = [], tops = only.length ? only.map(x => path.resolve(x)).filter(x => has(inRepo(x))) : s.paths;
    // 一处一处从它的上级目录里取：整张恢复会连 C:\Users 这种系统目录的权限一起还原，还原不了就算失败
    for (const p of tops) {
      const { dir, base } = path.posix.parse(inRepo(p));
      // 一处坏了不耽误别处：restic 自己会跳过读不出的文件接着恢复，这里记下来，最后一起说
      try { restoreFrom([`${s.id}:${dir}`, '--target', path.join(dest, dir), '--include', resticLiteral(`/${base}`)]); }
      catch (e) { broken.push(`${p}${T('：', ': ')}${e.message}`); }
    }
    const back = restoreConfigs(cleaned.files, { read: cleaned.read, at: from => (!wants.length || wants.some(w => inside(w, inRepo(from))) ? path.join(dest, inRepo(from)) : '') });
    for (const p of restoreKeeps(dest)) console.log(T(`拷回 ${p}`, `Copied back ${p}`));
    const refill = refillText(back);
    if (refill) writeFileSync(path.join(dest, REFILL_FILE), `${T('备份里不带密钥，这几处要重新填（现在写着 REMOVED-FROM-BACKUP）：', 'Backups do not contain keys. Fill these in again (they now say REMOVED-FROM-BACKUP):')}\n${refill}\n`);
    const none = broken.length && !tops.some(p => existsSync(path.join(dest, inRepo(p)))) && !back.length;   // 一处都没恢复出来的不说「恢复了一部分」
    if (none) fail(`${T('什么都没恢复：', 'Nothing was restored:')}\n${broken.join('\n')}`);
    const taken = new Date(s.time).toLocaleString(LOCALE, { hour12: false }), refillFile = path.join(dest, REFILL_FILE);
    console.log(T(`${broken.length ? '恢复了一部分' : '恢复好了'}：${taken} 那张（${s.short_id}，${ownerName(s)}）→ ${dest}（里面按原来的绝对路径摆）`, `${broken.length ? 'Partly restored' : 'Restored'}: the ${taken} snapshot (${s.short_id}, ${ownerName(s)}) → ${dest} (laid out by the original absolute paths)`));
    if (refill) console.log(`${T(`备份里不带密钥，这几处要重新填（现在写着 REMOVED-FROM-BACKUP，清单也存在 ${refillFile}）：`, `Backups do not contain keys. Fill these in again (they now say REMOVED-FROM-BACKUP; the list is also in ${refillFile}):`)}\n${refill}`);
    if (broken.length) fail(`${T(`有 ${broken.length} 处没恢复全，别的都恢复了：`, `Not fully restored: ${broken.length}. Everything else was:`)}\n${broken.join('\n')}${broken.some(x => x.includes(BAD_DATA)) ? T('\n缺的文件可以加 --at 从更早的一张里取', '\nAdd --at to take the missing files from an earlier snapshot') : ''}`);
  } else if (op === 'stats') {
    ensureRepo();
    const st = writeStats();
    console.log(T(`仓库 ${mb(st.repo.size)}（原始 ${mb(st.repo.raw)}），${st.repo.count} 张快照`, `Repository ${mb(st.repo.size)} (${mb(st.repo.raw)} uncompressed), snapshots: ${st.repo.count}`));
  } else if (op === 'pull') {
    // 候选路径按顺序试：快照里出现过它（是个目录）的最近一张，把它的内容恢复成目标目录；先恢复到旁边的临时目录，齐了再换名，半路断了不留半截
    const flagAt = rest.indexOf('--original-before');
    const [target, ...cands] = flagAt < 0 ? rest : rest.slice(0, flagAt);
    const original = flagAt < 0 ? '' : rest[flagAt + 2];
    const originalBefore = flagAt < 0 ? 0 : Number(rest[flagAt + 1]);
    if (!target || (!cands.length && !original)) fail(T('用法：snapshot.mjs pull <目标目录> <候选路径…>', 'Usage: snapshot.mjs pull <target folder> <candidate paths…>'));
    const dest = path.resolve(target);
    if (existsSync(dest)) fail(T(`目标目录已经有了：${dest}`, `The target folder already exists: ${dest}`));
    const list = snapshots();
    let hit = null;
    for (const [c, before] of [...cands.filter(Boolean).map(p => [p, Infinity]), ...(original && Number.isFinite(originalBefore) ? [[original, originalBefore]] : [])]) {
      hit = holding(c, { dirOnly: true, before, list })[0] || null;
      if (hit) break;
    }
    if (!hit) fail(T('所有快照里都找不到这段对话的目录', 'This chat’s folder isn’t in any snapshot'));
    const tmp = `${dest}.pulling-${process.pid}`;
    let refill = '';
    rmSync(tmp, { recursive: true, force: true });
    try {
      restoreFrom([`${hit.id}:${hit.path}`, '--target', tmp]);
      const cleaned = cleanedIn(hit.id);
      const back = restoreConfigs(cleaned.files, { read: cleaned.read, at: from => (inside(hit.path, inRepo(from)) ? path.join(tmp, path.posix.relative(hit.path, inRepo(from))) : '') });
      refill = refillText(back.map(x => ({ ...x, to: path.join(dest, path.relative(tmp, x.to)) })));
      restoreKeeps(tmp);
      const { renameRetrySync } = await import('../lib/portable.mjs');
      mkdirSync(path.dirname(dest), { recursive: true });
      renameRetrySync(tmp, dest);
    } finally { rmSync(tmp, { recursive: true, force: true }); }
    console.log(JSON.stringify({ ok: true, at: hit.time, from: hit.path, to: dest, ...(refill ? { refill } : {}) }));
  } else if (op === 'has') {
    // 归档里的位置任何一张有都算；原来的位置只认归档以前拍的，编号对得上才算（那里以前可能是另一段同名的对话）
    const opt = (name, n) => { const i = rest.indexOf(name); return i < 0 ? [] : rest.splice(i, n + 1).slice(1); };
    const [uid = ''] = opt('--uid', 1), [before, original] = opt('--original-before', 2), list = snapshots();
    if (!rest.length) fail(T('用法：snapshot.mjs has [--uid <编号>] [--original-before <毫秒> <原来的位置>] <候选路径…>', 'Usage: snapshot.mjs has [--uid <id>] [--original-before <ms> <original location>] <candidate paths…>'));
    const uidIn = h => { try { return JSON.parse(r(['dump', h.id, `${h.path}/.catbox/chat.json`]).stdout).uid || ''; } catch { return ''; } };
    let hit = null, whole = true;
    for (const c of rest) if ((hit = holding(c, { dirOnly: true, list })[0])) break;
    if (!hit) whole = false;
    if (!hit && original && Number.isFinite(Number(before))) hit = holding(original, { dirOnly: true, before: Number(before), list }).slice(0, 1).find(h => { const was = uidIn(h); return !uid || !was || was === uid; });
    console.log(JSON.stringify({ ok: true, at: hit ? hit.time : null, whole }));
  } else if (op === 'find') {
    // 历史快照里有没有这类文件：snapshot.mjs find <文件名模式>…（restic 的通配，如 '*.key' 'drive-token.json'）
    if (!rest.length) fail(T('用法：snapshot.mjs find <文件名模式>…', 'Usage: snapshot.mjs find <file name patterns>…'));
    const hits = new Map();
    for (const g of JSON.parse(r(['find', '--json', ...rest]).stdout || '[]')) for (const m of g.matches || []) hits.set(m.path, (hits.get(m.path) || 0) + 1);
    for (const [p, n] of [...hits].sort()) console.log(`${p}\t${T(`在 ${n} 张快照里`, `snapshots: ${n}`)}`);
    console.log(T(`共 ${hits.size} 个路径`, `Paths: ${hits.size}`));
  } else if (op === 'scrub') {
    // 从所有快照里剔掉一类文件（钥匙这类本不该备的）：snapshot.mjs scrub <排除模式>…，改写后删掉旧快照并清理，删了就找不回
    if (!rest.length) fail(T('用法：snapshot.mjs scrub <排除模式>…', 'Usage: snapshot.mjs scrub <exclude patterns>…'));
    unlockStale();
    rLocked(['rewrite', '--forget', ...rest.flatMap(p => ['--exclude', p])]);
    r(['prune']);
    const left = snapshots().length, summary = T(`从所有快照里剔掉了：${rest.join('、')}；还剩 ${left} 张快照`, `Removed from all snapshots: ${rest.join(', ')}; snapshots left: ${left}`);
    record('scrub', { ok: true, summary });
    console.log(summary);
  } else fail(UNKNOWN);
}

try { await runCommand(); }
catch (e) { fail(e.message || String(e)); }
