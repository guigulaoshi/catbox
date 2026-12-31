#!/usr/bin/env node
// 由 Agent 更新猫窝（core/upgrade.mjs），「设置 › 通用」点「更新」时由主服务脱开起，自己不在猫窝服务里，重启断不了它：
//   node platform/bin/upgrade.mjs run    摸清事实、留原样，Agent 查现状、写方案、换代码；平台核对过了，再由新版的 self-update.mjs finish 等空闲、重启、换外壳
// 谁来做写在 <home>/upgrade/state.json 的 hands：[{ id, tune }]，第一家做不成（没登录、额度用完）换下一家。
import '../lib/help.mjs';
import { existsSync, readdirSync, realpathSync } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sameProc } from '../core/proc-id.mjs';
import { contains, git, latestTag, localVersion, officialRemote, runFile } from '../core/self-update.mjs';
import { dropHand, guideOf, HANDS, instanceEnv, inTheWay, keep, LIVE, lookOf, putBack, readState, restore, round, setState, snap, workDir } from '../core/upgrade.mjs';
import { renameRetry, writeJson } from '../lib/agent/jsonfile.mjs';
import { homeDir } from '../lib/home.mjs';
import { alive, spawnAway, startedAt } from '../lib/os.mjs';
import { installedRepos, ownApp, recover } from './self-update.mjs';

const plat = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const real = p => { try { return realpathSync.native(p); } catch { return ''; } };
const lines = s => String(s || '').split('\n').filter(Boolean);

// 查事实：每个仓库在哪一版、要换到哪一版、本地改过什么、合起来哪几个文件冲突。查不出来的写明，不拦着
export async function survey({ root, home }) {
  const main = await officialRemote(root);
  if (!main) throw new Error('这是开发版，没有连着公开仓库');
  const repos = [], notes = [];
  for (const r of [{ dir: root, ...main }, ...await installedRepos(root)]) {
    const found = await latestTag(r.dir, r.name);
    const got = found?.sha && await git(r.dir, ['fetch', '--quiet', r.name, `refs/tags/${found.tag}:refs/tags/${found.tag}`], { timeout: 10 * 60e3 }) != null;
    if (!got && r.dir === root) throw new Error(found && !found.sha ? '公开仓库里还没有版本' : `${r.slug}：连不上 GitHub`);
    if (!got) { notes.push(`${r.slug}（${r.dir}）没查到新版，这次先不换`); continue; }
    const ask = async (...a) => lines(await git(r.dir, ['-c', 'core.quotePath=false', ...a]));
    const merge = await contains(r.dir, found.sha) ? '' : await git(r.dir, ['merge-tree', '--write-tree', '--name-only', await snap(r.dir) || 'HEAD', found.sha]);   // 没提交的改动也算进去
    repos.push({
      dir: r.dir, slug: r.slug, remote: r.name, version: await localVersion(r.dir), head: (await ask('rev-parse', 'HEAD'))[0], branch: (await ask('symbolic-ref', '-q', '--short', 'HEAD'))[0] || '',
      tag: found.tag, sha: found.sha, upToDate: await contains(r.dir, found.sha),
      localCommits: await ask('log', '--no-merges', '--format=%h %s', '-30', 'HEAD', `^${found.sha}`), localChanges: (await ask('status', '--porcelain', '--untracked-files=no')).slice(0, 200),
      untrackedInTheWay: await inTheWay({ dir: r.dir, slug: r.slug, sha: found.sha }), mergesCleanly: merge != null, install: r.dir !== root && existsSync(path.join(r.dir, 'install.mjs')),
    });
  }
  const list = d => { try { return readdirSync(path.join(root, d)).filter(x => !x.startsWith('.')); } catch { return []; } };
  const api = `http://127.0.0.1:${process.env.CATBOX_PORT || 4500}`;
  return {
    at: new Date().toISOString(), os: process.platform, arch: process.arch, node: process.version, nodePath: process.execPath, root, data: home, backup: path.join(workDir(home), 'backup'), logs: path.join(home, 'logs'), env: instanceEnv(home),
    chats: (await fetch(`${api}/api/tree`, { signal: AbortSignal.timeout(8000) }).then(r => r.json()).catch(() => null))?.nodes?.map(n => n.name || n.id) || '服务没答上来，自己数',
    repos, notes, templates: list('templates'), skills: list('skills'), desktopApp: await ownApp(root),
    checks: ['/api/ping', '/term/api/sessions', '/api/chat/resolve?id=catbox', '/api/tree'].map(p => api + p),
  };
}
// Agent 说做完了，平台自己再看：都换到了、没有合到一半的。回哪里不对，都对回 ''
export async function unfinished(repos) {
  for (const r of repos) {
    if (!await contains(r.dir, r.sha)) return `${r.slug} 还没换到 ${r.tag}（${r.dir}）`;
    if (await git(r.dir, ['rev-parse', '-q', '--verify', 'MERGE_HEAD']) != null || lines(await git(r.dir, ['ls-files', '-u'])).length) return `${r.slug} 合到一半没解完（${r.dir}）`;
    if (r.stray && await git(r.dir, ['merge-base', '--is-ancestor', r.head, 'HEAD']) == null) return `${r.slug} 本机原来的提交不见了（${r.dir}）`;
  }
  return '';
}

