// 每小时快照（restic，增量去重）备什么、不备什么、留多久。
// 这是唯一的 Drive 备份，备的是不可再生的个人数据。默认整个 CatBox 根目录都备，只排除能再生的：
//   tools/（按 tool.json 重装）、runtime/（只属于这台机器：钥匙、登录态、配对设备、会话编号、日志、缓存）、工作树、依赖和缓存、
//   所有视频文件（按扩展名，成片也算）、各对话的 .local/（依赖、工具、模型、本机备份、构建产物；里面不可再生的由模板用 backup.keep 声明，见 keepCopies）、
//   目录里放了 .catbox-nobackup 的（比如原仓库就在 GitHub 上的旧版资料）。代码在 GitHub，快照里带着只是顺手。
// 另外带上三家 Agent 的设置和记忆（不带登录钥匙、不带会话记录：会话记录平台档案里有；设置里写着的密钥先抹掉，见 core/agent-config.mjs）。
import { closeSync, cpSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { lstat, readdir } from 'node:fs/promises';
import path from 'node:path';
import { IS_WIN, linkDirSync } from '../lib/os.mjs';
import { expandHome } from './backup-target.mjs';
import { localConfigs } from './agent-config.mjs';
import { AGENTS, BACKED_UP } from './personal.mjs';
import { HIDDEN_KIDS, HIDDEN_ROOTS } from './private-list.mjs';
import { claudeDir, claudeJson, codexDir } from '../lib/agent/dirs.mjs';

export const NO_BACKUP_MARK = '.catbox-nobackup';
export const VIDEO_EXTS = ['mp4', 'mov', 'm4v', 'mkv', 'webm', 'avi', 'mts', 'm2ts', 'mxf', 'braw', '3gp'];
// 用户目录下的 Agent 设置与记忆（相对 ~）；* 只在一层里展开
const MOVABLE = { '.claude': claudeDir, '.codex': codexDir };
export const AGENT_FILES = [
  '.claude.json', '.claude/commands', '.claude/dev-mods', '.claude/scheduled-tasks', '.claude/projects/*/memory',
  '.codex/config.toml', '.codex/AGENTS.md', '.codex/rules', '.codex/memories', '.codex/automations',
  '.gemini/settings.json', '.gemini/GEMINI.md', '.gemini/projects.json', '.gemini/trustedFolders.json',
];
// 留多久：两天内每小时一张，一个月内每天一张，三个月内每周一张，再往前每月一张永久保留
export const KEEP = { hourly: 48, daily: 30, weekly: 12, monthly: 'unlimited' };

const expand = (base, rel, exists = existsSync, list = readdirSync) => {
  const parts = rel.split('/'), star = parts.indexOf('*');
  if (star < 0) return exists(path.join(base, rel)) ? [path.join(base, rel)] : [];
  const head = path.join(base, ...parts.slice(0, star));
  let names = [];
  try { names = list(head); } catch { return []; }
  return names.flatMap(n => expand(head, [n, ...parts.slice(star + 1)].join('/'), exists, list));
};

// 挪过配置目录的（CLAUDE_CONFIG_DIR、CODEX_HOME）备挪过去的那一份
const agentFile = (home, rel, exists = existsSync, list = readdirSync) => {
  const [top, ...rest] = rel.split('/');
  return rel === '.claude.json' ? [claudeJson(home)].filter(f => exists(f))
    : MOVABLE[top] ? expand(MOVABLE[top](home), rest.join('/'), exists, list) : expand(home, rel, exists, list);
};
// 备之前要抹掉密钥的 Agent 设置（core/agent-config.mjs）：用户目录下的（记忆不算设置）、平台的 Agent 设置、tops 下面各对话和项目自己的
export function agentConfigs({ root, home, tops, dataDir }) {
  const absRoot = path.resolve(root), closed = ['tools', 'runtime'].map(n => path.join(absRoot, n));
  const local = localConfigs(tops, (dir, name) => closed.includes(dir) || name === '.git' || name === '.worktrees' || backupSkipsName(name) || isHiddenDir(dir));
  return [...AGENT_FILES.filter(rel => !/\/memor(?:y|ies)$/.test(rel)).flatMap(rel => agentFile(home, rel)), path.join(dataDir, AGENTS), ...local];
}

const readJson = f => { try { return JSON.parse(readFileSync(f, 'utf8').replace(/^\uFEFF/, '')); } catch { return null; } };
// 无痕/不备份目录判定：目录根有 .catbox-nobackup 标记，或 .catbox/chat.json 声明了 hidden: true（二者满足其一即不备份）
export const isHiddenDir = (dir, exists = existsSync) => {
  if (exists(path.join(dir, NO_BACKUP_MARK))) return true;
  const meta = path.join(dir, '.catbox', 'chat.json');
  return exists(meta) && readJson(meta)?.hidden === true;
};

const inside = (parent, child) => {
  const rel = path.relative(parent, child);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
};
// 左栏挂着的对话目录：从 roots.json 和对话总目录出发，顺着各级 catbox.json 的 children 一层层往下找（跟左栏一样最多 8 层，也防绕成环）。
// hidden 是无痕的（放了 .catbox-nobackup、chat.json 写了 hidden，或挂在无痕对话下面），normal 是其余的；同一目录两边都挂着的算无痕。
// 相对路径：roots.json 里的按根目录算，children 里的按上级目录算；~/ 按用户主目录算，和左栏（core/tree.mjs）一个算法
// runDir：运行目录，最上层的无痕对话记在它的 hidden-roots.json（不进快照，只用来认出哪些目录是无痕的）
function treeDirs({ root, dataDir, chatsDir, runDir = '', exists = existsSync }) {
  const absRoot = path.resolve(root), absChats = path.resolve(chatsDir), normal = new Set(), hidden = new Set();
  const at = (base, d) => (typeof d === 'string' && d ? path.resolve(base, expandHome(d)) : '');
  const list = v => (Array.isArray(v) ? v.filter(x => x && typeof x === 'object') : []);
  // scan：目录里面的对话也找一遍（已经在扫过的目录里的不重复扫）；inline：上级清单里直接写着的下级
  const visit = (dir, { depth = 0, off = false, scan = true, inline = [] } = {}) => {
    if (depth > 9) return;   // 左栏最深 8 层是从对话总目录下面那层数起的
    off ||= isHiddenDir(dir, exists);
    const to = off ? hidden : normal, seen = to.has(dir);
    to.add(dir);
    const own = seen ? [] : list(readJson(path.join(dir, 'catbox.json'))?.children);
    for (const c of [...list(inline), ...own]) {
      if (typeof c.id !== 'string' || !c.id) continue;
      const given = at(dir, c.dir);
      visit(given && given !== dir ? given : path.join(dir, c.id), { depth: depth + 1, off, inline: c.children });
    }
    if (!seen && scan && !off && (dir === absChats || !inside(absChats, dir))) for (const d of chatDirs(dir)) if (d !== dir) visit(d, { depth: depth + 1, scan: false });
  };
  visit(absChats);
  for (const x of list(readJson(path.join(dataDir, 'roots.json')))) { const d = at(absRoot, x.dir); if (d) visit(d); }
  // 目录这会儿不在（外置盘没插）看不出标记的，也按无痕算
  const secret = d => { if (d) visit(d, { off: !existsSync(path.join(d, '.catbox', 'chat.json')) }); };
  for (const d of new Set([runDir, path.join(absRoot, 'runtime'), dataDir].filter(Boolean).map(d => path.resolve(d)))) {
    for (const x of list(readJson(path.join(d, HIDDEN_ROOTS)))) secret(at(absRoot, x.dir));
    // 下级的无痕对话：目录按上级目录算
    for (const rec of list(Object.values(readJson(path.join(d, HIDDEN_KIDS)) || {}))) { const up = at(absRoot, rec.dir); if (up) for (const c of list(rec.children)) secret(at(up, c.dir) || at(up, c.id)); }
  }
  for (const d of unbackedDirs([...normal].filter(d => d === absChats || (!inside(absRoot, d) && !inside(absChats, d))), { skip: ['tools', 'runtime'].map(n => path.join(absRoot, n)) })) if (existsSync(path.join(d, '.catbox', 'chat.json'))) visit(d, { off: true });
  for (const d of hidden) normal.delete(d);
  return { normal: [...normal].filter(d => d !== absChats), hidden: [...hidden] };
}

// 无痕对话的目录（登记的写法和真实路径都算）：各家 Agent 设置里按目录记的条目要一起拿掉
export function hiddenDirs({ root, chatsDir = path.join(path.resolve(root), 'chats'), dataDir = path.join(path.resolve(chatsDir), '.catbox'), runDir = '' }) {
  return [...new Set([...treeDirs({ root, dataDir, chatsDir, runDir }).hidden, ...unbackedDirs([chatsDir])].flatMap(d => { try { return [d, realpathSync.native(d)]; } catch { return [d]; } }))];
}

// 目录落在 CatBox 根目录和对话总目录外面的对话（最上层的、挂在别的对话下面的都算）：跟着一起进快照、一起拷 backup.keep（已在里面的不重复）
export function externalRootDirs(root, dataDir = path.join(path.resolve(root), 'chats', '.catbox'), exists = existsSync, chatsDir = path.join(path.resolve(root), 'chats')) {
  const absRoot = path.resolve(root), absChats = path.resolve(chatsDir);
  const uniq = treeDirs({ root, dataDir, chatsDir, exists }).normal.filter(d => !inside(absRoot, d) && !inside(absChats, d) && exists(d)).sort((a, b) => a.length - b.length);
  const out = [];
  for (const d of uniq) if (!out.some(p => inside(p, d))) out.push(d);
  return out;
}

// Claude Code 按工作目录绝对路径编码项目目录名（非 ASCII 字母数字和连字符一律替换成 -）
export const claudeProjectSlug = dir => path.resolve(dir).replace(/[^a-zA-Z0-9-]/g, '-');

// 无痕对话（放了 .catbox-nobackup）对应的 Claude memory 目录：不和任何正常对话撞名的排除出云端快照，撞名的照旧备份以免漏备正常对话
export function excludedClaudeMemorySlugs({ root, chatsDir = path.join(path.resolve(root), 'chats'), dataDir = path.join(path.resolve(chatsDir), '.catbox'), runDir = '', exists = existsSync }) {
  const absRoot = path.resolve(root), absChats = path.resolve(chatsDir);
  const { normal, hidden } = treeDirs({ root, dataDir, chatsDir, runDir, exists });
  // 归档里的对话：记忆在归档前的位置那个名下，现在的位置和原来的位置（连里面的下级）都算正常对话
  const archived = [...new Set([path.join(absChats, '.catbox'), path.resolve(dataDir)])].flatMap(d => ['archived', 'trash'].map(n => path.join(d, n))).filter(d => exists(d)).flatMap(d => {
    const index = readJson(path.join(d, 'index.json'));
    const was = (Array.isArray(index) ? index : []).filter(e => typeof e?.from === 'string' && e.from && typeof e.tid === 'string').flatMap(e => {
      const now = path.join(d, e.tid, path.basename(String(e.trashed || '')));
      return [...new Set([e.from, e.was || e.from])].flatMap(from => [from, ...(e.trashed ? chatDirs(now).map(x => path.join(from, path.relative(now, x))) : [])]);
    });
    return [...chatDirs(d), ...was];
  });
  const extNormal = externalRootDirs(root, dataDir, exists, chatsDir).flatMap(d => chatDirs(d));
  // Claude 按进到目录后的真实路径起名：对话总目录或登记的路径里有软链时，两种写法都得算上
  const slugs = d => { let real = d; try { real = realpathSync.native(d); } catch { /* 目录不在 */ } return [claudeProjectSlug(d), claudeProjectSlug(real)]; };
  const normalSlugs = new Set([absRoot, ...normal, ...archived, ...extNormal].flatMap(slugs));
  const out = new Set();
  for (const d of hidden) for (const slug of slugs(d)) if (!normalSlugs.has(slug)) out.add(slug);
  return out;
}

// 要备的路径（绝对路径）：根目录 + 根外对话目录 + 用户目录下在的 Agent 文件。
// 自包含发行版的根目录是应用包，对话总目录和个人数据都在外面：对话总目录整个加上，个人数据目录里有钥匙，只加认得的几样
// extra：模板、技能放在根目录外面时（自包含桌面版）的那两个目录：用户自己加的在里面，自带的只是链接，不占地方
export function snapshotPaths({ root, home, extra = [], chatsDir = path.join(path.resolve(root), 'chats'), dataDir = path.join(path.resolve(chatsDir), '.catbox'), runDir = '', exists = existsSync, list = readdirSync }) {
  const absRoot = path.resolve(root), absChats = path.resolve(chatsDir), absData = path.resolve(dataDir);
  const chats = !inside(absRoot, absChats) && exists(absChats) ? [absChats] : [];
  const personal = inside(absRoot, absData) || inside(absChats, absData) ? [] : BACKED_UP.map(f => path.join(absData, f)).filter(f => exists(f));
  const more = extra.filter(Boolean).map(d => path.resolve(d)).filter(d => !inside(absRoot, d) && !inside(absChats, d) && exists(d));
  const skipClaude = excludedClaudeMemorySlugs({ root, chatsDir, dataDir, runDir, exists });
  const agentFiles = AGENT_FILES.flatMap(rel => {
    const found = agentFile(home, rel, exists, list);
    if (rel !== '.claude/projects/*/memory' || !skipClaude.size) return found;
    return found.filter(p => !skipClaude.has(path.basename(path.dirname(p))));
  });
  return [absRoot, ...chats, ...more, ...externalRootDirs(root, dataDir, exists, chatsDir), ...personal, ...agentFiles];
}

// 快照按名字排除的（依赖、缓存、日志、临时文件、视频原片）；对话目录起名时要躲开，不然整段对话都不备份
const SKIP_NAMES = ['node_modules', 'venv', '.venv', 'site-packages', '__pycache__', '.cache', '.local', '.DS_Store', '*.log', '*.tmp'];
export const backupSkipsName = name => {
  const n = String(name || '');
  return SKIP_NAMES.some(p => (p.startsWith('*.') ? n.endsWith(p.slice(1)) : n === p)) || VIDEO_EXTS.some(e => n.toLowerCase().endsWith(`.${e}`));
};

// restic 的 find、--include、--exclude 都把路径当通配模式：字面路径里的通配符包成 [x]。
// Windows 上反斜杠是分隔符、不能当转义用；别的系统上名字里的反斜杠要转义
export const resticLiteral = (p, win = IS_WIN) => (win ? String(p) : String(p).replace(/\\/g, '\\\\')).replace(/[[*?]/g, '[$&]');

// 交给 restic backup 的排除参数（含 extraTops 与 root 下所有无痕/不备份目录，确保缺少 .catbox-nobackup 时也完整排除）
export function excludeArgs(root, extraTops = []) {
  root = path.resolve(root);
  const tops = [...new Set([...extraTops.filter(Boolean).map(d => path.resolve(d)), root])];
  const skip = ['tools', 'runtime', '.worktrees'].map(d => path.join(root, d));
  return [
    ...skip.flatMap(d => ['--exclude', resticLiteral(d)]),
    ...SKIP_NAMES.flatMap(p => ['--exclude', p]),
    ...VIDEO_EXTS.flatMap(e => ['--iexclude', `*.${e}`]),
    '--exclude-if-present', NO_BACKUP_MARK, '--exclude-caches',
    ...unbackedDirs(tops, { skip }).flatMap(d => ['--exclude', resticLiteral(d)]),
  ];
}

// 放了不备份记号或 chat.json 标了 hidden 的目录（无痕对话、旧版资料）：--exclude-if-present 只挡里面的东西，目录名还会进快照，且缺少 .catbox-nobackup 时挡不住，所以把它们整个排除
// skip：本来就整个排除的位置，不用进去找；别处叫 tools、runtime 的可能就是一段对话
export function unbackedDirs(tops, { depth = 24, skip = [] } = {}) {
  const out = new Set(), seen = new Set();
  const walk = (d, left) => {
    if (seen.has(d) || skip.includes(d)) return;
    seen.add(d);
    if (isHiddenDir(d)) { out.add(d); return; }
    let list = [];
    try { list = readdirSync(d, { withFileTypes: true }); } catch { return; }
    if (left > 0) for (const e of list) if (e.isDirectory() && !backupSkipsName(e.name) && !['.git', '.worktrees'].includes(e.name)) walk(path.join(d, e.name), left - 1);
  };
  for (const d of tops) walk(path.resolve(d), depth);
  return [...out];
}
// 恢复演练每月抽二十分之一的数据块：按总月数轮，二十个月轮完一遍
export const drillPart = (d = new Date()) => (d.getFullYear() * 12 + d.getMonth()) % 20 + 1;

export const keepArgs = (k = KEEP) => ['--keep-hourly', String(k.hourly), '--keep-daily', String(k.daily), '--keep-weekly', String(k.weekly), '--keep-monthly', String(k.monthly)];

// 备份占用的历史点：一周内的都留，更早的每天只留当天最后一笔，最多留五年
export function thinHistory(points, now = Date.now()) {
  const week = now - 7 * 86400e3, keep = now - 5 * 366 * 86400e3, byDay = new Map(), recent = [];
  for (const p of [...points].filter(p => p && +new Date(p.at) > keep).sort((a, b) => +new Date(a.at) - +new Date(b.at))) {
    if (+new Date(p.at) >= week) recent.push(p); else byDay.set(String(p.at).slice(0, 10), p);
  }
  return [...byDay.values(), ...recent];
}

// --at 的写法：YYYY-MM-DD，可带 HH:mm[:ss]；只写日期算到那天结束（本机时间）。写得不对回 null
export function parseAt(at) {
  // 带毫秒、时区的完整时间（快照列出来的那种）照原样认
  if (/^\d{4}-\d\d-\d\d[ T]\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:?\d\d)$/i.test(String(at || '').trim())) { const t = new Date(String(at).trim().replace(' ', 'T')); return Number.isNaN(+t) ? null : t; }
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/.exec(String(at || '').trim());
  if (!m) return null;
  const [y, mo, d, h = 23, mi = 59, s = m[4] === undefined ? 59 : 0] = m.slice(1).map(x => (x === undefined ? undefined : Number(x)));
  const t = new Date(y, mo - 1, d, h, mi, s);
  return t.getMonth() === mo - 1 && t.getDate() === d && h < 24 && mi < 60 ? t : null;
}

// 「回到某个时间」：取那个时间以前最近的一张；at 不给就是最新一张
export function pickSnapshot(list, at = null) {
  const t = at == null ? Infinity : +new Date(at);
  return [...list].filter(s => +new Date(s.time) <= t).sort((a, b) => +new Date(b.time) - +new Date(a.time))[0] || null;
}

// 不写时间恢复最新一张之前看一眼：它的文件数还不到前面某一张的一半，多半是新装的电脑刚拍的空壳（或大部分东西没了以后拍的）。
// 回最近一张够完整的，让人自己挑；看不出问题回 null。看最近 60 张，再加上别的电脑拍的（空壳拍了多久都比得到旧电脑那张），文件数没记下的（老 restic）不比
export function fullerThan(list, pick) {
  const files = s => Number(s?.summary?.total_files_processed) || 0, mine = files(pick);
  if (!mine) return null;
  const who = s => `${s.hostname || ''} ${[...(s.tags || [])].sort().join(' ')}`;
  return [...list].filter(s => +new Date(s.time) < +new Date(pick.time)).sort((a, b) => +new Date(b.time) - +new Date(a.time)).filter((s, i) => i < 60 || who(s) !== who(pick)).find(s => files(s) > 50 && files(s) > mine * 2) || null;
}

// 源码安装的快照里光程序就有几千个文件，新电脑的空壳按文件数看不出来：再比对话数。
// 要比哪几张：别的电脑各自最近的一张，和这台自己前一张、之前几天每天最后一张（不把每一张都翻一遍，备在网盘里的会很慢）
const whose = s => `${s.hostname || ''} ${[...(s.tags || [])].sort().join(' ')}`;
export function rivals(list, pick, days = 5) {
  const older = [...list].filter(s => s.id !== pick.id && +new Date(s.time) <= +new Date(pick.time)).sort((a, b) => +new Date(b.time) - +new Date(a.time));
  const seen = new Set(), out = [];
  for (const s of older) {
    const mine = whose(s) === whose(pick), d = new Date(s.time), key = mine ? `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}` : whose(s);
    if (seen.has(key) || (mine && [...seen].filter(k => /^\d+-\d+-\d+$/.test(k)).length >= days)) continue;
    seen.add(key); out.push(s);
  }
  return out;
}
// 一张快照里有几段对话：给它所有 chat.json 的路径（/ 分隔）。猫窝自己、归档里的、对话总目录之外的不算
export function countChats(files) {
  const tail = '/.catbox/chat.json', dirs = [...new Set(files)].filter(f => f.endsWith(tail)).map(f => f.slice(0, -tail.length));
  const home = dirs.filter(d => d.endsWith('/猫窝') && !d.includes('/.catbox/')).map(d => d.slice(0, -'/猫窝'.length));
  const tops = home.length ? home : [...new Set(dirs.map(d => /^(.*?\/chats)\//.exec(d)?.[1]).filter(Boolean))];
  return Math.max(0, ...tops.map(top => dirs.filter(d => d.startsWith(`${top}/`) && d !== `${top}/猫窝` && !`${d.slice(top.length)}/`.includes('/.catbox/')).length));
}
// counts：快照编号 → 对话数。别的电脑那张对话更多、或这台以前的多出一倍以上，回对话最多的那张（一样多取新的）；没有回 null
export function moreChats(list, pick, counts) {
  const mine = counts.get(pick.id) || 0;
  return rivals(list, pick).filter(s => { const n = counts.get(s.id) || 0; return whose(s) === whose(pick) ? n > mine * 2 : n > mine; })
    .sort((a, b) => counts.get(b.id) - counts.get(a.id) || +new Date(b.time) - +new Date(a.time))[0] || null;
}

// 对话声明的相对路径展开（支持单段通配符 *，如 trip/*/attachments）
export function expandRel(baseDir, pattern) {
  let cur = [''];
  for (const seg of String(pattern || '').split('/').filter(Boolean)) {
    const next = [];
    for (const rel of cur) {
      if (seg === '*') {
        let list = [];
        try { list = readdirSync(path.join(baseDir, rel), { withFileTypes: true }); } catch { continue; }
        for (const e of list) if (!e.name.startsWith('.')) next.push(rel ? `${rel}/${e.name}` : e.name);
      } else {
        const p = rel ? `${rel}/${seg}` : seg;
        if (existsSync(path.join(baseDir, p))) next.push(p);
      }
    }
    cur = next;
  }
  return cur;
}

const SKIP_DIR = new Set(['node_modules', '.git', '.venv', 'venv', '__pycache__', '.cache', '.local', '.worktrees']);
// 一项（文件或目录）多大：依赖、缓存、.local 不算，软链不跟
export async function sizeOf(from) {
  const walk = async p => {
    const st = await lstat(p).catch(() => null);
    if (!st || st.isSymbolicLink()) return 0;
    if (!st.isDirectory()) return st.size;
    if (SKIP_DIR.has(path.basename(p))) return 0;
    if (isHiddenDir(p)) return 0;
    const names = await readdir(p).catch(() => []);
    let sum = 0;
    for (const name of names) sum += await walk(path.join(p, name));
    return sum;
  };
  return walk(from);
}

// 找带 .catbox/chat.json 的对话目录（不进 .local、依赖、隐藏目录）
export function chatDirs(chatsDir, depth = 8) {
  const out = [];
  const walk = (dir, d) => {
    if (d > depth) return;
    if (isHiddenDir(dir)) return;
    if (existsSync(path.join(dir, '.catbox', 'chat.json'))) out.push(dir);
    let list = [];
    try { list = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of list) if (e.isDirectory() && !e.name.startsWith('.') && !SKIP_DIR.has(e.name)) walk(path.join(dir, e.name), d + 1);
  };
  walk(chatsDir, 0);
  return out;
}

const SQLITE = /\.(sqlite3?|db)$/i, SQLITE_SIDE = /\.(sqlite3?|db)-(wal|shm)$/i;
// .db 别的程序也用：开头不是 SQLite 的当普通文件
function isSqlite(file) {
  if (!SQLITE.test(file)) return false;
  if (!/\.db$/i.test(file)) return true;
  const fd = openSync(file, 'r'), head = Buffer.alloc(15);
  try { readSync(fd, head, 0, 15, 0); } finally { closeSync(fd); }
  return head.toString('latin1') === 'SQLite format 3';
}
// 软链指着哪：指的东西不在了照字面算
const linkTarget = src => { try { return realpathSync.native(src); } catch { return path.resolve(realpathSync.native(path.dirname(src)), readlinkSync(src)); } };
// 把一项（文件或整个目录）拷过去：SQLite 拍一致的一份，拍不成（坏了、锁着）就连 -wal 原样拷。哪个文件出错只报那个（bad），别的照拷。
// 软链指在对话目录（top，真实路径）里面的照原样拷链接，指到外面的不跟过去、报一句
// renamed：拷进来时改过名的 .local（相对 keep/ 的路径），恢复时照它改回去
function copyKeep(DatabaseSync, src, dest, bad, top, renamed) {
  try {
    const st = lstatSync(src);
    if (st.isSymbolicLink()) {
      const to = linkTarget(src);
      if (!inside(top, to)) { bad(src, new Error('是指到对话目录外面的链接，没备份')); return; }
      mkdirSync(path.dirname(dest), { recursive: true });
      if (lstatSync(dest, { throwIfNoEntry: false })?.isSymbolicLink()) rmSync(dest, { force: true });
      if (existsSync(to) && lstatSync(to).isDirectory()) linkDirSync(IS_WIN ? to : readlinkSync(src), dest);
      else symlinkSync(readlinkSync(src), dest, 'file');
      return;
    }
    if (st.isDirectory()) {
      mkdirSync(dest, { recursive: true });
      for (const n of readdirSync(src)) {
        if (n === 'node_modules' || n === '.git' || SQLITE_SIDE.test(n)) continue;
        const to = path.join(dest, keptName(src, n));
        if (n === '.local') renamed(to);
        copyKeep(DatabaseSync, path.join(src, n), to, bad, top, renamed);
      }
      return;
    }
    if (!st.isFile()) return;
    mkdirSync(path.dirname(dest), { recursive: true });
    if (!isSqlite(src)) { cpSync(src, dest); return; }
    try {
      const db = new DatabaseSync(src, { readOnly: true, timeout: 5000 });
      try { db.exec(`VACUUM INTO '${dest.replace(/'/g, "''")}'`); } finally { db.close(); }
    } catch (e) {
      bad(src, e);
      rmSync(dest, { force: true });
      cpSync(src, dest);
      if (existsSync(`${src}-wal`)) cpSync(`${src}-wal`, `${dest}-wal`);
    }
  } catch (e) { if (e?.code !== 'ENOENT') bad(src, e); }   // 拷的时候正好删掉的不算
}
// top 下面到 file 的上级为止，有没有哪一层是软链
const underLink = (top, file) => {
  for (let d = path.dirname(file); d !== top && inside(top, d); d = path.dirname(d)) if (lstatSync(d, { throwIfNoEntry: false })?.isSymbolicLink()) return true;
  return false;
};
export const keepPath = rel => rel.split('/').map(s => s === '.local' ? 'local' : s).join('/');
// 拷进 keep/ 时的名字：.local 写成 local；旁边本来就有个 local 的另取一个，免得两个混成一个
const keptName = (parent, name) => name !== '.local' ? name : existsSync(path.join(parent, 'local')) ? 'local~dot' : 'local';
// 每张快照前：把对话 .local/ 等不备份的地方里声明为不可再生的（模板 template.json 或对话 chat.json 的 backup.keep，路径相对对话目录）
// 拷进对话的 .catbox/keep/<原相对路径，.local 写成 local>（路径里带 .local 会被快照的排除规则一起排掉），随快照一起备；SQLite（单个的、声明的目录里的）用 VACUUM INTO 拍一份一致的（正在写的库直接拷会坏）。每次整份重做，不再声明的自然没了。
// 哪一项拷不了就经 onWarn 报一句「对话/路径：原因」（中英文由 say 挑），别的照拷：一个坏文件不挡全部快照。
// 回：[{ dir, rel }] 拷了哪些；没声明的对话不留 .catbox/keep。
export async function keepCopies({ chatsDir, templatesDir, root = path.dirname(path.resolve(chatsDir)), dataDir = path.join(chatsDir, '.catbox'), onWarn = () => {}, say = zh => zh }) {
  const done = [];
  const { DatabaseSync } = await import('node:sqlite');
  // 归档里的对话（个人数据目录 archived/、改名前的 trash/）和根外对话也算：.local 要留的照样进快照
  const archived = [path.join(chatsDir, '.catbox'), dataDir].flatMap(d => ['archived', 'trash'].flatMap(n => chatDirs(path.join(d, n))));
  const external = externalRootDirs(root, dataDir, existsSync, chatsDir).flatMap(d => chatDirs(d));
  for (const dir of [...new Set([...chatDirs(chatsDir), ...archived, ...external].map(d => path.resolve(d)))]) {
    const chat = readJson(path.join(dir, '.catbox', 'chat.json')) || {};
    const bad = (file, e) => onWarn(`${[chat.name || path.basename(dir), path.relative(dir, file).split(path.sep).join('/')].filter(Boolean).join('/')}：${String(e?.message || e).split('\n')[0].slice(0, 160)}`);
    try {
      const tpl = chat.template ? readJson(path.join(templatesDir, String(chat.template), 'template.json')) || {} : {};
      const keep = [...(tpl.backup?.keep || []), ...(chat.backup?.keep || [])].filter(x => typeof x === 'string' && x && !x.includes('\\') && !path.isAbsolute(x) && !x.split(/[\\/]/).includes('..'));
      const out = path.join(dir, '.catbox', 'keep');
      rmSync(out, { recursive: true, force: true });
      rmSync(`${out}.json`, { force: true });
      const moved = new Set(), renamed = to => moved.add(path.relative(out, to).split(path.sep).join('/'));
      const realDir = realpathSync.native(dir);
      for (const rel of keep.flatMap(k => expandRel(dir, k))) {
        const segs = rel.split('/'), kept = segs.map((s, i) => keptName(path.join(dir, ...segs.slice(0, i)), s));
        const src = path.join(dir, rel), dest = path.join(out, ...kept);
        // 隔着一层软链声明的：真正的位置在对话目录外面不拷；那层链接已经拷过来的不再往里写（会写回原件上）
        let up; try { lstatSync(src); up = realpathSync.native(path.dirname(src)); } catch { continue; }
        if (!inside(realDir, up)) { bad(src, new Error(say('在指到对话目录外面的链接里，没备份', 'inside a link that points outside the chat folder; not backed up'))); continue; }
        if (underLink(out, dest)) continue;
        segs.forEach((s, i) => { if (s === '.local') renamed(path.join(out, ...kept.slice(0, i + 1))); });
        copyKeep(DatabaseSync, src, dest, bad, realDir, renamed);
        done.push({ dir, rel });
      }
      if (existsSync(out)) writeFileSync(`${out}.json`, JSON.stringify({ local: [...moved] }));
    } catch (e) { bad(dir, e); }
  }
  return done;
}

// 恢复以后：各对话 .catbox/keep/ 里的拷回原处（keepPath 的反过来）；原处已经有的不覆盖。
// 哪些 local 原来是 .local 记在旁边的 .catbox/keep.json；没有这份清单的快照只认最外层那个（原处没有同名的 local 时）
export function restoreKeeps(baseDir, depth = 24) {
  const done = [];
  const walk = (d, n) => {
    let list; try { list = readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of list) {
      if (!e.isDirectory() || e.name === 'node_modules' || e.name === '.git') continue;
      const p = path.join(d, e.name);
      if (e.name === 'keep' && path.basename(d) === '.catbox') back(path.dirname(d), p);
      else if (n < depth) walk(p, n + 1);
    }
  };
  const copy = (src, dest) => cpSync(src, dest, { recursive: true, force: false, errorOnExist: false, verbatimSymlinks: true, filter: (from, to) => !lstatSync(from).isSymbolicLink() || !lstatSync(to, { throwIfNoEntry: false }) });
  const back = (chatDir, keepDir) => {
    const list = readJson(`${keepDir}.json`)?.local;
    const moved = Array.isArray(list) ? new Set(list) : null;
    const put = (at, to) => {
      for (const e of readdirSync(path.join(keepDir, at), { withFileTypes: true })) {
        const key = at ? `${at}/${e.name}` : e.name;
        const was = moved ? moved.has(key) : !at && e.name === 'local' && !existsSync(path.join(chatDir, 'local'));
        const src = path.join(keepDir, key), dest = path.join(to, was ? '.local' : e.name);
        // 里面还有要改名的、或它自己改了名的逐层拷；别的整个拷
        if (e.isDirectory() && moved && [...moved].some(m => m.startsWith(`${key}/`))) {
          if (lstatSync(dest, { throwIfNoEntry: false })?.isSymbolicLink()) continue;
          mkdirSync(dest, { recursive: true });
          put(key, dest);
        } else copy(src, dest);
        if (!at) done.push(path.relative(baseDir, dest));
      }
    };
    put('', chatDir);
  };
  walk(baseDir, 0);
  return done;
}
