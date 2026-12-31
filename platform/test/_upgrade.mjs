// 更新猫窝那几份测试的搭架：本机仓库代替公开仓库，Agent 是替身
import { execFileSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { cp, mkdir, mkdtemp, readFile, rm, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readState, setState } from '../core/upgrade.mjs';

export const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
export const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' }; for (const k of Object.keys(env)) if (/^GIT_(DIR|WORK_TREE|INDEX_FILE|PREFIX)$/.test(k)) delete env[k];
export const g = (dir, ...a) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', ...a], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
export const put = async (dir, f, text) => { await mkdir(path.dirname(path.join(dir, f)), { recursive: true }); await writeFile(path.join(dir, f), text); }, text = (...p) => readFile(path.join(...p), 'utf8');
export const release = async (src, tag, files) => { for (const [f, t] of Object.entries(files)) await put(src, f, t); g(src, 'add', '-A'); g(src, 'commit', '-qm', tag); g(src, 'tag', '-a', tag, '-m', tag); };
export const truncateFile = async (dir, f, n) => { await writeFile(path.join(dir, f), ''); await truncate(path.join(dir, f), n); };

// 公开仓库和装好的那份只建一回，每条拷一份
let made = null;
async function build() {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-upgrade-base-')), src = path.join(top, 'src'), root = path.join(top, 'CatBox');
  process.on('exit', () => { try { rmSync(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch { /* 临时目录整轮会删 */ } });
  await mkdir(src); g(src, 'init', '-q', '-b', 'main'); g(src, 'config', 'core.autocrlf', 'false');
  await release(src, 'v0.0.9', { 'platform/a.txt': 'one\n', 'INSTALL.md': '老说明\n' });
  execFileSync('git', ['clone', '-q', '-c', 'core.autocrlf=false', '-c', 'user.name=t', '-c', 'user.email=t@example.com', src, root], { env, stdio: 'ignore' });
  g(root, 'config', `url.${src.replaceAll('\\', '/')}.insteadOf`, 'https://github.com/guigulaoshi/catbox.git'); g(root, 'remote', 'set-url', 'origin', 'https://github.com/guigulaoshi/catbox.git');
  return { src, root };
}

export async function world(t) {
  const base = await (made ||= build());
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-upgrade-')), src = path.join(top, 'src'), root = path.join(top, 'CatBox'), home = path.join(top, 'home'); t.after(() => rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  await mkdir(home); await cp(base.src, src, { recursive: true }); await cp(base.root, root, { recursive: true });
  const config = path.join(root, '.git', 'config'), slashed = s => s.replaceAll('\\', '/');
  await writeFile(config, (await readFile(config, 'utf8')).replaceAll(slashed(base.src), slashed(src)));
  await release(src, 'v0.0.10', { 'platform/a.txt': 'two\n', 'platform/new.txt': 'new\n', 'INSTALL.md': '新说明\n' });
  const start = async (hands = [{ id: 'claude' }, { id: 'codex' }]) => setState(home, { phase: 'look', was: (await readState(home))?.phase || '', hands, hand: hands[0], lang: 'zh' });
  return { top, src, root, home, start, up: path.join(home, 'upgrade') };
}
// 替身 Agent：照 fn 做事，把回的写进 result.json
export const agent = (w, fn, calls = []) => async (command, prompt, { env: e }) => { calls.push(command.split(' ')[0]); const got = await fn({ task: await text(w.up, 'task.md'), env: e }); if (got) await writeFile(path.join(w.up, 'result.json'), JSON.stringify(got)); return '说了几句'; };
// 照规矩合：先提交本地改动，冲突两边都留
export const merge = async root => { if (g(root, 'status', '--porcelain', '-uno')) g(root, 'commit', '-qam', '我的改动'); try { g(root, 'merge', '-q', '--no-edit', 'v0.0.10'); } catch { await put(root, 'platform/a.txt', 'two+mine\n'); g(root, 'add', '-A'); g(root, 'commit', '-qm', '合好'); } };
