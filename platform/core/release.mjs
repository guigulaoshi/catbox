// 发布状态：要公开的各仓库在本机导出克隆（runtime/oss/<仓库>）和 GitHub 上各到哪一版，最近一次导出锁的是哪个提交、过没过、正在导出没有。
// bin/release.mjs 的 status 和「发布」页（GET /api/dev/release）都用它；只读，不改任何东西。
import { execFile, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { readLive } from './test-plan.mjs';
import { findManifests } from '../bin/export-oss.mjs';

const run = (cmd, args, { cwd, timeout = 20000 } = {}) => new Promise(resolve => {
  execFile(cmd, args, { cwd, timeout, windowsHide: true, maxBuffer: 16 << 20 }, (err, out) => resolve(err ? null : String(out).trim()));
});
const git = (dir, ...args) => run('git', ['-C', dir, ...args]);
const readJson = (f, d) => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return d; } };

// 发版说明的素材：这个仓库上次发版锁的提交（from，没记过就按它线上最新版本的时间 since）到这次锁的提交 to 之间、
// 改到它导出目录（清单 include 的 from）的私有提交说明。说明写得细、带内部细节，只给 Agent 归纳用，不原样发出去
export function noteSources({ root, include, from, since, to }) {
  const range = from ? [`${from}..${to}`] : [to, ...(since ? [`--since=${since}`] : [])];
  try {
    const out = execFileSync('git', ['-C', root, '-c', 'core.quotePath=false', 'log', '--no-merges', '--format=%h %s', ...range, '--', ...include.map(i => i.from)], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 20000, windowsHide: true, maxBuffer: 16 << 20 });
    return out.split('\n').filter(Boolean);
  } catch { return []; }
}
async function noteSourcesAsync({ root, include, from, since, to }) {
  const range = from ? [`${from}..${to}`] : [to, ...(since ? [`--since=${since}`] : [])];
  const out = await run('git', ['-C', root, '-c', 'core.quotePath=false', 'log', '--no-merges', '--format=%h %s', ...range, '--', ...include.map(i => i.from)], { cwd: root, timeout: 20000 });
  return out == null ? null : out.split('\n').filter(Boolean);
}
// 发版说明能不能用：要有、要写在这次导出开始之后（上一版留下的不算），回问题，没问题回 ''
export function notesProblem(file, exportedAt) {
  if (!existsSync(file)) return '还没写发版说明';
  if (statSync(file).mtimeMs < exportedAt) return '发版说明是上次导出前写的，照这次的改动重写';
  if (!readFileSync(file, 'utf8').trim()) return '发版说明是空的';
  return '';
}

// 版本号：v主.次.修订；不是这个样子的标签不算
export function parseVersion(tag) {
  const m = /^v(\d+)\.(\d+)\.(\d+)$/.exec(String(tag || '').trim());
  return m ? m.slice(1).map(Number) : null;
}
const cmp = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
export function latestVersion(tags) {
  const vs = (tags || []).map(t => [t, parseVersion(t)]).filter(([, v]) => v).sort((a, b) => cmp(b[1], a[1]));
  return vs[0]?.[0] || '';
}
// 下一版：给的这些标签里最大的那个加 0.0.1；一个都没有就是 v0.0.1。每个仓库只拿自己的标签算，没改动的仓库不发、不涨号
export function nextVersion(tags) {
  const top = parseVersion(latestVersion(tags));
  return top ? `v${top[0]}.${top[1]}.${top[2] + 1}` : 'v0.0.1';
}

// git ls-remote 可能同时给出附注标签对象和它指向的提交。
export function tagHeads(output) {
  const tags = new Map();
  for (const line of String(output || '').split('\n')) {
    const [head, ref] = line.split('\t');
    if (!ref?.startsWith('refs/tags/')) continue;
    const peeled = ref.endsWith('^{}');
    const version = ref.slice('refs/tags/'.length).replace(/\^\{\}$/, '');
    if (parseVersion(version) && (peeled || !tags.has(version))) tags.set(version, head);
  }
  return tags;
}

