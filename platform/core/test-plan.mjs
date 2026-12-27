// 测试四类里提交、推送两类的自动测试怎么分、怎么排、提交时挑哪些推送档测试一起跑：
//   提交档 test/*.test.mjs（不带 .push 的），推送档 test/*.push.test.mjs；
//   各文件上次花了多久记在 test-durations.json，提交档按从长到短排（长的先开跑，总时间最短）；
//   推送档每个文件碰过哪些源文件记在 test-touch.json（推送档跑的时候记），提交时拿改动的文件去对，对上的推送档测试一起跑、不计时。
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { renameRetrySync } from '../lib/portable.mjs';

// 提交档核心那批超过这么多就要优化，优化到 GOAL 以下为止
export const COMMIT_LIMIT_MS = 130_000;
export const COMMIT_GOAL_MS = 120_000;

// 提交档核心那批「最近用多久」：最近三次不忙时（开跑时一分钟负载不超过 CPU 数）跑的中位数；没有不忙时跑的回 null
export function calmMedian(runs, cpus = availableParallelism()) {
  const calm = runs.filter(r => r.durationMs && r.load != null && r.load <= cpus).slice(0, 3).map(r => r.durationMs).sort((a, b) => a - b);
  return calm.length ? calm[Math.floor(calm.length / 2)] : null;
}

export const isPushTest = f => f.endsWith('.push.test.mjs');

// 当前分支相对 main（含工作区未提交改动）在 dir 目录下的补丁指纹：无冲突 rebase main 后指纹不变，免重跑提交档；改了代码或解冲突改了内容指纹就变
// 这个目录的测试管到哪些代码：平台的测试还守着共用技能、总规范和钩子（改了技能也得重跑），模板只管自己。
// top 是仓库根，rel 是目录相对它的路径；回相对仓库根的路径，指纹、改动补丁、要不要跑测试都用这一份
export const PLATFORM_COVER = ['platform', 'skills', 'AGENTS.md', 'DESIGN.md', '.githooks'];
export const coverOf = (top, rel) => (rel === 'platform' ? PLATFORM_COVER.filter(p => existsSync(path.join(top, p))) : [rel || '.']);
export const platformTouched = files => files.some(f => PLATFORM_COVER.some(p => f === p || f.startsWith(`${p}/`)));

// 对话服务（chat-server.mjs）直接、间接引到的平台文件：改到任何一个，只重启主服务它还在跑旧代码
export function chatServerFiles(platDir) {
  const seen = new Set(), queue = [path.join(platDir, 'chat-server.mjs')];
  while (queue.length) {
    const file = queue.pop();
    if (seen.has(file) || !existsSync(file)) continue;
    seen.add(file);
    for (const m of readFileSync(file, 'utf8').matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*)['"](\.\.?\/[^'"]+)['"]/g)) queue.push(path.resolve(path.dirname(file), m[1]));
  }
  return new Set([...seen].map(f => `platform/${path.relative(platDir, f).split(path.sep).join('/')}`));
}

// 一批步骤跑完：各多少、算不算过、退出码（跳过的不算没过）
export function tally(results) {
  const bad = results.filter(r => !r.ok && !r.skipped);
  return { pass: results.filter(r => r.ok).length, fail: bad.length, skipped: results.filter(r => r.skipped).length, ok: !bad.length, failed: bad.map(r => r.name), code: bad.length ? 1 : 0 };
}
// 推送档测完能不能给 Windows 实机换装：整档跑的、本机几步都没挂
export const mayDeploy = ({ only = [], results = [] }) => !only.length && tally(results).ok;
// 导出测试的红线几步（文件、凭据、私人词、密钥、逐文件）有没过的：后面费时间的自测不跑
export const redLine = results => results.some(r => ['files', 'content', 'words', 'secrets', 'ai'].includes(r.id) && !r.ok && !r.skipped);

