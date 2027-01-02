#!/usr/bin/env node
// 推送档测试（npm run test:push）：推私有仓库时 pre-push 钩子自动跑（这份代码已经全过的直接放行），全过才推。
//   1. 提交档（npm test）
//   2. 以下几路并行跑（互不干扰）：
//      - 推送档自动测试：全部 test/*.push.test.mjs（bin/test.mjs --push，顺带更新「哪个测试碰过哪些行」的对照表）
//      - 各模板的推送档（template.json 的 test.push，没写就是 test.command）、共享技能自己的测试（skills/<名>/ 里的 *.test.mjs、test.mjs）
//      - Windows 实机（runtime 下 release/windows.json 配的那台）：导出、逐个仓库搬过去测，等本机与实机全过后换装（bin/win-deploy.mjs）
// 每一步各记各的代码指纹（模板连它引到的别处一起算，Windows 按导出的仓库各算各的）：对着同样的代码过了的那步不重跑，修好一处再推，只补跑没过的和改到的。
// 没过的是哪条、为什么、怎么只重跑它，当场打出来，也记进这一次；每步的完整输出在数据目录的 logs/test/。
// 英文界面巡检、攻击测试在优化那类里跑（bin/export-checks.mjs），导出的仓库审不审归导出测试（bin/export-review.mjs）。结果记进数据目录的 push-tests.json（测试页「推送」那一档）。
//   node platform/bin/push-test.mjs [unit pushunit skills tpl-<模板> windows]   只跑这几步
//   node platform/bin/push-test.mjs --hook         pre-push 钩子用：这份代码已经整档全过就直接放行；没过的另检出要推的那个提交来测（lib/push-snapshot.mjs）
//   node platform/bin/push-test.mjs --if-changed   定时用：这份代码跟最近一次整档全过的完全一样就直接跳过、退出码 0
import '../lib/help.mjs';
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { codeStamp, commitStamp, recordTestRun, TEST_TIERS, treeStamp } from '../core/dev.mjs';
import { failuresOf, mayDeploy, passedStep, setLive, skillTests, skipsOf, tally, templateDeps, templateTests } from '../core/test-plan.mjs';
import { releaseHome } from '../test/release/_remote.mjs';
import { IS_WIN } from '../lib/os.mjs';
import { SNAPSHOT_ENV, inSnapshot, mainSha, pushedShas } from '../lib/push-snapshot.mjs';
import { readConfig, repoStamp, winCheck } from './win-check.mjs';
import { winDeploy } from './win-deploy.mjs';

const plat = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const home = releaseHome();
const hook = process.argv.includes('--hook');
const ifChanged = process.argv.includes('--if-changed');
const only = process.argv.slice(2).filter(a => !a.startsWith('--'));
const started = Date.now(), stamp = codeStamp(plat);
// 模板的代码也算：钩子放行要平台和模板都是测过的那份
const tplStamp = codeStamp(path.join(path.dirname(plat), 'templates'));
const gitRev = (cwd, ref) => {
  try { return execFileSync('git', ['rev-parse', ref], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true, timeout: 5000 }).trim(); }
  catch { return ''; }
};
const head = gitRev(plat, 'HEAD');
const testedHead = head && stamp && commitStamp(plat, head) === stamp && commitStamp(path.join(path.dirname(plat), 'templates'), head) === tplStamp ? head : '';

const stdinText = async () => { if (process.stdin.isTTY) return ''; let s = ''; try { process.stdin.setEncoding('utf8'); for await (const d of process.stdin) s += d; } catch { /* 没有标准输入 */ } return s; };
// 跑一条命令（quiet 时攒着结束整段打出来，避免并行输出交错），回 { code, text }
const sh = (cmd, args, opts = {}) => new Promise(resolve => {
  const { quiet = false, ...spawnOpts } = opts;
  const out = [];
  // 推送档里缺浏览器、浏览器起不来算没过，不许整批跳过还说全过
  const c = spawn(cmd, args, { cwd: plat, windowsHide: true, env: { ...process.env, CATBOX_NEED_BROWSER: '1' }, ...spawnOpts, stdio: ['ignore', 'pipe', 'pipe'] });
  const push = d => { if (!quiet) process.stdout.write(d); out.push(d); };
  c.stdout.on('data', push);
  c.stderr.on('data', push);
  c.on('close', code => {
    const text = Buffer.concat(out).toString('utf8');
    resolve({ code: code ?? 1, text });
  });
  c.on('error', e => resolve({ code: 1, text: e.message }));
});

