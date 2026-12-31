// 推送档的每一步各算各的：过了的不重跑，没过的说清是哪条、为什么；引到的别处改了要重测；技能自己的测试有人跑
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { treeStamp } from '../core/dev.mjs';
import { failuresOf, passedStep, skillTests, skipsOf, templateDeps } from '../core/test-plan.mjs';
import { inSnapshot, pushedShas } from '../lib/push-snapshot.mjs';
import { repoStamp, run, winCheck, windowsTestResult } from '../bin/win-check.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const temp = async t => { const d = await mkdtemp(path.join(tmpdir(), 'push-steps-')); t.after(() => rm(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })); return d; };
const put = async (dir, files) => { for (const [f, text] of Object.entries(files)) { await mkdir(path.dirname(path.join(dir, f)), { recursive: true }); await writeFile(path.join(dir, f), text); } };
const git = (dir, ...a) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

test('没过的是哪条、在哪、为什么：本机输出和 Windows 实机输出都取得出来，不带堆栈，同一条只算一次', () => {
  const mac = '✖ 甲 (3ms)\nℹ fail 2\n\n✖ failing tests:\n\ntest at test/a.test.mjs:12:1\n✖ 甲 (3.2ms)\n  AssertionError [ERR_ASSERTION]: 数不对\n  1 !== 2\n      at x (file:1:1)\n\ntest at test/b.test.mjs:9:3\n✖ 乙（带括号） (1.5s)\n  Error: 坏了\n';
  assert.deepEqual(failuresOf(mac), [{ name: '甲', at: 'test/a.test.mjs:12', why: 'AssertionError [ERR_ASSERTION]: 数不对\n1 !== 2' }, { name: '乙（带括号）', at: 'test/b.test.mjs:9', why: 'Error: 坏了' }]);
  const win = "✖ x npm run test：过 3，挂 1\r\n    挂了：丙；还有\r\n    ── 丙；还有\r\n        ---\r\n        location: 'C:\\\\w\\\\c.test.mjs:894:1'\r\n        error: '太靠右'\r\n        stack: |-\r\n          at y\r\n      # Subtest: 丁\r\n      ok 2 - 丁\r\n";
  const [c, ...more] = failuresOf(win); assert.equal(more.length, 0); assert.equal(c.name, '丙；还有'); assert.match(c.at, /c\.test\.mjs:894$/); assert.match(c.why, /太靠右/); assert.doesNotMatch(c.why, /丁/);
  assert.deepEqual(failuresOf('✔ 都过 (1ms)\nℹ fail 0\n'), []);
  assert.deepEqual(skipsOf('✔ a (1ms)\n﹣ 界面那条 (0.2ms) # 没有无头浏览器\n'), [{ name: '界面那条', why: '没有无头浏览器' }]);
});

test('对着同样的代码过了的那步不重跑：整档没过的那次、只跑了这一步的那次都算；代码变了、那步没过、跳过了的不算；时过时不过的说出来', () => {
  const step = (id, stamp, ok, more = {}) => ({ id, stamp, ok, ...more }), runs = [{ ok: false, steps: [step('a', 's1', true), step('b', 's1', false)] }, { partial: true, steps: [step('b', 's2', true)] }, { steps: [step('c', 's1', false, { skipped: true }), step('d', 's1', true)] }, { steps: [step('d', 's1', false)] }];
  assert.deepEqual(passedStep(runs, 'a', 's1'), { flaky: false }); assert.deepEqual(passedStep(runs, 'b', 's2'), { flaky: false }); assert.deepEqual(passedStep(runs, 'd', 's1'), { flaky: true });
  for (const [id, stamp] of [['a', 's2'], ['b', 's1'], ['c', 's1'], ['a', '']]) assert.equal(passedStep(runs, id, stamp), null, `${id} ${stamp}`);
});

