// 读写本机的小文件：读不了就给默认值；写的时候先写临时文件再改名，写到一半断电不会留下半截文件。
// 同一个文件的写排队（后写的落在最后），临时文件名各不相同，两处同时写不会撞。
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { renameSync } from 'node:fs';
import path from 'node:path';

export async function readJson(file, fallback) {
  try { return JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/, '')); } catch { return fallback; }
}

// 严格读取：文件不存在（ENOENT）回 fallback；存在但 JSON 损坏或结构不对时抛错，绝不静默当空文件随后写回覆写掉
export async function readJsonStrict(file, fallback, { check = null } = {}) {
  let raw;
  try { raw = await readFile(file, 'utf8'); }
  catch (e) { if (e?.code === 'ENOENT') return fallback; throw e; }
  let parsed;
  try { parsed = JSON.parse(raw.replace(/^\uFEFF/, '')); }
  catch { throw Object.assign(new Error('数据文件损坏，已停止写入以防覆盖'), { code: 'ECORRUPT', status: 500 }); }
  if (check && !check(parsed)) throw Object.assign(new Error('数据文件损坏，已停止写入以防覆盖'), { code: 'ECORRUPT', status: 500 });
  return parsed;
}

// 改名盖过去：Windows 上目标文件正被别的程序（杀毒、索引、另一个进程在读）短暂占着时会报 EPERM / EACCES / EBUSY，
// 隔一会儿再试，最多等两秒左右；别的错和试完还不行的照样抛出去
const BUSY = new Set(['EPERM', 'EACCES', 'EBUSY']);
export async function renameRetry(from, to, { tries = 12, doRename = rename, wait = ms => new Promise(r => setTimeout(r, ms)) } = {}) {
  for (let i = 0; ; i++) {
    try { return await doRename(from, to); }
    catch (e) { if (!BUSY.has(e?.code) || i >= tries - 1) throw e; await wait(Math.min(500, 30 * 2 ** i)); }
  }
}

const sleepSync = ms => { try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); } catch { const end = Date.now() + ms; while (Date.now() < end) { /* busy wait fallback */ } } };
export function renameRetrySync(from, to, { tries = 12, doRename = renameSync, wait = sleepSync } = {}) {
  for (let i = 0; ; i++) {
    try { return doRename(from, to); }
    catch (e) { if (!BUSY.has(e?.code) || i >= tries - 1) throw e; wait(Math.min(500, 30 * 2 ** i)); }
  }
}

const queues = new Map();
let seq = 0;
export function writeText(file, text, { mode = 0o600 } = {}) {
  const prev = queues.get(file) || Promise.resolve();
  const next = prev.then(async () => {
    await mkdir(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.${++seq}.tmp`;
    try { await writeFile(tmp, text, { mode }); await renameRetry(tmp, file); }
    catch (e) { await rm(tmp, { force: true }).catch(() => {}); throw e; }
  });
  const tail = next.catch(() => {});
  queues.set(file, tail);
  tail.then(() => { if (queues.get(file) === tail) queues.delete(file); });
  return next;
}

// pretty：缩进两格、末尾换行（人会去看、会手改的文件）
export function writeJson(file, value, { mode = 0o600, pretty = false } = {}) {
  return writeText(file, pretty ? `${JSON.stringify(value, null, 2)}\n` : JSON.stringify(value), { mode });
}
