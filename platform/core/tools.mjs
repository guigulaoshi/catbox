// 工具清单（platform/tools.json）：平台和模板要用的外部工具（ffmpeg、浏览器、adb、Playwright……）怎么判断装好了、各系统怎么装、多大、谁在用。
// 模板在 template.json 用 requiresTools 声明（["ffmpeg", { "id": "chrome", "optional": true }]）；必须的缺了，外壳打开这段对话的页面先换成「需要工具」页。
// 装：清单里能直接跑的（brew、winget、npm 这类不用密码的）平台在后台跑，日志写 logs/tools-<编号>.log；要密码或手动下载的（user）只给用户看命令。
// CatBox 自己管的（managed，装在 tools/<编号>/）能在「开发 › 依赖」删；系统装的只装不删。只读接口不发事件，装好、删掉才发 tools 事件。
import { closeSync, existsSync, fstatSync, openSync, readdirSync, readFileSync, readSync } from 'node:fs';
import { mkdir, readdir, rm, writeFile, open } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readJson, writeJson } from '../lib/agent/jsonfile.mjs';
import { findCommand, osKey, spawnShell, withNode, withPath } from '../lib/os.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
export const REGISTRY = path.join(here, '..', 'tools.json');
// 几百兆以上的：Agent 用 ensure 装之前先问用户
export const ASK_MB = 300;
// 平台自己跑命令装上的记在数据目录里：「存储」靠它分清哪些系统工具是 CatBox 装的
const INSTALLED = 'tools-installed.json';
const ID_OK = /^[a-z0-9][a-z0-9-]{0,40}$/;
const HOMEBREW = '/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"';

export function loadRegistry(file = REGISTRY) {
  try { return (JSON.parse(readFileSync(file, 'utf8')).tools || []).filter(t => t && ID_OK.test(t.id)); } catch { return []; }
}
// requiresTools 两种写法统一成 [{ id, optional }]
export function normRequires(list) {
  return (Array.isArray(list) ? list : []).map(x => (typeof x === 'string' ? { id: x, optional: false } : x && typeof x === 'object' && typeof x.id === 'string' ? { id: x.id, optional: !!x.optional } : null)).filter(x => x && ID_OK.test(x.id));
}
// Playwright 放浏览器的地方：PLAYWRIGHT_BROWSERS_PATH，不给按系统
export function playwrightCache({ env = process.env, home = homedir(), platform = process.platform } = {}) {
  if (env.PLAYWRIGHT_BROWSERS_PATH) return env.PLAYWRIGHT_BROWSERS_PATH;
  const os = osKey(platform);
  if (os === 'mac') return path.join(home, 'Library/Caches/ms-playwright');
  if (os === 'win') return path.join(env.LOCALAPPDATA || path.join(home, 'AppData/Local'), 'ms-playwright');
  return path.join(home, '.cache/ms-playwright');
}

// 日志末尾最后一行「<词> …」后面写的：装的脚本用 progress 报进度、用 why 写没装上的原因
function lastOf(log, word) {
  let s = '';
  try { const fd = openSync(log, 'r'); try { const { size } = fstatSync(fd), buf = Buffer.alloc(Math.min(size, 4096)); readSync(fd, buf, 0, buf.length, size - buf.length); s = buf.toString('utf8'); } finally { closeSync(fd); } } catch { return ''; }
  return s.split(/\r?\n/).findLast(l => l.startsWith(`${word} `))?.slice(word.length + 1).trim() || '';
}

