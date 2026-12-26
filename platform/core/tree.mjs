// 对话树：一段对话是一个目录，目录里的 .catbox/chat.json 标出它是一段对话（{ id, template?, name?, backup? }）。
// 一段对话只来自一个模板（templates/<名>/template.json），页（tabs）和服务（services）跟着模板走、固定不拼：
//   tabs: [{ id?, name, url 或 file, empty?, keep?, mobile? }]
//   services: [{ name, command?, cwd?, port, idle?, auto? }]（有 command 和 port 默认按需起停，闲 idle 分钟睡）
//   requires: 需要的上级模板编号，或几种上级都行时写一组（不写放哪都行）
//   requiresTemplates: 代码里要用到的别的模板编号（没装齐就不能用这个模板建对话）
//   suggests: 推荐的下级模板编号（排在「+ 新对话」最前面）
//   childrenIn: 下级对话建在哪个子目录（如自媒体的 videos）
//   limit: 同一个上级里最多几份（1 = 只能有一份；不写或 0 不限）
//   dirs: 新建时自动创建的子目录（如视频的 sources/drafts/project/final）
// 界面地址里的 {dir}、{name} 换成这个对话的目录和名字（网址编码），{up} 换成上级目录地址（/raw/<上级编号>），
// {template} 换成模板目录，{data} 换成 <对话目录>/.catbox/tabs/<页编号>。
// 直接子目录和 childrenIn 那个子目录里带 .catbox/chat.json的自动挂为下级，层数不限（树最多展开 8 层）。
// 最上面一层记在数据目录的 roots.json：[{ id, dir }]；平台自己（猫窝）永远排第一：目录是 chats/猫窝（个人数据），清单在平台代码的 catbox.json（self.manifest）。
// 编号是一路的 id 用点连起来（life.reading），对话、文件、服务都按它认。
import { statSync } from 'node:fs';
import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import path from 'node:path';
import { readJson, renameRetry, writeJson } from '../lib/agent/jsonfile.mjs';
import { NO_BACKUP_MARK } from './snapshot-plan.mjs';
import { execShell } from '../lib/os.mjs';
import { backupSkipsName } from './snapshot-plan.mjs';
import { ensureChatAgents } from './chat-agents.mjs';
import { requiresOf } from './skills.mjs';

const PART = /^[\p{L}\p{N}_-]{1,60}$/u;
// 左栏图标动法（iconMotion）：不写 = wobble；写预设名（wobble / bounce / tilt / none）；或分层 { layers: [{ src }, { src, motion, origin?, clip? }] }
export const ICON_PRESETS = ['wobble', 'bounce', 'tilt', 'none'];
const PART_MOTIONS = ['shake', 'wobble', 'bounce', 'tilt'];
const layerUrls = (raw, iconUrl, dir = '') => (raw && typeof raw === 'object' && Array.isArray(raw.layers)
  ? { ...raw, layers: raw.layers.map(l => {
    if (!l || typeof l.src !== 'string' || /^(?:\/|https?:|data:)/i.test(l.src)) return l;
    let v = 0; try { v = dir ? Math.round(statSync(path.join(dir, l.src)).mtimeMs) : 0; } catch { /* 没有就不带 */ }
    return { ...l, src: `${iconUrl}/${l.src.split('/').map(encodeURIComponent).join('/')}${v ? `?v=${v}` : ''}` };
  }) }
  : raw);
export function normIconMotion(raw, resolve = s => s) {
  if (typeof raw === 'string') return ICON_PRESETS.includes(raw) ? raw : '';
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.layers)) return '';
  const layers = raw.layers.slice(0, 4).filter(l => l && typeof l.src === 'string' && l.src.trim()).map(l => ({
    src: resolve(l.src.trim()),
    ...(PART_MOTIONS.includes(l.motion) ? { motion: l.motion } : {}),
    ...(typeof l.origin === 'string' && /^-?[\d.]+% -?[\d.]+%$/.test(l.origin) ? { origin: l.origin } : {}),
    ...(typeof l.clip === 'string' && /^polygon\([\d.%,\s-]+\)$/.test(l.clip) ? { clip: l.clip } : {}),
  }));
  return layers.length >= 2 && layers.some(l => l.motion) ? { layers } : '';
}

export const idOk = id => typeof id === 'string' && id.length <= 200 && id.split('.').every(p => PART.test(p));
const untilde = d => (d === '~' || d.startsWith('~/') || d.startsWith('~\\') ? path.join(homedir(), d.slice(1)) : d);
const isDir = d => stat(d).then(i => i.isDirectory(), () => false);
const normList = v => (Array.isArray(v) ? v : (typeof v === 'string' && v.trim() ? [v] : [])).map(s => String(s || '').trim()).filter(Boolean);
export const slug = name => String(name).trim().replace(/[^\p{L}\p{N}_-]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 60);

const runList = (command, cwd) => new Promise(resolve => execShell(command, { cwd, timeout: 10000, maxBuffer: 4 << 20 }, (e, out) => { try { const j = JSON.parse(out); resolve(Array.isArray(j) ? j : []); } catch { resolve(null); } }));

