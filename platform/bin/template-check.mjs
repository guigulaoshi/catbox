#!/usr/bin/env node
// 查一个模板的 template.json 写得对不对（契约见 docs/templates.md）：
//   node platform/bin/template-check.mjs <模板目录或编号>…   有问题逐条列出来，退出码 1
//   node platform/bin/template-check.mjs --en <模板目录>     用英文说
import '../lib/help.mjs';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkTemplate } from '../core/template-check.mjs';

const args = process.argv.slice(2), en = args.includes('--en'), list = args.filter(a => a !== '--en');
const shelf = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'templates');
if (!list.length) { console.error(en ? 'Which template? Give its folder.' : '查哪个模板？写上它的目录。'); process.exit(2); }
for (const a of list) {
  const dir = existsSync(path.join(a, 'template.json')) || !/^[\w.-]+$/.test(a) ? path.resolve(a) : path.join(shelf, a);
  const { config, problems } = await checkTemplate(dir);
  if (!config && !problems.length) problems.push({ zh: '这个目录里没有 template.json', en: 'There is no template.json in this folder' });
  console.log(`${problems.length ? '✗' : '✓'} ${dir}`);
  for (const p of problems) console.log(`  - ${en ? p.en : p.zh}`);
  if (problems.length) process.exitCode = 1;
}
