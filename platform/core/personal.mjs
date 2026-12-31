// 平台自己的个人数据（不可再生、随快照备份）放对话目录的 .catbox/ 里：最上面一层的对话清单 roots.json、归档的对话 archived/、
// 已经没了的对话的聊天档案 history/，和用户自己选的设置（SETTINGS）。runtime/ 只放这台机器自己的（钥匙、会话编号、日志、缓存），不备份。
// 老位置和老名字（runtime/ 里的、以前叫 trash/ 和 archive/ 的）起来时搬一次：目标没有就整个挪；目录按下一层逐个并过去，已有的不动；
// 归档的 index.json 按条目合并。
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, readdir, readFile, rm, rmdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { renameRetry } from '../lib/agent/jsonfile.mjs';
import { withFileLock } from '../lib/portable.mjs';

export const ARCHIVED = 'archived', HISTORY = 'history';
// [现在的名字, 以前的名字]
export const PERSONAL = [['roots.json', 'roots.json'], [ARCHIVED, 'trash'], [HISTORY, 'archive']];
// 用户自己选的设置：皮肤和界面语言、Agent 设置（自己加的 Agent、改过的命令、模型勾选、生图、上下文窗口、额度用完时、每步先问、出错自动排查）、置顶。
// 里面不许有钥匙、登录态、会话编号和设备配对：那些只放 runtime/
export const THEME = 'theme.json', AGENTS = 'agents.json', PINS = 'pins.json';
export const SETTINGS = [THEME, AGENTS, PINS];
// 每段对话各自选的 Agent、模型强度、生图用哪家：{ 编号: { agent, tunes, image } }（core/chats.mjs 从 runtime/chats.json 拆出来，无痕对话的记在运行目录）
export const CHAT_MODELS = 'chat-models.json';
// 设置文件现在在哪：个人数据目录里有就用它；服务还没起过、没搬的在运行目录里。读别的那一套（试用版抄正式版的）时用
export const settingFile = (home, data, name) => [data, home].filter(Boolean).map(d => path.join(d, name)).find(f => existsSync(f)) || path.join(data || home, name);
// 个人数据目录可能跟运行目录是同一个（自包含发行版），里面还有钥匙和登录态：进快照的只有这几样
export const BACKED_UP = [...PERSONAL.map(([name]) => name), 'backup.json', 'backup-stats.json', 'start.json', 'agent-config', CHAT_MODELS, ...SETTINGS];

// 搬过设置以后在运行目录留的记号：退回旧版用过一阵、又升回来的，运行目录里会再冒出一份旧版写的，靠它跟「装机时写的、又从备份恢复」分开
export const MOVED = 'settings-moved.json';
const isObj = v => !!v && typeof v === 'object' && !Array.isArray(v);
// 旧版那阵子改的（late）并进原来的（base）：旧版看不到原来那份、从空的写起，没写的几项、空清单不算用户改的
export function mergeSetting(name, base, late) {
  if (!isObj(base) || !isObj(late)) return null;
  // 只有语言没有皮肤的，是旧版第一次打开时照浏览器自己定的
  if (name === THEME) return late.mode ? { ...base, ...late } : base;
  if (name === PINS) { const ids = v => (Array.isArray(v.ids) ? v.ids : []); return { ...base, ids: [...new Set([...ids(base), ...ids(late)])] }; }
  const out = { ...base, ...late };
  for (const k of Object.keys(late)) if (isObj(base[k]) && isObj(late[k])) out[k] = { ...base[k], ...late[k] };
  if (Array.isArray(base.custom)) { const own = Array.isArray(late.custom) ? late.custom : [], ids = new Set(own.map(a => a?.id)); out.custom = [...base.custom.filter(a => !ids.has(a?.id)), ...own]; }
  return out;
}

const readList = async f => { try { const j = JSON.parse(await readFile(f, 'utf8')); return Array.isArray(j) ? j : null; } catch { return null; } };

