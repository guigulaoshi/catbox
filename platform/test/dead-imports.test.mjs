// 平台、模板、技能里的脚本相对 import 的文件都得在：搬走或删掉的模块不留引用它的死脚本（导出出去就是坏的）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../..', import.meta.url));
const SKIP = new Set(['node_modules', '.git', '.local', 'vendor', '.worktrees', 'build', 'dist']);
// 三种写法：带 from 的、import()、只为跑一下的 import './x'
const IMPORT = /(?:^|\n)\s*(?:import|export)\s[^'"]*?from\s*['"](\.{1,2}\/[^'"]+)['"]|import\(\s*['"](\.{1,2}\/[^'"]+)['"]\s*\)|(?:^|\n)\s*import\s*['"](\.{1,2}\/[^'"]+)['"]/g;

test('相对 import 的模块都存在', () => {
  const bad = [];
  const walk = dir => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (SKIP.has(e.name)) continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.m?js$/.test(e.name)) {
        const src = fs.readFileSync(p, 'utf8');
        for (const m of src.matchAll(IMPORT)) {
          const spec = (m[1] || m[2] || m[3]).split('?')[0];
          if (!fs.existsSync(path.resolve(path.dirname(p), spec))) bad.push(`${path.relative(root, p)} → ${spec}`);
        }
      }
    }
  };
  for (const d of ['platform', 'templates', 'skills']) if (fs.existsSync(path.join(root, d))) walk(path.join(root, d));
  assert.deepEqual(bad, []);
});
