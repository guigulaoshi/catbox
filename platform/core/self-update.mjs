// 猫窝自己的新版本：定时比对公开仓库的版本标签和本机装的这份，结果缓存在 <home>/self-update.json，界面只读缓存。
// 更新分两段（bin/self-update.mjs）：apply 是平台任务，只换代码；换好后 finish 脱开主服务，等对话空下来重启、换外壳。
// finish 做到哪、成没成记在 <home>/self-update-run.json（主服务中途会重启，靠文件接上）。
// 没有指向公开仓库的远端（从源码仓库直接跑的）就是开发版，不检查也不更新。
import { execFile } from 'node:child_process';
import path from 'node:path';
import { readJson, writeJson } from '../lib/agent/jsonfile.mjs';
import { alive as aliveNow, startedAt as startedNow } from '../lib/os.mjs';
import { restartScope } from '../lib/restart-scope.mjs';
import { rescueText } from '../lib/rescue.mjs';
import { sameProc } from './proc-id.mjs';
import { HANDS, readState as upgradeState, upgradeView } from './upgrade.mjs';
import { githubSlug, latestVersion, tagHeads } from './release.mjs';

export const OFFICIAL = 'guigulaoshi/catbox';
// 更新没做成时记进「待办」页的待议标题（第一条是 button-jobs 照任务名拼的）
const FAILED_TITLES = ['更新猫窝失败', '更新猫窝没做完', '更新猫窝，有件事要你定'], LATER_TITLES = ['猫窝更新好了，还有几步没做完', '猫窝更新好了，桌面外壳还是旧的'];
const FAILED_EN = ['Update CatBox failed', 'Updating CatBox did not finish', 'Updating CatBox: one thing needs your decision'], LATER_EN = ['CatBox is updated, but a few steps are left', 'CatBox is updated, but the desktop app is still the old one'];
export const UPDATE_INTERVAL = 6 * 3600e3;
export const runFile = home => path.join(home, 'self-update-run.json');
// 只读地问 Git：不弹登录、不等输入；出错回 null
export const git = (dir, args, { timeout = 60000, maxBuffer = 16 << 20, env = process.env } = {}) => new Promise(resolve => {
  execFile('git', ['-C', dir, ...args], { timeout, windowsHide: true, maxBuffer, env: { ...env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' } }, (err, out) => resolve(err ? null : String(out).trim()));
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

export function createSelfUpdate({ root, home, now = Date.now, alive = aliveNow, startedAt = startedNow, onChange = () => {}, report = async () => {}, settle = async () => {} }) {
  const file = path.join(home, 'self-update.json');
  // 主服务起来时是哪个提交：代码换过、还没重启的看得出来
  const bootAt = now(), boot = git(root, ['rev-parse', 'HEAD']);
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
  // hand：点「更新」会由哪家 Agent 来做（没有能用的是空的，走脚本）
  // 从起来时那个提交到现在，改没改到服务加载着的代码；比不出来的当改了
  let compared = {};
  async function oldCode(from, to) {
    if (compared.from !== from || compared.to !== to) { const out = await git(root, ['-c', 'core.quotePath=false', 'diff', '--name-only', '--no-renames', from, to, '--', 'platform']); const files = String(out || '').split('\n').filter(Boolean), at = out == null ? { main: true } : files.length ? restartScope(path.join(root, 'platform'), files) : {}; compared = { from, to, yes: !!(at.main || at.chat) }; }
    return compared.yes;
  }
  async function view({ hand = null } = {}) {
    if (!await officialRemote(root)) return { source: true };
    const [cache, current, head, started, end, run] = await Promise.all([readJson(file, null), localVersion(root), git(root, ['rev-parse', 'HEAD']), boot, finishing(), readJson(runFile(home), null)]);
    const { latest = '', sha = '', checkedAt = 0, stale = false } = cache || {}, agent = await upgradeView(home, { alive, startedAt });
    const has = !!sha && await contains(root, sha);
    return {
      source: false, current: has ? latest : current, latest, available: !!sha && !has, checkedAt, stale: !!stale,
      restarting: end.active && !['agent', 'repair'].includes(agent?.active && agent.phase), needsRestart: !end.active && !agent?.active && !!started && !!head && started !== head && await oldCode(started, head), error: agent?.active ? '' : end.error || (agent?.stopped && !end.active ? '更新到一半停了，再点一次接着做' : ''), ask: run?.phase === 'failed' && !!run.ask && run.at >= bootAt,
      hand: hand ? HANDS[hand]?.name || '' : '', upgrade: agent,
      appOld: run?.phase === 'app' ? run.error || '桌面外壳没换新' : '',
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
    await writeJson(runFile(home), { phase: 'restart', at: now(), tries, repos: run.repos, ...(run.appOnly ? { appOnly: true } : {}) });
    return true;
  }
  // 收尾没做成的报进猫窝，只报一次；主服务起来时和收尾脚本叫它时都看一眼
  async function reportFailure() {
    const run = await readJson(runFile(home), null);
    // 换成新版了：那之前没做成时记的几条待议了结掉（之后又记的是新的一次，留着）；外壳、后几步也都好了的，那两条一起
    if (['done', 'app'].includes(run?.phase)) await settle([...FAILED_TITLES, ...FAILED_EN, ...(run.phase === 'done' ? [...LATER_TITLES, ...LATER_EN] : [])], run.at).catch(e => console.error(`旧的更新待议没了结：${e.message}`));
    if (!['failed', 'app'].includes(run?.phase) || run.reported) return;
    await writeJson(runFile(home), { ...run, reported: true });
    onChange();
    const undone = (await upgradeState(home))?.saved;
    const log = `日志：${path.join(home, 'logs', 'self-update.log')}`, logEn = `Log: ${path.join(home, 'logs', 'self-update.log')}`, plan = path.join(home, 'upgrade', 'plan.md');
    if (run.ask) return void await report({ title: FAILED_TITLES[2], text: ['更新还没做，猫窝照常能用。Agent 查完这台电脑的情况，有一件事要你定：', '', run.error].join('\n'), ask: `用户回了怎么定以后，接着把猫窝更新做完：先读 ${path.join(home, 'upgrade', 'plan.md')}（上次写的方案）和 INSTALL.md 的「升级」，照用户定的改好方案再做。用户还没说怎么定，就先问清楚，不要动手。`,
      en: { title: FAILED_EN[2], text: ['CatBox has not been updated yet and works as usual. The Agent checked this computer and needs one decision from you:', '', run.error].join('\n'), ask: `Once the user has decided, finish the CatBox update: read ${plan} (the plan from last time) and "Upgrade" in INSTALL.md, change the plan to match the decision, then do it. If the user has not decided yet, ask first and do not start.` } });
    if (run.phase === 'app' && /^重启以后/.test(run.error)) return void await report({ title: LATER_TITLES[0], text: ['猫窝已经是新版，能照常用。重启以后要做的几步没做成：', run.error, '到「设置 › 通用 › 版本」点「重试」接着做。', log].join('\n'), ask: `照 ${path.join(home, 'upgrade', 'plan.md')} 和 state.json 里的 after 把剩下几步做完。不要强行打断正在干活的对话。`,
      en: { title: LATER_EN[0], text: ['CatBox is on the new version and works as usual. A few steps after the restart did not work:', run.error, 'Click "Retry" in Settings › General › Version to finish them.', logEn].join('\n'), ask: `Finish the remaining steps listed in ${plan} and in "after" in state.json. Do not interrupt chats that are working.` } });
    if (run.phase === 'app') return void await report({ title: LATER_TITLES[1], text: ['猫窝已经更新好，能照常用。只有桌面外壳没换新，不急着处理。', `原因：${run.error}`, '想换新的：到「设置 › 通用 › 版本」点「重试」。', log].join('\n'), ask: '请诊断桌面外壳为什么没打成并修好（node platform/scripts/build-app.mjs）。不要强行打断正在干活的对话。',
      en: { title: LATER_EN[1], text: ['CatBox is updated and works as usual. Only the desktop app was not replaced; there is no hurry.', `Reason: ${run.error}`, 'To replace it, click "Retry" in Settings › General › Version.', logEn].join('\n'), ask: 'Find out why the desktop app could not be built and fix it (node platform/scripts/build-app.mjs). Do not interrupt chats that are working.' } });
    await report({ title: FAILED_TITLES[1], text: [`⚠️ 更新猫窝没做完：${run.error}`, log, ...(undone?.length ? [`换到一半的样子（连同那阵子别处的改动）留在分支里：${undone.join('、')}`] : []), '', '在猫窝里点「执行」没反应时，把下面这段发给你平时用的命令行 Agent（Claude Code、Codex 这类）：', rescueText({ problem: `更新猫窝没做完：${run.error}`, root, home })].join('\n'), ask: '请诊断原因并接着做完。不要强行打断正在干活的对话，遇到需要用户决定的问题就汇报。',
      en: { title: FAILED_EN[1], text: [`⚠️ Updating CatBox did not finish: ${run.error}`, logEn, ...(undone?.length ? [`The half-updated state (with other changes made meanwhile) is kept in these branches: ${undone.join(', ')}`] : []), '', 'If "Run" does nothing in CatBox, send the text below to the command-line Agent you normally use (Claude Code, Codex and so on):', rescueText({ problem: `Updating CatBox did not finish: ${run.error}`, root, home }, 'en')].join('\n'), ask: 'Find the cause and finish the update. Do not interrupt chats that are working; report anything the user has to decide.' } });
  }
  return { check, view, reportFailure, leftover, takeFinish };
}