// 克隆的 origin 是 GitHub 的话拆出 owner/仓库名
export function githubSlug(url) {
  const m = /github\.com[:/]([^/\s]+)\/([^/\s]+?)(\.git)?\/?$/.exec(String(url || ''));
  return m ? `${m[1]}/${m[2]}` : '';
}

// 本机导出克隆：在哪个提交、最新标签、导出了还没提交的改动有几处
export async function localRepo(dir) {
  if (!existsSync(path.join(dir, '.git'))) return { exists: false, dir };
  const [head, subject, date, tags, status, url] = await Promise.all([
    git(dir, 'rev-parse', 'HEAD'), git(dir, 'log', '-1', '--format=%s'), git(dir, 'log', '-1', '--format=%cI'),
    git(dir, 'tag', '--list', 'v*'), git(dir, 'status', '--porcelain'), git(dir, 'remote', 'get-url', 'origin'),
  ]);
  const version = latestVersion((tags || '').split('\n'));
  return {
    exists: true, dir, head: head || '', subject: subject || '', date: date || '', version,
    atVersion: !!version && (await git(dir, 'rev-parse', `${version}^{commit}`)) === head,
    pending: status ? status.split('\n').filter(Boolean).length : 0,
    slug: githubSlug(url),
  };
}

// GitHub 上的：默认分支在哪个提交、有哪些版本标签（git ls-remote，不要登录）；装了 gh 再带上公开没有、最新 Release 和附件
export async function remoteRepo(dir, slug, { gh = true } = {}) {
  const out = { slug, url: slug ? `https://github.com/${slug}` : '' };
  const ls = await git(dir, 'ls-remote', 'origin', 'HEAD', 'refs/tags/v*');
  if (ls == null) return { ...out, reachable: false };
  const lines = ls.split('\n').filter(Boolean).map(l => l.split('\t'));
  out.reachable = true;
  out.head = lines.find(([, r]) => r === 'HEAD')?.[0] || '';
  const tags = [...tagHeads(ls).keys()];
  out.version = latestVersion(tags);
  out.tags = [...new Set(tags)];
  if (gh && slug) {
    const [view, rel, openRaw, runsRaw] = await Promise.all([
      run('gh', ['repo', 'view', slug, '--json', 'visibility,pushedAt,stargazerCount,forkCount,homepageUrl']),
      run('gh', ['release', 'view', '-R', slug, '--json', 'tagName,publishedAt,assets,url']),
      run('gh', ['api', `repos/${slug}/issues?state=open&per_page=30`]),
      run('gh', ['api', `repos/${slug}/actions/runs?per_page=15`]),
    ]);
    const info = view ? readJsonText(view) : null;
    if (info) Object.assign(out, { visibility: String(info.visibility || '').toLowerCase(), pushedAt: info.pushedAt || '', stars: info.stargazerCount || 0, forks: info.forkCount || 0, homepageUrl: info.homepageUrl || '' });
    const r = rel ? readJsonText(rel) : null;
    if (r) out.release = { tag: r.tagName, at: r.publishedAt, url: r.url, assets: (r.assets || []).map(a => a.name) };
    const open = openRaw ? readJsonText(openRaw) : null;
    if (Array.isArray(open)) {
      const pick = x => ({ number: x.number, title: x.title || '', url: x.html_url || '', user: x.user?.login || '', at: x.created_at || '' });
      out.issues = open.filter(x => !x.pull_request).map(pick);
      out.prs = open.filter(x => !!x.pull_request).map(pick);
    }
    // 发布前在临时分支上试跑、没过的不算线上有问题（那一版没发）
    const runs = runsRaw ? readJsonText(runsRaw)?.workflow_runs?.filter?.(x => !String(x.head_branch || '').startsWith('release-check/') || x.conclusion === 'success') : null;
    if (Array.isArray(runs) && runs.length) {
      const pickRun = x => ({ name: x.name || 'CI', status: x.status || '', conclusion: x.conclusion || '', url: x.html_url || '', branch: x.head_branch || '', event: x.event || '', at: x.updated_at || x.created_at || '' });
      out.ci = pickRun(runs[0]);
      const mainPush = runs.find(x => x.event === 'push');
      if (mainPush && mainPush.id !== runs[0].id) out.mainCi = pickRun(mainPush);
    }
  }
  return out;
}
const readJsonText = s => { try { return JSON.parse(s); } catch { return null; } };

