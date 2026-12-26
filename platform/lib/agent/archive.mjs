// 对话档案：平台自己记的对话（统一格式，跟用哪家 Agent 无关），跟着对话走，记在对话自己的目录里，按月分块：
//   <对话目录>/.catbox/history/<YYYY-MM>/talk.jsonl   一行一条：{ seg, agent, k, at, text|list|questions…, files? }
//   <对话目录>/.catbox/history/<YYYY-MM>/files/       那个月对话里贴的图和文件
//   <对话目录>/.catbox/history/<YYYY-MM>.tar.gz       过完的月份封成一个包（pack），封了就不再改
// 不知道对话目录的（对话已经没了）留在 <dir>/<编号>/ 下；settle() 把还在树上的对话从那里挪回它自己的目录。
// 同一条（k + at，同一时刻有几条的按先后加 #2、#3）内容没变不重写；变了（比如提问后来答了）再记一行，读的时候同一条取最后一行。
// 随对话目录进每小时快照（Drive 上留着），只追加、不改旧行。
import { renameRetry } from './jsonfile.mjs';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFile, copyFile, cp, mkdir, readdir, readFile, rename, rm, rmdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { tarCommand } from '../os.mjs';

const run = promisify(execFile);
export const monthOf = at => { const d = new Date(Number(at) || Date.now()); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; };
export const safeId = id => String(id || 'misc').replace(/[\\/]+/g, '__').replace(/[\x00-\x1f]/g, '').replace(/^\.+/, '_') || 'misc';
const MONTH = /^\d{4}-\d{2}$/;
const PASTED = /（贴了(?:一张图|一个 PDF|一个文件)：([^）\n]+)）/g;
const FILE_MAX = 50 * 1048576;
const hashOf = o => createHash('sha1').update(JSON.stringify(o)).digest('base64url').slice(0, 16);
// 一条里只留看得懂的：工具步骤最多 30 行、每行 300 字；去掉只在页面上用的字段
function slim(item) {
  const { k, at } = item;
  const out = { k, ...(at ? { at: Number(at) } : {}) };
  for (const key of ['text', 'pics', 'n', 'done', 'title', 'kind', 'plan']) if (item[key] !== undefined && item[key] !== '') out[key] = item[key];
  if (Array.isArray(item.list)) out.list = item.list.slice(-30).map(x => String(x).slice(0, 300));
  if (Array.isArray(item.questions)) out.questions = item.questions.map(q => ({ q: String(q.q || ''), options: (q.options || []).map(o => (typeof o === 'string' ? o : String(o.label || ''))) }));
  return out;
}

