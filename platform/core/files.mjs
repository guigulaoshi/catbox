// 项目的文件：右栏「文件」看这个项目目录里有什么（GET /api/files?id=&path=），点开直接看（GET /raw/<项目编号>/<相对路径>）。
// 项目自带的静态界面（catbox.json 里 ui 的 file）也从 /raw 走。只给项目目录里面的（按真实路径算，软链绕不出去），只读。
import { constants } from 'node:fs';
import { access, open, readdir, readFile, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sandboxCsp } from '../lib/csp.mjs';
import { HTML, createOutPages, framedPage, inFrame } from './out-pages.mjs';
import { isClaudeTaskOutput, strayNetPath } from '../lib/os.mjs';
import { tildify } from '../lib/home.mjs';
import { sendFile } from '../lib/send-file.mjs';
import { sameTag } from '../lib/slim.mjs';
import { insideOf } from './template-check.mjs';

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.md': 'text/plain; charset=utf-8', '.txt': 'text/plain; charset=utf-8', '.csv': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.pdf': 'application/pdf', '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm',
  '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.wav': 'audio/wav', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.otf': 'font/otf', '.wasm': 'application/wasm', '.avif': 'image/avif', '.ico': 'image/x-icon',
};
// 看着像文字的按文字给（代码、配置这些没有登记后缀的）
const TEXTY = /\.(mjs|cjs|ts|tsx|jsx|py|sh|rb|go|rs|java|kt|swift|c|h|cpp|yml|yaml|toml|ini|env|xml|log|sql|gitignore|otio|output)$/i;
const SKIP = new Set(['.git', 'node_modules', '.DS_Store', '.next', 'dist', '__pycache__']);