export async function movePersonal(home, data, log = line => console.error(line)) {
  if (!data) return [];
  const moved = [];
  await mkdir(data, { recursive: true });
  // 设置：先拷一份、核对一字不差再删旧的；个人数据目录里已经有的（从备份恢复的）用它，旧份留着不动；
  // 以前搬过、旧份又冒出来的（退回旧版用过）：旧版那阵子改的并进来
  const markFile = home && path.join(home, MOVED);
  const marked = async () => { try { const j = JSON.parse(await readFile(markFile, 'utf8')); return Array.isArray(j?.names) ? j.names : []; } catch { return []; } };
  // 读一遍再写一遍，几份一起起来时排着队记，不互相盖掉；等得比「拿着锁的没了」久一点，上次断电留下的锁不会让这次搬不成
  const mark = name => withFileLock(markFile, async () => {
    const names = await marked();
    if (names.includes(name)) return;
    const half = `${markFile}.${process.pid}.${randomBytes(4).toString('hex')}`;
    try { await writeFile(half, JSON.stringify({ names: [...names, name] })); await renameRetry(half, markFile); } catch (e) { await rm(half, { force: true }).catch(() => {}); throw e; }
  }, { waitMs: 15000 });
  for (const name of home && path.resolve(home) !== path.resolve(data) ? SETTINGS : []) {
    const from = path.join(home, name), to = path.join(data, name), tmp = `${to}.${process.pid}.${randomBytes(4).toString('hex')}.moving`;
    if (!existsSync(from)) continue;
    if (existsSync(to) && (await marked()).includes(name)) {
      try {
        const next = mergeSetting(name, JSON.parse(await readFile(to, 'utf8')), JSON.parse(await readFile(from, 'utf8')));
        if (!next) throw new SyntaxError('invalid shape');
        await writeFile(tmp, JSON.stringify(next), { mode: 0o600 });
        await renameRetry(tmp, to);
        await rm(from, { force: true });
        moved.push(name);
      } catch (e) { await rm(tmp, { force: true }).catch(() => {}); if (existsSync(from)) log(`${name} 旧版改过的没并进来，旧份还在 ${from}：${e.message}`); }
      continue;
    }
    if (existsSync(to)) { log(`${name} 两边都有，用 ${to}，旧份没动：${from}`); continue; }
    try {
      await copyFile(from, tmp);
      if (!(await readFile(tmp)).equals(await readFile(from))) throw new Error('拷出来的和原来的不一样');
      // 先记下再换上：两份一起起来时，后到的看见新份就一定看得见记号，照「并进来」走，不把旧份留下
      await mark(name);
      await renameRetry(tmp, to);
      await rm(from, { force: true });
      moved.push(name);
    } catch (e) { await rm(tmp, { force: true }).catch(() => {}); if (existsSync(from)) log(`${name} 没搬成，旧份还在 ${from}：${e.message}`); }
  }
  for (const [name, old] of PERSONAL) {
    const to = path.join(data, name);
    const sources = [...new Set([home && path.join(home, old), home && path.join(home, name), path.join(data, old)].filter(Boolean).map(p => path.resolve(p)))].filter(p => p !== path.resolve(to));
    for (const from of sources) {
      if (!existsSync(from)) continue;
      const label = path.basename(from);
      if (!existsSync(to)) { await renameRetry(from, to); moved.push(label); continue; }
      if (name.endsWith('.json')) { log(`${name} 两边都有，留着旧份没动：${from}`); continue; }
      for (const child of await readdir(from).catch(() => [])) {
        const a = path.join(from, child), b = path.join(to, child);
        if (child === 'index.json' && existsSync(b)) {
          const mine = await readList(b), theirs = await readList(a);
          if (mine && theirs) {
            const have = new Set(mine.map(x => x?.tid));
            const tmp = `${b}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
            try {
              await writeFile(tmp, `${JSON.stringify([...mine, ...theirs.filter(x => !have.has(x?.tid))], null, 2)}\n`);
              await renameRetry(tmp, b);
            } catch (e) { await rm(tmp, { force: true }).catch(() => {}); throw e; }
            await rm(a, { force: true });
            moved.push(`${label}/index.json`);
          } else log(`${label}/index.json 读不了，留着没动：${a}`);
          continue;
        }
        if (existsSync(b)) { log(`${label}/${child} 两边都有，留着旧份没动：${a}`); continue; }
        await renameRetry(a, b);
        moved.push(`${label}/${child}`);
      }
      await rmdir(from).catch(() => {});
    }
  }
  return moved;
}
