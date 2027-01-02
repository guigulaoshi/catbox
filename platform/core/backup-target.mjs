// 备份存到哪：用户在「设置 › 连接 › 备份与仓库」选一种，至少得有一种。
//   drive        Google Drive（平台的 Google 授权）CatBox/snapshots/，每小时快照
//   folder       本机或外置盘上的一个文件夹（选云盘的同步文件夹、NAS 挂载的目录也行），快照仓库建在它下面的 catbox-snapshots/
//   timemachine  用户自己有整机备份（Time Machine 等），平台不拍快照、不核实
//   none         还没选：设置里标红
// 选择记在个人数据目录的 backup.json（随快照走）；没有这个文件时：Drive 授权了就算 drive，不然算 none。
// 选 drive / folder 时在猫窝挂上快照的三条定时（拍、清理、演练），选别的就把这三条关掉。
import { existsSync, realpathSync, statSync } from 'node:fs';
import { access, constants } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { readJson, writeJson } from '../lib/agent/jsonfile.mjs';
import { strayNetPath } from '../lib/portable.mjs';

export const KINDS = ['drive', 'folder', 'timemachine', 'none'];
export const DRIVE_REPO = 'rclone:cbdrive:CatBox/snapshots';
export const FOLDER_SUB = 'catbox-snapshots';
export const SNAPSHOT_TASKS = [
  { id: 'hourly-snapshot', name: '每小时快照', when: '7 * * * *', op: 'backup' },
  { id: 'daily-snapshot-prune', name: '快照按保留规则清理', when: '30 4 * * *', op: 'prune' },
  { id: 'monthly-restore-drill', name: '每月恢复演练', when: 'monthly', op: 'drill' },
];

export const targetFile = dataDir => path.join(dataDir, 'backup.json');

// 记下的选择；没选过回 null
export async function readTarget(dataDir) {
  const j = await readJson(targetFile(dataDir), null);
  return j && KINDS.includes(j.kind) ? { kind: j.kind, ...(j.kind === 'folder' ? { folder: String(j.folder || '') } : {}) } : null;
}

// 快照仓库地址：drive / folder 有，别的没有
export const repoOf = t => (t?.kind === 'drive' ? DRIVE_REPO : t?.kind === 'folder' && t.folder ? path.join(t.folder, FOLDER_SUB) : '');

// 老记录没有仓库字段，只能归给记录当时已选中的目标。
export function belongsToBackupRepo(entry, repository, selectedAt = 0) {
  return !!(entry && repository && (entry.repository === undefined ? Date.parse(entry.at) >= selectedAt : entry.repository === repository));
}

// 文件夹选得对不对：绝对路径、在、能写、不在 CatBox 里面（不然快照把自己也备进去）
// 「~/备份」这种写法换成用户主目录下的
// ~/ 开头的换成用户主目录下的；斜杠按这台系统的写法规整（Windows 上不出现 C:\\Users\\x/备份 这种混着的）
export const expandHome = f => { const v = String(f || '').trim(); return /^~(?=[\\/]|$)/.test(v) ? path.join(homedir(), v.slice(1)) : v; };

export async function checkFolder(folder, root) {
  const f = expandHome(folder);
  if (!f || !path.isAbsolute(f)) return '要写完整的文件夹路径';
  if (strayNetPath(f)) return '不能选网络路径';
  let st; try { st = statSync(f); } catch { return '这个文件夹不存在'; }
  if (!st.isDirectory()) return '这不是文件夹';
  if (await access(f, constants.W_OK).then(() => false, () => true)) return '这个文件夹写不进去';
  const norm = p => { try { return realpathSync.native(p); } catch { return path.resolve(p); } };
  const target = norm(f);
  const roots = (Array.isArray(root) ? root : [root]).filter(Boolean);
  for (const r of roots) {
    const rel = path.relative(norm(r), target);
    if (!rel || (!rel.startsWith('..') && !path.isAbsolute(rel))) return '不能选 CatBox 里面的文件夹';
  }
  return '';
}

// 现在的状态（给设置页）：kind、配好没有、说明
export async function targetStatus({ dataDir, driveAuthorized }) {
  const saved = await readTarget(dataDir);
  const t = saved || { kind: driveAuthorized ? 'drive' : 'none' };
  const configured = t.kind === 'drive' ? !!driveAuthorized : t.kind === 'folder' ? !!t.folder && existsSync(t.folder) : t.kind === 'timemachine';
  return { ...t, configured, repo: repoOf(t) };
}

