// 说明分两层（docs/templates.md「说明分两层」）：SKILL.md 只放每次用得上的，细则在同目录 docs/、做到那一步才读。
// 查全部 SKILL.md（模板、模板的私有技能、共享技能）不超过上限，docs/ 里每份在 SKILL.md 的表里有一行（没有就没人会去读）、表里点名的都在。
// 链接和章节指不指得到由 repo-rules 查
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..', '..'), MAX = 14 * 1024;
const skip = !existsSync(path.join(root, '.git')) && '不是 Git 仓库';
// 第三方技能照原样，不管；用户自己装的（.gitignore 忽略的）不算
const skills = skip ? [] : execFileSync('git', ['ls-files', '-z', '-co', '--exclude-standard', '--', 'skills', 'templates'], { cwd: root, encoding: 'utf8' }).split('\0')
  .filter(f => /^(?:skills\/[^/]+|templates\/[^/]+(?:\/skills\/[^/]+)?)\/SKILL\.md$/.test(f) && !/^skills\/(?:impeccable|frontend-design)\//.test(f) && existsSync(path.join(root, f)));
const read = f => readFileSync(path.join(root, f), 'utf8').replace(/\r\n/g, '\n');

test('每份 SKILL.md 不超过 14 KB：只在某一步才用到的写进同目录 docs/', { skip }, () => {
  assert.ok(skills.length, '一份 SKILL.md 都没找到');
  const over = skills.map(f => [f, Buffer.byteLength(read(f))]).filter(([, n]) => n > MAX).map(([f, n]) => `${f} 有 ${n} 字节，上限 ${MAX}`);
  assert.deepEqual(over, []);
});

test('docs/ 里每份细则在 SKILL.md「做到哪一步读哪份」的表里有一行，表里点名的都在，文件名英文小写', { skip }, () => {
  const bad = [];
  for (const f of skills) {
    const dir = path.join(root, path.dirname(f), 'docs'), text = read(f);
    const docs = existsSync(dir) ? readdirSync(dir).filter(n => n.endsWith('.md')) : [];
    const part = /^## 做到哪一步读哪份\n([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(text)?.[1] || '';
    const rows = [...part.matchAll(/^\| .+ \| \[[^\]]+\]\(docs\/([^)#]+\.md)\) \|$/gm)].map(m => m[1]);
    for (const n of docs) {
      if (!rows.includes(n)) bad.push(`${f}：表里没有 docs/${n}`);
      if (!/^[a-z0-9]+(?:-[a-z0-9]+)*\.md$/.test(n)) bad.push(`${f}：docs/${n} 的文件名不是英文小写`);
    }
    for (const n of rows) if (!docs.includes(n)) bad.push(`${f}：表里的 docs/${n} 不在`);
    if (new Set(rows).size < rows.length) bad.push(`${f}：同一份在表里写了两行`);
  }
  assert.deepEqual(bad, []);
});
