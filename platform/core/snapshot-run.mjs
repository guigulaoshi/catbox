// 主服务里跑快照脚本（bin/snapshot.mjs）：归档「从备份取回」用 pull，「设置 › 备份」刷新统计用 stats。
// 同一个命令同时只跑一份；环境照主服务的（CATBOX_HOME、CATBOX_DATA 跟着走，试用版和测试不碰正式数据）。
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { IS_WIN, killTree } from '../lib/os.mjs';

const script = path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), 'bin', 'snapshot.mjs');
const running = new Map();

export function runSnapshot(args, { env = process.env, timeoutMs = 30 * 60e3, file = script } = {}) {
  const key = args.join('\0');
  if (running.has(key)) return running.get(key);
  const job = new Promise(resolve => {
    const p = spawn(process.execPath, [file, ...args], { env, detached: !IS_WIN, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let out = '', err = '';
    p.stdout.setEncoding('utf8'); p.stderr.setEncoding('utf8');
    p.stdout.on('data', d => { out += d; });
    p.stderr.on('data', d => { err += d; });
    // 超时连它起的 restic、rclone 一起收：只杀脚本的话它们接着跑、占着仓库的锁
    const t = setTimeout(() => killTree(p.pid), timeoutMs);
    p.on('error', e => { clearTimeout(t); resolve({ ok: false, out, error: e.message }); });
    p.on('close', code => { clearTimeout(t); resolve({ ok: code === 0, out, error: code === 0 ? '' : (err.trim().split('\n').at(-1) || `退出码 ${code}`) }); });
  }).finally(() => running.delete(key));
  running.set(key, job);
  return job;
}

// 从快照里把对话目录取回到 dest；候选路径按顺序试（归档里现在的位置、改名前的位置、原来的位置）
export async function pullFromBackup(dest, candidates, { original, originalBefore } = {}) {
  if (process.env.CATBOX_STAGING) throw new Error('试用版不从备份取回');
  const fallback = original && Number.isFinite(originalBefore) ? ['--original-before', String(originalBefore), original] : [];
  const r = await runSnapshot(['pull', dest, ...candidates, ...fallback]);
  if (!r.ok) throw new Error(r.error || '没取回来');
  const last = r.out.trim().split('\n').at(-1);
  try { return JSON.parse(last); } catch { return { ok: true }; }
}