// 上一次备份到底怎么样：snapshot-status.json 只有脚本自己跑到底才写，定时没跑起来、半路被收掉的要看定时那边的记录（task 是「每小时快照」那条）；
// 都没报错、可两天没拍成一张的，也不算好。last 是脚本写的，since 是选定这个地方的时间。回 { ok, at, error } 或 null（刚选，还没到点）
const STALE_MS = 48 * 3600e3;
export function backupHealth({ last = null, task = null, since = 0, now = Date.now() }) {
  const at = last ? +new Date(last.at) || 0 : 0, run = task?.last;
  if (run && run.ok === false && run.at > Math.max(at, since)) return { ...(last || {}), ok: false, at: new Date(run.at).toISOString(), error: run.cut ? '上次快照拍到一半被打断了（猫窝重启或退出），下次到点会再拍' : run.summary || '快照这次没跑起来，去「系统 › 任务」看这条定时的运行记录' };
  const from = Math.max(at, since);
  if ((!last || last.ok) && from && now - from > STALE_MS) return { ...(last || {}), ok: false, stale: true, at: last?.at || '', error: at ? `${Math.floor((now - at) / 864e5)} 天没拍成快照了` : '选好以后一张快照都没拍成' };
  return last;
}

// 给页面看的：last 上一次怎么样（backupHealth）；made 在这台电脑上往现在这个地方拍成过没有，没拍成过的不亮绿；running 正在拍，或在等工具装好
// runs：snapshot-status.json；task：「每小时快照」那条定时；shot：core/backup-shot.mjs 的 state()
export function backupView({ target, runs = {}, selectedAt = 0, task = null, shot = null, now = Date.now() }) {
  const repo = repoOf(target);
  if (!repo) return { last: null, made: false, running: false };
  const mine = e => (belongsToBackupRepo(e, repo, selectedAt) ? e : null), was = runs?.made?.[repo];
  let last = mine(runs?.backup) || (was?.at ? { ok: true, at: was.at, id: was.id, repository: repo } : null);
  const made = !!(last?.ok || was?.at || mine(runs?.prune)?.ok || mine(runs?.drill)?.ok);   // 老版本没留 made：清理、演练成过的也说明拍成过
  if (shot?.failed && shot.failed.at > (Date.parse(last?.at) || 0)) last = { ...(last || {}), ok: false, at: new Date(shot.failed.at).toISOString(), error: shot.failed.error };
  return { last: backupHealth({ last, task, since: selectedAt, now }), made, running: !!(task?.running || shot?.busy) };
}

// 选一种：写 backup.json，挂上或关掉猫窝的快照定时
// schedules：core/schedules.mjs；catboxDir：猫窝的目录；platformDir：平台程序目录
export async function applyTarget({ dataDir, root, extraRoots = [], schedules, catboxDir, platformDir, kind, folder = '' }) {
  if (!KINDS.includes(kind)) throw new Error('不认得这种备份');
  const t = { kind };
  if (kind === 'folder') {
    const why = await checkFolder(folder, [root, dataDir, catboxDir, ...extraRoots]);
    if (why) throw new Error(why);
    t.folder = path.resolve(expandHome(folder));
  }
  await writeJson(targetFile(dataDir), t, { pretty: true, mode: 0o644 });
  const on = kind === 'drive' || kind === 'folder';
  // 命令写相对猫窝目录的路径（整个 CatBox 挪走也能用）；跑的时候在真实目录里，经过软链的先解开再算，不然 ../ 会数错
  const real = p => { try { return realpathSync.native(p); } catch { return path.resolve(p); } }, base = real(catboxDir);
  const script = path.relative(base, real(path.join(platformDir, 'bin', 'snapshot.mjs'))).split(path.sep).join('/');
  // 以前写下的命令指着的脚本找不到：换成对的；用户自己改成别的命令的不动
  const lost = cmd => { const m = /^node\s+"?([^"]*snapshot\.mjs)"?\s/.exec(cmd || ''); return !!m && !existsSync(path.resolve(base, m[1])); };
  const have = await schedules.list('catbox').catch(() => []);
  for (const s of SNAPSHOT_TASKS) {
    const had = have.find(x => x.owner === 'catbox' && x.id === s.id);
    if (!on && !had) continue;
    await schedules.save('catbox', { id: s.id, name: had?.name || s.name, when: had?.when || s.when, command: had?.command && !lost(had.command) ? had.command : `node "${script}" ${s.op}`, until: had?.until || '', off: !on });
  }
  return t;
}