export function patchStamp(dir) {
  const git = (...a) => {
    try { return execFileSync('git', ['-C', dir, '-c', 'core.quotePath=false', ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true, maxBuffer: 64 << 20 }); }
    catch { return ''; }
  };
  const top = git('rev-parse', '--show-toplevel').trim();
  if (!top) return '';
  const cover = coverOf(top, git('rev-parse', '--show-prefix').trim().replace(/\/+$/, ''));
  const branch = git('rev-parse', '--abbrev-ref', 'HEAD').trim();
  const base = (branch && branch !== 'main' ? git('merge-base', 'HEAD', 'main').trim() : '') || 'HEAD';
  const whole = (...a) => git('-C', top, ...a);
  const diff = whole('diff', '--no-color', '--no-ext-diff', base, '--', ...cover);
  const untracked = whole('ls-files', '--others', '--exclude-standard', '--', ...cover).split('\n').filter(Boolean).sort();
  if (!diff && !untracked.length) return '';
  const h = createHash('sha256').update(diff);
  for (const f of untracked) {
    h.update(`\0${f}\0`);
    try { h.update(readFileSync(path.join(top, f))); } catch { /* 忽略不可读文件 */ }
  }
  return h.digest('hex').slice(0, 16);
}

// 是不是在工作树（<根>/.worktrees/<名>/platform）里跑测试：工作树还没合回 main，半路失败不写进 main 的测试柱状图，通过的先暂存，worktree-done 合回 main 才入账
export const inWorktree = plat => path.basename(path.dirname(path.dirname(path.resolve(plat)))) === '.worktrees';
const pendingFile = home => path.join(home, 'dev-tests-pending.json');
export function savePendingRun(home, file, entry) {
  if (!entry?.ok || !entry.stamp) return;
  const all = readJsonSync(pendingFile(home), {});
  const list = (Array.isArray(all[file]) ? all[file] : []).filter(r => r?.stamp && r.stamp !== entry.stamp && (!entry.patch || r.patch !== entry.patch));
  list.unshift(entry);
  all[file] = list.slice(0, 10);
  try { writeFileSync(pendingFile(home), JSON.stringify(all)); } catch { /* 暂存失败只会导致并树时重跑 */ }
}
export function findPendingRun(home, file, stamp, { tier = 'commit', patch = '' } = {}) {
  if (!stamp && !patch) return null;
  const list = readJsonSync(pendingFile(home), {})[file];
  if (!Array.isArray(list)) return null;
  const matchTier = r => r?.ok && (tier === 'push' ? r.tier === 'push' : r.tier !== 'push');
  return (stamp && list.find(r => matchTier(r) && r.stamp === stamp))
    || (patch && list.find(r => matchTier(r) && r.patch && r.patch === patch))
    || null;
}
export function consumePendingRun(home, file, stamp, patch = '') {
  if (!stamp && !patch) return;
  const all = readJsonSync(pendingFile(home), {});
  if (!Array.isArray(all[file])) return;
  all[file] = all[file].filter(r => (!stamp || r?.stamp !== stamp) && (!patch || r?.patch !== patch));
  if (!all[file].length) delete all[file];
  try { writeFileSync(pendingFile(home), JSON.stringify(all)); } catch { /* 清理失败不影响 */ }
}

