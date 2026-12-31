// 退回不认「无痕另存」的旧版（0.0.13 及更早）：运行目录里属于无痕对话的那几条合回老清单，不然左栏里看不到它们。
// 服务先停好再调。合进去的那份挪进 <home>/before-back/ 留底；再升上来，新版起来时照旧搬回运行目录。
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { renameRetrySync, writeJson } from '../lib/agent/jsonfile.mjs';
import { PINS } from './personal.mjs';
import { HIDDEN_KIDS, HIDDEN_PINS, HIDDEN_ROOTS, mergeList } from './private-list.mjs';

const read = (f, none) => { if (!existsSync(f)) return none; return JSON.parse(readFileSync(f, 'utf8').replace(/^\uFEFF/, '')); };
export const hasPrivate = home => [HIDDEN_ROOTS, HIDDEN_PINS, HIDDEN_KIDS].some(f => existsSync(path.join(home, f)));
export async function putPrivateBack({ home, dataDir, root }) {
  const bad = [], done = f => { const to = path.join(home, 'before-back'); mkdirSync(to, { recursive: true }); renameRetrySync(path.join(home, f), path.join(to, f)); };
  const one = async (f, fn) => { if (!existsSync(path.join(home, f))) return; try { await fn(read(path.join(home, f), null)); done(f); } catch (e) { bad.push(`${f}（${e.message}）`); } };
  await one(HIDDEN_ROOTS, async secret => { const file = path.join(dataDir, 'roots.json'); if (secret?.length) await writeJson(file, mergeList(read(file, []), secret)); });
  await one(HIDDEN_PINS, async secret => { const file = path.join(dataDir, PINS), ids = (read(file, {})?.ids || []).map(id => ({ id: String(id) })); if (secret?.ids?.length) await writeJson(file, { ids: mergeList(ids, secret.ids).map(x => x.id) }); });
  await one(HIDDEN_KIDS, async book => {
    for (const rec of Object.values(book || {})) {
      if (typeof rec?.dir !== 'string') continue;
      const dir = path.resolve(root, rec.dir.replace(/^~(?=$|[\\/])/, () => homedir()));
      if (!existsSync(dir)) continue;   // 整段已经没了
      const list = path.join(dir, 'catbox.json'), chat = path.join(dir, '.catbox', 'chat.json');
      if (rec.children?.length) { const m = read(list, {}); await writeJson(list, { ...m, children: mergeList(m.children || [], rec.children) }, { pretty: true }); }
      if (rec.order?.length && existsSync(chat)) { const c = read(chat, {}); await writeJson(chat, { ...c, order: mergeList((c.order || []).map(id => ({ id: String(id) })), rec.order).map(x => x.id) }, { pretty: true }); }
    }
  });
  if (bad.length) throw new Error(`没合回去：${bad.join('、')}`);
}