// 汇总各仓库的 GitHub 需关注项（Action items）：CI 失败、CI 待批、未关 Issue、未合 PR
export function collectActions(repos) {
  const out = [];
  for (const r of repos || []) {
    const R = r.remote || {};
    if (R.ci?.conclusion === 'failure') out.push({ kind: 'ci_fail', repo: r.name, title: R.ci.name || 'CI', url: R.ci.url || '', at: R.ci.at || '' });
    else if (R.ci?.conclusion === 'action_required') out.push({ kind: 'ci_approve', repo: r.name, title: R.ci.name || 'CI', url: R.ci.url || '', at: R.ci.at || '' });
    if (R.mainCi?.conclusion === 'failure' && R.mainCi.url !== R.ci?.url) {
      out.push({ kind: 'ci_fail', repo: r.name, title: `${R.mainCi.name || 'CI'} (main)`, url: R.mainCi.url || '', at: R.mainCi.at || '' });
    }
    for (const x of R.issues || []) out.push({ kind: 'issue', repo: r.name, number: x.number, title: x.title, user: x.user, url: x.url, at: x.at });
    for (const x of R.prs || []) out.push({ kind: 'pr', repo: r.name, number: x.number, title: x.title, user: x.user, url: x.url, at: x.at });
  }
  return out;
}

// 全部：repos 是仓库名，clones 是导出克隆的上级目录（runtime/oss），root 是私有总仓库（算导出后 main 又多了几个提交）
// 工作树（.worktrees/<名>）里跑的也找主目录下的导出克隆
export const mainOf = root => (path.basename(path.dirname(root)) === '.worktrees' ? path.dirname(path.dirname(root)) : root);
export async function releaseStatus({ root, home, repos, clones = path.join(mainOf(root), 'runtime', 'oss'), gh = true, alive = () => true, manifests, extraRepos }) {
  const state = readJson(path.join(home, 'release', 'state.json'), {});
  let manifestList = manifests;
  if (!manifestList) {
    try { manifestList = findManifests(root); } catch { manifestList = []; }
  }
  const byRepo = new Map((manifestList || []).map(m => [m.repo, m]));
  const extras = Array.isArray(extraRepos) ? extraRepos : readJson(path.join(home, 'release', 'extra-repos.json'), []);
  const targets = [
    ...repos.map(name => ({ name, dir: path.join(clones, name), standalone: false, webApp: '' })),
    ...(Array.isArray(extras) ? extras : []).filter(x => x?.name && x?.dir && !repos.includes(x.name)).map(x => ({ name: String(x.name), dir: String(x.dir), standalone: true, webApp: String(x.webApp || '') })),
  ];
  const list = await Promise.all(targets.map(async item => {
    const { name, dir, standalone } = item;
    const local = await localRepo(dir);
    const remote = local.exists ? await remoteRepo(local.dir, local.slug, { gh }) : { reachable: false };
    // 本机和线上的关系：same 一致；pending 导出了还没发；ahead 本机提交了还没推；behind 线上有本机没有的提交
    let sync = 'none';
    if (local.exists) {
      if (local.pending) sync = 'pending';
      else if (!remote.reachable || !remote.head) sync = 'unknown';
      else if (remote.head === local.head) sync = 'same';
      else sync = (await git(local.dir, 'merge-base', '--is-ancestor', remote.head, 'HEAD')) != null ? 'ahead' : 'behind';
    }
    // 这个仓库有要发的改动才有下一版，按它自己的标签加 0.0.1
    const next = standalone ? '' : (state.pending?.[name]?.version || (sync === 'pending' || sync === 'ahead' ? nextVersion(remote.reachable ? remote.tags : [local.version]) : ''));
    // 这个仓库的线上版本落后本地私有主分支多少个涉及它导出源的提交
    const m = byRepo.get(name);
    const from = state.releases?.[name]?.commit || '';
    const since = !from && remote.pushedAt ? remote.pushedAt : '';
    const srcNotes = !standalone && m?.include?.length && (from || since)
      ? await noteSourcesAsync({ root, include: m.include, from, since, to: 'main' })
      : null;
    const behindMain = Array.isArray(srcNotes) ? srcNotes.length : null;
    const webApp = item.webApp || remote.homepageUrl || '';
    return { name, local, remote, sync, next, behindMain, ...(standalone ? { standalone: true } : {}), ...(webApp ? { webApp } : {}) };
  }));
  const runs = readJson(path.join(home, 'export-tests.json'), { runs: [] }).runs || [];
  const last = runs[0] ? { at: runs[0].at, ok: !!runs[0].ok, failed: runs[0].failed || [], partial: !!runs[0].partial, commit: runs[0].commit || '' } : null;
  const live = readLive(home, alive).export || null;
  let frozen = null;
  if (state.commit) {
    const [subject, ahead] = await Promise.all([git(root, 'log', '-1', '--format=%s', state.commit), git(root, 'rev-list', '--count', `${state.commit}..main`)]);
    frozen = { commit: state.commit, at: state.at || 0, ok: state.ok ?? null, subject: subject || '', mainAhead: Number(ahead) || 0 };
  }
  let published = state.published || null;
  if (published?.commit) {
    const pubAhead = await git(root, 'rev-list', '--count', `${published.commit}..main`);
    published = { ...published, mainAhead: Number(pubAhead) || 0 };
  }
  return {
    at: Date.now(),
    repos: list,
    actions: collectActions(list),
    export: { live: live ? { doing: live.doing || [], since: live.at || 0, steps: live.steps || [] } : null, last, frozen },
    published,
  };
}