export function createTools({ registry = REGISTRY, toolsDir, home, templatesDir = '', templateManifest = async () => null, nodes = async () => [], env = process.env, platform = process.platform, run = spawnShell, onChange = () => {}, ttl = 30e3, now = Date.now } = {}) {
  const os = osKey(platform), userHome = homedir();
  const list0 = () => (Array.isArray(registry) ? registry : loadRegistry(registry));
  const fill = s => String(s)
    .replaceAll('{tools}', toolsDir || path.join(userHome, 'CatBox', 'tools'))
    .replaceAll('{home}', userHome)
    .replaceAll('{platform}', path.dirname(REGISTRY))
    .replaceAll('{pwcache}', playwrightCache({ env, home: userHome, platform }))
    .replace(/\{([A-Za-z()0-9_]+)\}/g, (m, k) => env[k] || m);
  const pathEnv = () => withPath({ ...env });
  // 一条路径在不在；末尾是 * 的按前缀找目录里的项
  const there = p => {
    const f = fill(p);
    if (/\{[^}]+\}/.test(f)) return false;
    if (!f.endsWith('*')) return existsSync(f);
    const dir = path.dirname(f), pre = path.basename(f).slice(0, -1);
    try { return readdirSync(dir).some(n => n.startsWith(pre)); } catch { return false; }
  };
  const groupOk = (g, e) => (g.bins || []).some(b => findCommand(b, e)) || [...(g.paths?.all || []), ...(g.paths?.[os] || [])].some(there);
  const installed = t => { const e = pathEnv(); return (t.check || []).length > 0 && t.check.every(g => groupOk(g, e)); };
  // 这台机器上怎么装：auto 平台能直接跑；user 要交给用户（要密码、要手动下载，或缺 brew / winget）
  function recipe(t) {
    const r = t.install?.[os] || t.install?.all;
    if (!r) return { how: 'none' };
    if (r.user) return { how: 'user', text: r.user };
    if (r.needs && !findCommand(r.needs, pathEnv())) {
      if (r.needs === 'brew') return { how: 'user', text: HOMEBREW, then: fill(r.run), why: 'brew' };
      return { how: 'user', text: fill(r.run), why: r.needs };
    }
    return { how: 'auto', run: fill(r.run) };
  }

  const jobs = new Map();   // 编号 → { state: 'running' | 'failed', log, error, at }
  let cache = null;
  // 谁在用：模板（有对话在用它的算在用）加清单里写的平台功能
  async function users() {
    const ids = templatesDir ? (await readdir(templatesDir, { withFileTypes: true }).catch(() => [])).filter(e => !e.name.startsWith('.') && (e.isDirectory() || e.isSymbolicLink())).map(e => e.name) : [];
    const all = await nodes().catch(() => []);
    const out = [];
    for (const id of ids) {
      const info = await templateManifest(id).catch(() => null);
      const need = normRequires(info?.config?.requiresTools);
      if (!need.length) continue;
      const cfg = info.config || {};
      out.push({ id, name: String(cfg.name || id), en: String(cfg.en?.name || cfg.name || id), need, chats: all.filter(n => n.template === id).map(n => n.id) });
    }
    return out;
  }
  async function list({ fresh = false } = {}) {
    if (!fresh && cache && now() - cache.at < ttl) return cache.items;
    const tpls = await users();
    const items = list0().map(t => {
      const by = tpls.filter(u => u.need.some(n => n.id === t.id));
      const job = jobs.get(t.id);
      const rec = recipe(t);
      const platformUse = (t.usedBy || []).map(u => ({ kind: 'platform', name: u.name, en: u.en || u.name }));
      const templateUse = by.map(u => ({ kind: 'template', id: u.id, name: u.name, en: u.en, optional: u.need.find(n => n.id === t.id).optional, chats: u.chats.length }));
      return {
        id: t.id, name: t.name, use: t.use, en: t.en || {}, size: Number(t.size) || 0, managed: !!t.managed,
        installed: installed(t),
        // 能删：是 CatBox 自己装进 tools/ 的那份（别处装的同名工具不算）
        removable: !!t.managed && existsSync(path.join(fill('{tools}'), t.id)),
        state: job?.state || '', error: job?.error || '', log: job ? path.relative(home, job.log) : '',
        install: rec.how === 'auto' ? { how: 'auto' } : rec,
        usedBy: [...platformUse, ...templateUse],
        idle: !platformUse.length && !templateUse.some(u => u.chats > 0),
      };
    });
    cache = { at: now(), items };
    return items;
  }
  const refresh = async () => { const before = JSON.stringify(cache?.items || null); const items = await list({ fresh: true }); if (JSON.stringify(items) !== before) onChange(); return items; };
  // 正在装的，进度从日志里现读（装的脚本自己打「progress N」）；不进缓存
  const live = items => items.map(t => { const job = jobs.get(t.id), n = job?.state === 'running' ? lastOf(job.log, 'progress') : ''; return n ? { ...t, progress: Number(n) } : t; });
  // 点名的几样里还没装的（语音输入缺什么由对话页点名）
  const missingOf = async ids => (await list({ fresh: true })).filter(t => ids.includes(t.id) && !t.installed);
  // 一段对话要的工具里，还没装的（必须的）
  async function missingFor(chatId) {
    const n = (await nodes().catch(() => [])).find(x => x.id === chatId);
    if (!n?.template) return [];
    const info = await templateManifest(n.template).catch(() => null);
    const need = normRequires(info?.config?.requiresTools).filter(x => !x.optional).map(x => x.id);
    if (!need.length) return [];
    return (await list()).filter(t => need.includes(t.id) && !t.installed);
  }

  async function install(id) {
    const t = list0().find(x => x.id === id);
    if (!t) throw Object.assign(new Error('清单里没有这个工具'), { status: 404 });
    if (installed(t)) return { ok: true, already: true };
    if (jobs.get(id)?.state === 'running') return { ok: true, running: true, done: jobs.get(id).done };
    const rec = recipe(t);
    if (rec.how !== 'auto') throw Object.assign(new Error('这台电脑上要用户自己装'), { status: 409, install: rec });
    // 先占上「正在装」再 await：同一工具连点两次不会起两个安装进程
    const logDir = path.join(home, 'logs'), log = path.join(logDir, `tools-${id}.log`);
    let resolve; const done = new Promise(r => { resolve = r; });   // 占上时就有：后来的也等得到这一次装完
    const job = { state: 'running', log, error: '', at: now(), done };
    jobs.set(id, job);
    let fh;
    try {
      await mkdir(logDir, { recursive: true });
      if (t.managed) await mkdir(path.join(fill('{tools}'), id), { recursive: true });
      fh = await open(log, 'w');
    } catch (e) { jobs.delete(id); resolve(false); throw e; }
    cache = null; onChange();
    let settled = false;
    const finish = async ok => {
      if (settled) return;
      settled = true;
      await fh.close().catch(() => {});
      cache = null; onChange(); resolve(ok);
    };
    let child;
    try {
      child = run(rec.run, { env: withNode(pathEnv(), path.join(home, 'run', 'bin')), stdio: ['ignore', fh.fd, fh.fd], windowsHide: true });
    } catch (e) {
      Object.assign(job, { state: 'failed', error: String(e?.message || e) });
      void finish(false);
      return { ok: true, started: true, done };
    }
    child.on('error', e => {
      Object.assign(job, { state: 'failed', error: String(e?.message || e) });
      void finish(false);
    });
    child.on('exit', async code => {
      if (settled) return;
      if (code === 0 && installed(t)) {
        jobs.delete(id);
        const record = path.join(home, INSTALLED);
        await writeJson(record, { ...await readJson(record, {}), [id]: { at: now(), run: rec.run } }).catch(() => {});
        if (t.managed) await writeFile(path.join(fill('{tools}'), id, 'tool.json'), `${JSON.stringify({ name: t.name, kind: 'tool', use: t.use }, null, 2)}\n`).catch(() => {});
      } else Object.assign(job, { state: 'failed', error: job.error || lastOf(log, 'why') || (code === 0 ? '装完了但还是找不到' : `退出码 ${code}`) });
      await finish(!jobs.has(id));
    });
    return { ok: true, started: true, done };
  }
  async function remove(id) {
    const t = list0().find(x => x.id === id);
    if (!t) throw Object.assign(new Error('清单里没有这个工具'), { status: 404 });
    if (!t.managed) throw Object.assign(new Error('系统装的工具不在这里删'), { status: 409 });
    const dir = path.join(fill('{tools}'), id);
    if (path.dirname(dir) !== path.resolve(fill('{tools}'))) throw Object.assign(new Error('位置不对'), { status: 400 });
    if (!existsSync(dir)) throw Object.assign(new Error('不是装在 CatBox 里的，在这里删不掉'), { status: 409 });
    await rm(dir, { recursive: true, force: true });
    cache = null; onChange();
    return { ok: true };
  }

  async function listFor(chatId) {
    const all = await list();
    if (!chatId || chatId === 'catbox') return { tools: all, scoped: false };
    const n = (await nodes().catch(() => [])).find(x => x.id === chatId);
    if (!n?.template) return { tools: [], scoped: true };
    const info = await templateManifest(n.template).catch(() => null);
    const need = normRequires(info?.config?.requiresTools);
    if (!need.length) return { tools: [], scoped: true };
    const byId = new Map(all.map(t => [t.id, t]));
    const tools = need.map(r => (byId.has(r.id) ? { ...byId.get(r.id), optional: !!r.optional } : null)).filter(Boolean);
    return { tools, scoped: true };
  }

  async function handle({ req, url, send, body }) {
    if (req.method === 'GET' && url.pathname === '/api/tools') {
      const id = String(url.searchParams.get('id') || '');
      const res = await listFor(id);
      send(200, { ...res, os, askMb: ASK_MB });
      return true;
    }
    if (req.method === 'GET' && url.pathname === '/api/tools/missing') {
      const named = String(url.searchParams.get('tools') || '').split(',').filter(Boolean);
      send(200, { missing: live(named.length ? await missingOf(named) : await missingFor(String(url.searchParams.get('id') || ''))) });
      return true;
    }
    if (req.method === 'POST' && /^\/api\/tools\/(install|remove|refresh)$/.test(url.pathname)) {
      // 试用版和测试另起的一套用的是同一个工具目录：装可以，删不行（删了正在用的那份也没了）
      if (env.CATBOX_STAGING && url.pathname.endsWith('remove')) { send(403, { error: '试用版不删共用的东西' }); return true; }
      const j = await body();
      try {
        if (url.pathname.endsWith('refresh')) { await refresh(); send(200, {}); return true; }
        const r = url.pathname.endsWith('install') ? await install(String(j.id || '')) : await remove(String(j.id || ''));
        const { done: _d, ...out } = r; send(200, out);
      } catch (e) { send(e.status || 500, { error: String(e.message || e).slice(0, 200), ...(e.install ? { install: e.install } : {}) }); }
      return true;
    }
    return false;
  }
  return { list, refresh, missingFor, install, remove, recipe: id => recipe(list0().find(x => x.id === id) || {}), handle, os };
}

