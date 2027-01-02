// 模板与技能管理：
//   ~/CatBox/templates/<名>/：模板（template.json + SKILL.md + 私有 skills/ + compat/），挂载到对话时把 SKILL.md 与私有技能按对话隔离软链。
//   ~/CatBox/skills/<名>/：全局共享工具技能（必含 SKILL.md），统一同步软链到 ~/.claude/skills、~/.codex/skills、~/.gemini/skills。
// GET /api/templates → 列出全部模板（含 requires（上级模板编号的数组）/ suggests / limit / tabs）；
// GET /api/skills → 列出全部模板与共享技能；
// POST /api/skills/sync → 同步共享技能软链到三家 Agent（主服务开机和技能目录变了时也自动同步）；
// POST /api/skills/remove → 把共享技能目录挪进废纸篓并清掉三家软链。
import { lstat, mkdir, readdir, readFile, readlink, realpath, stat, unlink, writeFile } from 'node:fs/promises';
import { sandboxCsp } from '../lib/csp.mjs';
import { linkDir } from '../lib/os.mjs';
import { moveToTrash, trashDir } from '../lib/trash.mjs';
import { homedir } from 'node:os';
import path from 'node:path';
import { readJson } from '../lib/agent/jsonfile.mjs';
import { etagOf, sameTag } from '../lib/slim.mjs';
import { claudeDir, codexDir } from '../lib/agent/dirs.mjs';
import { templateWatch } from './template-check.mjs';

const ID_OK = /^(?!\.{1,2}$)[A-Za-z0-9._-]{1,80}$/;   // . 和 .. 不是编号：拼进路径就跑到技能目录外面
const ICON_TYPES = { '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.ico': 'image/x-icon' };
const AGENTS = [
  ['claude', '.claude/skills'],
  ['codex', '.codex/skills'],
  ['gemini', '.gemini/skills'],
];

