#!/usr/bin/env node
// 查一个模板的功能包是不是各自独立、删得干净（约定见 docs/cards.md）：
//   node platform/bin/pack-check.mjs <模板>                 静态查：card.json 写全了、包里只引用自己的文件和 Node 自带的、别处不引用包里的文件
//   node platform/bin/pack-check.mjs <本机写的包所在的目录>   同样静态查（对话的 .catbox/my-packs/<页>/）
//   node platform/bin/pack-check.mjs <模板> -- <测试命令>    再逐个当它不存在，各跑一遍测试命令（在模板目录里跑，一次两个）
import '../lib/help.mjs';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readCards } from '../lib/cards.mjs';
import { spawnCommand } from '../lib/os.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const walk = (dir, keep) => readdirSync(dir, { withFileTypes: true }).flatMap(e => (/^(?:node_modules|\.git|\.local|vendor|dist)$/.test(e.name) ? [] : e.isDirectory() ? walk(path.join(dir, e.name), keep) : keep.test(e.name) ? [path.join(dir, e.name)] : []));
const IMPORT = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)(['"])([^'"\n]+)\1/g;
export const packDirs = template => { const f = path.join(template, 'template.json'); return existsSync(f) ? Object.values(JSON.parse(readFileSync(f, 'utf8')).cards || {}).map(d => path.join(template, d)) : existsSync(template) ? [template] : []; };
export const packsOf = template => packDirs(template).flatMap(d => (existsSync(d) ? readdirSync(d, { withFileTypes: true }).filter(e => e.isDirectory() && existsSync(path.join(d, e.name, 'card.json'))).map(e => path.join(d, e.name)) : []));

export function independence(template) {
  const bad = [], packs = packsOf(template), say = f => path.relative(template, f).split(path.sep).join('/');
  const inside = (p, f) => f === p || f.startsWith(p + path.sep);
  for (const f of walk(template, /\.(?:m?js|html)$/)) {
    const mine = packs.find(p => inside(p, f)), test = /(?:^|[\\/])test[\\/]|\.test\.mjs$/.test(path.relative(template, f));
    for (const [, , spec] of readFileSync(f, 'utf8').matchAll(IMPORT)) {
      const at = spec.startsWith('.') ? path.resolve(path.dirname(f), spec) : '';
      if (mine && !(at ? inside(mine, at) : spec.startsWith('node:') && f.endsWith('.mjs'))) bad.push(`${say(f)} 引用了包外面的 ${spec}`);
      if (!mine && !test && at && packs.some(p => inside(p, at))) bad.push(`${say(f)} 引用了功能包里的 ${spec}`);
    }
  }
  return bad;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [name, dash, ...cmd] = process.argv.slice(2), shipped = path.join(root, 'templates', name || ''), local = !existsSync(path.join(shipped, 'template.json')), template = local ? path.resolve(name || '') : shipped;
  if (!name || name.startsWith('-') || !existsSync(template)) { console.log('用法：node platform/bin/pack-check.mjs <模板或本机写的包所在的目录> [-- <测试命令>]'); process.exit(name === '--help' ? 0 : 2); }
  const bad = [...(await Promise.all(packDirs(template).map(d => readCards(d, { local })))).flatMap(x => x.problems), ...independence(template)];
  for (const b of bad) console.log(`✖ ${b}`);
  const ids = packsOf(template).map(p => path.basename(p));
  let failed = bad.length;
  if (dash === '--' && cmd.length) {
    const left = [...ids];
    await Promise.all([0, 1].map(async () => {
      for (let id; (id = left.shift());) {
        let out = '';
        const code = await new Promise(ok => { const p = spawnCommand(cmd[0], cmd.slice(1), { cwd: template, windowsHide: true, env: { ...process.env, CATBOX_TEST: '1', CATBOX_PACKS_WITHOUT: id }, stdio: ['ignore', 'pipe', 'pipe'] }); p.stdout.setEncoding('utf8'); p.stderr.setEncoding('utf8'); p.stdout.on('data', d => { out += d; }); p.stderr.on('data', d => { out += d; }); p.on('error', e => { out += e.message; ok(1); }); p.on('exit', ok); });
        console.log(`${code ? '✖' : '✔'} 没有 ${id}`);
        if (code) { failed++; console.log(out.slice(-3000)); }
      }
    }));
  }
  console.log(failed ? `${failed} 处不对` : `${ids.length} 个功能包，各自独立`);
  process.exitCode = failed ? 1 : 0;
}
