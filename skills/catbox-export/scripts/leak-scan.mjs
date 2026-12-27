#!/usr/bin/env node
// 查导出目录有没有带出个人信息：私人词逐字查，再把导出里的中文词组和私人资料对一遍，两边都有、又不是界面常用词的列出来人工看。
// 用法：node leak-scan.mjs <导出目录> --words <私人词.txt> [--corpus <目录或文件>]... [--dict <文件>]... [--ignore <文件>] [--min 4]
//   --corpus 私人资料：对话目录（只读文档、文稿、字幕、生成的页面和目录名；聊天记录、代码、依赖不读）。
//   --dict 界面词典等公开文字：里面有的词组不算。--ignore 看过确认没问题的：一行一个词组或一段文字（如公开仓库地址），含它的行不报。
//   导出目录是 Git 仓库的只查会发出去的（忽略的不算），不是的全查；文件名和路径也查，带 NUL 字节的当二进制、只查名字。
// 退出码：私人词有命中 1，否则 0（对照出来的候选只列出，不算失败）。
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const opt = { words: [], corpus: [], dict: [], ignore: [], min: 4 };
let target = '';
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '--words' || a === '--corpus' || a === '--dict' || a === '--ignore') opt[a.slice(2)].push(args[++i]);
  else if (a === '--min') opt.min = Number(args[++i]) || 4;
  else if (!target) target = a;
}
if (!target || !opt.words.length) { console.error('用法：node leak-scan.mjs <导出目录> --words <私人词.txt> [--corpus <目录>]... [--dict <文件>]... [--ignore <文件>]'); process.exit(2); }

const SKIP = new Set(['.git', 'node_modules', '.cache', 'dist', 'build', '.next', '.venv', '__pycache__']);
const DOC = /\.(md|txt|srt|vtt|html?|csv|json)$/i, CORPUS_SKIP = new Set([...SKIP, 'history', '.local', 'logs', 'tmp']);
const MAX = 4 << 20;
function* walk(p, test, skip) {
  let st; try { st = statSync(p); } catch { return; }
  if (st.isFile()) { if (test.test(path.basename(p)) && st.size <= MAX) yield p; return; }
  if (!st.isDirectory()) return;
  for (const n of readdirSync(p)) if (!skip.has(n)) yield* walk(path.join(p, n), test, skip);
}
// 要公开的目录：构建产物、点开头的文件都在内，只略过 Git 自己的和装的依赖
function* walkAll(p) { for (const d of readdirSync(p, { withFileTypes: true })) { const f = path.join(p, d.name); if (d.isDirectory()) { if (!['.git', 'node_modules'].includes(d.name)) yield* walkAll(f); } else if (d.isFile()) yield f; } }
function* dirs(p) { let l; try { l = readdirSync(p, { withFileTypes: true }); } catch { return; } for (const d of l) if (d.isDirectory() && !CORPUS_SKIP.has(d.name)) { yield d.name; yield* dirs(path.join(p, d.name)); } }
const read = f => { try { return readFileSync(f, 'utf8'); } catch { return ''; } };
const lines = f => read(f).split(/\r?\n/).map(s => s.trim()).filter(s => s && !s.startsWith('#'));

// 1. 私人词逐字查（英文不分大小写、按整词）
const words = [...new Set(opt.words.flatMap(lines))];
const ignore = new Set(opt.ignore.flatMap(lines)), allowed = line => [...ignore].some(x => line.includes(x));
const esc = w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const pats = words.map(w => [w, new RegExp(/^[\x00-\x7f]+$/.test(w) ? `(?<=^|[^A-Za-z0-9]|\\\\[ntrfvb0]|\\\\x[0-9A-Fa-f]{2}|\\\\u[0-9A-Fa-f]{4}|%[0-9A-Fa-f]{2})${esc(w)}(?![A-Za-z0-9])` : esc(w), 'i')]);
let hits = 0;
const top = path.resolve(target);
const published = existsSync(path.join(top, '.git'))
  ? execFileSync('git', ['-C', top, 'ls-files', '-coz', '--exclude-standard'], { encoding: 'utf8', maxBuffer: 256 << 20 }).split('\0').filter(Boolean).map(f => path.join(top, f))
  : [...walkAll(top)];
const files = [];
for (const f of published) {
  if (!existsSync(f)) continue;
  const rel = path.relative(top, f);
  if (!allowed(rel)) for (const [w, re] of pats) if (re.test(rel)) { hits++; console.log(`私人词「${w}」 ${rel}（文件名）`); }
  if (!read(f).includes('\0')) files.push(f);
}
for (const f of files) read(f).split('\n').forEach((line, i) => {
  if (allowed(line)) return;
  for (const [w, re] of pats) if (re.test(line)) { hits++; console.log(`私人词「${w}」 ${path.relative(target, f)}:${i + 1}: ${line.trim().slice(0, 160)}`); }
});
console.log(hits ? `\n私人词命中 ${hits} 处，必须清掉。` : '私人词：0 处。');

// 2. 和私人资料对照：导出里引号括起来的短词组（名字、标题、示例多是这样，不带标点、最多 12 个字），整个在私人资料里原样出现、又不在词典里的，列出来人工看
if (opt.corpus.length) {
  const N = 3, grams = new Set(), texts = [];
  const add = s => { texts.push(s); for (const run of s.match(/[\u4e00-\u9fff]{3,}/g) || []) for (let i = 0; i + N <= run.length; i++) grams.add(run.slice(i, i + N)); };
  for (const c of opt.corpus) { for (const d of dirs(path.resolve(c))) add(d); for (const f of walk(path.resolve(c), DOC, CORPUS_SKIP)) { add(path.basename(f)); add(read(f)); } }
  const corpus = texts.join('\n'), dict = opt.dict.map(read).join('\n');
  const QUOTED = /['"`「“『《]([^'"`」”』》\n]{2,24})['"`」”』》]/g;
  const found = new Map();
  for (const f of files) read(f).split('\n').forEach((line, i) => {
    if (allowed(line)) return;
    for (const m of line.matchAll(QUOTED)) {
      const phrase = m[1].trim(), han = phrase.match(/[\u4e00-\u9fff]/g) || [];
      if (!/^[\u4e00-\u9fffA-Za-z0-9 ·]{2,12}$/.test(phrase) || han.length < Math.max(opt.min - 1, 2) || han.length < phrase.length * 0.6 || ignore.has(phrase) || dict.includes(phrase)) continue;
      const run = (phrase.match(/[\u4e00-\u9fff]{3,}/) || [''])[0];
      if (run && ![...Array(run.length - N + 1).keys()].every(k => grams.has(run.slice(k, k + N)))) continue;
      if (!corpus.includes(phrase)) continue;
      const e = found.get(phrase) || { at: [] };
      e.at.push(`${path.relative(target, f)}:${i + 1}`);
      found.set(phrase, e);
    }
  });
  const rows = [...found].sort((a, b) => a[1].at.length - b[1].at.length || b[0].length - a[0].length);
  console.log(`\n和私人资料对上的词组 ${rows.length} 个（导出里出现少的在前；逐个看：是真实做过的就改成编的，通用词写进 --ignore 文件）：`);
  for (const [p, e] of rows) console.log(`${p}\t${e.at.length}\t${e.at.slice(0, 3).join('  ')}`);
}
process.exit(hits ? 1 : 0);
