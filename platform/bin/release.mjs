#!/usr/bin/env node
// 发布：把要公开的仓库从一个锁定的提交导出、审完、推上 GitHub。人只做两件事：说「上线」（锁哪个提交）和确认推送。
//   node platform/bin/release.mjs [status] [--json]      本机导出克隆和 GitHub 上各到哪一版、最近一次导出锁的哪个提交、正在导出没有
//   node platform/bin/release.mjs export [--at <提交>]    锁住那个提交（默认上次推送到私有总仓库的那个；紧急上线才写 --at main）在独立工作树里导出到 runtime/oss/<仓库>，
//                                                        跑完整导出测试（export-review.mjs），结果记进 runtime/release/state.json；
//                                                        main 上还没推送的、之后再多出来的提交都不带。--no-ai 不让 Agent 逐文件读；
//                                                        导出测试含 Windows 实机自测（win-check.mjs，没配就跳过，--no-windows 不跑）
//   node platform/bin/release.mjs publish [--version vX.Y.Z] [--yes]
//                                                        上次导出整轮全过才往下：先合线上改动；有改动的仓库提交、打附注标签
//                                                        （每个有改动的仓库按自己的上一版加 0.0.1，没改动的不发）；候选版先推到临时分支 release-check/<版本>，
//                                                        GitHub 上 Mac 和 Windows 全过（core/release-ci.mjs）才推主分支和标签，没过就什么都不发；带安卓 App 的打同一把钥匙签的
//                                                        CatBox.apk 传到 Release；最后从 GitHub 全新克隆再扫一遍。中断后用同一版本继续。不带 --yes 只列要做什么
//   node platform/bin/release.mjs abort                  放弃没发完的这一版（比如安卓包一直打不出来）：只改本机状态、收掉临时检查分支，
//                                                        不推送、不删线上别的东西；之后重新 export
// export、publish、abort 同时只跑一个
// 发版说明：export 整轮全过后，给每个有改动的仓库写 runtime/release/notes/<仓库>.src.md（上次发版到这次之间改到它的私有提交说明）；
// Agent 照它写给用户看的 <仓库>.md（中英文：新功能、修好的问题、升级要注意的，不带内部细节），publish 时列出来给人确认、过私人词，发到 Release 上。没写的仓库不推
// 导出克隆缺了就从 GitHub 克隆（origin 照别的克隆的 owner 推）；克隆里的提交身份用 GitHub noreply。
import '../lib/help.mjs';
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { linkDirSync } from '../lib/os.mjs';
import { readJson, writeJson } from '../lib/agent/jsonfile.mjs';
import { renameRetrySync } from '../lib/portable.mjs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { abortPending, lastPushed, releaseLock, failedPart, githubSlug, nextVersion, noteSources, notesProblem, parseVersion, prepareClone, releaseStatus, tagHeads, untestedMerge, verifyCloneFiles } from '../core/release.mjs';
import { checkFirst, dropCheck } from '../core/release-ci.mjs';
import { winCheck } from './win-check.mjs';
import { findManifests } from './export-oss.mjs';
import { mainRoot, scripts, words, ignoreArgs, missing } from '../test/release/_export.mjs';
import { releaseHome } from '../test/release/_remote.mjs';

const plat = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const cmd = argv[0] && !argv[0].startsWith('--') ? argv[0] : 'status';
const flag = f => argv.includes(f);
const opt = f => { const i = argv.indexOf(f); return i >= 0 ? argv[i + 1] : undefined; };
const home = releaseHome();
const stateFile = path.join(home, 'release', 'state.json');
const clones = path.join(mainRoot, 'runtime', 'oss');
const freeze = path.join(mainRoot, '.worktrees', 'release-freeze');
const manifests = findManifests(mainRoot).filter(m => m.repo);
const repos = [...new Set(manifests.map(m => m.repo))];
const notesDir = path.join(home, 'release', 'notes');
const notesFile = r => path.join(notesDir, `${r}.md`);

