// 这段对话在后台等着的东西（对话页输入框上面那一行用）：它正在跑的测试（tests-live.json）、挂着的后台命令 / Monitor / 工作流、派出去的子 Agent、
// 在后台起的别家命令行、定好的回来时间和独享资源排队。
// GET /api/chat/waiting?id=<对话> → { items: [{ kind: 'test' | 'job' | 'agent' | 'wake' | 'lock', name, task, file?, chat? }] }
// GET /api/chat/waiting/detail?id=<对话> → { items: [...] }（带每一步详情、已跑多久、测试各步、命令末尾日志等，供点击底条后的弹窗展示）
// 只算这段对话自己的，下级对话的不算（它们有自己的对话页）。
import { open } from 'node:fs/promises';
import { toolLabel } from '../lib/agent/transcript.mjs';

const LOG_TAIL_MAX = 16 * 1024;
const TRACE_TAIL_MAX = 256 * 1024;
const MAX_STEPS = 30;
const cut = (s, n = 120) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? `${s.slice(0, n - 1)}…` : s; };
const unquote = v => {
  if (typeof v !== 'string') return String(v ?? '');
  try { const x = JSON.parse(v); return typeof x === 'string' ? x : v; } catch { return v; }
};

async function readTail(file, maxBytes) {
  if (!file) return '';
  let fh;
  try {
    fh = await open(file, 'r');
    const { size } = await fh.stat();
    if (!size) return '';
    const start = Math.max(0, size - maxBytes);
    const len = size - start;
    const buf = Buffer.alloc(len);
    const { bytesRead } = await fh.read(buf, 0, len, start);
    let text = buf.subarray(0, bytesRead).toString('utf8');
    if (start > 0) {
      const nl = text.indexOf('\n');
      if (nl >= 0) text = text.slice(nl + 1);
    }
    return text;
  } catch { return ''; }
  finally { await fh?.close().catch(() => {}); }
}

function summarizeCall(name, rawArgs = {}) {
  const args = {};
  for (const [k, v] of Object.entries(rawArgs || {})) args[k] = typeof v === 'string' ? unquote(v) : v;
  const pick = args.toolSummary || args.Description || args.Prompt || args.Path || args.CommandLine || args.command || args.file_path || args.pattern || args.query || args.url || '';
  if (pick) return `${name}: ${cut(pick, 90)}`;
  const lbl = toolLabel(name, args);
  return cut(lbl || name, 90);
}

// 从 Antigravity 或 Claude 子 Agent 的 jsonl 轨迹中解析步数、每一步做了什么、最新回复摘要
export function parseAgentTrace(text, kind = '') {
  const steps = [];
  let totalSteps = 0;
  let latestText = '';
  let model = '';
  for (const line of String(text || '').split('\n')) {
    if (!line.trim()) continue;
    let j; try { j = JSON.parse(line); } catch { continue; }
    // Antigravity transcript.jsonl
    if (j?.type === 'PLANNER_RESPONSE' || kind === 'antigravity') {
      if (j?.model && !model) model = String(j.model);
      const at = Date.parse(j.created_at || '') || 0;
      const calls = Array.isArray(j.tool_calls) ? j.tool_calls : [];
      if (calls.length) {
        for (const c of calls) {
          totalSteps++;
          const st = String(j.status || '').toUpperCase();
          steps.push({
            step: totalSteps,
            tool: String(c.name || ''),
            detail: summarizeCall(String(c.name || 'tool'), c.args || c.arguments || {}),
            status: st === 'ERROR' ? 'error' : st === 'DONE' ? 'done' : 'run',
            at,
          });
        }
      }
      if (typeof j.content === 'string' && j.content.trim()) {
        latestText = cut(j.content, 360);
      } else if (typeof j.thinking === 'string' && j.thinking.trim() && !latestText) {
        latestText = cut(j.thinking, 260);
      }
      continue;
    }
    // Claude subagent agent-*.jsonl
    if (j?.type === 'assistant' && Array.isArray(j?.message?.content)) {
      if (j.message?.model && !model) model = String(j.message.model);
      const at = Date.parse(j.timestamp || '') || 0;
      for (const b of j.message.content) {
        if (b?.type === 'tool_use') {
          totalSteps++;
          steps.push({
            step: totalSteps,
            tool: String(b.name || ''),
            detail: cut(toolLabel(b.name, b.input || {}) || b.name || '', 90),
            status: 'done',
            at,
          });
        } else if (b?.type === 'text' && typeof b.text === 'string' && b.text.trim()) {
          latestText = cut(b.text, 360);
        }
      }
    }
  }
  return { totalSteps, steps: steps.slice(-MAX_STEPS), latestText, model };
}

