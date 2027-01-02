#!/usr/bin/env node
// 工作树收工：一条命令做完「跑提交档测试 → 合回 main → 停这份工作树的试用版 → 收掉还在工作树里跑的进程 → 删工作树和分支」。
// 各测各的：改到 platform/ 的跑平台提交档，改到配了测试的模板的跑那个模板的；这份代码已经全过的不重跑，没过不合。
//   node ~/CatBox/platform/bin/worktree-done.mjs <名>          （<名> 是 .worktrees/<名> 和分支名）
//   node ~/CatBox/platform/bin/worktree-done.mjs <名> --no-merge  不合并，只收进程、删工作树（放弃这次改动时用，分支留着）
//   --no-test   不跑提交档测试（只改了文档、说明这类不影响程序的）
// 合不上（main 上有新提交）时自动无冲突 rebase main 后直接合回，不再重跑已跑过的提交档；有冲突则中止 rebase 停下。
import '../lib/help.mjs';
import { onlyArgs } from '../lib/args.mjs';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { availableParallelism } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { IS_WIN, alive, ancestors, cwdMap, processRows, shellArgv } from '../lib/os.mjs';
import { codeStamp, recordTestRun, testHome } from '../core/dev.mjs';
import { COMMIT_GOAL_MS, COMMIT_LIMIT_MS, TEMPLATE_GUARDS, calmMedian, changedTestFiles, consumePendingRun, findPendingRun, patchStamp, platformTouched, removedUiTexts, skillTests, staleTextTests, templateDeps, templateTests } from '../core/test-plan.mjs';
import { restartScope } from '../lib/restart-scope.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const main = (() => { try { return realpathSync.native(path.resolve(root, execFileSync('git', ['-C', root, 'rev-parse', '--git-common-dir'], { encoding: 'utf8' }).trim(), '..')); } catch { return root; } })();
onlyArgs('worktree-done.mjs <名> [--no-merge] [--no-test]', { flags: ['--no-merge', '--no-test'], words: 1 });   // --no-merge 写错一个字就会合回 main
const [name, ...flags] = process.argv.slice(2);
if (!name || name.startsWith('-') || /[\\/]|^\.\.?$/.test(name) || name.includes('..')) { console.error('用法：worktree-done.mjs <名> [--no-merge] [--no-test]'); process.exit(2); }
const wt = path.join(main, '.worktrees', name);
if (!existsSync(wt)) { console.error(`没有这个工作树：${wt}`); process.exit(1); }
const git = (...a) => execFileSync('git', ['-C', main, '-c', 'core.quotePath=false', ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const real = p => { try { return realpathSync.native(p); } catch { return p; } };
const norm = p => String(p || '').replace(/\\/g, '/').replace(/\/+$/, '');
const wtReal = real(wt), wtN = norm(wt), wtRealN = norm(wtReal);
// Windows 上同一个目录还有短名写法（RUNNER~1）、大小写也不分：带 ~ 的先换成全名再比
const under = n => [wtN, wtRealN].some(d => n === d || n.startsWith(`${d}/`) || (IS_WIN && `${n}/`.toLowerCase().startsWith(`${d}/`.toLowerCase())));
const inside = p => { const n = norm(p); return !!n && (under(n) || (IS_WIN && n.includes('~') && under(norm(real(n.replace(/^"|"$/g, '')))))); };
const sleep = ms => new Promise(r => setTimeout(r, ms));

// 1. 合回 main
const merge = !flags.includes('--no-merge');
let changed = [];
if (merge) {
  if (git('rev-parse', '--abbrev-ref', 'HEAD') !== 'main') { console.error(`${main} 现在不在 main 上，先切回去`); process.exit(1); }
  const checkWorktree = expected => {
    if (git('-C', wt, 'status', '--porcelain')) { console.error('工作树有未提交的改动，请提交后再合回'); process.exit(1); }
    if (git('-C', wt, 'rev-parse', 'HEAD') !== expected || git('rev-parse', `refs/heads/${name}`) !== expected) {
      console.error('工作树的提交已变动，请重新检查和测试后再合回');
      process.exit(1);
    }
  };
  const testedHead = git('rev-parse', `refs/heads/${name}`);
  checkWorktree(testedHead);
  // 提交档测试：各测各的。改到 platform/ 的跑平台的，改到配了测试的模板的跑那个模板的；这份代码最近一次已经全过就不重跑，合回 main 后再入主记录
  const touched = git('-c', 'core.quotePath=false', 'diff', '--name-only', '--no-renames', `main...${name}`).split('\n').filter(Boolean);
  const toPromote = [];
  let testHomeDir = '';
  changed = touched;
  if (!flags.includes('--no-test') && existsSync(path.join(wt, 'platform', 'bin', 'test.mjs'))) {
    const wplat = path.join(wt, 'platform'), home = testHome(wplat);
    testHomeDir = home;
    const lastRuns = file => { try { return JSON.parse(readFileSync(path.join(home, file), 'utf8')).runs || []; } catch { return []; } };
    // 新写或改过的测试，最先并发多跑几遍（模拟机器忙，抓先后和偶发问题）：要挂就在头十几秒挂，不等别的跑完
    const changedTests = changedTestFiles(wt, touched);
    const flakeRuns = process.env.CATBOX_FLAKE_RUNS != null ? Math.max(0, Number(process.env.CATBOX_FLAKE_RUNS) || 0) : (changedTests.length > 12 ? 2 : 3);
    if (changedTests.length && flakeRuns >= 2) {
      console.log(`新写或改过的测试（${changedTests.length} 个），合回前并发跑 ${flakeRuns} 遍查不稳：${changedTests.map(x => path.basename(x.file)).join('、')}`);
      const tasks = [];
      for (const item of changedTests) {
        const args = item.area === 'template'
          ? ['bin/test.mjs', '--template', item.template, path.join(wt, item.file)]
          : ['bin/test.mjs', path.join(wt, item.file)];
        for (let i = 1; i <= flakeRuns; i++) tasks.push({ item, round: i, args });
      }
      const lanes = Math.max(2, Math.min(6, availableParallelism(), tasks.length));
      const queue = [...tasks], failed = [];
      const anyBrowser = changedTests.some(item => item.area !== 'template' && /_browser|playwright/i.test(readFileSync(path.join(wt, item.file), 'utf8')));
      const shared = anyBrowser ? await (await import(pathToFileURL(path.join(wplat, 'test', '_browser.mjs')).href)).launchSharedBrowser() : null;
      const runEnv = { ...process.env, CATBOX_TEST_NO_RECORD: '1', ...(shared ? { CATBOX_PW_WS: shared.wsEndpoint() } : {}) };
      try {
        await Promise.all(Array.from({ length: lanes }, async () => {
          for (let job; (job = queue.shift());) {
            if (failed.length) break;
            const r = await new Promise(resolve => {
              const chunks = [];
              const child = spawn(process.execPath, job.args, { cwd: wplat, env: runEnv, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
              const push = d => chunks.push(d);
              child.stdout.on('data', push); child.stderr.on('data', push);
              child.on('error', e => resolve({ code: 1, text: e.message }));
              child.on('close', code => resolve({ code: code ?? 1, text: Buffer.concat(chunks).toString('utf8') }));
            });
            if (r.code !== 0) failed.push({ ...job, text: r.text });
          }
        }));
      } finally {
        await shared?.close().catch(() => {});
      }
      if (failed.length) {
        const f = failed[0];
        console.error(`✖ ${f.item.file} 并发验证第 ${f.round}/${flakeRuns} 遍没过（可能是先后或偶发问题）：`);
        process.stderr.write(f.text.slice(-4000));
        console.error('\n先修好再合回（什么都没合、没删）');
        process.exit(1);
      }
      console.log(`✔ ${changedTests.length} 个改过的测试并发跑 ${flakeRuns} 遍全过`);
      checkWorktree(testedHead);
    }
    const areas = [];
    if (platformTouched(touched)) areas.push({ label: '平台', dir: wplat, file: 'dev-tests.json', args: ['bin/test.mjs'] });
    // 模板自己没改、它引到的别处改了，也跑
    const uses = t => [`templates/${t.template}`, ...templateDeps(wt, t.template)];
    for (const t of templateTests(wt)) if (touched.some(f => uses(t).some(d => f === d || f.startsWith(`${d}/`)))) areas.push({ label: `模板「${t.name}」`, dir: t.dir, file: t.file, args: ['bin/test.mjs', '--template', t.template] });
    let platformFresh = false;   // 平台提交档就是对着现在这份模板过的
    for (const a of areas) {
      const stamp = codeStamp(a.dir);
      const patch = patchStamp(a.dir);
      const recorded = lastRuns(a.file).find(r => r.stamp && r.stamp === stamp && r.tier !== 'push');
      let done = recorded?.ok ? recorded : findPendingRun(home, a.file, stamp, { patch });
      if (done?.ok) console.log(`${a.label}提交档测试：这份改动已经全过（${Math.round(done.durationMs / 1000)} 秒）`);
      else {
        console.log(`${a.label}提交档测试：这份代码还没全过，现在跑`);
        const r = spawnSync(process.execPath, a.args, { cwd: wplat, stdio: 'inherit' });
        if (r.status !== 0) { console.error(`${a.label}提交档测试没过：先修好（是测试本身写错或不稳就修测试），再跑一次（什么都没合、没删）`); process.exit(1); }
        checkWorktree(testedHead);
        done = findPendingRun(home, a.file, stamp, { patch }) || lastRuns(a.file)[0];
      }
      if (a.label === '平台') platformFresh = !!done?.ok && (done.tplStamp || '') === codeStamp(path.join(wt, 'templates'));
      if (done?.ok && !recorded?.ok) toPromote.push({ file: a.file, dir: a.dir, entry: done, oldStamp: done.stamp, patch });
      const median = a.label === '平台' ? calmMedian(done && !recorded ? [done, ...lastRuns(a.file)] : lastRuns(a.file)) : null;
      if (median > COMMIT_LIMIT_MS) console.log(`⚠️ 平台提交档核心那批最近不忙时的中位数 ${Math.round(median / 1000)} 秒，超过 ${COMMIT_LIMIT_MS / 1000} 秒：合完照规范优化到 ${COMMIT_GOAL_MS / 1000} 秒以下`);
    }
    const guards = TEMPLATE_GUARDS.filter(f => existsSync(path.join(wplat, f)));
    if (guards.length && !platformFresh && touched.some(f => f.startsWith('templates/'))) {
      console.log('改了模板：跑平台里查模板的几份测试');
      const r = spawnSync(process.execPath, ['bin/test.mjs', ...guards], { cwd: wplat, stdio: 'inherit' });
      if (r.status !== 0) { console.error('平台里查模板的测试没过：先修好再合回（什么都没合、没删）'); process.exit(1); }
    }
    const ofSkills = skillTests(wt).filter(t => touched.some(f => f.startsWith(`${t.split('/').slice(0, 2).join('/')}/`)));
    if (ofSkills.length) {
      console.log(`改了技能：跑它自己的测试 ${ofSkills.join('、')}`);
      const r = spawnSync(process.execPath, ['bin/test.mjs', ...ofSkills.map(f => path.join(wt, f))], { cwd: wplat, stdio: 'inherit' });
      if (r.status !== 0) { console.error('技能的测试没过：先修好再合回（什么都没合、没删）'); process.exit(1); }
    }
    // 新增或改到了模板里只在推送档才跑的测试文件，或者改了界面文字而模板推送档测试还在认旧文字：合并前先跑过它，不等到推送才发现挂了
    const oldTexts = removedUiTexts(wt);
    const listTplTestFiles = dir => {
      const found = [];
      const walk = d => {
        for (const e of readdirSync(d, { withFileTypes: true })) {
          if (['node_modules', '.git', '.catbox', '.local'].includes(e.name)) continue;
          const p = path.join(d, e.name);
          if (e.isDirectory()) walk(p);
          else if (/\.test\.m?js$/.test(e.name) && !e.name.startsWith('_')) found.push(path.relative(wt, p).split(path.sep).join('/'));
        }
      };
      try { walk(dir); } catch { /* 忽略 */ }
      return found;
    };
    for (const t of templateTests(wt)) {
      const direct = touched
        .filter(f => f.startsWith(`templates/${t.template}/`) && /\.test\.m?js$/.test(f) && existsSync(path.join(wt, f)))
        .filter(f => !t.command.includes(path.basename(f)));
      const tplTouched = touched.some(f => f.startsWith(`templates/${t.template}/`));
      const byText = tplTouched && oldTexts.length
        ? staleTextTests(
          listTplTestFiles(t.dir).filter(f => !t.command.includes(path.basename(f)) && !direct.includes(f)),
          f => { try { return readFileSync(path.join(wt, f), 'utf8'); } catch { return ''; } },
          oldTexts,
        )
        : [];
      const extra = [...direct, ...byText];
      if (!extra.length) continue;
      console.log(`模板「${t.name}」${byText.length ? '改动了界面文字或推送档测试' : '改动了推送档测试'}，合回前先跑：${extra.map(f => path.basename(f)).join('、')}`);
      const r = spawnSync(process.execPath, ['bin/test.mjs', '--template', t.template, ...extra.map(f => path.join(wt, f))], { cwd: wplat, stdio: 'inherit' });   // 环境跟推送档一样，不会合回时过、推送时挂
      if (r.status !== 0) { console.error(`模板「${t.name}」的推送档测试没过：先修好再合回（什么都没合、没删）`); process.exit(1); }
    }
  }
  // 别的 git 命令正占着仓库（index.lock）：等它放开再合，最多半分钟；不替它删锁
  const mergeWhenFree = head => {
    for (let i = 0; ; i++) {
      try { return git('merge', '--ff-only', head); }
      catch (e) {
        if (i >= 60 || !/index\.lock/.test(String(e.stderr || ''))) throw e;
        if (!i) console.log('别的 git 命令正占着仓库，等它放开再合');
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500);
      }
    }
  };
  const ffMerge = head => { mergeWhenFree(head); console.log(`合回 main：${git('log', '--oneline', '-1')}`); };
  checkWorktree(testedHead);
  try { ffMerge(testedHead); }
  catch (err) {
    const behind = spawnSync('git', ['-C', main, 'merge-base', '--is-ancestor', 'main', name], { stdio: 'ignore' }).status !== 0;
    if (!behind) { console.error(`合不上：${String(err.stderr || err.message || '').trim()}`); process.exit(1); }
    const rb = spawnSync('git', ['-C', wt, 'rebase', 'main'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    if (rb.status !== 0) {
      spawnSync('git', ['-C', wt, 'rebase', '--abort'], { stdio: 'ignore' });
      console.error(`合不上：main 上有冲突，自动 rebase 失败。先在 ${wt} 里手动 git rebase main 解决冲突、重测，再跑一次（什么都没删）`);
      process.exit(1);
    }
    console.log('main 上有新提交，已自动无冲突 rebase，直接合回（不重跑测试）');
    const rebased = git('rev-parse', `refs/heads/${name}`);
    checkWorktree(rebased);
    try { ffMerge(rebased); }
    catch (err2) { console.error(`自动 rebase 后仍合不上：${String(err2.stderr || err2.message || '').trim()}`); process.exit(1); }
  }
  for (const p of toPromote) {
    const dest = path.join(testHomeDir, p.file);
    mkdirSync(path.dirname(dest), { recursive: true });
    // 记的是真测过的那份的指纹：自动 rebase 后跟 main 上别人的改动凑在一起的那份没测过，推送档对不上指纹会补跑一次
    const finalEntry = { ...p.entry };
    delete finalEntry.patch;
    await recordTestRun(dest, finalEntry).catch(() => {});
    consumePendingRun(testHomeDir, p.file, p.oldStamp, p.patch);
  }
}

// 2. 这份工作树起的试用版（bin/staging.mjs，各用各的端口）：起着就用它自己的脚本停，连临时数据一起删；Mac 上经 staging.sh，外壳也停
const staging = path.join(wt, 'platform', 'bin', 'staging.mjs');
if (existsSync(staging) && spawnSync(process.execPath, [staging, 'info'], { stdio: 'ignore', windowsHide: true }).status === 0) {
  const [sh] = shellArgv({ login: false }), zsh = /zsh$/.test(sh);
  spawnSync(zsh ? sh : process.execPath, [zsh ? path.join(wt, 'platform', 'scripts', 'staging.sh') : staging, 'stop'], { stdio: 'inherit', windowsHide: true });   // 没停成的下面按目录兜底
}
const rows = await processRows();

// 3. 还在工作树里的进程（工作目录或命令行在里面）：自己和一路上级（跑这个脚本的 shell）不算
const self = new Set([process.pid, ...ancestors(rows, process.pid)]);
// 和自己同一进程组的（同一条管道里的 grep、tail 这些）也不算：收了它们，这个脚本自己的输出就断了
const myGroup = rows.find(r => r.pid === process.pid)?.pgid;
const cand = rows.filter(r => !self.has(r.pid) && !(myGroup && r.pgid === myGroup));
const cwds = await cwdMap(cand.map(r => r.pid));
const hit = cand.filter(r => inside(cwds.get(r.pid)) || r.cmd.split(/\s+/).some(t => inside(t)));
if (hit.length) {
  console.log(`收掉工作树里还在跑的 ${hit.length} 个进程：`);
  for (const r of hit) console.log(`  ${r.pid} ${r.cmd.slice(0, 120)}`);
  for (const r of hit) { try { process.kill(r.pid, 'SIGTERM'); } catch { /* 已经没了 */ } }
  for (let i = 0; i < 30 && hit.some(r => alive(r.pid)); i++) await sleep(150);
  for (const r of hit.filter(x => alive(x.pid))) { try { process.kill(r.pid, 'SIGKILL'); } catch { /* 已经没了 */ } }
}

// 4. 删工作树和分支（工作树里有没提交的改动就停下，不硬删）
// Windows 上刚退的进程还占着目录一小会儿：git 查过没有没提交的改动、注销了工作树，最后删目录那一下报没权限。已经注销的，剩下的空壳等它放开再删
try { git('worktree', 'remove', wt); }
catch (e) {
  const listed = git('worktree', 'list', '--porcelain').split(/\r?\n/).some(l => l.startsWith('worktree ') && inside(l.slice(9)));
  const why = listed ? e : await rm(wt, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }).then(() => null, err => err);
  if (why) { console.error(`${listed ? '工作树删不掉（多半有没提交的改动）' : '工作树注销了，目录还被别的程序占着，关掉它再手动删'}：${String(why.stderr || why.message).trim()}`); process.exit(1); }
}
console.log(`删了工作树 ${path.relative(main, wt)}`);
if (merge) { try { git('branch', '-d', name); console.log(`删了分支 ${name}`); } catch (e) { console.error(`分支没删：${String(e.stderr || e.message).trim()}`); } }
// 5. 若本次合回改了安卓源码且本机配了打包环境，顺手在本地打好最新正式 APK 供已配对手机更新
if (merge && existsSync(path.join(main, 'platform', 'core', 'android-update.mjs'))) {
  try {
    const { createAndroidUpdate } = await import(pathToFileURL(path.join(main, 'platform', 'core', 'android-update.mjs')).href);
    const r = await createAndroidUpdate({ selfDir: path.join(main, 'platform'), home: path.join(main, 'runtime') }).ensureBuilt();
    if (r?.built) console.log(`已本地刷新安卓正式包（versionCode=${r.versionCode}）`);
  } catch (e) { console.error(`本地刷新安卓正式包未完成：${e.message}`); }
}
// 6. 网页一合回就生效，服务要重启才换：改到服务端的写明要跑哪条，不然新网页配旧服务，新接口都是 404
const { main: mainSide, chat: chatSide } = restartScope(path.join(main, 'platform'), changed);
if (merge && (chatSide || mainSide)) console.log(`⚠️ 改到了服务端，正式版还在跑旧代码，现在就重启：platform/scripts/start.sh ${chatSide ? 'all --wait' : 'main'}`);
