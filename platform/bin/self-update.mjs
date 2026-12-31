#!/usr/bin/env node
// 把猫窝更新到公开仓库的最新版本（「设置 › 通用」的「更新」，core/self-update.mjs）：
//   node platform/bin/self-update.mjs apply    换代码：猫窝和装过的官方模板、技能一起。先全部查一遍，有本地改动或合不上的就一个都不动
//   node platform/bin/self-update.mjs back <提交>   手动退回更新前那个提交：停服务，退代码，把那版读得懂的数据放回去，再起来
//   node platform/bin/self-update.mjs finish   apply 之后做：等对话空下来重启服务、模板服务换新、外壳代码变了重新打包（由主服务脱开自己起，这时跑的已经是新代码）
import '../lib/help.mjs';
import { spawn } from 'node:child_process';
import { existsSync, readdirSync, realpathSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { contains, git, latestTag, OFFICIAL, officialRemote, runFile } from '../core/self-update.mjs';
import { agentsBackup, putAgentsBack } from '../core/agents-move.mjs';
import { sameProc } from '../core/proc-id.mjs';
import { hasPrivate, putPrivateBack } from '../core/private-back.mjs';
import { oldBooksDir, putOldBack } from '../core/uid-book.mjs';
import { AGENTS } from '../core/personal.mjs';
import { instanceEnv, lookOf, putBack, readState, restore, round, setState } from '../core/upgrade.mjs';
import { readJson, writeJson } from '../lib/agent/jsonfile.mjs';
import { homeDir } from '../lib/home.mjs';
import { personalDir } from '../lib/places.mjs';
import { alive, desktopAppDir, IS_WIN, processRows, spawnCommand, startedAt } from '../lib/os.mjs';
import { command } from '../lib/portable.mjs';

const plat = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const say = text => console.log(`【进度】${text}`);
const real = p => { try { return realpathSync.native(p); } catch { return ''; } };
const inside = (p, dir) => p === dir || p.startsWith(dir + path.sep);

// 装过的官方模板、技能所在的仓库（一个仓库可能链进来好几个目录，只算一次）；用户自己的仓库不碰
export async function installedRepos(root) {
  const owner = OFFICIAL.split('/')[0], out = new Map();
  for (const kind of ['templates', 'skills']) {
    const base = path.join(root, kind);
    if (!existsSync(base)) continue;
    for (const name of readdirSync(base)) {
      const at = real(path.join(base, name)), top = at && await git(at, ['rev-parse', '--show-toplevel']).then(t => t && real(t));
      if (!top || top === real(root) || out.has(top)) continue;
      const remote = await officialRemote(top, slug => slug.startsWith(`${owner}/`));
      if (remote) out.set(top, { dir: top, ...remote });
    }
  }
  return [...out.values()];
}

// 全部查好再动手：回要换的 [{ dir, slug, from, sha, tag }]；有拦着的抛错，这时哪个仓库都没动
export async function plan(root) {
  const main = await officialRemote(root);
  if (!main) throw new Error('这是开发版，没有连着公开仓库');
  const todo = [], bad = [];
  for (const r of [{ dir: root, ...main }, ...await installedRepos(root)]) {
    const found = await latestTag(r.dir, r.name);
    if (!found) { bad.push(`${r.slug}：连不上 GitHub`); continue; }
    if (!found.sha || await contains(r.dir, found.sha)) continue;
    if (await git(r.dir, ['status', '--porcelain', '--untracked-files=no']) !== '') { bad.push(`${r.slug}：有本地改动没提交（${r.dir}）`); continue; }
    if (await git(r.dir, ['fetch', '--quiet', r.name, `refs/tags/${found.tag}:refs/tags/${found.tag}`], { timeout: 10 * 60e3 }) == null) { bad.push(`${r.slug}：没下载下来`); continue; }
    // 本机有自己的提交：先试合一遍（不动工作区），有冲突就不做
    const from = await git(r.dir, ['rev-parse', 'HEAD']);
    if (await git(r.dir, ['merge-base', '--is-ancestor', 'HEAD', found.sha]) == null && await git(r.dir, ['merge-tree', '--write-tree', 'HEAD', found.sha]) == null) { bad.push(`${r.slug}：本机的提交和新版有冲突（${r.dir}）`); continue; }
    // 新版加的文件，本机有同名的没跟踪文件：合的时候才失败的话，前面的仓库已经换了
    const lines = async args => String(await git(r.dir, ['-c', 'core.quotePath=false', ...args]) || '').split('\n').filter(Boolean);
    const added = new Set(await lines(['diff', '--name-only', '--no-renames', '--diff-filter=A', 'HEAD', found.sha]));
    const clash = (await lines(['ls-files', '--others', '--exclude-standard'])).find(f => added.has(f));
    if (clash) { bad.push(`${r.slug}：本机有个同名文件会挡住新版（${path.join(r.dir, clash)}）`); continue; }
    todo.push({ dir: r.dir, slug: r.slug, from, sha: found.sha, tag: found.tag });
  }
  if (bad.length) throw new Error(bad.join('；'));
  return todo;
}

// 正在合哪个仓库：合到一半进程被杀、电脑断电，下次靠它收拾
export const mergingFile = home => path.join(home, 'self-update-merging.json');
const pending = async home => {
  const last = await readJson(runFile(home), null);
  return last?.phase && last.phase !== 'done' ? last.repos || [] : [];
};

// 上次合到一半被打断的：合完了的补记下来（好收尾）；没合完的退回原样。合之前没有本地改动，只退「等于新版」的文件；
// 对不上任何一版的（写到一半，或打断之后有人改过）一个都不动，说清是哪些。打断之后用户自己合着别的东西的不碰。
export async function recover(home) {
  const m = await readJson(mergingFile(home), null);
  if (!m?.r || (m.pid !== process.pid && sameProc(m, { alive, startedAt }))) return;
  const { r } = m, run = (...a) => git(r.dir, ['-c', 'core.quotePath=false', ...a]);
  if (existsSync(r.dir) && await run('rev-parse', 'HEAD') != null) {
    if (await contains(r.dir, r.sha)) {
      const repos = await pending(home);
      if (!repos.some(o => o.dir === r.dir)) await writeJson(runFile(home), { phase: 'applied', at: Date.now(), repos: [...repos, r] });
    } else {
      const merging = await run('rev-parse', '-q', '--verify', 'MERGE_HEAD');
      if (merging != null && merging.trim() !== r.sha) return;
      await rm(path.resolve(r.dir, String(await run('rev-parse', '--git-path', 'index.lock'))), { force: true });
      if (merging != null) await run('merge', '--abort');
      const blob = (rev, f) => run('rev-parse', '-q', '--verify', `${rev}:${f}`);
      const back = [], stuck = [];
      const changed = String(await run('diff', '--name-only', '--no-renames', 'HEAD', r.sha) || '').split('\n').filter(Boolean);
      for (const f of changed) {
        const now = existsSync(path.join(r.dir, f)) ? await run('hash-object', '--', f) : null;
        const old = await blob('HEAD', f);
        if (now === old) continue;
        // 没了的文件（git 先删再写，停在中间）补回来什么也不丢
        if (now == null || now === await blob(r.sha, f)) back.push({ f, old }); else stuck.push(f);
      }
      if (stuck.length) throw new Error(`${r.slug}：上次更新到一半被打断，这些文件停在中间（${r.dir}）：${stuck.slice(0, 5).join('、')}`);
      for (const { f, old } of back) {
        if (old != null) { await run('checkout', '-q', 'HEAD', '--', f); continue; }
        await run('rm', '-q', '--cached', '--ignore-unmatch', '--', f);
        await rm(path.join(r.dir, f), { force: true });
      }
      // 只整理这次更新涉及的文件的暂存区：别的文件里用户 git add 过的照旧（分批，Windows 命令行有长度上限）
      for (let i = 0; i < changed.length; i += 100) await run('reset', '-q', 'HEAD', '--', ...changed.slice(i, i + 100));
    }
  }
  await rm(mergingFile(home), { force: true });
}

export async function apply({ root, home }) {
  await recover(home);
  say('检查新版本');
  const todo = await plan(root);
  // 上次换了代码、收尾没做完的也留着，这次一起收尾；换好一个记一个，半路出错下次还知道从哪换过来的
  const repos = await pending(home), last = await readJson(runFile(home), null);
  for (const r of todo) {
    await writeJson(mergingFile(home), { pid: process.pid, at: Date.now(), r });
    if (await git(r.dir, ['-c', 'commit.gpgsign=false', 'merge', '--quiet', '--no-edit', r.sha], { timeout: 5 * 60e3 }) == null) {
      await git(r.dir, ['merge', '--abort']);
      await rm(mergingFile(home), { force: true });
      throw new Error(`${r.slug}：没合上（${r.dir}）`);
    }
    // from 是最早从哪换过来的（外壳要不要重打看它），prev 是这一次更新前（新版不行就退到它）
    const owed = repos.find(o => o.dir === r.dir);
    if (owed) Object.assign(owed, { sha: r.sha, tag: r.tag, prev: r.from }); else repos.push({ ...r, prev: r.from });
    await writeJson(runFile(home), { phase: 'applied', at: Date.now(), repos });
    await rm(mergingFile(home), { force: true });
    say(`${r.slug.split('/')[1]} 已换成 ${r.tag}`);
  }
  if (!todo.length) {
    say('代码已是最新');
    // 代码早换好了、上次收尾没做完（外壳没换、安装脚本没跑）：这次接着收尾
    // 只差外壳没换的，服务不用再重启
    if (repos.length) await writeJson(runFile(home), { phase: 'applied', at: Date.now(), repos, ...(last?.phase === 'app' || last?.appOnly ? { appOnly: true } : {}) });
  }
  return repos;
}

// 跑一条命令，输出进日志；回退出码
const run = (bin, args, opts = {}) => new Promise(resolve => {
  const child = spawnCommand(bin, args, { stdio: 'inherit', ...opts });
  child.once('error', e => { console.error(e.message); resolve(127); });
  child.once('close', code => resolve(code ?? 1));
});
const node = (args, opts) => run(process.execPath, args, opts);

// 服务真的好用吗：主服务答得上、对话服务连得上、「猫窝」这段打得开。回哪里不对；好的回 ''
export async function sick(api, { tries = 20, wait = 1000, fetchImpl = fetch } = {}) {
  let why = '';
  for (let i = 0; i < tries; i++) {
    if (i) await sleep(wait);
    why = '';
    for (const [p, name] of [['/api/ping', '主服务没起来'], ['/term/api/sessions', '对话服务没起来'], ['/api/chat/resolve?id=catbox', '对话打不开']]) {
      const r = await fetchImpl(api + p, { signal: AbortSignal.timeout(15000) }).catch(() => null);
      if (r?.ok) { await r.body?.cancel?.().catch(() => {}); continue; }
      const said = r ? (await r.json().catch(() => null))?.error : '';
      why = said ? `${name}：${said}` : name;
      break;
    }
    if (!why) return '';
  }
  return why;
}
// 新版起不来：各仓库退回更新前那个提交。更新以后又有人改过的不碰，回 false
export async function rollback(repos) {
  let ok = true;
  for (const r of [...repos].reverse()) {
    const to = r.prev || r.from;
    if (!to || !await contains(r.dir, r.sha) || await git(r.dir, ['status', '--porcelain', '--untracked-files=no']) !== '' || await git(r.dir, ['merge-base', '--is-ancestor', to, 'HEAD']) == null) { ok = false; continue; }
    // 更新完又提交过别的：退回去会丢，不退
    if (await git(r.dir, ['log', '--format=%H', '--no-merges', `${to}..HEAD`, `^${r.sha}`]) !== '') { ok = false; continue; }
    if (await git(r.dir, ['reset', '--quiet', '--keep', to]) == null) ok = false;
  }
  return ok;
}

// 这次是 Agent 换的代码：出了毛病由它接着修，修不好按它动手前留的原样退
async function agentHands(home, { runner } = {}) {
  const s = await readState(home);
  if (!s?.hand || !s.kept?.length || s.settled === 'back' || !['wait', 'repair', 'owed'].includes(s.phase)) return null;
  const env = instanceEnv(home);
  let own = false;
  // 勾了「每步先问」：不起不逐步问的 Agent，要它做的留着说清楚
  const asks = !!(await readJson(path.join(personalDir(), AGENTS), null))?.askBeforeAct;
  await setState(home, { phase: 'wait', pid: process.pid, pidAt: Date.now() });
  const go = async (kind, opts) => {
    if (asks) return { status: 'fail', summary: '勾了「每步先问」，没让 Agent 接着做' };
    await setState(home, { phase: 'repair' });
    const got = await round(s.hand, kind, { home, lang: s.lang, ...opts }, { env, ...(runner ? { runner } : {}) }).catch(e => { console.error(e.message); return null; });
    if (got?.summary) await setState(home, { summary: [(await readState(home)).summary, got.summary].filter(Boolean).join('\n') });
    return got;
  };
  return {
    // 等空闲那阵子又有人改过、提交过的：照样修，但不整个退，免得把后来的也退掉
    look: async () => { own = s.look === await lookOf(s.kept); },
    heal: why => go('repair', { why }), // 重启以后要做的几步：做成了才划掉。回没做成的原因，做成了、没有要做的回 ''
    after: async () => {
      if (!s.after?.length) return '';
      const got = await go('after', { after: s.after });
      if (got?.status === 'ok') { s.after = []; await setState(home, { after: [] }); return ''; }
      return got?.question || got?.summary || 'Agent 没做成';
    },
    // 回 { ok, lost }：代码退没退回去；哪些数据文件没放回去
    back: async () => { if (!own) return { ok: false }; const { ok, saved } = await restore(s.kept, home); if (saved.length) await setState(home, { saved }); return { ok, lost: ok ? await putBack(home) : [] }; },
    end: (phase, extra = {}) => setState(home, { phase, ...extra }),
  };
}

// 退到的那版读不了新的存法：把换之前留的那份放回去（服务先停好）。has(文件)：那版有没有这个平台文件
const oldData = (home, has) => ({ books: !has('uid-book.mjs') && existsSync(oldBooksDir(home)), agents: !has('chat-agents.mjs') && existsSync(agentsBackup(home)), secret: !has('private-list.mjs') && hasPrivate(home) });
// 放不回去的一句话说清，不抛：服务这会儿停着，出了错也得接着起
async function dataBack(home, { books, agents, secret }, root) {
  const bad = [];
  if (books) try { putOldBack(home, personalDir()); } catch (e) { console.error(e.message); bad.push(`对话记录、设置没全放回去（${e.message}），旧的在 ${oldBooksDir(home)}`); }
  if (secret) try { await putPrivateBack({ home, dataDir: personalDir(), root }); } catch (e) { console.error(e.message); bad.push(`无痕对话没全放回左栏（${e.message}），内容都还在，换回新版就看得到`); }
  if (agents && !await putAgentsBack(home).catch(() => false)) bad.push(`有的对话长期上下文没放回去，原件在 ${agentsBackup(home)}`);
  return bad.join('；');
}
export async function back({ root, home, to = '', start = args => node([path.join(plat, 'bin', 'start.mjs'), ...args], { cwd: root }) }) {
  const sha = to && await git(root, ['rev-parse', '-q', '--verify', `${to}^{commit}`]);
  if (!sha) throw new Error('没有这个提交');
  if (await git(root, ['merge-base', '--is-ancestor', sha, 'HEAD']) == null) throw new Error('这个提交不在现在这版的历史里');
  if (await git(root, ['status', '--porcelain', '--untracked-files=no']) !== '') throw new Error('有本地改动没提交，先提交成一个单独的提交再退');
  const now = await git(root, ['rev-parse', 'HEAD']), had = new Set(String(await git(root, ['ls-tree', '--name-only', sha, 'platform/core/']) || '').split('\n').map(f => path.posix.basename(f))), data = oldData(home, f => had.has(f));
  // 退掉的留成分支，本机自己的提交要用再拣回来
  const kept = `catbox-undone-${new Date().toISOString().replace(/\D/g, '').slice(0, 14)}`;
  if (await git(root, ['branch', kept, now]) == null) throw new Error('现在这版没留成，没动手');
  await start(['stop']);
  if (await git(root, ['reset', '--quiet', '--keep', sha]) == null) { await start(['restart']); throw new Error('没退成，还是现在这版'); }
  const bad = await dataBack(home, data, root);
  await start(['restart']);
  say(`退回到 ${sha.slice(0, 9)}，退掉的留在分支 ${kept}${data.books ? `；退之前的对话记录、设置留在 ${path.join(home, 'before-back')}` : ''}${bad ? `。${bad}` : ''}`);
  return kept;
}

export async function finish({ root, home, runner, start = args => node([path.join(plat, 'bin', 'start.mjs'), ...args], { cwd: root }), check = sick, shell = refreshApp }) {
  const api = `http://127.0.0.1:${process.env.CATBOX_PORT || 4500}`;
  const call = (p, body) => fetch(api + p, { signal: AbortSignal.timeout(60000), ...(body ? { method: 'POST', headers: { 'X-Catbox': '1', 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}) }).then(r => (r.ok ? r.json() : null)).catch(() => null);
  const { repos = [], tries = 0, appOnly = false } = await readJson(runFile(home), {}) || {};
  let owed = '';   // 重启以后的几步没做成的原因：猫窝能照常用，留着能重试
  let undone = false;   // 退回去了：没有要接着收尾的
  const mark = (phase, error = '') => writeJson(runFile(home), { phase, tries, pid: process.pid, at: Date.now(), error, repos: phase === 'done' || undone ? [] : repos, ...(appOnly && phase === 'restart' ? { appOnly } : {}) });
  const hands = await agentHands(home, { runner });
  await mark('restart');
  try {
    // 装在猫窝外面、靠安装脚本链进来的：重跑一次它的安装（可以重复跑）
    for (const r of repos) {
      const script = path.join(r.dir, 'install.mjs');
      if (inside(r.dir, real(root)) || !existsSync(script)) continue;
      const install = async () => await node([script, root, '--api', api], { cwd: r.dir }) === 0, bad = `${r.slug} 的安装脚本没跑成`;
      if (!await install() && !(hands && await hands.heal(`${bad}（${script}）`) && await install())) throw new Error(bad);
    }
    if (!appOnly) {
      let code = await start(['all', '--wait']), why = await check(api);
      await hands?.look();
      if (why && hands) { await hands.heal(why); why = await check(api); if (!why) code = 0; }
      if (why) {
        // 新版在这台电脑上不行：自己退回更新前，别把用户晾在打不开的猫窝里
        const back = hands ? await hands.back() : { ok: await rollback(repos) };
        if (!back.ok) { await hands?.end('failed', { settled: 'stuck' }); throw new Error(`新版没跑起来（${why}），也没能自动退回原来的版本`); }
        undone = true;
        await hands?.end('failed', { settled: 'back' });
        // 退到的那版读不了新的存法：停好服务，把换之前的那份放回去
        const data = oldData(home, f => existsSync(path.join(root, 'platform', 'core', f)));
        let bad = '';
        if (data.books || data.agents || data.secret) { await start(['stop']); bad = await dataBack(home, data, root); }
        await start(['restart']);
        const still = await check(api);
        throw new Error(still ? `新版没跑起来（${why}），退回原来的版本后还是不行（${still}）` : `新版在这台电脑上没跑起来（${why}），已经自动退回原来的版本，${back.lost?.length ? `有几个文件没放回去：${back.lost.slice(0, 5).join('、')}` : bad || '对话和设置都没动'}`);
      }
      if (code !== 0) throw new Error('服务没重启（可能还有对话在忙），重启后才用上新版');
      await restartTemplates({ root, call, repos });
      // 重启以后才能做的几步；做的时候把猫窝弄坏了的，再修一回
      owed = await hands?.after() || '';
      const bad = hands ? await check(api) : '';
      if (bad) { await hands.heal(bad); const still = await check(api); if (still) throw new Error(`更新的最后几步没做好：${still}`); }
    } else owed = await hands?.after() || '';
    // 没有 Agent 能接（上次没退成记成了失败）：欠着的几步还在，不当做完了
    if (!hands) { const s = await readState(home); if (s?.kept && s.settled !== 'back' && s.after?.length) owed = s.after.join('；'); }
    // 走到这里就是用上新版了：不管谁换的，上次留的原样作废，下次更新照那时候的样子重新留
    if ((await readState(home))?.kept) await setState(home, { phase: owed ? 'owed' : 'done', settled: 'done' });
    // 外壳没换成不算更新没成：服务已经是新的，旧外壳照样能用
    const wrap = () => shell({ root, call, repos, done: () => mark('done') });
    try { await wrap().catch(async e => { if (!hands || /正在直播或导出/.test(e.message)) throw e; console.error(e.message); await hands.heal(`服务已经是新版、好用；只是${e.message}`); await hands.end(owed ? 'owed' : 'done'); await wrap(); }); }
    catch (e) { console.error(e.message); await mark('app', owed ? `重启以后的几步没做完：${owed}；${e.message}` : e.message); await call('/api/update/finished', {}); return; }
    if (owed) { await mark('app', `重启以后的几步没做完：${owed}`); await call('/api/update/finished', {}); return; }
    await mark('done');
  } catch (e) {
    console.error(e.message);
    // 还没重启成的（对话一直在忙）不算完：Agent 那边留在「等着重启」，再点一次接着来，重启后的几步也还做
    if (undone) await hands?.end('failed', { error: e.message });
    await mark('failed', e.message);
    process.exitCode = 1;
  }
  await call('/api/update/finished', {});
}

// 更新过的模板，正在跑的服务换成新代码；在直播、导出的由平台拒绝，留着等它自己睡下再起
async function restartTemplates({ root, call, repos }) {
  const dirs = repos.map(r => r.dir).filter(d => d !== real(root));
  if (!dirs.length) return;
  const nodes = (await call('/api/tree'))?.nodes || [], services = (await call('/api/procs?id=catbox'))?.services || [];
  for (const s of services.filter(x => x.managed && x.up)) {
    const template = nodes.find(n => n.id === s.owner)?.template, at = template && real(path.join(root, 'templates', template));
    if (at && dirs.some(d => inside(at, d))) await call('/api/procs/restart', { owner: s.owner, name: s.name });
  }
}

// 这一套装着的桌面外壳在哪（它自己记着程序在哪）：没装、是另一套的回 ''，不去动别人的
export async function ownApp(root) {
  const dest = desktopAppDir();
  if (!dest || !existsSync(dest)) return '';
  const packed = await readJson(path.join(dest, ...(IS_WIN ? ['resources'] : ['Contents', 'Resources']), 'repo.json'), null);
  return [packed?.dir || []].flat().some(d => real(d) === real(path.join(root, 'platform'))) ? dest : '';
}
// 桌面外壳：代码变了、这台装过才重新打；开着的退出再打开
async function refreshApp({ root, call, repos, done }) {
  const me = repos.find(r => r.dir === root || r.dir === real(root)), dest = await ownApp(root);
  if (!me || !dest) return;
  const changed = async (...paths) => await git(root, ['diff', '--quiet', me.from, 'HEAD', '--', ...paths]) == null;
  if (!await changed('platform/app', 'platform/scripts/build-app.mjs', 'platform/scripts/build-app.sh', 'platform/scripts/icon.swift', 'platform/scripts/app-info.plist', 'platform/web/logo.svg')) return;
  const appDir = path.join(plat, 'app');
  if (await changed('platform/app/package.json') && existsSync(path.join(appDir, 'node_modules')) && await run(...command('npm', ['install', '--no-audit', '--no-fund', '--no-package-lock']), { cwd: appDir }) !== 0) throw new Error('外壳要的依赖没装上');
  const isOpen = async () => (await processRows()).some(r => String(r.cmd || '').toLowerCase().includes((dest + path.sep).toLowerCase()));
  const open = await isOpen(), said = { why: '' };
  // 打包的输出照样进日志，留下最后说的原因
  const build = () => new Promise(resolve => {
    const child = spawn(process.execPath, [path.join(plat, 'scripts', 'build-app.mjs')], { cwd: root, stdio: ['ignore', 'inherit', 'pipe'], windowsHide: true });
    let tail = '';
    child.stderr.setEncoding('utf8').on('data', d => { process.stderr.write(d); tail = (tail + d).slice(-4000); });
    child.once('error', e => { said.why = e.message; resolve(127); });
    child.once('close', code => { said.why = /桌面外壳没打成：(.+)/.exec(tail.split('\n').findLast(l => l.includes('桌面外壳没打成：')) || '')?.[1] || (code === 3 ? 'CatBox 还开着，文件换不了' : ''); resolve(code ?? 1); });
  }), failed = () => new Error(`桌面外壳没换新${said.why ? `：${said.why}` : ''}`);
  // 在直播、导出：外壳先不动，关了会断
  if (open && ((await call('/api/busy'))?.busy || []).length) throw new Error('有对话正在直播或导出，外壳还没换新');
  if (!IS_WIN || !open) {
    if (await build() !== 0) throw failed();
    await done();   // 外壳重开时会把这个脚本一起收掉，先记下
    if (open) await call('/api/system/restart', { what: 'app' });
    return;
  }
  // Windows 上外壳开着换不了文件：请它退出（服务不停），打好再打开；没打成也把原来的打开
  const exe = path.join(dest, 'CatBox.exe');
  await run(exe, ['--quit-for-update']);
  for (let i = 0; i < 100 && await isOpen(); i++) await sleep(300);
  const code = await build();
  if (code === 0) await done();
  if (existsSync(exe)) spawn(exe, [], { detached: true, stdio: 'ignore' }).unref();
  if (code !== 0) throw failed();
}

if (process.argv[1] && real(process.argv[1]) === real(fileURLToPath(import.meta.url))) {
  const at = { root: path.dirname(plat), home: homeDir(plat) }, job = { apply, finish, back }[process.argv[2]];
  if (!job) { console.error('用法：node platform/bin/self-update.mjs <apply|finish|back <提交>>'); process.exit(2); }
  await job({ ...at, to: process.argv[3] || '' }).catch(e => { console.error(`【出错】${e.message}`); process.exitCode = 1; });
}
