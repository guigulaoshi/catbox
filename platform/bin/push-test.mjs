#!/usr/bin/env node
// 推送档测试（npm run test:push）：推私有仓库时 pre-push 钩子自动跑（这份代码已经全过的直接放行），全过才推。
//   1. 提交档（npm test）：这份代码已经测过、全过的不重跑
//   2. 以下三路并行跑（互不干扰）：
//      - 推送档自动测试：全部 test/*.push.test.mjs（bin/test.mjs --push，顺带更新「哪个测试碰过哪些行」的对照表）
//      - 各模板的推送档（template.json 的 test.push，没写就是 test.command；代码指纹与上次全过一致的跳过不重跑，需跑的并发执行）
//      - Windows 实机（runtime 下 release/windows.json 配的那台）：导出并远程并发跑 4 个仓库测试，等本机与实机全过后换装（bin/win-deploy.mjs）
// 英文界面巡检、攻击测试在优化那类里跑（bin/export-checks.mjs），导出的仓库审不审归导出测试（bin/export-review.mjs）。结果记进数据目录的 push-tests.json（测试页「推送」那一档）。
//   node platform/bin/push-test.mjs [unit pushunit tpl-<模板> windows]   只跑这几步
//   node platform/bin/push-test.mjs --hook   pre-push 钩子用：这份代码已经整档全过就直接放行；没过的另检出要推的那个提交来测（lib/push-snapshot.mjs）
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { codeStamp, commitStamp, recordTestRun, TEST_TIERS } from '../core/dev.mjs';
import { mayDeploy, setLive, tally, templateTests } from '../core/test-plan.mjs';
import { releaseHome } from '../test/release/_remote.mjs';
import { IS_WIN } from '../lib/os.mjs';
import { SNAPSHOT_ENV, inSnapshot } from '../lib/push-snapshot.mjs';
import { readConfig, winCheck } from './win-check.mjs';
import { winDeploy } from './win-deploy.mjs';

const plat = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const home = releaseHome();
const hook = process.argv.includes('--hook');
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