// 解析 SKILL.md 顶部的 YAML frontmatter（name / description）
export function parseSkillFrontmatter(text = '') {
  const m = String(text).replace(/^\uFEFF/, '').match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!m) return { name: '', description: '' };
  let name = '', description = '', inDesc = false;
  const descLines = [];
  for (const line of m[1].split(/\r?\n/)) {
    if (inDesc) {
      if (/^[ \t]+/.test(line) || !line.trim()) { descLines.push(line.trim()); continue; }
      inDesc = false;
    }
    const kv = line.match(/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
    if (!kv) continue;
    const key = kv[1], val = kv[2].trim();
    if (key === 'name') name = val.replace(/^["']|["']$/g, '').trim();
    else if (key === 'description') {
      if (val === '|' || val === '>' || val === '|-' || val === '>-') { inDesc = true; }
      else description = val.replace(/^["']|["']$/g, '').trim();
    }
  }
  if (!description && descLines.length) description = descLines.filter(Boolean).join(' ');
  return { name, description };
}

async function dirSize(dir, depth = 0) {
  if (depth > 10) return 0;
  let total = 0;
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const e of entries) {
    if (e.name === '.git') continue;
    const p = path.join(dir, e.name);
    const st = await lstat(p).catch(() => null);
    if (!st || st.isSymbolicLink()) continue;
    if (st.isDirectory()) total += await dirSize(p, depth + 1);
    else total += st.size || 0;
  }
  return total;
}

// 上级模板：requires 写一个编号或一组编号（几种上级都行），不写放哪都行
export const requiresOf = cfg => normList(cfg?.requires);
const normList = v => (Array.isArray(v) ? v : (typeof v === 'string' && v.trim() ? [v] : [])).map(s => String(s || '').trim()).filter(Boolean);

export function createSkills({ skillsDir, templatesDir = '', selfDir = '', bundleDir = '', tree = null, home = homedir(), trash = trashDir(), onChange = () => {}, onTemplate = null, quietMs = 60e3, ownsAgents = true }) {
  const tplDir = templatesDir || '';
  const watchTemplate = onTemplate ? templateWatch({ onTemplate, quietMs }) : () => {};
  const moved = { claude: claudeDir, codex: codexDir };
  const agentRoots = () => AGENTS.map(([id, rel]) => [id, moved[id] ? path.join(moved[id](home), 'skills') : path.join(home, rel)]);
  const chatSkillSyncSeen = new Map();

  async function resolveIcon(dir, rel) {
    const candidate = typeof rel === 'string' && rel.trim() ? rel.trim() : 'icon.svg';
    const top = await realpath(dir).catch(() => '');
    const real = top && await realpath(path.join(top, candidate)).catch(() => '');
    if (!real) return '';
    const allowed = [top, ...await Promise.all([tplDir, skillsDir].filter(Boolean).map(d => realpath(d).catch(() => '')))].filter(Boolean);
    if (!allowed.some(root => real === root || real.startsWith(root + path.sep))) return '';
    return (await stat(real).then(s => s.isFile(), () => false)) ? real : '';
  }

  // 图标地址带上版本号：没换图标，设备上存着的就一直能用
  const iconUrl = async (file, url) => (file ? `${url}?v=${Math.round((await stat(file).catch(() => null))?.mtimeMs || 0)}` : '');
  async function readTemplateAt(dir, id, urlPrefix = '/api/templates/icon') {
    const isDir = await stat(dir).then(s => s.isDirectory(), () => false);
    if (!isDir) return null;
    const skillMd = path.join(dir, 'SKILL.md');
    const hasMd = await stat(skillMd).then(s => s.isFile(), () => false);
    const cfg = await readJson(path.join(dir, 'template.json'), null);
    const config = cfg && typeof cfg === 'object' && !Array.isArray(cfg) ? cfg : null;
    const iconFile = await resolveIcon(dir, config?.icon);
    const icon = await iconUrl(iconFile, `${urlPrefix}/${encodeURIComponent(id)}`);
    const privRoot = path.join(dir, 'skills');
    const privEntries = await readdir(privRoot, { withFileTypes: true }).catch(() => []);
    const privateSkills = [];
    for (const e of privEntries) {
      if (e.name.startsWith('.') || !ID_OK.test(e.name) || (!e.isDirectory() && !e.isSymbolicLink())) continue;
      const pdir = path.join(privRoot, e.name);
      if (await stat(pdir).then(s => s.isDirectory(), () => false)) privateSkills.push({ id: e.name, dir: pdir });
    }
    const requiresSkills = Array.isArray(config?.requiresSkills) ? config.requiresSkills.filter(s => typeof s === 'string' && ID_OK.test(s)) : [];
    return { id, kind: 'template', dir, skillMd: hasMd ? skillMd : '', config, icon, iconFile, privateSkills, requiresSkills };
  }

  async function templateManifest(id) {
    if (!ID_OK.test(String(id || ''))) return null;
    if (tplDir) {
      const hit = await readTemplateAt(path.join(tplDir, id), id, '/api/templates/icon');
      if (hit) { watchTemplate(id, hit.dir); return hit; }
    }
    return null;
  }

  async function manifest(id) {
    if (!ID_OK.test(String(id || ''))) return null;
    const fromTpl = await templateManifest(id);
    if (fromTpl) return fromTpl;
    const dir = path.join(skillsDir, id);
    const isDir = await stat(dir).then(s => s.isDirectory(), () => false);
    if (!isDir) return null;
    const skillMd = path.join(dir, 'SKILL.md');
    const hasMd = await stat(skillMd).then(s => s.isFile(), () => false);
    const iconFile = await resolveIcon(dir);
    const icon = await iconUrl(iconFile, `/api/skills/icon/${encodeURIComponent(id)}`);
    return { id, kind: 'tool', dir, skillMd: hasMd ? skillMd : '', config: null, icon, iconFile, privateSkills: [], requiresSkills: [] };
  }

  // 把对话所用模板自带的 SKILL.md 与私有 skills/ 按对话隔离软链到对话本地 .{claude,codex,gemini,agents}/skills/
  async function syncChatSkills(chatDir, templateIds = []) {
    const ids = Array.isArray(templateIds) ? templateIds.filter(Boolean) : (templateIds ? [String(templateIds)] : []);
    if (!tplDir || !chatDir) return;
    const absChat = path.resolve(chatDir);
    // 对话目录还不在（比如 list 列出来、还没建目录的视频）就不同步，免得凭空建出只有技能软链的空文件夹
    if (!(await stat(absChat).then(st => st.isDirectory(), () => false))) return;
    // 从没挂过技能、现在也没模板的对话不用扫
    if (!ids.length && !chatSkillSyncSeen.has(absChat)) return;
    const desired = new Map();
    for (const tid of ids) {
      const info = await templateManifest(tid).catch(() => null);
      if (!info) continue;
      if (info.skillMd) desired.set(info.id, info.dir);
      for (const ps of info.privateSkills || []) desired.set(ps.id, ps.dir);
    }
    // 要挂的东西没变就不重做：模板加了、删了技能，换了模板、撤了模板都算变了
    const key = [...desired].map(([id, dir]) => `${id}=${dir}`).sort().join('|');
    const prev = chatSkillSyncSeen.get(absChat);
    if (prev?.key === key) return prev.job;
    const job = (async () => {
      const realTplRoot = await realpath(tplDir).catch(() => path.resolve(tplDir));
      for (const rel of ['.claude/skills', '.codex/skills', '.gemini/skills', '.agents/skills']) {
        const targetRoot = path.join(chatDir, rel);
        await mkdir(targetRoot, { recursive: true }).catch(() => {});
        const realTargetRoot = await realpath(targetRoot).catch(() => targetRoot);
        for (const e of await readdir(targetRoot, { withFileTypes: true }).catch(() => [])) {
          if (!e.isSymbolicLink()) continue;
          const p = path.join(targetRoot, e.name);
          const raw = await readlink(p).catch(() => '');
          const resolved = raw ? path.resolve(targetRoot, raw) : '';
          const realT = await realpath(p).catch(() => resolved);
          const underTpl = resolved.startsWith(realTplRoot + path.sep) || realT.startsWith(realTplRoot + path.sep);
          // 指向 CatBox 里已经不在的目录（比如改名前的 apps/、bases/）的断链也收掉
          const broken = !!resolved && !(await stat(p).catch(() => null)) && [realTplRoot, path.resolve(tplDir)].some(r => resolved.startsWith(path.dirname(r) + path.sep));
          if ((underTpl || broken) && !desired.has(e.name)) await unlink(p).catch(() => {});
        }
        for (const [sid, sdir] of desired) {
          const dst = path.join(targetRoot, sid);
          const lst = await lstat(dst).catch(() => null);
          if (lst) {
            if (!lst.isSymbolicLink()) continue;
            const cur = await realpath(dst).catch(e => (e.code === 'ENOENT' ? '' : '读不了'));
            const want = await realpath(sdir).catch(() => sdir);
            if (cur === want) continue;
            await unlink(dst).catch(() => {});
          }
          const relTarget = path.relative(realTargetRoot, await realpath(sdir).catch(() => sdir));
          await linkDir(relTarget || sdir, dst).catch(() => {});
        }
      }
    })();
    chatSkillSyncSeen.set(absChat, { key, job });
    return job;
  }

  async function templates() {
    watchTemplate.sweep?.();
    const nodes = tree ? await tree.nodes().catch(() => []) : [];
    const out = [];
    if (tplDir) {
      const entries = await readdir(tplDir, { withFileTypes: true }).catch(() => []);
      for (const e of entries.filter(x => !x.name.startsWith('.') && ID_OK.test(x.name) && (x.isDirectory() || x.isSymbolicLink())).sort((a, b) => a.name.localeCompare(b.name, 'zh'))) {
        const info = await templateManifest(e.name).catch(() => null);
        if (!info || !info.config) continue;
        const md = info.skillMd ? await readFile(info.skillMd, 'utf8').catch(() => '') : '';
        const fm = parseSkillFrontmatter(md);
        const size = await dirSize(info.dir);
        const cfg = info.config;
        const chats = nodes.filter(n => n.template === info.id).map(n => ({ id: n.id, name: n.name }));
        out.push({
          id: info.id,
          name: String(cfg.name || fm.name || info.id),
          description: String(cfg.description || fm.description || ''),
          kind: 'template',
          icon: info.icon,
          dir: info.dir,
          hasSkillMd: !!md,
          requires: requiresOf(cfg),
          suggests: normList(cfg.suggests),
          requiresTemplates: normList(cfg.requiresTemplates),
          limit: Number(cfg.limit) > 0 ? Number(cfg.limit) : 0,
          childrenIn: typeof cfg.childrenIn === 'string' ? cfg.childrenIn : '',
          dirs: Array.isArray(cfg.dirs) ? cfg.dirs.map(String) : [],
          offlineDocs: (Array.isArray(cfg.offline?.docs) ? cfg.offline.docs : []).filter(d => typeof d?.path === 'string').map(d => ({ path: d.path, name: String(d.name || d.path) })),
          privateSkills: (info.privateSkills || []).map(x => x.id),
          requiresSkills: info.requiresSkills || [],
          size,
          linked: {},
          chats,
        });
      }
    }
    return out;
  }

  async function list() {
    const nodes = tree ? await tree.nodes().catch(() => []) : [];
    const roots = agentRoots();
    const out = await templates();
    const seenIds = new Set(out.map(x => x.id));
    // 全局共享技能（skills/）
    const entries = await readdir(skillsDir, { withFileTypes: true }).catch(() => []);
    const dirs = entries.filter(e => !e.name.startsWith('.') && ID_OK.test(e.name) && (e.isDirectory() || e.isSymbolicLink()));
    for (const e of dirs.sort((a, b) => a.name.localeCompare(b.name, 'zh'))) {
      const id = e.name;
      if (seenIds.has(id)) continue;
      const dir = path.join(skillsDir, id);
      const isDir = await stat(dir).then(s => s.isDirectory(), () => false);
      if (!isDir) continue;
      const real = await realpath(dir).catch(() => dir);
      const mdPath = path.join(dir, 'SKILL.md');
      const md = await readFile(mdPath, 'utf8').catch(() => '');
      const fm = parseSkillFrontmatter(md);
      const kind = 'tool';
      const name = String(fm.name || id);
      const description = String(fm.description || '');
      const iconFile = await resolveIcon(dir);
      const icon = await iconUrl(iconFile, `/api/skills/icon/${encodeURIComponent(id)}`);
      const size = await dirSize(dir);
      const linked = {};
      for (const [aid, aroot] of roots) {
        const linkPath = path.join(aroot, id);
        const target = await realpath(linkPath).catch(() => '');
        linked[aid] = target === real;
      }
      const chats = nodes
        .filter(n => n.template === id)
        .map(n => ({ id: n.id, name: n.name }));
      out.push({ id, name, description, kind, icon, dir, hasSkillMd: !!md, size, linked, chats });
    }
    return out;
  }

  // quiet：开机和技能目录变了时自动跑；什么都没新链、没清掉就不通知（不让对话白白重载）
  // 开机、热插拔、手动触发会撞在一起：排着队一次一个，不然两边同时建同一个链接，后建的抛错、剩下的技能就不链了
  let syncing = Promise.resolve();
  function sync(opts) {
    const run = syncing.catch(() => {}).then(() => syncNow(opts));
    syncing = run.catch(() => {});
    return run;
  }
  async function syncNow({ quiet = false } = {}) {
    const items = (await list()).filter(s => s.dir.startsWith(path.resolve(skillsDir) + path.sep) || path.dirname(s.dir) === path.resolve(skillsDir));
    const realSkillsRoot = await realpath(skillsDir).catch(() => path.resolve(skillsDir));
    let linkedCount = 0, cleanedCount = 0, madeCount = 0;
    for (const [, aroot] of agentRoots()) {
      await mkdir(aroot, { recursive: true });
      for (const e of await readdir(aroot, { withFileTypes: true }).catch(() => [])) {
        if (!e.isSymbolicLink()) continue;
        const p = path.join(aroot, e.name);
        const rawTarget = await readlink(p).catch(() => '');
        const resolved = rawTarget ? path.resolve(aroot, rawTarget) : '';
        const exists = await stat(p).then(() => true, e => e.code !== 'ENOENT');   // 别的读不了（Windows 上跟不过去的链接）不算断
        if (!exists && (resolved.startsWith(realSkillsRoot + path.sep) || resolved.startsWith(path.resolve(skillsDir) + path.sep))) {
          await unlink(p).catch(() => {});
          cleanedCount++;
        }
      }
      for (const s of items) {
        const dst = path.join(aroot, s.id);
        const lst = await lstat(dst).catch(() => null);
        if (lst) {
          if (!lst.isSymbolicLink()) continue;
          const cur = await realpath(dst).catch(e => (e.code === 'ENOENT' ? '' : '读不了'));
          const want = await realpath(s.dir).catch(() => s.dir);
          if (cur === want) { linkedCount++; continue; }
          if (cur) continue;
          await unlink(dst).catch(() => {});
        }
        await linkDir(s.dir, dst);
        linkedCount++; madeCount++;
      }
    }
    const out = { synced: linkedCount, cleaned: cleanedCount, skills: await list() };
    if (!quiet || madeCount || cleanedCount) Promise.resolve(onChange('技能同步')).catch(() => {});
    return { ...out, made: madeCount };
  }

  async function remove(id) {
    if (!ID_OK.test(String(id || ''))) throw new Error('技能编号不对');
    const dir = path.join(skillsDir, id);
    const exists = await lstat(dir).then(() => true, () => false);
    if (!exists) throw new Error('没有这个技能');
    const real = await realpath(dir).catch(() => dir);
    const to = await moveToTrash(dir, trash, { name: id });
    for (const [, aroot] of agentRoots()) {
      const dst = path.join(aroot, id);
      const lst = await lstat(dst).catch(() => null);
      if (!lst?.isSymbolicLink()) continue;
      const raw = await readlink(dst).catch(() => '');
      const resolved = raw ? path.resolve(aroot, raw) : '';
      if (resolved === dir || resolved === real) await unlink(dst).catch(() => {});
    }
    const out = { removed: id, trashed: to };
    Promise.resolve(onChange(`移除技能 ${id}`)).catch(() => {});
    return out;
  }

  // 「系统 › 文档 › 简介」：技能目录里可读的说明文件（SKILL.md 打头，其余 .md 按路径排）
  const SKIP_DIRS = new Set(['node_modules', 'vendor', 'test', 'tests', 'src', 'web', 'mobile', 'dist', 'build', 'skills', 'bin', 'scripts', 'schemas', 'tasks', 'health', 'media', 'crawl']);
  const SKIP_FILES = /^(LICENSE|THIRD_PARTY|CHANGELOG|CONTRIBUTING)/i;
  async function filesOf(dir) {
    const out = [];
    async function walk(d, depth) {
      for (const e of await readdir(d, { withFileTypes: true }).catch(() => [])) {
        if (e.name.startsWith('.') || out.length >= 60) continue;
        const p = path.join(d, e.name);
        if (e.isDirectory()) { if (depth < 2 && !SKIP_DIRS.has(e.name)) await walk(p, depth + 1); }
        else if (e.isFile() && /\.md$/i.test(e.name) && !SKIP_FILES.test(e.name)) out.push(path.relative(dir, p));
      }
    }
    await walk(dir, 0);
    return out.sort((a, b) => (a === 'SKILL.md' ? -1 : b === 'SKILL.md' ? 1 : a.localeCompare(b, 'zh')));
  }
  // src 写法：skill:<id>（skills/）、template:<id>（模板本身）、template:<模板>/<私有技能>、local:<对话>/<技能>
  async function srcDir(src) {
    const m = /^(skill|template|app|base|local):(.+)$/.exec(String(src || ''));
    if (!m || /[\\\x00-\x1f]/.test(m[2])) return '';
    const parts = m[2].split('/');
    const ok = m[1] === 'local' ? parts.every(x => x && x !== '.' && x !== '..') : parts.every(x => ID_OK.test(x));
    if (parts.length > 2 || !ok) return '';
    if (m[1] === 'skill') return parts.length === 1 ? path.join(skillsDir, parts[0]) : '';
    if (m[1] === 'template' || m[1] === 'app' || m[1] === 'base') {
      const info = await templateManifest(parts[0]);
      if (!info) return '';
      return parts.length === 1 ? info.dir : (info.privateSkills.find(x => x.id === parts[1])?.dir || '');
    }
    const node = (tree ? await tree.nodes().catch(() => []) : []).find(n => n.id === parts[0]);
    return node && parts.length === 2 ? path.join(node.dir, '.claude', 'skills', parts[1]) : '';
  }
  async function entry(src, dir, extra = {}) {
    const md = await readFile(path.join(dir, 'SKILL.md'), 'utf8').catch(() => '');
    const fm = parseSkillFrontmatter(md);
    const files = await filesOf(dir);
    if (!files.length) return null;
    return { src, name: String(extra.name || fm.name || path.basename(dir)), description: String(extra.description || fm.description || ''), from: extra.from || '', files };
  }
  // 一个对话用到的技能：沿继承链收集模板本身、模板私有技能、模板声明依赖的共享技能、以及对话自己 .claude/skills 下的实体目录
  async function forChat(id) {
    const nodes = tree ? await tree.nodes().catch(() => []) : [];
    const trail = [];
    for (let n = nodes.find(x => x.id === id); n; n = nodes.find(x => x.id === n.parent)) trail.unshift(n);
    if (!trail.length) throw new Error('没有这个对话');
    const out = [], seen = new Set();
    const push = async (src, dir, extra) => {
      if (seen.has(src)) return;
      seen.add(src);
      const real = await realpath(dir).catch(() => '');
      const it = real && await entry(src, real, extra);
      if (it) out.push(it);
    };
    for (const n of trail) {
      const globals = [];
      if (n.template && ID_OK.test(n.template)) {
        const t = await templateManifest(n.template);
        if (t) {
          const tname = String(t.config?.name || n.template);
          if (t.skillMd) await push(`template:${n.template}`, t.dir, { name: tname, description: t.config?.description, from: '模板' });
          for (const ps of t.privateSkills) await push(`template:${n.template}/${ps.id}`, ps.dir, { from: tname });
          globals.push(...t.requiresSkills);
        }
      }
      for (const sid of globals) if (typeof sid === 'string' && ID_OK.test(sid)) await push(`skill:${sid}`, path.join(skillsDir, sid), { from: '共享' });
      for (const e of await readdir(path.join(n.dir, '.claude', 'skills'), { withFileTypes: true }).catch(() => [])) {
        if (e.isDirectory() && !e.name.startsWith('.')) await push(`local:${n.id}/${e.name}`, path.join(n.dir, '.claude', 'skills', e.name), { from: '本对话' });
      }
    }
    return out;
  }
  async function readSkillFile(src, rel) {
    const dir = await srcDir(src);
    const root = dir && await realpath(dir).catch(() => '');
    const real = root && await realpath(path.join(root, String(rel || ''))).catch(() => '');
    if (!real || !real.startsWith(root + path.sep) || !/\.md$/i.test(real)) throw new Error('没有这份文件');
    const st = await stat(real);
    if (!st.isFile() || st.size > 1024 * 1024) throw new Error('没有这份文件');
    return { src, rel: path.relative(root, real), dir: path.dirname(real), text: await readFile(real, 'utf8') };
  }
  const shown = dir => { const h = homedir(); const d = path.resolve(dir); return d === h || d.startsWith(h + path.sep) ? `~${d.slice(h.length)}` : d; };
  // 简介 README：优先找开源根（oss/root，含 GitHub 同款配图与中英双版），其次找包根/模板根目录
  function readmeDirsFor(id, t) {
    if (id === 'catbox') {
      const dirs = [];
      for (const d of [selfDir && path.join(selfDir, 'oss', 'root'), bundleDir, selfDir]) {
        if (d && !dirs.includes(d)) dirs.push(d);
      }
      return dirs;
    }
    if (t?.dir) return [path.join(t.dir, 'oss', 'root'), t.dir];
    return [];
  }
  async function readmeDirsForRepo(repo) {
    const want = String(repo || '').trim();
    if (!want || !ID_OK.test(want)) return [];
    const bases = [selfDir];
    for (const parent of [tplDir, skillsDir]) {
      if (!parent) continue;
      for (const e of await readdir(parent, { withFileTypes: true }).catch(() => [])) {
        if (e.isDirectory() || e.isSymbolicLink()) bases.push(path.join(parent, e.name));
      }
    }
    for (const base of bases) {
      if (!base) continue;
      const m = await readJson(path.join(base, 'oss.json'), null);
      if (m?.repo === want) return [path.join(base, 'oss', 'root'), base];
    }
    return [];
  }
  async function findReadmeIn(dirs, lang = 'zh') {
    for (const dir of dirs) {
      const zhFile = path.join(dir, 'README.zh.md');
      const enFile = path.join(dir, 'README.md');
      const [hasZh, hasEn] = await Promise.all([
        stat(zhFile).then(s => s.isFile() && s.size <= 512 * 1024, () => false),
        stat(enFile).then(s => s.isFile() && s.size <= 512 * 1024, () => false),
      ]);
      if (!hasZh && !hasEn) continue;
      const pickZh = lang === 'en' ? !hasEn : hasZh;
      const file = pickZh ? 'README.zh.md' : 'README.md';
      const realDir = await realpath(dir).catch(() => dir);
      const text = await readFile(path.join(realDir, file), 'utf8').catch(() => '');
      if (!text.trim()) continue;
      return { file, dir: realDir, text, hash: etagOf(text), hasZh, hasEn, lang: pickZh ? 'zh' : 'en' };
    }
    return null;
  }
  async function findReadme(id, t, lang = 'zh') {
    return await findReadmeIn(readmeDirsFor(id, t), lang);
  }
  async function readReadme({ id = 'catbox', repo = '', lang = 'zh' } = {}) {
    const wantLang = lang === 'en' ? 'en' : 'zh';
    if (repo) {
      const cur = await findReadmeIn(await readmeDirsForRepo(repo), wantLang);
      if (!cur) throw new Error('没有这份说明');
      return cur;
    }
    const nodes = tree ? await tree.nodes().catch(() => []) : [];
    const n = nodes.find(x => x.id === id);
    if (!n) throw new Error('没有这段对话');
    const t = n.template ? await templateManifest(n.template) : null;
    const cur = await findReadme(id, t, wantLang);
    if (!cur) throw new Error('没有这份说明');
    return cur;
  }
  // baseHash：动笔时那份的 hash；这期间别处改过的不盖掉。不带的（旧页面）照存
  async function saveReadme(id, { repo = '', lang = 'zh', text = '', baseHash = '' } = {}) {
    const content = String(text ?? '');
    if (!content.trim()) throw new Error('内容不能为空');
    if (Buffer.byteLength(content, 'utf8') > 512 * 1024) throw new Error('文档太大');
    const cur = await readReadme({ id, repo, lang });
    if (baseHash && baseHash !== cur.hash) throw Object.assign(new Error('这份说明刚在别处改过，没存。你改的还在：先复制，点取消看新的再改'), { status: 409 });
    const target = path.join(cur.dir, cur.file);
    await writeFile(target, content, 'utf8');
    return await readReadme({ id, repo, lang: cur.lang });
  }
  async function viaOss(ossDir, rel, base) {
    const m = await readFile(path.join(ossDir, 'oss.json'), 'utf8').then(JSON.parse).catch(() => null);
    // oss.json 里的 from 都相对总目录（platform/、templates/ 的上一层）
    const top = await realpath(path.dirname(base)).catch(() => '');
    if (!top || !Array.isArray(m?.include)) return '';
    const hits = m.include.map(i => ({ to: String(i.to || '.').replace(/^\.\/?|\/$/g, ''), from: String(i.from || '') }))
      .filter(i => i.from && (!i.to || rel === i.to || rel.startsWith(`${i.to}/`)))
      .sort((a, b) => b.to.length - a.to.length);
    for (const i of hits) {
      const fromReal = await realpath(path.join(top, i.from)).catch(() => '');
      if (!fromReal || (fromReal !== top && !fromReal.startsWith(top + path.sep))) continue;
      const real = await realpath(path.join(fromReal, i.to ? rel.slice(i.to.length + 1) : rel)).catch(() => '');
      if (real && (real === fromReal || real.startsWith(fromReal + path.sep)) && await stat(real).then(st => st.isFile(), () => false)) return real;
    }
    return '';
  }
  async function inDirs(dirs, clean) {
    for (const dir of dirs) {
      const root = await realpath(dir).catch(() => '');
      if (!root) continue;
      const real = await realpath(path.join(root, clean)).catch(() => '');
      if (!real || !real.startsWith(root + path.sep)) continue;
      if (await stat(real).then(s => s.isFile(), () => false)) return real;
    }
    return '';
  }
  // README 里的图：按对话（id）找，或按导出仓库名（repo，发布页预览各仓库 README 用）找
  async function resolveAboutAsset(id, rel, repo = '') {
    const clean = String(rel || '').replace(/^\/+/, '');
    if (!clean || /[\\\x00-\x1f]/.test(clean) || clean.split('/').some(s => !s || s === '.' || s === '..')) return '';
    if (!ICON_TYPES[path.extname(clean).toLowerCase()]) return '';
    if (repo) {
      const dirs = await readmeDirsForRepo(repo);
      if (!dirs.length) return '';
      const base = dirs[1];
      return (await inDirs(dirs, clean)) || await viaOss(base, clean, base === selfDir ? selfDir : path.dirname(base));
    }
    const nodes = tree ? await tree.nodes().catch(() => []) : [];
    const n = nodes.find(x => x.id === id);
    if (!n) return '';
    const t = n.template ? await templateManifest(n.template) : null;
    const hit = await inDirs(readmeDirsFor(id, t), clean);
    if (hit) return hit;
    // README 里的路径照导出后的仓库写（图标这类只放一份的素材直接指过去）：在源码里看时按 oss.json 换回源码里的位置
    const ossDir = id === 'catbox' ? selfDir : t?.dir;
    return ossDir ? await viaOss(ossDir, clean, id === 'catbox' ? selfDir : (templatesDir || path.dirname(ossDir))) : '';
  }
  // 「系统 › 文档 › 简介」：这段对话用的模板是什么、有哪些页（各干什么）、专属于它的下级模板（各有哪些页）、跟这个模板有关的技能、以及 GitHub 同款 README。
  // 猫窝：平台自己是什么、能直接建的模板（不挂在别的模板下的）、全部共享技能（带三家装没装，能删）。
  async function about(id, { lang = 'zh' } = {}) {
    const nodes = tree ? await tree.nodes().catch(() => []) : [];
    const n = nodes.find(x => x.id === id);
    if (!n) throw new Error('没有这段对话');
    const all = id === 'catbox';
    const tid = n.template || '';
    const t = tid ? await templateManifest(tid) : null;
    const readme = await findReadme(id, t, lang);
    const head = { id: tid || (all ? 'catbox' : ''), name: t ? String(t.config?.name || tid) : n.name, description: t ? String(t.config?.description || '') : n.description || '', icon: t?.icon || n.icon || '', dir: t ? shown(t.dir) : '', missing: !!tid && !t };
    const tabs = (n.tabs || []).map(x => ({ name: x.name, description: x.description || '' }));
    const subs = [];
    for (const e of tplDir ? await readdir(tplDir, { withFileTypes: true }).catch(() => []) : []) {
      if (e.name.startsWith('.') || !ID_OK.test(e.name) || !(e.isDirectory() || e.isSymbolicLink())) continue;
      const x = await templateManifest(e.name).catch(() => null);
      const req = requiresOf(x?.config);
      if (!x?.config || (all ? req.length : !tid || !req.includes(tid))) continue;
      subs.push({ id: x.id, name: String(x.config.name || x.id), icon: x.icon || '', tabs: (Array.isArray(x.config.tabs) ? x.config.tabs : []).filter(y => y?.name).map(y => String(y.name)) });
    }
    subs.sort((a, b) => a.name.localeCompare(b.name, 'zh', { numeric: true }));
    const skills = [];
    if (t) {
      const self = t.skillMd ? await entry(`template:${tid}`, t.dir, { name: head.name, description: head.description }) : null;
      if (self) skills.push({ ...self, kind: 'template', dir: shown(t.dir) });
      for (const ps of t.privateSkills) { const it = await entry(`template:${tid}/${ps.id}`, ps.dir); if (it) skills.push({ ...it, kind: 'private', dir: shown(ps.dir) }); }
    }
    // 猫窝：每个共享技能被哪些对话用到（按模板声明的 requiresSkills 统计）
    const users = new Map();
    if (all) for (const x of nodes) {
      const need = x.template ? (await templateManifest(x.template).catch(() => null))?.requiresSkills || [] : [];
      for (const sid of need) { if (!users.has(sid)) users.set(sid, []); if (!users.get(sid).some(u => u.id === x.id)) users.get(sid).push({ id: x.id, name: x.name }); }
    }
    const globals = (await list()).filter(x => x.kind === 'tool');
    const wanted = all ? globals.map(g => g.id) : [...new Set(t?.requiresSkills || [])];
    for (const sid of wanted) {
      const g = globals.find(x => x.id === sid);
      if (!g) { skills.push({ src: '', id: sid, name: sid, description: '', files: [], kind: 'shared', missing: true }); continue; }
      const it = await entry(`skill:${g.id}`, g.dir, { name: g.name, description: g.description });
      if (it) skills.push({ ...it, kind: 'shared', id: g.id, dir: shown(g.dir), linked: g.linked || {}, chats: users.get(g.id) || [] });
    }
    for (const e of await readdir(path.join(n.dir, '.claude', 'skills'), { withFileTypes: true }).catch(() => [])) {
      if (!e.isDirectory() || e.name.startsWith('.')) continue;
      const it = await entry(`local:${n.id}/${e.name}`, path.join(n.dir, '.claude', 'skills', e.name));
      if (it) skills.push({ ...it, kind: 'local', dir: shown(path.join(n.dir, '.claude', 'skills', e.name)) });
    }
    return { id, manage: all, template: head, tabs, subs, skills, readme };
  }
  // 猫窝看全部：模板（含私有技能）和共享技能都列出来，共享技能带同步状态与删除
  async function forPlatform() {
    const items = [];
    for (const s of await list()) {
      const isTpl = s.kind === 'template' && tplDir && (s.dir.startsWith(path.resolve(tplDir) + path.sep) || path.dirname(s.dir) === path.resolve(tplDir));
      const it = await entry(isTpl ? `template:${s.id}` : `skill:${s.id}`, s.dir, { name: s.name, description: s.description, from: isTpl ? '模板' : '共享' });
      if (it) items.push({ ...it, id: s.id, kind: isTpl ? 'template' : s.kind, linked: s.linked, size: s.size, chats: s.chats });
      if (!isTpl) continue;
      const info = await templateManifest(s.id);
      for (const ps of info?.privateSkills || []) { const pit = await entry(`template:${s.id}/${ps.id}`, ps.dir, { from: s.name }); if (pit) items.push(pit); }
    }
    return items;
  }

  // 对话框打「/」列的技能：这个对话里 Agent 真能调的——对话（含上级）自己 .claude/skills 下的、用户级 ~/.claude/skills 下的
  const SLASH_NAME = /^[\w.:-]{1,64}$/;
  async function slashFor(id) {
    const nodes = tree ? await tree.nodes().catch(() => []) : [];
    const trail = [];
    for (let n = nodes.find(x => x.id === id); n; n = nodes.find(x => x.id === n.parent)) trail.push(n);
    const out = [], seen = new Set();
    for (const [dir, own] of [...trail.map(n => [path.join(n.dir, '.claude', 'skills'), true]), [path.join(claudeDir(home), 'skills'), false]]) {
      for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
        if (e.name.startsWith('.')) continue;
        const md = await readFile(path.join(dir, e.name, 'SKILL.md'), 'utf8').catch(() => '');
        if (!md) continue;
        const fm = parseSkillFrontmatter(md);
        const name = String(fm.name || e.name).trim();
        if (!SLASH_NAME.test(name) || seen.has(name)) continue;
        seen.add(name);
        out.push({ name, description: String(fm.description || '').replace(/\s+/g, ' ').trim().slice(0, 300), own });
      }
    }
    return out;
  }

  async function handle({ req, res, url, send, body, remote }) {
    const p = url.pathname;
    if (req.method === 'GET' && p === '/api/templates') { send(200, { dir: tplDir, templates: await templates() }); return true; }
    if (req.method === 'GET' && p === '/api/skills') { send(200, { dir: skillsDir, skills: await list() }); return true; }
    if (req.method === 'GET' && p === '/api/skills/slash') { send(200, { skills: await slashFor(url.searchParams.get('id') || 'catbox') }); return true; }
    if (req.method === 'GET' && p === '/api/skills/about') {
      try {
        const lang = url.searchParams.get('lang') === 'en' ? 'en' : 'zh';
        send(200, await about(String(url.searchParams.get('id') || 'catbox'), { lang }));
      } catch (e) { send(404, { error: String(e.message || e) }); }
      return true;
    }
    if (req.method === 'GET' && p === '/api/about/readme') {
      try {
        const lang = url.searchParams.get('lang') === 'en' ? 'en' : 'zh';
        const readme = await readReadme({ id: String(url.searchParams.get('id') || 'catbox'), repo: String(url.searchParams.get('repo') || ''), lang });
        send(200, { ok: true, readme });
      } catch (e) { send(404, { error: String(e.message || e) }); }
      return true;
    }
    if (req.method === 'POST' && p === '/api/about/readme') {
      if (process.env.CATBOX_STAGING) { send(403, { error: '试用版不改说明' }); return true; }
      try {
        const j = (await body()) || {};
        const readme = await saveReadme(String(j.id || 'catbox'), { repo: String(j.repo || ''), lang: j.lang === 'en' ? 'en' : 'zh', text: j.text, baseHash: String(j.baseHash || '') });
        send(200, { ok: true, readme });
      } catch (e) { send(e.status || 400, { error: String(e.message || e) }); }
      return true;
    }
    if (req.method === 'GET' && p === '/api/about/asset') {
      const file = await resolveAboutAsset(String(url.searchParams.get('id') || 'catbox'), String(url.searchParams.get('path') || ''), String(url.searchParams.get('repo') || ''));
      if (!file) { send(404, { error: '没有这份图片' }); return true; }
      const buf = await readFile(file).catch(() => null);
      if (!buf) { send(404, { error: '没有这份图片' }); return true; }
      const ext = path.extname(file).toLowerCase();
      const tag = etagOf(buf);
      if (sameTag(req, tag)) {
        const h = { ETag: tag, 'Cache-Control': 'no-cache' };
        if (ext === '.svg') h['Content-Security-Policy'] = sandboxCsp(remote);
        res.writeHead(304, h); res.end(); return true;
      }
      const headers = { ETag: tag, 'Content-Type': ICON_TYPES[ext] || 'application/octet-stream', 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' };
      if (ext === '.svg') headers['Content-Security-Policy'] = sandboxCsp(remote);
      res.writeHead(200, headers);
      res.end(buf);
      return true;
    }
    if (req.method === 'GET' && (p === '/api/skills/project' || p === '/api/skills/chat' || p === '/api/skills/file')) {
      try {
        if (p === '/api/skills/file') send(200, await readSkillFile(url.searchParams.get('src'), url.searchParams.get('path')));
        else {
          const id = url.searchParams.get('id') || 'catbox';
          send(200, id === 'catbox' ? { skills: await forPlatform(), manage: true } : { skills: await forChat(id) });
        }
      } catch (e) { send(404, { error: String(e.message || e) }); }
      return true;
    }
    // 图标：模板的 /api/templates/icon/<id>[/<文件>]，全局技能的 /api/skills/icon/<id>
    const im = req.method === 'GET' ? /^\/api\/(templates|skills)\/icon\/([^/]+)(?:\/(.+))?$/.exec(p) : null;
    if (im) {
      let sid, rel = ''; try { sid = decodeURIComponent(im[2]); rel = im[3] ? im[3].split('/').map(decodeURIComponent).join('/') : ''; } catch { send(400, { error: '地址不对' }); return true; }
      const info = im[1] === 'skills' ? await manifest(sid) : await templateManifest(sid);
      if (rel && (/[\\\x00-\x1f]/.test(rel) || rel.split('/').some(s => !s || s === '.' || s === '..') || !ICON_TYPES[path.extname(rel).toLowerCase()])) { send(404, { error: '没有图标' }); return true; }
      const file = rel ? (info?.dir ? await resolveIcon(info.dir, rel) : '') : info?.iconFile;
      if (!file) { send(404, { error: '没有图标' }); return true; }
      const buf = await readFile(file).catch(() => null);
      if (!buf) { send(404, { error: '没有图标' }); return true; }
      const ext = path.extname(file).toLowerCase();
      const tag = etagOf(buf);
      if (sameTag(req, tag)) {
        const h = { ETag: tag, 'Cache-Control': 'no-cache' };
        if (ext === '.svg') h['Content-Security-Policy'] = sandboxCsp(remote);
        res.writeHead(304, h); res.end(); return true;
      }
      const headers = { ETag: tag, 'Content-Type': ICON_TYPES[ext] || 'application/octet-stream', 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' };
      if (ext === '.svg') headers['Content-Security-Policy'] = sandboxCsp(remote);
      res.writeHead(200, headers);
      res.end(buf);
      return true;
    }
    if (req.method === 'POST' && p === '/api/skills/sync') {
      if (process.env.CATBOX_STAGING || !ownsAgents) { send(403, { error: '试用版不同步共用的东西' }); return true; }
      send(200, await sync()); return true;
    }
    // 试用版和测试另起的一套用的是同一份全局技能：不在里面同步、删（删了正在用的那份也没了）；配过对的设备跟电脑权限一样，能删
    if (req.method === 'POST' && p === '/api/skills/remove') {
      if (process.env.CATBOX_STAGING || !ownsAgents) { send(403, { error: '试用版不删共用的东西' }); return true; }
      send(200, await remove(String((await body()).id || ''))); return true;
    }
    return false;
  }

  return {
    list, templates, forChat, forPlatform, slashFor, readSkillFile,
    manifest, templateManifest,
    about, syncChatSkills, sync, remove, handle,
    dir: skillsDir, templatesDir: tplDir,
  };
}