// 名字里的换行、Tab 这类控制字符压成一个空格：左栏不断行，Agent 在命令行里用路径也不出错
// 看不见的字（零宽空格、BOM、改文字方向的控制符）去掉：名字只剩它们就是空的，留着会让左栏那一行看着是空白或倒过来；表情里连字用的 \u200d 留着
const cleanName = name => String(name || '').replace(/[\u200b\u200e\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]+/g, '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/ {2,}/g, ' ').trim();
// 名字变成目录名：Mac、Windows 都放得下（换电脑、从备份恢复到另一种系统也一样）——Windows 不收的字符换成 -，
// 去掉开头的点、空格和连字符（点开头的目录左栏不认，连字符开头的目录命令行容易误当选项）和结尾的点、空格，CON、NUL 这类 Windows 保留名和快照按名字排除的（依赖目录名、.log、视频后缀）后面补个 -
// 目录名按字节截短：一个文件名各系统最多 255 字节（一个汉字 3 字节），还得给后面编号「 2」和 Windows 整条路径留地方；名字本身照旧整个记在 chat.json
const DIR_BYTES = 120;
const dirStem = name => {
  let s = String(name || '').replace(/[<>:"\/\\|?*\u0000-\u001f]/g, '-').replace(/^[.\s-]+/, '').replace(/[.\s]+$/, '');
  if (Buffer.byteLength(s) > DIR_BYTES) { let cut = [...s]; while (Buffer.byteLength(cut.join('')) > DIR_BYTES) cut.pop(); s = cut.join('').replace(/[.\s]+$/, ''); }
  return /^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i.test(s) || backupSkipsName(s) ? `${s}-` : s;
};

export function createTree({ home, rootsFile = path.join(home, 'roots.json'), self, rootDir = '', chatsDir = '', skills = null, trash = path.join(homedir(), '.Trash'), listMs = 30000, onBroken = null, onNoTemplate = null, deny = null }) {
  const baseRoot = rootDir ? path.resolve(untilde(rootDir)) : '';
  const resolvedChatsDir = chatsDir ? path.resolve(untilde(chatsDir)) : '';
  const resolveRoot = d => { const u = untilde(String(d || '')); return path.isAbsolute(u) || !baseRoot ? path.resolve(u) : path.resolve(baseRoot, u); };
  // 新建对话传入 dir 时：外部目录必须写完整路径（绝对路径或 ~/...）；相对路径不能通过 .. 跳出基准目录
  const resolveAddDir = (base, raw) => {
    const u = untilde(String(raw || ''));
    if (path.isAbsolute(u)) return path.resolve(u);
    if (!base) {
      const norm = path.normalize(u);
      if (norm === '..' || norm.startsWith(`..${path.sep}`)) throw new Error('相对目录不能跳出工作区，要用别处请填完整路径');
      return path.resolve(u);
    }
    const target = path.resolve(base, u);
    const rel = path.relative(base, target);
    if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
      throw new Error('相对目录不能跳出工作区，要用别处请填完整路径');
    }
    return target;
  };
  const storeRoot = real => (baseRoot && (real === baseRoot || real.startsWith(baseRoot + path.sep)) ? path.relative(baseRoot, real).split(path.sep).join('/') : real);
  // 哪些目录不许挂（试用版不碰正式版的）：对真正要用的那个目录判断，不看用户写的样子（~、相对路径）
  const allowed = dir => { const why = deny?.(dir); if (why) throw new Error(why); };
  const lists = new Map();
  const dropList = dir => {
    for (const [key, entry] of lists) {
      const rel = path.relative(entry.dir, dir);
      if (!path.isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${path.sep}`)) lists.delete(key);
    }
  };
  async function listed(command, dir) {
    const key = `${dir}|${command}`, had = lists.get(key);
    const fresh = () => {
      const job = runList(command, dir).then(items => {
        const next = items || had?.items || [];
        if (lists.get(key)?.job === job) lists.set(key, { dir, at: Date.now(), items: next });
        return next;
      });
      lists.set(key, { dir, at: had?.at || 0, items: had?.items || [], job });
      return job;
    };
    if (!had) return fresh();
    if (had.job) return had.items.length || had.at ? had.items : had.job;
    if (Date.now() - had.at > listMs) void fresh();
    return had.items;
  }
  const manifestOf = dir => path.join(dir, 'catbox.json');
  const chatFile = dir => path.join(dir, '.catbox', 'chat.json');
  // chat.json 没有 = 不是对话（null）；有但读不懂、读不出来（手改坏了、没权限、句柄用光）照样算对话，带 broken，先当空对话挂着、报给它，不从列表里消失
  // strict（要写回时用）：连在不在都看不出来的也算 broken，不当成没有
  const reported = new Set();
  const absent = e => e.code === 'ENOENT' || e.code === 'ENOTDIR';
  const chatOf = async (dir, { strict = false } = {}) => {
    let raw = '', c = null, why = '';
    try { raw = await readFile(chatFile(dir), 'utf8'); } catch (e) {
      if (absent(e) || (!strict && !(await stat(chatFile(dir)).catch(() => null)))) return null;
      why = `读不了：${e.code || e.message}`;
    }
    if (!why) try { c = JSON.parse(raw.replace(/^\uFEFF/, '')); } catch (e) { why = e.message; }
    if (c && typeof c === 'object' && !Array.isArray(c)) { reported.delete(dir); return c; }
    if (!reported.has(dir)) { reported.add(dir); try { onBroken?.({ dir, file: chatFile(dir), why: why || '不是一个对象' }); } catch {} }
    return { broken: true };
  };
  const save = (file, value) => writeJson(file, value, { pretty: true, mode: 0o644 });
  async function writeChat(dir, patch) {
    const cur = await chatOf(dir, { strict: true });
    // 坏了的不拿新内容整个盖掉（模板、图标这些就丢了）：先修好
    if (cur?.broken) throw new Error('这段对话的 .catbox/chat.json 坏了，先修好再改');
    const next = { ...(cur || {}), ...patch };
    for (const [k, v] of Object.entries(next)) if (v === undefined || v === false || v === '') delete next[k];
    await mkdir(path.join(dir, '.catbox'), { recursive: true });
    await save(chatFile(dir), next);
    return next;
  }
  const readOwn = async dir => { const m = await fixedOf(manifestOf(dir), {}, { check: v => v && typeof v === 'object' && !Array.isArray(v) }); return m; };
  const read = async dir => { const m = await readJson(manifestOf(dir), null); return m && typeof m === 'object' && !Array.isArray(m) ? m : {}; };
  // 要写回的清单（roots.json、catbox.json）：没有这个文件才算空；读不出来、读不懂就停下，不拿只剩新的一条的清单盖掉它，也报一次（最上层的对话会从列表里不见）
  const fixedOf = async (file, fallback, { check = null } = {}) => {
    try {
      const raw = await readFile(file, 'utf8').catch(e => { if (absent(e)) return null; throw e; });
      if (raw == null) return fallback;
      const j = JSON.parse(raw.replace(/^\uFEFF/, ''));
      if (check && !check(j)) throw new SyntaxError('invalid shape');
      reported.delete(file);
      return j;
    } catch (e) {
      if (!reported.has(file)) { reported.add(file); try { onBroken?.({ dir: path.dirname(file), file, why: e.message }); } catch {} }
      throw new Error('对话清单文件（roots.json 或 catbox.json）坏了，先修好再改');
    }
  };
  let rootsQueue = Promise.resolve();
  const withRoots = fn => (rootsQueue = rootsQueue.catch(() => {}).then(fn));
  const roots = async () => { const list = await fixedOf(rootsFile, [], { check: Array.isArray }).catch(() => []); return [{ id: self.id, dir: self.dir }, ...list.filter(r => r && PART.test(r.id || '') && r.id !== self.id && typeof r.dir === 'string')]; };

  // 单模板加载：每个对话只来自一个模板（templates/<id>/template.json），不再把多个应用拼在一起
  function pickTemplateId(chatMeta, rawM) {
    if (typeof chatMeta?.template === 'string' && chatMeta.template.trim()) return chatMeta.template.trim();
    if (typeof rawM?.template === 'string' && rawM.template.trim()) return rawM.template.trim();
    return '';
  }

  async function loadTemplate(templateId) {
    let tplBase = {}, templateDir = '';
    const skillFiles = [];
    if (!skills) return { templateId, tplBase, templateDir, skillFiles };
    const info = templateId
      ? await skills.templateManifest?.(templateId).catch(() => null)
      : null;
    if (info) {
      templateDir = info.dir;
      if (info.skillMd) skillFiles.push(info.skillMd);
      if (info.config) {
        const { name: _sn, description: _sd, icon: _si, iconMotion: _sm, requiresSkills: _rs, ...rest } = info.config;
        const expandStr = v => (typeof v === 'string' ? v.replace(/\{template\}/g, info.dir) : v);
        const expandUrl = v => String(v).replace(/\{template\}/g, encodeURIComponent(info.dir));
        const merged = { ...rest };
        const rawTabs = Array.isArray(rest.tabs) ? rest.tabs : null;
        if (rawTabs) {
          merged.tabs = rawTabs.map(u => (u && typeof u === 'object'
            ? { ...u, ...(u.url ? { url: expandUrl(u.url) } : {}), ...(u.file ? { file: expandStr(u.file) } : {}), ...(typeof u.empty === 'string' && u.empty ? { empty: path.resolve(info.dir, expandStr(u.empty)) } : {}) }
            : u));
        }
        if (Array.isArray(rest.services)) {
          merged.services = rest.services.map(s => (s && typeof s === 'object' ? { ...s, command: expandStr(s.command || ''), cwd: expandStr(s.cwd || '.') } : s));
        }
        for (const k of ['app', 'list', 'inventory', 'busy']) if (typeof rest[k] === 'string') merged[k] = expandStr(rest[k]);
        if (rest.backup && typeof rest.backup === 'object') merged.backup = { ...rest.backup, ...(typeof rest.backup.command === 'string' ? { command: expandStr(rest.backup.command) } : {}) };
        else if (typeof rest.backup === 'string') merged.backup = expandStr(rest.backup);
        if (rest.test && typeof rest.test === 'object') merged.test = { ...rest.test, command: expandStr(rest.test.command || ''), cwd: expandStr(rest.test.cwd || info.dir) };
        else if (typeof rest.test === 'string') merged.test = { command: expandStr(rest.test), cwd: info.dir };
        if (info.icon) { merged.icon = info.icon; if (info.config.iconMotion !== undefined) merged.iconMotion = layerUrls(info.config.iconMotion, info.icon.replace(/\?.*$/, ''), info.dir); }
        // 对话列表接口的欢迎说明：模板的 welcome（几行「在这里能做什么」），没写就用模板的一句话说明；英文在 en 里
        const en = info.config.en && typeof info.config.en === 'object' ? info.config.en : {};
        const pickStr = (...v) => v.find(x => typeof x === 'string' && x.trim())?.trim() || '';
        merged.welcome = { zh: pickStr(info.config.welcome, info.config.description), en: pickStr(en.welcome, en.description) };
        tplBase = merged;
      } else if (info.icon) {
        tplBase = { icon: info.icon };
      }
    }
    return { templateId, tplBase, templateDir, skillFiles };
  }

  async function expand(out, { id, dir, base, parent, depth, src, sameDir, listedChildren = src ? [] : base.children, parentHidden = false, fallbackName = '' }) {
    if (depth > 8 || out.some(n => n.id === id)) return;
    // 猫窝的清单（catbox.json）跟着平台代码走，个人数据目录在 chats/ 下：self.manifest 指着它；用户在猫窝下面建的下级记在个人目录那份里
    const selfManifest = id === self.id && self.manifest;
    const own = sameDir ? {} : selfManifest ? await readJson(self.manifest, {}) : await read(dir), file = selfManifest ? self.manifest : manifestOf(dir);
    // 清单里写的是默认端口；这一套换了端口（试用版、另起的一套）就照实际的报，「后台」看的才是自己这一套
    if (selfManifest && self.ports && Array.isArray(own.services)) own.services = own.services.map(s => ({ ...s, port: self.ports[s.port] || s.port }));
    const missing = !base.auto && !(await isDir(dir));
    const chatMeta = missing ? null : await chatOf(dir);
    const rawM = { ...base, ...own };
    const templateId = pickTemplateId(chatMeta, rawM);
    const { tplBase, templateDir, skillFiles } = await loadTemplate(templateId);
    // 写着用某个模板、模板却不在了（改了名、删了、这台电脑没有）：照空对话显示，报一次，别悄悄把页面和技能都弄没
    if (templateId && skills?.templateManifest && !templateDir && !missing) {
      const key = `${dir}\n${templateId}`;
      if (!reported.has(key)) { reported.add(key); try { onNoTemplate?.({ id, dir, template: templateId, name: chatMeta?.name || path.basename(dir) }); } catch {} }
    }
    const m = { ...tplBase, ...base, ...own, ...(chatMeta?.name ? { name: chatMeta.name } : {}), ...(typeof chatMeta?.icon === 'string' && chatMeta.icon.trim() ? { icon: chatMeta.icon.trim() } : {}), ...(chatMeta?.backup ? { backup: chatMeta.backup } : {}), ...(Array.isArray(chatMeta?.tabs) ? { tabs: [...(Array.isArray(tplBase.tabs) ? tplBase.tabs : []), ...chatMeta.tabs] } : {}) };
    const name = String(m.name || (id === self.id && self.name) || (missing && fallbackName) || (dir && !base.auto ? path.basename(dir) : '') || id.split('.').at(-1));   // 名字跟目录名一样时 chat.json 不写 name
    const fill = (u, tabId = '') => u
      .replace(/\{dir\}/g, encodeURIComponent(dir))
      .replace(/\{name\}/g, encodeURIComponent(name))
      .replace(/\{up\}/g, parent ? `/raw/${encodeURIComponent(parent)}` : '')
      .replace(/\{template\}/g, encodeURIComponent(templateDir))
      .replace(/\{data\}/g, tabId ? encodeURIComponent(path.join(dir, '.catbox', 'tabs', tabId)) : '');
    const fillFile = (f, tabId = '') => String(f)
      .replace(/\{data\}/g, tabId ? path.posix.join('.catbox', 'tabs', tabId) : '');   // 拼进网址的相对路径，Windows 上也得是 /
    const resolveNodeIcon = raw => {
      if (typeof raw !== 'string') return '';
      const s = fill(raw.trim());
      if (!s || /[\x00-\x1f]/.test(s) || s.startsWith('//')) return '';
      if (/^(?:\/|https?:\/\/|data:)/i.test(s)) return s;
      return `/raw/${encodeURIComponent(id)}/${s.split('/').map(encodeURIComponent).join('/')}`;
    };
    const icon = resolveNodeIcon(m.icon);
    const ownIcon = (typeof own.icon === 'string' && own.icon.trim()) || (typeof chatMeta?.icon === 'string' && chatMeta.icon.trim()) || (typeof base.icon === 'string' && base.icon.trim());
    const iconMotion = normIconMotion(own.iconMotion ?? base.iconMotion ?? (ownIcon ? undefined : tplBase.iconMotion), resolveNodeIcon);
    const rawTabs = Array.isArray(m.tabs) ? m.tabs : [];
    // 页编号不重样：两页同名（模板一页、chat.json 又加一页同名的）时后面的编号带 -2、-3，不然点哪个都只开第一页
    const usedTab = new Set();
    const tabs = rawTabs
      .filter(u => u && u.name && (u.url || u.file))
      .map(u => {
        const want = typeof u.id === 'string' && u.id.trim() ? u.id.trim() : (slug(u.name) || 'tab');
        let tid = want;
        for (let k = 2; usedTab.has(tid); k++) tid = `${want}-${k}`;
        usedTab.add(tid);
        const fileRel = u.file ? fillFile(u.file, tid) : '';
        return {
          id: tid,
          name: String(u.name),
          ...(u.description ? { description: String(u.description) } : {}),
          url: u.url ? fill(String(u.url), tid) : `/raw/${encodeURIComponent(id)}/${fileRel.split('/').map(encodeURIComponent).join('/')}`,
          ...(u.keep ? { keep: true } : {}),
          ...(u.mobile === false ? { mobile: false } : {}),
          ...(u.file && typeof u.empty === 'string' && u.empty ? { emptyFile: path.resolve(dir, u.empty) } : {}),
        };
      });
    const services = (Array.isArray(m.services) ? m.services : []).filter(s => s && s.name).map(s => ({
      name: String(s.name),
      command: String(s.command || ''),
      cwd: path.resolve(dir, untilde(String(s.cwd || '.'))),
      port: Number(s.port) || 0,
      ...(s.auto === false ? { auto: false } : {}),
      ...(s.idle !== undefined && Number.isFinite(Number(s.idle)) ? { idle: Number(s.idle) } : {}),
    }));
    const backup = typeof m.backup === 'string' && m.backup.trim() ? { command: m.backup.trim() } : (m.backup && typeof m.backup === 'object' ? m.backup : null);
    const test = typeof m.test === 'string' && m.test.trim()
      ? { command: m.test.trim(), cwd: dir }
      : (m.test && typeof m.test === 'object' && m.test.command ? { command: String(m.test.command).trim(), cwd: path.resolve(dir, untilde(String(m.test.cwd || '.'))) } : null);
    const childrenIn = String(m.childrenIn || '');
    const suggests = normList(m.suggests);
    if (!missing && templateId) void skills?.syncChatSkills?.(dir, templateId);
    const isHidden = !!(chatMeta?.hidden || parentHidden);
    const tplRequires = requiresOf(tplBase);
    const tplLimit = Number(tplBase.limit) > 0 ? Number(tplBase.limit) : 0;
    out.push({
      id, name, dir, parent, depth, group: String(base.group || ''),
      ...(isHidden ? { hidden: true } : {}),
      ...(tplRequires.length ? { tplRequires } : {}),
      ...(tplLimit ? { tplLimit } : {}),
      description: typeof m.description === 'string' ? m.description : '',
      ...(m.welcome?.zh || m.welcome?.en ? { welcome: { zh: String(m.welcome.zh || ''), en: String(m.welcome.en || '') } } : {}),
      ...(typeof chatMeta?.welcomeKey === 'string' && chatMeta.welcomeKey.trim() ? { welcomeKey: chatMeta.welcomeKey.trim() } : {}),
      icon, ...(iconMotion ? { iconMotion } : {}),
      tabs,
      services, template: templateId, templateDir, skillFiles,
      missing, src, own: !sameDir,
      childrenIn, suggests,
      auto: !!base.auto, chat: !!chatMeta, ...(typeof chatMeta?.uid === 'string' && chatMeta.uid ? { uid: chatMeta.uid } : {}),
      inventory: typeof m.inventory === 'string' ? m.inventory : '',
      backup, test, app: typeof m.app === 'string' && m.app ? path.resolve(dir, m.app) : '',
      busy: typeof m.busy === 'string' ? m.busy : '',
    });
    const kids = [...(src && Array.isArray(base.children) ? base.children.map(c => ({ c, src: { file: src.file, trail: [...src.trail, c?.id] } })) : []), ...[[own, file], ...(selfManifest && path.resolve(self.manifest) !== manifestOf(dir) ? [[await read(dir), manifestOf(dir)]] : [])].flatMap(([o, f]) => (Array.isArray(o.children) ? o.children.map(c => ({ c, src: { file: f, trail: [c?.id] } })) : []))]
      .filter(({ c }) => c && PART.test(c.id || ''))
      .map(k => { const given = k.c.dir ? path.resolve(dir, untilde(String(k.c.dir))) : ''; return { ...k, dir: given && given !== dir ? given : path.join(dir, k.c.id) }; });
    // 列表命令也能给目录里的下级带分组。目录和编号仍以 chat.json 为准。
    if (Array.isArray(listedChildren)) {
      for (const c of listedChildren) {
        if (!c || typeof c.dir !== 'string' || path.basename(c.dir) !== c.dir || c.dir.startsWith('.')) continue;
        const cdir = path.join(dir, c.dir), meta = await chatOf(cdir);
        if (!meta) continue;
        const part = PART.test(meta.id || '') ? meta.id : slug(c.dir);
        if (!part) continue;
        const existing = kids.find(k => k.dir === cdir);
        if (existing) {
          existing.c = { ...existing.c, group: c.group ?? existing.c.group };
          existing.listedChildren = c.children;
        } else if (!kids.some(k => k.c.id === part)) {
          kids.push({ c: { ...c, id: part, auto: true }, src: null, dir: cdir, fromChat: true });
        }
      }
    }
    if (typeof m.list === 'string' && m.list.trim()) {
      for (const c of await listed(m.list, dir)) {
        if (!c || typeof c !== 'object' || !c.name) continue;
        const part = PART.test(c.id || '') ? c.id : slug(c.name), cdir = path.resolve(dir, untilde(String(c.dir || part)));
        if (!part || cdir === dir) continue;
        const existing = kids.find(k => k.dir === cdir);
        if (existing) {
          existing.c = { ...existing.c, group: c.group ?? existing.c.group };
          existing.listedChildren = c.children;
          continue;
        }
        if (kids.some(k => k.c.id === part)) continue;
        kids.push({ c: { ...c, id: part, name: String(c.name), auto: true }, src: null, dir: cdir });
      }
    }
    // chat.json：直接子目录和 childrenIn 那个子目录里标了是对话的自动挂进来；按显示的名字排（改过名的跟着新名字走），数字按大小（第 2 期在第 10 期前面）
    const fromAuto = kids.length;
    for (const under of [...new Set([dir, ...(childrenIn ? [path.resolve(dir, untilde(childrenIn))] : [])])]) {
      for (const e of (await readdir(under, { withFileTypes: true }).catch(() => [])).filter(e => e.isDirectory() && !e.name.startsWith('.')).sort((a, b) => a.name.localeCompare(b.name, 'zh', { numeric: true }))) {
        const cdir = path.join(under, e.name);
        if (kids.some(k => k.dir === cdir) || claimed.has(cdir)) continue;
        const t = await chatOf(cdir);
        if (!t) continue;
        let part = PART.test(t.id || '') ? t.id : slug(e.name);
        if (!part) continue;
        const clash = kids.find(k => k.c.id === part);
        if (clash) {
          // 同一层两段编号一样（在访达里拷贝了对话文件夹，chat.json 跟着拷过去了）：上回就是这个编号的那段留着，另一段换个新编号写回它自己的 chat.json，两段都挂着、各是各的
          const taken = new Set(kids.map(k => k.c.id)), fresh = d => { const b = slug(path.basename(d)) || 'chat'; let f = b, n = 1; while (taken.has(f)) f = `${b}-${++n}`; return f; };
          if (clash.fromChat && known.get(`${id}.${part}`) === cdir) {
            const other = fresh(clash.dir);
            await writeChat(clash.dir, { id: other }).catch(() => {});
            clash.c = { ...clash.c, id: other };
          } else {
            const mine = fresh(cdir);
            if (!t.broken) await writeChat(cdir, { id: mine }).catch(() => {});
            part = mine;
          }
        }
        kids.push({ c: { id: part, name: typeof t.name === 'string' && t.name.trim() ? t.name.trim() : e.name, auto: true }, src: null, dir: cdir, fromChat: true });
      }
    }
    kids.splice(fromAuto, Infinity, ...kids.slice(fromAuto).sort((a, b) => a.c.name.localeCompare(b.c.name, 'zh', { numeric: true })));
    const order = Array.isArray(m.groups) ? m.groups.map(String) : [];
    if (order.length) { const rank = k => { const i = order.indexOf(String(k.c.group || '')); return i < 0 ? order.length : i; }; kids.sort((a, b) => rank(a) - rank(b)); }
    const customOrder = Array.isArray(chatMeta?.order) ? chatMeta.order.map(String) : [];
    if (customOrder.length) { const rank = k => { const i = customOrder.indexOf(k.c.id); return i < 0 ? customOrder.length : i; }; kids.sort((a, b) => rank(a) - rank(b)); }
    for (const { c, src: s, dir: cdir, listedChildren } of kids) await expand(out, { id: `${id}.${c.id}`, dir: cdir, base: c, parent: id, depth: depth + 1, src: s, sameDir: false, listedChildren, parentHidden: isHidden });
  }

  let claimed = new Set();
  // 上回列出来的各段在哪个目录（编号撞了时认哪段是原来的）
  let known = new Map();
  async function nodes() {
    const out = [], rs = await roots();
    claimed = new Set(rs.map(r => (r.id === self.id ? path.resolve(untilde(r.dir)) : resolveRoot(r.dir))));
    for (const r of rs) await expand(out, { id: r.id, dir: r.id === self.id ? path.resolve(untilde(r.dir)) : resolveRoot(r.dir), base: {}, parent: '', depth: 0, src: { file: rootsFile, trail: [r.id] }, sameDir: false, fallbackName: typeof r.name === 'string' ? r.name.trim() : '' });
    known = new Map(out.map(n => [n.id, n.dir]));
    return out;
  }
  const find = async id => (idOk(id) ? (await nodes()).find(n => n.id === id) || null : null);
  async function trail(id) { const all = await nodes(), out = []; for (let n = all.find(x => x.id === id); n; n = all.find(x => x.id === n.parent)) out.unshift(n); return out; }

  const walk = (m, trail) => { let list = m.children ||= [], hit = null; for (const [i, part] of trail.entries()) { hit = list.find(c => c?.id === part); if (!hit) return null; if (i < trail.length - 1) list = hit.children ||= []; } return { list, hit }; };

  // fresh(id)：目录是这次新建的（以前没有）时调，调用方据此记下「不接目录里以前的会话」——同一路径上归档掉的旧对话不能被新对话接回来
  async function add({ parent = '', name, dir = '', group = '', id: want = '', template = '', plain = false, hidden = false, uid = '', fresh = null }) {
    name = cleanName(name);
    if (!name) throw new Error('名字不能空');
    const tplId = String(template || '').trim();
    const part = PART.test(want) ? want : (slug(name) || `chat-${randomUUID().slice(0, 6)}`);
    const all = await nodes();
    const p = parent ? all.find(n => n.id === parent) : null;
    if (parent && !p) throw new Error('没有这个上级对话');
    if (p && p.depth >= 8) throw new Error('层数太深了，不能再往下加');
    const isHidden = !!(hidden || p?.hidden);
    let tplCfg = null;
    if (tplId && skills) {
      const info = await skills.templateManifest?.(tplId).catch(() => null);
      tplCfg = info?.config || null;
      // 没有这个模板（拼错、删了）：不悄悄建成空对话
      if (!info && skills.templateManifest) throw new Error('没有这个模板');
      const reqs = requiresOf(tplCfg);
      if (reqs.length && (!p || !reqs.includes(p.template))) {
        const names = [];
        for (const r of reqs) names.push((await skills.templateManifest?.(r).catch(() => null))?.config?.name || r);
        throw new Error(`模板「${tplCfg.name || tplId}」需要放在「${names.join('」或「')}」下面`);
      }
      // 代码要用别的模板（如引用它的程序）：那个模板没装就建不了，不然建出来的对话页面起不来
      const need = Array.isArray(tplCfg?.requiresTemplates) ? tplCfg.requiresTemplates.map(String) : [];
      const lack = [];
      for (const t of need) if (!(await skills.templateManifest?.(t).catch(() => null))) lack.push(t);
      if (lack.length) throw new Error(`模板「${tplCfg.name || tplId}」还要装模板「${lack.join('、')}」才能用`);
      if (Number(tplCfg?.limit) > 0) {
        const count = all.filter(n => n.parent === (parent || '') && n.template === tplId).length;
        if (count >= Number(tplCfg.limit)) throw new Error(`这里最多只能建 ${tplCfg.limit} 个「${tplCfg.name || tplId}」`);
      }
    }
    if (!parent) {
      // 没给目录：放在对话总目录下，目录名照名字起（跟下级对话同一套规矩），那里已经是对话了就往后编号
      if (!dir && !chatsDir) throw new Error('最上层的对话要给目录');
      let real = dir ? resolveAddDir(baseRoot || resolvedChatsDir, dir) : path.join(chatsDir, dirStem(name) || part);
      // 没给目录时，那里已经有目录（别的对话、或删掉的对话没收走的残留）就往后编号，新对话不接上别人的记录
      if (!dir) for (let i = 2; all.some(n => n.dir && path.resolve(n.dir) === real) || await stat(real).then(() => true, () => false); i++) real = path.join(chatsDir, `${dirStem(name) || part} ${i}`);
      allowed(real);
      await fixedOf(rootsFile, [], { check: Array.isArray });
      const rs = await roots();
      if (all.some(n => n.dir && path.resolve(n.dir) === real)) throw new Error('这个目录已经是一段对话了，换个名字或目录');
      let id = part; for (let i = 2; rs.some(r => r.id === id); i++) id = `${part}-${i}`;
      await mkdir(real, { recursive: true });
      await mkdir(path.join(real, '.catbox'), { recursive: true });
      await ensureChatAgents(real, chatsDir, name, { skipRoot: baseRoot });
      await writeChat(real, { uid, id, ...(name !== path.basename(real) ? { name } : {}), ...(tplId ? { template: tplId } : {}), ...(isHidden ? { hidden: true } : {}) });
      if (isHidden) await writeFile(path.join(real, NO_BACKUP_MARK), '');
      if (Array.isArray(tplCfg?.dirs)) {
        for (const sub of tplCfg.dirs) {
          const subDir = path.resolve(real, String(sub || ''));
          if (subDir.startsWith(real + path.sep)) await mkdir(subDir, { recursive: true });
        }
      }
      if (tplId) await skills?.syncChatSkills?.(real, tplId);
      await withRoots(async () => {
        const cur = await fixedOf(rootsFile, [], { check: Array.isArray });
        await writeJson(rootsFile, [...cur, { id, dir: storeRoot(real), name }]);
      });
      return id;
    }
    let id = part; for (let i = 2; all.some(n => n.id === `${parent}.${id}`); i++) id = `${part}-${i}`;
    const useChildrenIn = !plain && p.childrenIn && (p.suggests.length ? p.suggests.includes(tplId) : true);
    // 目录名：斜杠冒号换成 -，去掉开头的点、空格和连字符；那里已经是一段对话了就往后编号，不跟它共用一个目录
    let real = dir ? resolveAddDir(p.dir, dir) : '';
    if (!real) {
      const stem = dirStem(name) || part, under = path.join(p.dir, useChildrenIn ? p.childrenIn : '');
      real = path.join(under, stem);
      for (let i = 2; await chatOf(real); i++) real = path.join(under, `${stem} ${i}`);
    } else if (real !== p.dir && all.some(n => n.dir && path.resolve(n.dir) === real)) throw new Error('这个目录已经是一段对话了');
    const isNew = !(await stat(real).catch(() => null));
    allowed(real);
    await readOwn(p.dir);   // 上级的清单读不了就停在这，还没建目录
    await mkdir(real, { recursive: true });
    if (real === p.dir) throw new Error('下级对话要有自己的目录');
    const rel = real.startsWith(p.dir + path.sep) ? path.relative(p.dir, real) : real;
    await mkdir(path.join(real, '.catbox'), { recursive: true });
    await ensureChatAgents(real, chatsDir, name, { skipRoot: baseRoot });
    if (!dir || isHidden) await writeChat(real, { uid, id, ...(name !== path.basename(real) ? { name } : {}), ...(tplId ? { template: tplId } : {}), ...(isHidden ? { hidden: true } : {}) });
    else if (tplId) await writeChat(real, { id, ...(name !== path.basename(real) ? { name } : {}), template: tplId });
    if (isHidden) await writeFile(path.join(real, NO_BACKUP_MARK), '');
    if (Array.isArray(tplCfg?.dirs)) {
      for (const sub of tplCfg.dirs) {
        const subDir = path.resolve(real, String(sub || ''));
        if (subDir.startsWith(real + path.sep)) await mkdir(subDir, { recursive: true });
      }
    }
    if (tplId) await skills?.syncChatSkills?.(real, tplId);
    const found = !dir && [p.dir, ...(p.childrenIn ? [path.resolve(p.dir, untilde(p.childrenIn))] : [])].includes(path.dirname(real));
    await mkdir(p.dir, { recursive: true });
    const own = await readOwn(p.dir);
    if (!found || group) {
      (own.children ||= []).push({ id, name, dir: rel, ...(group ? { group } : {}) });
      await save(manifestOf(p.dir), own);
    }
    dropList(p.dir);
    if (isNew) await fresh?.(`${parent}.${id}`);
    return `${parent}.${id}`;
  }

  async function remove(id, { into = trash, purge = false } = {}) {
    const all = await nodes(), n = all.find(x => x.id === id);
    if (!n) throw new Error('没有这段对话');
    if (id === self.id) throw new Error('平台自己删不掉');
    const ids = all.filter(x => x.id === id || x.id.startsWith(`${id}.`)).map(x => x.id);
    // 先想好清单怎么改（读不懂就停在这），目录挪走以后再写；写不上就把目录挪回来
    let undo = { kind: 'auto' }, unlist = async () => {}, moves = true, kept = false;
    if (!n.parent) {
      const list = await fixedOf(rootsFile, [], { check: Array.isArray }), item = list.find(r => r?.id === id);
      undo = { kind: 'root', item: item || null, index: list.indexOf(item) };
      unlist = () => withRoots(async () => {
        const cur = await fixedOf(rootsFile, [], { check: Array.isArray });
        await writeJson(rootsFile, cur.filter(r => r?.id !== id));
      });
      // 对话总目录外面的（用户自己的仓库、别处的目录）只摘出清单、目录不动；总目录里的跟下级对话一样连目录一起归档，不然再建同名对话会接上旧记录
      moves = !!chatsDir && path.resolve(n.dir).startsWith(path.resolve(chatsDir) + path.sep);
    } else if (!n.auto) {
      const m = await fixedOf(n.src.file, {}), at = walk(m, n.src.trail);
      if (!at?.hit) throw new Error('清单里找不到这一条');
      undo = { kind: 'child', file: n.src.file, trail: n.src.trail, index: at.list.indexOf(at.hit), item: at.hit };
      at.list.splice(at.list.indexOf(at.hit), 1);
      unlist = () => save(n.src.file, m);
      const pNode = all.find(x => x.id === n.parent);
      moves = chatsDir
        ? path.resolve(n.dir).startsWith(path.resolve(chatsDir) + path.sep)
        : !!(pNode && path.resolve(n.dir).startsWith(path.resolve(pNode.dir) + path.sep));
    }
    const parentNode = all.find(x => x.id === n.parent), done = trashed => { if (parentNode) dropList(parentNode.dir); return { ids, trashed, from: n.dir, undo, ...(purge && kept ? { kept: true } : {}) }; };
    const shared = all.some(x => !ids.includes(x.id) && (x.dir === n.dir || x.dir.startsWith(n.dir + path.sep)));
    if (!moves || shared || !(await isDir(n.dir))) { kept = await isDir(n.dir); await unlist(); return done(''); }
    if (purge) {
      // 真删干净了才从清单拿掉：半路被别的程序占着就留着这一条，不留下看不见的残余
      // .catbox 最后删：半路停下时，这一段还认得自己是无痕的
      try { for (const x of await readdir(n.dir).catch(() => [])) if (x !== '.catbox') await rm(path.join(n.dir, x), { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }); await rm(n.dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 }); }
      catch (e) { if (!['EBUSY', 'EPERM', 'ENOTEMPTY', 'EACCES'].includes(e.code)) throw e; throw new Error('有文件正被别的程序打开着，没删完。关掉那个程序，再点一次彻底删除'); }
      await unlist();
      return done('');
    }
    await mkdir(into, { recursive: true });
    let to = path.join(into, path.basename(n.dir));
    if (await stat(to).then(() => true, () => false)) to = path.join(into, `${path.basename(n.dir)} ${new Date().toISOString().slice(0, 19).replace(/[T:]/g, '-')}`);
    await renameRetry(n.dir, to);
    try { await unlist(); } catch (e) { await renameRetry(to, n.dir); throw e; }
    return done(to);
  }

  async function restore({ id = '', trashed = '', from = '', undo = null } = {}) {
    // 只能有几份的模板（如直播）：归档以后又新建了一个，再恢复旧的就超了，两个抢同一个服务端口
    if (trashed && id && skills?.templateManifest) {
      const tplId = (await chatOf(trashed))?.template || '';
      const cfg = tplId ? (await skills.templateManifest(tplId).catch(() => null))?.config : null;
      if (Number(cfg?.limit) > 0) {
        const up = id.includes('.') ? id.slice(0, id.lastIndexOf('.')) : '';
        const count = (await nodes()).filter(n => n.parent === up && n.template === tplId).length;
        if (count >= Number(cfg.limit)) throw new Error(`这里最多只能有 ${cfg.limit} 个「${cfg.name || tplId}」，先把现在那个归档再恢复这一个`);
      }
    }
    for (const d of [from, undo?.kind === 'root' && undo.item?.dir ? resolveRoot(undo.item.dir) : '']) if (d) allowed(d);
    // 清单先读懂、改好，目录放回去以后再写；写不上就把目录挪回归档，能再试
    let relist = async () => {};
    if (undo?.kind === 'root' && undo.item) {
      const list = await fixedOf(rootsFile, []);
      if (!list.some(r => r?.id === undo.item.id)) { list.splice(Math.max(0, Math.min(undo.index ?? list.length, list.length)), 0, undo.item); relist = () => writeJson(rootsFile, list); }
    } else if (undo?.kind === 'child' && undo.item) {
      const m = await fixedOf(undo.file, null);
      if (!m) throw new Error('上级对话的清单已经不在了');
      const up = undo.trail.slice(0, -1);
      const parent = up.length ? walk(m, up)?.hit : m;
      if (!parent) throw new Error('上级对话已经不在了');
      const list = parent.children ||= [];
      if (!list.some(c => c?.id === undo.item.id)) list.splice(Math.max(0, Math.min(undo.index ?? list.length, list.length)), 0, undo.item);
      relist = async () => { await save(undo.file, m); dropList(path.dirname(undo.file)); };
    }
    if (trashed) {
      if (await stat(from).then(() => true, () => false)) throw new Error('原来的位置已经有同名的目录了');
      if (!(await isDir(trashed))) throw new Error('归档里的目录已经不在了');
      await mkdir(path.dirname(from), { recursive: true });
      await renameRetry(trashed, from);
    }
    try { await relist(); } catch (e) { if (trashed) await renameRetry(from, trashed); throw e; }
    if (from) dropList(path.dirname(from));
  }

  async function renameNode(id, name) {
    const next = cleanName(name);
    if (!next) throw new Error('名字不能空');
    const all = await nodes(), n = all.find(x => x.id === id);
    if (!n) throw new Error('没有这段对话');
    if (id === self.id) throw new Error('平台自己不能改名');
    if (!n.parent || n.auto) {
      await mkdir(n.dir, { recursive: true });
      if (await chatOf(n.dir)) await writeChat(n.dir, { name: next });
      const own = await readOwn(n.dir);
      if (own.name || !(await chatOf(n.dir))) await save(manifestOf(n.dir), { ...own, name: next });
      if (!n.parent) {
        await withRoots(async () => {
          const cur = await fixedOf(rootsFile, [], { check: Array.isArray });
          const hit = cur.find(r => r?.id === id);
          if (hit) { hit.name = next; await writeJson(rootsFile, cur); }
        });
      }
    } else {
      const m = await fixedOf(n.src.file, {}), at = walk(m, n.src.trail);
      if (!at?.hit) throw new Error('清单里找不到这一条');
      at.hit.name = next;
      await save(n.src.file, m);
      if (await chatOf(n.dir)) await writeChat(n.dir, { name: next });
      const own = await readOwn(n.dir);
      if (own.name) await save(manifestOf(n.dir), { ...own, name: next });
    }
    const parentNode = n.parent ? all.find(x => x.id === n.parent) : null;
    if (parentNode) dropList(parentNode.dir);
    return { id, name: next };
  }

  async function moveNode({ id, parent = '', beforeId = '', beforeMove }) {
    const all = await nodes(), n = all.find(x => x.id === id);
    if (!n) throw new Error('没有这段对话');
    if (id === self.id) throw new Error('平台自己不能移动');
    const targetParent = String(parent || '');
    if (beforeId === self.id) throw new Error('不能移到猫窝前面');
    if (targetParent === id || targetParent.startsWith(`${id}.`)) throw new Error('不能移到自己或自己的下级下面');
    const p = targetParent ? all.find(x => x.id === targetParent) : null;
    if (targetParent && !p) throw new Error('没有这个上级对话');
    const subNodes = all.filter(x => x.id === id || x.id.startsWith(`${id}.`));
    const subDepth = subNodes.reduce((mx, x) => Math.max(mx, x.depth - n.depth), 0);
    const nextDepth = p ? p.depth + 1 : 0;
    if (nextDepth + subDepth > 8) throw new Error('层数太深了，放不下');

    const crossParent = targetParent !== n.parent;
    if (crossParent) {
      if (!n.chat && n.auto) throw new Error('动态列表里的对话不能改变从属关系');
      if (n.template && skills) {
        const info = await skills.templateManifest?.(n.template).catch(() => null);
        const tplCfg = info?.config || null;
        const reqs = requiresOf(tplCfg);
        if (reqs.length && (!p || !reqs.includes(p.template))) {
          const names = [];
          for (const r of reqs) names.push((await skills.templateManifest?.(r).catch(() => null))?.config?.name || r);
          throw new Error(`模板「${tplCfg.name || n.template}」需要放在「${names.join('」或「')}」下面`);
        }
        if (Number(tplCfg?.limit) > 0) {
          const count = all.filter(x => x.parent === targetParent && x.template === n.template).length;
          if (count >= Number(tplCfg.limit)) throw new Error(`这里最多只能建 ${tplCfg.limit} 个「${tplCfg.name || n.template}」`);
        }
      }
    }

    const insertAt = (arr, item, beforeItem) => {
      const idx = beforeItem ? arr.indexOf(beforeItem) : -1;
      if (idx >= 0) arr.splice(idx, 0, item);
      else arr.push(item);
      return arr;
    };

    // 情形 A：同级上下排序
    if (!crossParent) {
      const sibs = all.filter(x => x.parent === targetParent && x.id !== self.id);
      if (!targetParent) {
        await withRoots(async () => {
          const cur = await fixedOf(rootsFile, [], { check: Array.isArray });
          const item = cur.find(r => r?.id === id);
          if (!item) return;
          const rest = cur.filter(r => r?.id !== id);
          const idx = beforeId ? rest.findIndex(r => r?.id === beforeId) : -1;
          if (idx >= 0) rest.splice(idx, 0, item);
          else rest.push(item);
          await writeJson(rootsFile, rest);
        });
      } else {
        const parts = sibs.map(x => x.id.slice(targetParent.length + 1));
        const myPart = id.slice(targetParent.length + 1);
        const beforePart = beforeId && beforeId.startsWith(`${targetParent}.`) ? beforeId.slice(targetParent.length + 1) : '';
        const rest = parts.filter(x => x !== myPart);
        insertAt(rest, myPart, beforePart);
        await writeChat(p.dir, { order: rest });
        dropList(p.dir);
      }
      return { id, oldId: id, moved: false, reordered: true, idMap: {} };
    }

    // 情形 B：跨父级改变从属关系
    const basePart = id.includes('.') ? id.slice(id.lastIndexOf('.') + 1) : id;
    const targetSibs = all.filter(x => x.parent === targetParent);
    let part = basePart;
    for (let i = 2; targetSibs.some(x => x.id === (targetParent ? `${targetParent}.${part}` : part)) || (!targetParent && part === self.id); i++) {
      part = `${basePart}-${i}`;
    }
    const newId = targetParent ? `${targetParent}.${part}` : part;
    const idMap = Object.fromEntries(subNodes.map(x => [x.id, newId + x.id.slice(id.length)]));

    const oldParentNode = n.parent ? all.find(x => x.id === n.parent) : null;
    const subIds = new Set(subNodes.map(x => x.id));
    const shared = all.some(x => !subIds.has(x.id) && (x.dir === n.dir || x.dir.startsWith(n.dir + path.sep)));
    const insideChats = !!chatsDir && path.resolve(n.dir).startsWith(path.resolve(chatsDir) + path.sep);
    const shouldMoveDir = insideChats && !shared && await isDir(n.dir);
    // 上级扫目录自动挂上的、目录又挪不走：换个上级会同时挂在两处
    if (n.auto && !shouldMoveDir) throw new Error('这段对话的目录挪不走，不能换到别的上级下面');
    // 要改的清单先都读一遍：读不懂就停在这，什么都还没动
    const oldFile = !n.auto && n.src?.file ? n.src.file : '';
    for (const x of [n, p, oldParentNode]) if (x && (await chatOf(x.dir))?.broken) throw new Error(`「${x.name}」的 .catbox/chat.json 坏了，先修好再移动`);
    await fixedOf(rootsFile, [], { check: Array.isArray });
    if (oldFile) await fixedOf(oldFile, {});
    if (p) await readOwn(p.dir);
    // 无痕对话（含继承来的）挪到哪都还是无痕；移进无痕对话的，连下级一起变无痕：每一段自己都写上，以后单独挪出去也不丢
    const hide = n.hidden || p?.hidden ? subNodes.filter(x => x.dir && !x.missing) : [];

    // 所有校验通过后再通知外部停掉待迁移对话的会话（避免校验失败误杀会话，又能在改目录前释放占用）
    await beforeMove?.();

    // 中途哪一步写不上就全部放回原样：目录挪回去，动过的文件还原
    const touched = [...new Set([rootsFile, oldFile, oldParentNode && chatFile(oldParentNode.dir), p && chatFile(p.dir), p && manifestOf(p.dir), chatFile(n.dir),
      ...hide.flatMap(x => [chatFile(x.dir), path.join(x.dir, NO_BACKUP_MARK)])].filter(Boolean))];
    const before = new Map();
    for (const f of touched) before.set(f, await readFile(f).catch(e => { if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return null; throw e; }));
    let nextDir = n.dir;
    try { return await moveSteps(); } catch (e) {
      if (nextDir !== n.dir) await renameRetry(nextDir, n.dir);
      for (const [f, raw] of before) {
        if (raw == null) await rm(f, { force: true }).catch(() => {});
        else await writeFile(f, raw).catch(err => console.error(`移动没成，${f} 没还原：${err.message}`));
      }
      for (const x of [p, oldParentNode]) if (x) dropList(x.dir);
      throw e;
    }

    async function moveSteps() {
    // 标记先写：目录一挪到会备份的地方就已经带着
    for (const x of hide) { await writeFile(path.join(x.dir, NO_BACKUP_MARK), ''); await writeChat(x.dir, { hidden: true }); }
    if (shouldMoveDir) {
      const stem = dirStem(n.name) || part;
      const useChildrenIn = !!(p?.childrenIn && (p.suggests.length ? p.suggests.includes(n.template) : true));
      const under = p ? path.join(p.dir, useChildrenIn ? p.childrenIn : '') : chatsDir;
      let cand = path.join(under, stem);
      for (let i = 2; path.resolve(cand) !== path.resolve(n.dir) && (all.some(x => x.dir && path.resolve(x.dir) === path.resolve(cand)) || await stat(cand).then(() => true, () => false)); i++) {
        cand = path.join(under, `${stem} ${i}`);
      }
      allowed(cand);
      if (path.resolve(cand) !== path.resolve(n.dir)) {
        await mkdir(path.dirname(cand), { recursive: true });
        await renameRetry(n.dir, cand);
        nextDir = cand;
      }
      await writeChat(nextDir, { id: part, ...(n.name !== path.basename(nextDir) ? { name: n.name } : {}) });
    }

    // 1. 从旧父级清单摘除
    if (!n.parent) {
      await withRoots(async () => {
        const cur = await fixedOf(rootsFile, [], { check: Array.isArray });
        await writeJson(rootsFile, cur.filter(r => r?.id !== id));
      });
    } else if (!n.auto && n.src?.file) {
      const m = await fixedOf(n.src.file, {});
      const at = walk(m, n.src.trail);
      if (at?.hit) {
        at.list.splice(at.list.indexOf(at.hit), 1);
        await save(n.src.file, m);
      }
    }
    if (oldParentNode) {
      const oldChat = await chatOf(oldParentNode.dir);
      if (Array.isArray(oldChat?.order)) {
        const oldPart = id.slice(oldParentNode.id.length + 1);
        await writeChat(oldParentNode.dir, { order: oldChat.order.filter(x => x !== oldPart) }).catch(() => {});
      }
      dropList(oldParentNode.dir);
    }

    // 2. 挂入新父级并写入目标顺序
    if (!targetParent) {
      await withRoots(async () => {
        const cur = await fixedOf(rootsFile, [], { check: Array.isArray });
        const rest = cur.filter(r => r?.id !== part);
        const entry = { id: part, dir: storeRoot(nextDir), ...(n.name ? { name: n.name } : {}) };
        const idx = beforeId ? rest.findIndex(r => r?.id === beforeId) : -1;
        if (idx >= 0) rest.splice(idx, 0, entry);
        else rest.push(entry);
        await writeJson(rootsFile, rest);
      });
    } else {
      const autoFound = shouldMoveDir && [p.dir, ...(p.childrenIn ? [path.resolve(p.dir, untilde(p.childrenIn))] : [])].includes(path.dirname(nextDir));
      if (!autoFound) {
        const own = await readOwn(p.dir);
        const rel = nextDir.startsWith(p.dir + path.sep) ? path.relative(p.dir, nextDir) : nextDir;
        (own.children ||= []).push({ id: part, name: n.name, dir: rel });
        await save(manifestOf(p.dir), own);
      }
      const parts = targetSibs.map(x => x.id.slice(targetParent.length + 1));
      const beforePart = beforeId && beforeId.startsWith(`${targetParent}.`) ? beforeId.slice(targetParent.length + 1) : '';
      insertAt(parts, part, beforePart);
      await writeChat(p.dir, { order: parts });
      dropList(p.dir);
    }
    return { id: newId, oldId: id, moved: true, reordered: true, idMap, dirs: { from: n.dir, to: nextDir } };
    }
  }

  // 对话不变的编号（chat.json 的 uid）：移动、改名、同名重建都认得出是不是同一段。没有的现补一个
  async function uidFor(id) {
    const n = await find(id);
    if (!n || n.missing) return '';
    if (n.uid) return n.uid;
    const uid = randomUUID();
    await writeChat(n.dir, { uid });
    return uid;
  }

  // 建、删、恢复、改名、移动排着队来：两边同时改不互相盖清单
  let line = Promise.resolve();
  const inLine = fn => (...a) => { const run = line.catch(() => {}).then(() => fn(...a)); line = run; return run; };
  return {
    nodes, find, trail, add: inLine(add), remove: inLine(remove), restore: inLine(restore), rename: inLine(renameNode), move: inLine(moveNode), uidFor: inLine(uidFor),
    writeChat, chatOf,
    roots, rootsFile,
  };
}