// 正在跑的测试：tests-live.json 按档记 { pid, at, doing, steps?, chat? }（doing 是正在测的几样，steps 是已跑完的各步，chat 是起这次测试的对话编号），跑完摘掉；测试页拿它画「正在测」与可点击详情，对话页拿它显示「测试中」底条，进程没了的不算
// 键：平台的是档编号（commit、push），模板的是 tpl:<模板>:<档>，单跑某几条测试是 run:<pid>
const liveFile = home => path.join(home, 'tests-live.json');
export function setLive(home, key, doing, { chat = process.env.CATBOX_EDIT_ID || '', steps } = {}) {
  const all = readJsonSync(liveFile(home), {});
  // 只摘自己记的：别的工作树同时在跑同一档时，先跑完的不能把后跑的那条删掉
  if (doing == null) { if (all[key]?.pid === process.pid) delete all[key]; }
  else {
    const prev = all[key]?.pid === process.pid ? all[key] : null;
    all[key] = {
      pid: process.pid,
      at: prev ? prev.at : Date.now(),
      doing: [].concat(doing),
      ...(chat ? { chat } : {}),
      ...(Array.isArray(steps) ? { steps } : prev?.steps ? { steps: prev.steps } : {}),
    };
  }
  try { writeWhole(liveFile(home), JSON.stringify(all)); } catch { /* 记不下只是测试页看不到正在测什么 */ }
}
export const readLive = (home, isAlive) => Object.fromEntries(Object.entries(readJsonSync(liveFile(home), {})).filter(([, v]) => v?.pid && isAlive(v.pid)));

// 优化的「审代码」那步先跑的两项（bin/export-checks.mjs 照这里的名字报各步）
export const EXPORT_CHECKS = [
  { id: 'i18n', name: '英文界面巡检', desc: '临时实例里各系统页面切英文，拦残留中文、按钮折行和横向溢出' },
  { id: 'probe', name: '攻击测试', desc: '另起一套开着外面的口，从局域网试未授权访问' },
];
// 导出测试：每次导出公开仓库就跑（bin/export-review.mjs），审的是导出到本机的那一份；只看会发出去的文件（Git 忽略的不算）
export const EXPORT_REVIEW = [
  { id: 'export', name: '导出', desc: '按各 oss.json 把公开仓库导到本机' },
  { id: 'files', name: '不该带的文件', desc: '钥匙、签名、数据库、视频、模型、个人数据目录、超过 5 MB 的文件' },
  { id: 'content', name: '本机路径与凭据', desc: '本机用户目录、个人邮箱、私钥、常见令牌和凭据字段' },
  { id: 'words', name: '私人词', desc: '私人词表逐字查，和私人资料对照列出可疑词组' },
  { id: 'secrets', name: '密钥扫描', desc: 'gitleaks 和 trufflehog 查各种密钥格式' },
  { id: 'ai', name: '逐文件审查', desc: 'Agent 把每个文件读一遍，找真人名字、地点、账号、私人链接、安全漏洞（没改的文件不再问）' },
  { id: 'tests', name: '导出仓库自测', desc: '导出的每个仓库自己的测试全过' },
  { id: 'windows', name: 'Windows 实机自测', desc: '导出的每个仓库原样搬到配好 SSH 的 Windows 电脑上，照新用户签出的样子把自己的测试再跑一遍（没配就跳过）' },
  { id: 'history', name: '上线仓库历史', desc: '本机要推的公开仓库全部分支、标签、作者、提交说明里没有私人词和密钥' },
];
export const checkName = id => EXPORT_CHECKS.find(c => c.id === id).name;
export function listTests(plat) {
  const all = readdirSync(path.join(plat, 'test')).filter(f => f.endsWith('.test.mjs')).sort();
  return { commit: all.filter(f => !isPushTest(f)), push: all.filter(isPushTest) };
}

// 别的进程同时在读：整份换上，读不到半截（读到半截会当成空的，写回去就把别人记的全丢了）
const writeWhole = (file, text) => { const tmp = `${file}.${process.pid}.tmp`; writeFileSync(tmp, text); try { renameRetrySync(tmp, file); } catch (e) { rmSync(tmp, { force: true }); throw e; } };
const readJsonSync = (file, dflt) => { try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return dflt; } };

