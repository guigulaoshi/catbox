// 猫窝自己的新版本：定时比对公开仓库的版本标签和本机装的这份，结果缓存在 <home>/self-update.json，界面只读缓存。
// 更新分两段（bin/self-update.mjs）：apply 是平台任务，只换代码；换好后 finish 脱开主服务，等对话空下来重启、换外壳。
// finish 做到哪、成没成记在 <home>/self-update-run.json（主服务中途会重启，靠文件接上）。
// 没有指向公开仓库的远端（从源码仓库直接跑的）就是开发版，不检查也不更新。
import { execFile } from 'node:child_process';
import path from 'node:path';
import { readJson, writeJson } from '../lib/agent/jsonfile.mjs';
import { alive as aliveNow, startedAt as startedNow } from '../lib/os.mjs';
import { sameProc } from './proc-id.mjs';
import { githubSlug, latestVersion, tagHeads } from './release.mjs';

export const OFFICIAL = 'guigulaoshi/catbox';
export const UPDATE_INTERVAL = 6 * 3600e3;
export const runFile = home => path.join(home, 'self-update-run.json');
// 只读地问 Git：不弹登录、不等输入；出错回 null
export const git = (dir, args, { timeout = 60000 } = {}) => new Promise(resolve => {
  execFile('git', ['-C', dir, ...args], { timeout, windowsHide: true, maxBuffer: 16 << 20, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' } }, (err, out) => resolve(err ? null : String(out).trim()));
});

// 指向公开仓库的那个远端（自己的私有仓库当 origin、公开版当 upstream 的也认）。读配置里写的原地址，不受 insteadOf 影响
export async function officialRemote(dir, match = slug => slug === OFFICIAL) {
  const text = await git(dir, ['config', '--get-regexp', '^remote\\..*\\.url$']);
  for (const line of (text || '').split('\n')) {
    const m = /^remote\.(.+)\.url (.+)$/.exec(line), slug = githubSlug(m?.[2]).toLowerCase();
    if (slug && match(slug)) return { name: m[1], slug };
  }
  return null;
}
// 线上最新的版本标签和它的提交；连不上回 null，一个版本都没有回 { tag: '' }
export async function latestTag(dir, remote) {
  const text = await git(dir, ['ls-remote', '--tags', remote, 'refs/tags/v*']);
  if (text == null) return null;
  const heads = tagHeads(text), tag = latestVersion([...heads.keys()]);
  return { tag, sha: heads.get(tag) || '' };
}
export const contains = async (dir, sha) => (await git(dir, ['merge-base', '--is-ancestor', sha, 'HEAD'])) != null;
export const localVersion = async dir => await git(dir, ['describe', '--tags', '--abbrev=0', '--match', 'v[0-9]*', 'HEAD']) || '';

export function createSelfUpdate({ root, home, now = Date.now, alive = aliveNow, startedAt = startedNow, onChange = () => {}, report = async () => {} }) {
  const file = path.join(home, 'self-update.json');
  // 主服务起来时是哪个提交：代码换过、还没重启的看得出来
  const bootAt = now(), boot = git(root, ['rev-parse', 'HEAD:platform']);
  async function check() {
    const remote = await officialRemote(root);
    if (!remote) return { source: true };
    const before = await readJson(file, null) || {}, found = await latestTag(root, remote.name);
    await writeJson(file, found ? { latest: found.tag, sha: found.sha, checkedAt: now() } : { ...before, stale: true });
    onChange();
    if (!found) throw new Error('连不上版本来源');
    return { latest: found.tag };
  }
  // 收尾进行到哪；进程没了又没写结果的（电脑重启过）不算还在做
  async function finishing() {
    const run = await readJson(runFile(home), null);
    if (run?.phase !== 'restart') return { active: false, error: run?.phase === 'failed' && run.at >= bootAt ? run.error || '更新没做完' : '' };   // 重启过就翻篇
    return { active: run.pid ? sameProc(run, { alive, startedAt }) : now() - run.at < 60000, error: '' };
  }
  async function view() {
    if (!await officialRemote(root)) return { source: true };
    const [cache, current, head, started, end] = await Promise.all([readJson(file, null), localVersion(root), git(root, ['rev-parse', 'HEAD:platform']), boot, finishing()]);
    const { latest = '', sha = '', checkedAt = 0, stale = false } = cache || {};
    const has = !!sha && await contains(root, sha);
    return {
      source: false, current: has ? latest : current, latest, available: !!sha && !has, checkedAt, stale: !!stale,
      restarting: end.active, needsRestart: !end.active && !!started && !!head && started !== head, error: end.error,
      url: latest ? `https://github.com/${OFFICIAL}/releases/tag/${latest}` : '',
    };
  }
  // 收尾要做的还在、又没有人在做（换好代码没起收尾，或收尾做到一半进程没了）
  const MAX_TRIES = 3;
  async function leftover() {
    const run = await readJson(runFile(home), null);
    return !!run?.repos?.length && (run.phase === 'applied' || (run.phase === 'restart' && !(await finishing()).active));
  }
  // 起收尾之前领一次：回 true 就由调用的去起；领了 MAX_TRIES 次还没做完，不再自动接，记成没做成
  async function takeFinish() {
    if (!await leftover()) return false;
    const run = await readJson(runFile(home), null), tries = (run.tries || 0) + 1;
    if (tries > MAX_TRIES) { await writeJson(runFile(home), { ...run, phase: 'failed', error: '收尾几次都没做完', at: now() }); await reportFailure(); return false; }
    await writeJson(runFile(home), { phase: 'restart', at: now(), tries, repos: run.repos });
    return true;
  }
  // 收尾没做成的报进猫窝，只报一次；主服务起来时和收尾脚本叫它时都看一眼
  async function reportFailure() {
    const run = await readJson(runFile(home), null);
    if (run?.phase !== 'failed' || run.reported) return;
    await writeJson(runFile(home), { ...run, reported: true });
    onChange();
    await report({ title: '更新猫窝没做完', text: [`⚠️ 猫窝的新代码已经装好，但后面没做完：${run.error}`, `日志：${path.join(home, 'logs', 'self-update.log')}`].join('\n'), ask: '请诊断原因并接着做完。不要强行打断正在干活的对话，遇到需要用户决定的问题就汇报。' });
  }
  return { check, view, reportFailure, leftover, takeFinish };
}