test('模板引到的别处改了，指纹跟着变；不相干的改了不变', async t => {
  const top = await temp(t);
  await put(top, { 'templates/甲/template.json': '{"name":"甲"}', 'templates/kite/template.json': '{"name":"风筝","requiresTemplates":["rope"],"test":{"command":"npm test","push":"npm test && node ../../../platform/bin/pack.mjs kite","cwd":"{template}/app"}}', 'platform/bin/pack.mjs': "import '../lib/deep.mjs';\nconst a = await import(" + "'../lib/late.mjs');", 'platform/lib/deep.mjs': '1', 'platform/lib/late.mjs': '1', 'templates/kite/a.mjs': "import x from '../../platform/lib/x.mjs';\nimport y from './b.mjs';\nconst z = '../../skills/draw/run.mjs';\n", 'templates/kite/test/c.test.mjs': "path.join(here, '..', '..', 'wind', 'w.js');", 'templates/rope/template.json': '{}', 'templates/wind/template.json': '{}', 'templates/wind/w.js': '1', 'platform/lib/x.mjs': '1', 'platform/lib/other.mjs': '1', 'skills/draw/run.mjs': '1' });
  const deps = templateDeps(top, 'kite'); assert.deepEqual(deps, ['platform/bin/pack.mjs', 'platform/lib/deep.mjs', 'platform/lib/late.mjs', 'platform/lib/x.mjs', 'skills/draw', 'templates/rope', 'templates/wind']);
  git(top, 'init', '-q', '-b', 'main'); git(top, 'add', '-A'); git(top, 'commit', '-qm', 'x');
  const now = () => treeStamp(path.join(top, 'templates', 'kite'), deps), was = now(); assert.ok(was);
  await put(top, { 'platform/lib/other.mjs': '2' }); assert.equal(now(), was);
  for (const f of ['platform/bin/pack.mjs', 'platform/lib/deep.mjs', 'platform/lib/x.mjs', 'skills/draw/new.mjs', 'templates/wind/w.js', 'templates/kite/b.mjs']) { const before = now(); await put(top, { [f]: '改了' }); assert.notEqual(now(), before, f); }
});

test('每个技能的测试都在名单里：哪个技能带了测试，推送时就有人跑', { skip: !existsSync(path.join(root, 'skills')) && '独立导出的仓库里没有技能' }, () => {
  const have = [], walk = (d, rel) => { for (const e of readdirSync(d, { withFileTypes: true })) { if (['node_modules', '.git', '.local'].includes(e.name)) continue; const r = `${rel}/${e.name}`; if (e.isDirectory()) walk(path.join(d, e.name), r); else if (/(^|\/)test\.mjs$|\.test\.mjs$/.test(r)) have.push(r); } };
  walk(path.join(root, 'skills'), 'skills');
  assert.deepEqual([...skillTests(root)].sort(), have.sort());
});

test('Windows：每个仓库的内容都跟过了的那次一样就不连那台；改了的那个要测', async t => {
  const top = await temp(t), dirs = ['catbox', 'cupcat'].map(n => path.join(top, n));
  for (const d of dirs) { await put(d, { 'a.txt': '1' }); git(d, 'init', '-q'); }
  const stamps = Object.fromEntries(dirs.map(d => [path.basename(d), repoStamp(d)])), asked = [], lock = async (...a) => { asked.push(a[0]); return { ok: true, results: [] }; };
  const passed = { ...stamps, 真实剪辑端到端: `${stamps.catbox}+${stamps.cupcat}` }, opt = { config: { ssh: 'x' }, lock, stamps, passed };
  const r = await winCheck(dirs, opt); assert.equal(r.ok, true); assert.deepEqual(asked, []); assert.deepEqual(r.results.map(x => x.name), ['catbox', 'cupcat', '真实剪辑端到端']);
  await put(dirs[1], { 'a.txt': '2' }); assert.notEqual(repoStamp(dirs[1]), stamps.cupcat);
  await winCheck(dirs, { ...opt, stamps: { ...stamps, cupcat: repoStamp(dirs[1]) } }); assert.deepEqual(asked, ['windows']);
});

test('Windows 那头没过的写出前几条的名字；太久没回音的收掉、说明是超时', async () => {
  assert.deepEqual(windowsTestResult({ code: 1, text: '    挂了：甲\n    挂了：乙\n    挂了：丙\n    挂了：丁\n' }), { ok: false, note: '测试失败：甲；乙；丙等 4 条' });
  const r = await run(process.execPath, ['-e', 'console.log("起了"); setInterval(() => {}, 1000)'], { quiet: true, ms: 1500 });
  assert.equal(r.late, true); assert.equal(windowsTestResult(r).note, '太久没跑完，收掉了');
});

test('钩子测的是 git 说要推的那几个提交，不是当前分支；只删远端分支的没东西要测；手动跑没给的回 null', () => {
  const a = 'a'.repeat(40), b = 'b'.repeat(40), none = '0'.repeat(40);
  assert.deepEqual(pushedShas(`refs/heads/x ${a} refs/heads/x ${none}\nrefs/tags/v ${a} refs/tags/v ${none}\nrefs/heads/y ${b} refs/heads/y ${a}\n`), [a, b]);
  assert.deepEqual(pushedShas(`(delete) ${none} refs/heads/x ${a}\n`), []); assert.equal(pushedShas(''), null);
});

