// 收工时「按需服务」这一批要收哪些进程：procs.json 记下的进程号，加上服务端口上正在听的进程。
// 端口有两处来源：procs.json 里平台起服务时记下的，和各模板 template.json 的 services 声明的。
// 这样哪个模板的启动脚本自己脱离了平台（进程号对不上），按端口也能收掉。
import { readdir, readFile, realpath } from 'node:fs/promises';
import { rowsCheck, sameProc } from './proc-id.mjs';
import { writeJson } from '../lib/agent/jsonfile.mjs';
import { svcMap } from './svc-ports.mjs';
import { alive as isAlive, ancestors, descendants, killTree, portPids, processRows, sideGroups, treeAlive } from '../lib/os.mjs';
import path from 'node:path';

const readJson = async (file, fallback) => { try { return JSON.parse(await readFile(file, 'utf8')); } catch { return fallback; } };

export async function servicePorts({ home, templatesDir }) {
  const ports = new Set();
  for (const v of Object.values(await readJson(path.join(home, 'procs.json'), {}))) if (Number(v?.port) > 0) ports.add(Number(v.port));
  for (const name of await readdir(templatesDir).catch(() => [])) {
    const t = await readJson(path.join(templatesDir, name, 'template.json'), null);
    for (const s of Array.isArray(t?.services) ? t.services : []) if (Number(s?.port) > 0) { const at = svcMap(Number(s.port)); if (!at.why) ports.add(at.port); }
  }
  return [...ports];
}

// 收工这一轮收进程：进程表共用一份，收过进程再重新拿（Windows 上拿一次要起一个 PowerShell，忙的时候一次就要好几秒）。
// 连同下面的子进程先 SIGTERM，等一会儿还在的 SIGKILL；自己和一路上级（start.sh、外壳）不收。reap 回收了几个
export function createReaper({ read = processRows, alive = isAlive, kill = killTree, sleep = ms => new Promise(r => setTimeout(r, ms)), self = process.pid } = {}) {
  let table = null, keep = null;
  const rows = () => (table ||= read());
  async function reap(pids) {
    keep ||= new Set([self, ...ancestors(await rows(), self)]);
    const now = await rows(), all = new Set();
    for (const p of pids) if (Number(p) > 1) for (const k of [Number(p), ...descendants(now, Number(p))]) if (!keep.has(k)) all.add(k);
    const list = [...all].filter(alive);
    if (!list.length) return 0;
    for (const p of list) kill(p, 'SIGTERM');
    for (let i = 0; i < 40 && list.some(alive); i++) await sleep(150);
    for (const p of list) if (alive(p)) kill(p, 'SIGKILL');
    table = null;
    return list.length;
  }
  return { rows, reap };
}

// 登记文件（procs.json / runs.json）里还对得上的进程号：进程号被系统复用给了别的程序的不收
export async function bookedPids({ home, file, rows, now = Date.now() }) {
  const check = rowsCheck(rows, now);
  return Object.values(await readJson(path.join(home, file), {})).filter(v => sameProc({ pid: v?.pid, at: v?.reg || v?.at }, check)).map(v => Number(v.pid));
}
// 收完以后划掉登记里已经不在（或对不上）的，下次不再拿着旧号去收
export async function pruneBook({ home, file, rows, now = Date.now() }) {
  const f = path.join(home, file), book = await readJson(f, null);
  if (!book || typeof book !== 'object') return [];
  const check = rowsCheck(rows, now), gone = Object.keys(book).filter(k => !sameProc({ pid: book[k]?.pid, at: book[k]?.reg || book[k]?.at }, check));
  if (!gone.length) return [];
  for (const k of gone) delete book[k];
  await writeJson(f, book);
  return gone;
}

// owns(进程号)：端口上在听的是不是这一套起的（同一台电脑装了两套、或开着试装的，另一套的模板服务用的是同一个端口，不归这边收）
export async function serviceTargets({ home, templatesDir, portPids, rows, skipPorts = [], now = Date.now(), owns = async () => true }) {
  const booked = await bookedPids({ home, file: 'procs.json', rows, now });
  const ports = (await servicePorts({ home, templatesDir })).filter(p => !skipPorts.includes(p));
  const heard = (await Promise.all(ports.map(p => portPids(p).catch(() => [])))).flat();
  const listening = [];
  for (const pid of heard) if (await owns(pid)) listening.push(pid);
  return [...new Set([...booked, ...listening])];
}

// 请对话服务自己退（POST /api/quit，口令在运行目录 term.json）：它会先记下正在干活的对话、收掉 Agent 再退出。
// 等它把端口放掉；回 true 表示它自己走了，false（没起、口令不对、超时）就由调用的一方照常收进程
export async function askChatQuit({ home, port, waitMs = 8000, isUp }) {
  let info = null;
  try { info = JSON.parse(await readFile(path.join(home, 'run', 'term.json'), 'utf8')); } catch { return false; }
  if (!info?.token || Number(info.port) !== Number(port)) return false;
  // 它底下 Agent 正在跑的命令各有各的进程组：先记下来。老版本退的时候不收它们，等它一走就认不出是谁的了，命令接着跑、续跑时又来一遍
  const sides = [...sideGroups(await portPids(port).catch(() => [])).values()].flat();
  const r = await fetch(`http://127.0.0.1:${port}/api/quit`, { method: 'POST', headers: { Authorization: `Bearer ${info.token}` }, signal: AbortSignal.timeout(3000) }).catch(() => null);
  if (!r?.ok) return false;
  for (const t0 = Date.now(); Date.now() - t0 < waitMs;) { if (!await isUp(port)) { await endGroups(sides); return true; } await new Promise(res => setTimeout(res, 150)); }
  return false;
}
async function endGroups(groups) {
  const left = () => groups.filter(g => treeAlive(g));
  for (const t0 = Date.now(); left().length && Date.now() - t0 < 1500;) await new Promise(res => setTimeout(res, 100));   // 新版自己会收，等它一下
  for (const sig of ['SIGTERM', 'SIGKILL']) {
    for (const g of left()) killTree(g, sig);
    for (const t0 = Date.now(); left().length && Date.now() - t0 < 2000;) await new Promise(res => setTimeout(res, 100));
  }
}

// 这一套自己的目录：CatBox 根目录，加 templates/ 下每个模板的真实位置（装在别处、软链进来的，比如 CupCat）
export async function ownDirs({ root, templatesDir }) {
  const out = new Set([path.resolve(root)]);
  for (const name of await readdir(templatesDir).catch(() => [])) {
    const d = path.join(templatesDir, name);
    out.add(path.resolve(d));
    const r = await realpath(d).catch(() => '');
    if (r) out.add(r);
  }
  return [...out];
}
// 进程是不是从这几个目录里跑起来的：命令行里带着这些目录，或者工作目录在里面
export function runsFrom(dirs, { cmd = '', cwd = '' } = {}) {
  const norm = p => String(p || '').replace(/\\/g, '/');
  const list = dirs.map(d => norm(d).replace(/\/+$/, ''));
  const c = norm(cmd), w = norm(cwd);
  return list.some(d => c.includes(`${d}/`) || w === d || w.startsWith(`${d}/`));
}
