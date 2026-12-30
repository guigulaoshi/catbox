// 从对话条目里取某一句（开头是 mark 的那条「我」）那一轮的回话：跨对话、待议讨论、定时任务都用这一份。
// 那一轮完没完只看会话记在那句上的 endAt（session.mjs）：后面又出现一句「我」可能只是插话，这一轮还在跑。
// 回 { found, ended, next, reply, note }：reply 是这一轮最后一条回话；note 是这一轮最后一条说明；next 是已经轮到后面的话了
export function turnReply(items, mark) {
  const list = Array.isArray(items) ? items : [];
  const idx = list.findLastIndex(x => x?.k === 'me' && String(x.text || '').startsWith(mark));
  if (idx < 0) return { found: false, ended: false, next: false, reply: '', note: '' };
  const end = Number(list[idx].endAt) || 0, after = list.slice(idx + 1);
  const mine = end ? after.filter(x => !(Number(x?.at) > end)) : after;
  const last = k => mine.filter(x => x?.k === k).map(x => String(x.text || '').trim()).filter(Boolean).pop() || '';
  return { found: true, ended: !!end, next: !!end && after.some(x => x?.k === 'me' && Number(x.endAt || 0) !== end), reply: last('ai'), note: last('note') };
}