const readState = () => { try { return JSON.parse(readFileSync(stateFile, 'utf8')); } catch { return {}; } };
const writeState = s => {
  mkdirSync(path.dirname(stateFile), { recursive: true });
  const temp = `${stateFile}.${process.pid}.tmp`;
  try { writeFileSync(temp, `${JSON.stringify(s, null, 2)}\n`); renameRetrySync(temp, stateFile); }
  finally { rmSync(temp, { force: true }); }
};
const git = (dir, ...args) => execFileSync('git', ['-C', dir, '-c', 'core.quotePath=false', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const tryGit = (dir, ...args) => { try { return git(dir, ...args); } catch { return null; } };
const remoteTags = dir => tagHeads(git(dir, 'ls-remote', 'origin', 'refs/tags/v*'));
// 跑一条命令，输出照样打出来
const sh = (c, args, opts = {}) => new Promise(resolve => {
  const p = spawn(c, args, { stdio: opts.quiet ? ['ignore', 'pipe', 'pipe'] : 'inherit', windowsHide: true, ...opts });
  let text = '';
  p.stdout?.setEncoding('utf8'); p.stderr?.setEncoding('utf8');
  p.stdout?.on('data', d => { text += d; }); p.stderr?.on('data', d => { text += d; });
  p.on('close', code => resolve({ code: code ?? 1, text }));
  p.on('error', e => resolve({ code: 1, text: e.message }));
});
const die = msg => { throw new Error(msg); };
// 真发布的每一次都记下来（各段多久、没成的原因），发完复盘用：core/retro.mjs
const stages = [];
const stage = name => { const now = Date.now(); if (stages.length) stages.at(-1).ms = now - stages.at(-1).at; if (name) stages.push({ name, at: now, ms: 0 }); };
async function journal(fn) {
  const at = Date.now(), file = path.join(home, 'release-runs.json'); let why = '';
  try { await fn(); } catch (e) { why = e.message || String(e); throw e; } finally {
    stage('');
    if (stages.length) {
      const runs = (await readJson(file, {})).runs || [];
      await writeJson(file, { runs: [{ at, durationMs: Date.now() - at, ok: !why, ...(why ? { why: why.slice(0, 600) } : {}), stages: stages.map(({ name, ms }) => ({ name, ms })) }, ...runs].slice(0, 100) });
      if (!why) { console.log('\n=== 复盘 ==='); await sh(process.execPath, [path.join(plat, 'bin', 'retro.mjs'), 'release']); }
    }
  }
}

// 锁定提交的独立工作树：导出和打安卓包都从它来，main 之后再怎么变都不影响
function openFreeze(commit) {
  closeFreeze();
  git(mainRoot, 'worktree', 'add', '-q', '--detach', freeze, commit);
  const nm = path.join(mainRoot, 'platform', 'node_modules');
  if (existsSync(nm)) linkDirSync(nm, path.join(freeze, 'platform', 'node_modules'));
}
function closeFreeze() {
  if (existsSync(freeze)) tryGit(mainRoot, 'worktree', 'remove', '--force', freeze);
  rmSync(freeze, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  tryGit(mainRoot, 'worktree', 'prune');
}

// 缺克隆的从 GitHub 克隆；owner 照已有克隆的 origin 推，一个都没有就问 gh 当前登录的账号
function ensureClones() {
  const owner = repos.map(r => githubSlug(tryGit(path.join(clones, r), 'remote', 'get-url', 'origin'))).find(Boolean)?.split('/')[0]
    || (() => { try { return execFileSync('gh', ['api', 'user', '-q', '.login'], { encoding: 'utf8' }).trim(); } catch { return ''; } })();
  for (const r of repos) {
    const dir = path.join(clones, r);
    if (existsSync(path.join(dir, '.git'))) continue;
    if (!owner) die(`本机没有 ${r} 的克隆，也不知道 GitHub 账号（先 gh auth login）`);
    mkdirSync(clones, { recursive: true });
    const url = `https://github.com/${owner}/${r}.git`;
    try {
      git(clones, 'ls-remote', url);
      git(clones, 'clone', '-q', url, r);
    } catch (e) {
      const err = String(e.stderr || e.message || '');
      if (!/Repository not found/i.test(err)) die(`${r}：连不上线上仓库，没法克隆（${err.trim().split('\n')[0]}）`);
      mkdirSync(dir, { recursive: true }); git(dir, 'init', '-q', '-b', 'main'); git(dir, 'remote', 'add', 'origin', url);
    }
    console.log(`${r}：建了克隆 ${dir}`);
  }
  for (const r of repos) {
    const dir = path.join(clones, r), slug = githubSlug(tryGit(dir, 'remote', 'get-url', 'origin'));
    const login = slug.split('/')[0];
    // 只看克隆自己的设置（--local）：不然读到本机全局的邮箱就不设了，提交带着真邮箱推上公开仓库
    if (login && !tryGit(dir, 'config', '--local', 'user.email')) { git(dir, 'config', 'user.name', login); git(dir, 'config', 'user.email', `${login}@users.noreply.github.com`); }
  }
}

async function status() {
  const s = await releaseStatus({ root: mainRoot, home, repos, clones });
  if (flag('--json')) { console.log(JSON.stringify(s)); return; }
  const f = s.export.frozen;
  if (s.export.live) console.log(`正在导出：${s.export.live.doing.join('、')}`);
  if (f) console.log(`上次导出锁在 ${f.commit.slice(0, 7)}（${f.subject.slice(0, 40)}）：${f.ok == null ? '没跑完' : f.ok ? '整轮全过' : '没全过'}${f.mainAhead ? `；之后 main 又多了 ${f.mainAhead} 个提交（这次不发）` : ''}`);
  for (const r of s.repos) {
    const L = r.local, R = r.remote;
    const syncText = { same: '跟线上一样', pending: `导出了 ${L.pending} 处改动还没发`, ahead: '本机提交了还没推', behind: '线上有本机没有的提交', unknown: '连不上线上', none: '本机没有克隆' }[r.sync];
    console.log(`${r.name.padEnd(10)} 线上 ${R.version || '—'}${R.visibility ? `（${R.visibility === 'public' ? '公开' : '私有'}）` : ''}  本机 ${L.version || '—'}  ${syncText}${r.next ? `，下一版 ${r.next}` : ''}`);
  }
}

async function exportCmd() {
  if (Object.keys(readState().pending || {}).length) die('上次发布还有未完成的仓库：继续发布（publish --yes），或放弃这一版（abort）');
  const at = opt('--at') || lastPushed((...a) => tryGit(mainRoot, ...a)) || die('main 没有推送过的上游，不知道上次推送的是哪个提交：用 --at <提交> 写明');
  const commit = tryGit(mainRoot, 'rev-parse', '--verify', `${at}^{commit}`) || die(`没有这个提交：${at}`);
  const unpushed = Number(tryGit(mainRoot, 'rev-list', '--count', `${commit}..main`)) || 0;
  if (unpushed) console.log(`main 比锁定的提交多 ${unpushed} 个提交，这次不带`);
  if (tryGit(mainRoot, 'status', '--porcelain', '--untracked-files=no')) console.log('提醒：总仓库有没提交的改动，这次不带（只发锁定的提交）');
  ensureClones();
  writeState({ ...readState(), commit, at: Date.now(), ok: null });
  console.log(`锁定 ${commit.slice(0, 7)} ${tryGit(mainRoot, 'log', '-1', '--format=%s', commit)?.slice(0, 60)}`);
  let code;
  try {
    openFreeze(commit);
    ({ code } = await sh(process.execPath, [path.join(freeze, 'platform', 'bin', 'export-review.mjs'), clones, ...['--no-ai', '--no-windows', '--all-tests'].filter(flag)], { cwd: freeze }));
  } finally { closeFreeze(); }
  writeState({ ...readState(), commit, ok: code === 0, done: Date.now() });
  if (code !== 0) die('导出测试没全过（含 Windows 实机自测）：回源码修好合回 main，再只把修复补到锁定的提交上导出（release.mjs export --at <补好的提交>）');
  const st = readState();
  mkdirSync(notesDir, { recursive: true });
  const todo = [];
  for (const r of repos) {
    const dir = path.join(clones, r);
    const n = (tryGit(dir, 'status', '--porcelain') || '').split('\n').filter(Boolean).length;
    console.log(`${r}：${n ? `${n} 处改动待发` : '没有改动'}`);
    if (!n) continue;
    // 发版说明的素材：上次发这个仓库锁的提交到这次之间、改到它的私有提交
    const last = st.releases?.[r];
    const tag = (tryGit(dir, 'tag', '--list', 'v*', '--sort=-v:refname') || '').split('\n')[0];
    const since = !last && tag ? tryGit(dir, 'log', '-1', '--format=%cI', tag) : '';
    const include = manifests.filter(m => m.repo === r).flatMap(m => m.include || []);
    const lines = noteSources({ root: mainRoot, include, from: last?.commit, since, to: commit });
    const stat = tryGit(dir, 'diff', '--shortstat', 'HEAD') || '';
    writeFileSync(path.join(notesDir, `${r}.src.md`), `# ${r}：${last ? `${last.version} 以来` : `${tag || '上一版'} 以来`}的改动素材（私有提交说明，不原样发出去）\n\n${stat.trim()}\n\n${lines.map(l => `- ${l}`).join('\n')}\n`);
    todo.push(r);
  }
  if (todo.length) console.log(`发版说明：照 ${path.relative(mainRoot, notesDir)}/<仓库>.src.md 给 ${todo.join('、')} 各写一份 <仓库>.md（中英文，给用户看：新功能、修好的问题、升级要注意的，不带内部细节）`);
  console.log('整轮全过。写好发版说明、确认后跑 release.mjs publish --yes 推上去');
}

async function publish() {
  const st = readState();
  if (!st.commit || st.ok !== true) die('上次导出没整轮全过（或还没导出）：先跑 release.mjs export');
  const ver = opt('--version') || null;
  ensureClones();
  // 每个仓库先取线上最新的：线上有本机没有的提交（在网页上或别的电脑改的）发之前先合进来，不强推、不丢线上的改动
  const plan = [];
  for (const r of repos) {
    const dir = path.join(clones, r);
    if (tryGit(dir, 'fetch', '-q', '--tags', 'origin') == null) die(`${r}：取不到线上版本，请稍后再试`);
    const publishedTags = remoteTags(dir);
    const resume = st.pending?.[r];
    if (resume && ver && ver !== resume.version) die(`${r}：继续发布请沿用 ${resume.version}`);
    const remote = tryGit(dir, 'rev-parse', '--verify', '-q', 'origin/main');
    const merging = existsSync(path.join(dir, '.git', 'MERGE_HEAD'));
    const dirty = !!tryGit(dir, 'status', '--porcelain');
    const behind = remote && tryGit(dir, 'merge-base', '--is-ancestor', remote, 'HEAD') == null;
    // 线上比上次发布多改了哪些文件：合进来以后要搬回源码，不然以后每次都要再合
    const online = behind ? (tryGit(dir, 'diff', '--name-only', tryGit(dir, 'merge-base', 'HEAD', remote) || remote, remote) || '').split('\n').filter(Boolean) : [];
    const ahead = !remote || tryGit(dir, 'rev-parse', 'HEAD') !== remote;
    // 没改动的仓库不发、不涨号；有改动的按它自己上一版加 0.0.1（--version 指定的话都用它）
    if (resume || dirty || merging || behind || ahead) plan.push({ r, dir, remote, online, resume, version: resume?.version || ver || nextVersion([...publishedTags.keys()]) });
  }
  if (!plan.length) die('导出的仓库都没有改动，不用发');
  for (const x of plan) if (!parseVersion(x.version)) die(`版本号要写成 v主.次.修订：${x.version}`);
  // 发版说明：每个要发的仓库都要有这次导出后写的，过私人词
  const lacking = plan.map(x => [x.r, notesProblem(notesFile(x.r), st.at || 0)]).filter(([, p]) => p);
  if (lacking.length) die(`发版说明还不能用：${lacking.map(([r, p]) => `${r}（${p}）`).join('、')}——照 ${path.relative(mainRoot, notesDir)}/<仓库>.src.md 写 <仓库>.md`);
  const miss = missing();
  if (miss) die(`没法扫描发版说明的私人词（${miss}）：补齐后再发`);
  const scan = mkdtempSync(path.join(tmpdir(), 'catbox-notes-'));
  try {
    for (const x of plan) writeFileSync(path.join(scan, `${x.r}.md`), readFileSync(notesFile(x.r), 'utf8'));
    if ((await sh(process.execPath, [path.join(scripts, 'leak-scan.mjs'), scan, '--words', words, ...ignoreArgs()])).code !== 0) die('发版说明里有私人词：改掉再发');
  } finally { rmSync(scan, { recursive: true, force: true }); }
  console.log(`要发（锁定提交 ${st.commit.slice(0, 7)}）：${plan.map(x => `${x.r} ${x.version}`).join('、')}`);
  for (const x of plan) console.log(`\n── ${x.r} ${x.version} 的发版说明 ──\n${readFileSync(notesFile(x.r), 'utf8').trim()}\n`);
  for (const x of plan.filter(x => x.online.length)) console.log(`  ${x.r}：线上改过 ${x.online.length} 个文件，先合进来（${x.online.slice(0, 6).join('、')}${x.online.length > 6 ? ' 等' : ''}）`);
  if (!flag('--yes')) { console.log('只列了要做什么；确认推送加 --yes'); return; }
  stage('合并和重测');

  const conflicts = [];
  const pending = { ...(st.pending || {}) }, releases = { ...(st.releases || {}) }, ciPassed = { ...(st.ciPassed || {}) };
  const pushed = st.published?.commit === st.commit ? [...(st.published.repos || [])] : [];
  const saveProgress = () => writeState({ ...st, pending, releases, ciPassed, published: { at: Date.now(), commit: st.commit, repos: pushed } });
  const tmp = mkdtempSync(path.join(tmpdir(), 'catbox-release-'));
  const ready = [];
  try {
    for (const { r, dir, version, remote, resume } of plan) {
      const ref = `refs/tags/${version}`;
      const remoteHead = remoteTags(dir).get(version);
      let localHead = tryGit(dir, 'rev-parse', '-q', '--verify', `${ref}^{commit}`);
      let head = resume?.head;
      if (head && ((remoteHead && remoteHead !== head) || (localHead && localHead !== head))) die(`${r} 的 ${version} 已指向别的提交，请先核对发布状态`);
      if (head && !remoteHead && remote && tryGit(dir, 'merge-base', '--is-ancestor', remote, head) == null) {
        if (git(dir, 'rev-parse', 'HEAD') !== head || git(dir, 'status', '--porcelain')) die(`${r}：线上分支更新了，导出克隆也有新改动，请先核对本机状态`);
        if (localHead) git(dir, 'tag', '-d', version);
        delete pending[r];
        saveProgress();
        head = null;
        localHead = null;
      }
      if (!head) {
        if (remoteHead || localHead) die(`${r} 已经有 ${version} 标签了：换个版本号（--version）`);
        const prep = prepareClone(dir, version);
        if (prep.conflicts.length) { conflicts.push(`${r}：${prep.conflicts.join('、')}`); continue; }
        if (prep.online.length) console.log(`${r}：合进了线上改的 ${prep.online.join('、')}——记得搬回源码`);
        if (!prep.push) continue;
        // 导出时测的是合并前的：跟线上合出来的这份先测过再推
        const merged = untestedMerge(dir, st.mergeTested?.[r]);
        if (merged) {
          console.log(`${r}：跟线上的改动合出了新的一份，先测再推`);
          if ((await sh(process.execPath, [path.join(scripts, 'test-export.mjs'), dir], { env: { ...process.env, GIT_CEILING_DIRECTORIES: clones } })).code !== 0) die(`${r}：合进线上改动后自己的测试没全过，没推。修好再发`);
          const w = await winCheck([dir]);
          if (!w.skipped && !w.ok) die(`${r}：合进线上改动后 Windows 实机没全过，没推（${w.results.map(x => x.note).join('；')}）`);
          st.mergeTested = { ...st.mergeTested, [r]: merged };
          saveProgress();
        }
        head = git(dir, 'rev-parse', 'HEAD');
        pending[r] = { version, head };
        saveProgress();
      }
      ready.push({ r, dir, version, head, slug: githubSlug(git(dir, 'remote', 'get-url', 'origin')) });
    }
    // 先在 GitHub 上跑过：几个仓库全过才往下发，有一个没过就谁都不发；已全绿且内容没变的仓库下次直接复用
    stage('等 GitHub 测试');
    const news = ready.filter(x => !remoteTags(x.dir).has(x.version)).map(x => ({ ...x, name: x.r }));
    const checked = await checkFirst(news, { log: m => console.log(m), passed: ciPassed, onPass: (name, key) => { ciPassed[name] = key; saveProgress(); }, gh: async args => { const r = await sh('gh', args, { quiet: true }); if (r.code !== 0) throw new Error(r.text); return r.text; } });
    if (checked.failed) {
      for (const x of news) delete pending[x.r];
      saveProgress();
      if (!Object.keys(pending).length) writeState({ ...readState(), ok: false });
    }
    if (!checked.ok) die(checked.why);

    // 安装包也在推之前打好：打不出来就停，主分支还没动
    stage('打安装包');
    const packs = new Map();
    for (const { r, dir, version, slug } of ready) {
      const view = await sh('gh', ['release', 'view', version, '-R', slug, '--json', 'assets'], { quiet: true });
      const listed = view.code === 0 ? JSON.parse(view.text).assets || [] : [];
      const assets = [];
      if (existsSync(path.join(dir, 'platform', 'android')) && !listed.some(asset => asset.name === 'CatBox.apk')) {
        try {
          openFreeze(st.commit);
          const apk = path.join(tmp, r, 'CatBox.apk');
          mkdirSync(path.dirname(apk), { recursive: true });
          const b = await sh('zsh', [path.join(freeze, 'platform', 'scripts', 'build-android.sh'), '--apk-only', apk], { cwd: freeze });
          if (b.code !== 0 || !existsSync(apk)) die(`${r}：安卓包没打出来，修复后可重跑发布继续 ${version}`);
          assets.push(apk);
        } finally { closeFreeze(); }
      }
      if (!flag('--no-desktop') && existsSync(path.join(dir, 'platform', 'app'))) {
        const wantMac = process.platform === 'darwin' && !listed.some(a => a.name === 'CatBox-macOS-arm64.dmg');
        const wantWin = !listed.some(a => a.name === 'CatBox-Windows-x64.zip');
        if (wantMac || wantWin) {
          const deskOut = path.join(tmp, r, 'desktop');
          const platArg = wantMac && wantWin ? 'all' : wantMac ? 'darwin' : 'win32';
          const d = await sh(process.execPath, [path.join(plat, 'scripts', 'build-release-app.mjs'), '--source', dir, '--out', deskOut, '--platform', platArg, '--version', version]);
          if (d.code !== 0) die(`${r}：桌面发行版没打出来，修复后可重跑发布继续 ${version}`);
          for (const name of ['CatBox-macOS-arm64.dmg', 'CatBox-Windows-x64.zip']) {
            const f = path.join(deskOut, name);
            if (existsSync(f)) assets.push(f);
          }
        }
      }
      packs.set(r, { view, assets });
    }
    stage('推送和建 Release');

    for (const { r, dir, version, head, slug } of ready) {
      const ref = `refs/tags/${version}`;
      const remoteHead = remoteTags(dir).get(version);
      const localHead = tryGit(dir, 'rev-parse', '-q', '--verify', `${ref}^{commit}`);
      if (!remoteHead) {
        if (!localHead) git(dir, 'tag', '-a', version, '-m', version, head);
        const p = await sh('git', ['-C', dir, 'push', '-q', '--atomic', 'origin', `${head}:refs/heads/main`, ref]);
        if (p.code !== 0) die(`${r} 推送失败，可重跑发布继续 ${version}`);
        if (remoteTags(dir).get(version) !== head) die(`${r} 的标签 ${version} 没上去`);
        console.log(`${r}：推上 ${version}`);
      }
      dropCheck(dir, version);
      const { view, assets } = packs.get(r);
      const args = view.code !== 0 ? ['create', version, '-R', slug, '--verify-tag', '--title', version, '--notes-file', notesFile(r), ...assets]
        : assets.length ? ['upload', version, '-R', slug, ...assets] : null;
      if (args && (await sh('gh', ['release', ...args])).code !== 0) die(`${r} 的 Release 没完成，可重跑发布继续 ${version}`);
      delete pending[r];
      delete ciPassed[r];
      releases[r] = { version, commit: st.commit };
      const prev = pushed.findIndex(p => p.name === r);
      if (prev >= 0) pushed.splice(prev, 1);
      pushed.push({ name: r, version });
      saveProgress();
    }
  } finally { rmSync(tmp, { recursive: true, force: true }); }
  stage('从 GitHub 复查');
  if (pushed.length) await verify(pushed.map(p => p.name));
  if (conflicts.length) die(`这几个仓库合并有冲突，没推：\n  ${conflicts.join('\n  ')}\n在 runtime/oss/<仓库> 里解决冲突（git add），再跑 release.mjs publish --yes`);
}

// 推完从 GitHub 全新克隆再扫一遍：私人词、全部历史、文件完整性（推送前刚在 Mac 和 Windows 跑过全套单测，跟线上合出来的也另测过，这里不再重复跑第 4 遍）
async function verify(list = repos) {
  if (missing()) { console.log(`没复查：${missing()}`); return; }
  const tmp = mkdtempSync(path.join(tmpdir(), 'catbox-verify-'));
  const bad = [];
  try {
    for (const r of list) {
      const slug = githubSlug(tryGit(path.join(clones, r), 'remote', 'get-url', 'origin'));
      const dir = path.join(tmp, r);
      if ((await sh('git', ['clone', '-q', `https://github.com/${slug}.git`, dir], { quiet: true })).code !== 0) { bad.push(`${r} 克隆不下来`); continue; }
      const env = { ...process.env, GIT_CEILING_DIRECTORIES: tmp };
      const owner = slug.split('/')[0];
      const checks = [
        ['私人词', [path.join(scripts, 'leak-scan.mjs'), dir, '--words', words, ...ignoreArgs()]],
        ['历史', [path.join(scripts, 'history-scan.mjs'), dir, '--words', words, ...ignoreArgs(), '--allow-author', `${owner} <${owner}@users.noreply.github.com>`]],
      ];
      for (const [name, args] of checks) {
        const c = await sh(process.execPath, args, { quiet: true, env });
        console.log(`${c.code === 0 ? '✔' : '✖'} ${r} ${name}`);
        if (c.code !== 0) { bad.push(`${r} ${name}`); console.log(failedPart(c.text)); }
      }
      const integrity = verifyCloneFiles(path.join(clones, r), dir);
      console.log(`${integrity.ok ? '✔' : '✖'} ${r} 文件完整性（${integrity.count} 个文件）`);
      if (!integrity.ok) {
        bad.push(`${r} 文件完整性`);
        if (integrity.missing.length) console.log(`  缺文件：${integrity.missing.slice(0, 10).join('、')}`);
        if (integrity.extra.length) console.log(`  多文件：${integrity.extra.slice(0, 10).join('、')}`);
        if (integrity.missingKey.length) console.log(`  缺关键文件：${integrity.missingKey.join('、')}`);
      }
    }
  } finally { rmSync(tmp, { recursive: true, force: true }); }
  if (bad.length) die(`从 GitHub 复查没过：${bad.join('、')}`);
  console.log('从 GitHub 全新克隆复查全过');
}

async function abort() {
  const st = readState();
  if (!Object.keys(st.pending || {}).length) die('没有没发完的仓库，不用放弃');
  const { state, done } = abortPending(st, clones);
  for (const x of done) if (!x.online) dropCheck(path.join(clones, x.name), x.version);
  writeState(state);
  for (const x of done) console.log(`${x.name} ${x.version}：已放弃${x.online ? '（标签已经推上线，没有删；它的 Release 和附件可能不全，需要的话在 GitHub 上核对）' : ''}`);
  console.log('要发的话重新跑 release.mjs export');
}

const locked = fn => async () => {
  const unlock = releaseLock(path.join(home, 'release', 'lock'));
  if (!unlock) die('另一个导出或发布正在跑，等它结束再来');
  try { await fn(); } finally { unlock(); }
};
const cmds = { status, export: locked(exportCmd), publish: locked(() => journal(publish)), abort: locked(abort), verify: () => verify(argv.slice(1).filter(a => repos.includes(a)).length ? argv.slice(1).filter(a => repos.includes(a)) : repos) };
try {
  if (!Object.hasOwn(cmds, cmd)) die(`不认识的命令：${cmd}（status / export / publish / abort / verify）`);
  await cmds[cmd]();
} catch (error) {
  console.error(error.message || String(error));
  process.exitCode = 1;
}
