// 「文档 › 大小」统计：Markdown 文档现在多大、按天怎么变。分两组六类（KINDS）：
//   模板（平台、模板、全局技能，随代码走）：agents 是 AGENTS.md；index 技能索引是各个 SKILL.md 开头的名字和简介（挂着的技能每次对话都带着这一段）；
//     skill 技能内容是 SKILL.md 的正文和技能目录里其余的文档；docs 通用文档是别的（拆出去的细则、README、公开版和 compat/ 里的说明）。
//   个人数据（对话目录里的，不随代码走）：mine 是各段对话自己的 AGENTS.md，每次对话都读；notes 个人文档是其余的（长规范、档案、调研、文稿、笔记）。
// 分块（unit）：self 是看的这段对话本身（它自己和它用的模板，猫窝是平台、全局技能和猫窝那段对话），别的一块是一个模板的文档加上用它的对话的文档。
//   看猫窝时只分到下一级：最上层的一段对话一块（c:<对话>），它下面的各级对话和它们用的那套模板都算它的，不再往下列；猫窝自己的下级算本身，rest 是没人用的模板。
//   看别的对话时一个模板一块（t:<模板>），没用模板的下级对话各自一块（c:<对话>，它的下级跟着它）。
// 每块里，Git 跟踪的按提交历史采样，别的（个人文档）没有历史，从头一次打开起每天记一笔
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { lstat, readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { isDeepStrictEqual, promisify } from 'node:util';
import { readJsonStrict, writeJson } from '../lib/agent/jsonfile.mjs';

const execFileAsync = promisify(execFile);

const SKIP_DIRS = new Set([
  '.git', 'node_modules', '.worktrees', 'runtime', 'vendor',
  '.local', 'dist', 'build', '__pycache__', 'tools', 'signing', '.cache', 'archived',
]);
const MD_RE = /\.(?:md|markdown)$/i;
const MAX_LOCAL_DAYS = 365;
export const KINDS = ['agents', 'index', 'skill', 'docs', 'mine', 'notes'];
// 平台、模板、技能里的一份：rel 是仓库里的相对路径
export function programKind(rel) {
  const parts = toPosix(rel).split('/'), base = parts.at(-1);
  if (parts.slice(0, -1).some(x => x === 'oss' || x === 'compat')) return 'docs';
  const at = parts.lastIndexOf('skills');   // skills/<技能>/ 里的都是这个技能的
  return base === 'AGENTS.md' ? 'agents' : base === 'SKILL.md' || (at >= 0 && parts.length > at + 2) ? 'skill' : 'docs';
}
// SKILL.md 开头那段（--- 之间的名字和简介）占多少字节
export function indexBytes(text) { const m = String(text).match(/^\uFEFF?---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/); return m ? Buffer.byteLength(m[0]) : 0; }
const isSkillFile = (rel, kind) => kind === 'skill' && /(?:^|[\\/])SKILL\.md$/.test(rel);
const isSkippedPath = rel => rel.split('/').some(seg => SKIP_DIRS.has(seg));

function toPosix(p) {
  return String(p || '').split(path.sep).join('/');
}

function todayStr(now = Date.now) {
  const d = new Date(now());
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

async function gitOut(cwd, args) {
  try {
    const { stdout } = await execFileAsync('git', args, {
      cwd,
      encoding: 'utf8',
      maxBuffer: 32 << 20,
      windowsHide: true,
    });
    return stdout;
  } catch {
    return null;   // 没做成，跟「没有东西」分开
  }
}

async function walkMarkdown(baseDir, relPrefix, out, hiddenAbs = new Set(), depth = 0) {
  if (depth > 10) return;
  const entries = await readdir(baseDir, { withFileTypes: true }).catch(() => []);
  for (const ent of entries) {
    if (SKIP_DIRS.has(ent.name)) continue;
    const full = path.join(baseDir, ent.name);
    if (hiddenAbs.has(full)) continue;
    // 用 lstat 跳过软链（如 CLAUDE.md / GEMINI.md 链到 AGENTS.md），避免重复统计和越界穿透
    const st = await lstat(full).catch(() => null);
    if (!st || st.isSymbolicLink()) continue;
    const rel = relPrefix ? `${relPrefix}/${ent.name}` : ent.name;
    if (st.isDirectory()) {
      await walkMarkdown(full, rel, out, hiddenAbs, depth + 1);
    } else if (st.isFile() && MD_RE.test(ent.name)) {
      out.push({ path: rel, abs: full, bytes: st.size });
    }
  }
}

function summarize(files) {
  const kinds = Object.fromEntries(KINDS.map(k => [k, { bytes: 0, files: 0 }]));
  for (const f of files) { kinds[f.kind].bytes += f.bytes; kinds[f.kind].files += 1; }
  return { totalBytes: files.reduce((n, f) => n + f.bytes, 0), kinds };
}

// 从按天倒序的提交列表挑采样点：最近 90 天每天 1 个，更早的每周 1 个（最多 130 个点）
function pickDailySamples(rows) {
  const byDay = new Map();
  for (const line of rows) {
    const tab = line.indexOf('\t');
    if (tab < 0) continue;
    const hash = line.slice(0, tab).trim();
    const date = line.slice(tab + 1).trim();
    if (!hash || !/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
    if (!byDay.has(date)) byDay.set(date, hash); // git log 倒序，首条即当天最后一次提交
  }
  const days = [...byDay.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  if (days.length <= 130) return days;
  const recent = days.slice(-90);
  const older = days.slice(0, -90);
  const step = Math.max(1, Math.ceil(older.length / 40));
  const picked = [];
  for (let i = 0; i < older.length; i += step) picked.push(older[i]);
  if (older.length && picked[picked.length - 1] !== older[older.length - 1]) picked.push(older[older.length - 1]);
  return [...picked, ...recent];
}

const zero = () => ({ total: 0, ...Object.fromEntries(KINDS.map(k => [k, 0])) });
function addTo(sum, kind, size) { sum.total += size; sum[kind] += size; }
// out 是 -z 出来的（\0 隔开、路径是原样的）：不带 -z，Git 会把中文路径写成带引号的转义。unitOf、kindOf 都吃仓库里的相对路径
// unitOf 回空的不在统计范围里；heads：SKILL.md 的对象号 → 开头那段多大
function parseLsTree(out, unitOf, kindOf, heads) {
  const units = {};
  for (const line of out.split('\0')) {
    const tab = line.indexOf('\t');
    if (tab < 0) continue;
    const rel = line.slice(tab + 1);
    if (!MD_RE.test(rel)) continue;
    const [mode, , oid, len] = line.slice(0, tab).trim().split(/\s+/), size = Number(len);
    if (!Number.isFinite(size) || mode === '120000') continue;   // 软链不算，跟今天的口径一样
    const unit = unitOf(rel);
    if (!unit) continue;
    const kind = kindOf(rel), sum = units[unit] ||= zero(), head = isSkillFile(rel, kind) ? Math.min(size, heads.get(oid) || 0) : 0;
    addTo(sum, kind, size - head); sum.index += head; sum.total += head;
  }
  return { units };
}

// 一批 SKILL.md 的历史版本各自开头那段多大：一条 git cat-file 取完，不一份起一个进程
async function headBytes(cwd, oids) {
  const out = new Map();
  for (let i = 0; i < oids.length; i += 200) {
    const got = await new Promise(resolve => {
      const child = execFile('git', ['cat-file', '--batch'], { cwd, encoding: 'buffer', maxBuffer: 64 << 20, windowsHide: true }, (e, stdout) => resolve(e ? null : stdout));
      child.stdin.on('error', () => {}); child.stdin.end(`${oids.slice(i, i + 200).join('\n')}\n`);
    });
    if (!got) return null;
    for (let at = 0; at < got.length;) {
      const nl = got.indexOf(10, at); if (nl < 0) break;
      const [oid, , size] = got.toString('latin1', at, nl).split(' '), n = Number(size);
      if (!Number.isFinite(n)) { at = nl + 1; continue; }   // 没有这个对象
      out.set(oid, indexBytes(got.toString('utf8', nl + 1, nl + 1 + n))); at = nl + 1 + n + 1;
    }
  }
  return out;
}

async function mapLimit(items, limit, fn) {
  const res = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const idx = next++;
      res[idx] = await fn(items[idx], idx);
    }
  });
  await Promise.all(workers);
  return res;
}

// 一个模板名下的模板：它自己、它推荐的下级（suggests）、要挂在它下面的（requires），一层层往下
export async function templateFamily(root, ids) {
  const dir = path.join(root, 'templates'), all = new Map();
  for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const j = await readFile(path.join(dir, e.name, 'template.json'), 'utf8').then(JSON.parse).catch(() => null);
    if (j) all.set(e.name, { name: String(j.name || e.name), suggests: [j.suggests || []].flat(), requires: [j.requires || []].flat() });
  }
  const out = new Map(), take = id => {
    if (!all.has(id) || out.has(id)) return;
    out.set(id, all.get(id).name);
    for (const [x, t] of all) if (all.get(id).suggests.includes(x) || t.requires.includes(id)) take(x);
  };
  ids.forEach(take);
  // 一套模板最上面那个：沿着「谁推荐它、它要挂在谁下面」往上找到头
  const topOf = id => {
    for (const way = [id]; ;) {
      const ups = [...all].filter(([x, t]) => x !== id && (t.suggests.includes(id) || all.get(id)?.requires.includes(x))).map(([x]) => x);
      const up = ups.find(x => !way.includes(x));
      if (!up) return ups.length ? way.slice(Math.min(...ups.map(x => way.indexOf(x)))).sort()[0] : id;   // 互相推荐的没有最上面那个：固定取名字靠前的
      way.push(id = up);
    }
  };
  return { family: out, names: new Map([...all].map(([id, t]) => [id, t.name])), topOf };
}

