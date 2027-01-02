// 从对话条目里取某一句（开头是 mark 的那条「我」）那一轮的回话：跨对话、定时任务都用这一份。
// 那一轮完没完只看会话记在那句上的 endAt（session.mjs）：后面又出现一句「我」可能只是插话，这一轮还在跑。
// 对方正忙时送到的先排着（queued），轮到它才送，记着开始的时刻（startAt）：在那之前屏上的话是答别人的，不算它的。
// broke：这一轮不是做完的（'stop' 被停下、'error' 出错），reply 只是断之前说到的，不是结论。
// 回 { found, ended, queued, next, broke, reply, note }（完了的另带 end：完的时刻）：reply 是这一轮最后一条回话；note 是这一轮最后一条说明；next 是已经轮到后面的话了
export function turnReply(items, mark) {
  const list = Array.isArray(items) ? items : [];
  const idx = list.findLastIndex(x => x?.k === 'me' && String(x.text || '').startsWith(mark));
  if (idx < 0) return { found: false, ended: false, queued: false, next: false, broke: '', reply: '', note: '' };
  if (list[idx].queued) return { found: true, ended: false, queued: true, next: false, broke: '', reply: '', note: '' };
  const end = Number(list[idx].endAt) || 0, begin = Number(list[idx].startAt) || 0, after = list.slice(idx + 1);
  const mine = after.filter(x => !(end && Number(x?.at) > end) && !(begin && Number(x?.at) < begin));
  const last = k => mine.filter(x => x?.k === k).map(x => String(x.text || '').trim()).filter(Boolean).pop() || '';
  return { found: true, ended: !!end, end, queued: false, next: !!end && after.some(x => x?.k === 'me' && Number(x.endAt || 0) !== end), broke: (end && list[idx].broke) || '', reply: last('ai'), note: last('note') };
}