function testItem(key, rec) {
  const doing = (Array.isArray(rec?.doing) ? rec.doing : []).map(String).filter(Boolean);
  if (key === 'commit') return { kind: 'test', name: '提交档', task: doing.join('、') };
  if (key === 'push') return { kind: 'test', name: '推送档', task: doing.join('、') };
  const tpl = /^tpl:([^:]+):(commit|push)$/.exec(key);
  if (tpl) return { kind: 'test', name: tpl[2] === 'push' ? '推送档' : '提交档', task: [tpl[1], ...doing].filter(Boolean).join(' · ') };
  return { kind: 'test', name: '', task: doing.join('、') };
}

function testDetail(key, rec, id, now, expectMs = 0) {
  const base = testItem(key, rec);
  const doing = (Array.isArray(rec?.doing) ? rec.doing : []).map(String).filter(Boolean);
  const steps = Array.isArray(rec?.steps) ? rec.steps.map(s => ({
    name: String(s?.name || ''),
    ok: !!s?.ok,
    skipped: !!s?.skipped,
    durationMs: s?.durationMs != null ? Number(s.durationMs) : null,
    note: String(s?.note || ''),
  })) : [];
  const tpl = /^tpl:([^:]+):(commit|push)$/.exec(key);
  const tier = tpl ? tpl[2] : (key === 'commit' || key === 'push' ? key : '');
  const at = Number(rec?.at) || 0;
  const runUrl = tier && at
    ? `/raw/catbox/tabs/dev/run.html?tier=${encodeURIComponent(tier)}&at=${encodeURIComponent(at)}${id && id !== 'catbox' ? `&id=${encodeURIComponent(id)}` : ''}`
    : '';
  return {
    ...base,
    id: `test:${key}`,
    tier,
    at,
    elapsedMs: at ? Math.max(0, now - at) : 0,
    doing,
    steps,
    // 这一档平时要多久（最近几次跑全的中位数）：页面拿它估还要多久
    ...(expectMs > 0 ? { expectMs } : {}),
    ...(runUrl ? { runUrl } : {}),
  };
}

// 汇总对话自己发起的后台任务、测试和资源排队。
// 在排队等独享资源（core/locks.mjs 的 waits()，占着的那段带上对话名 holder.name）：[{ chat, name, holder }]，等的是谁占着的哪个资源
const lockItems = (locks, id) => (locks || []).filter(w => w.chat === id).map(w => ({ kind: 'lock', name: w.name, task: w.holder ? [w.holder.name || w.holder.chat || '别的进程', w.holder.what].filter(Boolean).join(' · ') : '', ...(w.holder?.chat ? { chat: w.holder.chat } : {}) }));
const extraItems = (extra, id) => (extra || []).filter(x => x?.chat === id).map(x => ({ kind: x.kind || 'job', name: x.name || '后台任务', task: x.task || '', ...(x.file ? { file: x.file } : {}) }));
export function waitingOf(nodes, id, liveTests = {}, locks = [], extra = []) {
  const byId = new Map(nodes.map(n => [n.id, n]));
  // 顺着 parent 往上找到派它的那段对话
  const owner = n => { for (let k = 0, x = n; x && k < 20; k++) { if (x.kind === 'talk') return x.id; x = byId.get(x.parent); } return ''; };
  const items = [];
  for (const [key, rec] of Object.entries(liveTests || {})) {
    if (rec?.chat === id) items.push(testItem(key, rec));
  }
  for (const n of nodes) {
    if (n.kind === 'talk' || owner(n) !== id) continue;
    items.push(n.phase === 'wait'
      ? { kind: 'wake', name: '', task: /\d\d:\d\d/.exec(n.task || '')?.[0] || '' }
      : { kind: n.kind, name: n.name || '', task: n.task || '', ...(n.out ? { file: n.out } : {}) });
  }
  items.push(...lockItems(locks, id));
  items.push(...extraItems(extra, id));
  return items;
}

const FG_AGENT_NAMES = { antigravity: 'Antigravity', claude: 'Claude', codex: 'Codex', goose: 'Goose' };

