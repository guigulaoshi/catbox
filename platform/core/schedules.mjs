// 定时任务：平台自己按时跑，不靠各家 Agent 应用自带的定时。「系统 › 任务」页列出来、暂停、立即跑、看每次跑的记录、删除；新建和改由 Agent 照用户说的来。
// 每个项目的任务写在它目录里的 .catbox/schedules.json：[{ id, name, when, prompt 或 command, until, off }]
//   when：五段 cron（分 时 日 月 周，本机时间，如 "30 5 * * *" 每天 5:30、"0 */3 * * *" 每 3 小时），一次性的 "2026-12-13 11:50"，或共用触发点的名字（SHARED）
//   prompt：交给这个项目的对话做的事；command：在项目目录里跑的一条 shell 命令
//   until：这天以后不再跑（"2026-12-28"）；off：暂停
// 跑的状态和每次的记录在数据目录 schedules/：state.json 记下次什么时候、正在跑的、最近几次；<项目>/<任务>/<时间>.log 是每次的输出（每个任务留最近 30 份）。
// 交给对话的：到点往这个项目已有的那段对话里发一条（对话没开就打开、接着原来那段），Agent 在对话里做，结果就留在对话里；
// 它最后一条回答的第一行当这次的结论，以 ⚠️ 开头的发系统通知。对话正开在 Claude 应用里、开不起来的，这次算失败并发通知。
// 命令放到单独一组进程里跑，平台重启不打断；跑完把退出码写进文件，平台回来照样认得出结果。电脑睡着错过的，醒来 12 小时内补跑一次。
import { closeSync } from 'node:fs';
import { mkdir, open, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { readJson, renameRetry, writeJson } from '../lib/agent/jsonfile.mjs';
import { turnReply } from '../lib/agent/turn-reply.mjs';
import { slug } from './tree.mjs';
import { createAlerts } from './alerts.mjs';
import { alive, notify as osNotify, shellArgv, spawnCommand, startedAt, stopTree, withNode, withPath, openLog, strayNetPath, withExitCode } from '../lib/os.mjs';
import { sameProc } from './proc-id.mjs';
import { carry, createUidBook } from './uid-book.mjs';
import { byOrder, onceOrder } from '../tabs/dev/sched-order.js';

const KEEP_LOGS = 30, KEEP_HISTORY = 20, LATE = 12 * 3600e3, LONGEST = 90 * 60e3, LOG_MAX = 100 * 1024 ** 2;
// 几件事共用一个触发点：到点一起排进同一条队，一件一件跑，不撞车抢浏览器和额度。weekly 是周五晚 12 点，也就是周六 00:00。
// 写在前面的先跑：同一个零点撞上了，周期长的在前（每月、每周、每晚），同一种里再按 order
export const SHARED = { monthly: '0 0 1 * *', weekly: '0 0 * * 6', nightly: '0 0 * * *', 'thrice-daily': '0 5,11,16 * * *' };
const sharedName = when => { const s = String(when || '').trim().toLowerCase(); return Object.hasOwn(SHARED, s) ? s : ''; };
const PERIODS = Object.keys(SHARED);
const ONCE = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})$/;

