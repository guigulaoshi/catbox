// 老版本把每段对话的长期上下文写在 .catbox/context.md，现在是对话自己的 AGENTS.md（放哪见 core/chat-agents.mjs）。主服务起来时自动搬一次（moveOnce），不用谁记得跑。
// 放到对话目录根上的：里面指向 docs/ 的路径改成 .catbox/docs/，补上 CLAUDE.md、GEMINI.md 软链。
// 那里已经有 AGENTS.md 的：是软链就换成这一份；是真文件就把 context.md 的内容接在后面；对话总目录那份原来写的是平台机制（已挪进平台开场说明），直接换掉。
// 原件一律先拷进 backup，index.json 记着哪份从哪来：退回老版本时 putAgentsBack 放回去。
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { copyFile, lstat, mkdir, readdir, readFile, readlink, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { readJson, renameRetry, writeJson } from '../lib/agent/jsonfile.mjs';
import { chatAgentsFile, linkAgents, rootPlaced } from './chat-agents.mjs';
import { HIDDEN_ROOTS } from './private-list.mjs';

const untilde = p => (p.startsWith('~/') ? path.join(os.homedir(), p.slice(2)) : p);
const hash = text => createHash('sha256').update(text).digest('hex');
// 登记最上层对话的几份：现在的、老版本放在运行数据目录的、无痕的
export const rootBooks = (home, dataDir) => [...new Set([path.join(dataDir, 'roots.json'), path.join(home, 'roots.json'), path.join(home, HIDDEN_ROOTS)])];
export const agentsBackup = home => path.join(home, 'before-agents-md');

// 找出所有带 .catbox/context.md 的目录：对话总目录往下翻，再加上登记在外面的对话（连同它们下面）
async function walk(dir, depth, out) {
  if (depth > 12) return;
  // 按真实路径去重：清单里经软链写的和对话总目录里翻到的是同一段，只迁一次（留先翻到的那种写法）
  if (existsSync(path.join(dir, '.catbox', 'context.md'))) { const key = await realpath(dir).catch(() => path.resolve(dir)); if (!out.has(key)) out.set(key, dir); }
  for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    if (!e.isDirectory() || e.isSymbolicLink() || ['node_modules', '.git', '.local', 'history', 'keep'].includes(e.name)) continue;
    await walk(path.join(dir, e.name), depth + 1, out);
  }
}
const toCatboxDocs = text => text.replace(/(^|[^\w./-])docs\//g, '$1.catbox/docs/');
// 备份里照原来的绝对路径摆：去掉根（Windows 的盘符变成一层目录，不把 C:\ 拼进路径中间）
const backupPath = (dir, file) => { const { root } = path.parse(file); return path.join(dir, root.replace(/[:\\/]/g, ''), file.slice(root.length)); };

// 回 [{ from, to, how, error? }]；write 为假只列不改。dirs：另外要看的目录（连同它们下面）；away：登记着、这会儿不在的目录写进这里
export async function moveAgents({ chatsDir, books = [], dirs: extra = null, backup, write = false, away = [] }) {
  const dirs = new Map(), done = [], file = path.join(backup, 'index.json');
  if (!extra) await walk(chatsDir, 0, dirs);
  const listed = extra || (await Promise.all(books.map(f => readJson(f, []).catch(() => [])))).flat().filter(r => r?.dir).map(r => path.resolve(chatsDir, '..', untilde(String(r.dir))));
  for (const d of listed) if (existsSync(d)) await walk(d, 0, dirs); else away.push(d);
  const realChats = await realpath(chatsDir).catch(() => chatsDir), index = write ? await readJson(file, []) : [];
  const save = async f => { const to = backupPath(backup, f); await mkdir(path.dirname(to), { recursive: true }); await copyFile(f, to); return to; };
  for (const dir of [...dirs.values()].sort()) {
    const from = path.join(dir, '.catbox', 'context.md'), to = chatAgentsFile(dir, chatsDir), onRoot = rootPlaced(dir, chatsDir);
    // 一段搬不动（没权限、读不了）不挡别的，下次再来
    try {
      let text = await readFile(from, 'utf8');
      // 上次已经换上、只是原件没删掉的：补删就行，再合一遍会重复
      const old = index.findLast(x => x.from === from && x.to === to);
      if (old && (old.put || hash(await readFile(to, 'utf8').catch(() => '')) === old.sum) && await readFile(old.copy, 'utf8').catch(() => null) === text) {
        if (onRoot) await linkAgents(dir);
        await rm(from); done.push({ from, to, how: '补删原件' }); continue;
      }
      if (onRoot) text = toCatboxDocs(text);
      const st = await lstat(to).catch(() => null);
      let how = '新建';
      if (st?.isSymbolicLink()) how = `换掉软链（原来指向 ${await readlink(to)}）`;
      else if (st && await realpath(dir).catch(() => dir) === realChats) how = '换掉（原来是平台机制说明）';
      else if (st) { how = '合并（要人再理一遍）'; text = `${(await readFile(to, 'utf8')).trimEnd()}\n\n${text.replace(/^#\s.*\n+/, '')}`; }
      if (!write) { done.push({ from, to, how }); continue; }
      if (!text.endsWith('\n')) text += '\n';
      const item = { from, copy: await save(from), to, sum: hash(text), ...(st && !st.isSymbolicLink() ? { was: await save(to) } : {}) };
      // 先记再动：搬到一半断了也知道原件在哪
      if (old) index.splice(index.indexOf(old), 1);
      index.push(item); await writeJson(file, index);
      // 写好一份再换上：断在中间，原来那份还在
      await mkdir(path.dirname(to), { recursive: true });
      const half = `${to}.moving`;
      await writeFile(half, text);
      await renameRetry(half, to);
      item.put = true; await writeJson(file, index);
      if (onRoot) await linkAgents(dir);
      await rm(from);
      done.push({ from, to, how });
    } catch (e) { done.push({ from, to, how: '没搬成', error: e.message }); }
  }
  return done;
}
// 退回读 context.md 的老版本：原件放回去。搬过去的那份没人再改过的换回原来的样子，改过的留着
export async function putAgentsBack(home) {
  const dir = agentsBackup(home), index = await readJson(path.join(dir, 'index.json'), []);
  let ok = true;
  for (const { from, copy, to, sum, was } of index) try {
    if (!existsSync(from) && existsSync(path.dirname(from))) await copyFile(copy, from);
    if (hash(await readFile(to, 'utf8').catch(() => '')) === sum) { if (was) await copyFile(was, to); else await rm(to, { force: true }); }
  } catch { ok = false; }
  if (ok) await rm(dir, { recursive: true, force: true });
  return ok;
}
// 主服务起来时：全扫只一次（要翻整个对话目录）；那时不在的（外置盘没插）、没搬成的记着，下次起来再看这几个。回搬的结果
export async function moveOnce({ home, dataDir, chatsDir }) {
  const backup = agentsBackup(home), mark = path.join(backup, 'done.json'), was = await readJson(mark, null);
  if (was && !was.left?.length) return [];
  const away = [], got = await moveAgents({ chatsDir, backup, write: true, away, ...(was ? { dirs: was.left } : { books: rootBooks(home, dataDir) }) });
  await writeJson(mark, { at: Date.now(), moved: (was?.moved || 0) + got.filter(x => !x.error).length, left: [...new Set([...away, ...got.filter(x => x.error).map(x => path.dirname(path.dirname(x.from)))])] });
  return got;
}
// 从归档、备份里放回来的那一段（连同它下面的）
export const moveBack = ({ home, chatsDir, dir }) => moveAgents({ chatsDir, dirs: [dir], backup: agentsBackup(home), write: true });
