// 发布前先在 GitHub 上跑过：候选版推到公开仓库的临时分支 release-check/<版本>（仓库自己的工作流在这种分支上跑 Mac 和 Windows 测试），
// 全过才更新主分支、打标签、建 Release；没过就删掉临时分支，什么都不发。
import { execFileSync } from 'node:child_process';
import { failedPart } from './release.mjs';

export const CHECK_PREFIX = 'release-check/';
export const checkBranch = version => `${CHECK_PREFIX}${version}`;
const FINE = new Set(['success', 'skipped', 'neutral']);
const git = (dir, ...a) => execFileSync('git', ['-C', dir, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

// 这个提交带不带 CI：没有工作流的（none）不用等；有工作流却不在临时分支上跑的（deaf）等不来结果，要先改工作流
export function ciOf(dir, head) {
  const files = git(dir, 'ls-tree', '-r', '--name-only', head, '--', '.github/workflows').split('\n').filter(f => /\.ya?ml$/.test(f));
  if (!files.length) return 'none';
  return files.some(f => git(dir, 'show', `${head}:${f}`).includes(CHECK_PREFIX)) ? 'on' : 'deaf';
}

// runs：[{ id, attempt, status, conclusion, jobs: [{ id, name, status, conclusion, steps }] }]。有一项真挂了马上算没过，不等剩下的；
// 一步都没跑就被取消的是 GitHub 排不上机器，不算挂，要重跑
export function verdict(runs) {
  const unlucky = j => j.conclusion === 'cancelled' && !j.steps;
  const jobs = runs.flatMap(r => r.jobs.map(j => ({ ...j, run: r.id })));
  const bad = jobs.filter(j => j.status === 'completed' && !FINE.has(j.conclusion) && !unlucky(j));
  if (bad.length) return { state: 'fail', bad };
  if (!runs.length || runs.some(r => r.status !== 'completed')) return { state: 'wait', bad: [] };
  const again = runs.filter(r => r.jobs.some(unlucky));
  if (again.length) return { state: 'again', bad: [], again };
  const odd = runs.filter(r => !FINE.has(r.conclusion));   // 工作流写坏了这类：一项都没起来就算失败
  return odd.length ? { state: 'fail', bad: odd.map(r => ({ run: r.id, name: '工作流', conclusion: r.conclusion })) } : { state: 'pass', bad: [] };
}

async function readRuns(x, gh) {
  const { workflow_runs: runs = [] } = JSON.parse(await gh(['api', `repos/${x.slug}/actions/runs?head_sha=${x.head}&branch=${encodeURIComponent(x.branch)}&per_page=20`]));
  return Promise.all(runs.map(async r => ({ id: r.id, attempt: r.run_attempt || 1, status: r.status, conclusion: r.conclusion || '',
    jobs: (JSON.parse(await gh(['api', `repos/${x.slug}/actions/runs/${r.id}/jobs?per_page=100`])).jobs || []).map(j => ({ id: j.id, name: j.name, status: j.status, conclusion: j.conclusion || '', steps: (j.steps || []).length })) })));
}

// 候选提交的内容指纹（文件树 + 线上 main 基准）：只改了别的仓库时，内容和基准都没变的仓库复用本轮已通过的 GitHub CI
export function ciKey(dir, head) {
  try {
    const tree = git(dir, 'rev-parse', `${head}^{tree}`);
    let base = '';
    try { base = git(dir, 'rev-parse', '-q', '--verify', 'origin/main'); } catch { /* 首次发布 */ }
    return `${tree}@${base}`;
  } catch { return ''; }
}

// list：[{ name, slug, head, branch }]，几个仓库一起等，有一个没过就停。gh(args) 回输出文字，出错抛。
// 回 { ok, bad: [{ name, slug, run, id, job }], late }：late 是等到点还没出结果的
export async function waitCi(list, { gh, log = () => {}, onPass = () => {}, sleep = ms => new Promise(r => setTimeout(r, ms)), now = Date.now, limitMs = 3 * 36e5, stepMs = 30e3, maxReruns = 3 } = {}) {
  const start = now(), left = new Map(list.map(x => [x.name, x])), rerun = new Map(), rerunCount = new Map(), said = new Map();
  while (left.size) {
    for (const x of [...left.values()]) {
      let runs;
      try { runs = await readRuns(x, gh); } catch { continue; }   // 断网、GitHub 一时没应：下一轮再问
      const v = verdict(runs);
      const line = runs.flatMap(r => r.jobs.map(j => `${j.name} ${j.conclusion || j.status}`)).join('，') || '还没开始';
      if (said.get(x.name) !== line) { said.set(x.name, line); log(`${x.name}：${line}`); }
      if (v.state === 'fail') return { ok: false, late: [], bad: v.bad.map(j => ({ name: x.name, slug: x.slug, run: j.run, id: j.id, job: j.name })) };
      if (v.state === 'pass') { left.delete(x.name); onPass(x); log(`${x.name}：GitHub 上全过`); }
      if (v.state === 'again') for (const r of v.again) {
        const key = `${x.name}:${r.id}`;
        if ((rerun.get(key) || 0) >= r.attempt) continue;   // 刚叫过重跑，GitHub 还没换成新的一次
        const count = rerunCount.get(key) || 0;
        if (count >= maxReruns) {
          const bad = r.jobs.filter(j => j.conclusion === 'cancelled' && !j.steps).map(j => ({ name: x.name, slug: x.slug, run: r.id, id: j.id, job: j.name }));
          log(`${x.name}：GitHub 连续 ${maxReruns} 次重跑仍被取消，停止重跑`);
          return { ok: false, late: [], bad };
        }
        try { await gh(['run', 'rerun', String(r.id), '-R', x.slug, '--failed']); rerun.set(key, r.attempt); rerunCount.set(key, count + 1); log(`${x.name}：GitHub 没排上机器，已重跑`); } catch { /* 下一轮再叫 */ }
      }
    }
    if (!left.size) break;
    if (now() - start > limitMs) return { ok: false, bad: [], late: [...left.keys()] };
    await sleep(stepMs);
  }
  return { ok: true, bad: [], late: [] };
}

export const dropCheck = (dir, version) => { try { git(dir, 'push', '-q', 'origin', '--delete', `refs/heads/${checkBranch(version)}`); } catch { /* 本来就没有 */ } };

// 发之前的这一关：list 是 [{ name, dir, slug, version, head }]。回 { ok: true }，或 { ok: false, why, failed }：failed 是真没过（临时分支删了、本机提交放回去了，要重新导出），
// 不是 failed 的是没推上、没等到，原样留着，重跑发布接着来；passed/onPass 按 ciKey（文件树+线上基准）记住已全绿的仓，只修别的仓时不再重排 CI
export async function checkFirst(list, { gh, log = () => {}, passed = {}, onPass = () => {}, ...wait } = {}) {
  const items = [];
  for (const x of list) {
    const kind = ciOf(x.dir, x.head);
    if (kind === 'deaf') return { ok: false, why: `${x.name} 的工作流不在 ${CHECK_PREFIX} 分支上跑，发之前验不了：先改源码里的 .github/workflows` };
    if (kind === 'none') { log(`${x.name}：没有 GitHub 测试，只看导出自测`); continue; }
    if (!hasMain(x.dir)) { log(`${x.name}：头一次发，线上还没有主分支，没法先推临时分支`); continue; }
    items.push({ ...x, branch: checkBranch(x.version), key: ciKey(x.dir, x.head) });
  }
  const check = [];
  for (const x of items) {
    if (x.key && passed[x.name] === x.key) { log(`${x.name}：内容未变，复用本轮已通过的 GitHub CI`); continue; }
    // 续发时这个提交已经过了的不再跑一遍
    if (await readRuns(x, gh).then(r => verdict(r).state === 'pass', () => false)) { if (x.key) onPass(x.name, x.key); log(`${x.name}：GitHub 上已经过了`); continue; }
    // 临时分支只归这一版用：上次留下的直接换掉
    try { git(x.dir, 'push', '-q', '--force', 'origin', `${x.head}:refs/heads/${x.branch}`); }
    catch (e) { return { ok: false, why: `${x.name}：候选版没推上临时分支（${String(e.stderr || e.message).trim().split('\n').pop()}），什么都没发；重跑发布接着来` }; }
    check.push(x);
  }
  if (!check.length) return { ok: true };
  log(`候选版在 GitHub 上跑测试：${check.map(x => x.name).join('、')}（全过才发）`);
  const got = await waitCi(check, { gh, log, onPass: x => { if (x.key) onPass(x.name, x.key); }, ...wait });
  if (got.ok) return { ok: true };
  if (got.late.length) return { ok: false, why: `${got.late.join('、')} 在 GitHub 上还没出结果，什么都没发；重跑发布接着等` };
  for (const b of got.bad) {
    const text = b.id ? await gh(['api', `repos/${b.slug}/actions/jobs/${b.id}/logs`]).catch(() => '') : '';
    log(`\n✖ ${b.name} · ${b.job}：https://github.com/${b.slug}/actions/runs/${b.run}\n${failedPart(text.replace(/^\uFEFF?\d{4}-\S+Z /gm, ''))}`);
  }
  for (const x of list) { dropCheck(x.dir, x.version); undoCandidate(x.dir, x.head); }
  return { ok: false, failed: true, why: 'GitHub 上没全过，这一版什么都没发（主分支、标签、Release 都没动）。修进源码后重新 export 再发' };
}
const hasMain = dir => { try { return !!git(dir, 'rev-parse', '-q', '--verify', 'origin/main'); } catch { return false; } };

// 没过：把为这一版做的提交放回工作区（下次导出重做），线上历史里不留两个同名提交；合过线上改动的留着不动
export function undoCandidate(dir, head) {
  if (!hasMain(dir) || git(dir, 'rev-parse', 'HEAD') !== head || git(dir, 'rev-list', '--merges', 'origin/main..HEAD')) return false;
  git(dir, 'reset', '-q', '--soft', 'origin/main');
  return true;
}
