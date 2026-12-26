// 平台写给用户看的留痕：在那段对话里记一行（不叫 Agent、不花额度），左栏亮黄点，手机通知栏也列出来，看过就灭。
// 定时脚本说有事要看（⚠️）、平台自己发现的问题记进「任务」时用。
// 记在 <home>/notices.json：{ marks: { 对话编号: { at, text } }, pending: [{ id, text, at }] }；对话服务正好没起来写不进去的，隔一会儿再写，三天还不行才作罢。
import path from 'node:path';
import { readJson, writeJson } from '../lib/agent/jsonfile.mjs';

export function createNotices({ home, chat, onChange = () => {}, now = Date.now, retryMs = 60e3 }) {
  const file = path.join(home, 'notices.json');
  let book = null, loading = null, line = Promise.resolve(), timer = null;
  // 只读一次：同时来读的共用这一回，后读完的不会盖掉已经记下的
  const load = () => (loading ||= readJson(file, {}).then(j => (book = { marks: { ...j?.marks }, pending: Array.isArray(j?.pending) ? j.pending : [] })));
  const change = fn => (line = line.catch(() => {}).then(async () => { const b = await load(); const out = await fn(b); await writeJson(file, b); return out; }));
  const write = async (id, text) => !!(await chat.term('agent/note', { method: 'POST', id, body: { text } }).catch(() => null))?.ok;
  // 只亮黄点，不往对话里写
  async function mark(id, text = '') { await change(b => { b.marks[id] = { at: now(), text: String(text).split('\n')[0].slice(0, 300) }; }); onChange(); }
  // 写进对话并亮黄点；一时写不进的先亮着，稍后补写
  async function post(id, text) {
    const ok = await write(id, text);
    if (!ok) await change(b => { b.pending = [...b.pending, { id, text, at: now() }].slice(-50); });
    await mark(id, text);
    if (!ok) again();
    return ok;
  }
  let flushing = null;
  async function flush() {
    if (flushing) return flushing;
    flushing = (async () => {
      let snap = [];
      await (line = line.catch(() => {}).then(async () => {
        const b = await load();
        snap = [...b.pending];
      }));
      if (!snap.length) return;
      const drop = new Set();
      for (const x of snap) if (now() - x.at >= 3 * 86400e3 || await write(x.id, x.text)) drop.add(x);
      if (drop.size) {
        await change(b => {
          b.pending = b.pending.filter(x => !drop.has(x) && now() - x.at < 3 * 86400e3);
        });
      }
      if (book?.pending.length) again();
    })().finally(() => { flushing = null; });
    return flushing;
  }
  async function forget(ids) {
    const drop = new Set(Array.isArray(ids) ? ids : []);
    if (!drop.size) return;
    let hit = false;
    await change(b => {
      for (const id of drop) if (id in b.marks) { delete b.marks[id]; hit = true; }
      const before = b.pending.length;
      b.pending = b.pending.filter(x => !drop.has(x.id));
      if (b.pending.length !== before) hit = true;
    });
    if (hit) onChange();
  }
  async function remap(map) {
    if (!map || !Object.keys(map).length) return;
    let hit = false;
    await change(b => {
      const nextMarks = {};
      for (const [id, v] of Object.entries(b.marks)) {
        const to = map[id] || id;
        if (to !== id) hit = true;
        if (!nextMarks[to] || Number(v?.at || 0) > Number(nextMarks[to]?.at || 0)) nextMarks[to] = v;
      }
      b.marks = nextMarks;
      for (const x of b.pending) if (map[x.id]) { x.id = map[x.id]; hit = true; }
    });
    if (hit) onChange();
  }
  function again() { clearTimeout(timer); timer = setTimeout(() => void flush().catch(() => {}), retryMs); timer.unref?.(); }
  // 左栏、手机通知看的状态：还没看过的留痕，在 Agent 没在干活时当「有结果待看」
  const over = (id, { phase = '', doneAt = 0, seenAt = 0 }) => {
    const m = book?.marks[id];
    return !m || phase === 'run' || phase === 'ask' || m.at <= seenAt || m.at <= doneAt ? { phase, doneAt } : { phase: 'done', doneAt: m.at, notice: m.text };
  };
  void load().then(b => { if (b.pending.length) again(); }).catch(() => {});
  return { mark, post, flush, forget, remap, over, load };
}