// 钩子：这份代码已经整档全过（不是只跑了几步的）就直接放行
if (hook) {
  const book = JSON.parse(await readFile(path.join(home, 'push-tests.json'), 'utf8').catch(() => '{}'));
  const done = (book.runs || []).find(r => !r.partial);
  // 放行看要推的那个提交，不看工作区：带着没提交的修复测过全绿，推的那份不含它，照样没测过
  const tested = sha => !!sha && done?.ok && done.stamp && done.stamp === commitStamp(plat, sha) && (done.tplStamp || '') === commitStamp(path.join(path.dirname(plat), 'templates'), sha);
  // 要推的是哪几个提交由 git 从标准输入给（推的不一定是当前这个分支）；没给（手动跑）就看 HEAD；只删远端分支的没东西要测
  const inner = !!process.env[SNAPSHOT_ENV], text = inner ? '' : await stdinText(), given = inner ? null : pushedShas(text), main = mainSha(text);
  const todo = (given || [head]).filter(sha => !tested(sha));
  if (!todo.length) { console.log(given && !given.length ? '推送档：只删分支，没有要测的' : '推送档：这份代码已经测过、全过，放行'); process.exit(0); }
  console.log('推送档测试：这份代码还没整档测过，现在跑（过了的那几步不重跑；整档约十分钟）；不想等可以 git push --no-verify 跳过');
  // 另检出要推的那个提交来测，别的对话这时合代码不影响
  if (!inner && todo[0]) {
    for (const sha of todo) { const code = await inSnapshot({ root: path.dirname(plat), head: sha, home, env: { ...process.env, ...(main === null || sha === main ? {} : { CATBOX_PUSH_NO_DEPLOY: '1' }) } }); if (code) process.exit(code); }
    process.exit(0);
  }
}
if (ifChanged && !only.length) {
  const book = JSON.parse(await readFile(path.join(home, 'push-tests.json'), 'utf8').catch(() => '{}'));
  const done = (book.runs || []).find(r => !r.partial);
  if (done?.ok && done.stamp && done.stamp === stamp && (done.tplStamp || '') === tplStamp) {
    console.log('推送档：代码与上次全过记录一致，跳过本次定时测试');
    process.exit(0);
  }
}

const root = path.dirname(plat);
const past = JSON.parse(await readFile(path.join(home, 'push-tests.json'), 'utf8').catch(() => '{}')).runs || [];
const PASSED = '这份代码已经测过、全过';
const counts = (name, r) => ({ note: `${name}${r.fail ? `，没过 ${r.fail} 条` : ''}${r.skips.length ? `，跳过 ${r.skips.length} 条` : ''}` });
// 跑一条测试命令，回 { ok, text }；完整输出由 execStep 存
const testCmd = async (args, opts) => { const r = await sh(process.execPath, args, opts); return { ok: r.code === 0, text: r.text }; };

const wanted = id => !only.length || only.includes(id);
const allTpls = templateTests(path.dirname(plat));
// 步骤名打错的话一步都不跑、照样退出码 0，看着像测过了
const unknown = only.filter(id => !['unit', 'pushunit', 'skills', 'windows', ...allTpls.map(t => `tpl-${t.template}`)].includes(id));
if (unknown.length) { console.error(`没有这几步：${unknown.join(' ')}`); process.exit(2); }
const tpls = allTpls.filter(t => wanted(`tpl-${t.template}`));

let localAllOkResolve;
const localAllOk = new Promise(r => { localAllOkResolve = r; });