export function createDocStats({ home, now = Date.now } = {}) {
  const historyCache = new Map(); // key -> { head, points }
  const snapshotFile = home ? path.join(home, 'doc-sizes.json') : '';

  async function gitHistory(repoDir, prefixRels, unitOf, kindOf, scope) {
    if (!repoDir || !existsSync(path.join(repoDir, '.git'))) return { tracked: new Set(), points: [] };
    const head = (await gitOut(repoDir, ['rev-parse', '--verify', '-q', 'HEAD']) || '').trim();
    if (!head) return { tracked: new Set(), points: [] };
    const prefixes = [...prefixRels].sort();
    const cacheKey = `${repoDir}|${prefixes.join(',')}|${scope}`;   // scope：哪些算哪块，对话增减了要重算
    const cached = historyCache.get(cacheKey);
    if (cached?.head === head) return cached.run;
    // 几处同时问的共用一次；有一步没做成的这次照用、不留着，下回重算
    const entry = { head, run: readHistory(repoDir, head, prefixes, unitOf, kindOf) };
    historyCache.set(cacheKey, entry);
    const got = await entry.run;
    if (!got.whole && historyCache.get(cacheKey) === entry) historyCache.delete(cacheKey);
    return got;
  }
  async function readHistory(repoDir, head, prefixes, unitOf, kindOf) {

    const pathArgs = prefixes.length ? ['--', ...prefixes] : [];
    const trackedOut = await gitOut(repoDir, ['ls-files', '-z', ...pathArgs]);
    const tracked = new Set((trackedOut || '').split('\0').filter(s => MD_RE.test(s)));

    // 只沿主线、按提交进来的日期：支线和变基过的提交各有各的时间，混进来那天的点会是另一条线的内容
    const logArgs = ['log', head, '--first-parent', '--format=%H%x09%cd', '--date=short', ...pathArgs];
    const logOut = await gitOut(repoDir, logArgs);
    const samples = pickDailySamples((logOut || '').split('\n'));

    const got = await mapLimit(samples, 6, async ([date, hash]) => ({ date, out: await gitOut(repoDir, ['ls-tree', '-r', '-l', '-z', hash, ...pathArgs]) }));
    const trees = got.filter(t => t.out != null);   // 没取到的那天不画，不当成 0
    const heads = await headBytes(repoDir, [...new Set(trees.flatMap(t => [...t.out.matchAll(/blob ([0-9a-f]+) +\d+\t[^\0]*SKILL\.md(?=\0|$)/g)].map(m => m[1])))]);
    const points = trees.map(({ date, out }) => ({ date, ...parseLsTree(out, unitOf, kindOf, heads || new Map()) }));
    return { tracked, points, whole: trackedOut != null && logOut != null && !!heads && trees.length === got.length };
  }

  // 改每日记录一个一个来：几段对话同时打开时不互相盖掉；文件坏了就报错、不拿空的盖
  let line = Promise.resolve(), forgetGen = 0;
  const goneAt = new Map();
  const inLine = fn => { const run = line.then(fn); line = run.catch(() => {}); return run; };
  const isBook = v => !!v && typeof v === 'object' && !Array.isArray(v);
  // 彻底删掉的对话：它自己的每日记录、上级本子里它那一块一起清（都按 uid 记）
  const forget = uids => inLine(async () => {
    forgetGen += 1;
    for (const u of uids) goneAt.set(u, forgetGen);
    if (!snapshotFile || !existsSync(snapshotFile)) return;
    const all = await readJsonStrict(snapshotFile, {}, { check: isBook });
    let hit = false;
    for (const u of uids) {
      if (Object.hasOwn(all, u)) { delete all[u]; hit = true; }
      for (const day of Object.values(all).flatMap(b => (isBook(b) ? Object.values(b) : []))) if (isBook(day?.units) && Object.hasOwn(day.units, `c:${u}`)) { delete day.units[`c:${u}`]; hit = true; }
    }
    if (hit) await writeJson(snapshotFile, all);
  });
  // 每日记录：{ 名下: { 日期: { units: { 块: 各类多大 } } } }。少了哪一类的当 0；认不出的那天不画，原样留着
  const isDay = v => isBook(v?.units) && Object.values(v.units).every(isBook);
  const updateLocalSnapshot = (scopeKey, date, cur, snapGen = 0) => inLine(async () => {
    if (!snapshotFile || (goneAt.get(scopeKey) || 0) > snapGen) return {};
    const units = Object.fromEntries(Object.entries(cur?.units || {}).filter(([k]) => !k.startsWith('c:') || (goneAt.get(k.slice(2)) || 0) <= snapGen));
    const clean = { ...cur, units };
    const all = await readJsonStrict(snapshotFile, {}, { check: isBook });
    const book = isBook(all[scopeKey]) ? all[scopeKey] : {};
    if (!isDeepStrictEqual(book[date], clean)) {
      book[date] = clean;
      const keys = Object.keys(book).sort();
      while (keys.length > MAX_LOCAL_DAYS) delete book[keys.shift()];
      all[scopeKey] = book;
      await writeJson(snapshotFile, all);
    }
    return Object.fromEntries(Object.entries(book).filter(([, v]) => isDay(v)));
  });
  const plus = (...list) => Object.fromEntries(Object.keys(zero()).map(k => [k, list.reduce((n, x) => n + (x?.[k] || 0), 0)]));
  // 一块的每日曲线：Git 那部分加个人那部分。两边不是天天都有点：取那天以前最近的一笔；
  // 个人那部分头一笔以前没有记录，照头一笔算（平的），不从 0 突然跳上去
  function seriesOf(unit, points, book, today, tracked, local) {
    const of = units => units?.[unit];
    const git = new Map(points.map(p => [p.date, p])), mine = new Map(Object.entries(book));
    git.set(today, tracked); mine.set(today, local);
    const gitDays = [...git.keys()].sort(), myDays = [...mine.keys()].sort();
    const upTo = (days, d) => { let hit = ''; for (const x of days) { if (x > d) break; hit = x; } return hit; };
    return [...new Set([...(points.length ? gitDays : []), ...myDays])].sort().map(date => {
      const g = git.get(upTo(gitDays, date)), m = mine.get(upTo(myDays, date) || myDays[0]);
      return { date, ...plus(of(g?.units), of(m?.units)) };
    });
  }

  function deltaBefore(series, days) {
    if (series.length < 2) return null;
    const latest = series[series.length - 1];
    const targetMs = Date.parse(`${latest.date}T00:00:00Z`) - days * 86400e3;
    let base = null;
    for (const pt of series) {
      const ms = Date.parse(`${pt.date}T00:00:00Z`);
      if (ms <= targetMs) base = pt;
    }
    if (!base) return null;   // 还没记满这么多天：不拿更近的一天冒充
    return Object.fromEntries(Object.keys(zero()).map(k => [k, latest[k] - base[k]]));
  }

  // root：仓库；home：自己的目录（猫窝是它那段对话的目录，平台另算在仓库里）；name：自己的名字；template：自己用的模板（templates/<名>）；
  // below：下级对话 [{ dir, template }]；hiddenDirs：无痕的，showHidden 时才算；
  // keep：每日记录记在谁名下（对话的 uid，猫窝是 catbox），空的不落盘（无痕对话）
  async function collect({ root = '', home: dir = '', name = '', isPlatform = false, template = '', below = [], hiddenDirs = [], showHidden = false, keep = 'catbox' }) {
    const snapGen = forgetGen;
    const inside = (p, d) => p === d || p.startsWith(d + path.sep);
    const abs = d => path.resolve(d), hiddenAbs = new Set(showHidden ? [] : hiddenDirs.map(abs));
    const repo = root ? abs(root) : '', mine = dir ? abs(dir) : '', kids = [...new Set(below.map(n => abs(n.dir)))];
    const tplDir = repo ? path.join(repo, 'templates') : '';
    const { family, names, topOf } = repo ? await templateFamily(repo, [template, ...below.map(n => n.template)].filter(Boolean)) : { family: new Map(), names: new Map(), topOf: t => t };
    const tpls = isPlatform ? [] : [...family.keys()].map(t => path.join(tplDir, t));
    // 属于哪一块：最里面那段下级对话看它用的模板，模板目录看是哪个模板，别的是本身
    const order = below.map(n => ({ ...n, dir: abs(n.dir) })), deep = [...order].sort((a, b) => b.dir.length - a.dir.length);
    // 一段对话往上找到这次看的范围里最上层那段；看猫窝时归它。一套模板归用着最上面那个模板的那段，没有就看谁用着它自己、谁用着同一套里别的
    const chatTop = n => deep.filter(m => under(n, m)).sort((a, b) => (a.id || a.dir).length - (b.id || b.dir).length)[0] || n;
    const keyOf = n => `c:${n.uid || n.id || n.dir}`;   // 按不变的 uid 认：改名、移动后历史接得上，盘上也不留名字
    const unitOfTop = n => (n.id?.startsWith('catbox.') || (mine && inside(n.dir, mine)) ? 'self' : keyOf(n));
    const userOf = new Map();
    const unitOfTpl = t => {
      if (!isPlatform) return t === template ? 'self' : `t:${t}`;
      if (!userOf.has(t)) { const root = topOf(t), users = [root, t].map(x => n => n.template === x).concat(n => n.template && topOf(n.template) === root).map(f => order.filter(f)).find(l => l.length) || [], top = users.find(n => chatTop(n) === n) || users[0]; userOf.set(t, top ? unitOfTop(chatTop(top)) : 'rest'); }
      return userOf.get(t);
    };
    const under = (n, m) => n !== m && (n.id && m.id ? n.id.startsWith(`${m.id}.`) : inside(n.dir, m.dir));
    const unitOfChat = n => (isPlatform ? unitOfTop(chatTop(n)) : n.template || chatTop(n).template ? unitOfTpl(n.template || chatTop(n).template) : keyOf(chatTop(n)));
    const unitOf = p => {
      const kid = deep.find(n => inside(p, n.dir));
      if (kid) return unitOfChat(kid);
      return tplDir && inside(p, tplDir) ? unitOfTpl(path.relative(tplDir, p).split(path.sep)[0]) : 'self';
    };
    // 去哪些地方找：套在别处里面、从那里走得到的不重复找（对话目录自己叫 build、tools 这类的，从上面走会被跳过，单独走）
    const spots = [...new Set([isPlatform && repo, mine, ...tpls, ...kids].filter(d => d && existsSync(d)))].sort();
    const files = [];
    for (const d of spots.filter(x => !spots.some(y => y !== x && inside(x, y) && !isSkippedPath(toPosix(path.relative(y, x)))) && !hiddenAbs.has(x))) {
      const rel = repo && inside(d, repo) ? toPosix(path.relative(repo, d)) : path.basename(d);
      await walkMarkdown(d, rel, files, hiddenAbs);
    }
    // 是哪一类：对话目录里的是个人的，别的是平台、模板、技能的
    const chatDirs = new Set([mine, ...kids, repo && path.join(repo, 'chats')].filter(Boolean));
    const personal = p => (repo && inside(p, path.join(repo, 'chats'))) || [mine, ...kids].some(d => d && inside(p, d));
    const kindOf = p => {
      if (!personal(p)) return programKind(repo && inside(p, repo) ? path.relative(repo, p) : p);
      const dir = path.dirname(p);
      return path.basename(p) === 'AGENTS.md' && (chatDirs.has(dir) || (path.basename(dir) === '.catbox' && chatDirs.has(path.dirname(dir)))) ? 'mine' : 'notes';
    };
    for (const f of [...files]) {
      f.kind = kindOf(f.abs);
      if (!isSkillFile(f.abs, f.kind)) continue;
      const head = Math.min(f.bytes, indexBytes(await readFile(f.abs, 'utf8').catch(() => '')));
      if (head) { files.push({ ...f, kind: 'index', bytes: head }); f.bytes -= head; }   // 一份拆成两笔：开头算索引，正文算内容
    }
    // 看一段对话时，自己目录里的路径从自己目录写起
    const baseRel = !isPlatform && mine ? (repo && inside(mine, repo) ? toPosix(path.relative(repo, mine)) : path.basename(mine)) : '';
    const repoDir = !isPlatform && mine && existsSync(path.join(mine, '.git')) ? mine : repo && existsSync(path.join(repo, '.git')) ? repo : '';
    const inScope = spots.filter(d => inside(d, repoDir)).map(d => toPosix(path.relative(repoDir, d)));
    const prefixes = isPlatform || repoDir === mine || !inScope.length ? [] : inScope;
    const related = repoDir && (isPlatform || repoDir === mine || prefixes.length);   // 目录在仓库外、也没用模板的，跟这个仓库没关系
    // 历史上的一份算不算、算哪块：在最里面那段对话或模板里看路径跳不跳；无痕的目录不算
    const spotsIn = [...spots].sort((a, b) => b.length - a.length), unitThen = rel => {
      const p = path.join(repoDir, rel), spot = spotsIn.find(d => inside(p, d)) || (isPlatform ? repo : '');
      return !spot || isSkippedPath(toPosix(path.relative(spot, p))) || [...hiddenAbs].some(d => inside(p, d)) ? '' : unitOf(p);
    };
    const { tracked, points } = related ? await gitHistory(repoDir, prefixes, unitThen, rel => kindOf(path.join(repoDir, rel)), [mine, template, ...tpls, ...below.map(n => `${n.id || ''}:${n.uid || ''}:${n.dir}=${n.template || ''}`), ...hiddenAbs].join('|')) : { tracked: new Set(), points: [] };

    const today = todayStr(now), sums = { tracked: {}, local: {} };
    for (const f of files) {
      f.unit = unitOf(f.abs);
      f.tracked = !!related && inside(f.abs, repoDir) && tracked.has(toPosix(path.relative(repoDir, f.abs)));
      addTo(sums[f.tracked ? 'tracked' : 'local'][f.unit] ||= zero(), f.kind, f.bytes);
      if (baseRel && f.path.startsWith(`${baseRel}/`)) f.path = f.path.slice(baseRel.length + 1);
    }
    files.sort((a, b) => b.bytes - a.bytes || a.path.localeCompare(b.path));
    const book = keep ? await updateLocalSnapshot(keep, today, { units: sums.local }, snapGen).catch(e => { console.error(`文档大小没记上：${e.message}`); return {}; }) : {};
    const since = points.length && files.some(f => !f.tracked) ? [...Object.keys(book), today].sort()[0] : '';
    const view = id => {
      const series = seriesOf(id, points, book, today, { units: sums.tracked }, { units: sums.local });
      return { summary: summarize(files.filter(f => f.unit === id)), delta7d: deltaBefore(series, 7), series };
    };
    const titled = id => (id.startsWith('t:') ? names.get(id.slice(2)) || id.slice(2) : id.startsWith('c:') ? deep.find(n => keyOf(n) === id)?.name || '' : '');
    const ids = [...new Set(['self', ...files.map(f => f.unit)])], rank = id => (id === 'self' ? 0 : id === 'rest' ? 2 : 1);
    const units = ids.map(id => ({ id, name: titled(id), ...view(id) })).sort((a, b) => rank(a.id) - rank(b.id) || b.summary.totalBytes - a.summary.totalBytes);
    // since：个人文档从哪天开始有记录
    return { name: name || (isPlatform ? '猫窝' : path.basename(mine)), since, units, files };
  }

  return { collect, forget };
}
