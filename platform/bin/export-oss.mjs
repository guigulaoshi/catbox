#!/usr/bin/env node
// 按 oss.json 清单导出干净的开源仓库目录：只拿 Git 跟踪的文件（不在 Git 里的目录就逐个走文件），
// 永远跳过 .git、.catbox、.local、.worktrees、node_modules、日志与 .DS_Store；导完扫一遍密钥和本机路径。
//
// 清单写在各包自己的目录里（platform/oss.json、templates/<名>/oss.json）：
//   { "repo": "仓库名", "include": [{ "from": "相对 CatBox 根的源路径", "to": "仓库里的位置" }], "exclude": ["源路径前缀", ...] }
// 清单文件本身和同级的 oss/ 目录只在 include 明确写到时才导出。
//
// 用法：node bin/export-oss.mjs <目标根目录>                 全部清单各导一份到 <目标根目录>/<repo>/
//       node bin/export-oss.mjs <repo 名> <目标目录>          只导一个
//       node bin/export-oss.mjs --skill <技能名> <目标目录>   导出单个技能，只带 Git 跟踪的文件
//       node bin/export-oss.mjs --list                         列出所有清单
// 目标目录已存在时保留其中的 .git（方便在已克隆的公开仓库里看 diff），其余内容整体替换；
// 单个技能的目标目录可能是任何地方：里面有不是上次导出的东西就停下，不删。
import '../lib/help.mjs';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, readlinkSync, symlinkSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { homeDir } from '../lib/home.mjs';
import { fileURLToPath } from 'node:url';
import { realpathSync } from 'node:fs';

const here = path.dirname(fileURLToPath(import.meta.url));
const platformDir = path.resolve(here, '..');
const root = path.resolve(process.env.CATBOX_ROOT || path.dirname(platformDir));
// 签名钥匙（signing/ 目录、*.keystore、*.jks、*.p12、口令文件）无论清单怎么写都不导出
const SKIP = /(^|\/)(\.git|\.catbox|\.local|\.worktrees|node_modules|\.playwright-mcp|__pycache__|\.venv|signing)(\/|$)|(^|\/)\.DS_Store$|\.log$|\.(keystore|jks|p12)$|(^|\/)android-keystore\.pass$/;

export function findManifests(base = root) {
  const out = [];
  const add = f => { if (existsSync(f)) out.push({ file: f, dir: path.dirname(f), ...JSON.parse(readFileSync(f, 'utf8')) }); };
  add(path.join(base, 'platform', 'oss.json'));
  for (const group of ['templates', 'skills']) {
    for (const e of (existsSync(path.join(base, group)) ? readdirSync(path.join(base, group), { withFileTypes: true }) : []).filter(e => e.isDirectory() || e.isSymbolicLink())) add(path.join(base, group, e.name, 'oss.json'));
  }
  return out;
}

// others：没跟踪但没被忽略的也算（清单导出从独立工作树来，里面本来就没有）
function tracked(base, { others = true } = {}) {
  try {
    const out = execFileSync('git', ['-C', base, 'ls-files', '-z', '--cached', ...(others ? ['--others', '--exclude-standard'] : []), '--', '.'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 << 20 });
    return out.split('\0').filter(Boolean).filter(f => existsSync(path.join(base, f)) || isLink(path.join(base, f)));
  } catch (e) {
    // 只有确认不是 Git 仓库才逐个走文件：git 装不了、读不了时照抄整个目录会把忽略掉的私人文件带出去
    let why = '';
    try { execFileSync('git', ['-C', base, 'rev-parse', '--git-dir'], { stdio: ['ignore', 'ignore', 'pipe'], env: { ...process.env, LC_ALL: 'C' } }); } catch (x) { why = String(x.stderr || ''); }
    if (!/not a git repository/i.test(why)) throw new Error(`读不出 ${base} 的 Git 文件列表：${why.trim() || e.message}`);
  }
  const walk = (dir, rel = '') => readdirSync(dir, { withFileTypes: true }).flatMap(e => {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (SKIP.test(r)) return [];
    return e.isDirectory() ? walk(path.join(dir, e.name), r) : [r];
  });
  return walk(base);
}
export const GITATTRIBUTES = '* text=auto eol=lf\n*.cmd text eol=crlf\n*.bat text eol=crlf\n';
const place = (from, to) => { mkdirSync(path.dirname(to), { recursive: true }); if (isLink(from)) symlinkSync(readlinkSync(from), to); else cpSync(from, to); };
const isLink = p => { try { return lstatSync(p).isSymbolicLink(); } catch { return false; } };

