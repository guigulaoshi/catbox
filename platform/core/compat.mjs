// 兼容清单：两个方向。
//   往外（猫窝调别家命令行当 Agent）：platform/lib/agent/drivers/compat.json
//   往里（别家 Agent App 用猫窝的模板）：templates/<模板>/compat/compat.json（各家兼容状态），README.md 的表由它生成
// 各家 App 的默认装法和开界面的做法写在 HOSTS；模板的 compat.json 只记兼容状态，需要时覆盖 install / open。
// GET /api/compat → { caps, agents, hosts, templates }，给猫窝「系统 › 文档 › 简介」画兼容总表。
import { readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

export const STATUS = { ok: '能用', warn: '能用有坑', untested: '没测', no: '不行' };
const OPEN_UI = '跑 `compat/open-ui.mjs` 后';
export const HOSTS = [
  { id: 'catbox', name: 'CatBox', install: '对话 `.catbox/chat.json` 写 `"template": "{id}"`，自动挂载', open: '对话右栏「{page}」页签，不用 compat/' },
  { id: 'claude-desktop', name: 'Claude 桌面', install: '`~/.claude/skills/{id}`（软链到仓库里的 `templates/{id}`）', open: `${OPEN_UI}调 \`preview_start\` 传网址，开在侧边栏；提醒用户右边没看到就按 ⇧⌘B` },
  { id: 'doubao', name: '豆包 PC', install: '`~/Library/Application Support/Doubao/Default/.doubao/agent_mode/workspace/.user_skills/{id}`（「工作」模式，文件太多不加载，带依赖的要去掉 `node_modules`）', open: `${OPEN_UI}用 \`present_files\` 交付网址，对话里出一张卡片，用户点了才在右栏打开` },
  { id: 'codex', name: 'Codex', install: '`~/.codex/skills/{id}`', open: `${OPEN_UI}回话末尾写一行可点的网址，它会变成 Web preview 卡片，提醒用户点开在右边（右栏常是空白新标签，别说已经打开了）` },
  { id: 'antigravity', name: 'Antigravity', install: '`~/.gemini/skills/{id}`', open: `${OPEN_UI}交给 Browser Previewer 子代理开在右边（会问一次是否允许），别用 \`open\` 弹系统浏览器` },
  { id: 'workbuddy', name: 'WorkBuddy', install: '`~/.workbuddy/skills/{id}`（放一份不带 node_modules 的）', open: `${OPEN_UI}照它打印的命令用后台任务起服务，开在右边自带的浏览器栏` },
];
const fill = (s, vars) => String(s || '').replace(/\{(\w+)\}/g, (m, k) => (k in vars ? vars[k] : m));

// 一个模板的兼容情况，按 HOSTS 的顺序补齐默认做法；没有 compat.json 的回 null
export async function templateCompat(tplDir, id = path.basename(tplDir)) {
  let j = null, broken = false;
  const text = await readFile(path.join(tplDir, 'compat', 'compat.json'), 'utf8').catch(e => { if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return 'null'; throw e; });
  try { j = JSON.parse(text); } catch { j = {}; broken = true; }
  if (!j) return null;
  const vars = { id, page: j.page || '' };
  const hosts = HOSTS.map(h => {
    const x = j.hosts?.[h.id] || {};
    return { id: h.id, name: h.name, status: STATUS[x.status] ? x.status : 'untested', tested: x.tested || '', install: fill(x.install || h.install, vars), open: fill(x.open || h.open, vars), issues: x.issues || '' };
  });
  return { page: j.page || '', needs: j.needs || '', hosts: broken ? hosts.map(h => ({ ...h, issues: 'compat.json 写坏了，读不出来' })) : hosts, ...(broken ? { broken } : {}) };
}

const cell = s => String(s || '—').replace(/\|/g, '\\|').replace(/\n/g, ' ');
export function compatTable(c) {
  const rows = c.hosts.map(h => `| ${h.name} | ${STATUS[h.status]}${h.tested ? `（${h.tested}）` : ''} | ${cell(h.install)} | ${cell(h.open)} | ${cell(h.issues)} |`);
  return ['| App | 状态 | 技能装在哪 | 界面怎么打开 | 使用要求 |', '|---|---|---|---|---|', ...rows].join('\n');
}
export const MARK = ['<!-- compat:start（由 compat.json 生成，跑 node platform/bin/compat-sync.mjs 更新，别手改） -->', '<!-- compat:end -->'];
export function renderReadme(old, { id, name, page, needs }, table) {
  const block = `${MARK[0]}\n${table}\n${MARK[1]}`;
  if (old && old.includes(MARK[1])) return old.replace(new RegExp(`${MARK[0].slice(0, 16).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[\\s\\S]*?${MARK[1]}`), block);
  return `# 兼容：在 CatBox 以外的 Agent App 里用${name}

${name}的核心代码不为任何一家 App 改。各家 Agent App 的安装方式、「${page}」页打开方法和当前兼容要求写在这个目录里。${needs ? `\n\n要先有：${needs}。` : ''}

打开「${page}」页统一用一条命令，它起好服务（已在跑就复用）、打印网址和各家的打开方法，立刻返回（\`<本技能目录>\` 是模板的 SKILL.md 所在目录，仓库里就是 \`templates/${id}\`）：

\`\`\`sh
node <本技能目录>/compat/open-ui.mjs <对话目录>
\`\`\`

${block}

新增支持的 App 或调整当前兼容设置：改 \`compat.json\`，跑 \`node platform/bin/compat-sync.mjs\` 重新生成上表；打开方法要变就改 \`open-ui.mjs\` 里的 \`howToOpen\`，别去动核心代码。
`;
}

export function createCompat({ templatesDir = '', agentsFile }) {
  const rootDir = templatesDir;
  async function templates() {
    const out = [];
    for (const name of (await readdir(rootDir).catch(() => [])).sort()) {
      const dir = path.join(rootDir, name);
      const c = await templateCompat(dir, name);
      if (!c) continue;
      let cfg = {};
      try { cfg = JSON.parse(await readFile(path.join(dir, 'template.json'), 'utf8').catch(() => '{}')) || {}; } catch { cfg = {}; }
      out.push({ id: name, name: cfg.name || name, ...c });
    }
    return out;
  }
  async function view() {
    let a = {};
    try { a = JSON.parse(await readFile(agentsFile, 'utf8').catch(() => '{}')) || {}; } catch { a = {}; }
    const list = await templates();
    return { status: STATUS, hosts: HOSTS.map(({ id, name }) => ({ id, name })), caps: a.caps || {}, agents: a.agents || [], templates: list };
  }
  async function syncReadmes({ write = true } = {}) {
    const changed = [], list = await templates();
    const broken = list.filter(t => t.broken).map(t => t.id);
    if (broken.length) throw new Error(`这些模板的 compat/compat.json 不是合法的 JSON：${broken.join('、')}`);
    for (const tpl of list) {
      const file = path.join(rootDir, tpl.id, 'compat', 'README.md');
      const old = await readFile(file, 'utf8').catch(() => '');
      const next = renderReadme(old, tpl, compatTable(tpl));
      if (next !== old) { changed.push(tpl.id); if (write) await writeFile(file, next); }
    }
    return changed;
  }
  async function handle({ req, url, send }) {
    if (req.method === 'GET' && url.pathname === '/api/compat') { send(200, await view()); return true; }
    return false;
  }
  return { view, templates, syncReadmes, handle };
}