// 上次各文件的耗时（毫秒），没记过的排在最前（不知道多久，先开跑最稳）
export function orderByDuration(files, durations = {}) {
  const ms = f => (durations[f] == null ? Infinity : durations[f]);
  return [...files].sort((a, b) => ms(b) - ms(a) || a.localeCompare(b));
}
export const readDurations = home => readJsonSync(path.join(home, 'test-durations.json'), {});
// keep 给了就只留现在还在的测试文件（改名、删掉的不留着）
export function saveDurations(home, add, keep = null) {
  mkdirSync(home, { recursive: true });
  const file = path.join(home, 'test-durations.json');
  const all = { ...readJsonSync(file, {}), ...add };
  if (keep) for (const k of Object.keys(all)) if (!keep.includes(k)) delete all[k];
  writeWhole(file, JSON.stringify(all, null, 1));
}

// 这次改了哪些文件哪几行（相对仓库根目录 → [[起, 止], …] 按改之前的行号，整个文件算的写 true）：
// 分支相对 main 的改动加上还没提交的；在 main 上就只看没提交的。新文件、二进制、改名的整个算
export function changedLines(dir) {
  const git = (...a) => { try { return execFileSync('git', ['-C', dir, '-c', 'core.quotePath=false', ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true, maxBuffer: 64 << 20 }); } catch { return ''; } };
  if (!git('rev-parse', '--show-toplevel').trim()) return {};
  const branch = git('rev-parse', '--abbrev-ref', 'HEAD').trim();
  const base = (branch && branch !== 'main' ? git('merge-base', 'HEAD', 'main').trim() : '') || 'HEAD';
  const out = {};
  const add = (f, r) => { if (out[f] === true) return; if (r === true) out[f] = true; else (out[f] ||= []).push(r); };
  // 跟基点比（含工作区里没提交的）：-U0 的 @@ -起,行数 @@ 是改之前的行号
  let file = '';
  for (const l of git('diff', '-U0', '--no-color', '--no-ext-diff', base).split('\n')) {
    let m;
    if ((m = /^diff --git a\/(.+?) b\/(.+)$/.exec(l))) { file = m[1]; if (m[1] !== m[2]) { add(m[1], true); add(m[2], true); } continue; }
    if (/^(new|deleted) file mode|^Binary files/.test(l)) { add(file, true); continue; }
    if ((m = /^@@ -(\d+)(?:,(\d+))? \+/.exec(l))) {
      const st = Number(m[1]), n = m[2] == null ? 1 : Number(m[2]);
      // 只加不删的（n = 0）：插在第 st 行后面，算前后两行
      add(file, n ? [st, st + n - 1] : [Math.max(1, st), st + 1]);
    }
  }
  for (const l of git('ls-files', '--others', '--exclude-standard').split('\n')) if (l) add(l, true);
  return out;
}

// 挑出要跟着提交档一起跑的推送档测试：自己改了的，或者跑到过的行这次改了的
const overlap = (a, b) => a === true || b === true || a.some(([x, y]) => b.some(([p, q]) => x <= q && p <= y));
export function affectedPushTests(pushFiles, changed, touch = {}, platRel = 'platform') {
  return pushFiles.filter(f => changed[`${platRel}/test/${f}`] || Object.entries(touch[f] || {}).some(([src, lines]) => changed[src] && overlap(changed[src], lines)));
}
export const readTouch = home => readJsonSync(path.join(home, 'test-touch.json'), {}).files || {};
export function saveTouch(home, files) {
  mkdirSync(home, { recursive: true });
  const file = path.join(home, 'test-touch.json');
  const old = readJsonSync(file, {}).files || {};
  writeWhole(file, JSON.stringify({ at: Date.now(), files: { ...old, ...files } }));
}

