// 「系统 › 文档 › 简介」最下面的文档：按继承顺序（全部对话 → 上级 → 本级）列出各级对话的 AGENTS.md（位置见 core/chat-agents.mjs）和 .catbox/docs/ 下的文档，
// 和对话开场时给 Agent 的那条继承链一致（core/talks.mjs 的 notes）。只读；文件一变经 SSE（context）通知页面重画。
import { watch } from 'node:fs';
import { readdir, readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { chatAgentsFile } from './chat-agents.mjs';
import { tildify } from '../lib/home.mjs';

const MAX_DOC = 1024 * 1024;
const DOC_EXT = /\.(md|markdown|txt)$/i;
const short = p => tildify(p);

export function createContext({ tree, chatsDir = '', projectsDir = '', rootDir = '', skillsDir = '', platformDir = '', events = null, chat = null } = {}) {
  const topChatsDir = chatsDir || projectsDir;
  const topRoot = rootDir || (topChatsDir ? path.dirname(topChatsDir) : '');
  const watchers = new Map();
  let timer = null;
  const ping = dir => { clearTimeout(timer); timer = setTimeout(() => events?.emit('context', { dir }), 250); };
  // 看着这几级的 .catbox/（含 docs/ 子目录）；目录还没有的下次来时再补
  function follow(dir) {
    const box = path.join(dir, '.catbox');
    const keep = (key, at, opts, hit) => {
      if (watchers.has(key)) return;
      try { const w = watch(at, opts, (_, f) => { if (!f || hit(String(f))) ping(dir); }); w.on('error', () => { watchers.delete(key); try { w.close(); } catch { /* ignore */ } }); w.unref?.(); watchers.set(key, w); } catch { /* 还没有这个目录 */ }
    };
    keep(box, box, { recursive: true }, f => /^(AGENTS\.md|docs)/.test(f));
    keep(`${dir}#root`, dir, {}, f => f === 'AGENTS.md');
  }
  async function docsOf(dir) {
    const root = path.join(dir, '.catbox', 'docs'), out = [];
    async function walk(d, depth) {
      for (const e of await readdir(d, { withFileTypes: true }).catch(() => [])) {
        if (e.name.startsWith('.')) continue;
        const p = path.join(d, e.name);
        if (e.isDirectory() && depth < 2) await walk(p, depth + 1);
        else if (e.isFile() && DOC_EXT.test(e.name)) { const st = await stat(p).catch(() => null); out.push({ rel: path.relative(root, p), size: st?.size || 0, mtime: st?.mtimeMs || 0 }); }
      }
    }
    await walk(root, 0);
    return out.sort((a, b) => a.rel.localeCompare(b.rel, 'zh', { numeric: true }));
  }
  // 继承链：全部对话（chats/）→ 一路上级 → 本级；同一个目录只算一次
  async function levels(id) {
    const trail = await tree.trail(id).catch(() => []);
    if (!trail.length) throw new Error('没有这个对话');
    const list = [], seen = new Set();
    const add = (name, nodeId, dir) => { if (!dir || seen.has(dir)) return; seen.add(dir); list.push({ name, id: nodeId, dir }); };
    if (topChatsDir) add('全部对话', '', topChatsDir);
    for (const n of trail) add(n.name, n.id, n.dir);
    return Promise.all(list.map(async (l, i) => {
      follow(l.dir);
      const file = chatAgentsFile(l.dir, topChatsDir);
      const text = await readFile(file, 'utf8').catch(() => null);
      return { index: i, name: l.name, id: l.id, path: short(file), dir: path.dirname(file), exists: text != null, text: text || '', docs: await docsOf(l.dir), own: i === list.length - 1 };
    }));
  }
  // 「简介 › 规范」：这段对话的 Agent 读到的规范，按继承顺序（总目录 → 全部对话 → 一路上级 → 本级）：
  // 各级目录的 AGENTS.md（没有看 CLAUDE.md；软链到同一份的只算一次；对话放在 .catbox/ 里的那份也算）、模板的 SKILL.md；
  // 最后是这些规范里点名的共享技能（skills/<名>）的 SKILL.md
  const RULE_NAMES = ['AGENTS.md', 'CLAUDE.md'];
  async function rules(id) {
    const trail = await tree.trail(id).catch(() => []);
    if (!trail.length) throw new Error('没有这个对话');
    const out = [], seenReal = new Set(), seenDir = new Set();
    const read = async file => { const real = await realpath(file).catch(() => ''); if (!real || seenReal.has(real)) return null; const st = await stat(real).catch(() => null); if (!st?.isFile() || st.size > MAX_DOC) return null; seenReal.add(real); return { real, text: await readFile(real, 'utf8') }; };
    const levelOf = async (level, dir, node = null) => {
      if (!dir || seenDir.has(dir)) return;
      seenDir.add(dir);
      for (const name of RULE_NAMES) { const got = await read(path.join(dir, name)); if (got) { out.push({ level, kind: 'agents', name: path.basename(got.real), path: short(got.real), dir: path.dirname(got.real), text: got.text }); break; } }
      // 猫窝的「模板」就是平台本身：平台的 AGENTS.md（对话目录里软链过去的同一份只算一次）
      if (node?.id === 'catbox' && platformDir) { const got = await read(path.join(platformDir, 'AGENTS.md')); if (got) out.push({ level, kind: 'agents', name: 'AGENTS.md', path: short(got.real), dir: path.dirname(got.real), text: got.text }); }
      if (node?.templateDir) { const got = await read(path.join(node.templateDir, 'SKILL.md')); if (got) out.push({ level, kind: 'template', name: 'SKILL.md', path: short(got.real), dir: path.dirname(got.real), text: got.text }); }
      const own = await read(path.join(dir, '.catbox', 'AGENTS.md'));
      if (own) out.push({ level, kind: 'agents', name: 'AGENTS.md', path: short(own.real), dir: path.dirname(own.real), text: own.text });
    };
    if (topRoot) await levelOf('总目录', topRoot);
    if (topChatsDir) await levelOf('全部对话', topChatsDir);
    for (const n of trail) await levelOf(n.name, n.dir, n);
    // 规范里点名的共享技能：按出现的先后
    if (skillsDir) {
      // 点名 = 写成 skills/<名> 或 `<名>`，且共享技能里真有这个
      const have = new Set((await readdir(skillsDir, { withFileTypes: true }).catch(() => [])).filter(e => !e.name.startsWith('.')).map(e => e.name));
      const names = [];
      for (const r of out) for (const m of r.text.matchAll(/skills\/([a-z0-9][\w-]*)|`([a-z0-9][\w-]*)`/g)) { const n = m[1] || m[2]; if (have.has(n) && !names.includes(n)) names.push(n); }
      for (const name of names) { const got = await read(path.join(skillsDir, name, 'SKILL.md')); if (got) out.push({ level: '技能', kind: 'skill', name, path: short(got.real), dir: path.dirname(got.real), text: got.text }); }
    }
    return out;
  }
  async function doc(id, index, rel) {
    const trail = await tree.trail(id).catch(() => []);
    const dirs = [...new Set([...(topChatsDir ? [topChatsDir] : []), ...trail.map(n => n.dir)])];
    const dir = dirs[Number(index)];
    if (!dir) throw new Error('没有这一级');
    const root = await realpath(path.join(dir, '.catbox', 'docs')).catch(() => '');
    const real = root && await realpath(path.join(root, String(rel || ''))).catch(() => '');
    if (!real || !real.startsWith(root + path.sep) || !DOC_EXT.test(real)) throw new Error('没有这份文档');
    const st = await stat(real);
    if (st.size > MAX_DOC) throw new Error('文档太大');
    return { rel: path.relative(root, real), path: short(real), dir: path.dirname(real), text: await readFile(real, 'utf8') };
  }
  async function handle({ req, url, send, body }) {
    if (req.method !== 'GET' || !url.pathname.startsWith('/api/context')) return false;
    const id = url.searchParams.get('id') || 'catbox';
    try {
      if (url.pathname === '/api/context') send(200, { levels: await levels(id) });
      else if (url.pathname === '/api/context/rules') send(200, { rules: await rules(id) });
      else if (url.pathname === '/api/context/doc') send(200, await doc(id, url.searchParams.get('level'), url.searchParams.get('path')));
      else return false;
    } catch (e) { send(404, { error: String(e.message || e) }); }
    return true;
  }
  const close = () => { clearTimeout(timer); timer = null; for (const w of watchers.values()) { try { w.close(); } catch { /* ignore */ } } watchers.clear(); };
  return { levels, rules, doc, handle, close };
}