// 发之前把一个导出克隆备好：上次合到一半的（冲突都解决了）把合并提交上；导出了没提交的提交成 version；
// 线上有本机没有的提交（在网页上或别的电脑改的）合进来，不强推、不丢线上的改动。
// 回 { push: 要不要推, online: 线上比上次多改的文件（合进来了，要搬回源码）, conflicts: 没解决的冲突文件 }。先 fetch 好 origin。
export function prepareClone(dir, version) {
  const g = (...a) => { try { return execFileSync('git', ['-C', dir, '-c', 'commit.gpgsign=false', '-c', 'core.quotePath=false', ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim(); } catch { return null; } };
  const unresolved = () => (g('diff', '--name-only', '--diff-filter=U') || '').split('\n').filter(Boolean);
  const remote = g('rev-parse', '--verify', '-q', 'origin/main');
  if (existsSync(path.join(dir, '.git', 'MERGE_HEAD'))) {
    if (unresolved().length) return { push: false, online: [], conflicts: unresolved() };
    if (g('add', '-A') == null || g('commit', '-q', '--no-edit') == null) throw new Error('合并提交没有写成');
  }
  const dirty = g('status', '--porcelain');
  if (dirty == null) throw new Error('读不到导出克隆的工作区状态');
  if (dirty && (g('add', '-A') == null || g('commit', '-q', '-m', version) == null)) {
    throw new Error('导出的改动没有提交成功');
  }
  let online = [];
  if (remote && g('merge-base', '--is-ancestor', remote, 'HEAD') == null) {
    online = (g('diff', '--name-only', g('merge-base', 'HEAD', remote) || remote, remote) || '').split('\n').filter(Boolean);
    if (g('merge', '--no-edit', '-q', '-m', `合并线上的改动（${version}）`, 'origin/main') == null) return { push: false, online, conflicts: unresolved().length ? unresolved() : ['合并失败'] };
  }
  const head = g('rev-parse', 'HEAD');
  if (!head) throw new Error('读不到导出克隆的提交');
  return { push: head !== remote, online, conflicts: [] };
}

// 要推的提交里有跟线上合出来的、合完的这份还没测过：回要测的提交，不用测回 ''。tested 是上次测过、全过的合并后提交
export function untestedMerge(dir, tested = '') {
  const g = (...a) => { try { return execFileSync('git', ['-C', dir, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return ''; } };
  const head = g('rev-parse', 'HEAD');
  return head !== tested && g('rev-list', '--merges', 'origin/main..HEAD') ? head : '';
}

// 复查没过时打出来的部分：从第一套挂了的（✖ 开头）往后全打，跳过的条目不打；没有这样的行才只打最后 15 行。只打尾巴会把挂了的那套切掉
export function failedPart(text) {
  const lines = String(text || '').split('\n');
  const at = lines.findIndex(l => /^✖ /.test(l));
  return (at < 0 ? lines.slice(-15) : lines.slice(at).filter(l => !/^\s+跳过：/.test(l))).join('\n');
}

// 推完从 GitHub 全新克隆的文件完整性校验：对照本机导出克隆 HEAD，确保没漏推、没多出，且 README.md / LICENSE 齐全
export function verifyCloneFiles(localDir, remoteDir) {
  const list = dir => {
    const out = execFileSync('git', ['-C', dir, 'ls-tree', '-r', '--name-only', '-z', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 << 20, windowsHide: true });
    return new Set(out.split('\0').filter(Boolean));
  };
  const local = list(localDir), remote = list(remoteDir);
  const missing = [...local].filter(f => !remote.has(f)).sort();
  const extra = [...remote].filter(f => !local.has(f)).sort();
  const missingKey = ['README.md', 'LICENSE'].filter(f => !remote.has(f) || !existsSync(path.join(remoteDir, f)));
  return { ok: !missing.length && !extra.length && !missingKey.length, missing, extra, missingKey, count: remote.size };
}

// 上次推送到私有总仓库的提交：导出和上线默认发它，main 上还没推送的不带。没推送过回空。g 是跑 git 的函数，出错回 null
export const lastPushed = g => g('rev-parse', '--verify', '-q', 'main@{upstream}^{commit}') || '';

// export / publish / abort 同时只跑一个：拿到返回放锁函数，别人占着返回 null；占锁的进程没了就接手
export function releaseLock(file) {
  mkdirSync(path.dirname(file), { recursive: true });
  for (let i = 0; i < 2; i++) {
    try {
      writeFileSync(file, String(process.pid), { flag: 'wx' });
      return () => rmSync(file, { force: true });
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      let pid = 0;
      try { pid = Number(readFileSync(file, 'utf8')); } catch {}
      if (!pid) return null;
      try { process.kill(pid, 0); return null; } catch (k) { if (k.code !== 'ESRCH') return null; }
      rmSync(file, { force: true });
    }
  }
  return null;
}

// 放弃没发完的这一版，只改本机：清掉待发布记录、删掉没推上去的本机标签，之后要重新导出。线上已推的提交和标签不动。
export function abortPending(state, clones) {
  const releases = { ...(state.releases || {}) }, done = [], tags = [];
  for (const [r, { version, head }] of Object.entries(state.pending || {})) {
    const dir = path.join(clones, r);
    const git = (...a) => execFileSync('git', ['-C', dir, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
    const online = tagHeads(git('ls-remote', 'origin', 'refs/tags/v*')).has(version);
    if (online) releases[r] = { version, commit: state.commit };
    else {
      let local = '';
      try { local = git('rev-parse', '-q', '--verify', `refs/tags/${version}^{commit}`); } catch {}
      if (local === head) tags.push(() => git('tag', '-d', version));
    }
    done.push({ name: r, version, online });
  }
  for (const drop of tags) drop();
  return { state: { ...state, pending: {}, ciPassed: {}, releases, ok: null }, done };
}