// 平台的测试（提交档、推送档都是）也读模板、技能和总目录的规范：一起算
const platStamp = () => treeStamp(plat, ['templates', 'skills', 'AGENTS.md', 'DESIGN.md', '.githooks']);
const stepDefs = [
  ...(wanted('unit') ? [{ id: 'unit', name: '提交档（npm test）', phase: 'unit', stamp: platStamp, async run() {
    const book = JSON.parse(await readFile(path.join(home, TEST_TIERS[0].file), 'utf8').catch(() => '{}'));
    const last = book.runs?.[0];
    if (!only.length && last?.ok && !last.picked && last.stamp && last.stamp === stamp && (last.tplStamp || '') === tplStamp) return { ok: true, note: '这份代码已经测过、全过' };
    return testCmd(['bin/test.mjs', '--map']);
  } }] : []),
  ...(wanted('pushunit') ? [{ id: 'pushunit', name: '推送档自动测试', phase: 'local', stamp: platStamp, async run() {
    const r = await testCmd(['bin/test.mjs', '--push']);
    const m = /推送档自动测试：(\d+) 个文件，过了 (\d+)，没过 (\d+)/.exec(r.text);
    return { ...r, ...(m ? counts(`${m[1]} 个文件，${m[2]} 条`, { fail: Number(m[3]), skips: skipsOf(r.text) }) : {}) };
  } }] : []),
  ...(wanted('skills') && skillTests(root).length ? [{ id: 'skills', name: '共享技能的测试', phase: 'tpl', stamp: () => treeStamp(path.join(root, 'skills')), async run() {
    const files = skillTests(root), r = await testCmd(['bin/test.mjs', ...files.map(f => path.join(root, f))], { quiet: true });
    process.stdout.write(`\n=== 共享技能的测试 ===\n${r.text}`);
    return { ...r, ...counts(`${files.length} 个文件`, { fail: failuresOf(r.text).length, skips: skipsOf(r.text) }) };
  } }] : []),
  ...tpls.map(t => ({ id: `tpl-${t.template}`, name: `模板「${t.name}」`, phase: 'tpl', stamp: () => treeStamp(t.dir, templateDeps(root, t.template)), async run() {
    const r = await testCmd(['bin/test.mjs', '--template', t.template, '--push'], { quiet: true });
    process.stdout.write(`\n=== 模板「${t.name}」 ===\n${r.text}`);
    const m = /测试：过了 (\d+)，没过 (\d+)/.exec(r.text);
    return { ...r, ...(m ? counts(`${m[1]} 条`, { fail: Number(m[2]), skips: skipsOf(r.text) }) : {}) };
  } })),
  ...(wanted('windows') ? [{ id: 'windows', name: 'Windows 实机', phase: 'windows', async run() {
    if (IS_WIN) return { skip: '这台就是 Windows' };
    if (!readConfig()) return { skip: '没配 Windows 实机（runtime 下 release/windows.json）' };
    const out = mkdtempSync(path.join(tmpdir(), 'catbox-pushwin-'));
    try {
      const ex = await sh('zsh', [path.join(plat, 'scripts', 'export-oss.sh'), out], { quiet: true });
      if (ex.code !== 0) { process.stdout.write(ex.text); return { ok: false, note: '导出没成' }; }
      const dirs = readdirSync(out).map(n => path.join(out, n));
      for (const d of dirs) await sh('git', ['init', '-q', d], { quiet: true });
      // 哪个仓库的内容跟以前过的那次一样，就不再搬过去测（整档没过的那次里它自己过了也算）
      const now = Object.fromEntries(dirs.map(d => [path.basename(d), repoStamp(d)]));
      const passed = only.length ? {} : Object.assign({}, ...past.flatMap(r => (r.steps || []).filter(s => s.id === 'windows' && s.repos).map(s => s.repos)).reverse());
      const c = await winCheck(dirs, { stamps: now, passed });
      for (const x of c.results) console.log(`${x.ok ? '✔' : '✖'} Windows 实机 ${x.name}：${x.note}`);
      const repos = Object.fromEntries(c.results.filter(x => x.ok && x.stamp).map(x => [x.name, x.stamp])), text = c.results.map(x => x.text || '').join('\n');
      if (!c.ok) return { ok: false, repos, text, note: c.results.filter(x => !x.ok).map(x => `${x.name}：${x.note}`).join('；') };
      // 等本机推送档与模板全过后才换装，避免把未过本机测试的版本装到 Windows 上
      const localOk = await localAllOk;
      if (!localOk) return { ok: true, repos, text, note: `${c.results.length} 个仓库全过；${only.length ? '只跑了部分步骤' : '本机测试未全过'}，暂不换装` };
      if (process.env.CATBOX_PUSH_NO_DEPLOY) return { ok: true, repos, text, note: `${c.results.length} 个仓库全过；推的不是 main，不换装` };
      // 测过了：把那台装着的换成这份。换不成（那台的对话一直在跑之类）不拦推送，写进备注
      const d = await winDeploy(dirs);
      for (const n of d.notes || []) console.log(`${d.ok ? '✔' : '·'} Windows 实机 ${n}`);
      return { ok: true, repos, text, note: `${c.results.length} 个仓库全过；${d.skipped || (d.ok ? '那台装着的换成了这份' : `那台装着的没换完：${d.notes.filter(n => !/换好了|跳过|重启了/.test(n)).join('；')}`)}` };
    } finally { rmSync(out, { recursive: true, force: true }); }
  } }] : []),
];