export const historyOf = chatDir => path.join(chatDir, '.catbox', 'history');
// homes：async () => [{ id, dir }]，各段对话的目录（列月份、封包、挪旧档案时用）；append 也可以带 home 直接告诉这段在哪
export function createArchive({ dir, homes = null }) {
  const seen = new Map(), chains = new Map(), placed = new Map(), chatDirs = new Map();
  const place = (id, chatDir) => {
    const to = historyOf(chatDir), k = safeId(id);
    chatDirs.set(k, path.resolve(chatDir));
    if (placed.get(k) === to) return;
    placed.set(k, to);
    for (const key of [...seen.keys()]) if (key.startsWith(`${k}/`)) seen.delete(key);
  };
  const learn = async () => { if (homes) for (const n of await homes().catch(() => []) || []) if (n?.id && n.dir && !n.missing) place(n.id, n.dir); };
  const projectDir = id => placed.get(safeId(id)) || path.join(dir, safeId(id));
  const monthDir = (id, m) => path.join(projectDir(id), m);
  const packFile = (id, m) => path.join(projectDir(id), `${m}.tar.gz`);
  const exists = f => stat(f).then(() => true, () => false);
  // 同一个月的文件按顺序写
  const serial = (key, fn) => { const next = (chains.get(key) || Promise.resolve()).catch(() => {}).then(fn); chains.set(key, next); return next; };
  async function seenOf(id, m) {
    const key = `${safeId(id)}/${m}`;
    if (seen.has(key)) return seen.get(key);
    const map = new Map();
    const file = path.join(monthDir(id, m), 'talk.jsonl');
    const text = await readFile(file, 'utf8').catch(() => '');
    const lines = text.split('\n').filter(Boolean), uniq = [...new Set(lines)];
    for (const line of uniq) { try { const o = JSON.parse(line); map.set(o.key, o.h); } catch { /* 坏行跳过 */ } }
    // 一模一样的行（以前同一时刻的几条互相顶掉时重复记的）去掉，别的照旧
    if (uniq.length < lines.length) { const tmp = `${file}.${process.pid}.tmp`; await writeFile(tmp, `${uniq.join('\n')}\n`); await renameRetry(tmp, file); }
    seen.set(key, map);
    return map;
  }
  // 贴的文件拷进那个月的 files/，回在档案里的相对路径；只拷上传目录或本对话目录内的文件，防任意路径外泄
  async function keepFiles(id, m, text) {
    const out = [];
    const own = chatDirs.get(safeId(id)) || '';
    const allowed = f => {
      const abs = path.resolve(f);
      if (own && (abs === own || abs.startsWith(own + path.sep))) return true;
      return /(?:^|[\\/])uploads[\\/]/.test(abs);
    };
    for (const [, file] of String(text || '').matchAll(PASTED)) {
      if (!allowed(file)) continue;
      const st = await stat(file).catch(() => null);
      if (!st?.isFile() || st.size > FILE_MAX) continue;
      const to = path.join(monthDir(id, m), 'files', path.basename(file));
      if (!(await exists(to))) { await mkdir(path.dirname(to), { recursive: true }); await copyFile(file, to).catch(() => {}); }
      out.push(`files/${path.basename(file)}`);
    }
    return out;
  }
  // 记一批条目（一段对话当前的全部条目也行，记过的跳过）；running：这一轮还在跑，最后一条还在变，先不记。回新记了几行
  async function append(id, items, { agent = '', native = '', running = false, home = '' } = {}) {
    if (home) place(id, home);
    const list = (Array.isArray(items) ? items : []).filter(x => x && typeof x.k === 'string');
    const ready = running ? list.slice(0, -1) : list;
    const byMonth = new Map(), dup = new Map();
    for (const it of ready) {
      const s = slim(it);
      // 同一时刻的几条（换 Agent 时带过来的旧记录常这样）按先后加序号，不然共用一个编号、互相顶掉，每次都当成变了再记一遍
      const base = `${s.k}|${s.at || hashOf(s)}`, nth = (dup.get(base) || 0) + 1;
      dup.set(base, nth);
      const key = nth > 1 ? `${base}#${nth}` : base;
      const m = monthOf(s.at);
      if (!byMonth.has(m)) byMonth.set(m, []);
      byMonth.get(m).push({ s, key, h: hashOf(s) });
    }
    let n = 0;
    for (const [m, rows] of byMonth) {
      n += await serial(`${safeId(id)}/${m}`, async () => {
        if (await exists(packFile(id, m))) return 0; // 封了的月份不再动
        const map = await seenOf(id, m);
        let lines = '';
        const wrote = [];
        for (const { s, key, h } of rows) {
          if (map.get(key) === h) continue;
          const files = s.k === 'me' ? await keepFiles(id, m, s.text) : [];
          lines += `${JSON.stringify({ key, h, seg: `${agent}:${native}`, agent, ...s, ...(files.length ? { files } : {}) })}\n`;
          wrote.push([key, h]);
        }
        if (!lines) return 0;
        await mkdir(monthDir(id, m), { recursive: true });
        await appendFile(path.join(monthDir(id, m), 'talk.jsonl'), lines);
        // 写成了才算记过：没写成的下次接着写
        for (const [key, h] of wrote) map.set(key, h);
        return lines.split('\n').length - 1;
      });
    }
    return n;
  }
  // 最近的 limit 条（since 之后、before 之前的，没封包的月份里找），对话页历史不够时往前补、往上滑接着取更早的；回对话条目（去掉档案自己的字段）
  async function recent(id, { since = 0, before = Infinity, limit = 200, home = '' } = {}) {
    if (home) place(id, home);
    const ms = (await readdir(projectDir(id)).catch(() => [])).filter(n => /^\d{4}-\d{2}$/.test(n)).sort().reverse();
    let out = [];
    for (const m of ms) {
      if (out.length >= limit || (since && m < monthOf(since))) break;
      if (Number.isFinite(before) && m > monthOf(before)) continue;
      const text = await readFile(path.join(monthDir(id, m), 'talk.jsonl'), 'utf8').catch(() => '');
      // 条目变了（提问答了、工具多了几步）是按同一个 key 再记一行：同一个 key 只要最后记的那版，不然重开后一条变好几条
      const byKey = new Map();
      for (const line of text.split('\n').filter(Boolean)) {
        try { const { key, h, seg, agent, files, ...it } = JSON.parse(line); if ((Number(it.at) || 0) > since && typeof it.k === 'string') byKey.set(key ?? line, it); } catch { /* 坏行跳过 */ }
      }
      // 按 key 取了最后一版再按 before 筛：同一条后来又记过（提问答了）也只算一条
      const rows = [...byKey.values()].filter(it => (Number(it.at) || 0) < before);
      rows.sort((a, b) => (a.at || 0) - (b.at || 0));
      out = [...rows, ...out];
    }
    return out.slice(-limit);
  }
  // 全部对话和月份：{ id(编号), month, dir?（还开着）, pack?（封好的包） }。对话自己目录里的，加上 <dir> 下留着的（对话没了的）
  async function months() {
    await learn();
    const bases = new Map(placed);
    for (const p of await readdir(dir, { withFileTypes: true }).catch(() => [])) if (p.isDirectory() && !bases.has(p.name)) bases.set(p.name, path.join(dir, p.name));
    const out = [];
    for (const [id, base] of bases) {
      for (const e of await readdir(base, { withFileTypes: true }).catch(() => [])) {
        if (e.isDirectory() && MONTH.test(e.name)) out.push({ id, month: e.name, dir: path.join(base, e.name) });
        else if (e.isFile() && /^\d{4}-\d{2}\.tar\.gz$/.test(e.name)) out.push({ id, month: e.name.slice(0, 7), pack: path.join(base, e.name) });
      }
    }
    return out.sort((a, b) => a.id.localeCompare(b.id) || a.month.localeCompare(b.month));
  }
  // 还在树上的对话：<dir>/<编号>/ 里的旧档案挪回 <对话目录>/.catbox/history/（那边已有同名的不动）。回挪了几份
  async function settle() {
    await learn();
    let n = 0;
    for (const [id, to] of placed) {
      const from = path.join(dir, id);
      const list = await readdir(from).catch(() => null);
      if (!list) continue;
      await mkdir(to, { recursive: true });
      for (const name of list) {
        const a = path.join(from, name), b = path.join(to, name);
        await serial(`${id}/${name.slice(0, 7)}`, async () => {
          if (!(await exists(b))) { try { await rename(a, b); } catch { await cp(a, b, { recursive: true }); await rm(a, { recursive: true, force: true }); } n++; return; }
          // 两边都有同一个月（挪的时候旧的对话服务还在往老地方记）：行接到后面（读的时候同一条取最后一行），贴的文件补上
          if (!MONTH.test(name)) return;
          const extra = await readFile(path.join(a, 'talk.jsonl'), 'utf8').catch(() => '');
          if (extra) await appendFile(path.join(b, 'talk.jsonl'), extra);
          await cp(path.join(a, 'files'), path.join(b, 'files'), { recursive: true, force: false, errorOnExist: false }).catch(() => {});
          await rm(a, { recursive: true, force: true });
          seen.delete(`${id}/${name}`);
          n++;
        });
      }
      await rmdir(from).catch(() => {});
    }
    return n;
  }
  // 打一个月的包（到 to；不传就是档案里的 <月>.tar.gz）
  // 包里带一份 MANIFEST.json：哪个项目、哪个月、几条、有哪些文件，解开就看得懂
  async function writeManifest(projectName, m, name = '') {
    const at = monthDir(projectName, m);
    const text = await readFile(path.join(at, 'talk.jsonl'), 'utf8').catch(() => '');
    const files = [];
    for (const f of await readdir(path.join(at, 'files')).catch(() => [])) {
      const st = await stat(path.join(at, 'files', f)).catch(() => null);
      if (st?.isFile()) files.push({ path: `files/${f}`, size: st.size });
    }
    const manifest = {
      kind: 'archive',
      what: '对话档案：CatBox 平台自己记的对话，一行一条（talk.jsonl），贴的图和文件在 files/',
      project: projectName, ...(name ? { name } : {}), month: m, packedAt: new Date().toISOString(),
      lines: text.split('\n').filter(Boolean).length,
      files: [{ path: 'talk.jsonl', size: Buffer.byteLength(text) }, ...files],
      restore: `解开放回这段对话目录的 .catbox/history/（会得到 ${m}/ 目录）；对话已经没了的放回 ~/CatBox/chats/.catbox/archive/${projectName}/`,
    };
    await writeFile(path.join(at, 'MANIFEST.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  }
  async function tarMonth(projectName, m, to, { name = '' } = {}) {
    await writeManifest(projectName, m, name).catch(() => {});
    await run(tarCommand(), ['-czf', to, '-C', projectDir(projectName), m]);
    await run(tarCommand(), ['-tzf', to]);
    return to;
  }
  // 过完的月份封包、删掉散的目录（now 之前的月份）。回封了几个
  async function pack(now = Date.now()) {
    const cur = monthOf(now);
    let n = 0;
    for (const x of await months()) {
      if (!x.dir || x.month >= cur) continue;
      const to = path.join(path.dirname(x.dir), `${x.month}.tar.gz`);
      await serial(`${x.id}/${x.month}`, async () => {
        if (await exists(to)) return;
        await writeManifest(x.id, x.month).catch(() => {});
        await run(tarCommand(), ['-czf', to, '-C', path.dirname(x.dir), x.month]);
        await run(tarCommand(), ['-tzf', to]);
        await rm(x.dir, { recursive: true, force: true });
        seen.delete(`${x.id}/${x.month}`);
        n++;
      });
    }
    return n;
  }
  return { dir, append, recent, months, pack, settle, tarMonth, monthOf };
}
