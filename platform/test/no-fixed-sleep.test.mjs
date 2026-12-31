// 测试不靠定时：按毫秒数等（x.waitForTimeout(300)、sleep(500)、new Promise(r => setTimeout(r, 200))、onload = () => setTimeout(r, 300)）一律不许有，
// 不管单独一行还是夹在别的语句里，假对象里造「慢」也一样；改成等条件、等确定的信号或由测试放行。
// 轮询要把等的那一下和查的条件写在同一行 for / while 里：它等的是条件，超时只是兜底
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const WAIT = /\.waitForTimeout\(\d+\)|\bsleep\(\d+\)|setTimeout\(\(?(r|res|resolve|done|ok)\)?, ?\d+\)|new Promise\(\(?(\w+)\)? => (?:\{ ?)?setTimeout\((?:\2|\(\) => (?:\{[^}]*\b)?\2\(\)[^,]*), ?\d+\)/;
const LOOP = /\b(for|while) \(/;
const UNCAPPED_CATCH = /\.(?:click|waitFor|waitForSelector|waitForFunction|fill|tap)\(.*\)\.catch\(/;
// 起了别的名字的等待也算：const X = ms => new Promise(r => setTimeout(r, ms))、function X(ms) { return new Promise(…) }、timers/promises 里引进来的、从别的测试文件引进来的
const ALIAS = [/(?:const|let) (\w+) = (?:async )?\(?(\w+)(?: = [\w.]+)?\)? => new Promise\(\(?(\w+)\)? => (?:\{ )?setTimeout\(\3, ?\2\)/g, /function (\w+)\((\w+)(?: = [\w.]+)?\) \{\s*return new Promise\(\(?(\w+)\)? => (?:\{ )?setTimeout\(\3, ?\2\)/g];
const aliases = (text, from = () => []) => new Set([
  ...ALIAS.flatMap(re => [...text.matchAll(re)].map(m => m[1])),
  ...[...text.matchAll(/import \{([^}]*)\} from '([^']+)'/g)].flatMap(([, names, src]) => {
    const list = names.split(',').map(n => n.trim().split(/ as /)).map(([a, b]) => [a, b || a]);
    if (/^(node:)?timers\/promises$/.test(src)) return list.filter(([a]) => a === 'setTimeout').map(([, b]) => b);
    if (!src.startsWith('.')) return [];
    const theirs = new Set(from(src));
    return list.filter(([a]) => theirs.has(a)).map(([, b]) => b);
  }),
]);
// 正当的例外：[文件, 那一行里的字, 原因]
const ALLOW = [
  ['platform/test/review-rules-guards.test.mjs', 'await waitFrame(16)', '手势按一帧一帧的间隔发触摸事件'],
];
const fixed = line => (WAIT.test(line) && !LOOP.test(line)) || (UNCAPPED_CATCH.test(line) && !/timeout\s*:/.test(line));

// 平台 test/、各模板和技能里所有 test/ 目录下的脚本
function testFiles() {
  const out = [];
  const walk = (d, inTest) => { if (!existsSync(d)) return; for (const n of readdirSync(d)) { if (n === 'node_modules' || n.startsWith('.')) continue; const f = path.join(d, n); if (statSync(f).isDirectory()) walk(f, inTest || n === 'test'); else if (inTest && /\.(mjs|js)$/.test(n)) out.push(f); } };
  walk(path.join(root, 'platform', 'test'), true);
  walk(path.join(root, 'templates'), false);
  walk(path.join(root, 'skills'), false);
  const own = path.join(root, 'templates', 'kidstudy', 'test.mjs');   // 测试不在 test/ 目录里的模板
  if (existsSync(own)) out.push(own);
  return out;
}
const aliasesOf = (f, text = readFileSync(f, 'utf8')) => aliases(text, src => { const g = path.resolve(path.dirname(f), src); return existsSync(g) ? aliases(readFileSync(g, 'utf8')) : []; });
const called = (line, names) => !LOOP.test(line) && [...names].some(n => new RegExp(`(?<![.\\w])${n}\\(`).test(line) && !new RegExp(`function ${n}\\(`).test(line));

test('等待里的参数叫什么都认得出来；等条件、超时兜底的不算', () => {
  for (const l of ['await new Promise(x => setTimeout(x, 300));', 'm => new Promise(go => setTimeout(() => { saved.push(m); go(); }, 30));', 'await new Promise(ok => setTimeout(ok, 5))']) assert.ok(fixed(l), l);
  for (const l of ['const late = setTimeout(tick, 3000);', 'new Promise((ok, no) => { const t = setTimeout(() => no(new Error("慢")), 9000); })', 'for (; !ok;) await new Promise(x => setTimeout(x, 20));']) assert.ok(!fixed(l), l);
});

test('换了名字的等待也认得出来；写在循环里轮询条件的不算', () => {
  const names = aliases("const tick = (ms = 30) => new Promise(r => setTimeout(r, ms));\nfunction nap(ms) {\n  return new Promise(done => setTimeout(done, ms));\n}\nimport { setTimeout as rest } from 'node:timers/promises';\nimport { sleep as doze, web } from './b.mjs';", () => ['sleep']);
  assert.deepEqual([...names].sort(), ['doze', 'nap', 'rest', 'tick']);
  for (const l of ['await tick(HOLD * 3);', 'held: () => tick(600)', 'await nap(5);', 'await tick();']) assert.equal(called(l, names), true, l);
  for (const l of ['for (let i = 0; i < 9 && !ok; i++) await tick(20);', 'await page.tick(20);', 'function nap(ms) {', 'const ticks = 3;']) assert.equal(called(l, names), false, l);
});

test('测试里没有按毫秒数的等待：等条件，不等时间', () => {
  const bad = [], used = new Set(), scanned = new Set();
  for (const f of testFiles()) {
    if (f === fileURLToPath(import.meta.url)) continue;
    const rel = path.relative(root, f).replace(/\\/g, '/'), text = readFileSync(f, 'utf8'), names = aliasesOf(f, text);
    scanned.add(rel);
    text.split('\n').forEach((line, i) => {
      if (!fixed(line) && !called(line, names)) return;
      const ok = ALLOW.find(([at, words]) => at === rel && line.includes(words));
      if (ok) used.add(ok); else bad.push(`${rel}:${i + 1}  ${line.trim()}`);
    });
  }
  assert.deepEqual(ALLOW.filter(a => scanned.has(a[0]) && !used.has(a)), [], '白名单里用不上的去掉');
  assert.equal(bad.length, 0, `改成等条件成立（waitForFunction、locator.waitFor、settle、轮询到条件成立）：\n${bad.join('\n')}`);
});

test('动态引入本机文件先转成网址：Windows 上直接拿盘符路径 import 会报错', () => {
  const bad = [];
  for (const f of testFiles()) { if (f === fileURLToPath(import.meta.url)) continue; readFileSync(f, 'utf8').split('\n').forEach((line, i) => { if (/\bimport\((?:path\.|`\$\{(?:here|root|plat|dir|repo|tpl)\})/.test(line)) bad.push(`${path.relative(root, f)}:${i + 1}  ${line.trim().slice(0, 140)}`); }); }
  assert.deepEqual(bad, [], '改成 import(pathToFileURL(文件).href)');
});

test('页面里的异步条件用 untilIn 等：waitForFunction 拿到 Promise 就当成立，等于没等', () => {
  const bad = [];
  for (const f of testFiles()) { if (f === fileURLToPath(import.meta.url)) continue; readFileSync(f, 'utf8').split('\n').forEach((line, i) => { if (/\.waitForFunction\(async\b/.test(line)) bad.push(`${path.relative(root, f)}:${i + 1}`); }); }
  assert.deepEqual(bad, []);
});

test('轮询里要读文件、问服务的，每次隔一小会儿：一刻不停地读，Windows 上写的那边换不掉文件', () => {
  const HOT = /\b(?:while|for) \([^{]*\(await\b.*setImmediate/, bad = [];
  assert.match('while (!(await state()).ok) await new Promise(r => setImmediate(r));', HOT); assert.doesNotMatch('while (!done()) await new Promise(r => setImmediate(r));', HOT);
  for (const f of testFiles()) { if (f === fileURLToPath(import.meta.url)) continue; readFileSync(f, 'utf8').split('\n').forEach((line, i) => { if (HOT.test(line)) bad.push(`${path.relative(root, f)}:${i + 1}`); }); }
  assert.deepEqual(bad, [], '改成 setTimeout(r, 20)');
});

// 顶层 await 夹在测试中间：前面的测试先跑完时，Node 以为整个文件都测完了，提前跑根上的 test.after（删临时目录、关浏览器），后面的测试偶尔成片失败
test('有根收尾钩子的测试文件，顶层 await 都写在第一条测试前面', () => {
  const bad = [];
  for (const f of testFiles()) {
    const lines = readFileSync(f, 'utf8').split('\n'), first = lines.findIndex(l => /^test\(/.test(l));
    if (first < 0 || !lines.some(l => /^(test\.)?after\(/.test(l))) continue;
    lines.forEach((l, i) => { if (i > first && /^((const|let) .*?= *)?await /.test(l)) bad.push(`${path.relative(root, f)}:${i + 1}  ${l.trim().slice(0, 100)}`); });
  }
  assert.equal(bad.length, 0, `挪到第一条测试前面：\n${bad.join('\n')}`);
});
