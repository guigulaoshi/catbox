// 对话树：一段对话是一个目录，目录里的 .catbox/chat.json 标出它是一段对话（{ id, template?, name?, backup? }）。
// 一段对话只来自一个模板（templates/<名>/template.json），页（tabs）和服务（services）跟着模板走、固定不拼：
//   tabs: [{ id?, name, url 或 file, empty?, keep?, mobile? }]
//   services: [{ name, command?, cwd?, port, idle?, auto? }]（有 command 和 port 默认按需起停，闲 idle 分钟睡）
//   requires: 需要的上级模板编号，或几种上级都行时写一组（不写放哪都行）
//   requiresTemplates: 代码里要用到的别的模板编号（没装齐就不能用这个模板建对话）
//   suggests: 推荐的下级模板编号（在「新对话」里排在空白对话后面）
//   childrenIn: 下级对话建在哪个子目录（如自媒体的 videos）
//   limit: 同一个上级里最多几份（1 = 只能有一份；不写或 0 不限）
//   dirs: 新建时自动创建的子目录（如视频的 sources/drafts/project/final）
// 界面地址里的 {dir}、{name} 换成这个对话的目录和名字（网址编码），{up} 换成上级目录地址（/raw/<上级编号>），
// {template} 换成模板目录，{data} 换成 <对话目录>/.catbox/tabs/<页编号>。
// 直接子目录和 childrenIn 那个子目录里带 .catbox/chat.json的自动挂为下级，层数不限（树最多展开 8 层）。
// 最上面一层记在个人数据目录的 roots.json：[{ id, dir }]，无痕的另记在运行目录的 hidden-roots.json，下级里无痕的（catbox.json 的 children、chat.json 的 order 里那几条）另记在 hidden-children.json（都不进快照，见 core/private-list.mjs）；平台自己（猫窝）永远排第一：目录是 chats/猫窝（个人数据），清单在平台代码的 catbox.json（self.manifest）。
// 编号是一路的 id 用点连起来（life.reading），对话、文件、服务都按它认。
import { shiftTemplate } from './svc-ports.mjs';
import { statSync } from 'node:fs';
import { lstat, mkdir, readdir, readFile, rm, stat, unlink, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import path from 'node:path';
import { readJson, renameRetry, writeJson } from '../lib/agent/jsonfile.mjs';
import { backupSkipsName, isHiddenDir, NO_BACKUP_MARK } from './snapshot-plan.mjs';
import { execShell, fillCommand, osKey, strayNetPath } from '../lib/os.mjs';
import { insideReal as within, real as realDir } from '../lib/isolate.mjs';
import { HIDDEN_KIDS, HIDDEN_ROOTS, mergeList, saveList, unclash } from './private-list.mjs';
import { ensureChatAgents } from './chat-agents.mjs';
import { moveToTrash, trashDir } from '../lib/trash.mjs';
import { requiresOf } from './skills.mjs';
import { slug } from '../lib/slug.mjs';
import { tabIdOk } from './template-check.mjs';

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

const ID_MAX = 200;
// 编号会拿去当文件名：Mac、Windows 的盘默认不分大小写，只差大小写的也算重名
export const sameId = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
export const idOk = id => typeof id === 'string' && id.length <= ID_MAX && id.split('.').every(p => PART.test(p));
// 重名就往后编号：主干先截短，给后缀留位子（一截最长 60，整个编号最长 ID_MAX），编出来的照样合规、打得开
const PART_MAX = 60;
const clip = (s, n) => [...s].reduce((a, c) => (a.length + c.length > n ? a : a + c), '');
function numbered(base, taken, max = PART_MAX) {
  if (base.length <= max && !taken(base)) return base;
  for (let i = 2; ; i++) { const tail = `-${i}`, id = clip(base, max - tail.length).replace(/-+$/, '') + tail; if (!taken(id)) return id; }
}
const untilde = d => (d === '~' || d.startsWith('~/') || d.startsWith('~\\') ? path.join(homedir(), d.slice(1)) : d);
const isDir = d => stat(d).then(i => i.isDirectory(), () => false);
const normList = v => (Array.isArray(v) ? v : (typeof v === 'string' && v.trim() ? [v] : [])).map(s => String(s || '').trim()).filter(Boolean);
export { slug };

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
  // 保留名带后缀的（nul.txt）也是设备名，「-」要加在点前面，加在末尾还是保留名
  const safe = s.replace(/^(con|prn|aux|nul|com\d|lpt\d)(?=\.|$)/i, '$1-');
  return backupSkipsName(safe) ? `${safe}-` : safe;
};