const resultsById = new Map();
const active = new Set();
const orderedResults = () => stepDefs.filter(s => resultsById.has(s.id)).map(s => resultsById.get(s.id));
const syncLive = () => setLive(home, 'push', [...active].join(' + ') || '收尾', { steps: orderedResults() });
const unlive = () => setLive(home, 'push', null);
process.once('exit', unlive);
for (const sig of ['SIGINT', 'SIGTERM']) process.once(sig, () => process.exit(130));

// 每步的完整输出存下来，记录里写着在哪；两周前的清掉
const logDir = path.join(home, 'logs', 'test');
function keepLog(id, text) {
  try {
    mkdirSync(logDir, { recursive: true });
    for (const f of readdirSync(logDir)) if (Date.now() - statSync(path.join(logDir, f)).mtimeMs > 14 * 864e5) rmSync(path.join(logDir, f), { force: true });
    const file = path.join(logDir, `push-${new Date(started).toISOString().slice(0, 19).replace(/\D/g, '')}-${id}.log`);
    writeFileSync(file, text);
    return file;
  } catch { return ''; }
}
const sayFailures = r => [...r.failures.map(f => `    ✖ ${f.name}${f.at ? `（${f.at}）` : ''}${f.why ? `\n${f.why.split('\n').slice(0, 3).map(l => `        ${l}`).join('\n')}` : ''}`), `    只重跑这一步：${r.rerun}${r.log ? `；完整输出：${r.log}` : ''}`].join('\n');

async function execStep(s) {
  active.add(s.name);
  syncLive();
  const t0 = Date.now();
  let r;
  const mark = s.stamp?.() || '';
  // 点名要跑的一定真跑；整档时对着同样的代码过了的不重跑
  const had = !only.length && passedStep(past, s.id, mark);
  if (had) r = { ok: true, note: had.flaky ? `${PASSED}，可也有一次没过：不稳，要查` : PASSED };
  else try { r = await s.run(); } catch (e) { r = { ok: false, note: e.message, text: e.stack }; }
  const rec = { id: s.id, name: s.name, ok: !r.skip && !!r.ok, skipped: !!r.skip, note: r.skip || r.note || '', durationMs: Date.now() - t0, ...(mark ? { stamp: mark } : {}), ...(r.repos ? { repos: r.repos } : {}) };
  if (r.text) rec.log = keepLog(s.id, r.text);
  if (!rec.ok && !rec.skipped) {
    rec.failures = failuresOf(r.text || '').slice(0, 20);
    rec.rerun = `node platform/bin/push-test.mjs ${s.id}`;
  }
  resultsById.set(s.id, rec);
  active.delete(s.name);
  syncLive();
  // 跑完一步当场说：不等最后才知道哪步没过
  console.log(`\n${rec.ok ? '✔' : rec.skipped ? '﹣' : '✖'} ${rec.name}${rec.note ? `（${rec.note}）` : ''}${rec.failures?.length ? `\n${sayFailures(rec)}` : ''}`);
  return rec;
}

