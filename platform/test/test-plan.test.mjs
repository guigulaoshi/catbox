// 自动测试怎么分档、怎么排、提交时挑哪些推送档测试（core/test-plan.mjs）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { affectedPushTests, changedLines, changedTestFiles, chatServerFiles, coveredLines, extractRemovedLiterals, listTests, orderByDuration, removedUiTexts, staleTextTests } from '../core/test-plan.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

test('测试用 Node 临时目录独立，宿主 TEMP 和 TMP 保持原值', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'plan-temp-'));
  try {
    const native = path.join(dir, 'native'), scratch = path.join(dir, 'scratch');
    mkdirSync(native); mkdirSync(scratch);
    const probe = 'import os from "node:os"; console.log(JSON.stringify([os.tmpdir(), process.env.TEMP, process.env.TMP]));';
    const preload = pathToFileURL(path.join(plat, 'test', '_tmp.mjs')).href;
    const out = execFileSync(process.execPath, ['--import', preload, '--input-type=module', '-e', probe], {
      env: { ...process.env, CATBOX_TEST_TMP: scratch, TEMP: native, TMP: native }, encoding: 'utf8',
    });
    assert.deepEqual(JSON.parse(out), [scratch, native, native]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('分档：带 .push 的归推送档，别的归提交档', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'plan-'));
  try {
    mkdirSync(path.join(dir, 'test'));
    for (const f of ['a.test.mjs', 'b.push.test.mjs', '_helper.mjs', 'c.test.mjs']) writeFileSync(path.join(dir, 'test', f), '');
    assert.deepEqual(listTests(dir), { commit: ['a.test.mjs', 'c.test.mjs'], push: ['b.push.test.mjs'] });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('排序：上次慢的先跑，没记过的最先', () => {
  assert.deepEqual(orderByDuration(['a', 'b', 'c', 'd'], { a: 10, b: 900, d: 50 }), ['c', 'b', 'd', 'a']);
});

test('跑到的行：里层没跑的函数不算，空行不算', () => {
  const src = 'const a = 1;\nfunction f() {\n  return 2;\n}\n\nf2();\nfunction f2() { return 3; }\n';
  const at = s => src.indexOf(s);
  const fns = [
    { ranges: [{ startOffset: 0, endOffset: src.length, count: 1 }] },
    { ranges: [{ startOffset: at('function f()'), endOffset: at('}\n') + 1, count: 0 }] },
    { ranges: [{ startOffset: at('function f2'), endOffset: src.length - 1, count: 1 }] },
  ];
  assert.deepEqual(coveredLines(src, fns), [[1, 1], [6, 7]]);
});

test('挑推送档测试：改的行跟它跑到的行有交集、整个文件算的、测试自己改了的才挑', () => {
  const touch = {
    'x.push.test.mjs': { 'platform/core/a.mjs': [[10, 20]], 'platform/web/shell.js': true },
    'y.push.test.mjs': { 'platform/core/a.mjs': [[40, 50]] },
    'z.push.test.mjs': {},
  };
  const files = Object.keys(touch);
  assert.deepEqual(affectedPushTests(files, { 'platform/core/a.mjs': [[18, 18]] }, touch), ['x.push.test.mjs']);
  assert.deepEqual(affectedPushTests(files, { 'platform/core/a.mjs': [[25, 30]] }, touch), []);
  assert.deepEqual(affectedPushTests(files, { 'platform/core/a.mjs': true }, touch), ['x.push.test.mjs', 'y.push.test.mjs']);
  assert.deepEqual(affectedPushTests(files, { 'platform/web/shell.js': [[1, 1]] }, touch), ['x.push.test.mjs']);
  assert.deepEqual(affectedPushTests(files, { 'platform/test/z.push.test.mjs': true }, touch), ['z.push.test.mjs']);
});

test('改了哪几行：分支相对 main 加上没提交的，按改之前的行号；新文件整个算', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'plan-git-'));
  const git = (...a) => execFileSync('git', ['-C', dir, ...a], { stdio: 'ignore' });
  try {
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 't@t'); git('config', 'user.name', 't');
    writeFileSync(path.join(dir, 'a.mjs'), Array.from({ length: 10 }, (_, i) => `l${i + 1}`).join('\n') + '\n');
    git('add', '-A'); git('commit', '-qm', 'base');
    git('checkout', '-qb', 'feat');
    writeFileSync(path.join(dir, 'a.mjs'), Array.from({ length: 10 }, (_, i) => (i === 2 ? 'X' : `l${i + 1}`)).join('\n') + '\n');
    git('commit', '-qam', 'change line 3');
    writeFileSync(path.join(dir, 'b.mjs'), 'new\n');
    const ch = changedLines(dir);
    assert.deepEqual(ch['a.mjs'], [[3, 3]]);
    assert.equal(ch['b.mjs'], true);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('模板自己的测试：读 template.json 的 test，{template} 换成模板目录，跟对话走的不算', async () => {
  const { templateTests, changedTemplates } = await import('../core/test-plan.mjs');
  const root = mkdtempSync(path.join(tmpdir(), 'plan-tpl-'));
  try {
    const put = (name, tpl) => { mkdirSync(path.join(root, 'templates', name), { recursive: true }); writeFileSync(path.join(root, 'templates', name, 'template.json'), JSON.stringify(tpl)); };
    put('a', { name: '甲', test: { command: 'npm test', cwd: '{template}/sub', push: 'npm run test:all' } });
    put('b', { name: '乙', test: 'node --test' });
    put('c', { name: '丙', test: { command: 'npm test', cwd: '{dir}' } });
    put('d', { name: '丁' });
    const got = templateTests(root);
    assert.deepEqual(got.map(t => [t.template, t.name, path.relative(root, t.cwd), t.command, t.push, t.file]), [
      ['a', '甲', path.join('templates', 'a', 'sub'), 'npm test', 'npm run test:all', 'dev-tests/a.json'],
      ['b', '乙', path.join('templates', 'b'), 'node --test', 'node --test', 'dev-tests/b.json'],
    ]);
    assert.deepEqual(changedTemplates({ 'templates/a/x.js': true, 'platform/y.mjs': true, 'templates/b/z': [[1, 1]] }), ['a', 'b']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('超没超时只看机器不忙时跑的：最近三次不忙的取中位数，都忙就不算', async () => {
  const { calmMedian } = await import('../core/test-plan.mjs');
  const r = (s, load) => ({ durationMs: s * 1000, load });
  assert.equal(calmMedian([r(120, 40), r(50, 3), r(80, 5), r(55, 2), r(200, 1)], 10), 55000);
  assert.equal(calmMedian([r(120, 40), r(90, 30)], 10), null);
  assert.equal(calmMedian([r(90, undefined)], 10), null, '没记负载的旧记录不算');
});

test('开发页：配了测试的模板对话看自己的提交、推送两排，点开看得到那一次', async () => {
  const { createDev } = await import('../core/dev.mjs');
  const top = mkdtempSync(path.join(tmpdir(), 'plan-dev-'));
  try {
    const plat = path.join(top, 'platform'), home = path.join(top, 'runtime');
    mkdirSync(plat, { recursive: true }); mkdirSync(path.join(home, 'dev-tests'), { recursive: true });
    mkdirSync(path.join(top, 'templates', 'tplx'), { recursive: true });
    writeFileSync(path.join(top, 'templates', 'tplx', 'template.json'), JSON.stringify({ name: '某模板', test: { command: 'npm test', push: 'npm run test:all' } }));
    const at = 1_700_000_000_000;
    writeFileSync(path.join(home, 'dev-tests', 'tplx.json'), JSON.stringify({ runs: [
      { at: at + 2, ok: true, pass: 9, fail: 0, durationMs: 9000, tier: 'push', cases: [] },
      { at: at + 1, ok: false, pass: 3, fail: 1, durationMs: 3000, cases: [{ ok: false, name: '某条没过', ms: 5 }] },
    ] }));
    const dev = createDev({ home, selfDir: plat, tree: { nodes: async () => [{ id: 'demo', name: '演示', template: 'tplx', dir: top }] } });
    const call = async url => { let out; await dev.handle({ req: { method: 'GET' }, res: {}, url: new URL(url, 'http://x'), send: (code, body) => { out = { code, body }; }, body: async () => ({}) }); return out; };
    const st = (await call('/api/dev?id=demo')).body;
    assert.deepEqual(st.tests.tiers.map(t => [t.id, t.name, t.runs.length, t.last?.ok]), [['commit', '提交', 1, false], ['push', '推送', 1, true]]);
    assert.deepEqual(st.tests.tiers[0].last.failed, ['某条没过']);
    const one = await call(`/api/dev/test-run?id=demo&tier=commit&at=${at + 1}`);
    assert.equal(one.code, 200);
    assert.deepEqual(one.body.failedCases.map(c => c.name), ['某条没过']);
    for (const t of ['review', 'tester']) assert.equal((await call(`/api/dev/test-run?id=demo&tier=${t}&at=${at + 1}`)).code, 404, '模板没有审核、模拟两排');
  } finally { rmSync(top, { recursive: true, force: true }); }
});

test('单测收敛进程数：bin/test.mjs 限制 --test-concurrency，CATBOX_TEST=1 下 /api/chat/usage 不拉起真实 CLI', async () => {
  const testMjs = readFileSync(path.join(plat, 'bin', 'test.mjs'), 'utf8');
  assert.match(testMjs, /--test-concurrency=/, '提交档显式限制并发进程数');
  assert.match(testMjs, /CATBOX_TEST_CONCURRENCY/, '支持环境变量覆盖并发度');
  const { createCatbox } = await import('../server.mjs');
  const top = mkdtempSync(path.join(tmpdir(), 'catbox-test-usage-'));
  const home = path.join(top, 'home');
  mkdirSync(home, { recursive: true });
  writeFileSync(path.join(home, 'roots.json'), '[]');
  const prev = process.env.CATBOX_TEST;
  process.env.CATBOX_TEST = '1';
  const box = createCatbox({ home, selfDir: plat, catboxDir: path.join(top, 'nest'), templatesDir: path.join(top, 'templates') });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  try {
    const t0 = Date.now();
    const res = await fetch(`http://127.0.0.1:${box.server.address().port}/api/chat/usage?agent=claude&model=sonnet`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.deepEqual(body.windows, [], 'CATBOX_TEST=1 下不拉起真实 claude -p /usage');
    assert.ok(Date.now() - t0 < 2000, '应瞬间返回而非等待外部 CLI');
  } finally {
    if (prev == null) delete process.env.CATBOX_TEST; else process.env.CATBOX_TEST = prev;
    box.server.closeAllConnections?.(); box.server.close();
    rmSync(top, { recursive: true, force: true });
  }
});

test('saveDurations 与 saveTouch 在运行数据目录尚不存在时自动建目录，不抛 ENOENT', async () => {
  const { readDurations, readTouch, saveDurations, saveTouch } = await import('../core/test-plan.mjs');
  const top = mkdtempSync(path.join(tmpdir(), 'catbox-tp-mkdir-'));
  const missing = path.join(top, 'nested', 'runtime');
  try {
    saveDurations(missing, { 'a.test.mjs': 123 });
    assert.deepEqual(readDurations(missing), { 'a.test.mjs': 123 });
    saveTouch(missing, { 'b.push.test.mjs': { 'platform/a.mjs': true } });
    assert.deepEqual(readTouch(missing), { 'b.push.test.mjs': { 'platform/a.mjs': true } });
  } finally {
    rmSync(top, { recursive: true, force: true });
  }
});

test('合回以后该重启哪个服务：对话服务引到的 core、lib 文件也算它的', () => {
  const files = chatServerFiles(fileURLToPath(new URL('..', import.meta.url)));
  for (const f of ['platform/chat-server.mjs', 'platform/core/tree.mjs', 'platform/lib/os.mjs', 'platform/lib/term/service.mjs']) assert.ok(files.has(f), f);
  assert.ok(!files.has('platform/server.mjs'));
});

test('只改模板时跑的那几份：都在；平台里查模板、直接读真模板里文件的测试，一份不漏', async () => {
  const { TEMPLATE_GUARDS } = await import('../core/test-plan.mjs'), dir = path.dirname(fileURLToPath(import.meta.url));
  for (const f of TEMPLATE_GUARDS) assert.ok(existsSync(path.join(dir, path.basename(f))), f);
  const scan = readdirSync(dir).filter(f => f.endsWith('.test.mjs') && !f.endsWith('.push.test.mjs') && f !== path.basename(import.meta.filename) && /_templates\.mjs|ls-files[^\n]*(?:templates|'-z'\]|'-z', '\*)|\.\.\/\.\.\/templates\/|'\.\.', 'templates'|path\.join\(root, 'templates'\)|'platform', 'templates'\]|path\.join\(repo(?:Root)?, 'templates'/.test(readFileSync(path.join(dir, f), 'utf8')));
  // 只拿真模板当样本、主要测平台自己的，或模板目录是自己造的：改模板时不必跑，推送时整档会跑
  const sampleOnly = ['addons.test.mjs', 'data-tiers.test.mjs', 'night-fixes.test.mjs', 'push-steps.test.mjs', 'snapshot.test.mjs', 'features-tree.test.mjs', 'path-guards.test.mjs', 'quit-all.test.mjs', 'tools.test.mjs', 'ui-a11y-motion.test.mjs', 'ui-back-overlay.test.mjs'];
  assert.deepEqual(scan.filter(f => !TEMPLATE_GUARDS.includes(`test/${f}`) && !sampleOnly.includes(f)), []);
});

test('改了界面文字：能从 diff 里抽出被删掉的旧文字，并挑出还在认旧文字的推送档测试', () => {
  const diff = [
    'diff --git a/platform/web/i18n.js b/platform/web/i18n.js',
    '@@ -10,3 +10,3 @@',
    "-  '连不上那台电脑': 'Cannot reach that computer',",
    "+  '电脑没连上': 'Computer unreachable',",
    "-  '只是挪了位置': 'Moved line',",
    "+  '只是挪了位置': 'Moved line',",
    'diff --git a/platform/tabs/demo.html b/platform/tabs/demo.html',
    '@@ -4,1 +4,1 @@',
    '-<button>旧按钮文案</button>',
    '+<button>新按钮文案</button>',
    'diff --git a/platform/test/a.test.mjs b/platform/test/a.test.mjs',
    '@@ -1,1 +1,1 @@',
    "-assert.match(x, /测试里的旧字/);",
    "+assert.match(x, /测试里的新字/);",
  ].join('\n');
  const removed = extractRemovedLiterals(diff);
  assert.ok(removed.includes('连不上那台电脑'));
  assert.ok(removed.includes('Cannot reach that computer'));
  assert.ok(removed.includes('旧按钮文案'));
  assert.ok(!removed.includes('只是挪了位置'), '同一文件里还在的文字不算删掉');
  assert.ok(!removed.includes('测试里的旧字'), '测试文件自己的改动不提取');
  const srcs = {
    'a.push.test.mjs': "assert.match(text, /连不上那台电脑/);",
    'b.push.test.mjs': "assert.ok(text.includes('Cannot reach that computer'));",
    'c.push.test.mjs': "assert.ok(text.includes('别的内容'));",
  };
  assert.deepEqual(staleTextTests(Object.keys(srcs), f => srcs[f], removed), ['a.push.test.mjs', 'b.push.test.mjs']);
});

test('git 仓库里改了界面文字：removedUiTexts 能抽出来，并识别新增和改过的测试文件', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'plan-ui-text-'));
  const git = (...a) => execFileSync('git', ['-C', dir, '-c', 'commit.gpgsign=false', ...a], { stdio: 'ignore' });
  try {
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 't@t'); git('config', 'user.name', 't');
    mkdirSync(path.join(dir, 'platform/web'), { recursive: true });
    mkdirSync(path.join(dir, 'platform/test'), { recursive: true });
    mkdirSync(path.join(dir, 'templates/demo'), { recursive: true });
    mkdirSync(path.join(dir, 'skills/s1/test'), { recursive: true });
    writeFileSync(path.join(dir, 'platform/web/i18n.js'), "export const D = { '旧的界面提示': 'Old hint text' };\n");
    writeFileSync(path.join(dir, 'templates/demo/template.json'), JSON.stringify({ name: '演示', test: { command: 'node --test test.mjs' } }));
    git('add', '-A'); git('commit', '-qm', 'base');
    git('checkout', '-qb', 'feat');
    writeFileSync(path.join(dir, 'platform/web/i18n.js'), "export const D = { '新的界面提示': 'New hint text' };\n");
    writeFileSync(path.join(dir, 'platform/test/new.test.mjs'), '// t\n');
    writeFileSync(path.join(dir, 'platform/test/_helper.mjs'), '// h\n');
    writeFileSync(path.join(dir, 'templates/demo/a.test.mjs'), '// t\n');
    for (const f of ['test.mjs', 'other.mjs']) writeFileSync(path.join(dir, 'templates/demo', f), '// t\n');
    writeFileSync(path.join(dir, 'skills/s1/test/x.test.mjs'), '// t\n');
    const removed = removedUiTexts(dir);
    assert.ok(removed.includes('旧的界面提示'));
    assert.ok(removed.includes('Old hint text'));
    const picked = changedTestFiles(dir, [
      'platform/test/new.test.mjs',
      'platform/test/_helper.mjs',
      'platform/test/gone.test.mjs',
      'templates/demo/a.test.mjs',
      'templates/demo/test.mjs',
      'templates/demo/other.mjs',
      'skills/s1/test/x.test.mjs',
    ]);
    assert.deepEqual(picked, [
      { area: 'platform', file: 'platform/test/new.test.mjs' },
      { area: 'template', template: 'demo', name: '演示', file: 'templates/demo/a.test.mjs' },
      { area: 'template', template: 'demo', name: '演示', file: 'templates/demo/test.mjs' },
      { area: 'skill', file: 'skills/s1/test/x.test.mjs' },
    ]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