export async function run({ root, home, runner, next = null, lang = '' }) {
  const before = await readState(home) || {}, hands = (before.hands || []).filter(h => HANDS[h.id]), dir = workDir(home);
  const say = lang || before.lang || 'zh', me = { pid: process.pid, pidAt: Date.now() };
  // 两处差不多同时点的：已经有人在做就让开
  if (before.pid !== process.pid && LIVE.includes(before.phase) && sameProc({ pid: before.pid, at: before.pidAt }, { alive, startedAt })) return 'busy';
  await dropHand(home);
  await setState(home, { ...me, phase: 'look', hand: hands[0], summary: '', error: '' });
  const stop = async (error, extra = {}) => { await setState(home, { phase: extra.ask ? 'ask' : 'failed', error, ...extra }); await writeJson(runFile(home), { phase: 'failed', at: Date.now(), error, repos: [], ...(extra.ask ? { ask: true } : {}) }); await tell(); };
  let kept = null;
  // 退回原样，回一句退得怎么样
  const undo = async () => {
    const { ok, saved } = await restore(kept, home), lost = await putBack(home);
    if (saved.length) await setState(home, { saved });
    return { ok, said: `${ok ? '已经退回原来的样子，猫窝照常能用' : '也没能完全退回原来的样子'}${lost.length ? `。有几个文件没放回去：${lost.slice(0, 5).join('、')}` : ''}` };
  };
  try {
    // 上次停在半路的（断电、进程没了）：原样还是那一次留的，不拿半成品当原样；方案、备份留着接着用。
    // 已经换好、只差重启的，要跟当时的样子一点没变才算；之后又提交过、改过的是新的开始，照现在的样子重新留
    const cut = before.kept?.length && !before.settled && LIVE.includes(before.phase === 'look' ? before.was : before.phase) ? before.kept : null;
    const half = cut && (!before.look || before.look === await lookOf(cut)) ? cut : null;
    if (!half) { await recover(home); if (existsSync(dir)) {
      // 上一次的整个留着（里面有改数据前的原件），再上一次的不要了
      await rm(`${dir}-last`, { recursive: true, force: true });
      const now = await readState(home); await renameRetry(dir, `${dir}-last`); await setState(home, now);
    } }
    await mkdir(path.join(dir, 'backup'), { recursive: true });
    const facts = await survey({ root, home }), todo = facts.repos.filter(r => !r.upToDate);
    if (half) facts.notes.push('上次更新停在半路，仓库现在可能是半成品；plan.md 和 progress.txt 是上次写的');
    if (!todo.length && !half) { await setState(home, { phase: 'done', summary: '' }); return 'latest'; }
    // 接着上次做的：上次没连上、那时还是最新的仓库现在也要换，补留原样
    kept = half ? [...half, ...await keep(todo.filter(r => !half.some(k => k.dir === r.dir)), home, half.length)] : await keep(todo, home);
    // 上一版换好以后欠着的几步：这次一起交代
    const owed = ['owed', 'wait', 'repair', 'failed'].includes(before.phase === 'look' ? before.was : before.phase) && before.settled !== 'back' ? before.after || [] : [];
    if (owed.length) facts.notes.push(`上一次更新后还有几步没做完，这次看还要不要做，要重启后做的写进 after：${owed.join('；')}`);
    const main = facts.repos.find(r => r.dir === root), guide = await git(root, ['show', `${main.sha}:INSTALL.md`]);
    await writeFile(path.join(dir, 'guide.md'), guideOf(guide) || '新版没带说明，照任务里写的做。\n');
    await writeJson(path.join(dir, 'survey.json'), facts, { pretty: true });
    await setState(home, { kept, settled: '', look: '', was: '', after: [], saved: [], from: main.version, to: main.tag });
    const goal = facts.repos.filter(r => kept.some(k => k.dir === r.dir) || !r.upToDate).map(r => ({ ...r, stray: !half }));
    let why = '';
    for (const hand of hands) {
      // 每家两回：说做完了、平台核对出没做完的，说清哪里不对再做一回
      for (let again = ''; ;) {
        await setState(home, { phase: 'agent', hand });
        let got;
        try { got = await round(hand, 'upgrade', { home, lang: say, again }, { ...(runner ? { runner } : {}), env: instanceEnv(home) }); }
        catch (e) { why = `${HANDS[hand.id].name}：${e.message}`; console.error(why); break; }
        if (got.status === 'ask') { const { ok } = await undo(); await stop(got.question || got.summary || '要你定一件事', { ask: true, settled: ok ? 'back' : 'stuck', summary: got.summary }); return 'ask'; }
        why = got.status === 'fail' ? got.summary || 'Agent 没做成' : await unfinished(goal);
        if (!why) {
          await setState(home, { phase: 'wait', summary: got.summary, after: got.after, look: await lookOf(kept) });
          const at = r => kept.find(k => k.dir === r.dir)?.head || r.head;
          await writeJson(runFile(home), { phase: 'applied', at: Date.now(), repos: goal.map(r => ({ dir: r.dir, slug: r.slug, from: at(r), prev: at(r), sha: r.sha, tag: r.tag })), upgrade: true });
          await (next || finishAway)({ root, home });
          return 'ok';
        }
        if (again || got.status === 'fail') break;
        again = why;
      }
    }
    const back = await undo();
    await stop(`${why || '没有能用的 Agent'}。${back.said}`, { settled: back.ok ? 'back' : 'stuck' });
    return 'failed';
  } catch (e) {
    console.error(e.stack || e.message);
    const back = kept ? await undo().catch(() => ({ ok: false, said: '也没能完全退回原来的样子' })) : null;
    await stop(back ? `${e.message}。${back.said}` : e.message, { settled: !back || back.ok ? 'back' : 'stuck' });
    return 'failed';
  }
}
// 收尾交给新版的代码
async function finishAway({ root, home }) {
  spawnAway([path.join(root, 'platform', 'bin', 'self-update.mjs'), 'finish'], { cwd: root, env: { ...process.env, ...instanceEnv(home) }, log: path.join(home, 'logs', 'self-update.log') });
}
const tell = () => fetch(`http://127.0.0.1:${process.env.CATBOX_PORT || 4500}/api/update/finished`, { method: 'POST', headers: { 'X-Catbox': '1', 'Content-Type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(10000) }).catch(() => null);

if (process.argv[1] && real(process.argv[1]) === real(fileURLToPath(import.meta.url))) {
  if (process.argv[2] !== 'run') { console.error('用法：node platform/bin/upgrade.mjs run'); process.exit(2); }
  const got = await run({ root: path.dirname(plat), home: homeDir(plat) });
  if (got === 'latest') await tell();
}
