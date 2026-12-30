// 在等别的对话忙完才重启的命令（bin/start.mjs all --wait）：记在发起的那段对话名下，对话页底条和左栏看得到它在等谁。
// 一条命令一份 run/restart-waits/<进程号>.json，命令没了（做完、被收掉）就不算。
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { alive, startedAt } from '../lib/os.mjs';
import { sameProc } from './proc-id.mjs';

const dirOf = home => path.join(home, 'run', 'restart-waits');
// 开始等：回 { set(名字们), end() }；不是在对话里调的不记
export function noteRestartWait({ home, chat, pid = process.pid, at = Date.now() }) {
  if (!chat) return { set() {}, end() {} };
  const file = path.join(dirOf(home), `${pid}.json`);
  return {
    set(names) { try { mkdirSync(dirOf(home), { recursive: true }); writeFileSync(file, JSON.stringify({ chat, at, names })); } catch { /* 记不下：照样等 */ } },
    end() { try { rmSync(file, { force: true }); } catch { /* 进程退了就不算了 */ } },
  };
}
// 现在在等的，照平台「后台任务」的样子给（core/activity.mjs）
export function restartWaits(home) {
  let files; try { files = readdirSync(dirOf(home)); } catch { return []; }
  const out = [];
  for (const f of files) {
    const pid = Number(/^(\d+)\.json$/.exec(f)?.[1]);
    if (!pid) continue;
    const at = path.join(dirOf(home), f);
    let j; try { j = JSON.parse(readFileSync(at, 'utf8')); } catch { continue; }   // 正在写
    // 命令没了、号给了别的程序：不算，顺手清掉
    if (!sameProc({ pid, at: j.at }, { alive, startedAt })) { try { rmSync(at, { force: true }); } catch { /* 下次再清 */ } continue; }
    out.push({ id: `restart:${pid}`, chat: String(j.chat), kind: 'restart', name: '等对话忙完再重启', task: (j.names || []).join('、'), at: Number(j.at) || 0 });
  }
  return out;
}