// 一个脚本的 V8 覆盖率（functions[].ranges，后面的、里层的盖过前面的）→ 真跑到的行 [[起, 止], …]
export function coveredLines(source, functions) {
  const n = source.length, cnt = new Uint32Array(n + 1);
  const ranges = functions.flatMap(fn => fn.ranges || []).sort((a, b) => a.startOffset - b.startOffset || b.endOffset - a.endOffset);
  for (const r of ranges) cnt.fill(r.count > 0 ? 1 : 0, Math.max(0, r.startOffset), Math.min(n, r.endOffset));
  const lines = [];
  let line = 1, hit = false;
  for (let i = 0; i <= n; i++) {
    if (i < n && cnt[i] && !/\s/.test(source[i])) hit = true;
    if (i === n || source[i] === '\n') {
      if (hit) { const last = lines.at(-1); if (last && last[1] === line - 1) last[1] = line; else lines.push([line, line]); }
      line++; hit = false;
    }
  }
  return lines;
}

// 从 NODE_V8_COVERAGE 目录和 _touch.mjs 记下的读文件清单里算出这个测试碰过的源文件（相对仓库根目录 → 跑到的行，整个文件算的写 true）：
// 脚本按真跑到的行记；读过的页面文件（html/js/css 等，发给浏览器的）整个算
export function touchedFiles(covDir, readLog, root) {
  const hit = {};
  const rel = abs => {
    const r = path.relative(root, abs).split(path.sep).join('/');
    return r && !r.startsWith('..') && !path.isAbsolute(r) && !/(^|\/)(node_modules|test)\//.test(r) ? r : '';
  };
  if (readLog && existsSync(readLog)) for (const l of readFileSync(readLog, 'utf8').split('\n')) { const r = l && rel(l); if (r) hit[r] = true; }
  if (covDir && existsSync(covDir)) {
    for (const f of readdirSync(covDir).filter(x => x.endsWith('.json'))) {
      const data = readJsonSync(path.join(covDir, f), {});
      for (const s of data.result || []) {
        if (!String(s.url).startsWith('file:')) continue;
        let abs; try { abs = fileURLToPath(s.url); } catch { continue; }
        const r = rel(abs);
        if (!r || hit[r] === true) continue;
        let src; try { src = readFileSync(abs, 'utf8'); } catch { continue; }
        const lines = coveredLines(src, s.functions || []);
        if (!lines.length) continue;
        // 几个进程都载入过同一个文件：并起来
        const all = [...(hit[r] || []), ...lines].sort((a, b) => a[0] - b[0]), merged = [];
        for (const [x, y] of all) { const last = merged.at(-1); if (last && x <= last[1] + 1) last[1] = Math.max(last[1], y); else merged.push([x, y]); }
        hit[r] = merged;
      }
    }
  }
  return hit;
}

// 配了测试的模板（template.json 的 test）：各测各的。command 是提交档，push 是推送档（没写就同 command）；
// cwd 里的 {template} 换成模板目录（用了 {dir} 这类跟对话走的不算模板自己的测试，跳过）。记录在数据目录 dev-tests/<模板>.json
export function templateTests(root) {
  const dir = path.join(root, 'templates');
  const out = [];
  let names = [];
  try { names = readdirSync(dir).sort(); } catch { return out; }
  for (const name of names) {
    const tpl = readJsonSync(path.join(dir, name, 'template.json'), null);
    const t = tpl?.test;
    if (!t) continue;
    const spec = typeof t === 'string' ? { command: t } : t;
    const tdir = path.join(dir, name);
    const cwd = String(spec.cwd || '{template}');
    if (!spec.command || /\{(?!template\})[^}]+\}/.test(cwd + spec.command)) continue;
    out.push({ template: name, name: tpl.name || name, dir: tdir, cwd: path.resolve(cwd.replace(/\{template\}/g, tdir)), command: spec.command, push: spec.push || spec.command, file: `dev-tests/${name}.json` });
  }
  return out;
}
// 这次改动碰到了哪些模板（templates/<名>/ 下有改动的）
export const changedTemplates = changed => [...new Set(Object.keys(changed).map(f => /^templates\/([^/]+)\//.exec(f)?.[1]).filter(Boolean))];