// 从当前对话快照（/api/agent/snapshot）提取前台这一轮正在干什么与已执行的步骤
export function foregroundOf(snap, now = Date.now()) {
  if (!snap || (snap.phase !== 'run' && snap.phase !== 'ask')) return null;
  const list = Array.isArray(snap.items) ? snap.items : [];
  let start = 0;
  for (let i = list.length - 1; i >= 0; i--) if (list[i]?.k === 'me') { start = i + 1; break; }
  const turn = list.slice(start);
  // 这一轮是在做哪件事：开这一轮的那句话
  const ask = start > 0 ? cut(String(list[start - 1]?.text || ''), 400) : '';
  const steps = [];
  let totalSteps = 0;
  let latestText = '';
  let lastKind = '';
  for (const it of turn) {
    if (!it) continue;
    lastKind = it.k || lastKind;
    if (it.k === 'tools' && Array.isArray(it.list)) {
      const base = totalSteps;
      totalSteps += Math.max(Number(it.n) || 0, it.list.length);
      it.list.forEach((raw, idx) => {
        const s = cut(String(raw || ''), 90);
        const at = Array.isArray(it.ats)
          ? Number(it.ats[idx]) || 0
          : (idx === it.list.length - 1 ? Number(it.at) || 0 : 0);
        if (s) steps.push({ step: base + idx + 1, tool: '', detail: s, status: 'done', at });
      });
    } else if (it.k === 'ai' && typeof it.text === 'string' && it.text.trim()) {
      latestText = cut(it.text, 360);
    }
  }
  if (steps.length && snap.phase === 'run' && lastKind === 'tools') steps[steps.length - 1].status = 'run';
  const task = snap.phase === 'ask'
    ? '等你回答'
    : (lastKind === 'tools' && steps.length) ? steps[steps.length - 1].detail
      : (lastKind === 'ai' && latestText) ? '正在回复'
        : '思考中…';
  const runAt = Number(snap.runAt) || 0;
  return {
    id: 'fg',
    kind: 'fg',
    agent: snap.agent || '',
    name: FG_AGENT_NAMES[snap.agent] || snap.agent || '正在做',
    task,
    at: runAt,
    elapsedMs: runAt ? Math.max(0, now - runAt) : 0,
    totalSteps,
    steps: steps.slice(-MAX_STEPS),
    latestText,
    ...(ask ? { ask } : {}),
  };
}

// 前台与后台运行详情（供点击底条后的弹窗展示：前台当前轮步数、后台步骤轨迹、命令实时日志、测试进度、耗时等）
// brief：只要概况（任务页轮询用）：不带命令日志末尾，步骤只留最后一步
export async function waitingDetail({ nodes = [], id = '', liveTests = {}, now = Date.now(), fg = null, expect = null, brief = false, locks = [], extra = [] }) {
  const byId = new Map(nodes.map(n => [n.id, n]));
  const owner = n => { for (let k = 0, x = n; x && k < 20; k++) { if (x.kind === 'talk') return x.id; x = byId.get(x.parent); } return ''; };
  const items = [];
  const fgItem = foregroundOf(fg, now);
  if (fgItem) items.push(fgItem);
  for (const [key, rec] of Object.entries(liveTests || {})) {
    if (rec?.chat === id) { const t = testDetail(key, rec, id, now); if (expect && t.tier) t.expectMs = Number(await expect(t.tier, key)) || 0; if (!t.expectMs) delete t.expectMs; items.push(t); }
  }
  for (const n of nodes) {
    if (n.kind === 'talk' || owner(n) !== id) continue;
    const at = Number(n.at) || 0;
    if (n.phase === 'wait') {
      items.push({
        id: n.id || `wake:${at}`,
        kind: 'wake',
        name: '定时回来',
        task: /\d\d:\d\d/.exec(n.task || '')?.[0] || n.task || '',
        until: at,
        remainingMs: at ? Math.max(0, at - now) : 0,
      });
      continue;
    }
    if (n.kind === 'agent') {
      const trace = n.file ? parseAgentTrace(await readTail(n.file, TRACE_TAIL_MAX), n.agent || '') : { totalSteps: 0, steps: [], latestText: '', model: '' };
      items.push({
        id: n.id || '',
        kind: 'agent',
        agent: n.agent || '',
        name: n.name || '子 Agent',
        task: n.task || '',
        model: n.model || trace.model || '',
        at,
        elapsedMs: at ? Math.max(0, now - at) : 0,
        step: n.step || trace.steps.at(-1)?.detail || '',
        totalSteps: trace.totalSteps,
        steps: trace.steps,
        latestText: trace.latestText,
      });
      continue;
    }
    const logTail = n.out && !brief ? await readTail(n.out, LOG_TAIL_MAX) : '';
    items.push({
      id: n.id || '',
      kind: n.kind || 'job',
      name: n.name || '后台命令',
      task: n.task || '',
      at,
      elapsedMs: at ? Math.max(0, now - at) : 0,
      ...(n.out ? { file: n.out } : {}),
      ...(logTail ? { logTail } : {}),
    });
  }
  items.push(...lockItems(locks, id));
  for (const x of (extra || [])) {
    if (x?.chat !== id) continue;
    const at = Number(x.at) || 0;
    const logTail = x.file && !brief ? await readTail(x.file, LOG_TAIL_MAX) : '';
    items.push({
      id: x.id || `extra:${x.task || at}`,
      kind: x.kind || 'job',
      name: x.name || '后台任务',
      task: x.task || '',
      at,
      elapsedMs: at ? Math.max(0, now - at) : 0,
      ...(x.file ? { file: x.file } : {}),
      ...(logTail ? { logTail } : {}),
    });
  }
  if (brief) for (const it of items) if (Array.isArray(it.steps)) it.steps = it.steps.slice(-1);
  return items;
}