export function createTree({ home, rootsFile = path.join(home, 'roots.json'), hiddenRootsFile = path.join(home || path.dirname(rootsFile), HIDDEN_ROOTS), hiddenKidsFile = path.join(path.dirname(hiddenRootsFile), HIDDEN_KIDS), uidsFile = home ? path.join(home, 'uids.json') : '', self, rootDir = '', chatsDir = '', skills = null, trash = trashDir(), listMs = 30000, onBroken = null, onNoTemplate = null, deny = null, os = osKey() }) {
  // 模板在 template.json 的 os 里写了只支持哪些系统（mac / win / linux）：别的系统上建不了，已有的页面换成说明页、不起服务
  const unsupported = cfg => (Array.isArray(cfg?.os) && cfg.os.length && !cfg.os.includes(os) ? cfg.os.map(k => ({ mac: 'macOS', win: 'Windows', linux: 'Linux' }[k] || k)).join('、') : '');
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
  let nodesJob = null;
  const invalidateNodes = () => { nodesJob = null; };
  const save = (file, value) => writeJson(file, value, { pretty: true, mode: 0o644 });
  async function writeChat(dir, patch) {
    const cur = await chatOf(dir, { strict: true });
    // 坏了的不拿新内容整个盖掉（模板、图标这些就丢了）：先修好
    if (cur?.broken) throw new Error('这段对话的 .catbox/chat.json 坏了，先修好再改');
    const next = { ...(cur || {}), ...patch };
    for (const [k, v] of Object.entries(next)) if (v === undefined || (v === false && k !== 'location') || v === '') delete next[k];
    await mkdir(path.join(dir, '.catbox'), { recursive: true });
    await save(chatFile(dir), next);
    invalidateNodes();
    if (patch.uid) await noteOne(dir, patch.uid).catch(e => console.error(`uid 对照表没记上：${e.message}`));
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
  const rootsPart = file => fixedOf(file, [], { check: Array.isArray });
  const readRoots = async () => mergeList(await rootsPart(rootsFile), await rootsPart(hiddenRootsFile));
  // 无痕的写进运行目录那份。目录这会儿不在（外置盘没插）或 chat.json 坏了看不出来的，原来在哪份就还在哪份
  async function writeRoots(list) {
    const secretWas = await rootsPart(hiddenRootsFile), was = new Set(secretWas.map(r => r?.id)), secret = new Set();
    for (const r of list) {
      if (typeof r?.dir !== 'string') continue;
      const dir = resolveRoot(r.dir), meta = was.has(r.id) && !isHiddenDir(dir) ? await chatOf(dir) : null;
      if (isHiddenDir(dir) || (was.has(r.id) && (!meta || meta.broken))) secret.add(r);
    }
    await saveList({ list, isSecret: r => secret.has(r), secretWas, writeOpen: l => writeJson(rootsFile, l), writeSecret: l => writeJson(hiddenRootsFile, l) });
    invalidateNodes();
  }
  // 老数据：无痕的还记在 roots.json 里，搬过去。没有要搬的不写
  const settleRoots = () => withRoots(async () => {
    const open = await rootsPart(rootsFile), own = await rootsPart(hiddenRootsFile), secret = new Set(own.map(r => r?.id));
    if (unclash(open, own, (r, x) => typeof r.dir !== 'string' || resolveRoot(x.dir) === resolveRoot(r.dir))) await writeJson(rootsFile, open);
    if (open.some(r => typeof r?.dir === 'string' && (secret.has(r.id) || isHiddenDir(resolveRoot(r.dir))))) await writeRoots(await readRoots());
  });
  // —— 下级里的无痕对话 ——
  // 上级的 catbox.json、chat.json 会进快照：里面属于无痕下级的那几条（清单条目、排序里的编号）另记在运行目录，读出来还是一份。
  // 按上级的 uid 记，上级改名、移动都跟着；整个拷出来的目录带着同一个 uid，记的那个目录还在就不认拷贝
  const goodBook = v => v && typeof v === 'object' && !Array.isArray(v);
  const kidsOf = () => fixedOf(hiddenKidsFile, {}, { check: goodBook });
  async function recOf(dir, book, meta) {
    const uid = meta?.uid, rec = typeof uid === 'string' && Object.hasOwn(book, uid) ? book[uid] : null;
    if (!goodBook(rec)) return null;
    const was = typeof rec.dir === 'string' ? resolveRoot(rec.dir) : dir;
    if (was !== path.resolve(dir) && realDir(was) !== realDir(dir) && (await chatOf(was))?.uid === uid) return null;
    return { children: Array.isArray(rec.children) ? rec.children : [], order: Array.isArray(rec.order) ? rec.order : [] };
  }
  const recNow = async dir => recOf(dir, await kidsOf(), await chatOf(dir));
  async function putRec(dir, patch) {
    const book = await kidsOf(), meta = await chatOf(dir), had = await recOf(dir, book, meta);
    const next = { children: [], order: [], ...had, ...patch };
    if (!next.children.length && !next.order.length) { if (had) { delete book[meta.uid]; await writeJson(hiddenKidsFile, book); } return; }
    let uid = meta?.uid;
    if (!uid || (!had && Object.hasOwn(book, uid))) { uid = randomUUID(); await writeChat(dir, { uid }); }
    book[uid] = { dir: storeRoot(path.resolve(dir)), ...next };
    await writeJson(hiddenKidsFile, book);
  }
  const kidDir = (dir, c) => { const given = c.dir ? path.resolve(dir, untilde(String(c.dir))) : ''; return given && given !== dir ? given : path.join(dir, String(c.id)); };
  const withKids = (m, rec) => (rec?.children.length ? { ...m, children: mergeList(Array.isArray(m.children) ? m.children : [], rec.children) } : m);
  // 要写回的下级清单：读出来带着无痕的，写的时候再分开
  const openManifest = async (file, fallback = {}) => { const m = await fixedOf(file, fallback, { check: goodBook }); return m && withKids(m, await recNow(path.dirname(file))); };
  async function saveManifest(file, m) {
    const dir = path.dirname(file), list = Array.isArray(m.children) ? m.children : [], secretWas = (await recNow(dir))?.children || [], was = new Set(secretWas.map(c => c?.id)), secret = new Set();
    for (const c of list) {
      if (!c?.id) continue;
      const d = kidDir(dir, c), meta = was.has(c.id) && !isHiddenDir(d) ? await chatOf(d) : null;
      if (isHiddenDir(d) || (was.has(c.id) && (!meta || meta.broken))) secret.add(c);
    }
    if (!secret.size && !secretWas.length) return save(file, m);
    const { children, ...rest } = m;
    // 清单里只剩无痕的、本来也没有这个文件：不在用户的目录里建一个空的
    const writeOpen = async l => { if (l.length || Object.keys(rest).length || await stat(file).catch(() => null)) await save(file, l.length ? { ...rest, children: l } : rest); };
    await saveList({ list, isSecret: c => secret.has(c), secretWas, writeOpen, writeSecret: l => putRec(dir, { children: l }) });
  }
  // 排序：parts 是这一层各段的编号，secret(编号) 是不是无痕的
  async function saveOrder(dir, parts, secret) {
    const secretWas = (await recNow(dir))?.order || [];
    await saveList({ list: parts.map(id => ({ id })), isSecret: x => secret(x.id), secretWas, writeOpen: l => writeChat(dir, { order: l.map(x => x.id) }), writeSecret: l => putRec(dir, { order: l }) });
  }
  // 这一段不在这个上级下面了：排序里去掉它
  async function dropOrder(up, part, all) {
    const order = orderOf(await chatOf(up.dir), await recNow(up.dir));
    if (order.includes(part)) await saveOrder(up.dir, order.filter(x => x !== part), x => { const s = all.find(n => n.id === `${up.id}.${x}`); return !s || !!s.hidden; });
  }
  const orderOf = (meta, rec) => mergeList((Array.isArray(meta?.order) ? meta.order : []).map(x => ({ id: String(x) })), rec?.order || []).map(x => x.id);
  // 老数据：无痕下级还记在上级的清单和排序里，搬过去；排序里早就没了的编号（可能是删掉的无痕对话）也搬。没有要搬的不写
  const settleKids = async () => {
    const all = await nodes();
    for (const n of all) {
      if (n.hidden || n.missing || !n.own) continue;
      try {
        const file = manifestOf(n.dir), raw = await readOwn(n.dir), rec = await recNow(n.dir), open = Array.isArray(raw.children) ? raw.children : [];
        if (rec && unclash(open, rec.children, (x, y) => kidDir(n.dir, x) === kidDir(n.dir, y))) await save(file, raw);
        if (open.some(c => c?.id && (isHiddenDir(kidDir(n.dir, c)) || rec?.children.some(x => x.id === c.id)))) await saveManifest(file, withKids(raw, rec));
        const meta = await chatOf(n.dir), order = Array.isArray(meta?.order) ? meta.order.map(String) : [];
        const shown = new Set(all.filter(x => x.parent === n.id && !x.hidden).map(x => x.id.slice(n.id.length + 1)));
        if (order.some(x => !shown.has(x))) await saveOrder(n.dir, orderOf(meta, rec), x => !shown.has(x));
      } catch (e) { console.error(`「${n.name}」下面无痕对话的条目没搬成：${e.message}`); }
    }
  };
  const roots = async () => { const list = mergeList(...await Promise.all([rootsFile, hiddenRootsFile].map(f => rootsPart(f).catch(() => [])))); return [{ id: self.id, dir: self.dir }, ...list.filter(r => r && PART.test(r.id || '') && r.id !== self.id && typeof r.dir === 'string')]; };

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
        const { name: _sn, description: _sd, icon: _si, iconMotion: _sm, requiresSkills: _rs, ...written } = info.config;
        // 这一套换了端口（另装的第二套）：模板写的默认端口整体平移（core/svc-ports.mjs）
        const { config: rest, bad } = shiftTemplate(written);
        for (const b of bad) { const key = `port\n${templateId}\n${b.port}`; if (!reported.has(key)) { reported.add(key); console.error(`模板「${templateId}」的服务端口用不了（${b.why}，${b.port}）：设环境变量 CATBOX_SVC_OFFSET 换一个偏移`); } }
        const expandStr = v => (typeof v === 'string' ? v.replace(/\{template\}/g, info.dir) : v);
        const expandCmd = v => (typeof v === 'string' ? fillCommand(v, info.dir) : v);
        const expandUrl = v => String(v).replace(/\{template\}/g, encodeURIComponent(info.dir));
        const merged = { ...rest };
        const rawTabs = Array.isArray(rest.tabs) ? rest.tabs : null;
        if (rawTabs) {
          merged.tabs = rawTabs.map(u => (u && typeof u === 'object'
            ? { ...u, ...(u.url ? { url: expandUrl(u.url) } : {}), ...(u.file ? { file: expandStr(u.file) } : {}), ...(typeof u.empty === 'string' && u.empty ? { empty: path.resolve(info.dir, expandStr(u.empty)) } : {}) }
            : u));
        }
        if (Array.isArray(rest.services)) {
          merged.services = rest.services.map(s => (s && typeof s === 'object' ? { ...s, command: expandCmd(s.command || ''), cwd: expandStr(s.cwd || '.') } : s));
        }
        for (const k of ['app', 'busy']) if (typeof rest[k] === 'string') merged[k] = expandStr(rest[k]);
        for (const k of ['list', 'inventory']) if (typeof rest[k] === 'string') merged[k] = expandCmd(rest[k]);
        if (rest.backup && typeof rest.backup === 'object') merged.backup = { ...rest.backup, ...(typeof rest.backup.command === 'string' ? { command: expandCmd(rest.backup.command) } : {}) };
        else if (typeof rest.backup === 'string') merged.backup = expandCmd(rest.backup);
        if (rest.test && typeof rest.test === 'object') merged.test = { ...rest.test, command: expandCmd(rest.test.command || ''), cwd: expandStr(rest.test.cwd || info.dir) };
        else if (typeof rest.test === 'string') merged.test = { command: expandCmd(rest.test), cwd: info.dir };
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

  async function expand(out, { id, dir, base, parent, depth, src, sameDir, listedChildren = src ? [] : base.children, parentHidden = false, parentLocation = true, fallbackName = '' }) {
    if (depth > 8 || out.some(n => n.id === id)) return;
    // 猫窝的清单（catbox.json）跟着平台代码走，个人数据目录在 chats/ 下：self.manifest 指着它；用户在猫窝下面建的下级记在个人目录那份里
    const selfManifest = id === self.id && self.manifest;
    const own = sameDir ? {} : selfManifest ? await readJson(self.manifest, {}) : await read(dir), file = selfManifest ? self.manifest : manifestOf(dir);
    // 清单里写的是默认端口；这一套换了端口（试用版、另起的一套）就照实际的报，「资源」看的才是自己这一套
    if (selfManifest && self.ports && Array.isArray(own.services)) own.services = own.services.map(s => ({ ...s, port: self.ports[s.port] || s.port }));
    const missing = !base.auto && !(await isDir(dir));
    const chatMeta = missing ? null : await chatOf(dir);
    const secretRec = sameDir || !chatMeta ? null : await recOf(dir, kidBook, chatMeta);
    const rawM = { ...base, ...own };
    const templateId = pickTemplateId(chatMeta, rawM);
    const { tplBase, templateDir, skillFiles } = await loadTemplate(templateId);
    // 写着用某个模板、模板却不在了（改了名、删了、这台电脑没有）：照空对话显示，报一次，别悄悄把页面和技能都弄没
    if (templateId && skills?.templateManifest && !templateDir && !missing) {
      const key = `${dir}\n${templateId}`;
      if (!reported.has(key)) { reported.add(key); try { onNoTemplate?.({ id, dir, template: templateId, name: chatMeta?.name || path.basename(dir) }); } catch {} }
    }
    // chat.json 自己加的页接在后面：没加之前看得到的那几页（自己的清单、上级清单里写的、模板的）一页不少
    const under = [own.tabs, base.tabs, tplBase.tabs].find(Array.isArray) || [];
    const m = { ...tplBase, ...base, ...own, ...(chatMeta?.name ? { name: chatMeta.name } : {}), ...(typeof chatMeta?.icon === 'string' && chatMeta.icon.trim() ? { icon: chatMeta.icon.trim() } : {}), ...(chatMeta?.backup ? { backup: chatMeta.backup } : {}), ...(Array.isArray(chatMeta?.tabs) ? { tabs: [...under, ...chatMeta.tabs] } : {}) };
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
    const offlineTab = typeof m.offline?.tab === 'string' ? m.offline.tab.trim() : '';
    // 页编号不重样：两页同名（模板一页、chat.json 又加一页同名的）时后面的编号带 -2、-3，不然点哪个都只开第一页
    const usedTab = new Set();
    const tabs = rawTabs
      .filter(u => u && u.name && (u.url || u.file))
      .map(u => {
        const want = tabIdOk(u.id) ? u.id.trim() : (slug(u.name) || 'tab');   // 编号会拼进 {data} 的路径，写得不对的不用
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
          ...(offlineTab && tid === offlineTab ? { writeHost: true } : {}),
          ...(u.file && typeof u.empty === 'string' && u.empty ? { emptyFile: path.resolve(dir, u.empty) } : {}),
        };
      });
    const only = unsupported(tplBase);
    if (only) for (const t of tabs) {
      t.url = `/unsupported.html?name=${encodeURIComponent(String(tplBase.name || templateId))}&en=${encodeURIComponent(String(tplBase.en?.name || tplBase.name || templateId))}&only=${encodeURIComponent(only)}`;
      delete t.emptyFile;
    }
    const services = (Array.isArray(m.services) && !only ? m.services : []).filter(s => s && s.name).map(s => ({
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
    if (!missing) void skills?.syncChatSkills?.(dir, templateId);
    const isHidden = !!(chatMeta?.hidden || parentHidden);
    const isLocation = typeof chatMeta?.location === 'boolean'
      ? chatMeta.location
      : (typeof tplBase?.location === 'boolean' ? tplBase.location : parentLocation);
    const tplRequires = requiresOf(tplBase);
    const tplLimit = Number(tplBase.limit) > 0 ? Number(tplBase.limit) : 0;
    out.push({
      id, name, dir, parent, depth, group: String(base.group || ''),
      location: isLocation,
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
      auto: !!base.auto, ...(base.made === true ? { made: true } : {}), chat: !!chatMeta, ...(uidOfDir(dir, chatMeta) ? { uid: uidOfDir(dir, chatMeta) } : {}),
      inventory: typeof m.inventory === 'string' ? m.inventory : '',
      backup, test, app: typeof m.app === 'string' && m.app ? path.resolve(dir, m.app) : '',
      busy: typeof m.busy === 'string' ? m.busy : '',
    });
    const kids = [...(src && Array.isArray(base.children) ? base.children.map(c => ({ c, src: { file: src.file, trail: [...src.trail, c?.id] } })) : []), ...[...(selfManifest && path.resolve(self.manifest) !== manifestOf(dir) ? [[own, file], [withKids(await read(dir), secretRec), manifestOf(dir)]] : [[withKids(own, secretRec), file]])].flatMap(([o, f]) => (Array.isArray(o.children) ? o.children.map(c => ({ c, src: { file: f, trail: [c?.id] } })) : []))]
      .filter(({ c }) => c && PART.test(c.id || ''))
      .map(k => { const given = k.c.dir ? path.resolve(dir, untilde(String(k.c.dir))) : ''; return { ...k, dir: given && given !== dir ? given : path.join(dir, k.c.id) }; });
    // 列表命令也能给目录里的下级带分组。目录和编号仍以 chat.json 为准。
    if (Array.isArray(listedChildren)) {
      for (const c of listedChildren) {
        if (!c || typeof c.dir !== 'string' || path.basename(c.dir) !== c.dir || c.dir.startsWith('.')) continue;
        const cdir = path.join(dir, c.dir), meta = await chatOf(cdir);
        if (!meta || meta.unlisted) continue;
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
        if (!t || t.unlisted) continue;
        let part = PART.test(t.id || '') ? t.id : slug(e.name);
        if (!part) continue;
        const clash = kids.find(k => sameId(k.c.id, part));
        if (clash) {
          // 同一层两段编号一样、或只差大小写（在访达里拷贝了对话文件夹，chat.json 跟着拷过去了）：上回就是这个编号的那段留着，另一段换个新编号写回它自己的 chat.json，两段都挂着、各是各的
          const fresh = d => numbered(slug(path.basename(d)) || 'chat', f => kids.some(k => sameId(k.c.id, f)));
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
    const customOrder = orderOf(chatMeta, secretRec);
    if (customOrder.length) { const rank = k => { const i = customOrder.indexOf(k.c.id); return i < 0 ? customOrder.length : i; }; kids.sort((a, b) => rank(a) - rank(b)); }
    for (const { c, src: s, dir: cdir, listedChildren } of kids) await expand(out, { id: `${id}.${c.id}`, dir: cdir, base: c, parent: id, depth: depth + 1, src: s, sameDir: false, listedChildren, parentHidden: isHidden, parentLocation: isLocation });
  }

  let claimed = new Set();
  // 上回列出来的各段在哪个目录（编号撞了时认哪段是原来的）
  let known = new Map();
  let kidBook = {};
  // 同一时刻并发进来的多次 nodes() 共享同一次扫盘，避免高并发/轮询叠加把磁盘打满；写操作时立即清掉 nodesJob，保证写后首次读必重扫
  async function scanNodes() {
    const out = [], rs = await roots();
    kidBook = await kidsOf().catch(() => ({}));
    await readUids();
    claimed = new Set(rs.map(r => (r.id === self.id ? path.resolve(untilde(r.dir)) : resolveRoot(r.dir))));
    for (const r of rs) await expand(out, { id: r.id, dir: r.id === self.id ? path.resolve(untilde(r.dir)) : resolveRoot(r.dir), base: r.made === true ? { made: true } : {}, parent: '', depth: 0, src: { file: rootsFile, trail: [r.id] }, sameDir: false, fallbackName: typeof r.name === 'string' ? r.name.trim() : '' });
    known = new Map(out.map(n => [n.id, n.dir]));
    // 两段带着同一个 uid（整个文件夹被手工拷了一份）：只有原来那段算它的，拷来的先当没有，settleUids 给它发新的
    const first = new Map();
    for (const n of out) if (n.uid) { const x = first.get(n.uid); if (!x) { first.set(n.uid, n); continue; } const mine = owner(n.uid, n, x); delete (mine === n ? x : n).uid; first.set(n.uid, mine); }
    return out;
  }
  function nodes() {
    if (!nodesJob) {
      const job = nodesJob = scanNodes().finally(() => { if (nodesJob === job) nodesJob = null; });
    }
    return nodesJob;
  }
  // —— uid 对照表（运行目录 uids.json：{ uid: 目录 }）：chat.json 坏了照它认回来，不发新的；两个目录带着同一个 uid 时认得出哪个是原来的 ——
  let uidDirs = {};
  const uidByDir = new Map();
  const loadUids = async () => { uidDirs = (uidsFile && await readJson(uidsFile, {})) || {}; uidByDir.clear(); for (const [u, d] of Object.entries(uidDirs)) uidByDir.set(resolveRoot(d), u); };
  let uidsRead = null;
  const readUids = () => (uidsRead ||= loadUids());
  // 目录这会儿不在（外置盘没插）的也照表认：不然它名下的记录会被当成没主的
  const uidOfDir = (dir, meta) => (typeof meta?.uid === 'string' && meta.uid) || (!meta || meta.broken ? uidByDir.get(path.resolve(dir)) || '' : '');
  // 记着的那个目录是原来的；没记过的，清单里写着的先于自动认出来的，再看哪个目录建得早（不看 chat.json：它每次改都是新文件）
  const bornAt = dir => { try { return statSync(dir).birthtimeMs; } catch { return Infinity; } };
  const owner = (uid, a, b) => { const was = uidDirs[uid] && resolveRoot(uidDirs[uid]); return was === path.resolve(a.dir) ? a : was === path.resolve(b.dir) ? b : a.auto !== b.auto ? (a.auto ? b : a) : bornAt(a.dir) < bornAt(b.dir) ? a : b; };
  // 彻底删掉的：对照表里也去掉
  async function dropUids(uids) { await readUids(); const next = Object.fromEntries(Object.entries(uidDirs).filter(([u]) => !uids.includes(u))); if (uidsFile && Object.keys(next).length !== Object.keys(uidDirs).length) { await writeJson(uidsFile, next); await loadUids(); } }
  // 没有 uid 的补上，拷来的换新的，记下各在哪个目录。写不进去的（只读、坏了）跳过，下次再来
  async function settleUids() {
    const all = await nodes(), next = { ...uidDirs };
    for (const n of all) {
      if (n.missing || n.uid || !n.chat) continue;   // 没有 chat.json 的（外面挂进来的目录）不替它建，用到时 uidFor 再补
      const meta = await chatOf(n.dir, { strict: true });
      if (meta?.broken) continue;
      const uid = randomUUID();
      try { await writeChat(n.dir, { uid }); n.uid = uid; } catch (e) { console.error(`${n.id} 没补上 uid：${e.message}`); }
    }
    await noteUids(all, next);
  }
  // 对照表跟着新建、移动、改名、恢复当场记：等下次起来才记的话，这中间手工拷一份就分不清谁是原来的
  async function noteUids(all = null, next = { ...uidDirs }) {
    if (!uidsFile) return;
    for (const n of all || await nodes()) if (n.uid && !n.missing) next[n.uid] = storeRoot(path.resolve(n.dir));
    if (JSON.stringify(next) !== JSON.stringify(uidDirs)) { await writeJson(uidsFile, next); await loadUids(); }
  }
  // 刚发了 uid 的一段：只记它，不为这个重扫一遍
  async function noteOne(dir, uid) { if (!uidsFile) return; await readUids(); const at = storeRoot(path.resolve(dir)); if (uidDirs[uid] === at) return; await writeJson(uidsFile, { ...uidDirs, [uid]: at }); await loadUids(); }
  const noted = fn => async (...a) => { const got = await fn(...a); invalidateNodes(); await noteUids().catch(e => console.error(`uid 对照表没记上：${e.message}`)); return got; };
  const find = async id => (idOk(id) ? (await nodes()).find(n => n.id === id) || null : null);
  async function trail(id) { const all = await nodes(), out = []; for (let n = all.find(x => x.id === id); n; n = all.find(x => x.id === n.parent)) out.unshift(n); return out; }

  const walk = (m, trail) => { let list = m.children ||= [], hit = null; for (const [i, part] of trail.entries()) { hit = list.find(c => c?.id === part); if (!hit) return null; if (i < trail.length - 1) list = hit.children ||= []; } return { list, hit }; };

  // fresh(id)：目录是这次新建的（以前没有）时调，调用方据此记下「不接目录里以前的会话」——同一路径上归档掉的旧对话不能被新对话接回来
  async function add({ parent = '', name, dir = '', group = '', id: want = '', template = '', plain = false, hidden = false, uid = '', fresh = null }) {
    uid ||= randomUUID();   // 建的时候就带上：归档恢复后靠它把这台设备上没发出的草稿认回来
    name = cleanName(name);
    if (!name) throw new Error('名字不能空');
    const tplId = String(template || '').trim();
    const all = await nodes();
    const p = parent ? all.find(n => n.id === parent) : null;
    if (parent && !p) throw new Error('没有这个上级对话');
    // 编号一级一级接起来，总长有限：上级的已经很长时，这一截短一点（留几位给重名时的编号）
    const room = Math.min(PART_MAX, ID_MAX - (parent ? parent.length + 1 : 0));
    if (room < 8) throw new Error('层数太深了，不能再往下加');
    const part = clip(PART.test(want) ? want : slug(name), room).replace(/-+$/, '') || `chat-${randomUUID().slice(0, 6)}`.slice(0, room);
    // 网络路径连 stat 都不做
    if (strayNetPath(dir, [chatsDir, ...all.map(n => n.dir)])) throw new Error('这个目录不能用');
    if (p && p.depth >= 8) throw new Error('层数太深了，不能再往下加');
    const isHidden = !!(hidden || p?.hidden);
    let tplCfg = null;
    if (tplId && skills) {
      const info = await skills.templateManifest?.(tplId).catch(() => null);
      tplCfg = info?.config || null;
      // 没有这个模板（拼错、删了）：不悄悄建成空对话
      if (!info && skills.templateManifest) throw new Error('没有这个模板');
      if (unsupported(tplCfg)) throw new Error(`模板「${tplCfg.name || tplId}」只支持 ${unsupported(tplCfg)}`);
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
      await readRoots();
      const rs = await roots();
      if (all.some(n => n.dir && path.resolve(n.dir) === real)) throw new Error('这个目录已经是一段对话了，换个名字或目录');
      const id = numbered(part, x => rs.some(r => sameId(r.id, x)), room);
      await mkdir(real, { recursive: true });
      await mkdir(path.join(real, '.catbox'), { recursive: true });
      await ensureChatAgents(real, chatsDir, name, { skipRoot: baseRoot });
      await relisted(real);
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
        const cur = await readRoots();
        await writeRoots([...cur, { id, dir: storeRoot(real), name }]);
      });
      return id;
    }
    const id = numbered(part, x => all.some(n => sameId(n.id, `${parent}.${x}`)), room);
    const useChildrenIn = !plain && p.childrenIn && (p.suggests.length ? p.suggests.includes(tplId) : true);
    // 目录名：斜杠冒号换成 -，去掉开头的点、空格和连字符；那里已经是一段对话了就往后编号，不跟它共用一个目录
    let real = dir ? resolveAddDir(p.dir, dir) : '';
    if (!real) {
      const stem = dirStem(name) || part, under = path.join(p.dir, useChildrenIn ? p.childrenIn : '');
      real = path.join(under, stem);
      for (let i = 2; await chatOf(real); i++) real = path.join(under, `${stem} ${i}`);
    } else if (real !== p.dir && all.some(n => n.dir && path.resolve(n.dir) === real)) throw new Error('这个目录已经是一段对话了');
    const isNew = !(await stat(real).catch(() => null));
    // 名字正好对上一个已经有东西的目录：那是用户的，接着用，但不算 CatBox 建的（彻底删除时留着）
    const adopted = !dir && !isNew && (await readdir(real).catch(() => [''])).length > 0;
    allowed(real);
    await readOwn(p.dir);   // 上级的清单读不了就停在这，还没建目录
    await mkdir(real, { recursive: true });
    if (real === p.dir) throw new Error('下级对话要有自己的目录');
    const rel = real.startsWith(p.dir + path.sep) ? path.relative(p.dir, real) : real;
    await mkdir(path.join(real, '.catbox'), { recursive: true });
    await ensureChatAgents(real, chatsDir, name, { skipRoot: baseRoot });
    await relisted(real);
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
    const found = !dir && !adopted && [p.dir, ...(p.childrenIn ? [path.resolve(p.dir, untilde(p.childrenIn))] : [])].includes(path.dirname(real));
    await mkdir(p.dir, { recursive: true });
    const own = await openManifest(manifestOf(p.dir));
    if (!found || group) {
      (own.children ||= []).push({ id, name, dir: rel, ...(group ? { group } : {}), ...(dir || adopted ? {} : { made: true }) });   // made：目录是 CatBox 建的，不是用户指定的
      await saveManifest(manifestOf(p.dir), own);
    }
    dropList(p.dir);
    if (isNew) await fresh?.(`${parent}.${id}`);
    return `${parent}.${id}`;
  }

  // 归档、彻底删除时目录动不动：对话总目录里的、CatBox 自己建的（清单里记着 made，或上级目录里自动认出来的）跟着走；用户自己指定的外部目录只从列表摘出。
  // 彻底删除找不回来，列表命令列出来、自己不是对话的外部目录也不动；别的对话还在用的不动
  const isUnder = (dir, up) => path.resolve(dir).startsWith(path.resolve(up) + path.sep);
  // 目录在盘上真正的位置（上级里的软链解开，大小写不同算同一个；自己是软链的停在链接这一层，删它只删链接）
  const spots = new WeakMap();
  function spotOf(x, all) {
    if (!spots.has(all)) spots.set(all, new Map());
    const seen = spots.get(all);
    if (!seen.has(x.dir)) { const dir = path.resolve(x.dir); seen.set(x.dir, { at: path.join(realDir(path.dirname(dir)), path.basename(dir)), real: realDir(dir) }); }
    return seen.get(x.dir);
  }
  // 删掉 n 的目录会不会带走 x 的：照写法、照链接的位置、照真正的位置，有一样在里面就算
  const covers = (n, x, all) => {
    if (x.dir === n.dir || isUnder(x.dir, n.dir)) return true;
    const top = spotOf(n, all).at, it = spotOf(x, all);
    return within(it.at, top) || within(it.real, top);
  };
  const isShared = (n, all, ids) => all.some(x => !ids.has(x.id) && covers(n, x, all));
  function takesDir(n, all, { purge = !!n.hidden } = {}) {
    if (chatsDir && isUnder(n.dir, chatsDir) && within(spotOf(n, all).at, realDir(chatsDir))) return true;
    if (n.made) return !purge || n.chat;
    if (!n.parent) return false;
    const up = all.find(x => x.id === n.parent), inUp = !!up && isUnder(n.dir, up.dir);
    if (n.auto) return !purge || (n.chat && inUp);
    return !chatsDir && inUp;
  }
  // 彻底删掉这一段时真会从磁盘上删掉的目录（连同下级的；套在里面的不重复列）：[{ dir, keep }]，keep 是套在它里面、用户自己指定的目录，绕开不删
  function purgeDirs(n, all) {
    const under = all.filter(x => x.id === n.id || x.id.startsWith(`${n.id}.`)), ids = new Set(under.map(x => x.id)), out = [];
    for (const x of under) if (takesDir(x, all, { purge: true }) && !isShared(x, all, ids) && !out.some(d => x.dir === d || isUnder(x.dir, d))) out.push(x.dir);
    const mine = under.filter(x => !takesDir(x, all, { purge: true }));
    return out.filter(d => !out.some(o => o !== d && isUnder(d, o))).map(dir => ({ dir, keep: mine.filter(x => covers({ dir }, x, all)).flatMap(x => Object.values(spotOf(x, all))) }));
  }
  // 列表要标出来的：删这一段时目录留着（outside），留着的目录里 CatBox 建的下级会删（inner）
  function dirFate(n, all) {
    if (!n.hidden) return takesDir(n, all) ? {} : { outside: true };
    const dirs = purgeDirs(n, all);
    return dirs.some(d => d.dir === n.dir && !d.keep.length) ? {} : { outside: true, ...(dirs.length ? { inner: true } : {}) };
  }
  async function purgeDir(dir, keep = []) {
    if (!(await isDir(dir))) return;
    const top = path.join(realDir(path.dirname(dir)), path.basename(dir));
    if (keep.some(k => within(top, k))) return;
    // 对话目录本身是软链：只删这个链接，它指着的东西不是这段对话的
    if ((await lstat(dir).catch(() => null))?.isSymbolicLink()) { await unlink(dir); return; }
    // .catbox 最后删：半路停下时，这一段还认得自己是无痕的
    try {
      if (keep.some(k => within(k, top))) {
        for (const x of (await readdir(dir)).sort((a, b) => (a === '.catbox') - (b === '.catbox'))) {
          const f = path.join(dir, x);
          if (keep.some(k => within(k, path.join(top, x)))) { if (!(await lstat(f)).isSymbolicLink()) await purgeDir(f, keep); }
          else await rm(f, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
        }
        return;
      }
      for (const x of await readdir(dir).catch(() => [])) if (x !== '.catbox') await rm(path.join(dir, x), { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
      await rm(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
    } catch (e) { if (!['EBUSY', 'EPERM', 'ENOTEMPTY', 'EACCES'].includes(e.code)) throw e; throw new Error('有文件正被别的程序打开着，没删完。关掉那个程序，再点一次彻底删除'); }
  }
  // 从列表摘出、目录留着的：正好在上级自动认下级的位置时记一笔，不然马上又挂回来；再加回来、恢复时去掉
  const relisted = async dir => { if ((await chatOf(dir))?.unlisted) await writeChat(dir, { unlisted: false }); };

  async function remove(id, { into = trash, purge = false } = {}) {
    const all = await nodes(), n = all.find(x => x.id === id);
    if (!n) throw new Error('没有这段对话');
    if (id === self.id) throw new Error('平台自己删不掉');
    const ids = all.filter(x => x.id === id || x.id.startsWith(`${id}.`)).map(x => x.id);
    // 先想好清单怎么改（读不懂就停在这），目录挪走以后再写；写不上就把目录挪回来
    let undo = { kind: 'auto' }, unlist = async () => {};
    // 目录留着的（自己指定的）记一笔：不然它正好在哪个上级下面时会自己挂回来、变成「自动认出来的」，再删就真删了。别的对话也在用这个目录的不记
    const markUnlisted = async () => {
      if (!(await isDir(n.dir)) || all.some(x => !ids.includes(x.id) && spotOf(x, all).real === spotOf(n, all).real)) return;
      const c = await chatOf(n.dir);
      if (c && !c.broken) await writeChat(n.dir, { unlisted: true });
    };
    if (!n.parent) {
      const list = await readRoots(), item = list.find(r => r?.id === id);
      undo = { kind: 'root', item: item || null, index: list.indexOf(item) };
      unlist = () => withRoots(async () => {
        const cur = await readRoots();
        await markUnlisted();
        await writeRoots(cur.filter(r => r?.id !== id));
      });
    } else if (!n.auto) {
      const m = await openManifest(n.src.file), at = walk(m, n.src.trail);
      if (!at?.hit) throw new Error('清单里找不到这一条');
      undo = { kind: 'child', file: n.src.file, trail: n.src.trail, index: at.list.indexOf(at.hit), item: at.hit };
      at.list.splice(at.list.indexOf(at.hit), 1);
      unlist = async () => { await markUnlisted(); await saveManifest(n.src.file, m); };
    }
    const parentNode = all.find(x => x.id === n.parent), done = async trashed => { if (parentNode) dropList(parentNode.dir); return { ids, trashed, from: n.dir, undo, ...(purge && await isDir(n.dir) ? { kept: true } : {}) }; };
    if (purge) {
      // 真删干净了才从清单拿掉：半路被别的程序占着就留着这一条，不留下看不见的残余
      for (const d of purgeDirs(n, all)) await purgeDir(d.dir, d.keep);
      await unlist();
      // 痕迹一起清：上级排序里的编号、它自己下面那几条
      if (parentNode) await dropOrder(parentNode, id.slice(parentNode.id.length + 1), all);
      const gone = all.filter(x => ids.includes(x.id) && x.uid).map(x => x.uid), book = await kidsOf();
      if (gone.some(u => Object.hasOwn(book, u))) { for (const u of gone) delete book[u]; await writeJson(hiddenKidsFile, book); }
      return done('');
    }
    if (!takesDir(n, all, { purge: false }) || isShared(n, all, new Set(ids)) || !(await isDir(n.dir))) { await unlist(); return done(''); }
    const to = await moveToTrash(n.dir, into);
    try { await unlist(); } catch (e) { await renameRetry(to, n.dir); throw e; }
    return done(to);
  }

  // 这个目录里一个文件都没有：只有空目录和 Agent 技能的软链
  async function isShell(dir, inSkills = false) {
    const list = await readdir(dir, { withFileTypes: true }).catch(() => null);
    if (!list) return false;
    for (const e of list) {
      if (e.isSymbolicLink() ? !inSkills : !e.isDirectory() || !await isShell(path.join(dir, e.name), inSkills || e.name === 'skills')) return false;
    }
    return true;
  }
  async function makeDir(id) { const n = await find(id); if (!n) return false; await mkdir(n.dir, { recursive: true }); return true; }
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
      const list = await readRoots();
      if (!list.some(r => r?.id === undo.item.id)) { list.splice(Math.max(0, Math.min(undo.index ?? list.length, list.length)), 0, undo.item); relist = () => writeRoots(list); }
    } else if (undo?.kind === 'child' && undo.item) {
      const m = await openManifest(undo.file, null);
      if (!m) throw new Error('上级对话的清单已经不在了');
      const up = undo.trail.slice(0, -1);
      const parent = up.length ? walk(m, up)?.hit : m;
      if (!parent) throw new Error('上级对话已经不在了');
      const list = parent.children ||= [];
      if (!list.some(c => c?.id === undo.item.id)) list.splice(Math.max(0, Math.min(undo.index ?? list.length, list.length)), 0, undo.item);
      relist = async () => { await saveManifest(undo.file, m); dropList(path.dirname(undo.file)); };
    }
    if (trashed) {
      // 原处只剩空架子（一个文件都没有，至多几个技能的链接）的不算占着，收掉再放
      if (await isShell(from)) await rm(from, { recursive: true, force: true });
      if (await stat(from).then(() => true, () => false)) throw new Error('原来的位置已经有同名的目录了');
      if (!(await isDir(trashed))) throw new Error('归档里的目录已经不在了');
      await mkdir(path.dirname(from), { recursive: true });
      await renameRetry(trashed, from);
    }
    try { if (from) await relisted(from); await relist(); } catch (e) { if (trashed) await renameRetry(from, trashed); throw e; }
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
          const cur = await readRoots();
          const hit = cur.find(r => r?.id === id);
          if (hit) { hit.name = next; await writeRoots(cur); }
        });
      }
    } else {
      const m = await openManifest(n.src.file), at = walk(m, n.src.trail);
      if (!at?.hit) throw new Error('清单里找不到这一条');
      at.hit.name = next;
      await saveManifest(n.src.file, m);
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
          const cur = await readRoots();
          const item = cur.find(r => r?.id === id);
          if (!item) return;
          const rest = cur.filter(r => r?.id !== id);
          const idx = beforeId ? rest.findIndex(r => r?.id === beforeId) : -1;
          if (idx >= 0) rest.splice(idx, 0, item);
          else rest.push(item);
          await writeRoots(rest);
        });
      } else {
        const parts = sibs.map(x => x.id.slice(targetParent.length + 1));
        const myPart = id.slice(targetParent.length + 1);
        const beforePart = beforeId && beforeId.startsWith(`${targetParent}.`) ? beforeId.slice(targetParent.length + 1) : '';
        const rest = parts.filter(x => x !== myPart);
        insertAt(rest, myPart, beforePart);
        await saveOrder(p.dir, rest, x => !!sibs.find(s => s.id === `${targetParent}.${x}`)?.hidden);
        dropList(p.dir);
      }
      return { id, oldId: id, moved: false, reordered: true, idMap: {} };
    }

    // 情形 B：跨父级改变从属关系
    const basePart = id.includes('.') ? id.slice(id.lastIndexOf('.') + 1) : id;
    const targetSibs = all.filter(x => x.parent === targetParent);
    const part = numbered(basePart, p => targetSibs.some(x => sameId(x.id, targetParent ? `${targetParent}.${p}` : p)) || (!targetParent && sameId(p, self.id)));
    const newId = targetParent ? `${targetParent}.${part}` : part;
    const idMap = Object.fromEntries(subNodes.map(x => [x.id, newId + x.id.slice(id.length)]));
    if (Object.values(idMap).some(x => x.length > ID_MAX)) throw new Error('层数太深了，放不下');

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
    await readRoots();
    if (oldFile) await fixedOf(oldFile, {});
    if (p) await readOwn(p.dir);
    // 无痕对话（含继承来的）挪到哪都还是无痕；移进无痕对话的，连下级一起变无痕：每一段自己都写上，以后单独挪出去也不丢
    const hide = n.hidden || p?.hidden ? subNodes.filter(x => x.dir && !x.missing) : [];

    // 所有校验通过后再通知外部停掉待迁移对话的会话（避免校验失败误杀会话，又能在改目录前释放占用）
    await beforeMove?.();

    // 中途哪一步写不上就全部放回原样：目录挪回去，动过的文件还原
    const touched = [...new Set([rootsFile, hiddenRootsFile, hiddenKidsFile, oldFile, oldParentNode && chatFile(oldParentNode.dir), p && chatFile(p.dir), p && manifestOf(p.dir), chatFile(n.dir),
      ...hide.flatMap(x => [chatFile(x.dir), path.join(x.dir, NO_BACKUP_MARK)])].filter(Boolean))];
    const before = new Map();
    for (const f of touched) before.set(f, await readFile(f).catch(e => { if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return null; throw e; }));
    let nextDir = n.dir;
    try { return await moveSteps(); } catch (e) {
      if (nextDir !== n.dir) await renameRetry(nextDir, n.dir).catch(err => console.error(`移动没成，目录没移回：${err.message}`));
      for (const [f, raw] of before) {
        if (raw == null) await rm(f, { force: true }).catch(() => {});
        else await writeFile(f, raw).catch(err => console.error(`移动没成，${f} 没还原：${err.message}`));
      }
      for (const x of [p, oldParentNode]) if (x) dropList(x.dir);
      invalidateNodes();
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
        const fromBase = path.resolve(n.dir);
        const book = await kidsOf();
        let dirty = false;
        for (const x of subNodes) {
          if (!x.uid || !Object.hasOwn(book, x.uid) || !goodBook(book[x.uid])) continue;
          const xDir = path.resolve(x.dir);
          if (xDir !== fromBase && !xDir.startsWith(fromBase + path.sep)) continue;
          const movedDir = xDir === fromBase ? path.resolve(nextDir) : path.join(path.resolve(nextDir), path.relative(fromBase, xDir));
          const stored = storeRoot(movedDir);
          if (book[x.uid].dir !== stored) { book[x.uid] = { ...book[x.uid], dir: stored }; dirty = true; }
        }
        if (dirty) await writeJson(hiddenKidsFile, book);
      }
      await writeChat(nextDir, { id: part, ...(n.name !== path.basename(nextDir) ? { name: n.name } : {}) });
    }

    // 1. 从旧父级清单摘除
    if (!n.parent) {
      await withRoots(async () => {
        const cur = await readRoots();
        await writeRoots(cur.filter(r => r?.id !== id));
      });
    } else if (!n.auto && n.src?.file) {
      const m = await openManifest(n.src.file);
      const at = walk(m, n.src.trail);
      if (at?.hit) {
        at.list.splice(at.list.indexOf(at.hit), 1);
        await saveManifest(n.src.file, m);
      }
    }
    if (oldParentNode) {
      await dropOrder(oldParentNode, id.slice(oldParentNode.id.length + 1), all).catch(() => {});
      dropList(oldParentNode.dir);
    }

    // 2. 挂入新父级并写入目标顺序
    if (!targetParent) {
      await withRoots(async () => {
        const cur = await readRoots();
        const rest = cur.filter(r => r?.id !== part);
        const entry = { id: part, dir: storeRoot(nextDir), ...(n.name ? { name: n.name } : {}), ...(n.made ? { made: true } : {}) };
        const idx = beforeId ? rest.findIndex(r => r?.id === beforeId) : -1;
        if (idx >= 0) rest.splice(idx, 0, entry);
        else rest.push(entry);
        await writeRoots(rest);
      });
    } else {
      const autoFound = shouldMoveDir && [p.dir, ...(p.childrenIn ? [path.resolve(p.dir, untilde(p.childrenIn))] : [])].includes(path.dirname(nextDir));
      if (!autoFound) {
        const own = await openManifest(manifestOf(p.dir));
        const rel = nextDir.startsWith(p.dir + path.sep) ? path.relative(p.dir, nextDir) : nextDir;
        (own.children ||= []).push({ id: part, name: n.name, dir: rel, ...(n.made ? { made: true } : {}) });
        await saveManifest(manifestOf(p.dir), own);
      }
      const parts = targetSibs.map(x => x.id.slice(targetParent.length + 1));
      const beforePart = beforeId && beforeId.startsWith(`${targetParent}.`) ? beforeId.slice(targetParent.length + 1) : '';
      insertAt(parts, part, beforePart);
      await saveOrder(p.dir, parts, x => (x === part ? !!hide.length : !!targetSibs.find(s => s.id === `${targetParent}.${x}`)?.hidden));
      dropList(p.dir);
    }
    return { id: newId, oldId: id, moved: true, reordered: true, idMap, dirs: { from: n.dir, to: nextDir } };
    }
  }

  async function setLocation(id, on) {
    const all = await nodes(), n = all.find(x => x.id === id);
    if (!n) throw new Error('没有这段对话');
    if (n.missing) throw new Error('找不到这段对话的文件夹');
    await writeChat(n.dir, { location: !!on });
    const parentNode = n.parent ? all.find(x => x.id === n.parent) : null;
    if (parentNode) dropList(parentNode.dir);
    return { id, location: !!on };
  }

  // 对话不变的编号（chat.json 的 uid）：移动、改名、同名重建都认得出是不是同一段。没有的现补一个
  async function giveUid(id) {
    const n = await find(id);
    if (!n || n.missing || n.uid) return n?.uid || '';
    const uid = randomUUID();
    await writeChat(n.dir, { uid });
    return uid;
  }
  // 有了的直接回，不跟移动、删除排队（那边可能要等好几秒，这期间别的对话还得打得开）；没有的才排队补
  async function uidFor(id) { const n = await find(id); return !n || n.missing || n.uid ? n?.uid || '' : queuedUid(id); }

  // 建、删、恢复、改名、移动排着队来：两边同时改不互相盖清单
  let line = Promise.resolve();
  const inLine = fn => (...a) => { const run = line.catch(() => {}).then(() => fn(...a)); line = run; return run; };
  const queuedUid = inLine(giveUid);
  return {
    nodes, find, trail, add: inLine(add), makeDir: inLine(makeDir), remove: inLine(remove), restore: inLine(noted(restore)), rename: inLine(noted(renameNode)), setLocation: inLine(setLocation), move: inLine(noted(moveNode)), uidFor, settleUids: inLine(settleUids), dropUids: inLine(dropUids),
    writeChat, chatOf, dirFate,
    roots, rootsFile, settleRoots: inLine(async () => { await settleRoots(); await settleKids(); }),
  };
}
