// Token Meter：统计每段对话（Claude / Codex / Antigravity / CodeBuddy / Goose 本地模型）及整棵项目树的 Token 用量，持久化进 SQLite（runtime/catbox.sqlite3）。
// 零额外 API 请求、零子进程：直接按 (mtime, size, byte_offset) 增量追读各家 CLI 落盘的全部历史与当前本地日志，按真实时间戳拆入每日/每周/每月统计。
// 历史数据永久留在库里（即使日后清理各家 CLI 原始日志也不会清零），并随统一备份打包进 Google Drive。
import { renameRetrySync } from '../lib/agent/jsonfile.mjs';
import { inTest, IS_WIN } from '../lib/os.mjs';
import { existsSync, mkdirSync } from 'node:fs';
import { mkdir, open, readdir, rm, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { DatabaseSync, backup } from 'node:sqlite';
import { claudeDir, codexDir } from '../lib/agent/dirs.mjs';
import { isUid } from './uid-book.mjs';

const ID_RE = /^[\w-]{6,120}$/;
const CODEX_UUID_RE = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i;
const SCHEMA_VER = 4;
const CHUNK_BYTES = 256 * 1024, BUSY_MS = 10;   // 一块读多少；连着算多久就让一下别的请求（头一次装好要把电脑上攒的日志全扫一遍）
const emptyStats = () => ({ input: 0, cacheRead: 0, cacheWrite: 0, output: 0, total: 0, net: 0, turns: 0 });
const addInto = (dst, src) => {
  dst.input += Number(src.input || 0);
  dst.cacheRead += Number(src.cacheRead || 0);
  dst.cacheWrite += Number(src.cacheWrite || 0);
  dst.output += Number(src.output || 0);
  dst.total += Number(src.total || 0);
  dst.net = dst.input + dst.output;
  dst.turns += Number(src.turns || 0);
  return dst;
};
const localDay = (at = Date.now()) => {
  const ms = typeof at === 'string' ? Date.parse(at) : Number(at);
  const d = new Date(Number.isFinite(ms) && ms > 0 ? ms : Date.now());
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const claudeSlug = p => path.resolve(String(p || '')).replace(/[^a-zA-Z0-9-]/g, '-').toLowerCase();
const codebuddySlug = p => path.resolve(String(p || '')).replace(/^[\\/]+/, '').replace(/[\\/:]+/g, '-').toLowerCase();

const breathe = () => new Promise(r => setImmediate(r));
// 按块从指定字节偏移读到最后一个完整换行符，大文件也不占峰值内存
async function forEachDeltaLine(file, offset, size, onLine) {
  if (size <= offset) return offset;
  const fh = await open(file, 'r');
  let pos = offset, since = performance.now();
  let carry = [], held = 0;   // 还没见到换行的几截：攒着，见到了才拼，一行很长也不反复拷
  try {
    while (pos < size) {
      const toRead = Math.min(CHUNK_BYTES, size - pos);
      const buf = Buffer.allocUnsafe(toRead);
      const { bytesRead } = await fh.read(buf, 0, toRead, pos);
      if (!bytesRead) break;
      pos += bytesRead;
      since = performance.now();
      const got = buf.subarray(0, bytesRead), lastNl = got.lastIndexOf(0x0a);
      if (lastNl < 0) { carry.push(got); held += got.length; continue; }
      const text = Buffer.concat([...carry, got.subarray(0, lastNl)]).toString('utf8');
      for (const line of text.split('\n')) {
        if (!line) continue;
        onLine(line);
        if (performance.now() - since >= BUSY_MS) { await breathe(); since = performance.now(); }
      }
      const rest = Buffer.from(got.subarray(lastNl + 1));
      carry = rest.length ? [rest] : []; held = rest.length;
    }
    return pos - held;
  } finally {
    await fh.close();
  }
}

async function readFirstLine(file) {
  const fh = await open(file, 'r').catch(() => null);
  if (!fh) return '';
  try {
    const buf = Buffer.allocUnsafe(4096);
    const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
    if (!bytesRead) return '';
    const slice = buf.subarray(0, bytesRead);
    const nl = slice.indexOf(0x0a);
    return (nl >= 0 ? slice.subarray(0, nl) : slice).toString('utf8');
  } finally {
    await fh.close();
  }
}

async function findCodexFile(root, native, depth = 4) {
  if (depth < 0 || !existsSync(root)) return '';
  const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
  entries.sort((a, b) => b.name.localeCompare(a.name));
  for (const e of entries) {
    const p = path.join(root, e.name);
    if (e.isFile() && e.name.endsWith('.jsonl') && e.name.includes(native)) return p;
    if (e.isDirectory() && depth > 0) {
      const hit = await findCodexFile(p, native, depth - 1);
      if (hit) return hit;
    }
  }
  return '';
}

async function findClaudeFile(root, native) {
  if (!existsSync(root)) return '';
  const dirs = await readdir(root, { withFileTypes: true }).catch(() => []);
  for (const d of dirs) {
    if (!d.isDirectory()) continue;
    const f = path.join(root, d.name, `${native}.jsonl`);
    if (await stat(f).then(s => s.isFile(), () => false)) return f;
  }
  return '';
}

async function readHeadLines(file, maxBytes = 16384, maxLines = 30) {
  const fh = await open(file, 'r').catch(() => null);
  if (!fh) return [];
  try {
    const buf = Buffer.allocUnsafe(maxBytes);
    const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
    if (!bytesRead) return [];
    const lines = buf.subarray(0, bytesRead).toString('utf8').split('\n');
    return lines.slice(0, maxLines).filter(Boolean);
  } finally {
    await fh.close();
  }
}

function parseCodebuddyUsage(d) {
  const pd = d?.providerData;
  const u = pd?.usage;
  const ru = pd?.rawUsage;
  if ((!u || typeof u !== 'object') && (!ru || typeof ru !== 'object')) return null;
  const rawInput = Number(u?.inputTokens ?? ru?.prompt_tokens ?? 0);
  const output = Number(u?.outputTokens ?? ru?.completion_tokens ?? 0);
  const detailCached = Array.isArray(u?.inputTokensDetails)
    ? u.inputTokensDetails.reduce((s, x) => s + Number(x?.cached_tokens || 0), 0)
    : 0;
  const cacheRead = Math.max(
    Number(ru?.prompt_cache_hit_tokens || 0),
    Number(ru?.cache_read_input_tokens || 0),
    Number(ru?.cached_tokens || 0),
    Number(ru?.prompt_tokens_details?.cached_tokens || 0),
    detailCached,
  );
  const cacheWrite = Math.max(
    Number(ru?.cache_creation_input_tokens || 0),
    Number(ru?.prompt_cache_write_tokens || 0),
  );
  const reportedTotal = Number(u?.totalTokens ?? ru?.total_tokens ?? 0);
  const miss = Number(ru?.prompt_cache_miss_tokens || 0);
  const inputIncludesCache = (miss > 0 && rawInput >= cacheRead && rawInput - cacheRead === miss)
    || (reportedTotal > 0 && reportedTotal <= rawInput + output);
  const input = inputIncludesCache ? Math.max(0, rawInput - cacheRead - cacheWrite) : Math.max(0, rawInput);
  const total = Math.max(reportedTotal, input + cacheRead + cacheWrite + output);
  if (total <= 0) return null;
  return { input, cacheRead, cacheWrite, output, total };
}

async function findAgyFile(root, native) {
  const f = path.join(root, native, '.system_generated', 'logs', 'transcript.jsonl');
  return (await stat(f).then(s => s.isFile(), () => false)) ? f : '';
}

async function walkJsonl(root, maxDepth, skipSymlinks, out, depth = 0) {
  if (depth > maxDepth || !existsSync(root)) return;
  const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
  for (const e of entries) {
    if (skipSymlinks && e.isSymbolicLink()) continue;
    const p = path.join(root, e.name);
    if (e.isDirectory()) {
      if (depth < maxDepth) await walkJsonl(p, maxDepth, skipSymlinks, out, depth + 1);
    } else if (e.isFile() && e.name.endsWith('.jsonl')) {
      out.push(p);
    }
  }
}

const defaultGooseDb = () => {
  if (inTest()) return '';
  const candidates = [];
  if (process.env.XDG_DATA_HOME) candidates.push(path.join(process.env.XDG_DATA_HOME, 'goose', 'sessions', 'sessions.db'));
  candidates.push(path.join(homedir(), '.local', 'share', 'goose', 'sessions', 'sessions.db'));
  if (IS_WIN) {
    if (process.env.APPDATA) candidates.push(path.join(process.env.APPDATA, 'Block', 'goose', 'data', 'sessions', 'sessions.db'));
    if (process.env.LOCALAPPDATA) candidates.push(path.join(process.env.LOCALAPPDATA, 'Block', 'goose', 'data', 'sessions', 'sessions.db'));
  }
  return candidates.find(p => existsSync(p)) || candidates[0];
};

const parseSqliteTime = v => {
  if (typeof v === 'number') return Number.isFinite(v) ? (v > 1e12 ? v : v * 1000) : 0;
  const s = String(v || '').trim();
  if (!s) return 0;
  const iso = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(s) ? `${s.replace(' ', 'T')}Z` : s;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
};

async function findCodexStateDb(codexRoot) {
  if (!codexRoot) return '';
  const baseDir = path.dirname(codexRoot);
  if (!existsSync(baseDir)) return '';
  const entries = await readdir(baseDir, { withFileTypes: true }).catch(() => []);
  const hits = entries
    .filter(e => e.isFile() && /^state_\d+\.sqlite$/.test(e.name))
    .sort((a, b) => Number(b.name.match(/\d+/)[0]) - Number(a.name.match(/\d+/)[0]));
  return hits.length ? path.join(baseDir, hits[0].name) : '';
}

export function createTokens({
  home,
  tree,
  talks,
  dbFile = path.join(home, 'catbox.sqlite3'),
  claudeRoot = inTest() ? '' : path.join(claudeDir(), 'projects'),
  codexRoot = inTest() ? '' : path.join(codexDir(), 'sessions'),
  agyRoot = inTest() ? '' : path.join(homedir(), '.gemini', 'antigravity-cli', 'brain'),
  codebuddyRoot = inTest() ? '' : path.join(homedir(), '.codebuddy', 'projects'),
  gooseDb = defaultGooseDb(),
  refreshMs = 8000,
  now = Date.now,
  onCorrupt = null,
  archivedUids = async () => new Map(),   // 归档里的 编号 → uid：老的按编号记的那几段也认得出
} = {}) {
  let db = null;
  let lastScan = 0;
  let scanning = null;
  let cachedSummary = null;

  let closed = false;
  function openDb() {
    if (db) return db;
    // 关了就不再打开：后台还在跑的那次扫描别把库又开起来（Windows 上开着的库文件删不掉、挪不动）
    if (closed) throw new Error('用量库已关');
    // 库所在的目录没有就建（新装、或运行目录被清过）
    mkdirSync(path.dirname(dbFile), { recursive: true });
    // journal_size_limit：日志写回库后把 -wal 截到 4MB 以内（不设的话会一直停在最大那次的大小，全量回填后能有几十 MB）
    const prep = () => { db = new DatabaseSync(dbFile); db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000; PRAGMA journal_size_limit = 4194304;'); db.prepare('SELECT count(*) FROM sqlite_master').get();
      // 只有数据页坏了时目录照样读得出，以后每次扫描都报错：打开时查一遍，走同一条挪走重建
      if (db.prepare('PRAGMA quick_check(1)').get()?.quick_check !== 'ok') throw new Error('database disk image is malformed'); };
    try { prep(); } catch (e) {
      // 任何初始化失败都必须关掉半开的句柄，避免下次 openDb() 复用坏对象
      try { db?.close(); } catch { /* 本来就没开成 */ }
      db = null;
      // 库坏了（断电、磁盘出错、被别的东西写花了）：挪到一边留着（能从备份找回更早的），建个新的，各家日志还在的会重新数回来
      if (!/not a database|malformed|corrupt/i.test(e.message)) throw e;
      const moved = `${dbFile}.bad-${new Date(now()).toISOString().replace(/[:.]/g, '-')}`;
      renameRetrySync(dbFile, moved);
      for (const x of ['-wal', '-shm']) { try { renameRetrySync(dbFile + x, moved + x); } catch { /* 没有就算了 */ } }
      try { onCorrupt?.({ file: dbFile, moved, why: e.message }); } catch { /* 报不出去也照样重建 */ }
      prep();
    }
    try { db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); } catch { /* 有人在读就下次再收 */ }
    const ver = Number(db.prepare('PRAGMA user_version').get()?.user_version || 0);
    if (ver < SCHEMA_VER) {
      // 升级到全盘历史回溯 schema：重建表并由随后的 scan 自动全量回填
      db.exec(`
        DROP TABLE IF EXISTS token_sources;
        DROP TABLE IF EXISTS token_claude_msgs;
        DROP TABLE IF EXISTS token_daily;
        PRAGMA user_version = ${SCHEMA_VER};
      `);
    }
    db.exec(`
      CREATE TABLE IF NOT EXISTS token_sources (
        source_key TEXT PRIMARY KEY,
        talk_id TEXT NOT NULL,
        agent TEXT NOT NULL,
        native_id TEXT NOT NULL,
        file_path TEXT NOT NULL DEFAULT '',
        byte_offset INTEGER NOT NULL DEFAULT 0,
        mtime_ms REAL NOT NULL DEFAULT 0,
        file_size INTEGER NOT NULL DEFAULT 0,
        input_tokens INTEGER NOT NULL DEFAULT 0,
        cache_read_tokens INTEGER NOT NULL DEFAULT 0,
        cache_write_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0,
        total_tokens INTEGER NOT NULL DEFAULT 0,
        turns INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS idx_token_sources_talk ON token_sources(talk_id);
      CREATE TABLE IF NOT EXISTS token_claude_msgs (
        msg_id TEXT PRIMARY KEY,
        source_key TEXT NOT NULL,
        talk_id TEXT NOT NULL,
        day TEXT NOT NULL,
        input_tokens INTEGER NOT NULL DEFAULT 0,
        cache_read_tokens INTEGER NOT NULL DEFAULT 0,
        cache_write_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS idx_token_claude_source ON token_claude_msgs(source_key);
      CREATE INDEX IF NOT EXISTS idx_token_claude_talk_day ON token_claude_msgs(talk_id, day);
      CREATE TABLE IF NOT EXISTS token_daily (
        day TEXT NOT NULL,
        talk_id TEXT NOT NULL,
        agent TEXT NOT NULL,
        input_tokens INTEGER NOT NULL DEFAULT 0,
        cache_read_tokens INTEGER NOT NULL DEFAULT 0,
        cache_write_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0,
        total_tokens INTEGER NOT NULL DEFAULT 0,
        turns INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (day, talk_id, agent)
      );
      CREATE TABLE IF NOT EXISTS token_talks (uid TEXT PRIMARY KEY, id TEXT NOT NULL, name TEXT NOT NULL DEFAULT '');
      CREATE INDEX IF NOT EXISTS idx_token_daily_talk ON token_daily(talk_id, day);
    `);
    return db;
  }

  function addDailyDelta(conn, dayStr, talkId, agent, delta, ts) {
    if (delta.total <= 0 && delta.turns <= 0) return;
    conn.prepare(`
      INSERT INTO token_daily (day, talk_id, agent, input_tokens, cache_read_tokens, cache_write_tokens, output_tokens, total_tokens, turns, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(day, talk_id, agent) DO UPDATE SET
        input_tokens = input_tokens + excluded.input_tokens,
        cache_read_tokens = cache_read_tokens + excluded.cache_read_tokens,
        cache_write_tokens = cache_write_tokens + excluded.cache_write_tokens,
        output_tokens = output_tokens + excluded.output_tokens,
        total_tokens = total_tokens + excluded.total_tokens,
        turns = turns + excluded.turns,
        updated_at = excluded.updated_at
    `).run(dayStr, talkId, agent, Math.max(0, delta.input), Math.max(0, delta.cacheRead), Math.max(0, delta.cacheWrite), Math.max(0, delta.output), Math.max(0, delta.total), Math.max(0, delta.turns), ts);
  }

  function rebuildClaudeDaily(conn, talkId, ts) {
    conn.prepare('DELETE FROM token_daily WHERE talk_id = ? AND agent = ?').run(talkId, 'claude');
    const byDay = conn.prepare(`
      SELECT day,
        SUM(input_tokens) AS inp,
        SUM(cache_read_tokens) AS cr,
        SUM(cache_write_tokens) AS cw,
        SUM(output_tokens) AS out,
        COUNT(*) AS turns
      FROM token_claude_msgs WHERE talk_id = ?
      GROUP BY day
    `).all(talkId);
    for (const b of byDay) {
      const inp = Number(b.inp || 0), cr = Number(b.cr || 0), cw = Number(b.cw || 0), out = Number(b.out || 0);
      addDailyDelta(conn, b.day, talkId, 'claude', { input: inp, cacheRead: cr, cacheWrite: cw, output: out, total: inp + cr + cw + out, turns: Number(b.turns || 0) }, ts);
    }
  }

  async function scanOne(conn, talkId, agent, native, fileHint, existingMap, touchedClaudeTalks) {
    const key = `${talkId}|${agent}|${native}`;
    let row = existingMap.get(key) || null;
    // 同一段会话换了归属（扫的时候还没记下是哪段对话的，先记进了「其他」）：把那一行改到现在这段名下接着数，不当新的整份再数一遍。
    // 按天统计里以前那部分留在原处；Claude 按消息编号去重、整段重建，不走这里
    if (!row && agent !== 'claude') {
      const old = [...existingMap.values()].find(r => r.agent === agent && r.native_id === native);
      if (old) {
        conn.prepare('UPDATE token_sources SET source_key = ?, talk_id = ? WHERE source_key = ?').run(key, talkId, old.source_key);
        existingMap.delete(old.source_key);
        row = { ...old, source_key: key, talk_id: talkId };
        existingMap.set(key, row);
      }
    }
    let file = fileHint || '';
    if (!file) {
      if (row?.file_path && await stat(row.file_path).then(s => s.isFile(), () => false)) file = row.file_path;
      else if (agent === 'claude') file = await findClaudeFile(claudeRoot, native);
      else if (agent === 'codex') file = await findCodexFile(codexRoot, native);
      else if (agent === 'antigravity') file = await findAgyFile(agyRoot, native);
      else if (agent === 'codebuddy') file = await findClaudeFile(codebuddyRoot, native);
    }
    if (!file) return false;
    const st = await stat(file).catch(() => null);
    if (!st?.isFile()) return false;
    if (row && row.file_path === file && row.file_size === st.size && Math.abs(row.mtime_ms - st.mtimeMs) < 1) return false;

    const reset = !row || row.file_path !== file || st.size < row.byte_offset;
    const startOffset = reset ? 0 : row.byte_offset;

    const prev = row ? {
      input: row.input_tokens,
      cacheRead: row.cache_read_tokens,
      cacheWrite: row.cache_write_tokens,
      output: row.output_tokens,
      total: row.total_tokens,
      turns: row.turns,
    } : emptyStats();

    let next = reset ? emptyStats() : { ...prev };
    // 同一段会话的日志换了地方（被挪走、归档）或被截短重写，要从头再读：前面已经记过的那几轮照样算进这段的累计，
    // 但不再记进按天统计（token_daily 只会加不会减，再记一遍就重复了）。Claude 按消息编号去重、整段重建，不走这里。
    let replay = reset && row ? Number(row.turns || 0) : 0;
    const fresh = () => (replay > 0 ? (replay--, false) : true);
    const ts = now();
    let nextOffset = startOffset;

    if (agent === 'claude') {
      const msgs = new Map();
      nextOffset = await forEachDeltaLine(file, startOffset, st.size, line => {
        if (!line.includes('"usage"')) return;
        let d; try { d = JSON.parse(line); } catch { return; }
        const m = d?.message;
        const u = m?.usage || d?.usage;
        if (!u || typeof u !== 'object') return;
        const mid = String(m?.id || d?.requestId || d?.uuid || '');
        if (!mid) return;
        const dayStr = localDay(d.timestamp || st.mtimeMs || ts);
        const inp = Number(u.input_tokens || 0);
        const cr = Number(u.cache_read_input_tokens || 0);
        const cw = Number(u.cache_creation_input_tokens || 0);
        const out = Number(u.output_tokens || 0);
        const cur = msgs.get(mid);
        if (!cur) msgs.set(mid, { day: dayStr, inp, cr, cw, out });
        else {
          if (inp > cur.inp) cur.inp = inp;
          if (cr > cur.cr) cur.cr = cr;
          if (cw > cur.cw) cur.cw = cw;
          if (out > cur.out) cur.out = out;
        }
      });

      if (reset) conn.prepare('DELETE FROM token_claude_msgs WHERE source_key = ?').run(key);
      if (msgs.size) {
        const upMsg = conn.prepare(`
          INSERT INTO token_claude_msgs (msg_id, source_key, talk_id, day, input_tokens, cache_read_tokens, cache_write_tokens, output_tokens)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(msg_id) DO UPDATE SET
            input_tokens = MAX(input_tokens, excluded.input_tokens),
            cache_read_tokens = MAX(cache_read_tokens, excluded.cache_read_tokens),
            cache_write_tokens = MAX(cache_write_tokens, excluded.cache_write_tokens),
            output_tokens = MAX(output_tokens, excluded.output_tokens)
        `);
        let since = performance.now();
        for (const [mid, v] of msgs) {
          upMsg.run(mid, key, talkId, v.day, v.inp, v.cr, v.cw, v.out);
          if (performance.now() - since >= BUSY_MS) { await breathe(); since = performance.now(); }
        }
      }
      if (msgs.size || reset) {
        const agg = conn.prepare(`
          SELECT
            COALESCE(SUM(input_tokens), 0) AS input_tokens,
            COALESCE(SUM(cache_read_tokens), 0) AS cache_read_tokens,
            COALESCE(SUM(cache_write_tokens), 0) AS cache_write_tokens,
            COALESCE(SUM(output_tokens), 0) AS output_tokens,
            COUNT(*) AS turns
          FROM token_claude_msgs WHERE source_key = ?
        `).get(key);
        next = {
          input: Number(agg.input_tokens || 0),
          cacheRead: Number(agg.cache_read_tokens || 0),
          cacheWrite: Number(agg.cache_write_tokens || 0),
          output: Number(agg.output_tokens || 0),
          turns: Number(agg.turns || 0),
        };
        next.total = next.input + next.cacheRead + next.cacheWrite + next.output;
        next.net = next.input + next.output;
        touchedClaudeTalks.add(talkId);
      }
    } else if (agent === 'codex') {
      const dayBuckets = new Map();
      nextOffset = await forEachDeltaLine(file, startOffset, st.size, line => {
        if (!line.includes('total_token_usage')) return;
        let d; try { d = JSON.parse(line); } catch { return; }
        const u = d?.payload?.info?.total_token_usage;
        if (!u || typeof u !== 'object') return;
        const cacheRead = Number(u.cached_input_tokens || 0);
        const cacheWrite = Number(u.cache_write_input_tokens || 0);
        const rawInput = Number(u.input_tokens || 0);
        const input = Math.max(0, rawInput - cacheRead - cacheWrite);
        const output = Number(u.output_tokens || 0);
        const total = Math.max(Number(u.total_tokens || 0), input + cacheRead + cacheWrite + output);
        const delta = {
          input: Math.max(0, input - next.input),
          cacheRead: Math.max(0, cacheRead - next.cacheRead),
          cacheWrite: Math.max(0, cacheWrite - next.cacheWrite),
          output: Math.max(0, output - next.output),
          total: Math.max(0, total - next.total),
          turns: 1,
        };
        next = {
          input: Math.max(next.input, input),
          cacheRead: Math.max(next.cacheRead, cacheRead),
          cacheWrite: Math.max(next.cacheWrite, cacheWrite),
          output: Math.max(next.output, output),
          total: Math.max(next.total, total),
          turns: next.turns + 1,
        };
        next.net = next.input + next.output;
        if (!fresh()) return;
        const dayStr = localDay(d.timestamp || st.mtimeMs || ts);
        let b = dayBuckets.get(dayStr);
        if (!b) { b = emptyStats(); dayBuckets.set(dayStr, b); }
        addInto(b, delta);
      });
      for (const [dayStr, b] of dayBuckets) addDailyDelta(conn, dayStr, talkId, 'codex', b, ts);
    } else if (agent === 'antigravity') {
      const dayBuckets = new Map();
      nextOffset = await forEachDeltaLine(file, startOffset, st.size, line => {
        if (!line.includes('input_tokens') && !line.includes('output_tokens')) return;
        let d; try { d = JSON.parse(line); } catch { return; }
        const inp = Number(d?.input_tokens || 0);
        const cr = Number(d?.cache_read_tokens || 0);
        const cw = Number(d?.cache_write_tokens || 0);
        const out = Number(d?.output_tokens || 0);
        if (inp <= 0 && cr <= 0 && cw <= 0 && out <= 0) return;
        const tot = inp + cr + cw + out;
        next.input += inp;
        next.cacheRead += cr;
        next.cacheWrite += cw;
        next.output += out;
        next.total += tot;
        next.net = next.input + next.output;
        next.turns += 1;
        if (!fresh()) return;
        const dayStr = localDay(d.created_at || st.mtimeMs || ts);
        let b = dayBuckets.get(dayStr);
        if (!b) { b = emptyStats(); dayBuckets.set(dayStr, b); }
        addInto(b, { input: inp, cacheRead: cr, cacheWrite: cw, output: out, total: tot, turns: 1 });
      });
      for (const [dayStr, b] of dayBuckets) addDailyDelta(conn, dayStr, talkId, 'antigravity', b, ts);
    } else if (agent === 'codebuddy') {
      const dayBuckets = new Map();
      nextOffset = await forEachDeltaLine(file, startOffset, st.size, line => {
        if (!line.includes('"usage"') && !line.includes('"rawUsage"')) return;
        let d; try { d = JSON.parse(line); } catch { return; }
        const parsed = parseCodebuddyUsage(d);
        if (!parsed) return;
        next.input += parsed.input;
        next.cacheRead += parsed.cacheRead;
        next.cacheWrite += parsed.cacheWrite;
        next.output += parsed.output;
        next.total += parsed.total;
        next.net = next.input + next.output;
        next.turns += 1;
        if (!fresh()) return;
        const dayStr = localDay(d.timestamp || st.mtimeMs || ts);
        let b = dayBuckets.get(dayStr);
        if (!b) { b = emptyStats(); dayBuckets.set(dayStr, b); }
        addInto(b, { ...parsed, turns: 1 });
      });
      for (const [dayStr, b] of dayBuckets) addDailyDelta(conn, dayStr, talkId, 'codebuddy', b, ts);
    }

    conn.prepare(`
      INSERT INTO token_sources (
        source_key, talk_id, agent, native_id, file_path, byte_offset, mtime_ms, file_size,
        input_tokens, cache_read_tokens, cache_write_tokens, output_tokens, total_tokens, turns, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(source_key) DO UPDATE SET
        file_path = excluded.file_path,
        byte_offset = excluded.byte_offset,
        mtime_ms = excluded.mtime_ms,
        file_size = excluded.file_size,
        input_tokens = excluded.input_tokens,
        cache_read_tokens = excluded.cache_read_tokens,
        cache_write_tokens = excluded.cache_write_tokens,
        output_tokens = excluded.output_tokens,
        total_tokens = excluded.total_tokens,
        turns = excluded.turns,
        updated_at = excluded.updated_at
    `).run(
      key, talkId, agent, native, file, nextOffset, st.mtimeMs, st.size,
      next.input, next.cacheRead, next.cacheWrite, next.output, next.total, next.turns, ts,
    );
    return true;
  }

  // 计算某天所在自然周的周一日期（YYYY-MM-DD）
  const weekOf = dayStr => {
    const [y, m, d] = String(dayStr || '').split('-').map(Number);
    if (!y || !m || !d) return dayStr;
    const dt = new Date(y, m - 1, d);
    const diff = (dt.getDay() + 6) % 7;
    dt.setDate(dt.getDate() - diff);
    return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
  };

  function queryPeriods(conn, scopeId = '') {
    const all = !scopeId || scopeId === 'catbox', idOf = nameNow(conn);
    const raw = conn.prepare(`
      SELECT day, talk_id, agent, input_tokens, cache_read_tokens, cache_write_tokens, output_tokens, total_tokens, turns
      FROM token_daily
      ORDER BY day DESC
    `).all().map(r => ({ ...r, talk_id: idOf(r.talk_id) })).filter(r => all || r.talk_id === scopeId || String(r.talk_id).startsWith(`${scopeId}.`));

    const groupBy = (keyFn, keyName, limit) => {
      const map = new Map();
      for (const r of raw) {
        const k = keyFn(r.day);
        let slot = map.get(k);
        if (!slot) { slot = { [keyName]: k, ...emptyStats(), byAgent: {}, byTalk: {} }; map.set(k, slot); }
        const part = {
          input: Number(r.input_tokens || 0),
          cacheRead: Number(r.cache_read_tokens || 0),
          cacheWrite: Number(r.cache_write_tokens || 0),
          output: Number(r.output_tokens || 0),
          total: Number(r.total_tokens || 0),
          turns: Number(r.turns || 0),
        };
        addInto(slot, part);
        addInto(slot.byAgent[r.agent] ||= emptyStats(), part);
        const bucketId = all ? String(r.talk_id || '').split('.')[0] : String(r.talk_id || '');
        addInto(slot.byTalk[bucketId] ||= emptyStats(), part);
      }
      return [...map.values()].sort((a, b) => String(b[keyName]).localeCompare(String(a[keyName]))).slice(0, limit);
    };

    return {
      daily: groupBy(d => d, 'day', 365),
      weekly: groupBy(weekOf, 'week', 104),
      monthly: groupBy(d => String(d || '').slice(0, 7), 'month', 60),
    };
  }

  // 库里的 talk_id 记的是对话的 uid（没有 uid 的还是编号，认不出是谁的是 _other）；token_talks 记着每个 uid 最近叫什么编号、什么名字，归档了的也说得出
  let live = new Map();
  const keyOf = n => n.uid || n.id;
  function nameNow(conn) {
    const past = new Map(conn.prepare('SELECT uid, id FROM token_talks').all().map(r => [r.uid, r.id]));
    return k => live.get(k) || past.get(k) || k;
  }
  // 照这会儿的清单记下名字；老的按编号记的换成 uid
  async function settleNames(conn, nodes) {
    live = new Map(nodes.filter(n => n.uid).map(n => [n.uid, n.id]));
    const put = conn.prepare('INSERT INTO token_talks (uid, id, name) VALUES (?, ?, ?) ON CONFLICT(uid) DO UPDATE SET id = excluded.id, name = excluded.name WHERE id <> excluded.id OR name <> excluded.name');
    for (const n of nodes) if (n.uid && !n.hidden) put.run(n.uid, n.id, String(n.name || ''));
    const old = conn.prepare("SELECT DISTINCT talk_id FROM token_sources UNION SELECT DISTINCT talk_id FROM token_daily").all().map(r => r.talk_id).filter(k => k && k !== '_other' && !isUid(k));
    if (!old.length) return;
    const now = new Map(nodes.filter(n => n.uid).map(n => [n.id, n.uid])), gone = old.some(k => !now.has(k)) ? await archivedUids().catch(() => new Map()) : new Map(), map = {};
    for (const k of old) { const uid = now.get(k) || gone.get(k); if (!uid) continue; map[k] = uid; if (!now.has(k)) put.run(uid, k, k.split('.').pop()); }
    moveRows(conn, map);
  }

  function buildMatchers(allNodes) {
    return allNodes
      .filter(n => n?.id && n?.dir)
      .map(n => ({
        id: keyOf(n),
        dirLower: path.resolve(n.dir).toLowerCase(),
        slug: claudeSlug(n.dir),
        cbSlug: codebuddySlug(n.dir),
      }))
      .sort((a, b) => b.dirLower.length - a.dirLower.length);
  }

  function matchByDir(dirStr, matchers) {
    if (!dirStr) return '_other';
    const norm = path.resolve(String(dirStr)).toLowerCase();
    for (const m of matchers) {
      if (norm === m.dirLower || norm.startsWith(`${m.dirLower}${path.sep}`)) return m.id;
    }
    return '_other';
  }

  function matchByClaudeFolder(folderName, matchers) {
    const low = String(folderName || '').toLowerCase();
    for (const m of matchers) {
      if (low === m.slug || low.startsWith(`${m.slug}-`)) return m.id;
    }
    return '_other';
  }

  function matchByCodebuddyFolder(folderName, matchers) {
    const low = String(folderName || '').toLowerCase();
    for (const m of matchers) {
      if (low === m.cbSlug || low.startsWith(`${m.cbSlug}-`)) return m.id;
    }
    return '_other';
  }

  async function scan(force = false) {
    if (scanning) return scanning;
    if (!force && now() - lastScan < refreshMs && cachedSummary) return cachedSummary;
    scanning = (async () => {
      await mkdir(path.dirname(dbFile), { recursive: true });
      const conn = openDb();
      const allNodes = (await tree?.nodes?.().catch(() => [])) || [];
      await settleNames(conn, allNodes);
      const matchers = buildMatchers(allNodes), uidOf = new Map(allNodes.map(n => [n.id, keyOf(n)]));

      const existingRows = conn.prepare('SELECT * FROM token_sources').all();
      const existingMap = new Map();
      const existingByPath = new Map();
      for (const r of existingRows) {
        existingMap.set(r.source_key, r);
        if (r.file_path) existingByPath.set(r.file_path, r);
      }

      const seenNative = new Set();
      const seenPaths = new Set();
      const gooseTalkByNative = new Map();
      const tasks = [];

      // 1. 先登记 talks.json 里明确归属项目的会话（优先级最高，并先解析路径防重复计数）
      const book = (await talks?.all?.().catch(() => ({}))) || {};
      for (const [id, t] of Object.entries(book)) {
        const talkId = uidOf.get(id) || id;
        for (const set of [t?.natives || {}, ...(t?.past || []).map(p => p?.natives || {})]) {
          for (const [agent, native] of Object.entries(set)) {
            if (!ID_RE.test(String(native || ''))) continue;
            if (agent === 'goose') {
              if (!gooseTalkByNative.has(native)) gooseTalkByNative.set(native, talkId);
              continue;
            }
            const nk = `${agent}|${native}`;
            if (seenNative.has(nk)) continue;
            seenNative.add(nk);
            const key = `${talkId}|${agent}|${native}`;
            const row = existingMap.get(key);
            let fileHint = '';
            if (row?.file_path && await stat(row.file_path).then(s => s.isFile(), () => false)) fileHint = row.file_path;
            else if (agent === 'claude') fileHint = await findClaudeFile(claudeRoot, native);
            else if (agent === 'codex') fileHint = await findCodexFile(codexRoot, native);
            else if (agent === 'antigravity') fileHint = await findAgyFile(agyRoot, native);
            else if (agent === 'codebuddy') fileHint = await findClaudeFile(codebuddyRoot, native);
            if (fileHint) seenPaths.add(path.resolve(fileHint));
            tasks.push({ talkId, agent, native, fileHint });
          }
        }
      }

      // 2. 全盘回溯 Claude 历史日志（跳过软链与已归属文件，包含 subagents）
      if (claudeRoot && existsSync(claudeRoot)) {
        const files = [];
        await walkJsonl(claudeRoot, 3, true, files);
        for (const f of files) {
          const rf = path.resolve(f);
          if (seenPaths.has(rf)) continue;
          const native = path.basename(f, '.jsonl');
          if (!ID_RE.test(native)) continue;
          const nk = `claude|${native}`;
          if (seenNative.has(nk)) continue;
          seenNative.add(nk);
          seenPaths.add(rf);
          const prev = existingByPath.get(f);
          let talkId = prev?.talk_id || '';
          if (!talkId) {
            const rel = path.relative(claudeRoot, f);
            const topDir = rel.split(path.sep)[0] || '';
            talkId = matchByClaudeFolder(topDir, matchers);
          }
          tasks.push({ talkId, agent: 'claude', native, fileHint: f });
        }
      }

      // 3. 全盘回溯 Codex 历史日志
      if (codexRoot && existsSync(codexRoot)) {
        const files = [];
        await walkJsonl(codexRoot, 4, false, files);
        for (const f of files) {
          const rf = path.resolve(f);
          if (seenPaths.has(rf)) continue;
          const base = path.basename(f, '.jsonl');
          const m = base.match(CODEX_UUID_RE);
          const native = m ? m[1] : base;
          if (!ID_RE.test(native)) continue;
          const nk = `codex|${native}`;
          if (seenNative.has(nk)) continue;
          seenNative.add(nk);
          seenPaths.add(rf);
          const prev = existingByPath.get(f);
          let talkId = prev?.talk_id || '';
          if (!talkId) {
            const line = await readFirstLine(f);
            let cwd = '';
            try { cwd = JSON.parse(line)?.payload?.cwd || ''; } catch {}
            talkId = matchByDir(cwd, matchers);
          }
          tasks.push({ talkId, agent: 'codex', native, fileHint: f });
        }
      }

      // 4. 全盘回溯 Antigravity 历史日志
      if (agyRoot && existsSync(agyRoot)) {
        const dirs = await readdir(agyRoot, { withFileTypes: true }).catch(() => []);
        for (const d of dirs) {
          if (!d.isDirectory() || !ID_RE.test(d.name)) continue;
          const nk = `antigravity|${d.name}`;
          if (seenNative.has(nk)) continue;
          const f = path.join(agyRoot, d.name, '.system_generated', 'logs', 'transcript.jsonl');
          if (!existsSync(f)) continue;
          const rf = path.resolve(f);
          if (seenPaths.has(rf)) continue;
          seenNative.add(nk);
          seenPaths.add(rf);
          const prev = existingByPath.get(f);
          tasks.push({ talkId: prev?.talk_id || '_other', agent: 'antigravity', native: d.name, fileHint: f });
        }
      }

      // 5. 全盘回溯 CodeBuddy 历史日志（跳过软链与已归属文件，包含 subagents）
      if (codebuddyRoot && existsSync(codebuddyRoot)) {
        const files = [];
        await walkJsonl(codebuddyRoot, 3, true, files);
        for (const f of files) {
          const rf = path.resolve(f);
          if (seenPaths.has(rf)) continue;
          const native = path.basename(f, '.jsonl');
          if (!ID_RE.test(native)) continue;
          const nk = `codebuddy|${native}`;
          if (seenNative.has(nk)) continue;
          seenNative.add(nk);
          seenPaths.add(rf);
          const prev = existingByPath.get(f);
          let talkId = prev?.talk_id || '';
          if (!talkId) {
            let cwd = '';
            const head = await readHeadLines(f);
            for (const line of head) {
              try {
                const j = JSON.parse(line);
                if (j?.cwd) { cwd = String(j.cwd); break; }
              } catch { /* 跳过非完整行 */ }
            }
            talkId = cwd ? matchByDir(cwd, matchers) : '_other';
            if (talkId === '_other') {
              const rel = path.relative(codebuddyRoot, f);
              const topDir = rel.split(path.sep)[0] || '';
              talkId = matchByCodebuddyFolder(topDir, matchers);
            }
          }
          tasks.push({ talkId, agent: 'codebuddy', native, fileHint: f });
        }
      }

      const touchedClaudeTalks = new Set();
      const codexStateRows = [];
      const stateDbPath = await findCodexStateDb(codexRoot);
      if (stateDbPath) {
        let cdb = null;
        try {
          cdb = new DatabaseSync(stateDbPath, { readOnly: true });
          const rows = cdb.prepare('SELECT id, cwd, created_at, updated_at, tokens_used FROM threads WHERE tokens_used > 0').all();
          for (const r of rows) {
            const native = String(r.id || '');
            if (!ID_RE.test(native)) continue;
            const nk = `codex|${native}`;
            if (seenNative.has(nk)) continue;
            seenNative.add(nk);
            const tok = Number(r.tokens_used || 0);
            if (tok <= 0) continue;
            const talkId = matchByDir(r.cwd, matchers);
            const key = `${talkId}|codex|${native}`;
            const prev = existingMap.get(key);
            const updatedMs = Number(r.updated_at || r.created_at || 0) * 1000;
            if (prev && prev.total_tokens === tok && Math.abs(prev.mtime_ms - updatedMs) < 1) continue;
            codexStateRows.push({ key, talkId, native, tok, prevTok: Number(prev?.total_tokens || 0), updatedMs, day: localDay(updatedMs || now()) });
          }
        } catch { /* Codex 正在写库或表结构不同时静默跳过 */ }
        finally { if (cdb) { try { cdb.close(); } catch { /* ignore */ } } }
      }

      // 6. 全盘回溯 Goose 本地模型会话库（只读增量同步）
      const gooseRows = [];
      if (gooseDb && existsSync(gooseDb)) {
        let gdb = null;
        try {
          gdb = new DatabaseSync(gooseDb, { readOnly: true });
          const turnMap = new Map();
          try {
            const trows = gdb.prepare("SELECT session_id, COUNT(*) AS n FROM messages WHERE role = 'assistant' GROUP BY session_id").all();
            for (const tr of trows) turnMap.set(String(tr.session_id || ''), Number(tr.n || 0));
          } catch { /* 旧版无 messages 表时退化为 1 */ }
          const rows = gdb.prepare(`
            SELECT id, working_dir, created_at, updated_at,
              COALESCE(accumulated_input_tokens, input_tokens, 0) AS inp,
              COALESCE(accumulated_output_tokens, output_tokens, 0) AS out,
              COALESCE(accumulated_cache_read_tokens, cache_read_tokens, 0) AS cr,
              COALESCE(accumulated_cache_write_tokens, cache_write_tokens, 0) AS cw,
              COALESCE(accumulated_total_tokens, total_tokens, 0) AS tot
            FROM sessions
            WHERE COALESCE(accumulated_total_tokens, total_tokens, 0) > 0
          `).all();
          for (const r of rows) {
            const native = String(r.id || '');
            if (!ID_RE.test(native)) continue;
            const nk = `goose|${native}`;
            if (seenNative.has(nk)) continue;
            seenNative.add(nk);
            const rawInput = Number(r.inp || 0);
            const output = Number(r.out || 0);
            const cacheRead = Number(r.cr || 0);
            const cacheWrite = Number(r.cw || 0);
            const reportedTotal = Number(r.tot || 0);
            const inputIncludesCache = reportedTotal > 0 && reportedTotal <= rawInput + output;
            const input = inputIncludesCache ? Math.max(0, rawInput - cacheRead - cacheWrite) : Math.max(0, rawInput);
            const total = Math.max(reportedTotal, input + cacheRead + cacheWrite + output);
            if (total <= 0) continue;
            const turns = Math.max(1, turnMap.get(native) || 0);
            const talkId = gooseTalkByNative.get(native) || matchByDir(r.working_dir, matchers);
            const key = `${talkId}|goose|${native}`;
            const prev = existingMap.get(key);
            const updatedMs = parseSqliteTime(r.updated_at) || parseSqliteTime(r.created_at) || now();
            if (prev && prev.total_tokens === total && prev.turns === turns && Math.abs(prev.mtime_ms - updatedMs) < 1) continue;
            gooseRows.push({
              key, talkId, native, updatedMs, day: localDay(updatedMs),
              input, cacheRead, cacheWrite, output, total, turns,
              prev: prev ? {
                input: Number(prev.input_tokens || 0),
                cacheRead: Number(prev.cache_read_tokens || 0),
                cacheWrite: Number(prev.cache_write_tokens || 0),
                output: Number(prev.output_tokens || 0),
                total: Number(prev.total_tokens || 0),
                turns: Number(prev.turns || 0),
              } : emptyStats(),
            });
          }
        } catch { /* Goose 正在写库或表结构不同时静默跳过 */ }
        finally { if (gdb) { try { gdb.close(); } catch { /* ignore */ } } }
      }

      conn.exec('BEGIN');
      try {
        for (const t of tasks) {
          await scanOne(conn, t.talkId, t.agent, t.native, t.fileHint, existingMap, touchedClaudeTalks).catch(() => {});
        }
        const ts = now();
        if (codexStateRows.length) {
          const upSrc = conn.prepare(`
            INSERT INTO token_sources (
              source_key, talk_id, agent, native_id, file_path, byte_offset, mtime_ms, file_size,
              input_tokens, cache_read_tokens, cache_write_tokens, output_tokens, total_tokens, turns, updated_at
            ) VALUES (?, ?, 'codex', ?, ?, 0, ?, 0, 0, 0, 0, 0, ?, 1, ?)
            ON CONFLICT(source_key) DO UPDATE SET
              mtime_ms = excluded.mtime_ms,
              total_tokens = excluded.total_tokens,
              updated_at = excluded.updated_at
          `);
          for (const r of codexStateRows) {
            upSrc.run(r.key, r.talkId, r.native, `codex-state:${r.native}`, r.updatedMs, r.tok, ts);
            const delta = r.tok - r.prevTok;
            if (delta > 0) addDailyDelta(conn, r.day, r.talkId, 'codex', { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, total: delta, turns: r.prevTok ? 0 : 1 }, ts);
          }
        }
        if (gooseRows.length) {
          const upGoose = conn.prepare(`
            INSERT INTO token_sources (
              source_key, talk_id, agent, native_id, file_path, byte_offset, mtime_ms, file_size,
              input_tokens, cache_read_tokens, cache_write_tokens, output_tokens, total_tokens, turns, updated_at
            ) VALUES (?, ?, 'goose', ?, ?, 0, ?, 0, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(source_key) DO UPDATE SET
              mtime_ms = excluded.mtime_ms,
              input_tokens = excluded.input_tokens,
              cache_read_tokens = excluded.cache_read_tokens,
              cache_write_tokens = excluded.cache_write_tokens,
              output_tokens = excluded.output_tokens,
              total_tokens = excluded.total_tokens,
              turns = excluded.turns,
              updated_at = excluded.updated_at
          `);
          for (const r of gooseRows) {
            upGoose.run(r.key, r.talkId, r.native, `goose-db:${r.native}`, r.updatedMs, r.input, r.cacheRead, r.cacheWrite, r.output, r.total, r.turns, ts);
            const delta = {
              input: Math.max(0, r.input - r.prev.input),
              cacheRead: Math.max(0, r.cacheRead - r.prev.cacheRead),
              cacheWrite: Math.max(0, r.cacheWrite - r.prev.cacheWrite),
              output: Math.max(0, r.output - r.prev.output),
              total: Math.max(0, r.total - r.prev.total),
              turns: Math.max(0, r.turns - r.prev.turns),
            };
            if (delta.total > 0 || delta.turns > 0) addDailyDelta(conn, r.day, r.talkId, 'goose', delta, ts);
          }
        }
        for (const talkId of touchedClaudeTalks) rebuildClaudeDaily(conn, talkId, ts);
        conn.exec('COMMIT');
      } catch (e) {
        conn.exec('ROLLBACK');
        throw e;
      }

      lastScan = now();
      cachedSummary = await buildSummary(conn, allNodes);
      return cachedSummary;
    })().finally(() => { scanning = null; });
    return scanning;
  }

  async function buildSummary(conn, preloadedNodes) {
    const allNodes = preloadedNodes || (await tree?.nodes?.().catch(() => [])) || [];
    live = new Map(allNodes.filter(n => n.uid).map(n => [n.uid, n.id]));
    const rows = conn.prepare(`
      SELECT talk_id, agent,
        SUM(input_tokens) AS input_tokens,
        SUM(cache_read_tokens) AS cache_read_tokens,
        SUM(cache_write_tokens) AS cache_write_tokens,
        SUM(output_tokens) AS output_tokens,
        SUM(total_tokens) AS total_tokens,
        SUM(turns) AS turns
      FROM token_sources
      GROUP BY talk_id, agent
    `).all();

    const ownMap = new Map(), idOf = nameNow(conn);
    const grandTotal = { ...emptyStats(), byAgent: {} };
    for (const r of rows) {
      const part = {
        input: Number(r.input_tokens || 0),
        cacheRead: Number(r.cache_read_tokens || 0),
        cacheWrite: Number(r.cache_write_tokens || 0),
        output: Number(r.output_tokens || 0),
        total: Number(r.total_tokens || 0),
        net: Number(r.input_tokens || 0) + Number(r.output_tokens || 0),
        turns: Number(r.turns || 0),
      };
      const who = idOf(r.talk_id);
      let rec = ownMap.get(who);
      if (!rec) { rec = { ...emptyStats(), byAgent: {} }; ownMap.set(who, rec); }
      addInto(rec, part);
      addInto(rec.byAgent[r.agent] ||= emptyStats(), part);
      addInto(grandTotal, part);
      addInto(grandTotal.byAgent[r.agent] ||= emptyStats(), part);
    }

    const byId = {};
    for (const n of allNodes) {
      const own = ownMap.get(n.id) || { ...emptyStats(), byAgent: {} };
      byId[n.id] = { own, tree: { ...emptyStats(), byAgent: {} } };
    }
    for (const n of allNodes) {
      const own = ownMap.get(n.id);
      if (!own || own.total <= 0) continue;
      let cur = n;
      while (cur) {
        const slot = byId[cur.id]?.tree;
        if (slot) {
          addInto(slot, own);
          for (const [ag, st] of Object.entries(own.byAgent)) addInto(slot.byAgent[ag] ||= emptyStats(), st);
        }
        cur = cur.parent ? allNodes.find(x => x.id === cur.parent) : null;
      }
    }
    if (ownMap.has('_other')) {
      const oth = ownMap.get('_other');
      byId._other = { own: oth, tree: oth };
    }

    const { daily, weekly, monthly } = queryPeriods(conn, '');
    return { at: now(), dbPath: dbFile, grandTotal, byId, daily, weekly, monthly };
  }

  // slim：去掉索引再 VACUUM（备份用，小三分之一）；索引都是 CREATE INDEX IF NOT EXISTS，恢复后一打开就自己建回来
  async function exportSnapshot(destFile, { slim = false } = {}) {
    await mkdir(path.dirname(destFile), { recursive: true });
    await rm(destFile, { force: true });
    const conn = openDb();
    await backup(conn, destFile);
    const fix = new DatabaseSync(destFile);
    try {
      fix.exec('PRAGMA journal_mode = DELETE');
      if (slim) {
        for (const { name } of fix.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND sql IS NOT NULL").all()) fix.exec(`DROP INDEX "${name}"`);
        fix.exec('VACUUM');
      }
      const ok = fix.prepare('PRAGMA integrity_check').get();
      if (Object.values(ok)[0] !== 'ok') throw new Error('Token 数据库快照完整性校验失败');
    } finally { fix.close(); }
    for (const ext of ['-wal', '-shm']) await rm(`${destFile}${ext}`, { force: true });
    return destFile;
  }

  async function handle({ req, url, send }) {
    if (req.method !== 'GET' || url.pathname !== '/api/tokens') return false;
    const force = url.searchParams.get('force') === '1';
    const id = url.searchParams.get('id') || '';
    const s = await scan(force);
    if (id && id !== 'catbox') {
      const { daily, weekly, monthly } = queryPeriods(openDb(), id);
      send(200, {
        at: s.at,
        id,
        ...(s.byId[id] || { own: { ...emptyStats(), byAgent: {} }, tree: { ...emptyStats(), byAgent: {} } }),
        byId: s.byId,
        grandTotal: s.grandTotal,
        daily,
        weekly,
        monthly,
      });
      return true;
    }
    send(200, s);
    return true;
  }

  // 几段改记到别的名下：先都挪到临时编号再落过去，互换的不串
  function moveRows(conn, map) {
    const pairs = Object.entries(map).filter(([a, b]) => a && b && a !== b), ts = now();
    if (!pairs.length) return;
    const step = (from, to) => {
      for (const table of ['token_sources', 'token_claude_msgs']) {
        conn.prepare(`UPDATE OR REPLACE ${table} SET source_key = ? || substr(source_key, ?) WHERE talk_id = ?`).run(to, [...from].length + 1, from);
        conn.prepare(`UPDATE ${table} SET talk_id = ? WHERE talk_id = ?`).run(to, from);
      }
      const days = conn.prepare('SELECT * FROM token_daily WHERE talk_id = ?').all(from);
      conn.prepare('DELETE FROM token_daily WHERE talk_id = ?').run(from);
      for (const d of days) addDailyDelta(conn, d.day, to, d.agent, { input: d.input_tokens, cacheRead: d.cache_read_tokens, cacheWrite: d.cache_write_tokens, output: d.output_tokens, total: d.total_tokens, turns: d.turns }, ts);
    };
    conn.exec('BEGIN IMMEDIATE');
    try { pairs.forEach(([from], i) => step(from, `\u0001${i}`)); pairs.forEach(([, to], i) => step(`\u0001${i}`, to)); conn.exec('COMMIT'); } catch (e) { conn.exec('ROLLBACK'); throw e; }
  }
  // 对话换了编号：记的是 uid，不用改；只有没有 uid、还按编号记着的跟着走。彻底删掉的对话映射到 _other，总量不变、编号和路径不留
  async function remap(map) {
    while (scanning) await scanning.catch(() => {});
    const pairs = Object.entries(map || {}).filter(([a, b]) => a && b && a !== b);
    if (!pairs.length || !existsSync(dbFile)) return;
    const wipes = pairs.filter(([, to]) => to === '_other').map(([from]) => from);
    const conn = openDb(), ts = now();
    moveRows(conn, Object.fromEntries(pairs.filter(([, to]) => to !== '_other')));
    conn.exec('BEGIN IMMEDIATE');
    try {
      if (wipes.length) {
        const upAnon = conn.prepare(`
          INSERT INTO token_sources (source_key, talk_id, agent, native_id, file_path, byte_offset, mtime_ms, file_size, input_tokens, cache_read_tokens, cache_write_tokens, output_tokens, total_tokens, turns, updated_at)
          VALUES (?, '_other', ?, '_wiped', '', 0, 0, 0, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(source_key) DO UPDATE SET
            input_tokens = input_tokens + excluded.input_tokens,
            cache_read_tokens = cache_read_tokens + excluded.cache_read_tokens,
            cache_write_tokens = cache_write_tokens + excluded.cache_write_tokens,
            output_tokens = output_tokens + excluded.output_tokens,
            total_tokens = total_tokens + excluded.total_tokens,
            turns = turns + excluded.turns,
            updated_at = excluded.updated_at
        `);
        for (const from of wipes) {
          const srcs = conn.prepare(`
            SELECT agent,
              SUM(input_tokens) AS inp, SUM(cache_read_tokens) AS cr, SUM(cache_write_tokens) AS cw,
              SUM(output_tokens) AS out, SUM(total_tokens) AS tot, SUM(turns) AS turns
            FROM token_sources WHERE talk_id = ? GROUP BY agent
          `).all(from);
          for (const s of srcs) {
            upAnon.run(`_other|${s.agent}|_wiped`, s.agent, Number(s.inp || 0), Number(s.cr || 0), Number(s.cw || 0), Number(s.out || 0), Number(s.tot || 0), Number(s.turns || 0), ts);
          }
          conn.prepare('DELETE FROM token_talks WHERE uid = ? OR id = ?').run(from, from);
          conn.prepare('DELETE FROM token_sources WHERE talk_id = ?').run(from);
          conn.prepare('DELETE FROM token_claude_msgs WHERE talk_id = ?').run(from);
          const days = conn.prepare('SELECT * FROM token_daily WHERE talk_id = ?').all(from);
          conn.prepare('DELETE FROM token_daily WHERE talk_id = ?').run(from);
          for (const d of days) addDailyDelta(conn, d.day, '_other', d.agent, { input: d.input_tokens, cacheRead: d.cache_read_tokens, cacheWrite: d.cache_write_tokens, output: d.output_tokens, total: d.total_tokens, turns: d.turns }, ts);
        }
      }
      conn.exec('COMMIT');
    } catch (e) { conn.exec('ROLLBACK'); throw e; }
    if (wipes.length) {
      try { conn.exec('PRAGMA wal_checkpoint(TRUNCATE)'); conn.exec('VACUUM'); conn.exec('PRAGMA wal_checkpoint(TRUNCATE)'); } catch { /* 整理失败不影响已提交的数据 */ }
    }
    cachedSummary = null; lastScan = 0;
  }
  const forget = ids => remap(Object.fromEntries((ids || []).filter(Boolean).map(id => [id, '_other'])));

  return {
    scan,
    remap,
    forget,
    async summary() {
      if (cachedSummary) {
        if (now() - lastScan >= refreshMs && !scanning) void scan(false).catch(() => {});
        return cachedSummary;
      }
      await mkdir(path.dirname(dbFile), { recursive: true });
      const snap = await buildSummary(openDb());
      if (!scanning) void scan(false).catch(() => {});
      return snap;
    },
    exportSnapshot,
    handle,
    dbFile,
    close() { closed = true; if (db) { try { db.close(); } catch { /* ignore */ } db = null; } },
  };
}
