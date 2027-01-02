// 推送、上线之后的复盘：从各次测试和发布的记录里算这一轮——来回几趟、没过在哪、时间花在哪、跟平时比怎样。
// 只算事实，不下结论；结论由做这件事的 Agent 写（技能 catbox-test-push「复盘」），用 bin/retro.mjs 存下，下一轮带出来对照。
const MIN = 60e3;
const median = l => { const s = [...l].sort((a, b) => a - b); return s.length ? s[Math.floor((s.length - 1) / 2)] : 0; };
const end = r => r.at + (r.durationMs || 0);
// 没真跑的一步：同样的代码过了，直接认
const reused = s => s.ok && /已经测过、全过/.test(s.note || '');
const real = r => (r.steps || []).some(s => !reused(s) && !s.skipped);

// 一轮 = 上一次全过之后，到这一次全过（含）；runs 新的在前，只跑几步的不算一趟
export function roundsOf(runs) {
  const out = [];
  for (const r of [...runs].filter(x => !x.partial && x.at).sort((a, b) => a.at - b.at)) {
    if (!out.length || out.at(-1).done) out.push({ tries: [], done: false });
    const now = out.at(-1); now.tries.push(r); now.done = !!r.ok;
  }
  return out.reverse();
}
export function roundFacts(runs, { recent = 20 } = {}) {
  const rounds = roundsOf(runs), now = rounds[0];
  if (!now) return null;
  const { tries } = now, last = tries.at(-1), before = rounds.slice(1, 1 + recent).filter(x => x.done);
  const miss = r => (r.steps || []).filter(s => !s.ok && !s.skipped);
  const failed = tries.filter(r => !r.ok).map(r => ({ at: r.at, ms: r.durationMs || 0, steps: miss(r).map(s => ({ id: s.id, name: s.name, note: s.note || '', tests: (s.failures || []).map(f => f.name) })) }));
  const count = new Map(), steps = new Map();
  for (const t of failed) {
    for (const s of t.steps) steps.set(s.name, (steps.get(s.name) || 0) + 1);
    for (const n of new Set(t.steps.flatMap(s => s.tests))) count.set(n, (count.get(n) || 0) + 1);
  }
  const cost = (last.steps || []).filter(s => s.durationMs > MIN / 2 && !reused(s)).map(s => ({ name: s.name, ms: s.durationMs })).sort((a, b) => b.ms - a.ms);
  return {
    done: now.done, tries: tries.length, from: tries[0].at, to: end(last), testMs: tries.reduce((n, r) => n + (r.durationMs || 0), 0), lastMs: last.durationMs || 0,
    failed, failedSteps: [...steps].sort((a, b) => b[1] - a[1]), onlyWindows: failed.filter(t => t.steps.length && t.steps.every(s => s.id === 'windows')).length,
    repeated: [...count].filter(([, n]) => n > 1).sort((a, b) => b[1] - a[1]), cost,
    usual: { rounds: before.length, tries: median(before.map(x => x.tries.length)), firstPass: before.filter(x => x.tries.length === 1).length, lastMs: median(before.map(x => x.tries.at(-1)).filter(real).map(r => r.durationMs || 0)) },
    head: last.head || last.commit || '', prevHead: rounds.slice(1).find(x => x.done)?.tries.at(-1).head || rounds.slice(1).find(x => x.done)?.tries.at(-1).commit || '',
  };
}

const mins = ms => (ms < 90e3 ? `${Math.max(1, Math.round(ms / 1000))} 秒` : ms < 90 * MIN ? `${Math.round(ms / MIN)} 分钟` : `${(ms / 3600e3).toFixed(1)} 小时`);
const clock = t => { const d = new Date(t), p = n => String(n).padStart(2, '0'); return `${d.getMonth() + 1}/${d.getDate()} ${p(d.getHours())}:${p(d.getMinutes())}`; };
const cutName = s => (s.length > 44 ? `${s.slice(0, 43)}…` : s);
const short = (l, n = 3) => `${l.slice(0, n).map(cutName).join('；')}${l.length > n ? ` 等 ${l.length} 条` : ''}`;
export function roundText(f, what) {
  const u = f.usual, out = [`${what}：跑了 ${f.tries} 趟${f.done ? '才全过' : '，还没全过'}，从头到尾 ${mins(f.to - f.from)}，其中机器在测 ${mins(f.testMs)}${u.rounds ? `（前 ${u.rounds} 轮：一趟就过的 ${u.firstPass} 轮，通常 ${u.tries} 趟）` : ''}`.replace('跑了 1 趟才全过', '一趟就过')];
  for (const t of f.failed) out.push(`  ${clock(t.at)} 没过（${mins(t.ms)}）：${t.steps.map(s => `${s.name}${s.tests.length ? `——${short(s.tests)}` : s.note ? `——${s.note.slice(0, 80)}` : ''}`).join('；') || '原因没记下'}`);
  if (f.onlyWindows) out.push(`  只挂在 Windows 上的 ${f.onlyWindows} 趟`);
  if (f.repeated.length) out.push(`  同一条没过好几趟：${short(f.repeated.map(([n, k]) => `（${k} 趟）${n}`))}`);
  if (f.cost.length) out.push(`  最后一趟 ${mins(f.lastMs)}${u.lastMs ? `（通常 ${mins(u.lastMs)}）` : ''}，最久的：${f.cost.slice(0, 3).map(s => `${s.name} ${mins(s.ms)}`).join('、')}`);
  return out;
}

// 发布（release.mjs publish --yes）一次一条：[{ at, durationMs, ok, why, repos, stages: [{ name, ms }] }]，新的在前
export function publishText(runs) {
  const all = runs.slice().sort((a, b) => a.at - b.at), i = all.findLastIndex((r, k) => r.ok && k < all.length - 1), now = all.slice(i + 1);
  if (!now.length) return [];
  const last = now.at(-1), past = all.slice(0, i + 1).filter(r => r.ok).slice(-10);
  const out = [`发布：跑了 ${now.length} 次${last.ok ? '，发出去了' : '，还没发成'}，共 ${mins(now.reduce((n, r) => n + r.durationMs, 0))}${past.length ? `（通常一次 ${mins(median(past.map(r => r.durationMs)))}）` : ''}`];
  for (const r of now.filter(x => !x.ok)) out.push(`  ${clock(r.at)} 没成（${mins(r.durationMs)}）：${String(r.why || '').split('\n')[0].slice(0, 160)}`);
  if (last.stages?.length) out.push(`  最后一次各段：${last.stages.map(s => `${s.name} ${mins(s.ms)}`).join('、')}`);
  return out;
}
// 上一轮发布之后的导出测试才算这一轮的
export const since = (runs, publishes) => { const ok = publishes.filter(r => r.ok).sort((a, b) => b.at - a.at); return ok[1] ? runs.filter(r => r.at > ok[1].at) : runs; };
