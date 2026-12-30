// 平台写给用户看的留痕：在那段对话里记一行（不叫 Agent、不花额度），左栏亮黄点，手机通知栏也列出来，看过就灭。
// 定时脚本说有事要看（⚠️）、平台自己发现的问题记进「待办」时用。
// 「干完了、出错停下，还没看」也记在这里：对话进程闲久了会被收掉、状态跟着没了，左栏黄点和手机通知都读这一份，两边不会对不上，看过、又开始干活才划掉。
// 记在 <home>/notices.json：{ marks: { 对话: { at, text } }, done: { 对话: { at, phase } }, pending: [{ id, text, at }] }，盘上写的是 uid（core/uid-book.mjs），这里用编号（无痕对话的 done 只在内存里）；对话服务正好没起来写不进去的，隔一会儿再写，三天还不行才作罢。
import path from 'node:path';
import { readJson, writeJson } from '../lib/agent/jsonfile.mjs';
import { carry, createUidBook } from './uid-book.mjs';

export function createNotices({ home, chat, onChange = () => {}, now = Date.now, retryMs = 60e3, uids = createUidBook() }) {
  const file = path.join(home, 'notices.json');
  // 删掉、改名走了的编号：发出请求时还在的那一拍可能晚到，不能把它又记回来（同名重建的会凭空亮黄点）
  const goneAt = new Map();
  let book = null, loading = null, line = Promise.resolve(), timer = null;
  // 只读一次：同时来读的共用这一回，后读完的不会盖掉已经记下的
  const load = () => (loading ||= readJson(file, {}).then(async j => (book = { marks: await uids.decode({ ...j?.marks }, { keys: true }), done: await uids.decode({ ...j?.done }, { keys: true }), pending: await uids.decode(Array.isArray(j?.pending) ? j.pending : [], { fields: ['id'] }) })));
  const put = async b => writeJson(file, { marks: await uids.encode(b.marks, { keys: true }), done: await uids.encode(carry(Object.fromEntries(Object.entries(b.done).filter(([, x]) => !x.mem)), b.done), { keys: true }), pending: await uids.encode(b.pending, { fields: ['id'] }) });
  const change = fn => (line = line.catch(() => {}).then(async () => { const b = await load(); const out = await fn(b); await put(b); return out; }));
  // 归档走了的放一边（恢复回来还在），新建同名的不沾；pairs：[[编号, uid]]
  const park = pairs => change(b => { uids.park(b.marks, pairs); uids.park(b.done, pairs); const gone = new Map(pairs); b.pending = b.pending.filter(x => !gone.has(x.id)); }).then(onChange);
  const revive = () => change(async b => { await uids.revive(b.marks); await uids.revive(b.done); }).then(onChange);
  const write = async (id, text) => !!(await chat.term('agent/note', { method: 'POST', id, body: { text } }).catch(() => null))?.ok;
  // 只亮黄点，不往对话里写
  async function mark(id, text = '') { await change(b => { b.marks[id] = { at: now(), text: String(text).split('\n')[0].slice(0, 300) }; }); onChange(); }
  // 写进对话并亮黄点；一时写不进的先亮着，稍后补写
  async function post(id, text) {
    const ok = await write(id, text);
    const at = now(), brief = String(text).split('\n')[0].slice(0, 300);
    await change(b => {
      if (!ok) b.pending = [...b.pending, { id, text, at }].slice(-50);
      b.marks[id] = { at, text: brief };
    });
    onChange();
    if (!ok) again();
    return ok;
  }
  const forgetting = new Set();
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
      for (const x of snap) {
        if (forgetting.has(x.id) || !book?.pending.includes(x)) continue;
        if (now() - x.at >= 3 * 86400e3 || await write(x.id, x.text)) drop.add(x);
      }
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
    for (const id of drop) { forgetting.add(id); goneAt.set(id, now()); }
    let hit = false;
    try {
      await change(b => {
        for (const id of drop) for (const k of ['marks', 'done']) if (id in b[k]) { delete b[k][id]; hit = true; }
        const before = b.pending.length;
        b.pending = b.pending.filter(x => !drop.has(x.id));
        if (b.pending.length !== before) hit = true;
      });
    } finally {
      for (const id of drop) forgetting.delete(id);
    }
    if (hit) onChange();
  }
  async function remap(map) {
    if (!map || !Object.keys(map).length) return;
    let hit = false;
    for (const [from, to] of Object.entries(map)) if (from !== to) goneAt.set(from, now());
    await change(b => {
      for (const k of ['marks', 'done']) {
        const next = {};
        for (const [id, v] of Object.entries(b[k])) {
          const to = map[id] || id;
          if (to !== id) hit = true;
          if (!next[to] || Number(v?.at || 0) > Number(next[to]?.at || 0)) next[to] = v;
        }
        b[k] = carry(next, b[k]);
      }
      for (const x of b.pending) if (map[x.id]) { x.id = map[x.id]; hit = true; }
    });
    if (hit) onChange();
  }
  function again() { clearTimeout(timer); timer = setTimeout(() => void flush().catch(() => {}), retryMs); timer.unref?.(); }
  // 记下、划掉「干完了还没看」；没变就不写盘
  function keepDone(id, { phase, doneAt, seenAt, hidden }) {
    const was = book.done[id];
    let next = was;
    if (phase === 'run' || phase === 'ask') next = null;
    else if ((phase === 'done' || phase === 'error') && doneAt > (goneAt.get(id) || 0)) next = { at: doneAt, phase, ...(hidden ? { mem: true } : {}) };
    if (next && next.at <= seenAt) next = null;
    if ((was?.at || 0) === (next?.at || 0) && was?.phase === next?.phase && !was?.mem === !next?.mem) return;
    if (next) book.done[id] = next; else delete book.done[id];
    if (!(next || was).mem || (was && !was.mem)) void change(() => {}).catch(() => {});
  }
  // 左栏、手机通知看的状态：进程已经收掉、还没看过的照记着的算；还没看过的留痕，在 Agent 没在干活时当「有结果待看」
  const over = (id, { phase = '', doneAt = 0, seenAt = 0, hidden = false }) => {
    if (!book) return { phase, doneAt };
    keepDone(id, { phase, doneAt, seenAt, hidden });
    const d = book.done[id];
    if (d && !doneAt) { phase = d.phase; doneAt = d.at; }
    const m = book.marks[id];
    return !m || phase === 'run' || phase === 'ask' || m.at <= seenAt || m.at <= doneAt ? { phase, doneAt } : { phase: 'done', doneAt: m.at, notice: m.text };
  };
  void load().then(b => { if (b.pending.length) again(); }).catch(() => {});
  return { mark, post, flush, forget, remap, park, revive, over, load };
}
