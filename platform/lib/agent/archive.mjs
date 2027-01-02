// 对话档案：平台自己记的对话（统一格式，跟用哪家 Agent 无关），跟着对话走，记在对话自己的目录里，按月分块：
//   <对话目录>/.catbox/history/<YYYY-MM>/talk.jsonl   一行一条：{ seg, agent, k, at, text|list|questions…, files? }
//   <对话目录>/.catbox/history/<YYYY-MM>/files/       那个月对话里贴的图和文件
// 不知道对话目录的（对话已经没了）留在 <dir>/<编号>/ 下。
// 同一条（k + at，同一时刻有几条的按先后加 #2、#3）内容没变不重写；变了（比如提问后来答了）再记一行，读的时候同一条取最后一行。
// 随对话目录进每小时快照（Drive 上留着），只追加、不改旧行。
import { renameRetry } from './jsonfile.mjs';
import { createHash } from 'node:crypto';
import { appendFile, copyFile, lstat, mkdir, open, readdir, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { PASTED } from './upload-names.mjs';

export const monthOf = at => { const d = new Date(Number(at) || Date.now()); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; };
export const safeId = id => String(id || 'misc').replace(/[\\/]+/g, '__').replace(/[\x00-\x1f]/g, '').replace(/^\.+/, '_') || 'misc';
const FILE_MAX = 50 * 1048576;
// 与 core/files.mjs 的 SECRET / KEY_FILE 保持一致：归档对话内文件时排除 .local/ 及常见密钥、凭证、数据库文件
const SECRET_FILE = /(^|\/)(\.local|\.ssh|\.gnupg)(\/|$)|(^|\/)\.env(\.|$)|(^|\/)id_(?:rsa|ed25519|ecdsa|dsa|xmss)$|\.(keystore|jks|pem|key|p12|pass|(sqlite3?|db)(-wal|-shm|-journal)?)$|(^|\/)(?:.*(?:secret|credential|oauth).*|(?:.*-)?tokens?\.json|(?:key|keys|cookies|auth|devices|bili-live-open|youtube-client|client_secret[^/]*)\.json|(?:tablet|phone)-key)$/i;
const hashOf = o => createHash('sha1').update(JSON.stringify(o)).digest('base64url').slice(0, 16);
// 一条里只留看得懂的：工具步骤最多 30 行、每行 300 字；去掉只在页面上用的字段
function slim(item) {
  const { k, at } = item;
  const out = { k, ...(at ? { at: Number(at) } : {}) };
  for (const key of ['text', 'pics', 'n', 'done', 'title', 'kind', 'plan', 'page', 'broke', 'unsent', 'names']) if (item[key] !== undefined && item[key] !== '') out[key] = item[key];
  if (Array.isArray(item.list)) out.list = item.list.slice(-30).map(x => String(x).slice(0, 300));
  if (Array.isArray(item.questions)) out.questions = item.questions.map(q => ({ q: String(q.q || ''), options: (q.options || []).map(o => (typeof o === 'string' ? o : String(o.label || ''))) }));
  return out;
}

const foldText = s => String(s || '').normalize('NFKC').toLowerCase();
export const historyOf = chatDir => path.join(chatDir, '.catbox', 'history');
// append、recent 带 home 告诉这段对话的目录在哪
export function createArchive({ dir, uploadsDir = '' }) {
  const seen = new Map(), chains = new Map(), placed = new Map(), chatDirs = new Map();
  const uploadsRoot = uploadsDir ? path.resolve(uploadsDir) : '';
  const inside = (root, target) => !!root && (target === root || target.startsWith(root + path.sep));
  const place = (id, chatDir) => {
    const to = historyOf(chatDir), k = safeId(id);
    chatDirs.set(k, path.resolve(chatDir));
    if (placed.get(k) === to) return;
    placed.set(k, to);
    for (const key of [...seen.keys()]) if (key.startsWith(`${k}/`)) seen.delete(key);
  };
  const projectDir = id => placed.get(safeId(id)) || path.join(dir, safeId(id));
  const monthDir = (id, m) => path.join(projectDir(id), m);
  const exists = f => stat(f).then(() => true, () => false);
  // 同一个月的文件按顺序写；写完若无后续排队则及时清掉，避免长跑进程 chains 无限累积
  const serial = (key, fn) => {
    const next = (chains.get(key) || Promise.resolve()).catch(() => {}).then(fn);
    const done = next.then(() => {}, () => {}).finally(() => { if (chains.get(key) === done) chains.delete(key); });
    chains.set(key, done);
    return next;
  };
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
  // 贴的文件拷进那个月的 files/，回在档案里的相对路径；只拷平台上传目录或本对话目录内的普通文件（拒绝符号链接与密钥文件），防任意路径外泄
  async function keepFiles(id, m, text) {
    const out = [];
    const own = chatDirs.get(safeId(id)) || '';
    const ownReal = own ? await realpath(own).catch(() => '') : '';
    const upReal = uploadsRoot ? await realpath(uploadsRoot).catch(() => '') : '';
    if (!ownReal && !upReal) return out;
    for (const [, file] of String(text || '').matchAll(PASTED)) {
      const abs = path.resolve(file);
      const lst = await lstat(abs).catch(() => null);
      if (!lst || lst.isSymbolicLink() || !lst.isFile() || lst.size > FILE_MAX) continue;
      const real = await realpath(abs).catch(() => '');
      if (!real) continue;
      const inOwn = inside(ownReal, real), inUp = inside(upReal, real);
      if (!inOwn && !inUp) continue;
      if (inOwn && !inUp) {
        const rel = path.relative(ownReal, real).split(path.sep).join('/');
        if (SECRET_FILE.test(rel)) continue;
      }
      const to = path.join(monthDir(id, m), 'files', path.basename(real));
      if (!(await exists(to))) { await mkdir(path.dirname(to), { recursive: true }); await copyFile(real, to).catch(() => {}); }
      out.push(`files/${path.basename(real)}`);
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
        const file = path.join(monthDir(id, m), 'talk.jsonl');
        // 上次异常中断若留下不带换行的半截行，追加前先补一个 \n，避免第一条新消息粘在坏行尾部导致重载丢失
        let prefix = '';
        try {
          const st = await stat(file);
          if (st.size > 0) {
            const fh = await open(file, 'r');
            try {
              const b = Buffer.alloc(1);
              await fh.read(b, 0, 1, st.size - 1);
              if (b[0] !== 0x0a) prefix = '\n';
            } finally { await fh.close(); }
          }
        } catch { /* 文件还不存在 */ }
        await appendFile(file, prefix + lines);
        // 写成了才算记过：没写成的下次接着写
        for (const [key, h] of wrote) map.set(key, h);
        return lines.split('\n').length - 1;
      });
    }
    return n;
  }
  // 最近的 limit 条（since 之后、before 之前的，按月往前找），对话页历史不够时往前补、往上滑接着取更早的；回对话条目（去掉档案自己的字段）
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
  // 换到这家 Agent 新开的那一段（native）是不是一句都没说过：最后说话的是别家，档案里又没有记在这一段名下的话。拿不准的（没记是哪段、同一家的没编号）都不算
  async function unsaid(id, { agent = '', native = '', home = '' } = {}) {
    if (home) place(id, home);
    if (!agent || !native) return false;
    let last = null;
    for (const m of (await readdir(projectDir(id))).filter(n => /^\d{4}-\d{2}$/.test(n))) {
      const text = await readFile(path.join(monthDir(id, m), 'talk.jsonl'), 'utf8').catch(e => { if (e.code === 'ENOENT') return ''; throw e; });
      for (const line of text.split('\n').filter(Boolean)) {
        let it; try { it = JSON.parse(line); } catch { return false; }
        if (it.k !== 'me' && it.k !== 'ai') continue;
        if (!it.agent || !it.seg || it.seg === `${agent}:${native}` || it.seg === `${agent}:`) return false;
        if (!last || (Number(it.at) || 0) >= last.at) last = { at: Number(it.at) || 0, agent: it.agent };
      }
    }
    return !!last && last.agent !== agent;
  }
  // 搜说过的话（自己说的和 Agent 回的）：从最近的月份往前，对上 limit 句就停；回 { k, at, pre, hit, post }，hit 是对上的那几个字、前后各带一截
  async function search(id, q, { since = 0, limit = 5, home = '' } = {}) {
    if (home) place(id, home);
    const want = foldText(q).replace(/\s+/g, ' ').trim(), out = [];
    if (!want) return out;
    // 先整月粗筛：存的是 JSON，句子里的换行、连着的空格跟搜的写法不一样，只拿最长的那一截比
    const raw = JSON.stringify(want.split(' ').reduce((a, b) => (b.length > a.length ? b : a))).slice(1, -1);
    const ms = (await readdir(projectDir(id)).catch(() => [])).filter(n => /^\d{4}-\d{2}$/.test(n)).sort().reverse();
    for (const m of ms) {
      if (out.length >= limit || (since && m < monthOf(since))) break;
      const text = await readFile(path.join(monthDir(id, m), 'talk.jsonl'), 'utf8').catch(() => '');
      if (!foldText(text).includes(raw)) continue;
      const byKey = new Map();
      for (const line of text.split('\n')) { try { const it = JSON.parse(line); if ((it.k === 'me' || it.k === 'ai') && (Number(it.at) || 0) > since) byKey.set(it.key ?? line, it); } catch { /* 空行、坏行 */ } }
      for (const it of [...byKey.values()].sort((a, b) => (b.at || 0) - (a.at || 0))) {
        const said = String(it.text || '').replace(/\s+/g, ' '), folded = foldText(said), at = folded.indexOf(want);
        if (at < 0) continue;
        // 折过以后长度变了（全角、合字）就对不准位置：只给开头一截，不标
        const same = folded.length === said.length, from = Math.max(0, at - 18);
        out.push({ k: it.k, at: Number(it.at) || 0, ...(same ? { pre: `${from ? '…' : ''}${said.slice(from, at)}`, hit: said.slice(at, at + want.length), post: said.slice(at + want.length, at + want.length + 70) } : { pre: said.slice(0, 90), hit: '', post: '' }) });
        if (out.length >= limit) break;
      }
    }
    return out;
  }
  return { append, recent, search, unsaid, monthOf };
}
