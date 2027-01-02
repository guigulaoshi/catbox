#!/usr/bin/env node
// 自动测试（提交、推送两类的单测和无头界面测试），分法和排法见 core/test-plan.mjs：
//   node bin/test.mjs              提交档。工作树里只跑这次改动碰到的（pickCommitTests、pickPushTests），别处整档跑 test/*.test.mjs；共用一个无头浏览器，结果记进数据目录的 dev-tests.json
//   node bin/test.mjs --all        提交档整档跑，工作树里也是
//   node bin/test.mjs --map        提交档整档跑，顺带记各碰过哪些文件的哪几行（推送前的那次用它）
//   node bin/test.mjs --push       推送档：全部 *.push.test.mjs 各开一个进程跑（各记各碰过哪些源文件的哪几行，test-touch.json）
//   node bin/test.mjs --template <名> [--push]   模板自己的测试（template.json 的 test：command 是提交档，push 是推送档），记进 dev-tests/<名>.json
//   node bin/test.mjs --template <名> <文件…>   只跑模板的这几份（绝对路径），环境跟整档跑时一样，不记
//   node bin/test.mjs test/x.test.mjs …   只跑这几个，不记
// 核心那批最近三次的中位数超过 130 秒就打一行提醒：照规范现在就优化到 120 秒以下。
import '../lib/help.mjs';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { availableParallelism, loadavg, tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import { codeStamp, parseTestOutput, recordTestRun, testHome } from '../core/dev.mjs';
import { COMMIT_GOAL_MS, COMMIT_LIMIT_MS, calmMedian, changedLines, diffSince, inWorktree, listedFiles, listTests, orderByDuration, patchStamp, pickCommitTests, pickPushTests, readDurations, readTouch, removedUiTexts, saveDurations, savePendingRun, saveTouch, setLive, staleTextTests, templateTests, touchedFiles } from '../core/test-plan.mjs';
import { endTree, spawnShell } from '../lib/os.mjs';
import { SNAPSHOT_ENV } from '../lib/push-snapshot.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const plat = path.dirname(here);
const root = path.dirname(plat);
const home = testHome(plat);
// 推送前另检出的那份测的就是 main 上的提交：直接入主记录，不当工作树暂存
const wt = inWorktree(plat) && !process.env[SNAPSHOT_ENV];
const argv = process.argv.slice(2);
const pushMode = argv.includes('--push'), mapMode = argv.includes('--map');
const tplAt = argv.indexOf('--template'), tplName = tplAt >= 0 ? argv[tplAt + 1] : '';
const picked = argv.filter((a, i) => !a.startsWith('--') && (tplAt < 0 || i !== tplAt + 1));
const showLive = !process.env.CATBOX_TEST_NO_RECORD;
const record = showLive && !picked.length;
const started = Date.now();
// 开跑时机器忙不忙（别的对话也在跑测试时慢一倍很平常）：算「超没超时」只看不忙时跑的
const loadAtStart = Math.round(loadavg()[0] * 10) / 10;
// 测试结果绑定开跑时的代码；两头的指纹一致才允许复用通过记录
// 平台的提交档里有好些直接读模板的代码：模板那时是哪份（tplStamp）也记下，模板改了就不算测过
const testedCode = dir => record ? { stamp: codeStamp(dir), patch: wt ? patchStamp(dir) : '', ...(dir === plat ? { tplStamp: codeStamp(path.join(root, 'templates')) } : {}) } : {};
function changedDuringTest(dir, before) {
  if (!record) return false;
  const after = testedCode(dir);
  if (after.stamp === before.stamp && after.patch === before.patch && after.tplStamp === before.tplStamp) return false;
  console.error('测试期间代码有变动，请对当前代码重跑');
  return true;
}
// 这一轮的临时目录：测试里建的临时文件夹、无头浏览器的资料都落在这里，跑完整个删掉
const scratch = mkdtempSync(path.join(process.env.CATBOX_TEST_TMP || tmpdir(), 'catbox-t-'));
// 测试里 git 检出不改换行：Windows 上 git 默认开着 core.autocrlf，检出的文件变成 CRLF，跟 Mac 上读到的不一样（接在已有的 GIT_CONFIG_* 后面）
const gitN = Number(process.env.GIT_CONFIG_COUNT) || 0;
// Git Bash 会把 /tmp 挂到原生临时目录，测试结束前后都要保持这一目录有效。
const tempImport = pathToFileURL(path.join(plat, 'test', '_tmp.mjs')).href;
const baseEnv = {
  ...process.env, CATBOX_TEST: '1', CATBOX_TEST_TMP: scratch, TMPDIR: scratch, CATBOX_TRASH: path.join(scratch, 'Trash'),
  NODE_OPTIONS: [process.env.NODE_OPTIONS, `--import="${tempImport}"`].filter(Boolean).join(' '),
  GIT_CONFIG_COUNT: String(gitN + 1), [`GIT_CONFIG_KEY_${gitN}`]: 'core.autocrlf', [`GIT_CONFIG_VALUE_${gitN}`]: 'false',
};

delete baseEnv[SNAPSHOT_ENV];   // 只管这一层，测试里起的不算

// 跑一次 node --test，输出照样打出来（quiet 时攒着最后一起打），回 { code, text, ms, durations }（durations：各文件用例耗时加起来）
// 默认并发比核数少 2、最多 4 路，避免多核机吃满并发拉起大量 Node 与 Chromium 子进程；支持 CATBOX_TEST_CONCURRENCY 覆盖
const testConcurrency = Math.max(1, Number(process.env.CATBOX_TEST_CONCURRENCY) || Math.max(2, Math.min(4, availableParallelism() - 2)));
// 一条测试最多跑这么久，到点算没过并报出名字；测完不等残留的句柄、文件进程直接退：不然一条卡住整批静默挂到 CI 超时，看不出是谁
const TEST_TIMEOUT_MS = Number(process.env.CATBOX_TEST_TIMEOUT_MS) || (pushMode ? 15 : 5) * 60000;
// 死循环的测试连自己的时限都轮不到执行，停也停不下：单条时限的两倍多还没有新输出，就整棵强停，报出是哪几个文件
const STUCK_MS = TEST_TIMEOUT_MS * 2 + 10000;
function watch(child, files, chunks) {
  let last = Date.now();
  const beat = () => { last = Date.now(); };
  child.stdout.on('data', beat); child.stderr.on('data', beat);
  const t = setInterval(() => {
    if (Date.now() - last < STUCK_MS) return;
    clearInterval(t);
    const say = Buffer.from(`\n✖ 卡死了，${Math.round(STUCK_MS / 1000)} 秒没有动静，已强停：${files.join('、')}\n`);
    chunks.push(say); process.stdout.write(say);
    void endTree(child.pid);
  }, Math.min(5000, STUCK_MS / 4));
  child.on('close', () => clearInterval(t));
}
function nodeTest(files, { env = {}, quiet = false } = {}) {
  return new Promise(resolve => {
    const durFile = path.join(scratch, `dur-${Math.random().toString(36).slice(2)}.json`);
    const conc = Math.min(testConcurrency, Math.max(1, files.length));
    const args = ['--test', `--test-concurrency=${conc}`, `--test-timeout=${TEST_TIMEOUT_MS}`, '--test-force-exit', '--test-reporter=spec', '--test-reporter-destination=stdout', `--test-reporter=${pathToFileURL(path.join(plat, 'test', '_dur-reporter.mjs')).href}`, `--test-reporter-destination=${durFile}`, ...files.map(f => (path.isAbsolute(f) || /[\\/]/.test(f) ? f : `test/${f}`))];
    const t0 = Date.now(), chunks = [];
    const child = spawn(process.execPath, args, { cwd: plat, env: { ...baseEnv, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    const out = d => { if (!quiet) process.stdout.write(d); chunks.push(d); };
    child.stdout.on('data', out); child.stderr.on('data', out);
    watch(child, files.map(f => path.basename(f)), chunks);
    child.on('close', code => {
      let durations = {};
      try { durations = JSON.parse(readFileSync(durFile, 'utf8')); } catch { /* 没写出来就不记 */ }
      const text = Buffer.concat(chunks).toString('utf8');
      if (quiet) process.stdout.write(text);
      resolve({ code: code ?? 1, text, ms: Date.now() - t0, durations });
    });
  });
}

// 一个文件一个进程，几条道一起跑（文件按给的先后领），每个跑完整段打出来；回 [{ file, code, text, ms }]，ms 是这个文件真花的墙钟时间
async function runFiles(files, lanes, envOf = () => ({})) {
  const queue = [...files], results = [];
  await Promise.all(Array.from({ length: Math.min(lanes, files.length) }, async () => {
    for (let f; (f = queue.shift());) results.push({ file: f, ...(await nodeTest([f], { quiet: true, env: envOf(f) })) });
  }));
  return results;
}
// 几个进程的输出合起来算：每个各解析再加起来（直接拼起来解析只认得第一段的总数）
function parseMany(rs) {
  const ps = rs.map(r => parseTestOutput(r.text));
  const tiers = { mac: { pass: 0, fail: 0 }, android: { pass: 0, fail: 0 }, ios: { pass: 0, fail: 0 } };
  for (const p of ps) for (const k of Object.keys(tiers)) { tiers[k].pass += p.tiers?.[k]?.pass || 0; tiers[k].fail += p.tiers?.[k]?.fail || 0; }
  const cases = ps.flatMap(p => p.cases).sort((a, b) => b.ms - a.ms);
  const crashed = rs.filter((r, i) => r.code !== 0 && !ps[i].fail).map(r => r.file);   // 退出码不是 0 却没有没过的用例：整个文件崩了
  return { pass: ps.reduce((n, p) => n + p.pass, 0), fail: ps.reduce((n, p) => n + p.fail, 0) + crashed.length, cases: [...cases, ...crashed.map(f => ({ ok: false, name: f ? `${f} 整个文件没跑完` : "测试进程没正常退出", ms: 0, platform: 'mac' }))], tiers };
}
const headNow = () => { try { return execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }).trim(); } catch { return ''; } };
const msOf = rs => Object.assign({}, ...rs.map(r => r.durations));

// 每个文件一个进程，各记各碰过的文件
async function runMapped(files) {
  const touchImport = pathToFileURL(path.join(plat, 'test', '_touch.mjs')).href;
  const lanes = testConcurrency;
  const tag = f => f.replace(/\W+/g, '_');
  const rs = await runFiles(orderByDuration(files, readDurations(home)), lanes, f => ({ NODE_V8_COVERAGE: path.join(scratch, `cov-${tag(f)}`), CATBOX_TOUCH_LOG: path.join(scratch, `read-${tag(f)}.log`), CATBOX_TOUCH_ROOT: root + path.sep, NODE_OPTIONS: `${baseEnv.NODE_OPTIONS} --import="${touchImport}"` }));
  return rs.map(r => ({ ...r, touched: { ...touchedFiles(path.join(scratch, `cov-${tag(r.file)}`), path.join(scratch, `read-${tag(r.file)}.log`), root), '@head': headNow() } }));
}

// 模板自己的测试：在模板目录跑它写的命令，输出照样打出来，记进 dev-tests/<名>.json
function runTemplate(t, push, files = []) {
  return new Promise(resolve => {
    const t0 = Date.now(), chunks = [];
    const opts = { cwd: t.cwd, env: { ...baseEnv, CATBOX_HEADLESS: '1', CATBOX_API: 'http://127.0.0.1:9' }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true };   // 不读正式版：结果不随这台机器现在的样子变
    const pre = path.join(t.cwd, 'test', '_tmp.mjs');   // 模板整档跑时先载入的那份，单跑几个文件也带上
    const child = files.length ? spawn(process.execPath, [...(existsSync(pre) ? ['--import', pathToFileURL(pre).href] : []), '--test', `--test-timeout=${TEST_TIMEOUT_MS}`, ...files], opts) : spawnShell(push ? t.push : t.command, opts);
    const out = d => { process.stdout.write(d); chunks.push(d); };
    child.stdout.on('data', out); child.stderr.on('data', out);
    watch(child, files.length ? files.map(f => path.basename(f)) : [`模板「${t.name}」的测试`], chunks);
    child.on('error', () => resolve({ code: 1, text: '', ms: Date.now() - t0 }));
    child.on('close', code => resolve({ code: code ?? 1, text: Buffer.concat(chunks).toString('utf8'), ms: Date.now() - t0 }));
  });
}

let exitCode = 0;
let liveKey = '';   // 正在跑的这一档（测试页「正在测」），跑完摘掉
// 整轮共用一个无头浏览器：界面测试各文件连上去开页面，不各起一个（几十个浏览器同时起最占时间）
const needsBrowser = !tplName && !process.env.CATBOX_PW_WS && (!picked.length || picked.some(f => {
  const full = path.isAbsolute(f) || /[\\/]/.test(f) ? path.resolve(plat, f) : path.join(plat, 'test', f);
  try { return /_browser|playwright/i.test(readFileSync(full, 'utf8')); } catch { return true; }
}));
const shared = needsBrowser ? await (await import('../test/_browser.mjs')).launchSharedBrowser() : null;
if (shared) baseEnv.CATBOX_PW_WS = shared.wsEndpoint();
try {
  const { commit, push } = listTests(plat);
  if (tplName) {
    const t = templateTests(root).find(x => x.template === tplName);
    if (!t) { console.error(`模板 ${tplName} 没配测试（template.json 的 test）`); exitCode = 2; }
    else {
      const before = testedCode(t.dir);
      if (record) { liveKey = `tpl:${tplName}:${pushMode ? 'push' : 'commit'}`; setLive(home, liveKey, pushMode ? t.push : t.command); }
      const r = await runTemplate(t, pushMode, picked);
      const parsed = parseTestOutput(r.text);
      const has = parsed.pass + parsed.fail > 0;
      const ok = r.code === 0 && (!has || parsed.ok) && !changedDuringTest(t.dir, before);
      exitCode = ok ? 0 : 1;
      if (record) {
        const entry = { at: started, ...before, ok, pass: has ? parsed.pass : (ok ? 1 : 0), fail: has ? parsed.fail : (ok ? 0 : 1), durationMs: r.ms, tiers: parsed.tiers, cases: parsed.cases, ...(pushMode ? { tier: 'push' } : {}), platform: process.platform };
        if (wt) savePendingRun(home, t.file, entry);
        else {
          mkdirSync(path.join(home, 'dev-tests'), { recursive: true });
          await recordTestRun(path.join(home, t.file), entry);
        }
      }
      console.log(`\n模板「${t.name}」${picked.length ? '挑出来的' : pushMode ? '推送档' : '提交档'}测试：过了 ${parsed.pass}，没过 ${parsed.fail}，用了 ${Math.round(r.ms / 1000)} 秒`);
    }
  } else if (picked.length) {
    if (showLive) { liveKey = `run:${process.pid}`; setLive(home, liveKey, picked.map(f => path.basename(f))); }
    exitCode = (await nodeTest(picked)).code;
  } else if (pushMode) {
    const rs = await runMapped(push);
    exitCode = rs.some(r => r.code !== 0) ? 1 : 0;
    if (record) {
      saveDurations(home, msOf(rs), [...commit, ...push]);
      saveTouch(home, Object.fromEntries(rs.filter(r => r.code === 0).map(r => [r.file, r.touched])));
    }
    const all = parseMany(rs), pass = all.pass, failed = all.cases.filter(c => !c.ok).map(c => c.name);
    console.log(`\n推送档自动测试：${rs.length} 个文件，过了 ${pass}，没过 ${failed.length}${failed.length ? `：\n  ${failed.join('\n  ')}` : ''}`);
  } else {
    const before = testedCode(plat);
    const durations = readDurations(home), read = f => { try { return readFileSync(path.join(plat, 'test', f), 'utf8'); } catch { return ''; } };
    // 工作树里只跑受影响的：整档由每晚推送前那次兜底。别处（推送前、公开版自己跑、CI）整档
    const some = wt && !argv.includes('--all') && !mapMode, changed = some || wt ? changedLines(plat) : {}, touch = readTouch(home), since = h => diffSince(root, h, Object.keys(changed)), rel = path.relative(root, plat).split(path.sep).join('/');
    const pick = some ? pickCommitTests({ files: commit, changed, listed: listedFiles(plat), touch, since, rel, text: read }) : { files: commit, full: '' };
    if (some) console.log(pick.full ? `整档跑：${pick.full}` : `只跑受影响的：提交档 ${pick.files.length} / ${commit.length} 份`);
    // 1. 提交档：计时。一次 node --test 一起跑，上次慢的排前面先开跑；要记对照表的各开一个进程
    if (record) { liveKey = 'commit'; setLive(home, liveKey, pick.files.length < commit.length ? `受影响的 ${pick.files.length} 份` : '核心那批'); }
    const t0 = Date.now(), mapped = mapMode ? await runMapped(pick.files) : null;
    const coreRs = mapped || [{ file: '', ...(await nodeTest(orderByDuration(pick.files, durations))) }], core = { ms: Date.now() - t0 }, coreParsed = parseMany(coreRs);
    if (mapped && record) saveTouch(home, Object.fromEntries(mapped.filter(r => r.code === 0).map(r => [r.file, r.touched])));
    // 2. 受影响的推送档 + 改了界面文字时还认旧文字的：不计时。整档跑的那次后面紧跟着全部推送档，不在这里跑
    const near = wt && !mapMode ? pickPushTests({ files: push, changed, touch, since, durations, rel, text: read }) : { run: [], later: [] };
    const byText = wt && !mapMode ? staleTextTests(push.filter(f => !near.run.includes(f)), read, removedUiTexts(plat)) : [];
    const extraFiles = [...near.run, ...byText], later = near.later.filter(f => !byText.includes(f));
    if (later.length) console.log(`\n牵连得到、但不专管这处的推送档 ${later.length} 份留给夜里的全量：${later.map(f => f.replace('.push.test.mjs', '')).join('、')}`);
    let extraRs = null;
    if (extraFiles.length && coreParsed.fail === 0) {
      if (near.run.length) console.log(`\n=== 这次改动碰到的推送档测试（不计时）：${near.run.join('、')} ===`);
      if (byText.length) console.log(`\n=== 改了界面文字，顺带跑还认旧文字的推送档测试（不计时）：${byText.join('、')} ===`);
      if (liveKey) setLive(home, liveKey, extraFiles.length === 1 ? `test/${extraFiles[0]}` : `关联推送档（${extraFiles.length} 个文件）`);
      const ex = await nodeTest(orderByDuration(extraFiles, durations));
      extraRs = [{ file: '', ...ex }]; extraRs.ms = ex.ms;
    }
    const extraParsed = extraRs ? parseMany(extraRs) : null;
    const extra = extraRs && { ms: extraRs.ms };
    const ok = coreParsed.fail === 0 && coreParsed.pass > 0 && (!extraParsed || extraParsed.fail === 0) && !changedDuringTest(plat, before);
    exitCode = ok ? 0 : 1;
    const failedNames = [...coreParsed.cases, ...(extraParsed?.cases || [])].filter(c => !c.ok).map(c => c.name);
    console.log(`\n提交档：过了 ${coreParsed.pass + (extraParsed?.pass || 0)}，没过 ${failedNames.length}${failedNames.length ? `：\n  ${failedNames.join('\n  ')}` : ''}`);
    if (record) {
      if (!mapMode) saveDurations(home, { ...msOf(coreRs), ...(extraRs ? msOf(extraRs) : {}) }, [...commit, ...push]);
      const entry = {
        at: started,
        ...before,
        ok,
        pass: coreParsed.pass + (extraParsed?.pass || 0),
        fail: coreParsed.fail + (extraParsed?.fail || 0),
        durationMs: core.ms,
        ...(pick.files.length < commit.length ? { picked: pick.files.length, of: commit.length } : {}),   // 只跑了一部分：推送前不能当整档过了
        load: loadAtStart,
        tiers: coreParsed.tiers,
        cases: [...coreParsed.cases, ...(extraParsed?.cases || []).map(c => ({ ...c, push: true }))],
        ...(extra ? { extra: { files: extraFiles, durationMs: extra.ms, ok: extraParsed.fail === 0 } } : {}),
      };
      let runs = [];
      if (wt) {
        savePendingRun(home, 'dev-tests.json', entry);
        try { runs = [entry, ...(JSON.parse(readFileSync(path.join(home, 'dev-tests.json'), 'utf8')).runs || [])]; } catch { runs = [entry]; }
      } else {
        runs = await recordTestRun(path.join(home, 'dev-tests.json'), entry).catch(() => []);
      }
      const median = calmMedian(runs);
      console.log(`\n提交档${entry.picked ? `受影响的 ${entry.picked} 份` : '核心那批'}用了 ${Math.round(core.ms / 1000)} 秒${extra ? `，另跑推送档 ${extraFiles.length} 个文件用了 ${Math.round(extra.ms / 1000)} 秒（不计时）` : ''}`);
      if (median == null) console.log(`（开跑时负载 ${loadAtStart}，机器忙，这次不算超没超时）`);
      else if (median > COMMIT_LIMIT_MS) console.log(`⚠️ 提交档核心那批最近几次中位数 ${Math.round(median / 1000)} 秒，超过 ${COMMIT_LIMIT_MS / 1000} 秒：照规范现在就优化到 ${COMMIT_GOAL_MS / 1000} 秒以下（把慢的改快，或把不重要的挪进 *.push.test.mjs，降档写进提交说明）`);
    }
  }
} finally {
  if (liveKey) setLive(home, liveKey, null);
  await shared?.close().catch(() => {});
  try { rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* 删不掉的下次系统自己清 */ }
}
process.exit(exitCode);
