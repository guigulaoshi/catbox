// macOS 按「最初是哪个应用起的进程」认权限（辅助功能、屏幕录制）：从别的应用或终端里跑重启，新起的服务和它底下所有 Agent 就归了那个应用，
// CatBox 拿到的授权全用不上。所以外壳开着时，服务一律由外壳来起：bin/start.mjs 停掉旧的，在运行目录 run/ 放一张条子，外壳看到就起。
// 外壳没开、或没人理的，start.mjs 照旧自己起（下次打开外壳会整套重起，归属就正了）。
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const DESK = 'shell-desk.json', NOTE = 'start-request.json';
const read = file => { try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; } };

// 外壳这头：报到，隔一会儿看一眼有没有条子；有就收走、起服务。回一个收摊的函数
export function openDesk({ home, start, pid = process.pid, everyMs = 300 }) {
  const dir = path.join(home, 'run'), desk = path.join(dir, DESK), note = path.join(dir, NOTE);
  const sign = () => { try { writeFileSync(desk, JSON.stringify({ pid, at: Date.now() })); } catch { /* 运行目录还没有：下一轮再报 */ } };
  const look = () => {
    if (read(desk)?.pid !== pid) sign();
    const x = read(note);
    if (!x) return;
    rmSync(note, { force: true });
    if (Date.now() - x.at < 30000) start();   // 放了很久的是以前没人理的，不当真
  };
  look();
  const timer = setInterval(look, everyMs);
  timer.unref?.();
  return () => { clearInterval(timer); if (read(desk)?.pid === pid) rmSync(desk, { force: true }); };
}

// start.mjs 这头：外壳在的话请它起，它收走条子回 true；不在、三秒没人收回 false（条子拿回来，免得过会儿又起一遍）
export async function askDesk({ home, alive, waitMs = 3000 }) {
  const dir = path.join(home, 'run'), note = path.join(dir, NOTE), pid = Number(read(path.join(dir, DESK))?.pid) || 0;
  if (!(pid > 1) || !alive(pid)) return false;
  const at = Date.now();
  try { writeFileSync(note, JSON.stringify({ at, by: process.pid })); } catch { return false; }
  while (Date.now() - at < waitMs) { if (!read(note)) return true; await new Promise(r => setTimeout(r, 100)); }
  rmSync(note, { force: true });
  return false;
}