const inGit = existsSync(path.join(root, '.git'));
test('钩子另检出来测的是给它的那个提交，没过就把没过带出来；只删分支时直接放行', { skip: !inGit && '不是 Git 仓库', timeout: 60000 }, async t => {
  // 小仓库里放一份只看自己那份代码的推送测试
  const top = await temp(t), home = await temp(t);
  git(top, 'init', '-q', '-b', 'main'); await put(top, { 'platform/a.txt': '好', '.gitignore': '.worktrees\n', 'platform/bin/push-test.mjs': "import { readFileSync } from 'node:fs'; process.exit(readFileSync('a.txt', 'utf8') === '坏' ? 1 : 0);" });
  git(top, 'add', '-A'); git(top, 'commit', '-qm', '一');
  git(top, 'checkout', '-qb', 'other'); await put(top, { 'platform/a.txt': '坏' }); git(top, 'commit', '-qam', '二'); const bad = git(top, 'rev-parse', 'HEAD').trim(); git(top, 'checkout', '-q', 'main');
  assert.equal(await inSnapshot({ root: top, head: 'main', home }), 0); assert.equal(await inSnapshot({ root: top, head: bad, home }), 1, '当前分支是好的，要推的那个是坏的');
  const out = execFileSync(process.execPath, [path.join(root, 'platform', 'bin', 'push-test.mjs'), '--hook'], { env: { ...process.env, CATBOX_HOME: home }, input: `(delete) ${'0'.repeat(40)} refs/heads/x ${bad}\n`, encoding: 'utf8', timeout: 30000 });
  assert.match(out, /只删分支/);
  // 真的钩子：一次推两个，头一个好、后一个坏，照样不让推；都好的放行
  const { mkdtempSync, cpSync } = await import('node:fs'), repo = mkdtempSync(path.join(home, 'r-'));
  for (const d of ['bin', 'core', 'lib', 'tabs', 'web', path.join('test', 'release')]) cpSync(path.join(root, 'platform', d), path.join(repo, 'platform', d), { recursive: true, filter: f => !/node_modules/.test(f) });
  cpSync(path.join(root, 'platform', 'package.json'), path.join(repo, 'platform', 'package.json'));
  // 里层（另检出来的那份）换成只看那个提交里写着什么；外层照旧是真的
  const inner = "import { readFileSync } from 'node:fs'; if (process.env.CATBOX_PUSH_SNAPSHOT) process.exit(readFileSync('a.txt', 'utf8') === '坏' ? 1 : 0);\n", real = path.join(repo, 'platform', 'bin', 'push-test.mjs');
  await put(repo, { 'platform/a.txt': '好', '.gitignore': '.worktrees\n', 'templates/x.txt': 'x', 'platform/bin/first.mjs': inner, 'platform/bin/push-test.mjs': `import './first.mjs';\n${(await readFile(real, 'utf8')).replace(/^#!.*\n/, '')}` });
  git(repo, 'init', '-q', '-b', 'main'); git(repo, 'add', '-A'); git(repo, 'commit', '-qm', '一'); const ok = git(repo, 'rev-parse', 'HEAD').trim();
  await put(repo, { 'platform/a.txt': '坏' }); git(repo, 'commit', '-qam', '二'); const no = git(repo, 'rev-parse', 'HEAD').trim(), z = '0'.repeat(40);
  const push = (...shas) => spawnSync(process.execPath, [real, '--hook'], { env: { ...process.env, CATBOX_HOME: home, CATBOX_PUSH_SNAPSHOT: '' }, input: shas.map((s, i) => `refs/heads/b${i} ${s} refs/heads/b${i} ${z}\n`).join(''), encoding: 'utf8', timeout: 50000 });
  assert.equal(push(ok, no).status, 1, '后一个坏的要拦住'); const fine = push(ok); assert.equal(fine.status, 0, fine.stdout + fine.stderr);
});

test('push-test --if-changed：代码和最近一次整档全过记录一致时直接跳过', { skip: !inGit && '不是 Git 仓库' }, async t => {
  const home = await temp(t);
  const { codeStamp } = await import('../core/dev.mjs');
  const plat = path.join(root, 'platform');
  const stamp = codeStamp(plat), tplStamp = codeStamp(path.join(root, 'templates'));
  assert.ok(stamp, '算得出指纹'); await writeFile(path.join(home, 'push-tests.json'), JSON.stringify({ runs: [{ at: Date.now(), ok: true, stamp, tplStamp }] }));
  const out = execFileSync(process.execPath, [path.join(plat, 'bin', 'push-test.mjs'), '--if-changed'], {
    env: { ...process.env, CATBOX_HOME: home }, encoding: 'utf8', timeout: 60000,
  });
  assert.match(out, /跳过本次定时测试/);
});
