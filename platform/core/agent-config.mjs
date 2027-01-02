// 快照里的 Agent 设置文件不带密钥：里面写了密钥的（MCP 的 env、headers、token、带凭据的网址……），快照排除原件，
// 改备一份抹掉密钥的拷贝，放在个人数据目录的 agent-config/ 里，manifest.json 记着哪份拷贝原来在哪、抹了哪几处。
// 原件一个字不动；没有密钥的照旧直接备原件；读不懂的不备、报一句。恢复时把拷贝放回原处，列出要重新填的几处。
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { renameRetrySync } from '../lib/portable.mjs';

export const AGENT_CONFIG = 'agent-config';
// p 是不是无痕对话的目录或在它里面（各家设置按目录记信任、历史）
const under = (p, dirs) => typeof p === 'string' && dirs.some(d => p === d || (p.startsWith(d) && /[\\/]/.test(p[d.length])));
export const GONE = 'REMOVED-FROM-BACKUP';
export const REFILL_FILE = '要重新填的密钥.txt';
// 对话和项目目录里各家命令行自己认的设置文件
export const LOCAL_CONFIGS = ['.mcp.json', '.claude/settings.json', '.claude/settings.local.json', '.codex/config.toml', '.gemini/settings.json', '.gemini/config/mcp_config.json'];

