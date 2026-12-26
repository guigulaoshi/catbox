// 平台自己的个人数据（不可再生、随快照备份）放对话目录的 .catbox/ 里：最上面一层的对话清单 roots.json、归档的对话 archived/、
// 已经没了的对话的聊天档案 history/。runtime/ 只放这台机器自己的（钥匙、会话编号、日志、缓存），不备份。
// 老位置和老名字（runtime/ 里的、以前叫 trash/ 和 archive/ 的）起来时搬一次：目标没有就整个挪；目录按下一层逐个并过去，已有的不动；
// 归档的 index.json 按条目合并。
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, rename, rm, rmdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

export const ARCHIVED = 'archived', HISTORY = 'history';
// [现在的名字, 以前的名字]
export const PERSONAL = [['roots.json', 'roots.json'], [ARCHIVED, 'trash'], [HISTORY, 'archive']];
// 个人数据目录可能跟运行目录是同一个（自包含发行版），里面还有钥匙和登录态：进快照的只有这几样
export const BACKED_UP = [...PERSONAL.map(([name]) => name), 'backup.json', 'backup-stats.json'];

const readList = async f => { try { const j = JSON.parse(await readFile(f, 'utf8')); return Array.isArray(j) ? j : null; } catch { return null; } };

export async function movePersonal(home, data, log = line => console.error(line)) {
  if (!data) return [];
  const moved = [];
  await mkdir(data, { recursive: true });
  for (const [name, old] of PERSONAL) {
    const to = path.join(data, name);
    const sources = [...new Set([home && path.join(home, old), home && path.join(home, name), path.join(data, old)].filter(Boolean).map(p => path.resolve(p)))].filter(p => p !== path.resolve(to));
    for (const from of sources) {
      if (!existsSync(from)) continue;
      const label = path.basename(from);
      if (!existsSync(to)) { await rename(from, to); moved.push(label); continue; }
      if (name.endsWith('.json')) { log(`${name} 两边都有，留着旧份没动：${from}`); continue; }
      for (const child of await readdir(from).catch(() => [])) {
        const a = path.join(from, child), b = path.join(to, child);
        if (child === 'index.json' && existsSync(b)) {
          const mine = await readList(b), theirs = await readList(a);
          if (mine && theirs) {
            const have = new Set(mine.map(x => x?.tid));
            await writeFile(b, `${JSON.stringify([...mine, ...theirs.filter(x => !have.has(x?.tid))], null, 2)}\n`);
            await rm(a, { force: true });
            moved.push(`${label}/index.json`);
          } else log(`${label}/index.json 读不了，留着没动：${a}`);
          continue;
        }
        if (existsSync(b)) { log(`${label}/${child} 两边都有，留着旧份没动：${a}`); continue; }
        await rename(a, b);
        moved.push(`${label}/${child}`);
      }
      await rmdir(from).catch(() => {});
    }
  }
  return moved;
}
