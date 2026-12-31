// 推送前测的是要推的那个提交，另检出一份来测（<根>/.worktrees/push-<进程号>）：测的工夫别的对话照样合代码、改文件，不搅进来，也不用整轮重跑。
// 测完（过没过、被打断）都收掉；上次没收成的下次先清。
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, readdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { alive } from './os.mjs';

export const SNAPSHOT_ENV = 'CATBOX_PUSH_SNAPSHOT';
const NAME = /^push-(\d+)$/;
// git 从钩子里给的这几样指着原来那份，带进去会认错仓库
const cleanEnv = env => { const e = { ...env }; for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_PREFIX', 'GIT_COMMON_DIR']) delete e[k]; return e; };

// pre-push 钩子的标准输入，一行一个「本地名 本地提交 远端名 远端提交」→ 要推的提交（不重样；删分支的本地提交全是 0，不算）。一行都没有回 null
export function pushedShas(text) {
  const rows = String(text || '').split('\n').map(l => l.trim().split(/\s+/)).filter(r => r.length === 4 && /^[0-9a-f]{40,64}$/.test(r[1]));
  return rows.length ? [...new Set(rows.map(r => r[1]).filter(sha => !/^0+$/.test(sha)))] : null;
}

// 推到远端 main 的那个提交：只有它测过以后才拿去换装实机，推别的分支只测。看不出来的（手动跑）回 null
export function mainSha(text) {
  const rows = String(text || '').split('\n').map(l => l.trim().split(/\s+/)).filter(r => r.length === 4);
  return rows.length ? rows.find(r => r[2] === 'refs/heads/main' && !/^0+$/.test(r[1]))?.[1] || '' : null;
}

export async function inSnapshot({ root, head, home, args = ['--hook'], env = process.env }) {
  const base = path.join(root, '.worktrees'), dir = path.join(base, `push-${process.pid}`), gitEnv = cleanEnv(env);
  const git = (...a) => execFileSync('git', ['-C', root, ...a], { env: gitEnv, stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
  const drop = d => { try { git('worktree', 'remove', '--force', d); } catch { rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); try { git('worktree', 'prune'); } catch { /* 下次再清 */ } } };
  for (const n of existsSync(base) ? readdirSync(base) : []) { const pid = Number(NAME.exec(n)?.[1]); if (pid && (pid === process.pid || !alive(pid))) drop(path.join(base, n)); }
  git('worktree', 'add', '--detach', dir, head);
  let child = null;
  const stop = sig => child?.kill(sig);
  const on = { SIGINT: () => stop('SIGINT'), SIGTERM: () => stop('SIGTERM'), SIGHUP: () => stop('SIGTERM') };
  for (const [sig, f] of Object.entries(on)) process.on(sig, f);
  try {
    return await new Promise(resolve => {
      child = spawn(process.execPath, [path.join(dir, 'platform', 'bin', 'push-test.mjs'), ...args], { cwd: path.join(dir, 'platform'), env: { ...gitEnv, CATBOX_HOME: home, [SNAPSHOT_ENV]: '1' }, stdio: 'inherit', windowsHide: true });
      child.once('error', () => resolve(1));
      child.once('close', code => resolve(code ?? 130));
    });
  } finally {
    for (const [sig, f] of Object.entries(on)) process.off(sig, f);
    drop(dir);
  }
}
