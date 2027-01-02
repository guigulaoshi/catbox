// 定时任务谁先谁后：主服务（core/schedules.mjs）和「任务」页（tabs/dev/sched.js）共用这一份，页面上看到的就是照跑的
// 拖过的写在 order 里，小的先
const has = t => t.order != null && t.order !== '' && Number.isFinite(Number(t.order));
const orderOf = t => (has(t) ? Number(t.order) : 100), keyOf = t => t.key || `${t.owner}/${t.id}`;
// 排队跑的：没写 order 的算 100，一样的按「对话/任务」
export const byOrder = (a, b) => orderOf(a) - orderOf(b) || (keyOf(a) < keyOf(b) ? -1 : keyOf(a) > keyOf(b) ? 1 : 0);
// 一次性提醒的时刻；不是一次性的回 0
export const onceAt = when => { const m = String(when || '').trim().match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})$/); return m ? new Date(+m[1], m[2] - 1, +m[3], +m[4], +m[5]).getTime() : 0; };
// 一次性提醒：谁先到谁在前；拖过的照拖的，没拖过的（后来新加的）按时间插在头一个比它晚的前面
export function onceOrder(tasks) {
  const at = t => onceAt(t.when), out = tasks.filter(has).sort(byOrder);
  for (const t of tasks.filter(x => !has(x)).sort((a, b) => at(a) - at(b) || byOrder(a, b))) {
    const i = out.findIndex(x => at(x) > at(t));
    out.splice(i < 0 ? out.length : i, 0, t);
  }
  return out;
}
