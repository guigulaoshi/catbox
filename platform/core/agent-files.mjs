// 各家 Agent 命令行自己存的会话记录：无痕对话彻底删除时一起删。只按记下的会话编号删那几个文件，不按目录删
// （中文目录名在 Claude 那边都变成「-」，几段对话会落进同一个目录）
import { readdir, readFile, rm, rmdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { claudeDir, codexDir } from '../lib/agent/dirs.mjs';

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// 对话登记里的会话编号（现在的、归档过的），加上对话目录里聊天档案每一行记的 seg（agent:编号）
export async function nativeIds(book = {}, dir = '') {
  const out = new Set(), add = o => { for (const v of Object.values(o || {})) if (ID.test(String(v?.id || v))) out.add(String(v?.id || v)); };
  add(book.natives);
  for (const p of book.past || []) add(p.natives);
  const top = dir && path.join(dir, '.catbox', 'history');
  for (const m of top ? await readdir(top).catch(() => []) : []) for (const x of (await readFile(path.join(top, m, 'talk.jsonl'), 'utf8').catch(() => '')).matchAll(/"seg":"[^":]*:([0-9a-f-]{36})"/gi)) if (ID.test(x[1])) out.add(x[1]);
  return [...out];
}
export async function dropAgentFiles(ids, { home = homedir() } = {}) {
  ids = ids.filter(x => ID.test(x));
  if (!ids.length) return 0;
  let n = 0;
  const drop = async f => { await rm(f, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); n++; };
  const mine = name => ids.some(id => name.includes(id));
  const claude = path.join(claudeDir(home), 'projects');
  for (const d of await readdir(claude).catch(() => [])) {
    let hit = false;
    for (const f of await readdir(path.join(claude, d)).catch(() => [])) if (mine(f)) { await drop(path.join(claude, d, f)); hit = true; }
    // 删空了的连目录一起去（目录名带着对话目录名）；还有别的会话或记忆的删不掉，照旧留着
    if (hit) { await rmdir(path.join(claude, d, 'memory')).catch(() => {}); await rmdir(path.join(claude, d)).catch(() => {}); }
  }
  // Claude 同一会话编号的附属记录（文件旧版本、会话环境、任务记录）一起清理
  for (const sub of ['file-history', 'session-env', 'tasks']) {
    const dir = path.join(claudeDir(home), sub);
    for (const f of await readdir(dir).catch(() => [])) if (mine(f)) await drop(path.join(dir, f));
  }
  // Antigravity 会话正文及同一编号的附属记录（brain、annotations）一起清理
  for (const sub of ['conversations', 'brain', 'annotations']) {
    const dir = path.join(home, '.gemini', 'antigravity-cli', sub);
    for (const f of await readdir(dir).catch(() => [])) if (mine(f)) await drop(path.join(dir, f));
  }
  // Codex：sessions/年/月/日/rollout-…-<编号>.jsonl
  const walk = async (d, left) => { for (const e of await readdir(d, { withFileTypes: true }).catch(() => [])) { const f = path.join(d, e.name); if (e.isDirectory()) { if (left) await walk(f, left - 1); } else if (mine(e.name)) await drop(f); } };
  await walk(path.join(codexDir(home), 'sessions'), 3);
  return n;
}
