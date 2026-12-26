// 手机通知栏显示的内容（安卓 App 的 Notify.java 来取，照着画，文案都在这里按界面语言写好）：
// GET /api/notify[?sig=<上次的 sig>&wait=<秒>] → { sig, busy, status: { title, text, lines }, attention: [{ key, id, title, text }] }
//   status：猫窝现在在干什么（常驻通知）；attention：等用户看的（在等回答、干完了还没看、出错停下），key 不变就是同一件事，看过了就不在里面。
//   带 wait 时挂着等：有新的要看、换了在忙的对话马上回；只是步骤往前走，至少隔 STEP_MS 才回一次，免得手机一直被叫醒。
import { foregroundOf } from './waiting.mjs';

export const STEP_MS = 15000;
const MAX_WAIT_S = 55;
const cut = (s, n) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? `${s.slice(0, n - 1)}…` : s; };
const WORDS = {
  zh: { app: '猫窝', idle: '空闲', bg: '后台在跑', thinking: '思考中', replying: '正在回复', ask: '等你回答', done: '干完了', notice: '有事要看', error: '出错停下了', busy: n => `${n} 段对话在忙`, need: n => `${n} 段等你看`, sep: '：' },
  en: { app: 'CatBox', idle: 'Idle', bg: 'Running in background', thinking: 'Thinking', replying: 'Replying', ask: 'Waiting for your answer', done: 'Finished', notice: 'Needs a look', error: 'Stopped with an error', busy: n => `${n} chat${n === 1 ? '' : 's'} working`, need: n => `${n} chat${n === 1 ? '' : 's'} need${n === 1 ? 's' : ''} you`, sep: ': ' },
};
// Markdown 记号去掉，通知里只剩字；表格在一行字里没法看，整张略过
const plain = s => String(s || '').replace(/^\s*\|.*\|\s*$/gm, ' ').replace(/```[\s\S]*?(```|$)/g, ' ').replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/^\s*(#{1,6}|[-*>]|\d+\.)\s+/gm, '').replace(/[*`]/g, '');

// list：[{ id, name, phase, doneAt, seenAt, bg, notice }]（notice：平台写的留痕，有它就不去读对话）；snapshot(id) 取整段对话；memo 是这个模块自己留的
export async function digest({ list, snapshot, lang = 'zh', memo }) {
  const w = WORDS[lang] || WORDS.zh, busy = [], attention = [];
  const items = async id => (await snapshot(id).catch(() => null)) || null;
  // 要看的那条正文取一次记着：同一件事不反复去读整段对话
  const body = async (key, id, pick) => {
    if (!memo.text.has(key)) { const snap = await items(id); if (!snap) return ''; memo.text.set(key, cut(plain(pick(snap.items || [])), 240)); }
    return memo.text.get(key);
  };
  const here = new Set(list.map(n => n.id));
  for (const id of memo.done.keys()) if (!here.has(id)) memo.done.delete(id);
  for (const n of list) {
    if (n.phase === 'ask') {
      memo.done.delete(n.id);
      // 同一段接着又问了一个：是新的一件事，按这次提问的编号分
      const q = ((await items(n.id))?.items || []).findLast(x => x?.k === 'ask' && !x.done);
      const key = `${n.id}:ask:${q?.id || q?.tid || ''}`, text = await body(key, n.id, () => { return q?.questions?.map(x => x?.q || '').filter(Boolean).join(' ') || [q?.title, q?.text].filter(Boolean).join(' '); });
      attention.push({ key, id: n.id, title: `${n.name}${w.sep}${w.ask}`, text: text || w.ask });
      continue;
    }
    if (n.phase === 'run' || n.bg) {
      memo.done.delete(n.id);
      const fg = n.phase === 'run' ? foregroundOf(await items(n.id)) : null;
      const doing = n.phase !== 'run' ? w.bg : { '正在回复': w.replying, '思考中…': w.thinking }[fg?.task || '思考中…'] || fg.task;
      busy.push({ id: n.id, name: n.name, doing: cut(doing, 90) });
      continue;
    }
    // 干完了、出错停下：对话进程闲久了会被收掉、状态跟着没了，所以记着，直到看过、又开始干活或对话没了
    if ((n.phase === 'done' || n.phase === 'error') && n.doneAt) memo.done.set(n.id, { at: n.doneAt, kind: n.notice ? 'notice' : n.phase, notice: n.notice });
    const last = memo.done.get(n.id);
    if (!last) continue;
    if (n.seenAt >= last.at) { memo.done.delete(n.id); continue; }
    const key = `${n.id}:${last.kind}:${last.at}`, say = w[last.kind];
    attention.push({ key, id: n.id, title: `${n.name}${w.sep}${say}`, text: cut(plain(last.notice), 240) || (await body(key, n.id, all => all.findLast(x => (last.kind === 'error' ? x?.k === 'note' : x?.k === 'ai') && x.text)?.text || '')) || say });
  }
  const live = new Set(attention.map(a => a.key));
  for (const k of memo.text.keys()) if (!live.has(k)) memo.text.delete(k);
  const lines = busy.map(b => `${b.name}${w.sep}${b.doing}`), need = attention.length ? w.need(attention.length) : '';
  const status = busy.length === 1 ? { title: busy[0].name, text: [busy[0].doing, need].filter(Boolean).join(' · '), lines }
    : busy.length ? { title: w.busy(busy.length), text: need || lines.join(lang === 'en' ? '; ' : '；'), lines }
      : { title: w.app, text: [w.idle, need].filter(Boolean).join(' · '), lines };
  // 急的（要看的、在忙的是哪几段）和全部分开算：等着的请求照它决定马上回还是攒一攒
  const now = JSON.stringify([lang, attention.map(a => a.key), busy.map(b => b.id)]);
  return { sig: hash(now) + hash(JSON.stringify(status)), busy: busy.length, status, attention };
}
const hash = s => { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return (h >>> 0).toString(16).padStart(8, '0'); };

export function createPhoneNotify({ list, snapshot, lang = async () => 'zh', now = Date.now, pause = ms => new Promise(r => setTimeout(r, ms)), every = 2000 }) {
  const memo = { done: new Map(), text: new Map() };
  let last = null, lastAt = 0, job = null;
  // 几台手机一起等也只算一份
  const get = () => {
    if (last && now() - lastAt < every / 2) return Promise.resolve(last);
    return job ||= (async () => { last = await digest({ list: await list(), snapshot, lang: await lang(), memo }); lastAt = now(); return last; })().finally(() => { job = null; });
  };
  async function handle({ req, res, url, send }) {
    if (req.method !== 'GET' || url.pathname !== '/api/notify') return false;
    const sig = url.searchParams.get('sig') || '', wait = Math.min(MAX_WAIT_S, Math.max(0, Number(url.searchParams.get('wait')) || 0)) * 1000;
    const from = now();
    let gone = false;
    res?.once?.('close', () => { gone = true; });
    for (;;) {
      const d = await get(), spent = now() - from;
      if (gone) return true;
      const urgent = d.sig.slice(0, 8) !== sig.slice(0, 8), moved = d.sig !== sig;
      if (urgent || spent >= wait || (moved && spent >= STEP_MS)) { send(200, d); return true; }
      await pause(Math.min(every, Math.max(1, wait - spent)));
    }
  }
  return { handle, get };
}
