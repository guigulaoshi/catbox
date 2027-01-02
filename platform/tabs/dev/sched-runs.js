// 「任务」页周期性定时的执行情况：点一栏的抬头，弹出这一栏最近几轮，每轮里各条用了多久、成没成；点一条的名字，弹出它自己最近几次。
// 数据：GET /api/schedules/runs?id=（core/schedules.mjs 留着的每条最近 20 次）
import { atText } from './sched.js';
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const raw = e => { e.translate = false; return e; };
const T = s => (window.catboxT ? window.catboxT(s) : s);
const ROUNDS = 7;   // 一栏最多列几轮
const pad2 = n => String(n).padStart(2, '0');

export function tookText(ms) {
  const s = Math.max(1, Math.round(ms / 1000)), m = Math.floor(s / 60), h = Math.floor(m / 60);
  if (!m) return `${s} 秒`;
  if (!h) return s % 60 ? `${m} 分 ${s % 60} 秒` : `${m} 分`;
  return m % 60 ? `${h} 小时 ${m % 60} 分` : `${h} 小时`;
}
// 这一次算哪一轮：每晚的按天，每日三次的按天加第几个钟点，每周的按周（周六算头一天，周五晚 12 点那轮打头），每月的按月，更密的按小时；别的各算各的
function roundOf(kind, when, at) {
  const d = new Date(at), day = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  if (kind === 'nightly') return day;
  if (kind === 'weekly') { d.setDate(d.getDate() - ((d.getDay() + 1) % 7)); return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`; }
  if (kind === 'monthly') return day.slice(0, 7);
  if (kind === 'hourly') return `${day} ${pad2(d.getHours())}`;
  if (kind === 'thrice') {
    const hours = (/^\d+ (\d+,\d+,\d+) /.exec(when)?.[1] || '5,11,16').split(',').map(Number).sort((a, b) => a - b);
    return `${day} ${hours.filter(h => h <= d.getHours()).length}`;
  }
  return String(at);
}
// 一栏的最近几轮，新的在前：[{ at, took, rows: [{ task, ...一次 }] }]；轮里照跑的先后
export function roundsOf(kind, tasks, runs) {
  const by = new Map();
  for (const task of tasks) for (const run of runs[`${task.owner}/${task.id}`] || []) {
    const key = roundOf(kind, task.when, run.at);
    if (!by.has(key)) by.set(key, []);
    by.get(key).push({ task, ...run });
  }
  return [...by.values()].map(rows => {
    rows.sort((a, b) => a.at - b.at);
    return { at: rows[0].at, took: rows.reduce((n, x) => n + lasted(x), 0), rows };
  }).sort((a, b) => b.at - a.at).slice(0, ROUNDS);
}
const lasted = x => (x.end > x.at ? x.end - x.at : 0);

let pop = null, openY = 0, asked = 0;
function box() {
  if (pop) return pop;
  pop = el('div', 'schedpop'); pop.popover = 'auto'; pop.setAttribute('role', 'dialog');
  document.body.append(pop);
  // 页面滚开了就收；点之前那一下滚动的事件晚到，位置没再动的不算
  addEventListener('scroll', () => { if (pop.matches(':popover-open') && Math.abs(scrollY - openY) > 4) pop.hidePopover(); }, { passive: true });
  return pop;
}
// 贴着点的那处下面放，放不下就放上面，左右不出屏幕
function place(from) {
  const w = pop.offsetWidth, h = pop.offsetHeight, below = from.bottom + 6, above = from.top - 6 - h;
  pop.style.left = `${Math.max(12, Math.min(innerWidth - w - 12, from.left))}px`;
  pop.style.top = `${below + h <= innerHeight - 12 ? below : above >= 12 ? above : Math.max(12, innerHeight - 12 - h)}px`;
}
// 一次：灯、名字（或时刻）、长条、用时；没成的下面写原因
function line(run, name, most, note) {
  const r = el('div', 'schedrun'); r.dataset.ok = String(run.ok);
  const bar = el('i', 'schedbar'), fill = el('i'); fill.style.width = `${most ? (lasted(run) / most) * 100 : 0}%`; bar.append(fill);
  r.append(el('span', 'lamp'), name, bar, el('span', 'schedtook', lasted(run) ? tookText(lasted(run)) : run.ok ? '—' : '没跑成'));
  r.querySelector('.lamp').title = T(run.ok ? '成功' : '没成');
  if (note && run.summary) r.append(raw(el('p', '', T(run.summary))));
  return r;
}

export async function openRuns(anchor, { id, kind, title, tasks, nameOf }) {
  const from = anchor.getBoundingClientRect(), p = box(), seq = ++asked;
  const head = el('div', 'schedpop-h'); head.append(raw(el('b', '', kind === 'one' ? title : T(title))));
  const body = el('div', 'schedpop-b'); body.append(el('div', 'cb-loading'));
  p.setAttribute('aria-label', head.textContent);
  p.replaceChildren(head, body); p.showPopover(); openY = scrollY; place(from);
  const got = await fetch(`/api/schedules/runs?id=${encodeURIComponent(id)}`).then(r => (r.ok ? r.json() : null)).catch(() => null);
  if (seq !== asked || !p.matches(':popover-open')) return;
  const say = text => { body.replaceChildren(el('p', 'schedpop-none', text)); place(from); };
  if (!got?.runs) return say('没连上，稍后再试');
  if (kind === 'one') {
    const t = tasks[0], runs = got.runs[`${t.owner}/${t.id}`] || [], times = runs.map(lasted).filter(Boolean), most = Math.max(0, ...times);
    if (!runs.length) return say('还没跑过');
    const sum = el('div', 'schedpop-sum');
    sum.append(el('span', '', `最近 ${runs.length} 次，成了 ${runs.filter(x => x.ok).length} 次`), ...(times.length ? [el('span', '', `平均用 ${tookText(times.reduce((a, b) => a + b, 0) / times.length)}`)] : []));
    head.append(sum);
    body.replaceChildren(...runs.map(x => line(x, el('span', 'schedname', atText(x.at)), most, true)));
  } else {
    const rounds = roundsOf(kind, tasks, got.runs), most = Math.max(0, ...rounds.flatMap(x => x.rows.map(lasted)));
    if (!rounds.length) return say('还没跑过');
    body.replaceChildren(...rounds.map(x => {
      const s = el('section'), h = el('h4'), bad = x.rows.filter(y => !y.ok).length;
      h.append(el('span', '', atText(x.at)), ...(bad ? [el('em', '', `${bad} 件没成`)] : []), ...(x.rows.length > 1 && x.took ? [el('small', '', `共 ${tookText(x.rows.reduce((n, y) => n + (lasted(y) ? Math.max(1, Math.round(lasted(y) / 1000)) * 1000 : 0), 0))}`)] : []));
      s.append(h, ...x.rows.map(y => line(y, raw(el('span', 'schedname', nameOf(y.task))), most, !y.ok)));
      return s;
    }));
  }
  place(from);
}