// 解开软链后的真实路径（还没建出来的部分原样接上）；Mac、Windows 不分大小写
const trueDir = p => {
  let at = path.resolve(p), rest = [];
  while (!existsSync(at) && path.dirname(at) !== at) { rest.unshift(path.basename(at)); at = path.dirname(at); }
  const real = path.join(existsSync(at) ? realpathSync.native(at) : at, ...rest);
  return process.platform === 'linux' ? real : real.toLowerCase();
};
const holds = (dir, p) => p === dir || p.startsWith(dir.endsWith(path.sep) ? dir : dir + path.sep);
// 导出前要清空目标目录：只认空目录、公开仓库的克隆或上次导出的，且不能是源目录、它的上级或里面的别处（runtime/ 下的除外）
function checkTarget(dest, base) {
  const to = trueDir(dest), from = trueDir(base);
  if (holds(to, from) || (holds(from, to) && !holds(path.join(from, 'runtime'), to))) throw new Error(`不能导出到 ${dest}：它和源目录套在一起，清空它会删掉源文件`);
  if (!existsSync(dest)) return;
  const there = readdirSync(dest).filter(n => n !== '.DS_Store');
  if (there.length && !there.includes('.git') && !there.includes('.gitattributes')) throw new Error(`${dest} 里有别的东西（不是公开仓库的克隆，也不是上次导出的）：换一个空目录`);
}

export function exportPack(m, dest, base = root) {
  const repoRoot = path.resolve(dest);
  checkTarget(repoRoot, base);
  mkdirSync(repoRoot, { recursive: true });
  for (const e of readdirSync(repoRoot)) if (e !== '.git') rmSync(path.join(repoRoot, e), { recursive: true, force: true });
  // 清单里、比对用的相对路径一律用 /（Windows 上 path.join 会拼出 \，排除名单就对不上了）
  const ownRel = path.relative(base, m.dir).split(path.sep).join('/');
  const excludes = [...(m.exclude || []), path.posix.join(ownRel, 'oss.json'), path.posix.join(ownRel, 'oss')].map(x => x.replace(/\/+$/, ''));
  let count = 0;
  for (const inc of m.include || []) {
    const fromRel = inc.from.replace(/\/+$/, '');
    const src = path.join(base, fromRel);
    if (!existsSync(src)) throw new Error(`${m.repo}: 找不到 ${fromRel}`);
    const files = statSync(src).isDirectory() ? tracked(src) : [''];
    for (const f of files) {
      const srcRel = f ? path.posix.join(fromRel, f) : fromRel;
      if (SKIP.test(srcRel)) continue;
      // 在排除名单里的跳过；除非这条 include 本身就点名要排除区里的东西（如 platform/oss/root）
      const hit = excludes.find(x => srcRel === x || srcRel.startsWith(x + '/'));
      if (hit && !(fromRel === hit || fromRel.startsWith(hit + '/'))) continue;
      place(path.join(base, srcRel), path.join(repoRoot, inc.to || fromRel, f));
      count++;
    }
  }
  // 每个导出的仓库都定好换行：Windows 上克隆不改成 CRLF（脚本、技能说明照样解析）
  const attrs = path.join(repoRoot, '.gitattributes');
  if (!existsSync(attrs)) { writeFileSync(attrs, GITATTRIBUTES); count++; }
  return { repo: m.repo, dest: repoRoot, files: count, findings: scan(repoRoot) };
}

// 导出单个技能到 dest。上次导出了哪些文件记在 book（{ 目标目录: [文件] }）：只换掉这些，目录里还有别的（.git 除外）就停下
export function exportSkill(name, dest, { skillsDir = process.env.CATBOX_SKILLS || path.join(root, 'skills'), book = path.join(homeDir(platformDir), 'skill-exports.json') } = {}) {
  const src = path.join(skillsDir, name), to = path.resolve(dest);
  if (!name || /[\\/]|^\.+$/.test(name) || !existsSync(src)) throw new Error(`找不到技能目录：${src}`);
  const real = realpathSync.native(src), files = tracked(real, { others: false }).filter(f => !SKIP.test(f));
  if (!files.length) throw new Error(`${src} 里没有 Git 跟踪的文件：先提交再导出`);
  const inside = (p, dir) => p === dir || p.startsWith(dir + path.sep), at = existsSync(to) ? realpathSync.native(to) : to;
  if (inside(at, real) || inside(real, at)) throw new Error('导出目录不能和技能目录套在一起');
  let books = {}; try { books = JSON.parse(readFileSync(book, 'utf8')) || {}; } catch { /* 还没导出过 */ }
  const last = new Set(books[at] || []), there = existsSync(at) ? listFiles(at) : [], foreign = there.filter(f => !last.has(f));
  if (foreign.length) throw new Error(`${to} 里有不是上次导出的东西（${foreign.slice(0, 3).join('、')}${foreign.length > 3 ? ' 等' : ''}）：换一个空目录，或自己先挪开`);
  for (const f of there) rmSync(path.join(at, f), { force: true });
  for (const f of files) place(path.join(real, f), path.join(at, f));
  mkdirSync(path.dirname(book), { recursive: true });
  writeFileSync(book, JSON.stringify({ ...books, [realpathSync.native(at)]: files }));
  return { dest: to, files: files.length, findings: scan(at) };
}
const listFiles = (dir, rel = '') => readdirSync(path.join(dir, rel), { withFileTypes: true }).flatMap(e => {
  const r = rel ? `${rel}/${e.name}` : e.name;
  return r === '.git' || e.name === '.DS_Store' ? [] : e.isDirectory() ? listFiles(dir, r) : [r];
});

