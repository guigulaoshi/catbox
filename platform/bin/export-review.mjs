#!/usr/bin/env node
// 导出测试：把公开仓库导到本机，紧接着审导出的这一份（不审源码），合格了才能上线（catbox-export 技能照它做）。
// 只看会发出去的文件（导出目录里 Git 忽略的不算），先审文件再跑测试，测试在导出目录里生出来的东西不算进去。
// 各步见 core/test-plan.mjs 的 EXPORT_REVIEW；结果记进数据目录的 export-tests.json（chat.json 的 tests 点了 export 的对话在「开发 › 代码」里看）。
//   node platform/bin/export-review.mjs [目标根目录]           全部清单导到目标根目录（不给就是 runtime/oss，公开仓库的本机克隆固定在这）并审
//     --repo <仓库名>   只导、只审这几个（可写几次）
//     --no-ai           不让 Agent 逐文件读（花额度；没改的文件本来就不再问）
//     --no-tests        不跑导出仓库自己的测试（Mac 上和 Windows 实机上都不跑）
//     --no-windows      不到 Windows 实机上跑（没配 runtime/release/windows.json 的本来就跳过）
//     --all-tests       无改动仓库也强制重跑自测（默认只测有改动的仓库，静态扫描仍全仓跑）
// 退出码：全过 0，有一步没过 1。
import '../lib/help.mjs';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { codeStamp, recordTestRun } from '../core/dev.mjs';
import { badFiles, filterByStamp, ownRepo, publishFiles, readExportCache, realLeaks, selectTestRepos, writeExportCache } from '../core/export-review.mjs';
import { EXPORT_REVIEW, setLive, redLine, tally } from '../core/test-plan.mjs';
import { exportPack, findManifests, scan } from './export-oss.mjs';
import { historyScan, ignoreArgs, ignoreFile, mainRoot, missing, scripts, words } from '../test/release/_export.mjs';
import { releaseHome } from '../test/release/_remote.mjs';
import { repoStamp, winCheck } from './win-check.mjs';

const plat = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const root = path.dirname(plat);
const argv = process.argv.slice(2);
const flag = f => argv.includes(f);
const repoArg = argv.flatMap((a, i) => (a === '--repo' && argv[i + 1] ? [argv[i + 1]] : []));
const target = path.resolve(argv.find((a, i) => !a.startsWith('--') && argv[i - 1] !== '--repo') || path.join(mainRoot, 'runtime', 'oss'));
const home = releaseHome();
const cacheFile = path.join(home, 'release', 'export-cache.json');
const cache = readExportCache(cacheFile);
const saveCache = () => writeExportCache(cacheFile, cache);
const started = Date.now(), stamp = codeStamp(root);
let commit = ''; try { commit = execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(); } catch { /* 不是 Git 仓库 */ }
const ignore = existsSync(ignoreFile) ? readFileSync(ignoreFile, 'utf8').split('\n').map(s => s.trim()).filter(s => s && !s.startsWith('#')) : [];

// 跑一条命令，输出照样打出来，回 { code, text }
const sh = (cmd, args, opts = {}) => new Promise(resolve => {
  const out = [];
  const c = spawn(cmd, args, { cwd: plat, windowsHide: true, ...opts, stdio: ['ignore', 'pipe', 'pipe'] });
  c.stdout.on('data', d => { if (!opts.quiet) process.stdout.write(d); out.push(d); });
  c.stderr.on('data', d => { if (!opts.quiet) process.stderr.write(d); out.push(d); });
  c.on('close', code => resolve({ code: code ?? 1, text: Buffer.concat(out).toString('utf8') }));
  c.on('error', e => resolve({ code: 1, text: e.message }));
});
// 外部工具没装就按工具清单装上（要用户自己装的，退出码不是 0，照实报）
const ensure = async id => (await sh(process.execPath, ['bin/tools.mjs', 'ensure', id, '--yes'], { quiet: true })).code === 0;
const show = (list, n = 8) => list.slice(0, n).join('；') + (list.length > n ? ` 等 ${list.length} 处` : '');

