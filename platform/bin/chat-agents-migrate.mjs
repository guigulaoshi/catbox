#!/usr/bin/env node
// 把各对话的 .catbox/context.md 挪成对话自己的 AGENTS.md（放哪见 core/chat-agents.mjs）：默认空跑只列要改什么，--write 真写。
// 放到对话目录根上的：里面指向 docs/ 的路径改成 .catbox/docs/，补上 CLAUDE.md、GEMINI.md 软链。
// 那里已经有 AGENTS.md 的：是软链就换成这一份；是真文件就把 context.md 的内容接在后面（标「合并」，要人再理一遍）；
// 对话总目录那份原来写的是平台机制（已挪进平台开场说明），直接换掉。改之前原样拷一份到 --backup 目录（默认 runtime/handoffs/chat-agents-<时间>/）。
// 用法：node bin/chat-agents-migrate.mjs [--write] [--chats <对话总目录>] [--roots <roots.json>]
// 对话总目录也可由 CATBOX_CHATS 环境变量给（隔离实例装自定义目录时用）；--chats 显式指定时优先。
import { existsSync } from 'node:fs';
import { copyFile, lstat, mkdir, readdir, readFile, readlink, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chatAgentsFile, linkAgents, rootPlaced } from '../core/chat-agents.mjs';
import { tildify } from '../lib/home.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..', '..');
const arg = (name, dflt) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : dflt; };
const write = process.argv.includes('--write');
const chatsDir = path.resolve(arg('--chats', process.env.CATBOX_CHATS || path.join(root, 'chats')));
const rootsFile = arg('--roots', path.join(chatsDir, '.catbox', 'roots.json'));
const backup = path.resolve(arg('--backup', path.join(root, 'runtime', 'handoffs', `chat-agents-${new Date().toISOString().replace(/[:.]/g, '-')}`)));
const untilde = p => (p.startsWith('~/') ? path.join(os.homedir(), p.slice(2)) : p);

// 找出所有带 .catbox/context.md 的目录：对话总目录往下翻，再加上 roots.json 里登记在外面的对话（连同它们下面）
async function walk(dir, depth, out) {
  if (depth > 12) return;
  // 按真实路径去重：roots.json 里经软链写的和对话总目录里翻到的是同一段，只迁一次（留先翻到的那种写法）
  if (existsSync(path.join(dir, '.catbox', 'context.md'))) { const key = await realpath(dir).catch(() => path.resolve(dir)); if (!out.has(key)) out.set(key, dir); }
  for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    if (!e.isDirectory() || e.isSymbolicLink() || ['node_modules', '.git', '.local', 'history', 'keep'].includes(e.name)) continue;
    await walk(path.join(dir, e.name), depth + 1, out);
  }
}
const dirs = new Map();
await walk(chatsDir, 0, dirs);
// 无痕的另记在运行目录的 hidden-roots.json
const hiddenRoots = path.join(path.dirname(chatsDir), 'runtime', 'hidden-roots.json');
for (const r of (await Promise.all([rootsFile, hiddenRoots].map(async f => JSON.parse(await readFile(f, 'utf8').catch(() => '[]'))))).flat()) {
  const d = path.resolve(chatsDir, '..', untilde(String(r?.dir || '')));
  if (r?.dir && existsSync(d)) await walk(d, 0, dirs);
}

const realChats = await realpath(chatsDir).catch(() => chatsDir);
const toCatboxDocs = text => text.replace(/(^|[^\w./-])docs\//g, '$1.catbox/docs/');
// 备份里照原来的绝对路径摆：去掉根（Windows 的盘符变成一层目录，不把 C:\ 拼进路径中间）
const backupPath = (dir, file) => { const { root } = path.parse(file); return path.join(dir, root.replace(/[:\\/]/g, ''), file.slice(root.length)); };
const save = async file => { const to = backupPath(backup, file); await mkdir(path.dirname(to), { recursive: true }); await copyFile(file, to); };
const plan = [];
for (const dir of [...dirs.values()].sort()) {
  const from = path.join(dir, '.catbox', 'context.md'), to = chatAgentsFile(dir, chatsDir), onRoot = rootPlaced(dir, chatsDir);
  let text = await readFile(from, 'utf8');
  if (onRoot) text = toCatboxDocs(text);
  const st = await lstat(to).catch(() => null);
  let how = '新建';
  if (st?.isSymbolicLink()) how = `换掉软链（原来指向 ${await readlink(to)}）`;
  else if (st && await realpath(dir).catch(() => dir) === realChats) how = '换掉（原来是平台机制说明）';
  else if (st) { how = '合并（要人再理一遍）'; text = `${(await readFile(to, 'utf8')).trimEnd()}\n\n${text.replace(/^#\s.*\n+/, '')}`; }
  plan.push({ from, to, how });
  if (!write) continue;
  await save(from);
  if (st && !st.isSymbolicLink()) await save(to);
  if (st) await rm(to);
  await mkdir(path.dirname(to), { recursive: true });
  await writeFile(to, text.endsWith('\n') ? text : `${text}\n`);
  if (onRoot) await linkAgents(dir);
  await rm(from);
}
const short = p => tildify(p);
for (const p of plan) console.log(`${p.how}：${short(p.from)} → ${short(p.to)}`);
// 一段都没改就没有备份目录，不提备份
console.log(!plan.length ? '没有要改的对话' : write ? `改了 ${plan.length} 段对话，原样备份在 ${short(backup)}` : `空跑：要改 ${plan.length} 段对话（加 --write 真写）`);
