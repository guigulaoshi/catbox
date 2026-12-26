// 桌面外壳崩溃看门狗辅助：滑动窗口熔断器（10 分钟最多自动拉起 3 次；停手以后一直停着，等它真的又起来了 revive 才重新数）+ 干净退出标记（clean-exit）。
// 独立于 Electron，便于单测直接验证。
import { existsSync, mkdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export function createWindowBreaker({ windowMs = 10 * 60e3, maxRetries = 3, now = Date.now } = {}) {
  const hits = new Map(), off = new Set();
  return {
    hit(kind) {
      const k = String(kind || 'default'), t = now();
      if (off.has(k)) return { count: hits.get(k)?.length || 0, maxRetries, tripped: true, shouldRestart: false, repeated: true };
      const list = (hits.get(k) || []).filter(at => t - at < windowMs);
      list.push(t);
      hits.set(k, list);
      const count = list.length;
      const tripped = count > maxRetries;
      if (tripped) off.add(k);
      return { count, maxRetries, tripped, shouldRestart: !tripped };
    },
    // 停手以后又起来了（用户点了重试、自己起的）：从头数
    revive(kind) { const k = String(kind || 'default'); if (off.delete(k)) hits.delete(k); },
    reset(kind) { if (kind) { hits.delete(String(kind)); off.delete(String(kind)); } else { hits.clear(); off.clear(); } },
  };
}

function readStamp(file) {
  try {
    if (!existsSync(file)) return null;
    const j = JSON.parse(readFileSync(file, 'utf8'));
    return j && typeof j === 'object' ? j : null;
  } catch { return null; }
}

// 启动时检查上次是否未干净退出（有 running.json 且无更新的 clean-exit.json）；随后写入本次 running.json
export function checkAndMarkRunning(userData, now = Date.now) {
  const runFile = path.join(userData, 'running.json');
  const cleanFile = path.join(userData, 'clean-exit.json');
  const prevRun = readStamp(runFile);
  const prevClean = readStamp(cleanFile);
  const unclean = !!(prevRun && (!prevClean || Number(prevClean.at || 0) < Number(prevRun.at || 0)));
  try {
    mkdirSync(userData, { recursive: true });
    writeFileSync(runFile, JSON.stringify({ at: now(), pid: process.pid }));
    if (existsSync(cleanFile)) unlinkSync(cleanFile);
  } catch { /* 目录不可写不影响启动 */ }
  return { unclean, prevStartedAt: Number(prevRun?.at || 0), prevPid: Number(prevRun?.pid || 0) };
}

export function markCleanExit(userData, now = Date.now) {
  try {
    mkdirSync(userData, { recursive: true });
    writeFileSync(path.join(userData, 'clean-exit.json'), JSON.stringify({ at: now(), pid: process.pid }));
  } catch { /* ignore */ }
}

export function tailFile(file, maxBytes = 2000) {
  try {
    if (!existsSync(file)) return '';
    const text = readFileSync(file, 'utf8');
    return text.length > maxBytes ? text.slice(-maxBytes) : text;
  } catch { return ''; }
}

// 主动停止保持停机，计划内重启只在有效期内暂停看门狗。
export function isPlannedRestart(runtimeDir, now = Date.now) {
  if (!runtimeDir) return false;
  const j = readStamp(path.join(runtimeDir, 'run', 'restarting.json'));
  return !!(j && (j.stopped === true || now() < Number(j.until || 0)));
}

// 服务起不来时给用户看哪份日志：有内容的里最新的那份，带最后几行
export function startLogs(files, { lines = 30, max = 3000 } = {}) {
  const at = f => { try { const st = statSync(f); return st.size ? st.mtimeMs : 0; } catch { return 0; } };
  const [log = ''] = files.filter(at).sort((a, b) => at(b) - at(a));
  return { log, text: log ? tailFile(log, max).trim().split('\n').slice(-lines).join('\n') : '' };
}
