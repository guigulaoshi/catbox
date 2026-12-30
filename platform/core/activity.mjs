// 平台统一的「后台忙 / 等待」单一事实来源（Single Source of Truth）：
// 汇总进程树（cluster）、实时测试（liveTests）、独享锁排队（locks）以及所有主动登记的平台后台任务（claim / release），
// 供左栏闪烁、对话页底条、详情弹窗、防误报卡住与手机通知统一读取，避免各处各自拼装导致漏报或不同步。
import { busyInBackground, waitingDetail, waitingOf } from './waiting.mjs';

export function createActivity({ cluster, liveTests = () => ({}), locks = () => [], namedLocks = locks, more = () => [], onChange = () => {}, cacheMs = 4000, now = Date.now }) {
  const claimed = new Map();
  let nodesCache = [], cacheAt = 0, inflight = null;

  function claim(key, { chat, kind = 'job', name = '后台任务', task = '', file = '', at = now() } = {}) {
    if (!key || !chat) return;
    claimed.set(String(key), { id: String(key), chat: String(chat), kind: String(kind), name: String(name), task: String(task), ...(file ? { file: String(file) } : {}), at: Number(at) || now() });
    onChange();
  }

  function release(key) {
    if (!key || !claimed.delete(String(key))) return;
    onChange();
  }

  // more：不在这个进程里的后台任务（等着重启的命令）
  const claimedList = () => [...claimed.values(), ...more()];

  // skip：不算进来的登记（按 claim 的 key），后台任务等别人空下来时不能把自己算成「忙」
  async function busyChats(nodes = null, { skip = [] } = {}) {
    const extra = skip.length ? claimedList().filter(x => !skip.includes(x.id)) : claimedList();
    if (Array.isArray(nodes)) return busyInBackground(nodes, liveTests(), locks(), extra);
    if (!inflight && now() - cacheAt > cacheMs) {
      inflight = cluster.snapshot('catbox')
        .then(s => { nodesCache = s.nodes || []; }, () => {})
        .finally(() => { cacheAt = now(); inflight = null; });
    }
    if (!cacheAt && inflight) await inflight;
    return busyInBackground(nodesCache, liveTests(), locks(), extra);
  }

  async function itemsFor(id) {
    const snap = await cluster.snapshot(id).catch(() => ({ nodes: [] }));
    return waitingOf(snap.nodes, id, liveTests(), await namedLocks(), claimedList());
  }

  async function detailFor(id, { fg = null, expect = null, brief = false } = {}) {
    const snap = await cluster.snapshot(id).catch(() => ({ nodes: [] }));
    return waitingDetail({ nodes: snap.nodes, id, liveTests: liveTests(), now: now(), fg, expect, brief, locks: await namedLocks(), extra: claimedList() });
  }

  return { claim, release, claimedList, busyChats, itemsFor, detailFor };
}