// 1. 先跑提交档（已测过 0 秒跳过）
const unitStep = stepDefs.find(s => s.phase === 'unit');
let unitOk = true;
if (unitStep) {
  console.log(`\n=== ${unitStep.name} ===`);
  const r = await execStep(unitStep);
  unitOk = r.ok || r.skipped;
}

// 2. 本机推送档、各模板推送档、Windows 实机三路并行
const localStep = stepDefs.find(s => s.phase === 'local');
const tplSteps = stepDefs.filter(s => s.phase === 'tpl');
const winStep = stepDefs.find(s => s.phase === 'windows');

const runTemplates = async () => {
  const queue = [...tplSteps], out = [];
  // 最久的先跑，两条道：每个模板自己还要开好几个浏览器，再多机器就忙得误伤
  const lastMs = id => past.flatMap(r => r.steps || []).find(x => x.id === id && x.ok && !x.note?.startsWith(PASSED))?.durationMs || 0;
  queue.sort((a, b) => lastMs(b.id) - lastMs(a.id));
  await Promise.all(Array.from({ length: Math.min(2, queue.length) }, async () => {
    for (let s; (s = queue.shift());) out.push(await execStep(s));
  }));
  return out;
};

const localPromise = (async () => {
  const [lr, trs] = await Promise.all([
    localStep ? (console.log(`\n=== ${localStep.name} ===`), execStep(localStep)) : null,
    tplSteps.length ? runTemplates() : [],
  ]);
  localAllOkResolve(unitOk && mayDeploy({ only, results: [lr, ...trs].filter(Boolean) }));
})();

const winPromise = winStep ? (console.log(`\n=== ${winStep.name}（与本机并行） ===`), execStep(winStep)) : Promise.resolve();
await Promise.all([localPromise, winPromise]);

unlive();
// 跑的工夫代码换了（别的对话合进了新提交）：测的是两份代码混着的，不算这份全过
if (codeStamp(plat) !== stamp || codeStamp(path.join(path.dirname(plat), 'templates')) !== tplStamp) {
  console.error('测试期间代码有变动，请对当前代码重跑');
  resultsById.set('changed', { id: 'changed', name: '测试期间代码没变', ok: false, skipped: false, note: '跑的时候合进了新提交，重跑一遍', durationMs: 0 });
  stepDefs.push({ id: 'changed' });
}
const results = orderedResults();
const { pass, fail, skipped, ok, failed, code } = tally(results);
// 只跑了其中几步的记成 partial：测试页不拿它算「测的就是这份代码」
const entry = { at: started, stamp, tplStamp, durationMs: Date.now() - started, ok, pass, fail, skipped, ...(only.length ? { partial: true } : {}), ...(testedHead ? { head: testedHead } : {}), steps: results, failed, platform: process.platform };
await recordTestRun(path.join(home, 'push-tests.json'), entry, { keep: Infinity });
console.log(`\n推送档测试：${results.map(r => `${r.ok ? '✔' : r.skipped ? '﹣' : '✖'} ${r.name}${r.note ? `（${r.note}）` : ''}`).join('\n            ')}\n过了 ${pass}，没过 ${fail}，跳过 ${skipped}，用了 ${Math.round(entry.durationMs / 60000)} 分钟`);
for (const r of results.filter(x => x.failures?.length)) console.log(`\n没过的（${r.name}）：\n${sayFailures(r)}`);
// 推送前全过了：把这一轮的复盘数据打出来，推完照技能 catbox-test-push「复盘」写结论
if (hook && ok) { console.log('\n=== 复盘 ==='); await sh(process.execPath, ['bin/retro.mjs', 'push']); }
process.exit(code);
