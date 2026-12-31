// 测试四类里某一次的详情（测试页面点柱子在外壳弹窗里打开）：总的结果，没过的用例，各步，审核、模拟找到的问题（自己修了的、待议的）
import { isManualTier, issuesFoundLabel } from './summary.js';

const $ = id => document.getElementById(id);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const T = s => (window.catboxT ? window.catboxT(s) : s);
new BroadcastChannel('catbox-theme').onmessage = () => { $('theme').href = `/theme.css?t=${Date.now()}`; };
const q = new URLSearchParams(location.search);
const durText = ms => { const s = Math.round((ms || 0) / 1000); if (s < 60) return `${s}s`; if (s < 3600) return `${Math.floor(s / 60)}m ${s % 60}s`; return `${Math.floor(s / 3600)}h ${Math.round((s % 3600) / 60)}m`; };
const pad2 = n => String(n).padStart(2, '0');
const whenText = t => { const d = new Date(t); return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`; };

// 一组列表：每行 [圆点, 说明, 右边的小字]，下面可以带一段备注；用户内容不翻译
function list(title, rows) {
  if (!rows.length) return [];
  const ul = el('ul', 'run-list');
  for (const r of rows) {
    const li = el('li');
    const what = el('span', 'what', r.what); what.translate = false;
    li.append(el('span', `dot ${r.tone || ''}`), what, el('span', 'mute mono', r.side || ''));
    if (r.note) { const n = el('div', 'note', r.note); n.translate = false; li.append(n); }
    ul.append(li);
  }
  return [el('div', 'run-sec', title), ul];
}

const BUG = { fixed: ['已修', 'ok'], todo: ['待办', 'warn'], triage: ['待议', 'bad'] };
function draw(r) {
  const box = $('run'); box.textContent = '';
  const sum = el('div', 'run-sum');
  const automaticRelease = r.tier?.id === 'tester' && Array.isArray(r.groups);
  const manual = isManualTier(r.tier?.id) && !automaticRelease;
  sum.append(el('span', 'mono', whenText(r.at)), el('span', 'mono', durText(r.durationMs)));
  if (r.running) sum.append(el('span', 'tag', T('正在跑')));
  if (automaticRelease) sum.append(el('span', 'tag', T('自动验收')));
  if (manual) sum.append(el('span', 'tag', T(issuesFoundLabel(Array.isArray(r.bugs) ? r.bugs.length : null))));
  else if (!r.running) sum.append(el('span', `tag ${r.ok ? 'ok' : 'bad'}`, r.ok ? `${r.pass} ${T('通过')}` : `${r.fail} ${T('失败')}`));
  if (!manual && r.skipped) sum.append(el('span', 'mute', `${r.skipped} ${T('跳过')}`));
  if (r.partial) sum.append(el('span', 'tag', T('只跑了一部分')));
  if (r.stamp) { const s = el('span', 'mute mono', r.stamp); s.translate = false; sum.append(s); }
  if (r.coverage) sum.append(el('span', 'mute', `${T('覆盖率')} ${r.coverage.line}%`));
  if (Number.isInteger(r.commitsSinceRun)) sum.append(el('span', 'mute', T(`本次测试后新增 ${r.commitsSinceRun} 条提交`)));
  box.append(sum);
  // 正在跑时：正在测的几项
  if (r.doing?.length) box.append(...list(T('正在测'), r.doing.map(n => ({ what: T(n), tone: 'warn' }))));
  // 审核、模拟：找到的问题
  if (Array.isArray(r.bugs)) box.append(...list(T('找到的问题'), r.bugs.map(b => ({ what: b.title, tone: (BUG[b.status] || [])[1], side: T((BUG[b.status] || [b.status])[0] || ''), note: [b.detail, b.commit].filter(Boolean).join('\n') }))));
  // 审核、模拟的各项、推送档的各步
  const steps = r.items || r.steps;
  if (Array.isArray(steps)) box.append(...list(T(r.items ? '测了哪些' : '各步'), steps.map(s => ({ what: T(s.name), tone: s.skipped ? '' : s.ok ? 'ok' : 'bad', side: s.durationMs != null ? durText(s.durationMs) : '', note: s.note ? T(s.note) : '' }))));
  // 推送档记得住没过的是哪几条就列到条，不然列到步
  const failures = (r.steps || []).flatMap(s => (s.failures || []).map(f => ({ what: f.name, tone: 'bad', side: T(s.name), note: [f.at, f.why, s.rerun].filter(Boolean).join('\n') })));
  if (failures.length) box.append(...list(T('没过的'), failures));
  else if (r.failed?.length && !r.failedCases) box.append(...list(T('没过的'), r.failed.map(n => ({ what: T(n), tone: 'bad' }))));
  if (r.failedCases?.length) box.append(...list(T('没过的'), r.failedCases.map(c => ({ what: c.name, tone: 'bad', side: c.push ? T('推送档') : durText(c.ms) }))));
  if (r.extra) box.append(...list(T('跟着跑的推送档测试（不计时）'), r.extra.files.map(f => ({ what: f, tone: r.extra.ok ? 'ok' : 'bad' }))));
  if (r.slowest?.length) box.append(...list(T('最慢的几条'), r.slowest.map(c => ({ what: c.name, side: durText(c.ms) }))));
}

const url = `/api/dev/test-run?tier=${encodeURIComponent(q.get('tier') || '')}&at=${encodeURIComponent(q.get('at') || '')}${q.get('id') ? `&id=${encodeURIComponent(q.get('id'))}` : ''}`;
let timer = null, loading = false, lastRunning = false;
async function load() {
  if (loading) return;
  loading = true;
  try {
    const res = await fetch(url).catch(() => null);
    const r = res?.ok ? await res.json().catch(() => null) : null;
    if (r) {
      lastRunning = !!r.running;
      draw(r);
      clearTimeout(timer);
      if (lastRunning) timer = setTimeout(load, 4000);
    } else if (!document.querySelector('.run-sum')) {
      // 真没有这一次（404）才说没有；连不上说没连上，不当成「没有」
      $('run').replaceChildren(el('div', 'empty', T(res?.status === 404 ? '没有这一次的记录' : '没连上，稍后再试')));
    } else if (lastRunning) {
      clearTimeout(timer);
      timer = setTimeout(load, 4000);
    }
  } finally { loading = false; }
}
if ('BroadcastChannel' in window && window.parent !== window) {
  new BroadcastChannel('catbox-events').addEventListener('message', e => { if (e.data?.topic === 'tests') void load(); });
}
void load();