// 导出后的体检：私钥、常见令牌格式、本机用户目录绝对路径、个人邮箱
// files：只查这几个（相对 dir，导出测试只查会发出去的）；ignore：含其中一段的行不报（看过确认没问题的，如测试里的假凭据）
export function scan(dir, { files = null, ignore = [] } = {}) {
  const user = path.basename(homedir());
  const rules = [
    [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, '私钥'],
    [/\b(sk-[A-Za-z0-9_-]{20,}|ghp_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}|AIza[0-9A-Za-z_-]{30,}|xox[abp]-[A-Za-z0-9-]{10,}|ya29\.[A-Za-z0-9_-]{20,})/, '疑似令牌'],
    [/"(client_secret|refresh_token|access_token)"\s*:\s*"[^"]{8,}"/, '疑似凭据字段'],
    // Mac、Linux 的 /Users/<名>、/home/<名>，Windows 的 C:\Users\<名>（反斜杠可能转义成两个，也可能写成 /）
    [new RegExp(`/Users/${user}\\b|/home/${user}\\b|[A-Za-z]:(?:\\\\{1,2}|/)Users(?:\\\\{1,2}|/)${user}\\b`, 'i'), '本机用户目录'],
    [/[A-Za-z0-9._%+-]+@gmail\.com/, '邮箱地址'],
  ];
  const out = [];
  // 软链照原样带出去：指着绝对路径的会带出本机用户名
  const link = (p, r) => { const to = readlinkSync(p); if (path.isAbsolute(to)) out.push(`${r} 软链指着本机的绝对路径`); };
  const look = (p, r) => {
    if (statSync(p).size > 5e6) return;   // 再大的 core/export-review.mjs 直接拦下
    const buf = readFileSync(p);
    if (buf.includes(0)) return;
    buf.toString('utf8').split('\n').forEach((line, i) => { if (ignore.some(x => x && line.includes(x))) return; for (const [re, what] of rules) if (re.test(line)) out.push(`${r}:${i + 1} ${what}`); });
  };
  if (files) {
    for (const r of files) { const p = path.join(dir, r); try { if (lstatSync(p).isSymbolicLink()) link(p, r); else if (statSync(p).isFile()) look(p, r); } catch { /* 列表里有、文件没了 */ } }
    return out;
  }
  const walk = (d, rel = '') => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (r === '.git') continue;
      const p = path.join(d, e.name);
      if (e.isSymbolicLink()) { link(p, r); continue; }
      if (e.isDirectory()) { walk(p, r); continue; }
      look(p, r);
    }
  };
  walk(dir);
  return out;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args[0] === '--skill') {
    if (!args[1] || !args[2]) { console.error('用法：export-oss --skill <技能名> <目标目录>'); process.exit(1); }
    try {
      const r = exportSkill(args[1], args[2]);
      console.log(`已导出技能 ${args[1]}：${r.files} 个文件 → ${r.dest}`);
      for (const f of r.findings) console.log(`  需要看一眼 ${f}`);
    } catch (e) { console.error(e.message); process.exit(1); }
    process.exit(0);
  }
  const all = findManifests();
  if (args[0] === '--list' || !args.length) {
    for (const m of all) console.log(`${m.repo}\t${path.relative(root, m.file)}`);
    if (!args.length) console.error('用法：export-oss <目标根目录> | <repo 名> <目标目录> | --skill <技能名> <目标目录> | --list');
    process.exit(args.length ? 0 : 1);
  }
  const [a, b] = args;
  const jobs = b ? [[all.find(m => m.repo === a) || (() => { console.error(`没有叫 ${a} 的清单（--list 看全部）`); process.exit(1); })(), b]] : all.map(m => [m, path.join(a, m.repo)]);
  let bad = 0;
  for (const [m, dest] of jobs) {
    const r = exportPack(m, dest);
    console.log(`已导出 ${r.repo}：${r.files} 个文件 → ${r.dest}`);
    for (const f of r.findings) console.log(`  需要看一眼 ${f}`);
    bad += r.findings.length;
  }
  if (bad) console.log(`共 ${bad} 处需要人工确认（测试里的假数据可以忽略）`);
}
