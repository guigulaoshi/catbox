// 后台出了问题、没人在旁边看着（定时任务按时跑出错、Google 授权失效、后台进程自己出错退出……）：
// 发系统通知，并记成相关那段对话「待办」页的一条待议（file：左栏亮黄点，用户点「让 Agent 排查」才发给 Agent）；那段记不了就记进猫窝。
// 默认不叫 Agent：会花用户的额度。用户在设置里开了「出错自动排查」（auto）才直接发进那段对话。
// 没记上、没送进去的存在 <home>/alerts-pending.json，隔一会儿再来（系统通知不重弹），三天还不行才算了。
// 同一件事（key）every 里只报一次，记在 <home>/alerts.json，主服务重启也不重报。
import path from 'node:path';
import { readJson, writeJson } from '../lib/agent/jsonfile.mjs';
import { notify as osNotify } from '../lib/os.mjs';
import { createUidBook } from './uid-book.mjs';

export const NEST = 'catbox';

export function createAlerts({ home = '', chat = null, auto = async () => false, file: record = null, lang = async () => 'zh', isIncognito = async () => false, notify = osNotify, now = Date.now, every = 12 * 3600e3, retryMs = 60e3, uids = createUidBook() } = {}) {
  const file = home ? path.join(home, 'alerts.json') : '';
  let queue = Promise.resolve();
  // 这件事最近报过没有：报过就不再报；没报过记下时间
  const fresh = key => (queue = queue.catch(() => {}).then(async () => {
    if (!key) return true;
    const seen = file ? (await readJson(file, {})) || {} : (fresh.mem ||= {});
    if (seen[key] && now() - seen[key] < every) return false;
    seen[key] = now();
    for (const k of Object.keys(seen)) if (now() - seen[k] > 7 * 86400e3) delete seen[k];
    if (file) await writeJson(file, seen);
    return true;
  }));
  // to：哪段对话的事（编号）；toName：它的名字（那段打不开、记不了，改到猫窝时写明）；title：通知标题；text：整段话（第一行是结论）；ask：只对 Agent 说的要求，发给 Agent 时附在后面，不给用户看。
  // 回 { sent: 发进了哪段对话, filed: 记进了哪段的「待办」 }
  // en：{ title, text, ask } 的英文，界面是英文时用它（报的地方自己按语言写好了的不用给）
  const isEn = async () => (await Promise.resolve().then(lang).catch(() => 'zh')) === 'en';
  async function report({ to = NEST, toName = '', title = '', text, ask = '', key = '', en = null }) {
    if (!(await fresh(key))) return { skipped: true };
    if (en && await isEn()) ({ title = title, text = text, ask = ask } = en);
    notify(title || 'CatBox', String(text).split('\n')[0].replace(/^⚠️\s*/, '').slice(0, 200));
    if (!chat && !record) return { sent: '', filed: '' };
    const hidden = to && to !== NEST ? await Promise.resolve().then(() => isIncognito(to)).catch(() => false) : false;
    const item = { to, toName, title, text, ...(ask ? { ask } : {}), ...(hidden ? { hidden: true } : {}), ...(key ? { key } : {}), at: now() }, out = await hand(item);
    if (!out.sent && !out.filed) await hold(list => [...list, item].slice(-50));
    return out;
  }
  const targetsOf = async (to, hidden = false) => {
    if (!to || to === NEST) return [NEST];
    if (hidden) return [to];
    const priv = await Promise.resolve().then(() => isIncognito(to)).catch(() => false);
    return priv ? [to] : [to, NEST];
  };
  // 开没开自动排查读不出来的按没开算：宁可不查，不能替用户花额度
  const hand = async item => ((await Promise.resolve().then(auto).catch(() => false)) === true ? { sent: await deliver(item), filed: '' } : { sent: '', filed: await shelve(item) });
  async function shelve({ to, toName, title, text, ask, hidden = false }) {
    if (!record) return '';
    for (const id of await targetsOf(to, hidden)) {
      const body = id === to ? text : `${await isEn() ? `(Could not file this in the chat "${toName || to}", so it is here)` : `（「${toName || to}」那段对话记不了，记在这里）`}\n${text}`;
      if (await Promise.resolve().then(() => record({ id, title, text: body, ...(ask ? { ask } : {}) })).catch(() => false)) return id;
    }
    return '';
  }
  async function deliver({ to, toName, text, ask, hidden = false }) {
    text = [text, ask].filter(Boolean).join('\n\n');
    if (!chat) return '';
    for (const id of await targetsOf(to, hidden)) {
      const r = await chat.ensure(id).catch(() => null);
      if (!r?.ok || r.kind !== 'chat') continue;
      const body = id === to ? text : `${await isEn() ? `(The chat "${toName || to}" could not be opened, so this was sent here)` : `（「${toName || to}」那段对话打不开，发到这里）`}\n${text}`;
      const sent = await chat.term('agent/send', { method: 'POST', id, body: { text: body } }).catch(() => null);
      if (sent?.ok) return id;
    }
    return '';
  }
  const io = uids.io({ fields: ['to'] });
  const waitFile = home ? path.join(home, 'alerts-pending.json') : '';
  let waiting = null, line = Promise.resolve(), timer = null;
  // 改没送出去的那份：排着队来，落盘，还有剩的就定下一次
  const hold = fn => (line = line.catch(() => {}).then(async () => {
    waiting ||= (waitFile ? await io.read(waitFile, []) : []) || [];
    const next = (await fn(waiting)).filter(x => now() - x.at < 3 * 86400e3);
    const dirty = next.length || waiting.length;
    waiting = next;
    if (waitFile && dirty) await io.write(waitFile, waiting);
    clearTimeout(timer); timer = null;
    if (waiting.length) { timer = setTimeout(() => void retry().catch(() => {}), retryMs); timer.unref?.(); }
  }));
  const retry = () => hold(async list => { const left = []; for (const x of list) { const r = await hand(x); if (!r.sent && !r.filed) left.push(x); } return left; });
  // ids：编号和 uid 都给（记事的键里写的是 uid，老的是编号）
  async function forget(ids) {
    const drop = new Set(Array.isArray(ids) ? ids : []);
    if (!drop.size) return;
    // 「最近报过没有」的记事键里带着对话编号（schedules-json 的带着目录），一起去掉
    const theirs = k => [...drop].some(id => k.split(':')[1] === id || k.includes(`${path.sep}${id.split('.').pop()}${path.sep}.catbox${path.sep}`));
    await (queue = queue.catch(() => {}).then(async () => {
      const seen = file ? (await readJson(file, {})) || {} : (fresh.mem ||= {});
      const gone = Object.keys(seen).filter(theirs);
      for (const k of gone) delete seen[k];
      if (file && gone.length) await writeJson(file, seen);
    }));
    await hold(list => list.filter(x => !drop.has(x.to)));
  }
  // 这件事变了样、或者好了：键以 prefix 开头的下次照样报，还没送出去的也不送了
  async function clear(prefix) {
    await (queue = queue.catch(() => {}).then(async () => {
      const seen = file ? (await readJson(file, {})) || {} : (fresh.mem ||= {}), gone = Object.keys(seen).filter(k => k.startsWith(prefix));
      for (const k of gone) delete seen[k];
      if (file && gone.length) await writeJson(file, seen);
    }));
    await hold(list => list.filter(x => !String(x.key || '').startsWith(prefix)));
  }
  // 一件每隔一会儿就做一次的事：连着三次不成才报，成了就从头数
  // en：{ title, what } 的英文
  function streak(key, title, what, en = { title, what }) {
    let n = 0;
    return { ok() { n = 0; }, fail(e) { if (++n === 3) void report({ key: `streak:${key}`, title, text: `⚠️【${title}】${what}\n连着三次不成，最近一次：${String(e?.message || e || '').slice(0, 200)}`, ask: '平台发来的：查平台日志弄清原因；是代码的问题就照规矩修好，要用户做什么就说清楚。第一行以 ⚠️ 开头。',
      en: { title: en.title, text: `⚠️ [${en.title}] ${en.what}\nFailed three times in a row. Latest error: ${String(e?.message || e || '').slice(0, 200)}`, ask: 'Sent by CatBox: check the platform logs to find the cause. If it is a code problem, fix it by the rules; if the user has to do something, say it clearly. Start the first line of your reply with ⚠️.' } }).catch(() => {}); } };
  }
  if (home && (chat || record)) void hold(list => list).catch(() => {});
  return { report, retry, forget, clear, streak };
}