const esc = t => String(t).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// 外壳一广播 tree（构建脚本调 /api/ui/reload、对话改名时会发）就再取一次：取到真文件、或对话改了名（占位页上写着名字），就重新载入
const swap = name => `<script>(()=>{const NAME=${JSON.stringify(encodeURIComponent(name)).replace(/</g, '\\u003c')};const again=()=>fetch(location.href,{headers:{Accept:'text/html'},cache:'no-store'}).then(r=>{if(r.headers.get('X-Catbox-Missing')!=='1'?r.ok:r.headers.get('X-Catbox-Name')!==NAME)location.reload();}).catch(()=>{});
if('BroadcastChannel' in window&&window.parent!==window)new BroadcastChannel('catbox-events').addEventListener('message',e=>{if(e.data&&e.data.topic==='tree')again();});
else if(typeof EventSource!=='undefined')new EventSource('/api/events').addEventListener('tree',again);})();</script>`;
// 「页面还没生成」说明页：跟随深浅色与语言；外壳一广播 tree（构建脚本调 /api/ui/reload 时会发），就再取一次，文件有了就换成真页面
function missingPage(name, rel) {
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><script src="/i18n.js"></script><title>页面还没生成</title>
<style>:root{color-scheme:light dark;--paper:#fff;--ink:#14151a;--mute:#7b7f8c;--wash:#f1f2f5}@media (prefers-color-scheme:dark){:root{--paper:#16171c;--ink:#eceef3;--mute:#9a9cab;--wash:#22242c}}
body{margin:0;min-height:100vh;display:grid;place-items:center;font:14px/1.6 -apple-system,"PingFang SC",sans-serif;color:var(--ink);background:var(--paper)}
main{max-width:420px;padding:24px;text-align:center}h1{font-size:17px;margin:0 0 8px;white-space:nowrap}p{margin:6px 0;color:var(--mute)}code{display:inline-block;margin-top:6px;padding:3px 9px;border-radius:7px;background:var(--wash);font:12.5px/1.5 Menlo,monospace;color:var(--ink);word-break:break-all}</style><link rel="stylesheet" href="/theme.css" id="theme"></head>
<body><main><h1>页面还没生成</h1><p><span${name === '猫窝' ? '' : ' translate="no"'}>${esc(name)}</span><span>的这个页面文件还不存在，生成后会自动显示。</span></p><code translate="no">${esc(rel)}</code></main>
${swap(name)}</body></html>`;
}

// runtime/ 只属于这台机器：文件页、/raw、看文件只给日志、上传的附件、交接稿和浏览器截图这几处，别的（钥匙、设备、数据库、运行态）一律不给，配对的设备也拿不到；
// 对话里的 .local（模板放钥匙和本机数据的地方）、根目录的 signing/（发布签名钥匙）和钥匙类文件同样不给
export const RUNTIME_OPEN = new Set(['logs', 'uploads', 'handoffs', 'browser-output']);
const SECRET = /(^|\/)(\.local|\.ssh|\.gnupg)(\/|$)|(^|\/)\.env(\.|$)|(^|\/)id_(?:rsa|ed25519|ecdsa|dsa|xmss)$|\.(keystore|jks|pem|key|p12|sqlite3(-wal|-shm)?)$|(^|\/)(?:(?:.*-)?tokens?\.json|(?:key|keys|cookies|auth|devices|credentials|bili-live-open|youtube-client|client_secret[^/]*)\.json|(?:tablet|phone)-key)$/i;
// 「私有文件」（对话 .local/）只看本机非敏感文件，钥匙、凭据、令牌、环境变量和数据库一律屏蔽
const KEY_FILE = /(^|\/)(\.ssh|\.gnupg)(\/|$)|(^|\/)\.env(\.|$)|(^|\/)id_(?:rsa|ed25519|ecdsa|dsa|xmss)$|\.(keystore|jks|pem|key|p12|pass|(sqlite3?|db)(-wal|-shm|-journal)?)$|(^|\/)(?:.*(?:secret|credential|oauth).*|(?:.*-)?tokens?\.json|(?:key|keys|cookies|auth|devices|bili-live-open|youtube-client)\.json|(?:tablet|phone)-key)$/i;
const closed = rel => { const [a, b] = rel.split('/'); return (a === 'runtime' && (!RUNTIME_OPEN.has(b) || KEY_FILE.test(rel))) || a === 'signing' || SECRET.test(rel); };
// 「文件」页专用规则：根目录允许看到 runtime 文件夹本身（点进去只列 RUNTIME_OPEN）、各对话允许看到非敏感 .local，钥匙/令牌/环境变量/数据库一律拦下
const scopeClosed = (rel, { allowRuntimeDir = false, allowLocal = false } = {}) => {
  if (!rel) return false;
  const parts = rel.split('/');
  if (parts[0] === 'signing') return true;
  if (parts[0] === 'runtime') {
    if (parts.length === 1) return !allowRuntimeDir;
    if (!RUNTIME_OPEN.has(parts[1])) return true;
    return KEY_FILE.test(rel);
  }
  if (allowLocal) return KEY_FILE.test(rel);
  return SECRET.test(rel);
};
const CHAT_HIDE_TOP = new Set(['.claude', '.codex', '.gemini', '.agents', '.worktrees']);
const DESIGN_NAMES = ['DESIGN.md', 'README.md', 'AGENTS.md'];
const MAX_PREVIEW = 512 * 1024;
// 文本只读开头一段：几个 G 的日志不整个读进内存；截在一个字的中间就退到这个字前面
async function textHead(file) {
  const fh = await open(file, 'r');
  try {
    const buf = Buffer.alloc(MAX_PREVIEW + 1);
    const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
    const truncated = bytesRead > MAX_PREVIEW;
    let end = Math.min(bytesRead, MAX_PREVIEW);
    if (truncated) { let i = end; while (i > end - 4 && i > 0 && (buf[i] & 0xc0) === 0x80) i--; end = i; }
    return { text: decodeText(buf.subarray(0, end)), truncated };
  } finally { await fh.close(); }
}
// 没有后缀的不一定是文字：开头有空字节、又不是带 BOM 的 UTF-16，就是二进制
async function looksBinary(file) {
  const fh = await open(file, 'r');
  try {
    const buf = Buffer.alloc(8192), { bytesRead } = await fh.read(buf, 0, buf.length, 0), b = buf.subarray(0, bytesRead);
    return b.includes(0) && !(b[0] === 0xff && b[1] === 0xfe) && !(b[0] === 0xfe && b[1] === 0xff);
  } finally { await fh.close(); }
}
// Windows 上存的文本常不是 UTF-8：记事本「Unicode」是带 BOM 的 UTF-16，中文 Excel 导出的 CSV、老文档是 GBK。
// 有 BOM 按 BOM；没有就按 UTF-8 解，解坏的字比解出来的正常非英文字还多（整份都不是 UTF-8），才改按 GB18030（GBK 的超集）；
// UTF-8 文件里混了一两个坏字节的照旧按 UTF-8
export function decodeText(buf) {
  if (buf[0] === 0xff && buf[1] === 0xfe) return new TextDecoder('utf-16le').decode(buf.subarray(2));
  if (buf[0] === 0xfe && buf[1] === 0xff) return new TextDecoder('utf-16be').decode(buf.subarray(2));
  if (buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) buf = buf.subarray(3);
  const utf8 = buf.toString('utf8');
  const bad = (utf8.match(/\ufffd/g) || []).length;
  if (!bad) return utf8;
  const good = (utf8.match(/[^\x00-\x7f\ufffd]/g) || []).length;
  return bad > good ? new TextDecoder('gb18030').decode(buf) : utf8;
}
const LIST_MAX = 1000;
const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg']);
const shortHome = p => tildify(p);

// 平台自己的页（tabs/<页>/index.html）：把 web/shell-heal.js 整段写进 <head> 最前面，页面脚本没取到时自己救（服务正重启，单独引的文件也取不到）
const healOf = plat => readFile(path.join(plat, 'web', 'shell-heal.js'), 'utf8').catch(() => '');
const healed = (html, js) => (js ? html.replace(/<head(?:\s[^>]*)?>/i, m => `${m}<script>${js.replace(/<(?=\/script|!--)/gi, '\\x3c')}</script>`) : html);

// code：内置页面所在的代码目录（猫窝的系统页在平台代码里，不在它的数据目录），/raw 读不到时再到这里找
export function createFiles({ tree, roots = {}, code = {}, home = '', chatsDir = '', agyDir = path.join(homedir(), '.gemini', 'antigravity-cli', 'brain'), deviceAlive }) {
  async function insideDir(baseDir, rel, opts = null) {
    const top = await realpath(baseDir).catch(() => ''), real = top && await realpath(path.join(top, rel || '.')).catch(() => '');
    if (!real || !(real === top || real.startsWith(top + path.sep))) return null;
    const relPosix = path.relative(top, real).split(path.sep).join('/');
    if (opts) return scopeClosed(relPosix, opts) ? null : { real, top };
    return closed(relPosix) ? null : { real, top };
  }
  // 与某段对话相关的文件目录：普通对话只有「模板」+「对话」两个；只有根项目猫窝多一个「根目录」（~/CatBox，含安全过滤后的 runtime）
  async function scopeMap(id) {
    const node = await tree.find(id);
    if (!node) return null;
    const out = [];
    if (id === 'catbox' && roots[id]) {
      out.push({ key: 'root', name: '根目录', dir: roots[id], hideTop: new Set(['.worktrees']), opts: { allowRuntimeDir: true, allowLocal: true } });
    }
    const tplDir = id === 'catbox' ? (code[id] || '') : (node.templateDir || '');
    if (tplDir) out.push({ key: 'template', name: '模板', dir: tplDir, hideTop: null, opts: { allowLocal: false } });
    if (node.dir) {
      out.push({ key: 'chat', name: '对话', dir: node.dir, hideTop: CHAT_HIDE_TOP, opts: { allowLocal: true } });
    }
    return { node, scopes: out };
  }
  async function scopesOf(id) {
    const got = await scopeMap(id);
    if (!got) return null;
    const scopes = [];
    for (const s of got.scopes) {
      const info = await stat(s.dir).catch(() => null);
      scopes.push({ key: s.key, name: s.name, path: shortHome(s.dir), exists: !!info?.isDirectory() });
    }
    // 设计文档 / 说明文档：扫根目录、模板目录与对话根目录下的 DESIGN.md、README.md、AGENTS.md（按真实路径去重，软链同文件不重复）
    const designDocs = [], seenReal = new Set();
    const chatScope = got.scopes.find(s => s.key === 'chat');
    for (const s of got.scopes) {
      for (const name of DESIGN_NAMES) {
        const hit = await insideDir(s.dir, name);
        if (!hit || seenReal.has(hit.real)) continue;
        const st = await stat(hit.real).catch(() => null);
        if (!st?.isFile()) continue;
        seenReal.add(hit.real);
        const relLabel = path.basename(s.dir) && s.dir !== chatScope?.dir ? `${path.basename(s.dir)}/${name}` : name;
        designDocs.push({ name, label: relLabel, scope: s.key, path: hit.real, showPath: shortHome(hit.real) });
      }
    }
    return { scopes, designDocs };
  }
  // 用户登记过的目录：浏览根、程序目录、各对话和它们的模板
  const knownDirs = async () => [home, chatsDir, agyDir, ...Object.values(roots), ...Object.values(code), ...(await tree.nodes().catch(() => [])).flatMap(n => [n?.dir, n?.templateDir])].filter(Boolean);
  // 校验绝对路径是否落在允许的根目录下（roots、模板程序目录、runtime 放行目录或各对话目录含非敏感 .local），并返回对应的 /raw 或预览链接
  async function resolveAllowed(rawPath) {
    if (!rawPath || typeof rawPath !== 'string') return null;
    // 结尾的 #L10、#L3-L8 是行号；文件名里本来就带 # 的（整个路径就是一个文件）原样用
    let whole = rawPath;
    if (/^file:\/\//i.test(rawPath)) {
      const h = rawPath.lastIndexOf('#');
      const u = h >= 0 ? rawPath.slice(0, h) : rawPath;
      const frag = h >= 0 ? rawPath.slice(h) : '';
      try { whole = fileURLToPath(u) + frag; } catch { whole = rawPath.replace(/^file:\/\//i, ''); }
    }
    if (strayNetPath(whole) && strayNetPath(whole, await knownDirs())) return null;
    const hashIdx = whole.lastIndexOf('#');
    const asIs = hashIdx >= 0 && path.isAbsolute(whole) && await stat(whole).then(() => true, () => false);
    const cleanPath = hashIdx >= 0 && !asIs ? whole.slice(0, hashIdx) : whole;
    const hash = hashIdx >= 0 && !asIs ? whole.slice(hashIdx + 1) : '';
    const mLine = /^L(\d+)(?:-L?(\d+))?$/i.exec(hash);
    let lines = mLine ? [Number(mLine[1]), Number(mLine[2] || mLine[1])] : null;
    if (!path.isAbsolute(cleanPath)) return null;
    let real = await realpath(cleanPath).catch(() => '');
    // 「文件:12」「文件:12:3」：Agent 常这样写行号；真有这个名字的文件照原样
    const at = !real && !lines && /^(.+?):(\d+)(?::\d+|-\d+)?$/.exec(cleanPath);
    if (at) { real = await realpath(at[1]).catch(() => ''); if (real) lines = [Number(at[2]), Number(/-(\d+)$/.exec(cleanPath)?.[1] || at[2])]; }
    if (!real) return null;
    // Claude / Antigravity 后台任务的输出（对话页「后台在等」点开看）
    if (isClaudeTaskOutput(real)) return { real, rawUrl: '', lines };
    if (agyDir) {
      const agyTop = await realpath(agyDir).catch(() => '');
      if (agyTop && real.startsWith(agyTop + path.sep)) {
        const relAgy = path.relative(agyTop, real).split(path.sep).join('/');
        if (/^[0-9a-f-]{36}\/\.system_generated\/tasks\/[\w-]+\.log$/i.test(relAgy)) return { real, rawUrl: '', lines };
      }
    }
    // 猫窝本机私有目录（runtime/）只放行 logs / uploads / handoffs / browser-output 且屏蔽钥匙文件
    if (home) {
      const hTop = await realpath(home).catch(() => '');
      if (hTop && real.startsWith(hTop + path.sep)) {
        const relH = path.relative(hTop, real).split(path.sep).join('/');
        const first = relH.split('/')[0];
        if (RUNTIME_OPEN.has(first) && !KEY_FILE.test(relH)) return { real, rawUrl: `/api/file/read?raw=1&path=${encodeURIComponent(real)}`, lines };
        return null;
      }
    }
    const candidates = [];
    for (const [id, dir] of Object.entries(roots)) {
      if (dir) candidates.push({ id, dir });
    }
    for (const [id, dir] of Object.entries(code)) {
      if (dir) candidates.push({ id, dir });
    }
    if (chatsDir) candidates.push({ id: '', dir: chatsDir });
    const allNodes = await tree.nodes().catch(() => []);
    for (const n of allNodes) {
      if (n?.dir) candidates.push({ id: n.id, dir: n.dir, local: true });
      if (n?.templateDir) candidates.push({ id: '', dir: n.templateDir });
    }
    for (const c of candidates) {
      const top = await realpath(c.dir).catch(() => '');
      if (top && (real === top || real.startsWith(top + path.sep))) {
        const relPosix = path.relative(top, real).split(path.sep).join('/');
        if (!closed(relPosix)) {
          const rawUrl = c.id ? `/raw/${encodeURIComponent(c.id)}/${relPosix.split('/').map(encodeURIComponent).join('/')}` : `/api/file/read?raw=1&path=${encodeURIComponent(real)}`;
          return { real, rawUrl, lines };
        }
        // 对话的 .local/：允许通过 /api/file/read 读非敏感本机私有文件（钥匙/令牌/环境变量/数据库一律拦下）
        if (c.local && (relPosix === '.local' || relPosix.startsWith('.local/')) && !KEY_FILE.test(relPosix)) {
          return { real, rawUrl: `/api/file/read?raw=1&path=${encodeURIComponent(real)}`, lines };
        }
      }
    }
    return null;
  }
  // 项目目录里的一个路径：回真实路径，出了项目目录的回空；roots[id] 覆盖该项目的浏览根（如「平台」浏览整个 ~/CatBox），raw 读取未命中时可回退项目自身目录以兼容内置页面
  async function inside(id, rel, { fallback = false, node = null } = {}) {
    const target = node || await tree.find(id);
    if (!target) return null;
    const custom = roots[id];
    if (custom) {
      const hit = await insideDir(custom, rel);
      if (hit || !fallback) return hit;
    }
    const own = await insideDir(target.dir, rel);
    if (own || !fallback || !code[id]) return own;
    return insideDir(code[id], rel);
  }
  async function list(id, rel, { scope = '' } = {}) {
    let at = null, hideTop = null, opts = null;
    if (scope) {
      const got = await scopeMap(id);
      const sc = got?.scopes.find(s => s.key === scope);
      if (!sc) return null;
      hideTop = sc.hideTop;
      opts = sc.opts || {};
      at = await insideDir(sc.dir, rel, opts);
    } else {
      at = await inside(id, rel);
    }
    if (!at) return null;
    const curRel = path.relative(at.top, at.real).split(path.sep).join('/');
    // 一个目录几万个文件（解开的数据集、依赖）：先只按名字排好，列前 LIST_MAX 个才逐个看大小和时间，剩下的报个数
    const names = [];
    for (const e of await readdir(at.real, { withFileTypes: true }).catch(() => [])) {
      if (SKIP.has(e.name)) continue;
      if (!curRel && hideTop?.has(e.name)) continue;
      const entryRel = curRel ? `${curRel}/${e.name}` : e.name;
      if (opts ? scopeClosed(entryRel, opts) : closed(entryRel)) continue;
      const full = path.join(at.real, e.name);
      if (e.isSymbolicLink()) {
        const target = await realpath(full).catch(() => '');
        if (!target || (target !== at.top && !target.startsWith(`${at.top}${path.sep}`))) continue;
        const targetRel = path.relative(at.top, target).split(path.sep).join('/');
        if (opts ? scopeClosed(targetRel, opts) : closed(targetRel)) continue;
      }
      const dir = e.isDirectory() || (e.isSymbolicLink() && !!(await stat(full).catch(() => null))?.isDirectory());
      names.push({ name: e.name, dir, rel: entryRel, abs: full });
    }
    names.sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name, 'zh', { numeric: true }));
    const out = (await Promise.all(names.slice(0, LIST_MAX).map(async x => {
      const info = await stat(x.abs).catch(() => null);
      return info && { name: x.name, dir: info.isDirectory(), size: info.isDirectory() ? 0 : info.size, at: Math.round(info.mtimeMs), rel: x.rel, abs: x.abs };
    }))).filter(Boolean);
    return { path: curRel, root: shortHome(at.top), entries: out, more: Math.max(0, names.length - LIST_MAX) };
  }
  // 离线（web/sw.js）：生成型页面（在对话的 .catbox/tabs/<页>/ 里）开过一次，就把那一页文件夹里的东西都存到手机上，
  // 登机牌、票、行程数据这些没点开过的离线也能看；视频不存（有别的副本，太大），单个超过 20 MB 的不存，一页最多 80 MB
  const OFFLINE_SKIP = /\.(mp4|mov|m4v|mkv|webm|avi|mts|m2ts|mxf|braw|3gp)$/i;
  async function offlineFiles(pagePath) {
    const m = /^\/raw\/([^/]+)\/(.*)$/.exec(pagePath || '');
    if (!m) return [];
    let id, rel; try { id = decodeURIComponent(m[1]); rel = decodeURIComponent(m[2]); } catch { return []; }
    if (rel.includes('\\') || rel.split(/[\\/]/).includes('..')) return [];
    const dirRel = path.posix.normalize(path.posix.dirname(rel.replace(/\/$/, '/index.html')));
    if (!/^\.catbox\/tabs\/[^/]+(\/|$)/.test(dirRel)) return [];
    const node = await tree.find(id);
    if (!node || node.hidden) return [];
    const at = node.dir && await insideDir(node.dir, dirRel);
    if (!at) return [];
    const out = [];
    let total = 0;
    const walk = async (dir, depth) => {
      if (depth > 6 || out.length >= 2000) return;
      for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
        if (e.name.startsWith('.') && e.name !== '.catbox') continue;
        const f = path.join(dir, e.name);
        if (e.isDirectory()) { await walk(f, depth + 1); continue; }
        if (!e.isFile() || OFFLINE_SKIP.test(e.name)) continue;
        const relPosix = path.relative(at.top, f).split(path.sep).join('/');
        if (closed(relPosix)) continue;
        const size = (await stat(f).catch(() => null))?.size || 0;
        if (size > 20 * 1048576 || total + size > 80 * 1048576) continue;
        total += size;
        out.push(`/raw/${encodeURIComponent(id)}/${path.relative(at.top, f).split(path.sep).map(encodeURIComponent).join('/')}`);
      }
    };
    await walk(at.real, 0);
    return out;
  }
  const idOf = async id => (/^[0-9a-f-]{36}$/.test(id) && !await tree.find(id) ? (await tree.nodes()).find(n => n.uid === id)?.id || id : id);
  // /raw/<对话>/<路径> 指的文件；目录给里面的 index.html。<对话> 写编号，写 uid 的也认（Agent 会照接口里看到的拼）
  async function rawFile(pathname) {
    const m = /^\/raw\/([^/]+)\/([^?#]*)/.exec(pathname || '');
    if (!m) return null;
    let id, rel; try { id = decodeURIComponent(m[1]); rel = decodeURIComponent(m[2]); } catch { return null; }
    id = await idOf(id);
    let at = await inside(id, rel, { fallback: true });
    if (at && (await stat(at.real).catch(() => null))?.isDirectory()) at = await inside(id, path.join(rel, 'index.html'), { fallback: true });
    return at && (await stat(at.real).catch(() => null))?.isFile() ? at : null;
  }
  // 网页算不算自己的（在右栏、弹窗里照常开，跟平台同源）：平台代码里的；各对话的页声明的那个文件，和它同文件夹里的
  // （声明的文件就在对话目录最上层时只认它自己，不然整段对话目录都成了自己的）。别的一律只在外部浏览器里隔离着开
  async function isOwnPage(real) {
    for (const d of Object.values(code)) { const top = d && await realpath(d).catch(() => ''); if (top && real.startsWith(top + path.sep)) return true; }
    const nodes = await tree.nodes().catch(() => []);
    const tops = new Set((await Promise.all(nodes.map(n => n?.dir && realpath(n.dir).catch(() => '')))).filter(Boolean));
    for (const n of nodes) for (const u of n?.tabs || n?.ui || []) {
      const at = await rawFile(u.url);
      if (!at) continue;
      const dir = path.dirname(at.real);
      if (at.real === real || (!tops.has(dir) && real.startsWith(dir + path.sep))) return true;
    }
    return false;
  }
  // 上传的附件、浏览器抓下来的、聊天记录里存的文件是外面来的：里面的脚本不许跑
  const strictRel = rel => /^runtime\/|(^|\/)\.catbox\/history\//.test(rel);
  async function strictReal(real) {
    const top = home && await realpath(home).catch(() => '');
    return !!(top && real.startsWith(top + path.sep)) || strictRel(real.split(path.sep).join('/'));
  }
  const outPages = createOutPages({
    deviceAlive,
    find: async ({ path: p, url: u }) => {
      const real = p ? (await resolveAllowed(p))?.real : (await rawFile(u))?.real;
      if (!real || !HTML.test(real) || !(await stat(real).catch(() => null))?.isFile()) return null;
      return { real, own: await isOwnPage(real), strict: await strictReal(real) };
    },
    sendRaw: (req, res, real, info, headers, { strict = false } = {}) => sendFrom(req, res, real, info, { ...(/svg/i.test(typeOf(real)) || strict ? { 'Content-Security-Policy': sandboxCsp(true) } : {}), ...headers }),
  });
  async function handle({ req, res, url, send, remote = false, deviceId = '' }) {
    if (req.method !== 'GET') return false;
    if (url.pathname === '/api/offline/files') { send(200, { files: await offlineFiles(url.searchParams.get('page') || '') }); return true; }
    if (url.pathname === '/api/files/scopes') {
      const got = await scopesOf(url.searchParams.get('id') || 'catbox');
      send(got ? 200 : 404, got || { error: '没有这个对话' });
      return true;
    }
    if (url.pathname === '/api/files') {
      const got = await list(url.searchParams.get('id') || '', url.searchParams.get('path') || '', { scope: url.searchParams.get('scope') || '' });
      send(got ? 200 : 404, got || { error: '没有这个目录' });
      return true;
    }
    if (url.pathname === '/api/file/read') {
      const hit = await resolveAllowed(url.searchParams.get('path') || '');
      const info = hit && await stat(hit.real).catch(() => null);
      if (info?.isDirectory()) { send(200, { exists: true, kind: 'dir', path: hit.real, name: path.basename(hit.real) }); return true; }
      if (!info?.isFile()) { send(404, { exists: false, error: '找不到这个文件' }); return true; }
      if (!await access(hit.real, constants.R_OK).then(() => open(hit.real, 'r')).then(fh => fh.close()).then(() => true, () => false)) { send(403, { exists: true, error: '读不了这个文件：没有权限，或正被别的程序占着' }); return true; }
      const ext = path.extname(hit.real).toLowerCase(), name = path.basename(hit.real);
      // 图和 PDF 的地址带上文件版本：同名文件被盖成新的，再看不会拿到旧的
      const stamped = hit.rawUrl && `${hit.rawUrl}${hit.rawUrl.includes('?') ? '&' : '?'}v=${Math.round(info.mtimeMs)}-${info.size}`;
      if (url.searchParams.get('raw') === '1') {
        const type = TYPES[ext] || (TEXTY.test(hit.real) || !ext ? 'text/plain; charset=utf-8' : 'application/octet-stream');
        const headers = { 'Content-Type': type, 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff', 'Content-Length': info.size, 'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(name)}` };
        if (/svg|html|xml/i.test(type)) headers['Content-Security-Policy'] = sandboxCsp(remote);
        streamFile(hit.real, res, 200, headers, info.size);
        return true;
      }
      if (IMAGE_EXT.has(ext)) {
        send(200, { exists: true, kind: 'image', path: hit.real, name, ext, size: info.size, rawUrl: stamped });
        return true;
      }
      if (ext === '.pdf') {
        send(200, { exists: true, kind: 'pdf', path: hit.real, name, ext, size: info.size, rawUrl: stamped });
        return true;
      }
      const type = TYPES[ext] || (TEXTY.test(hit.real) || !ext ? 'text/plain; charset=utf-8' : 'application/octet-stream');
      if (/^(audio|video)\//.test(type) && stamped) { send(200, { exists: true, kind: type.slice(0, 5), path: hit.real, name, ext, size: info.size, rawUrl: stamped }); return true; }
      if ((type.startsWith('text/') && (ext || !await looksBinary(hit.real))) || type.startsWith('application/json')) {
        const { text, truncated } = await textHead(hit.real);
        const kind = (ext === '.md' || ext === '.markdown') ? 'markdown' : 'code';
        send(200, { exists: true, kind, path: hit.real, dir: path.dirname(hit.real), name, ext, size: info.size, text, truncated, lines: hit.lines, rawUrl: hit.rawUrl });
        return true;
      }
      send(200, { exists: true, kind: 'binary', path: hit.real, name, ext, size: info.size, rawUrl: hit.rawUrl });
      return true;
    }
    const m = /^\/raw\/([^/]+)\/(.*)$/.exec(url.pathname);
    if (!m) return false;
    let id, rel; try { id = decodeURIComponent(m[1]); rel = decodeURIComponent(m[2]); } catch { send(400, { error: '地址不对' }); return true; }
    id = await idOf(id);
    let at = await inside(id, rel, { fallback: true });
    // 目录：给里面的 index.html
    if (at && (await stat(at.real).catch(() => null))?.isDirectory()) { if (!url.pathname.endsWith('/')) { res.writeHead(302, { Location: `${url.pathname}/` }); res.end(); return true; } at = await inside(id, path.join(rel, 'index.html'), { fallback: true }); }
    const info = at && await stat(at.real).catch(() => null);
    if (!info?.isFile()) {
      // 浏览器直接打开的页面（右栏项目界面）还没生成：给一张说明页，文件出现后自己换成真页面；接口、资源照旧回 JSON 404
      if (/text\/html/.test(req.headers.accept || '') && (/\.html?$/i.test(rel) || url.pathname.endsWith('/'))) {
        const node = await tree.find(id);
        const want = /\.html?$/i.test(rel) ? rel : path.posix.join(rel, 'index.html');
        // 模板给了默认空白页（tab 的 empty）：先给它，也带上「文件有了就换真页面」
        const tab = (node?.tabs || node?.ui || []).find(u => u.emptyFile && decodeURIComponent(u.url.replace(/[?#].*$/, '')) === `/raw/${id}/${want}`);
        const blankFile = tab && await insideOf(tab.emptyFile, [node.templateDir, node.dir]);   // 软链指到外面的不给
        const blank = blankFile && (await readFile(blankFile, 'utf8').catch(() => '')).replaceAll('{{name}}', esc(node.name));
        const shown = node?.name || id, SWAP = swap(shown);
        res.writeHead(blank ? 200 : 404, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache', 'X-Catbox-Missing': '1', 'X-Catbox-Name': encodeURIComponent(shown) });
        res.end(blank ? (/<\/body>/i.test(blank) ? blank.replace(/<\/body>/i, `${SWAP}</body>`) : blank + SWAP) : missingPage(shown, want));
        return true;
      }
      send(404, { error: '没有这个文件' });
      return true;
    }
    const type = typeOf(at.real), page = /html|xml/i.test(type) && !/svg/i.test(type), strict = page && (strictRel(path.relative(at.top, at.real).split(path.sep).join('/')) || await strictReal(at.real));
    if (page && (strict || !await isOwnPage(at.real))) {
      const name = path.basename(at.real), more = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
      if (inFrame(req)) { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'X-Catbox-Missing': '1', ...more }); res.end(framedPage(name)); return true; }
      if (!strict) { res.writeHead(302, { Location: `${outPages.issue(at.real, { remote, deviceId })}${url.search}`, ...more }); res.end(); return true; }
    }
    if (id === 'catbox' && code.catbox && !strict && /^tabs[\\/][^\\/]+[\\/]index\.html$/.test(path.relative(await realpath(code.catbox).catch(() => code.catbox), at.real))) {
      const [html, js] = await Promise.all([readFile(at.real, 'utf8').catch(() => null), healOf(code.catbox)]);
      if (html != null) {
        const body = Buffer.from(healed(html, js)), tag = `W/"${createHash('sha1').update(body).digest('base64url').slice(0, 20)}"`;
        const head = { ETag: tag, 'Content-Type': typeOf(at.real), 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' };
        if (sameTag(req, tag)) { res.writeHead(304, head); res.end(); return true; }
        res.writeHead(200, { ...head, 'Content-Length': body.length }); res.end(req.method === 'HEAD' ? undefined : body);
        return true;
      }
    }
    // 外面来的网页 304 也带上隔离的头，不然浏览器会拿默认的头换掉存着的。
    // SVG 不管放在哪都当图片：待办配图、下载的附件、解开的包里都可能是外面来的，直接打开时一样不许跑
    sendFrom(req, res, at.real, info, /svg/i.test(type) || strict ? { 'Content-Security-Policy': sandboxCsp(remote) } : {});
    return true;
  }
  const typeOf = real => { const ext = path.extname(real).toLowerCase(); return TYPES[ext] || (TEXTY.test(real) || !ext ? 'text/plain; charset=utf-8' : 'application/octet-stream'); };
  function sendFrom(req, res, real, info, more = {}) {
    // 视频、音频要能拖进度：支持分段取
    // 没变的不重发
    const tag = `W/"${info.size.toString(36)}-${Math.round(info.mtimeMs * 1000).toString(36)}"`;
    // 续传带着 If-Range：文件换过了就给整份，不然新的一截会接在旧的后面
    const since = req.headers['if-range'], range = since && since !== tag ? null : /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
    if (!range && sameTag(req, tag)) { res.writeHead(304, { ETag: tag, 'Cache-Control': 'no-cache', ...more }); res.end(); return; }
    const head = { ETag: tag, 'Content-Type': typeOf(real), 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff', 'Accept-Ranges': 'bytes', ...more };
    if (range && (range[1] || range[2])) {
      const start = range[1] ? Number(range[1]) : Math.max(0, info.size - Number(range[2])), end = range[1] && range[2] ? Math.min(Number(range[2]), info.size - 1) : info.size - 1;
      if (start > end || start >= info.size) { res.writeHead(416, { 'Content-Range': `bytes */${info.size}` }); res.end(); return; }
      streamFile(real, res, 206, { ...head, 'Content-Range': `bytes ${start}-${end}/${info.size}`, 'Content-Length': end - start + 1 }, end + 1, start);
      return;
    }
    streamFile(real, res, 200, { ...head, 'Content-Length': info.size }, info.size);
  }
  // 只发到 until：文件正在变长（日志、下载中的）时，发出去的不能比说好的长度多
  function streamFile(file, res, status, headers, until, start = 0) {
    if (until <= start) { res.writeHead(status, headers); res.end(); return; }
    sendFile(res, file, { status, headers, start, end: until - 1, onMissing: () => { res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify({ error: '文件读不了' })); } });
  }
  return { handle, list, scopesOf, inside, offlineFiles, outPages, isOwnPage };
}
