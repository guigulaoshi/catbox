// 这段对话自己加在右栏的页（.catbox/chat.json 的 tabs），文件已经生成的才算。
// 会话在一轮开始和做完时各看一次（session.mjs），多出来的在对话里留一行能点的「新页面：名字」。
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { strayNetPath } from '../portable.mjs';

function insideDir(dir, file) {
  const raw = String(file || '');
  if (!raw || strayNetPath(raw, [dir])) return false;
  const full = path.resolve(dir, raw);
  if (strayNetPath(full, [dir])) return false;
  const rel = path.relative(path.resolve(dir), full);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return false;
  return existsSync(full);
}

export function pagesOf(dir) {
  try {
    const tabs = JSON.parse(readFileSync(path.join(dir, '.catbox', 'chat.json'), 'utf8').replace(/^\uFEFF/, '')).tabs;
    return (Array.isArray(tabs) ? tabs : []).filter(t => t?.name && (t.url || (t.file && insideDir(dir, t.file)))).map(t => String(t.name));
  } catch { return []; }   // 没有清单、正在写到一半：当没有
}
