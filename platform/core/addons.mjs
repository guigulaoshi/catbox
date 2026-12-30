// 别人做的模板和技能：贴 GitHub 仓库的链接就能装、更新、删（「设置 › 通用」的「模板和技能」）。
// 一个仓库一个：根上有 template.json 的是模板，装进 templates/<编号>/；没有、但有 SKILL.md 的是技能，装进 skills/<编号>/。编号取 SKILL.md 的 name，不合用就用仓库名。
// 装了哪些不另外记：这两个目录里自己带 .git、来源是 GitHub 的就是。跟仓库的默认分支走；有没有新的定时查，结果缓存在 file。
// 猫窝作者自己的（官方）跟着猫窝一起更新（bin/self-update.mjs），这里只列、能删。只替用户下载，不跑仓库里的安装程序。
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { appendFile, lstat, mkdir, readdir, readFile, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { readJson, renameRetry, writeJson } from '../lib/agent/jsonfile.mjs';
import { moveToTrash, trashDir } from '../lib/trash.mjs';
import { githubSlug } from './release.mjs';
import { contains, git, OFFICIAL } from './self-update.mjs';
import { parseSkillFrontmatter } from './skills.mjs';

export const ADDONS_INTERVAL = 6 * 3600e3;
const TEMP = '.adding-', KINDS = [['template', 'template.json'], ['skill', 'SKILL.md']];
const ID = /^[a-z0-9][a-z0-9._-]{0,59}$/i;
const official = slug => slug.toLowerCase().startsWith(`${OFFICIAL.split('/')[0]}/`);

// 认得出的写法：仓库首页的网址（带不带 https、.git、结尾斜杠都行）、git@github.com: 开头的、作者/仓库。回 作者/仓库；别的回 ''
export function parseRepo(text) {
  const s = String(text || '').trim().replace(/[?#].*$/, '').replace(/\/+$/, '');
  const m = /^(?:(?:https?:\/\/)?(?:www\.)?github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)?([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\/([A-Za-z0-9_.-]{1,100})$/i.exec(s);
  const repo = m?.[2].replace(/\.git$/i, '');
  return repo && !/^\.+$/.test(repo) ? `${m[1]}/${repo}` : '';
}

export function createAddons({ templatesDir, skillsDir, root = '', file, nodes = async () => [], removeSkill, syncSkills = async () => {}, restart = async () => {}, onChange = () => {}, trash = trashDir(), now = Date.now }) {
  const dirs = { template: templatesDir, skill: skillsDir };
  let job = null, last = null;

  const text = f => readFile(f, 'utf8').catch(() => '');
  const isFile = f => stat(f).then(s => s.isFile(), () => false);
  const there = f => lstat(f).then(() => true, e => e.code !== 'ENOENT');
  const config = raw => { try { const j = JSON.parse(raw.replace(/^\uFEFF/, '')); return j && typeof j === 'object' && !Array.isArray(j) && typeof j.name === 'string' && j.name.trim() ? j : null; } catch { return null; } };

  // 装着的：{ kind, id, dir, slug, official, name, nameEn, chats }
  async function installed() {
    const out = [], all = await nodes().catch(() => []);
    for (const [kind, main] of KINDS) {
      for (const e of await readdir(dirs[kind], { withFileTypes: true }).catch(() => [])) {
        if (!e.isDirectory() || e.name.startsWith('.')) continue;   // 链进来的（别处的仓库）不归这里
        const dir = path.join(dirs[kind], e.name);
        if (!await there(path.join(dir, '.git'))) continue;
        const slug = githubSlug(await git(dir, ['config', '--get', 'remote.origin.url']) || '');
        if (!slug) continue;
        const raw = await text(path.join(dir, main)), cfg = kind === 'template' ? config(raw) : null;
        out.push({ kind, id: e.name, dir, slug, official: official(slug), name: cfg?.name || parseSkillFrontmatter(raw).name || e.name, nameEn: String(cfg?.en?.name || ''), chats: kind === 'template' ? all.filter(n => n.template === e.name) : [] });
      }
    }
    return out;
  }
  const keyOf = x => `${x.kind}:${x.id}`;
  async function view() {
    const cache = await readJson(file, {}) || {};
    const items = await Promise.all((await installed()).map(async ({ dir, chats, ...x }) => {
      const c = cache[keyOf(x)];
      return { ...x, url: `https://github.com/${x.slug}`, chats: chats.length, available: !x.official && !!c?.sha && !await contains(dir, c.sha), stale: !x.official && !!c?.stale };
    }));
    return { items, job, last };
  }
  // 线上默认分支现在是哪个提交；连不上回 ''
  const remoteHead = async dir => /^[0-9a-f]{40,64}/.exec(await git(dir, ['ls-remote', 'origin', 'HEAD']) || '')?.[0] || '';
  async function check() {
    // 装到一半主服务没了留下的半截
    for (const d of Object.values(dirs)) for (const n of await readdir(d).catch(() => [])) if (n.startsWith(TEMP) && now() - (await stat(path.join(d, n)).catch(() => null))?.mtimeMs > 3600e3) await rm(path.join(d, n), { recursive: true, force: true, maxRetries: 5 }).catch(() => {});
    const before = await readJson(file, {}) || {}, out = {};
    for (const x of (await installed()).filter(i => !i.official)) {
      const sha = await remoteHead(x.dir);
      out[keyOf(x)] = sha ? { sha, at: now() } : { ...before[keyOf(x)], stale: true };
    }
    if (Object.keys(out).length || Object.keys(before).length) await writeJson(file, out);
    onChange();
  }

  // 下载：连不上、没有这个仓库、没装 Git 分开说
  const clone = (slug, dest) => new Promise((yes, no) => execFile('git', ['-c', 'core.longpaths=true', 'clone', '--quiet', '--no-recurse-submodules', '--', `https://github.com/${slug}.git`, dest],
    { timeout: 10 * 60e3, windowsHide: true, maxBuffer: 16 << 20, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never', LC_ALL: 'C' } }, (e, _, err) => {
      if (!e) return yes();
      no(new Error(e.code === 'ENOENT' ? '这台电脑没装 Git' : /not found|could not read Username|Authentication failed|error: 40[13]/i.test(err) ? '没有这个仓库，或者它是私有的' : '没下载下来，检查一下网络再试'));
    }));
  // 总目录自己是 Git 仓库、又没忽略这个目录的：记进本机的忽略清单，免得被一起提交
  async function ignore(dir) {
    if (!root || await git(root, ['rev-parse', '--git-dir']) == null || await git(root, ['check-ignore', '-q', dir]) != null) return;
    const rel = path.relative(root, dir), list = await git(root, ['rev-parse', '--git-path', 'info/exclude']);
    if (!list || rel.startsWith('..') || path.isAbsolute(rel)) return;
    const at = path.resolve(root, list), had = await text(at);
    await mkdir(path.dirname(at), { recursive: true });
    await appendFile(at, `${had && !had.endsWith('\n') ? '\n' : ''}/${rel.split(path.sep).join('/')}/\n`);
  }

  async function install(slug) {
    const temp = `${TEMP}${randomBytes(4).toString('hex')}`;
    await mkdir(templatesDir, { recursive: true });
    let from = path.join(templatesDir, temp);
    try {
      await clone(slug, from);
      const hit = [];
      for (const [kind, main] of KINDS) if (await isFile(path.join(from, main))) hit.push(kind);
      if (!hit.length) throw new Error(await isFile(path.join(from, 'install.mjs')) ? '这个仓库要跑它自己的安装程序，请让 Agent 照它的说明装' : '这个仓库里没有模板，也没有技能');
      const kind = hit[0], md = await text(path.join(from, 'SKILL.md'));
      if (kind === 'template' && !config(await text(path.join(from, 'template.json')))) throw new Error('这个模板的 template.json 读不懂');
      const id = [parseSkillFrontmatter(md).name, slug.split('/')[1]].find(x => ID.test(x || ''));
      if (!id || id.toLowerCase() === 'catbox') throw new Error('这个仓库的名字不能当编号用');
      for (const d of Object.values(dirs)) if (await there(path.join(d, id))) throw new Error('已经有同名的模板或技能');
      await mkdir(dirs[kind], { recursive: true });
      const dir = path.join(dirs[kind], id);
      await renameRetry(from, dir); from = '';
      await ignore(dir).catch(e => console.error(`记忽略清单：${e.message}`));
      if (kind === 'skill') await syncSkills();
      return config(await text(path.join(dir, 'template.json')))?.name || id;
    } finally { if (from) await rm(from, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {}); }
  }

  async function update(x) {
    const main = KINDS.find(k => k[0] === x.kind)[1];
    if (await git(x.dir, ['status', '--porcelain', '--untracked-files=no']) !== '') throw new Error('本机改过、还没提交，先提交再更新');
    if (await git(x.dir, ['fetch', '--quiet', '--no-recurse-submodules', 'origin', 'HEAD'], { timeout: 10 * 60e3 }) == null) throw new Error('没下载下来，检查一下网络再试');
    const sha = await git(x.dir, ['rev-parse', 'FETCH_HEAD']);
    if (!await contains(x.dir, sha)) {
      const next = await git(x.dir, ['show', `${sha}:${main}`]);
      if (next == null || (x.kind === 'template' && !config(next))) throw new Error('新版里没有能用的模板或技能，没有更新');
      // 本机有自己的提交：先试合一遍，不动文件
      const ahead = await git(x.dir, ['merge-base', '--is-ancestor', 'HEAD', sha]) == null;
      if (ahead && await git(x.dir, ['merge-tree', '--write-tree', 'HEAD', sha]) == null) throw new Error('跟新版合不上：可以移除以后重新装');
      if (await git(x.dir, ['-c', 'user.name=CatBox', '-c', 'user.email=catbox@localhost', '-c', 'commit.gpgsign=false', 'merge', '--quiet', '--no-edit', sha], { timeout: 5 * 60e3 }) == null) {
        await git(x.dir, ['merge', '--abort']);
        throw new Error('跟新版合不上：可以移除以后重新装');
      }
      if (x.kind === 'template') await restart(x.id);
    }
    const cache = await readJson(file, {}) || {};
    await writeJson(file, { ...cache, [keyOf(x)]: { sha, at: now() } });
    return x.name;
  }

  async function remove(x) {
    if (x.chats.length) throw new Error('还有对话在用这个模板，先归档那些对话');
    // 别的模板靠着它的
    for (const id of await readdir(templatesDir).catch(() => [])) {
      if (id.startsWith('.') || (x.kind === 'template' && id === x.id)) continue;
      const cfg = config(await text(path.join(templatesDir, id, 'template.json')));
      const list = v => (Array.isArray(v) ? v : v ? [v] : []);
      const needs = x.kind === 'skill' ? list(cfg?.requiresSkills) : [...list(cfg?.requiresTemplates), ...(list(cfg?.requires).length === 1 ? list(cfg.requires) : [])];
      if (needs.includes(x.id)) throw new Error('别的模板还要用它，先移除那个');
    }
    if (x.kind === 'skill') await removeSkill(x.id); else await moveToTrash(x.dir, trash, { name: x.id });
    const { [keyOf(x)]: _, ...rest } = await readJson(file, {}) || {};
    await writeJson(file, rest);
    return x.name;
  }

  // 一次只做一件，做完（或没成）记在 last 里；界面收到 addons 事件来取
  function run(what, target, fn) {
    if (job) throw new Error('正在装或更新别的，等它做完');
    job = { what, target, at: now() }; last = null;
    onChange();
    return (async () => {
      try { last = { ok: true, what, target, name: await fn(), at: now() }; }
      catch (e) { last = { ok: false, what, target, error: String(e.message || e).slice(0, 200), at: now() }; }
      job = null;
      onChange(last.ok ? what : '');
      return last;
    })();
  }
  const find = async key => { const x = (await installed()).find(i => keyOf(i) === key); if (!x) throw new Error('没装这个'); return x; };
  // 三样都是开始了就回，结果看 last；done 给测试等
  return {
    view, check,
    async install(link) {
      const slug = parseRepo(link);
      if (!slug) throw new Error('要 GitHub 仓库首页的链接');
      if ((await installed()).some(x => x.slug.toLowerCase() === slug.toLowerCase())) throw new Error('已经装过了');
      return { target: slug, done: run('install', slug, () => install(slug)) };
    },
    async update(key) { const x = await find(key); if (x.official) throw new Error('官方的跟着猫窝一起更新'); return { target: key, done: run('update', key, () => update(x)) }; },
    async remove(key) { const x = await find(key); return { target: key, done: run('remove', key, () => remove(x)) }; },
  };
}