// 跑一条命令（quiet 时攒着结束整段打出来，避免并行输出交错），回 { code, text }
const sh = (cmd, args, opts = {}) => new Promise(resolve => {
  const { quiet = false, ...spawnOpts } = opts;
  const out = [];
  const c = spawn(cmd, args, { cwd: plat, windowsHide: true, ...spawnOpts, stdio: ['ignore', 'pipe', 'pipe'] });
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
  const pushed = dir => (head ? commitStamp(dir, head) : '');
  if (done?.ok && done.stamp && done.stamp === pushed(plat) && (done.tplStamp || '') === pushed(path.join(path.dirname(plat), 'templates'))) { console.log('推送档：这份代码已经测过、全过，放行'); process.exit(0); }
  console.log('推送档测试：这份代码还没整档测过，现在跑（约 2–3 分钟，本机与 Windows 实机并行）；不想等可以 git push --no-verify 跳过');
  // 另检出要推的那个提交来测，别的对话这时合代码不影响
  if (head && !process.env[SNAPSHOT_ENV]) process.exit(await inSnapshot({ root: path.dirname(plat), head, home }));
}

// 模板推送档代码指纹跳过：显式点名时强制跑，整档跑时若该模板代码与上次推送档全过一致则直接跳过
async function tplAlreadyPassed(t) {
  if (only.length) return false;
  const book = JSON.parse(await readFile(path.join(home, t.file), 'utf8').catch(() => '{}'));
  const last = (book.runs || []).find(r => r.tier === 'push');
  return !!(last?.ok && last.stamp && last.stamp === codeStamp(t.dir));
}

const wanted = id => !only.length || only.includes(id);
const allTpls = templateTests(path.dirname(plat));
// 步骤名打错的话一步都不跑、照样退出码 0，看着像测过了
const unknown = only.filter(id => !['unit', 'pushunit', 'windows', ...allTpls.map(t => `tpl-${t.template}`)].includes(id));
if (unknown.length) { console.error(`没有这几步：${unknown.join(' ')}`); process.exit(2); }
const tpls = allTpls.filter(t => wanted(`tpl-${t.template}`));

let localAllOkResolve;
const localAllOk = new Promise(r => { localAllOkResolve = r; });

const stepDefs = [
  ...(wanted('unit') ? [{ id: 'unit', name: '提交档（npm test）', phase: 'unit', async run() {
    const book = JSON.parse(await readFile(path.join(home, TEST_TIERS[0].file), 'utf8').catch(() => '{}'));
    const last = book.runs?.[0];
    if (last?.ok && last.stamp && last.stamp === stamp) return { ok: true, note: '这份代码已经测过、全过' };
    const r = await sh(process.execPath, ['bin/test.mjs']);
    return { ok: r.code === 0 };
  } }] : []),
  ...(wanted('pushunit') ? [{ id: 'pushunit', name: '推送档自动测试', phase: 'local', async run() {
    const r = await sh(process.execPath, ['bin/test.mjs', '--push']);
    const m = /推送档自动测试：(\d+) 个文件，过了 (\d+)，没过 (\d+)/.exec(r.text);
    return { ok: r.code === 0, note: m ? `${m[1]} 个文件，${m[2]} 条${Number(m[3]) ? `，没过 ${m[3]} 条` : ''}` : '' };
  } }] : []),
  ...tpls.map(t => ({ id: `tpl-${t.template}`, name: `模板「${t.name}」`, phase: 'tpl', async run() {
    if (await tplAlreadyPassed(t)) return { ok: true, note: '这份模板代码已经测过、全过' };
    const r = await sh(process.execPath, ['bin/test.mjs', '--template', t.template, '--push'], { quiet: true });
    process.stdout.write(`\n=== 模板「${t.name}」 ===\n${r.text}`);
    const m = /测试：过了 (\d+)，没过 (\d+)/.exec(r.text);
    return { ok: r.code === 0, note: m ? `${m[1]} 条${Number(m[2]) ? `，没过 ${m[2]} 条` : ''}` : '' };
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
      const c = await winCheck(dirs);
      for (const x of c.results) console.log(`${x.ok ? '✔' : '✖'} Windows 实机 ${x.name}：${x.note}`);
      if (!c.ok) return { ok: false, note: c.results.filter(x => !x.ok).map(x => `${x.name}：${x.note}`).join('；') };
      // 等本机推送档与模板全过后才换装，避免把未过本机测试的版本装到 Windows 上
      const localOk = await localAllOk;
      if (!localOk) return { ok: true, note: `${c.results.length} 个仓库全过；${only.length ? '只跑了部分步骤' : '本机测试未全过'}，暂不换装` };
      // 测过了：把那台装着的换成这份。换不成（那台的对话一直在跑之类）不拦推送，写进备注
      const d = await winDeploy(dirs);
      for (const n of d.notes || []) console.log(`${d.ok ? '✔' : '·'} Windows 实机 ${n}`);
      return { ok: true, note: `${c.results.length} 个仓库全过；${d.skipped || (d.ok ? '那台装着的换成了这份' : `那台装着的没换完：${d.notes.filter(n => !/换好了|跳过|重启了/.test(n)).join('；')}`)}` };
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

async function execStep(s) {
  active.add(s.name);
  syncLive();
  const t0 = Date.now();
  let r;
  try { r = await s.run(); } catch (e) { r = { ok: false, note: e.message }; }
  const rec = { id: s.id, name: s.name, ok: !r.skip && !!r.ok, skipped: !!r.skip, note: r.skip || r.note || '', durationMs: Date.now() - t0 };
  resultsById.set(s.id, rec);
  active.delete(s.name);
  syncLive();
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
  await Promise.all(Array.from({ length: Math.min(3, queue.length) }, async () => {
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
process.exit(code);
