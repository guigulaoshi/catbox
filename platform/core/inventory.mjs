// 平台的「存储」页：这台电脑上 CatBox 和各个项目的东西各占多少地方，工具、模型、项目文件、缓存都在里面。
// 最上层的项目一段一段：项目目录整个算进去（项目列了的拆开写，剩下的算「其余文件」），再加它放在目录外面的（模型、工具……）。
// 「平台」那段另有平台自己数的通用东西：各家 Agent 命令行、Homebrew 自己装的命令行工具（brew leaves）、常见的模型缓存、平台的数据和应用、常见缓存。
// 项目在 catbox.json 里写 inventory: 命令（在项目目录里跑，打出 { tools: [组], storage: [组] }，组是 { name, items: [{ name, use, path, size?, keep?, cache? }] }），
// 补上只有它自己知道的（剪辑模型、视频项目……）；同一个路径项目写了的以项目那条为准。cache: true 的是删了下次自动再生成的，页上能挪进废纸篓。
// 总数只算 CatBox 装的和自己的数据（sections）；这台电脑上别处装的 Agent、命令行工具、模型和缓存另列在 others，不进任何合计。
// 平台装过哪些工具记在数据目录 tools-installed.json（core/tools.mjs 写）。
// 数大小要走一遍目录：数好存在数据目录 inventory.json，打开页面直接给存好的；太旧（6 小时）了在后台再数，点「重新数」当场数。
// GET /api/inventory → { at, sections: [{ owner, size, groups: [{ name, size, items }] }], others: [{ name, size, items }], disk }；POST /api/inventory/scan；POST /api/inventory/trash { path }（只认 cache 的那几条）。
import { mkdir, readFile, readdir, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { readJson, writeJson } from '../lib/agent/jsonfile.mjs';
import { IS_WIN, cacheDirs, desktopAppDir, dirSize, diskSpace, endTreeWin, findCommand, inTest, killTree, shellArgv, spawnCommand } from '../lib/os.mjs';
import { tildify } from '../lib/home.mjs';
import { moveToTrash, trashDir } from '../lib/trash.mjs';

const HOME = homedir(), h = p => path.join(HOME, p);
// 跑不起来（没有、Windows 上直接跑 .cmd 会当场抛 EINVAL）一律当没输出，不让整次扫描跟着失败
// signal：服务关掉时停下；超时或停下都整棵收（execFile 只杀它直接起的那个：shell 下面的命令、Windows 上 Git Bash 启动器下面真跑的 bash 都会留下）
const runCmd = (cmd, args, { cwd, timeout = 15000, shell = false, signal } = {}) => new Promise(resolve => {
  if (signal?.aborted) return resolve('');
  let child, out = '', done = false, timer = null;
  const finish = ok => { if (done) return; done = true; clearTimeout(timer); signal?.removeEventListener('abort', stop); resolve(ok || out ? out : ''); };
  const stop = () => { if (child?.pid) { if (IS_WIN) void endTreeWin(child.pid); else killTree(child.pid, 'SIGKILL'); } finish(false); };
  try {
    const [bin, argv] = shell ? [shellArgv()[0], [...shellArgv().slice(1), cmd]] : [cmd, args];
    child = spawnCommand(bin, argv, { cwd, group: true, stdio: ['ignore', 'pipe', 'ignore'] });
  } catch { return resolve(''); }
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', d => { if (out.length < (32 << 20)) out += d; });
  child.on('error', () => finish(false));
  child.on('close', code => finish(code === 0));
  timer = setTimeout(stop, timeout);
  signal?.addEventListener('abort', stop, { once: true });
});
// spawnCommand 已经能直接运行 Windows 批处理。按名称交给 Git Bash 会选到同名的另一份启动脚本。
export async function agentVersion(cmd, bin, run) {
  const opts = { timeout: 8000 };
  const direct = /\.ps1$/i.test(bin) ? '' : await run(bin, ['--version'], opts);
  return direct || (/\.(cmd|bat)$/i.test(bin) ? '' : await run(`${cmd} --version`, [], { ...opts, shell: true }));
}
const realFetch = globalThis.fetch;
const exists = p => stat(p).then(() => true, () => false);
const list = p => readdir(p).then(n => n.filter(x => !x.startsWith('.')), () => []);
async function limited(jobs, n = 4) { const out = []; let i = 0; await Promise.all(Array.from({ length: n }, async () => { while (i < jobs.length) { const k = i++; out[k] = await jobs[k](); } })); return out; }

const AGENTS = [['claude', 'Claude'], ['codex', 'Codex'], ['agy', 'Antigravity']];
// 命令落到的文件常常只是个启动脚本（npm 包的 bin、Homebrew 的包装），算大小要算它所在的整个安装：
// npm 包算到包目录（node_modules/<包> 或 node_modules/@域/<包>），Homebrew 算到版本目录（Cellar|Caskroom/<名字>/<版本>）
// 对话最上层那一段：上级找不到或绕成环就停在走到的那一段
export function topOf(nodes, n) {
  for (const seen = new Set([n.id]); n.parent;) { const up = nodes.find(x => x.id === n.parent); if (!up || seen.has(up.id)) break; seen.add(up.id); n = up; }
  return n;
}
export function installRoot(file) {
  // Windows 的路径 / 和 \ 都可能有，拼回去用它原来的
  const win = path.sep === '\\' || /^[A-Za-z]:\\/.test(file), sep = win && file.includes('\\') ? '\\' : '/';
  const parts = file.split(win ? /[\\/]/ : '/');
  const nm = parts.lastIndexOf('node_modules');
  if (nm >= 0 && parts[nm + 1]) return parts.slice(0, nm + (parts[nm + 1].startsWith('@') ? 3 : 2)).join(sep);
  const brew = Math.max(parts.lastIndexOf('Cellar'), parts.lastIndexOf('Caskroom'));
  if (brew >= 0 && parts[brew + 2]) return parts.slice(0, brew + 3).join(sep);
  return file;
}
// 命令落到的是 npm 生成的启动小脚本（Windows 的 .cmd、各系统的 sh 包装，不是软链）：从脚本里认出它启动的是哪个 node_modules 包，算那个包
export { runCmd as runQuiet };
export async function shimTarget(file) {
  try {
    if ((await stat(file)).size > 16384) return file;
    const m = /node_modules[\\/](@[^\\/"'\s]+[\\/])?[^\\/"'\s]+/.exec(await readFile(file, 'utf8'));
    if (!m) return file;
    const at = path.join(path.dirname(file), ...m[0].split(/[\\/]/));
    return (await stat(at)).isDirectory() ? at : file;
  } catch { return file; }
}
const CACHES = cacheDirs();
// 平台那段里这几组是整台电脑共用的地方，里面不全是 CatBox 装的
const SHARED_GROUPS = new Set(['Agent 命令行', '命令行工具（Homebrew）', '模型', '共享工具', '缓存']);
// 路径 p 是不是 dir 自己或在它下面（Windows 的反斜杠也认）
export const inside = (p, dir) => p === dir || p.startsWith(`${dir}/`) || p.startsWith(`${dir}\\`);

// 模型是干什么的：Hugging Face 上给模型标的类别（pipeline_tag、tags）换成中文
const KINDS = {
  'text-generation': '对话大模型', 'image-text-to-text': '看图对话大模型', 'image-to-text': '看图说话', 'text-to-speech': '文字转语音',
  'automatic-speech-recognition': '语音转文字', 'text-to-image': '文字生图', 'image-to-image': '改图', 'image-to-3d': '图片生成 3D 模型',
  'text-to-3d': '文字生成 3D 模型', 'text-to-audio': '生成声音', 'text-to-video': '文字生成视频', 'image-to-video': '图片生成视频',
  'feature-extraction': '文本向量', 'sentence-similarity': '文本向量', 'image-segmentation': '抠图分割', 'mask-generation': '抠图分割',
  'object-detection': '物体检测', 'depth-estimation': '深度估计', 'audio-to-audio': '声音处理', 'translation': '翻译',
  'voice-activity-detection': '人声检测', 'image-classification': '图片分类', 'zero-shot-image-classification': '图文匹配', 'audio-classification': '声音分类',
};
export function kindOf({ pipeline_tag: tag = '', tags = [] } = {}, id = '') {
  if (tags.includes('singing-voice-synthesis')) return '歌声合成';
  if (tags.includes('music') && /audio/.test(tag)) return '生成音乐';
  return KINDS[tag] || kindByName(id);
}
// 标不出来的按名字认
export function kindByName(id) {
  const n = id.toLowerCase();
  if (/singer|svs/.test(n)) return /preprocess/.test(n) ? '歌声合成的预处理' : '歌声合成';
  if (/ace-?step|musicgen|music/.test(n)) return '生成音乐';
  if (/whisper|asr|paraformer|sensevoice/.test(n)) return '语音转文字';
  if (/kokoro|tts|cosyvoice/.test(n)) return '文字转语音';
  if (/embed|bge|e5-/.test(n)) return '文本向量';
  if (/flux|stable-diffusion|sdxl/.test(n)) return '文字生图';
  if (/trellis|hunyuan3d/.test(n)) return '图片生成 3D 模型';
  if (/qwen|llama|mistral|gemma|phi-?\d|deepseek|glm/.test(n)) return '对话大模型';
  return '';
}
// userHome、execute、find：这台电脑的主目录、跑命令、按名字找命令；测试换成假的，不去扫真机器
export function createInventory({ home, tree, codeDir = '', toolsDir = h('CatBox/tools'), trash = trashDir(), every = 6 * 3600e3, now = Date.now, onChange = null, userHome = HOME, execute = runCmd, find = findCommand }) {
  const h = p => path.join(userHome, p);
  const file = path.join(home, 'inventory.json');
  let last = null, running = null, failedAt = 0;
  // 服务关掉（close）就停下正在数的：du、brew、各项目的 inventory 命令、问 Hugging Face 一起收，不留残留进程
  const halt = new AbortController(), signal = halt.signal;
  const run = (cmd, args, opts = {}) => execute(cmd, args, { ...opts, signal });
  // 占多少（软链不跟），数不出来当 0；sizeFollow 跟软链（Hugging Face 共享 blobs 用）
  const sizeOf = p => (signal.aborted ? 0 : dirSize(p, { signal }));
  const sizeFollow = p => (signal.aborted ? 0 : dirSize(p, { follow: true, signal }));
  // 本机缓存里的 Hugging Face 模型各是干什么的：问一次 Hugging Face 记在数据目录 model-kinds.json，问不到的按名字认、下回再问
  const kindsFile = path.join(home, 'model-kinds.json');
  async function modelKinds() {
    const known = await readJson(kindsFile, {}), out = new Map();
    const ids = (await list(h('.cache/huggingface/hub'))).filter(d => d.startsWith('models--')).map(d => d.slice(8).replace(/--/g, '/'));
    let changed = false;
    await limited(ids.map(id => async () => {
      if (!(id in known)) {
        // 自动测试里不真去外网问（没换成假的 fetch 就当问不到）
        const r = inTest() && globalThis.fetch === realFetch ? null : await fetch(`https://huggingface.co/api/models/${id}`, { signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]) }).catch(() => null);
        if (r?.ok) { known[id] = kindOf(await r.json().catch(() => ({})), id); changed = true; }
        else if (r?.status === 404 || r?.status === 401) { known[id] = kindByName(id); changed = true; }
        if (r && !r.bodyUsed) void r.body?.cancel().catch(() => {});   // 正文不读的当场关掉，不让连接挂到闲置超时
      }
      out.set(id, known[id] || kindByName(id));
    }));
    if (changed) await writeJson(kindsFile, known);
    return out;
  }

  async function platform() {
    const tools = [], storage = [];
    const group = (box, name) => { let g = box.find(x => x.name === name); if (!g) box.push(g = { name, items: [] }); return g; };
    // 各家 Agent 命令行：装在哪、什么版本
    // 按系统找命令（Windows 上是 npm 的 .cmd，不经 Git Bash，免得拿到 /c/Users/… 这种路径）；批处理也走已定位的路径
    for (const [cmd, name] of AGENTS) {
      const at = find(cmd) || (IS_WIN ? '' : (await run(`command -v ${cmd}`, [], { shell: true })).trim().split('\n')[0]);
      if (!at) continue;
      const real = await realpath(at).catch(() => at);
      const ver = (await agentVersion(cmd, real, run)).trim().split('\n')[0].slice(0, 60);
      const root = installRoot(real);
      group(tools, 'Agent 命令行').items.push({ name, use: ver, path: root === real ? await shimTarget(real) : root });
    }
    // Homebrew 自己装的（不含被带进来的依赖）
    let brew = '';
    for (const b of ['/opt/homebrew/bin/brew', '/usr/local/bin/brew']) if (!brew && await exists(b)) brew = b;
    const leaves = brew ? (await run(brew, ['leaves'], { timeout: 30000 })).split('\n').map(s => s.trim()).filter(Boolean) : [];
    if (leaves.length) {
      const info = await run(brew, ['info', '--json=v2', '--installed'], { timeout: 60000 }).then(t => JSON.parse(t)).catch(() => ({}));
      const ver = new Map((info.formulae || []).map(f => [f.name, f.installed?.[0]?.version ? `版本 ${f.installed[0].version}` : '']));
      const cellar = (await run(brew, ['--cellar'])).trim() || '/opt/homebrew/Cellar';
      for (const f of leaves) group(tools, '命令行工具（Homebrew）').items.push({ name: f, use: ver.get(f.split('/').pop()) || '', path: path.join(cellar, f.split('/').pop()) });
    }
    // 平台共享空间的模型和工具（~/CatBox/tools/<名字>/，里面 tool.json 写名字、kind: model|tool、用途）
    for (const d of await list(toolsDir)) {
      const at = path.join(toolsDir, d);
      const meta = await readJson(path.join(at, 'tool.json'), null);
      const kind = meta?.kind === 'tool' ? 'tool' : meta?.kind === 'model' ? 'model' : kindByName(d) ? 'model' : 'tool';
      const name = String(meta?.name || d);
      const use = String(meta?.use || kindByName(name) || '');
      group(tools, kind === 'model' ? '模型' : '共享工具').items.push({ name, use, path: at, ...(meta?.keep ? { keep: String(meta.keep) } : {}), ...(meta?.cache ? { cache: true } : {}) });
    }
    // 常见的模型缓存：写上是干什么的（Hugging Face 上标的类别，标不出来的按名字认）；blobs 可能是指向 hub/blobs 的软链，所以跟软链数
    const kinds = await modelKinds();
    for (const d of await list(h('.cache/huggingface/hub'))) {
      if (!d.startsWith('models--')) continue;
      const id = d.slice(8).replace(/--/g, '/'), at = h(`.cache/huggingface/hub/${d}`);
      const bytes = await sizeFollow(path.join(at, 'blobs'));
      if (bytes < 1 << 20) continue;
      group(tools, '模型').items.push({ name: id, use: `${kinds.get(id) || '用途不明'} · Hugging Face`, path: at, size: bytes });
    }
    for (const f of await list(h('.cache/whisper'))) group(tools, '模型').items.push({ name: f, use: '语音转文字 · Whisper', path: h(`.cache/whisper/${f}`) });
    for (const d of await list(h('.ollama/models/manifests/registry.ollama.ai/library'))) group(tools, '模型').items.push({ name: d, use: `${kindByName(d) || '对话大模型'} · Ollama`, path: h(`.ollama/models/manifests/registry.ollama.ai/library/${d}`) });
    // 平台的数据不算 tools（共享模型和工具在上面已经按模型/共享工具单列了）
    const homeEntries = (await readdir(home).catch(() => [])).filter(x => x !== 'tools').map(x => path.join(home, x));
    const dataSize = (await limited(homeEntries.map(p => () => sizeOf(p)))).reduce((t, n) => t + n, 0);
    group(storage, '平台').items.push({ name: '平台的数据', use: tildify(home, userHome), path: home, size: dataSize });
    // 平台程序（代码连同依赖）和装好的桌面外壳
    if (codeDir && await exists(codeDir)) group(storage, '平台').items.push({ name: '平台程序', use: tildify(codeDir, userHome), path: codeDir });
    const app = desktopAppDir();
    if (app && await exists(app)) group(storage, '平台').items.push({ name: 'CatBox 应用', use: tildify(app, userHome), path: app });
    for (const [name, p] of CACHES) if (await exists(h(p))) group(storage, '缓存').items.push({ name, use: `~/${p}`, path: h(p), cache: true });
    return { tools, storage };
  }
  // 项目自己补的：catbox.json 的 inventory 命令；子项目写的算进它最上层那一段
  async function projects(nodes) {
    const top = n => topOf(nodes, n);
    const out = new Map();
    for (const n of nodes) {
      if (!n.inventory) continue;
      const j = await run(n.inventory, [], { cwd: n.dir, timeout: 120000, shell: true }).then(t => JSON.parse(t)).catch(() => null);
      if (!j || typeof j !== 'object') continue;
      const id = top(n).id;
      out.set(id, [...(out.get(id) || []), ...(Array.isArray(j.tools) ? j.tools : []), ...(Array.isArray(j.storage) ? j.storage : [])]);
    }
    return out;
  }
  const clean = g => ({ name: String(g?.name || ''), items: (Array.isArray(g?.items) ? g.items : []).filter(i => i && i.name && typeof i.path === 'string' && path.isAbsolute(i.path)).map(i => ({ name: String(i.name), use: String(i.use || ''), path: i.path, ...(i.keep ? { keep: String(i.keep) } : {}), ...(i.cache ? { cache: true } : {}), ...(Number(i.size) > 0 ? { size: Number(i.size) } : {}) })) });
  async function count() {
    if (running) return running;
    running = (async () => {
      const nodes = await tree.nodes(), tops = nodes.filter(n => !n.parent && !n.missing);
      const [own, more] = await Promise.all([platform(), projects(nodes)]);   // 两边互不相干，一起数：平台那边要问 Homebrew、翻缓存，磁盘忙时很久
      const realOf = p => realpath(p).catch(() => p);
      // 共享空间的工具、模型、命令行和缓存一律归「平台」算，不划给单个项目；项目报上来的条目如果落进共享空间（或软链指向共享空间），从项目里拿掉，平台还没列到的补进平台
      const mine = [...own.tools, ...own.storage];
      const ownReal = new Set();
      for (const g of mine) for (const i of g.items) { if (i.path === home) continue; ownReal.add(i.path); ownReal.add(await realOf(i.path)); }
      const sharedRoots = [toolsDir, await realOf(toolsDir), '/opt/homebrew/Cellar', '/opt/homebrew/Caskroom', '/usr/local/Cellar', '/usr/local/Caskroom', h('.cache/huggingface'), h('.cache/whisper'), h('.ollama')];
      const groupIn = (box, name) => { let g = box.find(x => x.name === name); if (!g) box.push(g = { name, items: [] }); return g; };
      const projectGroups = new Map();
      for (const [id, rawGroups] of more.entries()) {
        const kept = [];
        for (const g of rawGroups.map(clean)) {
          const items = [];
          for (const i of g.items) {
            const real = await realOf(i.path);
            const inShared = sharedRoots.some(r => inside(i.path, r) || inside(real, r)) || ownReal.has(i.path) || ownReal.has(real);
            if (inShared) {
              const covered = [...ownReal].some(r => inside(i.path, r) || inside(real, r));
              if (!covered) {
                const target = (inside(real, '/opt/homebrew/Cellar') || inside(real, '/opt/homebrew/Caskroom') || inside(real, '/usr/local/Cellar') || inside(real, '/usr/local/Caskroom'))
                  ? '命令行工具（Homebrew）'
                  : (inside(real, h('.cache/huggingface')) || inside(real, h('.cache/whisper')) || inside(real, h('.ollama'))) ? '模型' : '共享工具';
                groupIn(mine, target).items.push({ ...i, path: real });
                ownReal.add(i.path); ownReal.add(real);
              }
              continue;
            }
            items.push({ ...i, path: real });
          }
          if (items.length) kept.push({ name: g.name, items });
        }
        projectGroups.set(id, kept);
      }
      const sections = tops.map(n => ({ id: n.id, owner: n.name, dir: n.dir, groups: [...(n.id === 'catbox' ? mine : []), ...(projectGroups.get(n.id) || [])].filter(g => g.name && g.items.length) }));
      const items = sections.flatMap(s => s.groups.flatMap(g => g.items)).filter(i => !i.size);
      // 项目目录按第一层一个一个数（连 . 开头的），没被项目列到的那部分，各算一条
      const firsts = new Map();
      for (const s of sections) firsts.set(s, (await readdir(s.dir).catch(() => [])).map(n => ({ path: path.join(s.dir, n), size: 0 })));
      await limited([...items.map(i => async () => { i.size = await sizeOf(i.path); }), ...[...firsts.values()].flat().map(e => async () => { e.size = await sizeOf(e.path); })]);
      for (const s of sections) {
        const mine = s.groups.flatMap(g => g.items), rest = [];
        // 剩下超过 1 GB 的目录再往下拆一层，看得出是什么占的
        const sort = async (list, deep) => {
          for (const e of list) {
            if (mine.some(i => inside(e.path, i.path))) continue;
            const left = e.size - mine.filter(i => inside(i.path, e.path)).reduce((t, i) => t + (i.size || 0), 0);
            if (left <= 1 << 20) continue;
            const kids = deep < 1 && left > 1 << 30 ? (await readdir(e.path).catch(() => [])).map(n => ({ path: path.join(e.path, n), size: 0 })) : [];
            if (kids.length > 1) { await limited(kids.map(k => async () => { k.size = await sizeOf(k.path); })); await sort(kids, deep + 1); }
            else rest.push({ name: path.relative(s.dir, e.path), use: tildify(e.path, userHome), path: e.path, size: left });
          }
        };
        await sort(firsts.get(s), 0);
        if (rest.length) s.groups.push({ name: '对话文件夹里的其余文件', items: rest });
        for (const g of s.groups) { g.items.sort((a, b) => (b.size || 0) - (a.size || 0)); g.size = g.items.reduce((t, i) => t + (i.size || 0), 0); }
        s.size = s.groups.reduce((t, g) => t + g.size, 0);
        delete s.dir;
      }
      const out = { at: now(), sections: sections.filter(s => s.groups.length) };
      out.disk = await diskSpace(home);
      if (signal.aborted) return last;   // 半路关了：数了一半的不存，不覆盖上次数完的
      await writeJson(file, out);
      last = out;
      return out;
    })().then(v => { failedAt = 0; if (!signal.aborted) onChange?.(); return v; }, e => { failedAt = now(); console.error(`存储清点没成：${e.message || e}`); throw e; }).finally(() => { running = null; });
    return running;
  }
  // 上次数完以后对话归档、移动、改名了：没了的对话那一段、已经不在的条目不再列（点不动的东西不摆着），名字用现在的
  async function current(sections, nodes) {
    const out = [];
    for (const s of sections) {
      const n = s.id ? nodes.find(x => x.id === s.id && !x.parent) : null;
      if (s.id && !n) continue;
      const groups = [];
      for (const g of s.groups) {
        const here = await Promise.all(g.items.map(i => exists(i.path)));
        const items = g.items.filter((_, k) => here[k]);
        if (items.length === g.items.length) groups.push(g);
        else if (items.length) groups.push({ ...g, items, size: items.reduce((t, i) => t + (i.size || 0), 0) });
      }
      if (!groups.length) continue;
      const lost = s.groups.reduce((t, g) => t + (g.size || 0), 0) - groups.reduce((t, g) => t + (g.size || 0), 0);
      out.push({ ...s, ...(n ? { owner: n.name } : {}), groups, size: Math.max(0, (s.size || 0) - lost) });
    }
    return out;
  }
  // 从一份清单里把不是 CatBox 装的挑出来：CatBox 装的是共享空间里的，加平台自己跑命令装的（Homebrew 的和它下载的 Playwright 浏览器）
  async function split(data) {
    const record = Object.values(await readJson(path.join(home, 'tools-installed.json'), {}));
    const brewed = new Set(record.flatMap(r => [...String(r?.run || '').matchAll(/\bbrew install (?!--)([\w@.+-]+)/g)].map(m => m[1])));
    const browsers = new Set(await exists(path.join(toolsDir, 'playwright')) ? CACHES.filter(c => c[0] === 'Playwright 浏览器').map(c => h(c[1])) : []);
    // 项目报上来的条目路径是解开软链的（tools/ 整个挪到外置盘时两个写法不一样）
    const shared = [toolsDir, await realpath(toolsDir).catch(() => toolsDir)];
    const ours = (i, group) => shared.some(d => inside(i.path, d)) || browsers.has(i.path) || (group === '命令行工具（Homebrew）' && brewed.has(i.name.split('/').pop()));
    const sum = items => items.reduce((t, i) => t + (i.size || 0), 0);
    const others = new Map(), sections = [];
    for (const s of data.sections) {
      if (s.id !== 'catbox') { sections.push(s); continue; }
      const groups = [];
      let moved = 0;
      for (const g of s.groups) {
        const out = SHARED_GROUPS.has(g.name) ? g.items.filter(i => !ours(i, g.name)) : [];
        if (!out.length) { groups.push(g); continue; }
        moved += sum(out);
        others.set(g.name, [...(others.get(g.name) || []), ...out]);
        const items = g.items.filter(i => !out.includes(i));
        if (items.length) groups.push({ ...g, items, size: sum(items) });
      }
      if (groups.length) sections.push({ ...s, groups, size: Math.max(0, (s.size || 0) - moved) });
    }
    return { ...data, sections, others: [...others].map(([name, items]) => ({ name, items, size: sum(items) })) };
  }
  async function get(id = '') {
    last ||= await readJson(file, null);
    if (last && !last.sections) last = null;
    // 刚失败过的歇五分钟再数：页面收到「变了」会再来取，不歇就一遍遍扫全盘
    const rest = failedAt && now() - failedAt < 5 * 60e3;
    if (!last) { if (!running && !rest) count().catch(() => {}); return { at: 0, sections: [], scanning: !!running, ...(running ? {} : { failed: true }) }; }
    if (now() - last.at > every && !running && !rest) count().catch(() => {});
    const nodes = await tree.nodes(), sections = await current(last.sections || [], nodes);
    const base = { ...last, sections, scanning: !!running };
    if (!id || id === 'catbox') return split(base);
    const node = nodes.find(n => n.id === id);
    if (!node) return { ...base, sections: [] };
    const root = topOf(nodes, node);
    const hit = sections.find(s => s.id === root.id || (!s.id && s.owner === root.name));
    if (!node.parent) return { ...base, sections: hit ? [hit] : [] };
    // 子项目：从上级那一段挑出落在这个子项目目录里的条目，再加上目录里其余按第一层算的
    const groups = (hit?.groups || []).map(g => {
      const items = g.items.filter(i => inside(i.path, node.dir));
      return { name: g.name, items, size: items.reduce((t, i) => t + (i.size || 0), 0) };
    }).filter(g => g.items.length);
    if (!node.missing && await exists(node.dir)) {
      const covered = groups.flatMap(g => g.items);
      const entries = (await readdir(node.dir).catch(() => [])).map(n => ({ name: n, path: path.join(node.dir, n), size: 0 }));
      await limited(entries.map(e => async () => { e.size = await sizeOf(e.path); }));
      const rest = [];
      for (const e of entries) {
        if (covered.some(i => inside(e.path, i.path))) continue;
        const left = e.size - covered.filter(i => inside(i.path, e.path)).reduce((t, i) => t + (i.size || 0), 0);
        if (left <= 0) continue;
        rest.push({ name: e.name, use: tildify(e.path, userHome), path: e.path, size: left });
      }
      rest.sort((a, b) => (b.size || 0) - (a.size || 0));
      if (rest.length) groups.push({ name: groups.length ? '对话文件夹里的其余文件' : '文件', items: rest, size: rest.reduce((t, i) => t + (i.size || 0), 0) });
    }
    const size = groups.reduce((t, g) => t + g.size, 0);
    return { ...base, sections: groups.length ? [{ id: node.id, owner: node.name, size, groups }] : [] };
  }
  // 挪进废纸篓：只认清单里标了 cache 的
  async function toTrash(p) {
    const ok = last?.sections?.some(s => s.groups.some(g => g.items.some(i => i.cache && i.path === p)));
    if (!ok || !(await exists(p))) throw new Error('这一条不能删');
    const to = await moveToTrash(p, trash, { name: `${path.basename(p)} ${new Date(now()).toISOString().replace(/[:.]/g, '-')}` });
    for (const s of last.sections) { for (const g of s.groups) { g.items = g.items.filter(i => i.path !== p); g.size = g.items.reduce((t, i) => t + (i.size || 0), 0); } s.size = s.groups.reduce((t, g) => t + g.size, 0); }
    await writeJson(file, last);
    onChange?.();
    return to;
  }
  async function handle({ req, url, send, body, remote }) {
    const p = url.pathname;
    if (req.method === 'GET' && p === '/api/inventory') { send(200, await get(url.searchParams.get('id') || '')); return true; }
    if (req.method === 'POST' && p === '/api/inventory/scan') { void count().catch(() => {}); onChange?.(); send(200, { scanning: true }); return true; }
    if (req.method === 'POST' && p === '/api/inventory/trash') {
      if (process.env.CATBOX_STAGING) { send(403, { error: '试用版不删共用的东西' }); return true; }
      try { send(200, { to: await toTrash(String((await body())?.path || '')) }); } catch (e) { send(400, { error: e.message }); }
      return true;
    }
    return false;
  }
  function close() { halt.abort(); }
  return { handle, count, get, close };
}
