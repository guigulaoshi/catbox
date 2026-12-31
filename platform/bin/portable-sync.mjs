#!/usr/bin/env node
// 把跨系统兼容层的源头（lib/portable.mjs）和模板共用的脚本和样式（web/swipe.js、web/loading.css、lib/cards.mjs 这些，清单里的 pages）拷进各模板、技能自己的目录（清单在 lib/portable.json），导成独立仓库也带着。
//   node platform/bin/portable-sync.mjs           照源头重写全部拷贝
//   node platform/bin/portable-sync.mjs --check   只核对，有不一样的列出来、退出码 1
// 新的模板或技能要用兼容层：把它的拷贝位置加进 portable.json，再跑一遍这个脚本。
import '../lib/help.mjs';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const manifest = () => JSON.parse(readFileSync(path.join(root, 'platform', 'lib', 'portable.json'), 'utf8'));
// 拷贝 = 一行说明 + 源头原文
// part：只抄源头里「▼ 名字」到「▲ 名字」的几段（对话页的样式里标着共用输入框的那几段）
export const copyText = (source = manifest().source, part = '') => {
  const all = readFileSync(path.join(root, source), 'utf8');
  if (part) {
    const parts = [...all.matchAll(new RegExp(`/\\* ▼ ${part}[^\\n]*\\n([\\s\\S]*?)\\n/\\* ▲ ${part} \\*/`, 'g'))].map(m => m[1]);
    if (!parts.length) throw new Error(`${source} 里没有标着「${part}」的段`);
    return `/* 由 ${source} 里标着「${part}」的几段同步来的拷贝，别在这里改：改源头后跑 node platform/bin/portable-sync.mjs */\n${parts.join('\n')}\n`;
  }
  const text = all, bang = /^#!.*\n/.exec(text)?.[0] || '';   // #! 那行得留在最前面
  const note = `由 ${source} 同步来的拷贝，别在这里改：改源头后跑 node platform/bin/portable-sync.mjs`;
  return `${bang}${source.endsWith('.css') ? `/* ${note} */` : `// ${note}`}\n${text.slice(bang.length)}`;
};
const sets = () => { const m = manifest(); return [m, ...m.pages]; };
const setOf = f => sets().find(s => s.copies.includes(f));
// 跟源头不一样（或缺了）的拷贝；只看这个仓库里有的目录（导出的独立仓库只带自己那几份）
export function stale() {
  return sets().flatMap(({ source, part, copies }) => {
    const want = copyText(source, part);
    return copies.filter(f => existsSync(path.join(root, path.dirname(f).split('/').slice(0, 2).join('/'))))
      .filter(f => !existsSync(path.join(root, f)) || readFileSync(path.join(root, f), 'utf8') !== want);
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const bad = stale();
  if (process.argv.includes('--check')) {
    if (bad.length) { console.error(`跟源头不一样：${bad.join('、')}（跑 node platform/bin/portable-sync.mjs）`); process.exit(1); }
    console.log('拷贝都跟源头一样');
  } else {
    for (const f of bad) { mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); writeFileSync(path.join(root, f), copyText(setOf(f).source, setOf(f).part)); console.log(`更新 ${f}`); }
    if (!bad.length) console.log('拷贝都跟源头一样');
  }
}
