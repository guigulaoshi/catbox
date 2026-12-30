// 第一次用猫窝的清单（空的「猫窝」对话里那张）：登录 Agent、建第一段对话、连手机、选备份。做完自动打勾；全做完或用户点了「不用了」就不再出现。
//   GET  /api/start          → { show, steps: [{ id, done }] }
//   POST /api/start { off }  → 不用了
// 打过的勾记在个人数据目录的 start.json：{ off, done: [步骤] }，做过一次就算，之后删了对话、退了登录不再翻出来。
import path from 'node:path';
import { readJson, writeJson } from '../lib/agent/jsonfile.mjs';

export const STEPS = ['agent', 'chat', 'phone', 'backup'];
// checks：{ 步骤: async () => 做了没有 }
export function createStartSteps({ dataDir, checks }) {
  const file = path.join(dataDir, 'start.json');
  let line = Promise.resolve();
  const read = async () => { const j = await readJson(file, null); return { off: !!j?.off, done: Array.isArray(j?.done) ? j.done.filter(x => STEPS.includes(x)) : [] }; };
  const inLine = fn => { const p = line.then(fn); line = p.catch(() => {}); return p; };
  const over = b => b.off || STEPS.every(s => b.done.includes(s));
  const viewOf = b => ({ show: !over(b), steps: STEPS.map(id => ({ id, done: b.done.includes(id) })) });
  const view = async () => {
    const had = await read();
    if (over(had)) return viewOf(had);
    // 查不出来的当没做，下回再查
    const got = await Promise.all(STEPS.map(async s => had.done.includes(s) || !!(await Promise.resolve().then(checks[s]).catch(() => false))));
    return inLine(async () => {
      const b = await read(), done = STEPS.filter((s, i) => got[i] || b.done.includes(s));
      if (done.length !== b.done.length) await writeJson(file, { ...b, done });
      return viewOf({ ...b, done });
    });
  };
  const off = () => inLine(async () => { const b = { ...await read(), off: true }; await writeJson(file, b); return viewOf(b); });
  return { view, off };
}
