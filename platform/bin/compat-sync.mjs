#!/usr/bin/env node
// 按各模板 compat/compat.json 重新生成 compat/README.md 里的兼容表。--check：只查不写，有没同步的就报错退出
import '../lib/help.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCompat } from '../core/compat.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const compat = createCompat({ templatesDir: path.join(plat, '..', 'templates'), agentsFile: path.join(plat, 'lib', 'agent', 'drivers', 'compat.json') });
const check = process.argv.includes('--check');
const changed = await compat.syncReadmes({ write: !check });
if (check && changed.length) { console.error(`这些模板的 compat/README.md 表没跟 compat.json 同步：${changed.join('、')}（跑 node platform/bin/compat-sync.mjs）`); process.exit(1); }
console.log(changed.length ? `${check ? '要更新' : '更新了'}：${changed.join('、')}` : '都是最新的');
