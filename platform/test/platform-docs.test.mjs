// 平台规范拆成正文（AGENTS.md）和按需读的 docs/：点名的文件都在、每份都有入口、正文不超过上限、「相关测试」列的都在
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const plat = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MAX = 16 * 1024;   // Codex 沿路合计只读 32 KB，总目录加平台两份要放得下
const body = readFileSync(path.join(plat, 'AGENTS.md'), 'utf8').replace(/\r\n/g, '\n');
const docs = readdirSync(path.join(plat, 'docs')).filter(f => f.endsWith('.md'));
const textOf = f => (f === 'AGENTS.md' ? body : readFileSync(path.join(plat, 'docs', f), 'utf8').replace(/\r\n/g, '\n'));

test('正文点名的 docs 文件都在，docs 下每份都在「按需读的细则」表里有一行', () => {
  const named = [...new Set([...body.matchAll(/\bdocs\/([\w.-]+\.md)/g)].map(m => m[1]))];
  assert.deepEqual(named.filter(f => !docs.includes(f)), []);
  const rows = [...body.matchAll(/^\| .+ \| \[docs\/([\w.-]+\.md)\]\(docs\/\1\) \|$/gm)].map(m => m[1]);
  assert.deepEqual([...rows].sort(), [...docs].sort());
});

test('平台正文、总目录（含公开版那份）各不超过 16 KB：只在改某一块时才用到的写进 docs/', () => {
  for (const f of [path.join(plat, 'AGENTS.md'), path.join(plat, '..', 'AGENTS.md'), path.join(plat, 'oss', 'root', 'AGENTS.md')]) {
    if (!existsSync(f)) continue;
    const size = Buffer.byteLength(readFileSync(f, 'utf8').replace(/\r\n/g, '\n'));
    assert.ok(size < MAX, `${f} 有 ${size} 字节，到了 ${MAX}：把细节挪到 docs/`);
  }
});

test('「相关测试」点名的测试文件都在', () => {
  const missing = ['AGENTS.md', ...docs].flatMap(f => [...textOf(f).matchAll(/^相关测试：(.+)$/gm)].flatMap(m => [...m[1].matchAll(/`([\w-]+)`/g)].map(x => x[1]))
    .filter(n => !['test', 'push.test'].some(k => existsSync(path.join(plat, 'test', `${n}.${k}.mjs`)))).map(n => `${f} → ${n}`));
  assert.deepEqual(missing, []);
});

test('指到别处章节的「…」对得上：写了文件又写了章节或条目名的，那份里真有', () => {
  const root = path.dirname(plat);
  const bad = [];
  for (const f of ['AGENTS.md', ...docs]) for (const m of textOf(f).matchAll(/(?:\[[^\]]*\]\((?:docs\/|\.\.\/)?([\w-]+\.md)\)|(?<![\w/~.])(AGENTS\.md)`? ?)((?:「[^」]+」)+)/g)) {
    const to = m[1] || m[2];
    for (const [, name] of m[3].matchAll(/「([^」]+)」/g)) if (!new RegExp(`(^#+ |\\*\\*)${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'm').test(textOf(to))) bad.push(`${f} → ${to}「${name}」`);
  }
  const ossRoot = path.join(plat, 'oss', 'root');
  const ossDocs = existsSync(ossRoot)
    ? readdirSync(ossRoot).filter(f => f.endsWith('.md')).map(f => path.join('platform', 'oss', 'root', f))
    : [];
  const exportDocs = path.join(root, 'skills', 'catbox-export', 'docs');
  for (const f of ['AGENTS.md', 'skills/catbox-export/SKILL.md', ...(existsSync(exportDocs) ? readdirSync(exportDocs).map(x => `skills/catbox-export/docs/${x}`) : []), 'skills/catbox-restart/SKILL.md', 'skills/catbox-test-commit/SKILL.md', 'skills/catbox-test-push/SKILL.md', ...ossDocs]) {
    if (!existsSync(path.join(root, f))) continue;
    for (const m of readFileSync(path.join(root, f), 'utf8').matchAll(/(?:平台 `|platform\/(?:docs\/)?)([\w-]+\.md)`(?: 的)?「([^」]+)」/g)) {
      if (m[1] !== 'AGENTS.md' && !docs.includes(m[1])) bad.push(`${f} → ${m[1]}`);
      else if (!textOf(m[1]).includes(m[2])) bad.push(`${f} → ${m[1]}「${m[2]}」`);
    }
  }
  assert.deepEqual(bad, []);
});