// —— 哪些算密钥 ——
const words = name => String(name).replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).join('_');
const SECRET_END = /(?:^|_)(?:tokens?|secrets?|password|passwd|pwd|passcode|passphrase|credentials?|authorization|bearer|cookies?|jwt|sessdata|pat|auth|apikeys?|(?:api|access|secret|private|auth|account|license|encryption|signing)_keys?)$/;
export const secretName = name => !/[\\/]/.test(name) && SECRET_END.test(words(name));
// 这几个名字下面的值全抹：环境变量、请求头里放什么由那个服务定，看名字认不全
const VALUE_BOX = new Set(['env', 'headers', 'http_headers', 'request_headers', 'query_params', 'custom_api_key_responses']);
const SERVERS = new Set(['mcp_servers', 'model_providers']);
// 看着像随机串：够长、字母数字都有、没有路径和空格
const randomish = (s, min = 24) => s.length >= min && /^[A-Za-z0-9_+=.~-]+$/.test(s) && /\d/.test(s) && /[A-Za-z]/.test(s);
const TOKEN = /\b(?:sk|pk|rk)-[A-Za-z0-9_-]{12,}|\b(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{8,}|\bgh[pousr]_[A-Za-z0-9]{16,}|\bgithub_pat_[A-Za-z0-9_]{20,}|\bglpat-[A-Za-z0-9_-]{16,}|\bAIza[A-Za-z0-9_-]{20,}|\bya29\.[A-Za-z0-9._-]+|\bGOCSPX-[A-Za-z0-9_-]+|\bxox[abeprs]-[A-Za-z0-9-]{8,}|\bxapp-[A-Za-z0-9-]{8,}|\b(?:AKIA|ASIA)[A-Z0-9]{16}\b|\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}(?:\.[A-Za-z0-9_-]+)?|\bhf_[A-Za-z0-9]{20,}|\bnpm_[A-Za-z0-9]{20,}|\bntn_[A-Za-z0-9]{20,}|\bsecret_[A-Za-z0-9]{20,}/g;
// 是占位、变量引用的不算密钥
const placeholder = v => !v || v === GONE || /^(?:\$|%\w+%$|<|\{|\*+$|…|\.\.\.)/.test(v);
// 以前抹过、还没重填的：照样列出来
const had = v => typeof v === 'string' && v.includes(GONE);
const swap = (all, head, v, tail = '') => (placeholder(v) ? all : `${head}${GONE}${tail}`);

// 分成好几行写的私钥：从 BEGIN 到 END 整块去掉，行数不变（报的是第几行）。前面带引用、注释符号、引号的也认。
// 只去像密钥正文的行：文档里光提到 BEGIN 那一句的，后面的字不动；没有 END 的（截断了）去到不像密钥的那行为止
const KEY_BEGIN = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY[A-Z ]*-----/, KEY_END = /-----END [A-Z0-9 ]*PRIVATE KEY[A-Z ]*-----/;
const keyBody = l => { const t = l.replace(/^[\s>#*"'`|]+/, '').replace(/^\/\/\s*/, '').replace(/(?:\\[rn]|["'`,;\s\\]|\s\+)+$/, ''); return /^[A-Za-z0-9+/=]*$/.test(t) || /^[A-Za-z][A-Za-z-]*: \S/.test(t) ? t : null; };
function cutKeys(text) {
  if (!KEY_BEGIN.test(text)) return text;
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const at = KEY_BEGIN.exec(lines[i]);
    if (!at || KEY_END.test(lines[i].slice(at.index))) continue;   // 写在一行里的，按行抹的那步会认
    let end = i + 1;
    while (end < lines.length && !KEY_END.test(lines[end]) && keyBody(lines[end]) !== null) end++;
    const whole = end < lines.length && KEY_END.test(lines[end]);
    if (!whole) for (end = i + 1; end < lines.length && (keyBody(lines[end]) || '').length >= 40;) end++;
    if (!whole && end === i + 1) continue;
    lines[i] = lines[i].slice(0, at.index) + GONE;
    for (let j = i + 1; j < end; j++) lines[j] = '';
    if (whole) { const e = KEY_END.exec(lines[end]); lines[end] = lines[end].slice(e.index + e[0].length); }
    i = end - (whole ? 0 : 1);
  }
  return lines.join('\n');
}
// 一段字里夹着的密钥（命令、参数、网址）
export function cleanText(text) {
  let s = String(text);
  s = s.replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY[A-Z ]*-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY[A-Z ]*-----|$)/g, GONE);
  s = s.replace(/\b([a-z][a-z0-9+.-]*:\/\/)([^\s/@"'`<>]+)@/gi, (all, head, v) => (!v.includes(':') && /^(?:git|(?:git\+)?ssh:\/\/.*|svn.*)$/i.test(v === 'git' ? v : head) ? all : swap(all, head, v, '@')));   // git@ 和 ssh 的用户名不是密钥
  s = s.replace(/([?&#])([\w.-]+)=([^&#;\s"'`<>\\]+)/g, (all, sep, name, v) => (secretName(name) || /^(?:key|sig|signature|code|ticket|session|sid)$/i.test(name) ? swap(all, `${sep}${name}=`, v) : all));
  s = s.replace(/\b((?:proxy-)?authorization["']?\s*[:=]\s*["']?(?:(?:bearer|basic|token)\s+)?)([^\s"'`,;\\]+)/gi, (all, head, v) => (/^(?:bearer|basic|token)$/i.test(v) || (!/(?:bearer|basic|token)\s+$/i.test(head) && !/^[\x21-\x7e]*\d[\x21-\x7e]*$|^[\x21-\x7e]{16,}$/.test(v)) ? all : swap(all, head, v)));   // 没写方案的，光一个普通词不算
  s = s.replace(/\b((?:bearer|basic)\s+)([A-Za-z0-9._~+/=-]{16,})/gi, (all, head, v) => swap(all, head, v));
  s = s.replace(/\b((?:set-)?cookie\s*:\s*)([^\n"'`]+)/gi, (all, head, v) => (v.includes('=') ? swap(all, head, v) : all));
  // --api-key 值、--api-key=值、X-Api-Key: 值、NAME_TOKEN=值
  s = s.replace(/(^|[\s"'`(=])(--?[A-Za-z][\w-]*)(=|\s+)(?:(["'])([^"'\r\n]+)\4|(["']?)([^\s"'`]+))/g, (all, pre, name, eq, q, qv, q2, uv) => {
    const v = q ? qv : uv;
    return secretName(name) && !/^-/.test(v) && !/^\d{1,9}$/.test(v) ? swap(all, `${pre}${name}${eq}${q || q2 || ''}`, v, q || '') : all;
  });
  s = s.replace(/\b([A-Za-z][\w-]*)(\s*:\s*|=)(?:(["'])([^"'\r\n]+)\3|(["']?)([^\s"'`,;]+))/g, (all, name, eq, q, qv, q2, uv) => {
    const v = q ? qv : uv;
    return (/^[A-Z][A-Z0-9_]+$/.test(name) || /^(?:x-|api-?key$)/i.test(name)) && secretName(name) && !/^\d{1,9}$/.test(v) ? swap(all, `${name}${eq}${q || q2 || ''}`, v, q || '') : all;
  });
  s = s.replace(/(^|\s)(-u|--user)(\s+|=)(?:(["'])([^\s:"'`]+):([^"'\r\n]+)\4|(["']?)([^\s:"'`]+):([^\s"'`]+))/g, (all, pre, f, eq, q, qw, qv, q2, uw, uv) => swap(all, `${pre}${f}${eq}${q || q2 || ''}${q ? qw : uw}:`, q ? qv : uv, q || ''));
  return s.replace(TOKEN, GONE);
}
// 注释里、不按格式写的行里的「名字 = 值」：名字像密钥、或值像随机串的都算
const cleanLoose = text => cleanText(text)
  .replace(/([A-Za-z][\w-]*)(["']?\s*[:=]\s*)(?:(["'])([^"'\r\n]+)\3|(["']?)([^\s"'`,;]+))/g, (all, name, eq, q, qv, q2, uv) => {
    const v = q ? qv : uv;
    return secretName(name) && /[!-~]{4,}/.test(v) && !/^\d{1,9}$/.test(v) && !/^(?:true|false|null|none)$/i.test(v) ? swap(all, `${name}${eq}${q || q2 || ''}`, v, q || '') : all;
  })
  .replace(/[A-Za-z0-9_+=.~-]{24,}/g, w => (randomish(w) && w !== GONE && !w.includes(GONE) ? GONE : w));
// 一个值：at 是一路的键名（数组里的不算一层），prev 是数组里前一项。回抹过的，没抹回原样
function cleanValue(value, at, prev = '') {
  if (typeof value === 'boolean' || value == null || value === '') return value;
  const names = at.map(words), last = at.at(-1) || '';
  const boxed = names.slice(0, -1).some((n, i) => VALUE_BOX.has(n) && !SERVERS.has(names[i - 1])) || names.at(-1) === 'custom_api_key_responses'
    || names.slice(0, -2).some((n, i) => n === 'shell_environment_policy' && names[i + 1] === 'set');
  if (names.includes('env_http_headers')) return value;   // 里面写的是环境变量的名字
  if (boxed) return typeof value === 'string' || typeof value === 'number' ? GONE : value;
  if (typeof value !== 'string') return value;
  if (secretName(last) && !(/^\d{1,9}$/.test(value) || placeholder(value) || (/(?:^|_)auth$/.test(names.at(-1)) && /^[a-z][a-z_-]{0,11}$/.test(value)))) return GONE;   // auth = "oauth" 这种是选哪种登录，不是密钥
  if (/^--?[A-Za-z]/.test(prev) && !prev.includes('=') && secretName(prev) && !placeholder(value)) return GONE;
  if (/^-(?:u|-user)$/.test(prev) && /^[^:\s]+:\S+$/.test(value)) return GONE;
  let s = cleanText(value);
  const served = names.some(n => SERVERS.has(n));
  if (served && randomish(s) && s !== GONE) return GONE;
  // 有的服务把钥匙直接写在网址路径里
  if (served && /^https?:\/\//i.test(s)) s = s.replace(/(\/)([^/?#]+)/g, (all, sep, seg) => (randomish(seg, 20) && !seg.includes('.') ? `${sep}${GONE}` : all));
  // 名字只写了 key 的长随机串
  if (/(?:^|_)key$/.test(names.at(-1) || '') && randomish(s, 32)) return GONE;
  return s;
}

// —— JSON ——
// 带注释的也认（有的命令行允许写）；字符串里的 // 不动
const uncomment = raw => raw.replace(/"(?:[^"\\]|\\.)*"|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, m => (m[0] === '"' ? m : '')).replace(/"(?:[^"\\]|\\.)*"|,(?=\s*[\]}])/g, m => (m[0] === '"' ? m : ''));
function cleanJson(raw, hidden) {
  const text = raw.replace(/^\uFEFF/, '');
  const gone = [];
  let cut = false, top;
  try { top = JSON.parse(text); } catch {
    top = JSON.parse(uncomment(text));
    // 注释掉的旧密钥：抹过的拷贝里不带注释
    const notes = (text.match(/"(?:[^"\\]|\\.)*"|\/\/[^\n]*|\/\*[\s\S]*?\*\//g) || []).filter(m => m[0] !== '"').join('\n');
    if (cleanLoose(notes) !== notes || /["'](?:env|headers)["']\s*:/.test(notes)) { cut = true; gone.push(['注释']); }
  }
  const walk = (v, at, prev = '') => {
    if (Array.isArray(v) && v.some(x => under(x, hidden))) { cut = true; v = v.filter(x => !under(x, hidden)); }
    if (v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).some(k => under(k, hidden))) { cut = true; v = Object.fromEntries(Object.entries(v).filter(([k]) => !under(k, hidden))); }
    if (Array.isArray(v)) return v.map((x, i) => walk(x, at, typeof v[i - 1] === 'string' ? v[i - 1] : ''));
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => {
      const name = k.replace(TOKEN, GONE);   // 令牌夹在键名里的（按命令、网址记的条目）
      if (name !== k) gone.push([...at, name]);
      return [name, walk(x, [...at, name])];
    }));
    const next = cleanValue(v, at, prev);
    if (next !== v || had(v)) gone.push(at);
    return next;
  };
  const out = walk(top, []);
  return { gone, text: gone.length || cut ? `${JSON.stringify(out, null, 2)}\n` : raw };
}

// —— TOML ——（只为找出每个值在哪、叫什么；写得不合规矩就抛错）
export function scanToml(text) {
  const values = [], pairs = [], notes = [];
  let i = 0, table = [];
  const bad = () => { throw new SyntaxError(`第 ${text.slice(0, i).split('\n').length} 行读不懂`); };
  const blank = (lines = true) => { for (;;) { const c = text[i]; if (c === ' ' || c === '\t' || (lines && (c === '\n' || c === '\r'))) i++; else if (c === '#') { const start = i; while (i < text.length && text[i] !== '\n' && text[i] !== '\r') i++; notes.push({ start, end: i, table }); } else return; } };
  const unescape = s => s.replace(/\\(?:u([0-9a-fA-F]{4})|U([0-9a-fA-F]{8})|\r?\n\s*|(.))/g, (all, u, U, c) => (u || U ? String.fromCodePoint(parseInt(u || U, 16)) : c ? ({ n: '\n', t: '\t', r: '\r', b: '\b', f: '\f', e: '\x1b' }[c] ?? c) : ''));
  const string = () => {
    const q = text[i], long = text.startsWith(q.repeat(3), i), end = long ? q.repeat(3) : q;
    let j = i + end.length;
    for (;;) {
      if (j >= text.length || (!long && text[j] === '\n')) bad();
      if (q === '"' && text[j] === '\\') { j += 2; continue; }
      if (text.startsWith(end, j)) break;
      j++;
    }
    if (long) while (text[j + 3] === q) j++;
    const body = text.slice(i + end.length, j);
    i = j + end.length;
    return q === '"' ? unescape(long ? body.replace(/^\r?\n/, '') : body) : long ? body.replace(/^\r?\n/, '') : body;
  };
  const key = () => {
    const out = [];
    for (;;) {
      blank(false);
      if (text[i] === '"' || text[i] === "'") out.push(string());
      else { const m = /^[A-Za-z0-9_-]+/.exec(text.slice(i, i + 400)); if (!m) bad(); out.push(m[0]); i += m[0].length; }
      blank(false);
      if (text[i] !== '.') return out;
      i++;
    }
  };
  const value = (at, prev = '') => {
    const c = text[i], start = i;
    if (c === '"' || c === "'") { const v = string(); values.push({ at, value: v, start, end: i, prev }); return v; }
    if (c === '[') {
      i++; let before = '';
      for (;;) { blank(); if (text[i] === ']') { i++; return ''; } before = value(at, before); blank(); if (text[i] === ',') i++; else if (text[i] !== ']') bad(); }
    }
    if (c === '{') {
      i++;
      for (;;) { blank(); if (text[i] === '}') { i++; return ''; } pair(at); blank(); if (text[i] === ',') i++; else if (text[i] !== '}') bad(); }
    }
    const m = /^[^\s,\]}#][^,\]}#\r\n]*/.exec(text.slice(i, i + 400));
    if (!m) bad();
    const word = m[0].trimEnd();
    i += word.length;
    if (!/^(?:true|false|[+-]?(?:inf|nan)|[+-]?[\d][\w.+:-]*(?: \d[\w.+:-]*)?)$/.test(word)) bad();
    values.push({ at, value: /^(?:true|false)$/.test(word) ? word === 'true' : Number.isNaN(Number(word.replace(/_/g, ''))) ? word : Number(word.replace(/_/g, '')), start, end: i, prev });
    return '';
  };
  const pair = at => { const start = i, k = key(); if (text[i] !== '=') bad(); i++; blank(false); value([...at, ...k]); return { at: [...at, ...k], start, end: i }; };
  const heads = [];
  if (text[0] === '\uFEFF') i = 1;
  for (;;) {
    blank();
    if (i >= text.length) break;
    if (text[i] === '[') {
      const start = i, two = text[i + 1] === '[';
      i += two ? 2 : 1;
      table = key();
      if (!text.startsWith(two ? ']]' : ']', i)) bad();
      i += two ? 2 : 1;
      heads.push({ at: table, start });
    } else pairs.push(pair(table));
    blank(false);
    if (i < text.length && !/[\r\n]/.test(text[i])) bad();
  }
  return { values, heads, pairs, notes };
}
// 注释掉的配置照配置认（连着几行一起看，注释掉的表头也算）；认不成配置的按一段字认
function cleanNotes(notes, raw) {
  const out = [];
  let table = [], under = null, last = -1;
  const whole = notes.map(n => raw.slice(n.start, n.end)), safe = cutKeys(whole.join('\n')).split('\n');
  for (const [k, n] of notes.entries()) {
    if (safe[k] !== whole[k]) { out.push({ start: n.start, end: n.end, text: safe[k] ? safe[k] : '#' }); last = n.end; continue; }
    const text = whole[k], body = text.replace(/^#+/, ''), lead = text.length - body.length;
    if (n.table !== under || !/^\s*$/.test(raw.slice(last, n.start))) { under = n.table; table = n.table; }
    last = n.end;
    let next = '';
    try {
      const { values, heads } = scanToml(body);
      if (heads.length) table = heads.at(-1).at;
      let from = 0;
      for (const v of values) {
        const got = cleanValue(v.value, heads.length ? v.at : [...table, ...v.at], v.prev);
        if (got !== v.value) { next += body.slice(from, v.start) + JSON.stringify(got); from = v.end; }
      }
      next += body.slice(from);
    } catch { next = body; }
    next = cleanLoose(next);
    if (next !== body) out.push({ start: n.start + lead, end: n.end, text: next });
  }
  return out;
}
function cleanToml(raw, hidden) {
  const gone = [], { values, heads, pairs, notes } = scanToml(raw), cuts = [];
  for (const [n, h] of heads.entries()) if (h.at.some(k => under(k, hidden))) cuts.push([h.start, heads[n + 1]?.start ?? raw.length]);
  for (const p of pairs) if (p.at.some(k => under(k, hidden)) && !cuts.some(([a, b]) => p.start >= a && p.start < b)) cuts.push([p.start, p.end]);
  cuts.sort((a, b) => a[0] - b[0]);
  let out = '', from = 0;
  const skip = to => { while (cuts.length && cuts[0][0] < to) { const [a, b] = cuts.shift(); out += raw.slice(from, a); from = b; } };
  const edits = cleanNotes(notes, raw).map(n => ({ ...n, at: ['注释'] }));
  for (const v of values) {
    const next = cleanValue(v.value, v.at, v.prev);
    if (next !== v.value || had(v.value)) edits.push({ at: v.at, start: v.start, end: v.end, text: JSON.stringify(next) });
  }
  for (const e of edits.sort((a, b) => a.start - b.start)) {
    skip(e.start);
    if (e.start < from) continue;
    gone.push(e.at);
    out += raw.slice(from, e.start) + e.text;
    from = e.end;
  }
  skip(Infinity);
  // 令牌夹在键名里的
  const text = out + raw.slice(from), safe = text.replace(TOKEN, GONE);
  if (safe !== text) gone.push(['名字里的令牌']);
  return { gone, text: safe };
}

// YAML 中 secretName 键后跟块标量（| / > 及其修饰符）的缩进正文整块抹掉，行数不变
const YAML_BLOCK = /^([ \t]*(?:-[ \t]+)?)(["']?)([A-Za-z][\w.-]*)\2([ \t]*:[ \t]*)[|>](?:[+-]\d*|\d+[+-]?)?(?:[ \t]+#.*)?[ \t]*(\r?)$/;
function cleanYamlBlocks(text) {
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const m = YAML_BLOCK.exec(lines[i]);
    if (!m || !secretName(m[3])) continue;
    const baseIndent = /^([ \t]*)/.exec(lines[i])[1].length;
    let end = i + 1, lastContent = i;
    while (end < lines.length) {
      if (/^[ \t]*\r?$/.test(lines[end])) { end++; continue; }
      const indent = /^([ \t]*)/.exec(lines[end])[1].length;
      if (indent <= baseIndent) break;
      lastContent = end;
      end++;
    }
    if (lastContent === i) continue;
    lines[i] = `${m[1]}${m[2]}${m[3]}${m[2]}${m[4]}${GONE}${m[5]}`;
    for (let j = i + 1; j <= lastContent; j++) lines[j] = '';
    i = lastContent;
  }
  return lines.join('\n');
}

// 一份设置文件抹掉密钥、拿掉无痕对话目录（hidden）的条目：{ text, gone: [抹了哪几处密钥] }；读不懂抛错
export function cleanConfig(raw, file, hidden = []) {
  const kind = path.extname(file).toLowerCase();
  if (kind === '.json' || kind === '.jsonc' || kind === '.json5' || kind === '.toml') {
    const { gone, text } = kind === '.toml' ? cleanToml(raw, hidden) : cleanJson(raw, hidden);
    return { text, gone: [...new Set(gone.map(at => at.join(' › ')))] };
  }
  // 程序只认固定样子的令牌：别的规则会改坏代码
  const line = /\.(?:sh|js|mjs|ts|py)$/.test(kind) ? l => l.replace(TOKEN, GONE) : /\.(?:md|txt|rules)$/.test(kind) ? cleanText : cleanLoose;
  const pre = kind === '.yaml' || kind === '.yml' ? cleanYamlBlocks(cutKeys(raw)) : cutKeys(raw);
  const gone = [], text = pre.split('\n').map((l, i) => { const s = line(l); if (s !== l || had(l)) gone.push(`第 ${i + 1} 行`); return s; }).join('\n');
  return { text, gone };
}

// —— 拍快照前 ——
// 看内容的：设置、说明、脚本，和 .env、改名留底的、没有扩展名的
const CONFIG_LIKE = /\.(?:json[c5]?|toml|md|rules|ya?ml|txt|sh|js|mjs|ts|py|ini|conf|cfg|bak|old|orig|backup)$|^\.env(?:\.|$)|\.env$|^[^.]+$/i;
// files：要备的 Agent 设置（文件或目录，目录里的逐个看）；dir：个人数据目录。每次整份重做
// 回 { exclude: 不直接备的原件, manifest }；哪份读不了、读不懂经 onWarn 报（中英文由 say 挑），那份不备
export function cleanCopies({ files, dir, hidden = [], onWarn = () => {}, say = zh => zh }) {
  // 逐份换上、最后清掉不要的，不先整个清空：另一次快照正读着时不会少
  const out = path.join(dir, AGENT_CONFIG), exclude = [], list = [], seen = new Set();
  const write = (name, text) => {
    const to = path.join(out, name), tmp = `${to}.${process.pid}.tmp`;
    if (existsSync(to) && readFileSync(to, 'utf8') === text) return;
    mkdirSync(out, { recursive: true });
    try { writeFileSync(tmp, text, { mode: 0o600 }); renameRetrySync(tmp, to); } catch (e) { rmSync(tmp, { force: true }); throw e; }
  };
  const read = file => { const raw = readFileSync(file, 'utf8'); return { raw, ...(raw.trim() ? cleanConfig(raw, file, hidden) : { text: raw, gone: [] }) }; };
  const one = file => {
    if (seen.has(file)) return;
    seen.add(file);
    try {
      const st = lstatSync(file, { throwIfNoEntry: false });
      if (!st || st.isSymbolicLink()) return;
      if (st.isDirectory()) { for (const n of readdirSync(file)) if (n !== 'node_modules' && n !== '.git') one(path.join(file, n)); return; }
      if (!st.isFile() || !CONFIG_LIKE.test(path.basename(file))) return;
      let got; try { got = read(file); } catch (e) { if (!(e instanceof SyntaxError)) throw e; got = read(file); }   // 正好赶上它在写：再读一次
      if (got.text === got.raw && !got.gone.length) return;
      exclude.push(file);
      const name = `${createHash('sha256').update(file).digest('hex').slice(0, 10)}-${path.basename(file)}`;
      write(name, got.text);
      list.push({ from: file, copy: name, gone: got.gone });
    } catch (e) { if (e?.code === 'ENOENT') return; exclude.push(file); onWarn(say(`${file}：${e instanceof SyntaxError ? '读不懂，分不出哪里是密钥' : e.message}，没备份`, `${file}: ${e instanceof SyntaxError ? 'could not be parsed, so keys cannot be told apart' : e.message}; not backed up`)); }
  };
  for (const f of files) one(f);
  try {
    if (list.length) write('manifest.json', `${JSON.stringify({ files: list }, null, 2)}\n`);
    const keep = new Set(['manifest.json', ...list.map(x => x.copy)]);
    if (!list.length) rmSync(out, { recursive: true, force: true });
    else for (const n of readdirSync(out)) if (!keep.has(n) && !n.endsWith('.tmp')) rmSync(path.join(out, n), { recursive: true, force: true });
  } catch (e) { onWarn(`${out}：${e.message}`); }
  return { exclude: [...new Set(exclude)], files: list };
}

// 在 tops 下面找各对话、各项目自己的 Agent 设置文件；skip(目录, 名字)：不进去的
export function localConfigs(tops, skip) {
  const out = new Set(), seen = new Set();
  const walk = (d, left) => {
    if (seen.has(d)) return;
    seen.add(d);
    for (const rel of LOCAL_CONFIGS) { const f = path.join(d, ...rel.split('/')); if (existsSync(f)) out.add(f); }
    let list = []; try { list = readdirSync(d, { withFileTypes: true }); } catch { return; }
    if (left > 0) for (const e of list) if (e.isDirectory() && !skip(path.join(d, e.name), e.name)) walk(path.join(d, e.name), left - 1);
  };
  for (const t of tops) walk(path.resolve(t), 24);
  return [...out];
}

// —— 恢复以后 ——
export const readManifest = text => { try { const j = JSON.parse(text); return (Array.isArray(j?.files) ? j.files : []).filter(x => typeof x?.from === 'string' && !x.from.split(/[\\/]/).includes('..') && typeof x.copy === 'string' && x.copy && !/[\\/]/.test(x.copy) && x.copy !== '..'); } catch { return []; } };
// 把拷贝放回原处：at(原来的绝对路径) 说现在放哪（空的不放），read(拷贝名) 取内容；那里已经有的不覆盖。回 [{ from, to, gone }]
export function restoreConfigs(files, { at, read }) {
  const done = [];
  for (const x of files) {
    const to = at(x.from);
    if (!to) continue;
    if (!existsSync(to)) { const text = read(x.copy); mkdirSync(path.dirname(to), { recursive: true }); writeFileSync(to, text, { mode: 0o600 }); }
    done.push({ from: x.from, to, gone: Array.isArray(x.gone) ? x.gone.map(String) : [] });
  }
  return done;
}
export const refillText = list => list.filter(x => x.gone.length).map(x => `${x.to}\n${x.gone.map(g => `  - ${g}`).join('\n')}`).join('\n');