// 在后台还等着东西的对话（正在跑的测试、后台命令、Monitor、子 Agent、定好的回来时间；等别的对话回话的不算）：这些对话不算闲，它起的临时进程不按闲收
export function waitingTalks(nodes, liveTests = {}) {
  const out = new Set(nodes.filter(n => n.kind === 'talk').map(n => n.id).filter(id => waitingOf(nodes, id).length));
  for (const rec of Object.values(liveTests || {})) if (rec?.chat) out.add(rec.chat);
  return out;
}

// 本对话的后台任务、测试和资源排队驱动左栏状态。
export function busyInBackground(nodes, liveTests = {}, locks = [], extra = []) {
  const out = waitingTalks(nodes, liveTests);
  for (const w of locks) if (w.chat) out.add(w.chat);
  for (const x of extra) if (x?.chat) out.add(x.chat);
  return out;
}

// expect(tier, key)：这一档测试平时要多久（毫秒，不知道给 0）；keep()：把各对话在后台等什么当场记下来（重启对话服务前叫，core/bg-resume.mjs）
export function createWaiting({ cluster, liveTests = () => ({}), term = null, expect = null, locks = () => [], extra = () => [], keep = null }) {
  async function handle({ req, url, send }) {
    if (req.method === 'POST' && url.pathname === '/api/chat/waiting/keep' && keep) { const ok = await keep().then(() => true, () => false); send(ok ? 200 : 503, { ok }); return true; }
    if (req.method !== 'GET') return false;
    if (url.pathname === '/api/chat/waiting') {
      const id = url.searchParams.get('id') || '';
      if (!id) { send(400, { error: '缺对话编号' }); return true; }
      // 进程表没拿到：说不知道，不说成没活（问的一方据此决定收不收对话）
      const snap = await cluster.snapshot(id).catch(() => null);
      if (!snap) { send(503, { error: '暂时查不到后台在做什么' }); return true; }
      send(200, { items: waitingOf(snap.nodes, id, liveTests(), await locks(), extra()) });
      return true;
    }
    if (url.pathname === '/api/chat/waiting/detail') {
      const id = url.searchParams.get('id') || '';
      if (!id) { send(400, { error: '缺对话编号' }); return true; }
      const [snap, fg] = await Promise.all([
        cluster.snapshot(id).catch(() => null),
        term ? term('agent/snapshot', { id, wait: 3000 }).then(r => (r?.ok ? r.json().catch(() => null) : null)).catch(() => null) : null,
      ]);
      if (!snap) { send(503, { error: '暂时查不到后台在做什么' }); return true; }
      const items = await waitingDetail({ nodes: snap.nodes, id, liveTests: liveTests(), fg, expect, brief: url.searchParams.get('brief') === '1', locks: await locks(), extra: extra() });
      send(200, { items, at: Date.now() });
      return true;
    }
    return false;
  }
  return { handle };
}