// cron 一段：* */n a-b a-b/n 和逗号列表
function field(text, lo, hi) {
  const out = new Set();
  for (const part of String(text).split(',')) {
    const m = part.match(/^(\*|(\d+)(?:-(\d+))?)(?:\/(\d+))?$/);
    if (!m) return null;
    let a = m[1] === '*' ? lo : Number(m[2]), b = m[1] === '*' ? hi : m[3] != null ? Number(m[3]) : m[4] ? hi : a;
    const step = m[4] ? Number(m[4]) : 1;
    if (a < lo || b > hi || a > b || step < 1) return null;
    for (let x = a; x <= b; x += step) out.add(hi === 7 && x === 7 ? 0 : x);
  }
  return out;
}
export function parseWhen(when) {
  const s = String(when || '').trim();
  const shared = sharedName(s);
  if (shared) return { ...parseWhen(SHARED[shared]), serial: true };
  const once = s.match(ONCE);
  // 不存在的日子、时刻（13 月、2 月 30 号、25 点）不收，免得 Date 往后进位变成别的时间
  if (once) { const d = new Date(+once[1], once[2] - 1, +once[3], +once[4], +once[5]); return d.getFullYear() === +once[1] && d.getMonth() === once[2] - 1 && d.getDate() === +once[3] && d.getHours() === +once[4] && d.getMinutes() === +once[5] ? { once: d.getTime() } : null; }
  const f = s.split(/\s+/);
  if (f.length !== 5) return null;
  const [mi, h, d, mo, w] = [field(f[0], 0, 59), field(f[1], 0, 23), field(f[2], 1, 31), field(f[3], 1, 12), field(f[4], 0, 7)];
  if (!mi || !h || !d || !mo || !w) return null;
  return { mi, h, d, mo, w, anyD: f[2] === '*', anyW: f[4] === '*' };
}
// from 之后下一次该跑的时刻（毫秒）；没有了回 0
export function nextAfter(when, from) {
  const c = typeof when === 'string' ? parseWhen(when) : when;
  if (!c) return 0;
  if (c.once) return c.once > from ? c.once : 0;
  // 按墙上的钟一格格往后找（借 UTC 记墙上的年月日时分，里面没有夏令时），对上了再换成真的时刻：
  // 春天拨快跳过的那一小时里的（2:30）跑在跳过以后（3:30），不是整天跳过；秋天拨回重来的那一小时不跑两遍
  const f = new Date(from), t = new Date(Date.UTC(f.getFullYear(), f.getMonth(), f.getDate(), f.getHours(), f.getMinutes() + 1));
  const dayOk = x => (c.anyD || c.anyW ? c.d.has(x.getUTCDate()) && c.w.has(x.getUTCDay()) : c.d.has(x.getUTCDate()) || c.w.has(x.getUTCDay()));
  for (let guard = 0; guard < 200000; guard++) {
    if (!c.mo.has(t.getUTCMonth() + 1)) { t.setUTCMonth(t.getUTCMonth() + 1, 1); t.setUTCHours(0, 0, 0, 0); continue; }
    if (!dayOk(t)) { t.setUTCDate(t.getUTCDate() + 1); t.setUTCHours(0, 0, 0, 0); continue; }
    if (!c.h.has(t.getUTCHours())) { t.setUTCHours(t.getUTCHours() + 1, 0, 0, 0); continue; }
    if (!c.mi.has(t.getUTCMinutes())) { t.setUTCMinutes(t.getUTCMinutes() + 1, 0, 0); continue; }
    const real = new Date(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate(), t.getUTCHours(), t.getUTCMinutes()).getTime();
    if (real > from) return real;
    t.setUTCMinutes(t.getUTCMinutes() + 1, 0, 0);
  }
  return 0;
}
// until 那天（本机时间）过完了没有
const realDay = s => { const m = String(s || '').match(/^(\d{4})-(\d{2})-(\d{2})$/); if (!m) return false; const d = new Date(+m[1], m[2] - 1, +m[3]); return d.getFullYear() === +m[1] && d.getMonth() === m[2] - 1 && d.getDate() === +m[3]; };
const pastUntil = (until, now) => { const m = String(until || '').match(/^(\d{4})-(\d{2})-(\d{2})$/); return !!m && now >= new Date(+m[1], m[2] - 1, +m[3] + 1).getTime(); };
// 下次时间落在截止日之后的，就是不会再跑了
const inTime = (until, next) => (next && pastUntil(until, next) ? 0 : next);
const stamp = t => { const d = new Date(t), p = n => String(n).padStart(2, '0'); return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`; };
// 输出里头一行像样的话（去掉终端颜色）当这次的结果
// 日志只读开头和结尾一段：啰嗦的命令（rsync -v、ffmpeg 进度）一次能写几百 MB，整个读进主服务会撑爆内存，超过 2 GB 还直接读不了
const LOG_EDGE = 256 * 1024;
async function logEnds(file) {
  const fh = await open(file, 'r').catch(() => null);
  if (!fh) return { head: '', tail: '' };
  try {
    const size = (await fh.stat()).size;
    const read = async (pos, len) => { const b = Buffer.alloc(len); const { bytesRead } = await fh.read(b, 0, len, pos); return b.subarray(0, bytesRead); };
    if (size <= 2 * LOG_EDGE) { const all = (await read(0, size)).toString('utf8'); return { head: all, tail: all }; }
    let tail = await read(size - LOG_EDGE, LOG_EDGE), i = 0;
    while (i < 4 && (tail[i] & 0xc0) === 0x80) i++;   // 截在一个字中间：从下一个字开始
    tail = tail.subarray(i);
    return { head: (await read(0, LOG_EDGE)).toString('utf8'), tail: tail.toString('utf8') };
  } finally { await fh.close(); }
}
const firstLine = text => String(text || '').replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').split('\n').map(s => s.trim()).find(Boolean)?.slice(0, 240) || '';
// 命令出错时给人看的一句：认得出的原因直接说怎么办；不然挑报错那一行（Python 的最后一行、Node 的 Error: 那行），不露堆栈
export function failLine(out, en = false) {
  const lines = String(out || '').replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').split('\n').map(x => x.trim()).filter(Boolean);
  const all = lines.join('\n');
  if (/invalid_grant|Token has been expired or revoked|Google 授权失效/.test(all) || (/connections\/token/.test(all) && /HTTP ?Error/.test(all) && !/HTTP Error 5\d\d/.test(all))) {
    return en ? 'Google authorization expired; re-authorize in Settings > Connections' : 'Google 授权过期了，去「设置 › 连接」重新授权';
  }
  const stack = /^(at |File "|Traceback|Node\.js v|\^+$|raise |return |[a-z_]+\s*=|with |\{|\}|file:\/\/)/;
  const err = [...lines].reverse().find(x => /^(Uncaught )?([\w.]*(Error|Exception))(:|$)/.test(x));
  const pick = err || [...lines].reverse().find(x => !stack.test(x)) || lines.at(-1) || '';
  return pick.replace(/^(Uncaught )?(\w+\.)*(Error|Exception):\s*/, '').slice(0, 240);
}

// home：数据目录；tree：项目树；shell：怎么跑命令；notify(标题, 话)：要提醒用户时
// chat：对话服务（server.mjs 给）：ensure(项目) 打开那段对话，term(接口, { method, id, body }) 调它的 /api/…
// wake(项目)：开跑前叫醒它要的服务（服务按需起停，见 core/procs.mjs）
// alerts：按时跑出错时报进对话（core/alerts.mjs）；不给就照 chat、notify 自己造一个
// notices：命令跑完说有事要看（第一行 ⚠️）时，在那段对话里记一行、左栏亮黄点（core/notices.mjs）
// logMax：一次的输出最多多大，超了收掉（卡在循环里一直打印的命令不把硬盘写满）
export function createSchedules({ home, tree, chat, wake = async () => {}, shell = shellArgv(), notify = osNotify, now = Date.now, onChange = null, alerts = null, notices = null, lang = async () => 'zh', logMax = LOG_MAX, uids = createUidBook() }) {
  const isEn = async () => (await Promise.resolve().then(lang).catch(() => 'zh')) === 'en';
  // 记下的进程号还是不是当初起的那个：进程死了没写退出码、号又被别的程序拿去，不能把别人当成还在跑的定时任务收掉（born 是真时钟，now 在测试里可能是假的）
  const ours = r => (r.born ? sameProc({ pid: r.pid, at: r.born }, { alive, startedAt }) : alive(r.pid));
  alerts ||= createAlerts({ chat, notify, now });
  const root = path.join(home, 'schedules'), stateFile = path.join(root, 'state.json');
  const fileOf = dir => path.join(dir, '.catbox', 'schedules.json');
  const keyOf = (owner, id) => `${owner}/${id}`;
  // 每一截只留字母数字和 _.-；全是点的（. 和 ..）也换掉，不然编号写成 .. 就跳出 schedules/
  const folderOf = key => path.join(root, ...key.split('/').map(p => p.replace(/[^\p{L}\p{N}_.-]+/gu, '_').replace(/^\.+$/, m => '_'.repeat(m.length)) || '_'));
  // 日志目录按 uid 放；老的按编号放着的，头一回用到时挪过去
  const dirOf = async key => {
    const i = key.indexOf('/'), owner = key.slice(0, i), uid = (await uids.names()).key(owner), dir = folderOf(uid + key.slice(i));
    if (uid !== owner && !existsSync(path.dirname(dir)) && existsSync(path.dirname(folderOf(key)))) await renameRetry(path.dirname(folderOf(key)), path.dirname(dir)).catch(e => { if (e.code !== 'ENOENT') console.error(`定时任务日志没挪过去（${key}）：${e.message}`); });
    return dir;
  };
  // state.json 盘上按 uid 记（core/uid-book.mjs），这里用编号：键是「编号/任务」，__nightly、__withdrawn 里面的也是
  const KEYED = { keys: k => { const i = k.indexOf('/'); return k.startsWith('__') || i < 0 ? null : [k.slice(0, i), k.slice(i)]; } };
  const inside = async (st, f) => {
    const nq = st.__nightly, one = async k => (k ? Object.keys(await f({ [k]: 1 }, KEYED))[0] || '' : '');
    if (nq) st.__nightly = { ...nq, active: await one(nq.active || ''), queue: (await Promise.all((Array.isArray(nq.queue) ? nq.queue : []).map(one))).filter(Boolean) };
    if (st.__withdrawn) st.__withdrawn = await f(st.__withdrawn, KEYED);
    return st;
  };
  const stateIn = async raw => inside(await uids.decode(raw && typeof raw === 'object' ? raw : {}, KEYED), uids.decode);
  const stateOut = async st => inside(await uids.encode(st, KEYED), uids.encode);
  let queue = Promise.resolve();
  // 没有这个文件、或写坏了的才从头记；读不出来（没权限、被占着）就停下，不拿空的盖掉运行状态和历史
  const readState = async () => { const raw = await readFile(stateFile, 'utf8').catch(e => { if (e.code === 'ENOENT') return ''; throw e; }); let j = {}; try { j = JSON.parse(raw || '{}') || {}; } catch { /* 写坏了：从头记 */ } return stateIn(j); };
  const peekState = async () => stateIn(await readJson(stateFile, {}));
  // 改状态排着队来，不互相盖
  const change = (fn, { emit = true } = {}) => (queue = queue.catch(() => {}).then(async () => { const st = await readState(); const out = await fn(st); await writeJson(stateFile, await stateOut(st)); if (emit) onChange?.(); return out; }));
  // schedules.json 读不懂（手改、Agent 写坏了）：里面的任务一条都不会跑，报给这段对话修（同一份坏内容只报一次）；改动不拿新内容盖掉它
  const told = new Map();
  // 手写（Agent 照规矩写）漏了 id 的：照名字补一个（跟新建时一样，重名的加 -2、-3），不悄悄丢掉；界面上改任何一条时一起写回去
  const withIds = list => {
    const taken = new Set();
    return list.map(t => {
      const hasExplicit = typeof t.id === 'string' && t.id;
      const stem = hasExplicit ? t.id : (slug(String(t.name || '')).toLowerCase() || 'task');
      let id = stem;
      for (let i = 2; taken.has(id); i++) id = `${stem}-${i}`;
      taken.add(id);
      return id === t.id ? t : { ...t, id };
    });
  };
  async function readTasks(n) {
    let unread = false;
    const file = fileOf(n.dir), raw = await readFile(file, 'utf8').catch(e => { unread = e.code !== 'ENOENT'; return null; });
    if (unread) return { list: [], broken: '', unread };
    if (raw == null) { told.delete(file); return { list: [], broken: '' }; }
    let j, broken = '';
    try { j = JSON.parse(raw.replace(/^\uFEFF/, '')); } catch (e) { broken = e.message; }
    if (!broken && !Array.isArray(j)) broken = '最外层不是数组';
    if (!broken) { told.delete(file); return { list: withIds(j.filter(t => t && typeof t === 'object' && (t.prompt || t.command))), broken: '' }; }
    if (told.get(file) !== raw) {
      told.set(file, raw);
      const en = await isEn();
      alerts.report({
        key: `schedules-json:${file}:${raw.length}`, to: n.id, toName: n.name,
        title: en ? `${n.name} · Scheduled tasks file is broken` : `${n.name} · 定时任务文件坏了`,
        text: en
          ? [`⚠️ [Cannot parse scheduled tasks file: ${broken}]`, `File: ${file}`, 'None of the scheduled tasks in this chat will run or appear on the Tasks page.'].join('\n')
          : [`⚠️【这段对话的定时任务文件读不懂：${broken}】`, `文件：${file}`, '里面的定时任务一条都不会按时跑，「任务」页面上也看不到。'].join('\n'),
        ask: en
          ? 'Triggered by CatBox: fix this file into a valid JSON array matching its original intent (each item { id, name, when, prompt or command, until?, off? }) so tasks resume running. Start the first line of your reply with ⚠️.'
          : '平台发来的：照原来的意思把这个文件修成一个数组（每条 { id, name, when, prompt 或 command, until?, off? }），修好就照常跑。第一行以 ⚠️ 开头回一句。',
      }).catch(() => {});
    }
    return { list: [], broken };
  }
  const tasksOf = async n => (await readTasks(n)).list;
  const tasksToWrite = async n => { const r = await readTasks(n); if (r.unread) throw new Error('这段对话的定时任务文件暂时读不了，稍后再试'); if (r.broken) throw new Error('这段对话的定时任务文件坏了，先修好再改'); return r.list; };
  const writeTasks = (n, list) => writeJson(fileOf(n.dir), list, { pretty: true, mode: 0o644 });

  // 这个项目看得到的任务：自己的和下面所有子项目的（「平台」看全部）
  async function scope(id) {
    const all = await tree.nodes();
    if (id === 'catbox') return all;
    const me = all.find(n => n.id === id);
    return me ? all.filter(n => n.id === id || n.id.startsWith(`${id}.`)) : [];
  }
  async function list(id, broken = null) {
    // 跑完了的先收进记录（试用版不按时跑，也靠这里收）；只读接口不发事件，由下一次定时 tick 补发
    await check({ emit: false });
    const st = await peekState(), out = [];
    const queuedKeys = new Set(Array.isArray(st.__nightly?.queue) ? st.__nightly.queue : []);
    for (const n of await scope(id)) {
      if (n.missing) continue;
      const read = await readTasks(n);
      if (read.broken) broken?.push({ id: n.id, name: n.name || n.id });
      for (const t of read.list) {
        const key = keyOf(n.id, t.id), s = st[key] || {}, parsed = parseWhen(t.when);
        out.push({ owner: n.id, ownerName: n.name, id: t.id, name: t.name || t.id, when: t.when, ...(t.order != null && t.order !== '' && Number.isFinite(Number(t.order)) ? { order: Number(t.order) } : {}), queued: !s.run && queuedKeys.has(key), prompt: t.prompt || '', command: t.command || '', ...(t.pack ? { pack: t.pack } : {}), until: t.until || '', off: !!t.off, ok: !!parsed, next: t.off ? 0 : inTime(t.until, s.next || nextAfter(t.when, now())), running: !!s.run, runAt: s.run?.at || 0, last: s.history?.[0] || null });
      }
    }
    return out;
  }
  async function find(owner, id, { write = false } = {}) { const n = await tree.find(owner); if (!n) throw new Error('没有这段对话'); const t = (await (write ? tasksToWrite(n) : tasksOf(n))).find(x => x.id === id); if (!t) throw new Error('没有这个定时任务'); return { n, t }; }

  // 存、删排着队来：同时存几条、开关几条（手机电脑各点一下）不互相盖掉
  let tasksQueue = Promise.resolve();
  const tasksLine = fn => (...a) => (tasksQueue = tasksQueue.catch(() => {}).then(() => fn(...a)));
  const save = tasksLine(saveNow), remove = tasksLine(removeNow);
  // 存一条（新的没有 id：照名字起一个）；时间写得不对不收
  // 刚删的：上次跑的结果和日志先挪到一边，点「撤销」原样放回；过一小时、对话没了就清掉，主服务重启后撤销只剩任务本身
  const undoDir = path.join(root, '.undo'), dropped = new Map();
  let undoSeq = 0;
  async function tidyUndo(mine = null) {
    for (const [key, d] of dropped) if (mine?.(key) || now() - d.at > 3600e3) { dropped.delete(key); await rm(d.dir, { recursive: true, force: true }); }
    if (!dropped.size) await rm(undoDir, { recursive: true, force: true }).catch(() => {});
  }
  async function saveNow(owner, task) {
    const n = await tree.find(owner);
    if (!n || n.missing) throw new Error('没有这段对话');
    const name = String(task.name || '').replace(/\s+/g, ' ').trim().slice(0, 80), when = String(task.when || '').trim();
    if (!name) throw new Error('名字是空的');
    if (!parseWhen(when)) throw new Error('时间写得不对');
    const prompt = String(task.prompt || '').trim(), command = String(task.command || '').trim();
    if (!prompt === !command) throw new Error('要么交给 Agent 做一件事，要么跑一条命令');
    const until = String(task.until || '');
    if (until && !realDay(until)) throw new Error('截止日期写得不对');
    const list = await tasksToWrite(n), had = list.find(x => x.id === task.id), from = now();
    // pack：功能包登记的（lib/cards.mjs），写着它的目录（在对话目录里的写相对路径，跟着对话走）；包没了到点就撤，不照跑
    const pack = typeof task.pack === 'string' && task.pack ? task.pack : had?.pack || '';
    // 新写的、改了时间的：时间已经过了或永远到不了就说，免得存下一条永远不跑的（只开关、改名的旧任务，和删了又撤销的不管）
    const undo = !had && Number.isInteger(task.at);
    if (!undo && (!had || had.when !== when)) {
      if (!nextAfter(when, from)) throw new Error(parseWhen(when).once ? '这个时间已经过了' : '这个时间永远到不了');
    }
    if (until && !undo && (!had || had.until !== until || had.when !== when)) {
      if (pastUntil(until, now())) throw new Error('截止日期已经过了');
      const first = nextAfter(when, from);
      if (first && !inTime(until, first)) throw new Error('截止日期之前一次都跑不到');
    }
    // 新建：编号照名字取；删了又恢复的带着原来的编号和位置（at）回来
    const asked = typeof task.id === 'string' && /^(?!\.+$)[\w.-]{1,80}$/.test(task.id) ? task.id : '';
    let id = had?.id || asked || slug(name).toLowerCase() || 'task';
    if (!had && !asked) for (let i = 2; list.some(x => x.id === id); i++) id = `${slug(name).toLowerCase() || 'task'}-${i}`;
    // 没提先后的（Agent 改时间、改内容时常常不带）照原来的，不把拖好的顺序冲掉
    // 一次性提醒改了时间的除外：重新按时间排
    const asks = task.order !== undefined ? task.order : parseWhen(when).once && had?.when !== when ? null : had?.order;
    const order = asks != null && asks !== '' && Number.isFinite(Number(asks)) ? Number(asks) : null;
    const row = { id, name, when, ...(order != null ? { order } : {}), ...(prompt ? { prompt } : { command }), ...(until ? { until } : {}), ...(task.off ? { off: true } : {}), ...(pack ? { pack } : {}) };
    const at = Number.isInteger(task.at) ? Math.max(0, Math.min(task.at, list.length)) : list.length;
    await writeTasks(n, had ? list.map(x => (x.id === id ? row : x)) : [...list.slice(0, at), row, ...list.slice(at)]);
    // 下次什么时候当场算好，不等下一圈（下一圈之前就到点的也跑得上）：时间没改的照原来的，改了时间、恢复了的从现在算；暂停或不再属于顺序队列时立即移出排队清单
    const dropQueued = !!row.off || !parseWhen(when)?.serial;
    await change(async st => {
      const key = keyOf(owner, id), s = (st[key] ||= {});
      dropMark(st, key);
      const back = !had && Number.isInteger(task.at) ? dropped.get(key) : null;
      if (back) {
        dropped.delete(key);
        Object.assign(s, back.s);
        await renameRetry(back.dir, await dirOf(key)).catch(() => {});   // 没跑过的没有日志
      }
      if (row.off || pastUntil(until, from)) { s.next = 0; s.when = ''; }
      else if (s.when !== when || !s.next) { s.when = when; s.next = nextAfter(when, from); }
      if (dropQueued && st.__nightly && Array.isArray(st.__nightly.queue)) {
        st.__nightly.queue = st.__nightly.queue.filter(k => k !== key);
        if (!st.__nightly.active && !st.__nightly.queue.length) delete st.__nightly;
      }
    });
    return { id };
  }
  // 平台当包没了自己撤的（跟用户手动删的分开）：记在状态的 __withdrawn 里（编号 → { off }），包回来了由 lib/cards.mjs 重新登记
  const dropMark = (st, key) => { if (!st.__withdrawn) return; delete st.__withdrawn[key]; if (!Object.keys(st.__withdrawn).length) delete st.__withdrawn; };
  const withdrawn = async id => {
    const st = await peekState(), mine = new Set((await scope(id)).map(n => n.id));
    return Object.entries(st.__withdrawn || {}).map(([key, x]) => ({ owner: key.slice(0, key.indexOf('/')), id: key.slice(key.indexOf('/') + 1), off: !!x?.off })).filter(x => mine.has(x.owner));
  };
  // 功能包的目录：相对的从对话目录算；早先存的绝对路径指着对话自己的 .catbox/my-packs/、对话搬走了的，按现在的目录找
  const packGone = (n, pack) => {
    if (strayNetPath(pack)) return false;
    const mine = path.isAbsolute(pack) && /[\\/]\.catbox[\\/]my-packs[\\/].+$/.exec(pack);
    return ![path.resolve(n.dir, pack), ...(mine ? [path.join(n.dir, mine[0])] : [])].some(d => existsSync(path.join(d, 'card.json')));
  };
  async function removeNow(owner, id) {
    const { n } = await find(owner, id, { write: true });
    await stop(owner, id).catch(() => {});
    await tidyUndo();
    let was = null;
    await writeTasks(n, (await tasksToWrite(n)).filter(x => x.id !== id));
    await change(async st => {
      const key = keyOf(owner, id), r = st[key]?.run;
      if (r && !r.talk && ours(r)) await stopTree(r.pid);   // 停完到删掉之间刚起来的
      if (st[key]) { const { run, next, when, ...rest } = st[key]; was = rest; }
      delete st[key];
      if (st.__nightly) {
        if (st.__nightly.active === key) st.__nightly.active = '';
        if (Array.isArray(st.__nightly.queue)) st.__nightly.queue = st.__nightly.queue.filter(k => k !== key);
        if (!st.__nightly.active && !st.__nightly.queue?.length) delete st.__nightly;
      }
    });
    const key = keyOf(owner, id), dir = await dirOf(key), aside = path.join(undoDir, `${++undoSeq}`);
    await mkdir(undoDir, { recursive: true });
    await renameRetry(dir, aside).catch(() => rm(dir, { recursive: true, force: true }));   // 没有日志，或挪不动
    dropped.set(key, { s: was || {}, dir: aside, at: now() });
  }
  // 改同一个触发点里的先后（「任务」页拖的）；when 写 once 的是一次性提醒，只管列出来的先后，到点照样各跑各的：keys 是拖完的样子（「对话/任务」）。只看得到一部分的（某一段的页、藏着的没列）只在它们占着的那几个位置里换，别的不动；
  // 正排着队的这一轮也跟着换
  const reorder = tasksLine(async (when, keys) => {
    const name = when === 'once' ? 'once' : sharedName(when), mineToo = t => (name === 'once' ? !!parseWhen(t.when)?.once : sharedName(t.when) === name);
    if (!name) throw new Error('这种定时不排队，没有先后');
    if (!Array.isArray(keys) || new Set(keys).size !== keys.length) throw new Error('顺序写得不对');
    const files = new Map(), all = [];
    for (const n of await tree.nodes()) {
      if (n.missing) continue;
      const r = await readTasks(n);
      if (r.broken || r.unread) continue;
      files.set(n.id, { n, list: r.list });
      for (const t of r.list) if (mineToo(t)) all.push({ key: keyOf(n.id, t.id), when: t.when, order: t.order });
    }
    all.splice(0, Infinity, ...(name === 'once' ? onceOrder(all) : [...all].sort(byOrder)));
    const by = new Map(all.map(x => [x.key, x])), want = keys.filter(k => by.has(k)), mine = new Set(want);
    if (want.length !== keys.length) throw new Error('列表变了，刷新后再排');
    let i = 0;
    const next = all.map(x => (mine.has(x.key) ? by.get(want[i++]) : x));
    // 都落在 100 以内：以后新加的、没写先后的排在最后
    const step = Math.max(0.01, Math.min(10, Math.floor(9900 / (next.length + 1)) / 100)), rank = new Map(next.map((x, k) => [x.key, Math.round((k + 1) * step * 100) / 100]));
    for (const { n, list } of files.values()) {
      let moved = false;
      const out = list.map(t => { const to = rank.get(keyOf(n.id, t.id)); if (to === undefined || t.order === to) return t; moved = true; return { ...t, order: to }; });
      if (moved) await writeTasks(n, out);
    }
    await change(st => {
      const q = st.__nightly?.queue;
      if (!Array.isArray(q)) return;
      const sorted = q.filter(k => rank.has(k)).sort((a, b) => rank.get(a) - rank.get(b));
      let j = 0;
      st.__nightly.queue = q.map(k => (rank.has(k) ? sorted[j++] : k));
    });
  });
  const toggle = tasksLine(async (owner, id, off) => {
    const { t } = await find(owner, id, { write: true });
    return saveNow(owner, { ...t, name: t.name || t.id, off: !!off });
  });

  // 发进对话的那一条：第一行带任务名和时刻（认得出是哪一次），再写规矩
  // 开头的样子对话页、「开发 › 进行中」要认（lib/agent/chat.js 的 SCHEDULED、tabs/dev/dev.js 的 askLine）
  const said = (t, at, en = false) => { const d = new Date(at), p = x => String(x).padStart(2, '0'); return en ? `[Scheduled task "${t.name || t.id}" ${d.getMonth() + 1}/${d.getDate()} ${p(d.getHours())}:${p(d.getMinutes())}]` : `【定时任务「${t.name || t.id}」${d.getMonth() + 1}月${d.getDate()}日 ${p(d.getHours())}:${p(d.getMinutes())}】`; };
  // 按时跑的没人在旁边，不能问；用户手动点「运行」的人就在旁边看着，照平常对话做
  const message = (t, at, timer = true, en = false) => (en ? [timer
    ? `${said(t, at, en)} Sent by CatBox on schedule; nobody is waiting here: do not ask questions or wait for confirmation, just do the following.`
    : `${said(t, at, en)} The user clicked Run now. Do the following.`,
  'When done, make the first line of your last reply a one-sentence conclusion; if the user needs to know or decide something, start that line with ⚠️ (CatBox will notify them), otherwise just write it plainly.', '', t.prompt] : [timer
    ? `${said(t, at)}平台按时发来的，没有人在旁边等着：不要问问题、不要等人确认，照下面做完。`
    : `${said(t, at)}用户手动点了运行，照下面做。`,
  '做完时最后一条回答的第一行写一句话的结论；需要用户知道或决定的，这一行以 ⚠️ 开头（平台会发通知），没事就平平常常写一行。', '', t.prompt]).join('\n');
  // 按时跑的出错了：经 alerts 报给这段对话（记进「待办」，左栏亮黄点；开了出错自动排查的才发给 Agent），不成就报给猫窝；系统通知也发一份。
  // 手动点的不发：结果当场就看得到，也免得 Agent 修完重跑又错、来回发
  async function report(n, t, summary, logFile = '') {
    const en = await isEn();
    const name = t?.name || t?.id;
    const text = en
      ? [
          `⚠️ [Scheduled task "${name}" failed]${summary ? ` ${summary}` : ''}`,
          ...(logFile ? [`Log: ${logFile}`] : []),
          ...(t?.command ? [`Command (in ${n?.dir}): ${t.command}`] : []),
        ].join('\n')
      : [`⚠️【定时任务「${name}」按时跑出错了】${summary}`, ...(logFile ? [`日志：${logFile}`] : []), ...(t?.command ? [`命令（在 ${n?.dir} 里跑）：${t.command}`] : [])].join('\n');
    const ask = en
      ? 'Triggered by CatBox with nobody watching: check the log to find the root cause; if it can be fixed directly (e.g. wrong path or config), fix it and manually re-run this scheduled task to verify; otherwise clearly state what the user needs to do. Start the first line of your reply with ⚠️ and a one-line conclusion.'
      : '平台发来的，没有人在旁边等着：看日志查清原因；能直接修好的（比如路径、配置写错）修好再手动跑一次这条定时任务确认；修不了的写清楚要用户做什么。回答第一行写一句话结论，以 ⚠️ 开头。';
    return alerts.report({ key: `schedule:${n?.uid || n?.id}:${t?.id}`, to: n?.id, toName: n?.name, title: `${n?.name || '?'} · ${name || '?'}`, text, ask });
  }
  const record = async (key, entry) => change(st => { const s = (st[key] ||= {}); delete s.run; (s.history ||= []).unshift(entry); s.history.length = Math.min(s.history.length, KEEP_HISTORY); });

  // 开跑。交给对话的：打开那段对话，把这一条发进去；命令：一组单独的进程，输出进日志，退出码写进文件
  // timer：到点自动跑的（出错了要报进对话）；手动点的不带
  async function start(owner, id, { timer = false } = {}) {
    let { n, t } = await find(owner, id);
    const key = keyOf(owner, id), at = now(), en = await isEn();
    await wake(n.id).catch(() => {});
    // 叫醒服务要一会儿，这当中任务可能删了、停了、改了：占坑时重读，照现在的做；没了的不跑
    const fresh = async () => { const cur = (await tasksOf(n)).find(x => x.id === id); if (!cur || (timer && (cur.off || pastUntil(cur.until, now())))) return false; t = cur; return true; };
    if (t.prompt) {
      // 先在队列里原子占坑 s.run，避免两次并发触发同时通过检查、把同一条定时提示发两遍
      const claimed = await change(async st => {
        if (!await fresh() || !t.prompt) return null;
        if (st[key]?.run) return false;
        (st[key] ||= {}).run = { talk: true, at, mark: said(t, at, en), ...(timer ? { timer: true } : {}) };
        return true;
      }, { emit: false });
      if (claimed === null) return { stopped: true };
      if (!claimed) return { running: true };
      const fail = async why => {
        const wrote = await change(st => {
          if (st[key]?.run?.at !== at || st[key]?.run?.stopped) return false;
          const s = (st[key] ||= {});
          delete s.run;
          (s.history ||= []).unshift({ at, end: now(), ok: false, summary: why, talk: true });
          s.history.length = Math.min(s.history.length, KEEP_HISTORY);
          return true;
        });
        if (!wrote) return { stopped: true };
        if (timer) await report(n, t, why);
        return { failed: why };
      };
      const r = chat ? await chat.ensure(n.id).catch(e => ({ ok: false, error: e.message })) : { ok: false, error: '对话服务没起来' };
      if (!r.ok || r.kind !== 'chat') return fail(r.busy ? '这段对话正开在 Claude 应用里，没发进去' : `对话打不开：${r.error || r.kind || r.status || ''}`.replace(/：$/, ''));
      const stillActive = await change(st => st[key]?.run?.at === at && !st[key]?.run?.stopped, { emit: false });
      if (!stillActive) return { stopped: true };
      const sent = await chat.term('agent/send', { method: 'POST', id: n.id, body: { text: message(t, at, timer, en) } }).catch(() => null);
      if (!sent?.ok) return fail('没能发进对话');
      await change(st => { if (st[key]?.run?.at === at) st[key].run.sent = true; }, { emit: false });
      onChange?.();
      return { started: true };
    }
    const dir = await dirOf(key);
    await mkdir(dir, { recursive: true });
    const name = stamp(at), log = path.join(dir, `${name}.log`), code = path.join(dir, `${name}.code`);
    return change(async st => {
      if (!await fresh() || !t.command) return { stopped: true };
      const s = (st[key] ||= {});
      if (s.run && (s.run.talk || ours(s.run))) return { running: true };
      await writeFile(log, '');
      // 同一秒里又跑一次：上一次留下的退出码不能算这一次的
      await rm(code, { force: true });
      const fd = openLog(log);
      let child;
      try {
        child = spawnCommand(shell[0], withExitCode(shell, t.command), { cwd: n.dir, detached: true, stdio: ['ignore', fd, fd], env: { ...withNode(withPath(process.env), path.join(home, 'run', 'bin')), CATBOX_CODE: code, CATBOX_TASK: key } });
      } finally {
        try { closeSync(fd); } catch { /* ignore */ }
      }
      child.on('error', () => {});
      child.unref();
      s.run = { pid: child.pid, at, born: Date.now(), log: name, ...(timer ? { timer: true } : {}) };
      return { started: true };
    });
  }
  // 发进对话的那一次做完没有：对话里这一条后面，Agent 停下来了（不在干、不在等你）就算做完，最后一条回答的第一行当结论
  const goneAt = new Map();   // 键 → { run: 哪一轮（r.at）, at: 头一回找不到的时间 }
  async function talkDone(key, r, en = false) {
    // 还没发进去（对话正在打开）：不算做完；十分钟还没发进去的当没成（主服务中途停过）
    if (!r.sent) return now() - r.at > 600e3 ? { ok: false, summary: en ? 'Failed to send to chat' : '没能发进对话' } : null;
    const owner = key.split('/')[0];
    const res = await chat.term('agent/snapshot', { id: owner }).catch(() => null);
    // 对话已经收掉了（没人看、闲了很久）：结果在对话记录里
    // 刚没了的先等一会儿：对话服务重启后会重新打开、接着做
    if (res?.status === 404) { if (goneAt.get(key)?.run !== r.at) goneAt.set(key, { run: r.at, at: now() }); if (now() - goneAt.get(key).at < 180e3) return null; goneAt.delete(key); return { ok: true, summary: en ? 'Done; see chat for details' : '做完了，结果在对话里' }; }
    goneAt.delete(key);
    const j = res?.ok ? await res.json().catch(() => null) : null;
    if (!j) return null;
    const got = turnReply(j.items, r.mark), answer = got.reply;
    const end = got.end > r.at ? { end: Math.min(now(), got.end) } : {};   // 那一轮真正做完的时刻，不是这里看见的时候
    const said = { ok: true, ...end, summary: firstLine(answer) || (en ? 'Done; see chat for details' : '做完了，结果在对话里') };
    if (got.ended && got.broke) { const why = got.broke === 'stop' ? '' : firstLine(got.note); return { ok: false, ...end, summary: got.broke === 'stop' ? (en ? 'Stopped before it finished' : '被停下了，没做完') : en ? (why ? `Failed: ${why}` : 'Failed') : `出错了：${why}`.replace(/：$/, '') }; }
    if (got.ended && answer) return said;   // 这一轮完了，后面的话不是答这一条的
    const sRes = await chat.term('sessions').catch(() => null);
    const sJson = sRes?.ok ? await sRes.json().catch(() => null) : null;
    if (!sJson || !Array.isArray(sJson.sessions)) return null;
    const phase = sJson.sessions.find(x => x.id === owner)?.phase;
    if (phase === 'run' || phase === 'ask' || (!answer && now() - r.at < 60e3 && phase !== 'gone' && phase !== 'error')) return null;
    // 对话没在开着、这一句也没做完：Agent 没起来。那句还留在对话里，下次打开接着做
    if (!answer && !got.ended && (!phase || phase === 'gone')) return { ok: false, summary: en ? 'The agent did not start; the message stays in the chat and runs next time it is opened' : 'Agent 没起来，这句留在对话里，下次打开时接着做' };
    if (phase === 'error' && !answer) {
      const errLine = firstLine(got.note);
      return { ok: false, summary: en ? (errLine ? `Failed: ${errLine}` : 'Failed') : `出错了：${errLine}`.replace(/：$/, '') };
    }
    return said;
  }
  async function stop(owner, id) {
    const st0 = await peekState(), r0 = st0[keyOf(owner, id)]?.run;
    if (r0?.talk) { await chat?.term('agent/stop', { method: 'POST', id: owner, body: {} }).catch(() => {}); await change(st => { const r = st[keyOf(owner, id)]?.run; if (r) r.stopped = true; }); }
    await change(async st => { const r = st[keyOf(owner, id)]?.run; if (r && ours(r)) { await stopTree(r.pid); r.stopped = true; } });
    await check();
  }

  // 顺序队列（共用触发点的都排这一条，盘上的键叫 __nightly）：全平台同一时间只跑其中一个，跑完/失败/超时立刻推进下一个，不撞车也不卡死
  let pumping = false;
  async function pumpQueue({ emit = true } = {}) {
    if (pumping) return;
    pumping = true;
    try {
      while (true) {
        let picked = null;
        await change(st => {
          const nq = st.__nightly;
          if (!nq) return;
          if (nq.active && st[nq.active]?.run) return;
          const q = Array.isArray(nq.queue) ? nq.queue : [];
          // 取出来了还没跑起来主服务就停了（没在跑、取出以后也没有记录）：放回队首
          if (nq.active && nq.at && st[nq.active] && !((st[nq.active].history || [])[0]?.at >= nq.at) && !q.includes(nq.active)) q.unshift(nq.active);
          nq.active = ''; nq.queue = q;
          // 电脑关了太久，排着的已经过时：不补跑，等下一次
          if (nq.at && now() - nq.at > LATE) q.length = 0;
          while (q.length) {
            const key = q.shift();
            if (st[key]?.run) continue;
            nq.active = key; nq.at = now();
            picked = key;
            break;
          }
          if (!nq.active && !q.length) delete st.__nightly;
        }, { emit: false });
        if (!picked) break;
        const slash = picked.indexOf('/'), owner = picked.slice(0, slash), id = picked.slice(slash + 1);
        let skip = false;
        try {
          const { t } = await find(owner, id);
          if (t.off || pastUntil(t.until, now()) || !parseWhen(t.when)?.serial) skip = true;
        } catch { skip = true; }
        if (skip) {
          await change(st => { if (st.__nightly?.active === picked) st.__nightly.active = ''; if (st.__nightly && !st.__nightly.active && !st.__nightly.queue?.length) delete st.__nightly; }, { emit: false });
          continue;
        }
        let okStarted = false;
        try {
          const res = await start(owner, id, { timer: true });
          okStarted = !!(res?.started || res?.running);
        } catch (e) {
          console.error(`顺序队列任务 ${owner}/${id} 起不来：${e.message}`);
          const n = await tree.find(owner).catch(() => null), t = n && (await tasksOf(n)).find(x => x.id === id);
          if (n && t) {
            await record(picked, { at: now(), end: now(), ok: false, summary: '起不来' }).catch(() => {});
            await report(n, t, '起不来（原因在平台日志里）').catch(() => {});
          }
        }
        if (okStarted) { if (emit) onChange?.(); break; }
        await change(st => { if (st.__nightly?.active === picked) st.__nightly.active = ''; if (st.__nightly && !st.__nightly.active && !st.__nightly.queue?.length) delete st.__nightly; }, { emit: false });
      }
    } finally {
      pumping = false;
    }
  }

  // 正在跑的跑完了没有：跑完的记一笔，要提醒的发通知；太久的收掉
  let unsaid = false;
  async function check({ pump = true, emit = true } = {}) {
    const done = [], en = await isEn();
    await change(async st => {
      for (const [key, s] of Object.entries(st)) {
        if (key.startsWith('__')) continue;
        const r = s.run;
        if (!r) continue;
        if (r.talk) {
          // 对话里的这一轮不替用户收掉：太久了只是不再等它
          const got = r.stopped ? { ok: false, summary: en ? 'Stopped manually' : '手动停了' } : now() - r.at > LONGEST ? { ok: true, summary: en ? 'Still running after 90 minutes; stopped waiting, see chat' : '过了 90 分钟还在做，不再等了，结果看对话' } : chat ? await talkDone(key, r, en) : null;
          if (!got) continue;
          (s.history ||= []).unshift({ at: r.at, end: now(), ...got, talk: true });
          s.history.length = Math.min(s.history.length, KEEP_HISTORY);
          delete s.run;
          done.push({ key, summary: got.summary, alert: got.ok && /^⚠️/.test(got.summary), failed: !!r.timer && !got.ok && !r.stopped });
          continue;
        }
        const dir = await dirOf(key), codeText = await readFile(path.join(dir, `${r.log}.code`), 'utf8').catch(() => null);
        // 退出码还没写全（刚建文件、磁盘满写不进去）当没写
        const written = /^-?\d+$/.test((codeText || '').trim());
        if (!written && ours(r)) {
          if (now() - r.at > LONGEST) { await stopTree(r.pid); r.stopped = true; r.late = true; }
          else if (((await stat(path.join(dir, `${r.log}.log`)).catch(() => null))?.size || 0) > logMax) { await stopTree(r.pid); r.stopped = true; r.huge = true; }
          continue;
        }
        const out = await logEnds(path.join(dir, `${r.log}.log`));
        const exit = written ? Number(codeText.trim()) : -1;
        // 用时照退出码落地的那一刻算，不是这里看见的时候（隔几十秒才看一次）
        const end = Math.min(now(), Math.max(r.at, written ? (await stat(path.join(dir, `${r.log}.code`)).catch(() => null))?.mtimeMs || now() : now()));
        const fail = exit === 0 ? '' : failLine(out.tail, en);
        const cut = !written && !r.stopped;   // 进程没了、退出码也没留下：猫窝重启、退出或电脑关机时一起收掉的
        const summary = r.late
          ? (en ? 'Timed out and stopped' : '跑了太久，收掉了')
          : r.huge
            ? (en ? `Output too large (over ${Math.round(logMax / 1024 ** 2)} MB), stopped` : `输出太多（超过 ${Math.round(logMax / 1024 ** 2)} MB），收掉了`)
            : r.stopped
              ? (en ? 'Stopped manually' : '手动停了')
              : exit === 0
                ? firstLine(out.head)
                : cut && !fail
                ? (en ? 'Interrupted before it finished (CatBox restarted or quit); it runs again at the next scheduled time' : '没跑完就被打断了（猫窝重启或退出），下次到点会再跑')
                : en ? (fail ? `Failed: ${fail}` : 'Failed') : `出错了：${fail}`.replace(/：$/, '');
        (s.history ||= []).unshift({ at: r.at, end: Math.round(end), ok: exit === 0 && !r.stopped, summary, log: r.log, ...(cut ? { cut: true } : {}) });
        s.history.length = Math.min(s.history.length, KEEP_HISTORY);
        delete s.run;
        done.push({ key, summary, alert: exit === 0 && /^⚠️/.test(summary), log: r.timer ? path.join(dir, `${r.log}.log`) : '', failed: r.timer && (r.late || r.huge || (!r.stopped && exit !== 0)) ? path.join(dir, `${r.log}.log`) : '' });
        // 旧的记录只留最近几份
        const files = (await readdir(dir).catch(() => [])).filter(f => f.endsWith('.log')).sort().reverse();
        for (const f of files.slice(KEEP_LOGS)) for (const ext of ['.log', '.code', '.prompt']) await rm(path.join(dir, f.replace(/\.log$/, ext)), { force: true });
      }
    }, { emit: false });
    // 真有跑完的才说「变了」：只读接口顺手收记录时不发，先欠着，由下一次定时 tick 或写操作补发
    if (done.length) unsaid = true;
    if (emit && unsaid) { unsaid = false; onChange?.(); }
    for (const d of done.filter(x => x.failed)) {
      const [owner, id] = d.key.split('/'), n = await tree.find(owner).catch(() => null), t = n && (await tasksOf(n)).find(x => x.id === id);
      await report(n || { id: owner, name: owner }, t || { id }, d.summary, d.failed === true ? '' : d.failed).catch(e => console.error(`定时任务出错没报出去：${e.message}`));
    }
    for (const d of done.filter(x => x.alert)) {
      const [owner, id] = d.key.split('/'), n = await tree.find(owner).catch(() => null), t = n && (await tasksOf(n)).find(x => x.id === id);
      const said = d.summary.replace(/^⚠️\s*/, '');
      notify(`${n?.name || owner} · ${t?.name || id}`, said);
      // 命令的结果不在对话里：按时跑的写一行进去、亮黄点，不叫 Agent。手动点的当场看得到；交给对话的本来就在对话里
      if (n && d.log) {
        const noticeText = en
          ? `⚠️ [Scheduled task "${t?.name || id}"] ${said}\nLog: ${d.log}`
          : `⚠️【定时任务「${t?.name || id}」】${said}\n日志：${d.log}`;
        await notices?.post(n.id, noticeText).catch(e => console.error(`定时任务的提醒没写进对话：${e.message}`));
      }
    }
    if (pump && done.length) await pumpQueue({ emit });
    return done;
  }

  // 有对话里的那一轮做完了（server.mjs 看到对话忙闲变了就叫）：当场记上、发事件，开着的「任务」页马上变，不等下一圈 tick。没有在等的不碰记录
  async function settle() {
    const st = await peekState();
    if (unsaid || Object.entries(st).some(([k, s]) => !k.startsWith('__') && s?.run?.talk)) await check();
  }

  // 到点的开跑：每个任务记着下次的时刻；改了时间的重算；错过太久（电脑关着）的不补
  // seen：上一圈各对话定时任务的样子；Agent 或用户直接改了 schedules.json（不经接口）时，下一圈发现不一样就发事件，开着的页跟着更新
  let seen = null;
  async function tick() {
    if (dropped.size) await tasksLine(() => tidyUndo())().catch(() => {});
    await check({ pump: false });
    for (const n of await tree.nodes()) if (!n.missing) for (const t of await tasksOf(n)) if (t.pack && packGone(n, t.pack)) {
      console.log(`功能包不在了，撤掉它的定时：${n.id}/${t.id}`);
      try { await remove(n.id, t.id); await change(st => { (st.__withdrawn ||= {})[keyOf(n.id, t.id)] = { off: !!t.off }; }); } catch (e) { console.error(`没撤掉：${e?.message || e}`); }
    }
    const due = [], serialDue = [], now_ = [];
    const lineup = new Map();   // 排队的任务现在的周期和先后
    for (const n of await tree.nodes()) {
      if (n.missing) continue;
      await change(async st => {
        // 排到了再读文件：不拿存之前的旧样子盖掉刚算好的下次时间
        const tasks = await tasksOf(n);
        if (tasks.length) now_.push([n.id, tasks]);
        for (const t of tasks) {
          const key = keyOf(n.id, t.id), s = (st[key] ||= {}), c = parseWhen(t.when);
          if (!c || t.off || pastUntil(t.until, now())) { s.next = 0; s.when = ''; continue; }
          if (s.when !== t.when || !s.next) {
            // 头一回见到（直接写进文件的）就已经过点的一次性任务当作刚到点；暂停过、跑过的不算
            const missed = c.once && s.when !== t.when && s.when !== '' && c.once <= now();
            s.when = t.when; s.next = missed ? c.once : nextAfter(c, now());
            if (!missed) continue;
          }
          if (c.serial) lineup.set(key, { key, order: t.order, rank: PERIODS.indexOf(sharedName(t.when)) });
          // 共用触发点的钟点变了（平台换了新版）：记着的下次还是老钟点，照新的重算
          if (c.serial && s.next > now()) s.next = nextAfter(c, now());
          if (now() < s.next) continue;
          // 一次性的提醒错过太久不补跑：留一条记录，看得出是错过了，不是跑过了
          if (c.once && now() - s.next > LATE && !s.run) s.history = [{ at: s.next, ok: false, summary: '错过了：到点时电脑没开着，过了 12 小时不再补' }, ...(s.history || [])].slice(0, KEEP_HISTORY);
          // 一天好几次的：最早错过的那次太久了，近处还有错过的照样补一次
          let missed = s.next;
          if (!c.once && now() - missed > LATE) { const near = nextAfter(c, now() - LATE); if (near && near <= now()) missed = near; }
          if (now() - missed <= LATE && !s.run) {
            if (c.serial) serialDue.push({ owner: n.id, id: t.id, key });
            else due.push([n.id, t.id]);
          }
          s.next = nextAfter(c, now());
        }
      }, { emit: false });
    }
    if (serialDue.length) {
      await change(st => {
        const nq = (st.__nightly ||= { active: '', queue: [] });
        if (!Array.isArray(nq.queue)) nq.queue = [];
        if (!nq.active) nq.at = now();
        for (const item of serialDue) {
          if (nq.active === item.key || nq.queue.includes(item.key)) continue;
          nq.queue.push(item.key);
        }
        // 还没轮到的连同前面剩下的一起排：周期长的先，同一种照 order；已经不在了的放最后，轮到时会跳过
        const last = { rank: PERIODS.length }, of = k => lineup.get(k) || { key: k, ...last };
        nq.queue.sort((a, b) => of(a).rank - of(b).rank || byOrder(of(a), of(b)));
      });
    }
    const sig = JSON.stringify(now_);
    if (seen !== null && sig !== seen) onChange?.();
    seen = sig;
    for (const [owner, id] of due) await start(owner, id, { timer: true }).catch(async e => {
      console.error(`定时任务 ${owner}/${id} 起不来：${e.message}`);
      const n = await tree.find(owner).catch(() => null), t = n && (await tasksOf(n)).find(x => x.id === id);
      if (!n || !t) return;
      await record(keyOf(owner, id), { at: now(), end: now(), ok: false, summary: '起不来' }).catch(() => {});
      await report(n, t, '起不来（原因在平台日志里）').catch(() => {});
    });
    await pumpQueue();
    return [...due, ...serialDue.map(x => [x.owner, x.id])];
  }

  // 一次的记录：输出和交给 Agent 的提示
  async function log(owner, id, run) {
    const key = keyOf(owner, id), st = await peekState(), s = st[key] || {};
    const name = /^\d{8}-\d{6}$/.test(String(run || '')) ? run : s.run?.log || s.history?.[0]?.log;
    if (!name) return { text: '', runs: s.history || [] };
    const file = path.join(await dirOf(key), `${name}.log`);
    const text = (await logEnds(file)).tail.slice(-60000);
    return { run: name, text, running: s.run?.log === name, runs: s.history || [] };
  }

  // 每条定时最近几次：什么时候跑的、用了多久、成没成（「任务」页的气泡用）
  async function past(id) {
    await check({ emit: false });
    const st = await peekState(), out = {};
    for (const n of await scope(id)) for (const t of n.missing ? [] : await tasksOf(n)) out[`${n.id}/${t.id}`] = (st[keyOf(n.id, t.id)]?.history || []).map(h => ({ at: h.at, end: h.end || 0, ok: !!h.ok, summary: h.summary || '' }));
    return out;
  }

  async function handle({ req, url, send, body, remote = false }) {
    const p = url.pathname;
    if (!p.startsWith('/api/schedules')) return false;
    const q = k => url.searchParams.get(k) || '';
    try {
      if (req.method === 'GET' && p === '/api/schedules') { const broken = [], tasks = await list(q('id'), broken); send(200, { tasks, broken, withdrawn: await withdrawn(q('id')) }); return true; }
      if (req.method === 'GET' && p === '/api/schedules/runs') { send(200, { runs: await past(q('id')) }); return true; }
      if (req.method === 'GET' && p === '/api/schedules/log') { send(200, await log(q('owner'), q('id'), q('run'))); return true; }
      if (req.method !== 'POST') return false;
      const j = await body(), owner = String(j.owner || ''), id = String(j.id || '');
      if (p === '/api/schedules/save') {
        send(200, await save(owner, j.task || {}));
      }
      else if (p === '/api/schedules/remove') { await remove(owner, id); send(200, {}); }
      else if (p === '/api/schedules/run') send(200, await start(owner, id));
      else if (p === '/api/schedules/stop') { await stop(owner, id); send(200, {}); }
      else if (p === '/api/schedules/order') { await reorder(String(j.when || ''), j.keys); send(200, {}); }
      else if (p === '/api/schedules/toggle') send(200, await toggle(owner, id, j.off));
      else return false;
    } catch (e) { send(400, { error: String(e.message || e).slice(0, 200) }); }
    return true;
  }
  // 这几段对话里有没有命令正在跑（日志和退出码的位置跟着编号走，跑着的时候不能换）
  const running = async ids => { const st = await peekState(); return Object.entries(st).some(([key, s]) => !key.startsWith('__') && ids.includes(key.split('/')[0]) && s?.run && (s.run.talk || ours(s.run))); };
  const queueKeys = (st, fn) => {
    const nq = st.__nightly;
    if (!nq) return;
    nq.active = fn(nq.active || '');
    nq.queue = (Array.isArray(nq.queue) ? nq.queue : []).map(fn).filter(Boolean);
    if (!nq.active && !nq.queue.length) delete st.__nightly;
  };
  // 对话换了编号：上次结果、顺序队列、日志目录跟着走
  const remap = map => change(async st => {
    const to = key => { const i = key.indexOf('/'), owner = key.slice(0, i); return map[owner] ? `${map[owner]}${key.slice(i)}` : key; };
    const moved = Object.keys(st).filter(k => !k.startsWith('__') && to(k) !== k).map(k => [k, to(k), st[k]]);
    for (const [k] of moved) delete st[k];
    for (const [, k, s] of moved) st[k] = s;
    queueKeys(st, to);
    if (st.__withdrawn) st.__withdrawn = carry(Object.fromEntries(Object.entries(st.__withdrawn).map(([k, x]) => [to(k), x])), st.__withdrawn);
    // 日志目录按 uid 放，不用挪；只有没有 uid 的（猫窝自己、只读目录）还按编号放着
    for (const [k, next] of moved) {
      const from = folderOf(k), dest = await dirOf(next);
      if (from === dest || !existsSync(from)) continue;
      await mkdir(path.dirname(dest), { recursive: true });
      await renameRetry(from, dest).catch(e => { if (e.code !== 'ENOENT') console.error(`定时任务日志没挪过去（${k}）：${e.message}`); });
    }
  });
  // 彻底删掉的对话：正在跑的定时命令先收掉，上次结果和日志一起清
  const forget = (ids, uidList = []) => change(async st => {
    const gone = key => ids.includes(key.split('/')[0]);
    for (const k of Object.keys(st)) {
      if (k.startsWith('__') || !gone(k)) continue;
      const r = st[k]?.run;
      if (r && !r.talk && ours(r)) await stopTree(r.pid);
      delete st[k];
    }
    queueKeys(st, k => (gone(k) ? '' : k));
    for (const k of Object.keys(st.__withdrawn || {})) if (gone(k)) dropMark(st, k);
    await tidyUndo(gone);
    for (const id of [...ids, ...uidList]) if (id) await rm(path.dirname(folderOf(keyOf(id, 'x'))), { recursive: true, force: true });
  });
  return { list, save, remove, toggle, reorder, start, stop, check, settle, tick, log, handle, running, remap, forget };
}
