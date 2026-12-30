// 导出自测（skills/catbox-export/scripts/test-export.mjs）：两种测试输出（Node 22 往管道打 TAP、新版 spec）都数得对；
// package.json 的 os 不含这台就照实列为跳过；没包管着的 test/ 目录逐个文件交给 node（Node 22 不认只给目录）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const script = path.resolve(import.meta.dirname, '..', '..', 'skills', 'catbox-export', 'scripts', 'test-export.mjs');
const put = (f, text) => { mkdirSync(path.dirname(f), { recursive: true }); writeFileSync(f, text); };
const env = { ...process.env }; delete env.NODE_TEST_CONTEXT;
const T = `import { test } from 'node:test';\n`;

test('导出自测：TAP 和 spec 两种输出都数对，按 os 跳过的写明原因，散着的 test/ 目录也跑', { skip: !existsSync(script) && '没有导出技能的脚本（独立导出的仓库）' }, () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'test-export-'));
  try {
    put(path.join(dir, 'tap', 'package.json'), JSON.stringify({ name: 'tap', scripts: { test: 'node --test --test-reporter=tap --test-timeout=60000 test/a.test.mjs' } }));
    put(path.join(dir, 'tap', 'test', 'a.test.mjs'), `${T}test('过的一条', () => {});\ntest('跳的一条', { skip: '没这个工具' }, () => {});\n`);
    put(path.join(dir, 'other', 'package.json'), JSON.stringify({ name: 'other', os: [`!${process.platform}`], scripts: { test: 'node -e "process.exit(1)"' } }));
    put(path.join(dir, 'loose', 'test', 'b.test.mjs'), `${T}test('散着的一条', () => {});\n`);
    put(path.join(dir, 'notest', 'package.json'), JSON.stringify({ name: 'notest', scripts: { start: 'node x.mjs' } }));
    put(path.join(dir, 'notest', 'test', 'c.test.mjs'), `${T}test('没写测试命令的包的一条', () => {});\n`);
    const r = spawnSync(process.execPath, [script, dir], { encoding: 'utf8', env });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /tap npm run test：过 1，挂 0，跳过 1/);
    assert.match(r.stdout, /跳过：跳的一条（没这个工具）/);
    assert.match(r.stdout, new RegExp(`other：.*跳过 1[\\s\\S]*只支持 !${process.platform}`));
    assert.match(r.stdout, /loose node --test test\/：过 1，挂 0/);
    assert.match(r.stdout, /notest node --test test\/：过 1，挂 0/, '包没写测试命令，它的 test/ 照样跑');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('导出自测：TAP 输出里挂的那条报出名字和原因，退出码 1', { skip: !existsSync(script) && '没有导出技能的脚本（独立导出的仓库）' }, () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'test-export-'));
  try {
    put(path.join(dir, 'p', 'package.json'), JSON.stringify({ name: 'p', scripts: { test: 'node --test --test-reporter=tap --test-timeout=60000 test/a.test.mjs' } }));
    put(path.join(dir, 'p', 'test', 'a.test.mjs'), `${T}test('会挂的一条', () => { throw new Error('挂在这里的原因'); });\n`);
    const r = spawnSync(process.execPath, [script, dir], { encoding: 'utf8', env });
    assert.equal(r.status, 1);
    assert.match(r.stdout, /挂了：会挂的一条/);
    assert.match(r.stdout, /挂在这里的原因/, '挂了的那条后面的原始输出一起打出来，在别的电脑上跑也看得到原因');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('导出自测：--strict-skips 下缺工具或没写原因的跳过算失败，明确的平台与导出版边界放行', { skip: !existsSync(script) && '没有导出技能的脚本（独立导出的仓库）' }, () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'test-export-'));
  try {
    put(path.join(dir, 'ok', 'package.json'), JSON.stringify({ name: 'ok', scripts: { test: 'node --test --test-reporter=tap --test-timeout=60000 test/a.test.mjs' } }));
    put(path.join(dir, 'ok', 'test', 'a.test.mjs'), `${T}test('过的一条', () => {});\ntest('平台边界', { skip: 'Windows 上没有 lp，打印接口直说不支持' }, () => {});\n`);
    const okRun = spawnSync(process.execPath, [script, '--strict-skips', dir], { encoding: 'utf8', env });
    assert.equal(okRun.status, 0, okRun.stdout + okRun.stderr);

    put(path.join(dir, 'bad', 'package.json'), JSON.stringify({ name: 'bad', scripts: { test: 'node --test --test-reporter=tap --test-timeout=60000 test/b.test.mjs' } }));
    put(path.join(dir, 'bad', 'test', 'b.test.mjs'), `${T}test('缺工具偷懒跳了', { skip: '这台机器没有 Python' }, () => {});\n`);
    const badRun = spawnSync(process.execPath, [script, '--strict-skips', dir], { encoding: 'utf8', env });
    assert.equal(badRun.status, 1, badRun.stdout + badRun.stderr);
    assert.match(badRun.stdout, /不允许的跳过：缺工具偷懒跳了（这台机器没有 Python）/);

    // 标题里碰巧带着放行的字眼不算数，只看原因
    put(path.join(dir, 'bad', 'test', 'b.test.mjs'), `${T}test('只在 Mac 应用里出现的按钮', { skip: '这台机器没有 Chrome' }, () => {});\n`);
    assert.equal(spawnSync(process.execPath, [script, '--strict-skips', dir], { encoding: 'utf8', env }).status, 1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('导出自测：测试进程被杀掉（没有汇总行、也没有退出码）算挂', { skip: (!existsSync(script) && '没有导出技能的脚本（独立导出的仓库）') || (process.platform === 'win32' && 'Windows 上没有信号') }, () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'test-export-'));
  try {
    put(path.join(dir, 'k', 'package.json'), JSON.stringify({ name: 'k', scripts: { test: 'node -e "process.kill(process.pid, 9)"' } }));
    const r = spawnSync(process.execPath, [script, dir], { encoding: 'utf8', env });
    assert.equal(r.status, 1, r.stdout);
    assert.match(r.stdout, /✖ k npm run test/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('按系统跳过的测试，原因都是导出自测放行的写法：不然 Windows 发布前验收会当成漏测拦下', { skip: !existsSync(path.join(script, '..', '..', '..', '..', '.git')) && '不是 Git 仓库' }, () => {
  const root = path.resolve(script, '..', '..', '..', '..'), ok = new RegExp(/ALLOWED_SKIP_RE = \/(.*)\/;/.exec(readFileSync(script, 'utf8'))[1]);
  const files = spawnSync('git', ['-C', root, 'ls-files', '-z', '*.test.mjs', '*/test.mjs'], { encoding: 'utf8' }).stdout.split('\0').filter(f => f && existsSync(path.join(root, f)) && !f.includes('/release/'));
  assert.ok(files.length > 100);
  const bad = files.flatMap(f => [...readFileSync(path.join(root, f), 'utf8').matchAll(/skip: *!?(?:IS_WIN|IS_MAC|\(?process\.platform [!=]== '\w+'\)?) *&& *'([^']+)'/g)].filter(m => !ok.test(m[1])).map(m => `${f}：${m[1]}`));
  assert.deepEqual(bad, []);
});