const manifests = findManifests().filter(m => m.repo && (!repoArg.length || repoArg.includes(m.repo)));
if (!manifests.length) { console.error(repoArg.length ? `没有叫 ${repoArg.join('、')} 的清单` : '没有导出清单'); process.exit(1); }
const repos = [...new Set(manifests.map(m => m.repo))];
const dirOf = repo => path.join(target, repo);
const files = {};

const run = {
  async export() {
    mkdirSync(target, { recursive: true });
    for (const m of manifests) { const r = exportPack(m, dirOf(m.repo)); console.log(`已导出 ${r.repo}：${r.files} 个文件 → ${r.dest}`); }
    for (const repo of repos) ownRepo(dirOf(repo));
    for (const repo of repos) files[repo] = publishFiles(dirOf(repo));
    return { ok: true, note: repos.map(r => `${r} ${files[r].length} 个文件`).join('，') };
  },
  async files() {
    const bad = repos.flatMap(repo => badFiles(dirOf(repo), files[repo]).map(x => `${repo}/${x.file}（${x.why}）`));
    for (const b of bad) console.log(`  ✖ ${b}`);
    return { ok: !bad.length, note: bad.length ? show(bad) : '' };
  },
  async content() {
    const hits = repos.flatMap(repo => scan(dirOf(repo), { files: files[repo], ignore }).map(x => `${repo}/${x}`));
    for (const h of hits) console.log(`  ✖ ${h}`);
    return { ok: !hits.length, note: hits.length ? show(hits) : '' };
  },
  async words() {
    if (missing()) return { skip: missing() };
    const bad = [];
    for (const repo of repos) if ((await sh(process.execPath, [path.join(scripts, 'leak-scan.mjs'), dirOf(repo), '--words', words, ...ignoreArgs()])).code !== 0) bad.push(repo);
    return { ok: !bad.length, note: bad.length ? `${bad.join('、')} 带出了私人词` : '' };
  },
  async secrets() {
    const lack = [];
    for (const id of ['gitleaks', 'trufflehog']) if (!(await ensure(id))) lack.push(id);
    if (lack.length) return { ok: false, note: `没装 ${lack.join('、')}（node platform/bin/tools.mjs ensure ${lack[0]}）` };
    const hits = [];
    for (const repo of repos) {
      const dir = dirOf(repo), report = path.join(tmpdir(), `gitleaks-${process.pid}-${repo}.json`);
      const gl = await sh('gitleaks', ['dir', '.', '--no-banner', '--redact', '--exit-code', '0', '-f', 'json', '-r', report], { cwd: dir, quiet: true });
      // 扫描器自己没跑成不能当「没命中」
      let list = [];
      try { if (gl.code !== 0) throw new Error(); list = JSON.parse(readFileSync(report, 'utf8')); if (!Array.isArray(list)) throw new Error(); } catch { list = []; hits.push(`${repo} gitleaks 没跑成（退出码 ${gl.code}）`); } finally { rmSync(report, { force: true }); }
      for (const x of realLeaks(list.map(x => ({ ...x, File: String(x.File || '').replace(/^\.\//, '') })), files[repo])) hits.push(`${repo}/${x.file}:${x.line} gitleaks ${x.rule}`);
      const th = await sh('trufflehog', ['filesystem', '.', '--no-update', '--json', '--results=verified,unknown'], { cwd: dir, quiet: true });
      if (th.code !== 0) hits.push(`${repo} trufflehog 没跑成（退出码 ${th.code}）`);
      const keep = new Set(files[repo]);
      for (const line of th.text.split('\n')) {
        let x; try { x = JSON.parse(line); } catch { continue; }
        const f = String(x?.SourceMetadata?.Data?.Filesystem?.file || '').replace(/^\.\//, '');
        if (f && keep.has(f)) hits.push(`${repo}/${f}:${x.SourceMetadata.Data.Filesystem.line || '?'} trufflehog ${x.DetectorName}${x.Verified ? '（真能用）' : ''}`);
      }
    }
    for (const h of hits) console.log(`  ✖ ${h}`);
    return { ok: !hits.length, note: hits.length ? show(hits) : '' };
  },
  async ai() {
    if (flag('--no-ai')) return { skip: '这次没让 Agent 读（--no-ai）' };
    if (!existsSync(path.join(scripts, 'agent-scan.mjs'))) return { skip: '没有导出技能的 agent-scan.mjs' };
    const bad = [], cachePath = path.join(mainRoot, 'runtime', 'release', 'scan-cache.json');
    let useCodex = false;
    const QUOTA_RE = /weekly limit|rate limit|usage limit|hit your|quota/i;
    for (const repo of repos) {
      const scanArgs = codex => [path.join(scripts, 'agent-scan.mjs'), dirOf(repo), ...(codex ? ['--agent', 'codex', '--model', 'gpt-6-luna'] : ['--model', 'sonnet']), '--cache', cachePath, ...ignoreArgs()];
      let r = await sh(process.execPath, scanArgs(useCodex));
      if (!useCodex && r.code === 2 && QUOTA_RE.test(r.text)) {
        useCodex = true;
        console.log(`Claude 额度用尽，改用 Codex（gpt-6-luna）补扫 ${repo}…`);
        r = await sh(process.execPath, scanArgs(true));
      }
      if (r.code === 1) bad.push(`${repo} 有要处理的`);
      else if (r.code !== 0) bad.push(`${repo} 有文件没读成`);
    }
    return { ok: !bad.length, note: bad.join('，') };
  },
  async tests() {
    if (flag('--no-tests')) return { skip: '这次没跑（--no-tests）' };
    if (!existsSync(path.join(scripts, 'test-export.mjs'))) return { skip: '没有导出技能的 test-export.mjs' };
    const all = flag('--all-tests');
    const { changed, skipped } = selectTestRepos(repos, dirOf, { all });
    if (!changed.length) return { skip: '所有仓库均无改动，跳过' };
    const stamps = Object.fromEntries(changed.map(r => [r, repoStamp(dirOf(r))]));
    const { todo, reused } = filterByStamp(changed, stamps, cache.tests, { all });
    for (const r of reused) console.log(`  ✔ ${r}：内容未变且已测过，跳过`);
    const bad = [];
    // Git 不许往导出目录外面找，测的跟别人克隆下来的一样
    const env = { ...process.env, GIT_CEILING_DIRECTORIES: target };
    for (const repo of todo) {
      if ((await sh(process.execPath, [path.join(scripts, 'test-export.mjs'), dirOf(repo)], { env })).code === 0) {
        if (stamps[repo]) { cache.tests[repo] = stamps[repo]; saveCache(); }
      } else bad.push(repo);
    }
    const notes = [];
    if (todo.length && (skipped.length || reused.length)) notes.push(`仅测：${todo.join('、')}`);
    if (reused.length) notes.push(`沿用已测：${reused.join('、')}`);
    return { ok: !bad.length, note: bad.length ? `${bad.join('、')} 自己的测试没全过` : notes.join('；') };
  },
  // 测的是 Git 签出的样子（换行照那台 Windows 的 Git 设置）：导出目录要是 Git 仓库
  async windows(log = console.log) {
    if (flag('--no-tests')) return { skip: '这次没跑（--no-tests）' };
    if (flag('--no-windows')) return { skip: '这次没跑（--no-windows）' };
    const all = flag('--all-tests');
    const { changed, skipped } = selectTestRepos(repos, dirOf, { all });
    if (!changed.length) return { skip: '所有仓库均无改动，跳过' };
    const dirs = changed.map(dirOf).filter(d => existsSync(path.join(d, '.git')));
    if (!dirs.length) return { skip: '导出目录不是 Git 仓库' };
    const stamps = {};
    for (const d of dirs) stamps[path.basename(d)] = repoStamp(d);
    for (const n of ['catbox', 'cupcat']) {
      if (!stamps[n] && existsSync(path.join(target, n, '.git'))) stamps[n] = repoStamp(path.join(target, n));
    }
    const r = await winCheck(dirs, { log, stamps, passed: all ? {} : cache.windows });
    if (r.skipped) return { skip: r.skipped };
    let updated = false;
    for (const x of r.results) if (x.ok && x.stamp && cache.windows[x.name] !== x.stamp) { cache.windows[x.name] = x.stamp; updated = true; }
    if (updated) saveCache();
    const bad = r.results.filter(x => !x.ok).map(x => `${x.name}（${x.note}）`);
    const reused = r.results.filter(x => x.ok && x.note === '这份已经测过、全过').map(x => x.name);
    const notes = [];
    if (skipped.length) notes.push(`仅测有改动：${changed.join('、')}`);
    if (reused.length) notes.push(`沿用已测：${reused.join('、')}`);
    return { ok: r.ok, note: bad.length ? `${bad.join('、')} 在 Windows 上没全过` : notes.join('；') };
  },
  async history() {
    if (missing()) return { skip: missing() };
    const res = await historyScan(repos);
    const bad = res.filter(r => !r.skipped && !r.ok).map(r => r.repo), none = res.filter(r => r.skipped).map(r => r.repo);
    if (none.length === res.length) return { skip: '本机还没有要推的公开仓库克隆' };
    return { ok: !bad.length, note: bad.length ? `${bad.join('、')} 的历史里有要处理的` : none.length ? `${none.join('、')} 本机没有克隆，没查` : '' };
  },
};

const results = [];
const unlive = () => setLive(home, 'export', null);
process.once('exit', unlive);
for (const sig of ['SIGINT', 'SIGTERM']) process.once(sig, () => process.exit(130));
const execStep = async (c, ...args) => {
  const t0 = Date.now();
  let r;
  try { r = await run[c.id](...args); } catch (e) { r = { ok: false, note: e.message }; }
  return { id: c.id, name: c.name, ok: !r.skip && !!r.ok, skipped: !!r.skip, note: r.skip || r.note || '', durationMs: Date.now() - t0 };
};
for (let i = 0; i < EXPORT_REVIEW.length; i++) {
  const c = EXPORT_REVIEW[i];
  // 本机导出自测与 Windows 实机自测在两台独立机器上并行跑，缩短总耗时；前面红线检查没过则直接跳过（fail-fast）
  if (c.id === 'tests' && EXPORT_REVIEW[i + 1]?.id === 'windows') {
    const w = EXPORT_REVIEW[++i];
    if (redLine(results)) {
      results.push({ id: c.id, name: c.name, ok: false, skipped: true, note: '前面检查未过，跳过', durationMs: 0 });
      results.push({ id: w.id, name: w.name, ok: false, skipped: true, note: '前面检查未过，跳过', durationMs: 0 });
      continue;
    }
    console.log(`\n=== ${c.name}（与 ${w.name} 并行） ===`);
    setLive(home, 'export', `${c.name}、${w.name}`, { steps: results });
    const winLogs = [];
    const [tr, wr] = await Promise.all([execStep(c), execStep(w, line => winLogs.push(line))]);
    console.log(`\n=== ${w.name} ===`);
    if (winLogs.length) console.log(winLogs.join('\n'));
    results.push(tr, wr);
    continue;
  }
  console.log(`\n=== ${c.name} ===`);
  setLive(home, 'export', c.name, { steps: results });
  const res = await execStep(c);
  results.push(res);
  // 导出都没成，后面审不了
  if (c.id === 'export' && !res.ok) break;
}
unlive();
const { pass, fail, skipped, ok, failed, code } = tally(results);
const entry = { at: started, stamp, commit, durationMs: Date.now() - started, ok, pass, fail, skipped, ...(repoArg.length || flag('--no-ai') || flag('--no-tests') || flag('--no-windows') ? { partial: true } : {}), repos, target, steps: results, failed, platform: process.platform };
await recordTestRun(path.join(home, 'export-tests.json'), entry);
console.log(`\n导出测试：${results.map(r => `${r.ok ? '✔' : r.skipped ? '﹣' : '✖'} ${r.name}${r.note ? `（${r.note}）` : ''}`).join('\n          ')}\n过了 ${pass}，没过 ${fail}，跳过 ${skipped}，用了 ${Math.round(entry.durationMs / 60000)} 分钟；导出在 ${target}`);
process.exit(code);
