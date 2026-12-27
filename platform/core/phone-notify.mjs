// 手机通知栏显示的内容（安卓 App 的 Notify.java 来取，照着画，文案都在这里按界面语言写好）：
// GET /api/notify[?sig=<上次的 sig>&wait=<秒>] → { sig, busy, status: { title, text, lines }, attention: [{ key, id, title, text }] }
//   status：猫窝现在在干什么（常驻通知）；attention：等用户看的（在等回答、干完了还没看、出错停下），key 不变就是同一件事，看过了就不在里面。
//   带 wait 时挂着等：有新的要看、换了在忙的对话马上回；只是步骤往前走，至少隔 STEP_MS 才回一次，免得手机一直被叫醒。
import { foregroundOf } from './waiting.mjs';

export const STEP_MS = 15000;
const MAX_WAIT_S = 55;
const cut = (s, n) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? `${s.slice(0, n - 1)}…` : s; };
const WORDS = {
  zh: { app: '猫窝', idle: '空闲', bg: '后台在跑', thinking: '思考中', replying: '正在回复', ask: '等你回答', done: '干完了', notice: '有事要看', error: '出错停下了', secret: '无痕对话', busy: n => `${n} 段对话在忙`, need: n => `${n} 段等你看`, sep: '：' },
  en: { app: 'CatBox', idle: 'Idle', bg: 'Running in background', thinking: 'Thinking', replying: 'Replying', ask: 'Waiting for your answer', done: 'Finished', notice: 'Needs a look', error: 'Stopped with an error', secret: 'Incognito chat', busy: n => `${n} chat${n === 1 ? '' : 's'} working`, need: n => `${n} chat${n === 1 ? '' : 's'} need${n === 1 ? 's' : ''} you`, sep: ': ' },
};
// Markdown 记号去掉，通知里只剩字；表格在一行字里没法看，整张略过
const plain = s => String(s || '').replace(/^\s*\|.*\|\s*$/gm, ' ').replace(/```[\s\S]*?(```|$)/g, ' ').replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/^\s*(#{1,6}|[-*>]|\d+\.)\s+/gm, '').replace(/[*`]/g, '');

// 藏起无痕对话的手机上，无痕对话在通知里的编号（真编号常常就是名字）：外壳的 catboxOpenChat 按同一个算法认回来。
// 跟真编号不一样，所以藏起之前弹的、写着名字的那条会自己撤掉
export const aliasOf = id => `~${hash(id)}`;

// veil：藏起了无痕对话的那台手机：无痕的（hidden）照样提醒，只写「无痕对话」，不带名字、正文和在做什么
// list：[{ id, name, phase, doneAt, seenAt, bg, notice }]（notice：平台写的留痕，有它就不去读对话）；snapshot(id) 取整段对话；memo 是这个模块自己留的
export async function digest({ list, snapshot, lang = 'zh', memo, veil = false }) {
  const w = WORDS[lang] || WORDS.zh, busy = [], attention = [];
  const items = async id => (await snapshot(id).catch(() => null)) || null;
  // 要看的那条正文取一次记着：同一件事不反复去读整段对话
  const body = async (key, id, pick) => {
    if (!memo.text.has(key)) { const snap = await items(id); if (!snap) return ''; memo.text.set(key, cut(plain(pick(snap.items || [])), 240)); }
    return memo.text.get(key);
  };
  for (const n of list) {
    const secret = veil && n.hidden, tag = secret ? aliasOf(n.id) : n.id;
    const tell = (key, title, text) => attention.push(secret ? { key, id: tag, title: w.secret, text: '' } : { key, id: tag, title, text });
    if (n.phase === 'ask') {
      // 同一段接着又问了一个：是新的一件事，按这次提问的编号分
      const q = ((await items(n.id))?.items || []).findLast(x => x?.k === 'ask' && !x.done);
      const key = `${tag}:ask:${q?.id || q?.tid || ''}`, text = secret ? '' : await body(key, n.id, () => { return q?.questions?.map(x => x?.q || '').filter(Boolean).join(' ') || [q?.title, q?.text].filter(Boolean).join(' '); });
      tell(key, `${n.name}${w.sep}${w.ask}`, text || w.ask);
      continue;
    }
    if (n.phase === 'run' || n.bg) {
      if (secret) { busy.push({ id: tag, name: w.secret, doing: '' }); continue; }
      const fg = n.phase === 'run' ? foregroundOf(await items(n.id)) : null;
      const doing = n.phase !== 'run' ? w.bg : { '正在回复': w.replying, '思考中…': w.thinking }[fg?.task || '思考中…'] || fg.task;
      busy.push({ id: n.id, name: n.name, doing: cut(doing, 90) });
      continue;
    }
    // 干完了、出错停下还没看：进程收掉以后也还算，由 core/notices.mjs 记着，跟左栏黄点同一份
    if ((n.phase !== 'done' && n.phase !== 'error') || !n.doneAt || n.seenAt >= n.doneAt) continue;
    const kind = n.notice ? 'notice' : n.phase, key = `${tag}:${kind}:${n.doneAt}`, say = w[kind];
    tell(key, `${n.name}${w.sep}${say}`, secret ? '' : cut(plain(n.notice), 240) || (await body(key, n.id, all => all.findLast(x => (kind === 'error' ? x?.k === 'note' : x?.k === 'ai') && x.text)?.text || '')) || say);
  }
  const live = new Set(attention.map(a => a.key));
  for (const k of memo.text.keys()) if (!live.has(k)) memo.text.delete(k);
  const lines = busy.map(b => [b.name, b.doing].filter(Boolean).join(w.sep)), need = attention.length ? w.need(attention.length) : '';
  const status = busy.length === 1 ? { title: busy[0].name, text: [busy[0].doing, need].filter(Boolean).join(' · '), lines }
    : busy.length ? { title: w.busy(busy.length), text: need || lines.join(lang === 'en' ? '; ' : '；'), lines }
      : { title: w.app, text: [w.idle, need].filter(Boolean).join(' · '), lines };
  // 急的（要看的、在忙的是哪几段）和全部分开算：等着的请求照它决定马上回还是攒一攒
  const now = JSON.stringify([lang, attention.map(a => a.key), busy.map(b => b.id)]);
  return { sig: hash(now) + hash(JSON.stringify(status)), busy: busy.length, status, attention };
}
const hash = s => { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return (h >>> 0).toString(16).padStart(8, '0'); };

export function createPhoneNotify({ list, snapshot, lang = async () => 'zh', now = Date.now, pause = ms => new Promise(r => setTimeout(r, ms)), every = 2000 }) {
  let turn = 0;
  const kept = [0, 1].map(() => ({ last: null, lastAt: 0, job: null, memo: { text: new Map() } }));
  // 几台手机一起等也只算一份（藏起无痕的和没藏的各一份）
  const get = (veil = false) => {
    const k = kept[veil ? 1 : 0];
    if (k.last && now() - k.lastAt < every / 2) return Promise.resolve(k.last);
    if (k.job) return k.job;
    const mine = turn, run = (async () => { const d = await digest({ list: await list(), snapshot, lang: await lang(), memo: k.memo, veil }); if (mine === turn) { k.last = d; k.lastAt = now(); } return d; })().finally(() => { if (k.job === run) k.job = null; });
    return (k.job = run);
  };
  async function handle({ req, res, url, send }) {
    if (req.method !== 'GET' || url.pathname !== '/api/notify') return false;
    const sig = url.searchParams.get('sig') || '', wait = Math.min(MAX_WAIT_S, Math.max(0, Number(url.searchParams.get('wait')) || 0)) * 1000;
    const from = now();
    // 外壳点了「藏起」无痕对话时记的 cookie（web/shell.js）：这台的通知里不露它们的名字和内容
    const veil = /(?:^|;\s*)catbox_nohidden=1\b/.test(req.headers?.cookie || '');
    let gone = false;
    res?.once?.('close', () => { gone = true; });
    for (;;) {
      const d = await get(veil), spent = now() - from;
      if (gone) return true;
      const urgent = d.sig.slice(0, 8) !== sig.slice(0, 8), moved = d.sig !== sig;
      if (urgent || spent >= wait || (moved && spent >= STEP_MS)) { send(200, d); return true; }
      await pause(Math.min(every, Math.max(1, wait - spent)));
    }
  }
  // 刚记了「看过」：存着的、正在算的都不作数，手机紧接着来问要拿到新的
  const stale = () => { turn++; for (const k of kept) Object.assign(k, { last: null, job: null }); };
  return { handle, get, stale };
}
