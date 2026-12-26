// 一段对话的规矩和长期上下文（规范 / 现状 / 资料三段）写在它自己的 AGENTS.md 里，跟代码目录同一个名字；
// 私人还是程序只看在哪个目录：对话总目录（chats/）下的不进 Git，放对话目录根上，三家命令行顺着工作目录自己读
// （CLAUDE.md、GEMINI.md 软链到它）；对话目录在 chats/ 外面、或者它自己就是一个 Git 仓库的，根目录的 AGENTS.md
// 归那个仓库，个人这份放进 .catbox/AGENTS.md，由平台开场时交给 Agent。长的放同级 .catbox/docs/。
import { existsSync, realpathSync } from 'node:fs';
import { appendFile, lstat, mkdir, readFile, stat, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const LINKS = ['CLAUDE.md', 'GEMINI.md'];
const SELF_DIR = path.dirname(fileURLToPath(import.meta.url));
// 比真实路径：同一个目录经软链写成两种样子（比如 macOS 的 /tmp 和 /private/tmp、挪到外置盘再软链回来的 ~/CatBox）也认成一个
// 还不存在的（刚要建的对话）：取最近一层在的上级的真实路径，再接上后面那段
const real = p => { const abs = path.resolve(p); try { return realpathSync.native(abs); } catch { const up = path.dirname(abs); return up === abs ? abs : path.join(real(up), path.basename(abs)); } };
const inside = (dir, root) => { if (!root) return false; const r = path.relative(real(root), real(dir)); return r === '' || (!r.startsWith('..') && !path.isAbsolute(r)); };

async function resolveGitInfo(dir) {
  let cur = real(dir);
  for (;;) {
    const gitEntry = path.join(cur, '.git');
    const st = await stat(gitEntry).catch(() => null);
    if (st) {
      let gitDir = '';
      if (st.isDirectory()) {
        gitDir = real(gitEntry);
      } else if (st.isFile()) {
        const raw = await readFile(gitEntry, 'utf8').catch(() => '');
        const m = raw.match(/^\s*gitdir:\s*(.+?)\s*$/m);
        if (!m) return null;
        gitDir = real(path.resolve(cur, m[1]));
      } else {
        return null;
      }
      const commonRaw = await readFile(path.join(gitDir, 'commondir'), 'utf8').catch(() => '');
      const commonDir = commonRaw.trim() ? real(path.resolve(gitDir, commonRaw.trim())) : gitDir;
      return { repoRoot: cur, gitDir, commonDir };
    }
    const up = path.dirname(cur);
    if (up === cur) return null;
    cur = up;
  }
}

let selfGitInfoPromise = null;
const selfGitInfo = () => (selfGitInfoPromise ||= resolveGitInfo(SELF_DIR).catch(() => null));

const excludeWrites = new Map();
async function appendExclude(file, rules) {
  // 同一个仓库的各个工作树共用一份 exclude，排队去重后只追加新行。
  const previous = excludeWrites.get(file) || Promise.resolve();
  const next = previous.catch(() => {}).then(async () => {
    const raw = await readFile(file, 'utf8').catch(e => {
      if (e?.code === 'ENOENT') return '';
      throw e;
    });
    const lines = new Set(raw.split(/\r?\n/).map(line => line.trim()));
    if (rules.some(rule => lines.has(rule))) return false;
    await mkdir(path.dirname(file), { recursive: true });
    await appendFile(file, `${raw && !raw.endsWith('\n') ? '\n' : ''}${rules[0]}\n`, 'utf8');
    return true;
  });
  excludeWrites.set(file, next);
  try { return await next; }
  finally { if (excludeWrites.get(file) === next) excludeWrites.delete(file); }
}

// 独立 Git 仓库对话：自动把对应 .catbox/ 规则写入 .git/info/exclude（兼容普通仓库、子目录、worktree 与 submodule），
// 绝不改 CatBox 总仓自己的 .git/info/exclude；幂等去重，无写权限时静默跳过。
export async function excludeCatboxInGit(dir, { chatsDir = '', skipRoot = '' } = {}) {
  try {
    const info = await resolveGitInfo(dir);
    if (!info) return false;
    const { repoRoot, commonDir } = info;
    const selfInfo = await selfGitInfo();
    if (selfInfo && (repoRoot === selfInfo.repoRoot || commonDir === selfInfo.commonDir)) return false;
    if (skipRoot && repoRoot === real(skipRoot)) return false;
    if (chatsDir && inside(chatsDir, repoRoot)) return false;

    const rel = path.relative(repoRoot, real(dir)).split(path.sep).filter(Boolean).join('/');
    if (rel === '..' || rel.startsWith('../') || /[\r\n]/.test(rel)) return false;
    const literal = rel.replace(/[\\*?\[\]]/g, c => `\\${c}`);
    const rule = literal ? `/${literal}/.catbox/` : '/.catbox/';
    const excludeFile = path.join(commonDir, 'info', 'exclude');
    return await appendExclude(excludeFile, [
      rule, rule.slice(0, -1), '.catbox/', '.catbox', '**/.catbox/', '**/.catbox',
      ...(literal ? [`${literal}/.catbox/`, `${literal}/.catbox`] : []),
    ]);
  } catch {
    return false;
  }
}

// 这段对话的 AGENTS.md 放在根上（命令行自己读得到）还是 .catbox/ 里
export const rootPlaced = (dir, chatsDir) => inside(dir, chatsDir) && !existsSync(path.join(dir, '.git'));
export const chatAgentsFile = (dir, chatsDir) => (rootPlaced(dir, chatsDir) ? path.join(dir, 'AGENTS.md') : path.join(dir, '.catbox', 'AGENTS.md'));

// 新建对话时铺好：没有才写一个只有标题的；放在根上的顺带补上 CLAUDE.md、GEMINI.md 软链（已有同名文件不动）
export async function ensureChatAgents(dir, chatsDir, title, { skipRoot = '' } = {}) {
  const file = chatAgentsFile(dir, chatsDir);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, `# ${title}\n`, { flag: 'wx' }).catch(() => {});
  if (rootPlaced(dir, chatsDir)) await linkAgents(dir);
  await excludeCatboxInGit(dir, { chatsDir, skipRoot });
  return file;
}
export async function linkAgents(dir) {
  for (const name of LINKS) {
    const at = path.join(dir, name);
    if (await lstat(at).catch(() => null)) continue;
    await symlink('AGENTS.md', at).catch(() => {});
  }
}
