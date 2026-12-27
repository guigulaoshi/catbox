// 剪辑页左栏每一条的 Agent 现在在干嘛：从 Claude 的对话记录尾部读，不看终端屏幕动没动。
// - run：这一轮还没完，它在想、在干活（包括派出去的子 Agent 在前台干活）；
// - wait：在等别的东西，不是等你——这一轮里有条命令跑了好一阵还没回来（上传、出片），或者这一轮完了但它还挂着后台任务、定了时间回来接着干；
// - ask：在等你——它问了你一个问题（AskUserQuestion、要你批计划），或者屏幕上弹着要你批准的选项（这个由调用的一方看屏幕再定）；
// - done：这一轮干完了，在等你下一句话（你看没看过由网页自己记）。
// 读不出来（不是 Claude、没有对话记录）回 null，调用的一方照终端屏幕有没有在动来猜。

import path from 'node:path';
import { strayNetPath } from '../os.mjs';

// 前台一条命令跑了这么久还没回来，就算在等它
export const SLOW_MS = 20000;
// 问你的这几样工具没回答之前，它就停在那儿等你
const ASKS = new Set(['AskUserQuestion', 'ExitPlanMode']);
// 子 Agent 在前台干活算它自己在干
const WORKERS = new Set(['Agent', 'Task']);

const textOf = c => (typeof c === 'string' ? c : Array.isArray(c) ? c.map(x => (typeof x === 'string' ? x : x?.text || '')).join('\n') : '');
// 后台任务开起来时工具回的字里带它的编号。只认真放到后台的那几样（命令、子 Agent 写了 run_in_background，Workflow、Monitor），
// 普通命令的输出里也会有“task id”这种字，不能算
const BG_TOOLS = new Set(['Workflow', 'Monitor']);
function startedId(use, text) {
  if (!use) return '';
  // 一开始就放后台的，和前台跑超时被挪到后台的（“moved to the background (ID: …)”）都算
  if (use.name === 'Bash' || use.name === 'PowerShell') return /(?:running in background with ID:|moved to the background \(ID:)\s*([\w-]+)/.exec(text)?.[1] || '';
  // 子 Agent 默认就放后台，不写 run_in_background 也可能在后台：看回话说没说放到后台了（前台跑完的回话里也带 agentId，不算）
  if (WORKERS.has(use.name)) return use.input.run_in_background || /Async agent launched|working in the background/i.test(text) ? /agentId:\s*([\w-]+)/.exec(text)?.[1] || '' : '';
  // Workflow 回 “Task ID: …”，Monitor 回 “Monitor started (task …, expires in …)”
  if (BG_TOOLS.has(use.name)) return /(?:\btask[ _-]?id[:\s]+|\bID:\s*|\(task\s+)([\w-]{6,})/i.exec(text)?.[1] || '';
  return '';
}
// 定的时间过了这么久还没回来，就不算还在等（Claude 已经不在跑了）
const LATE_MS = 300000;
// 后台任务结束的通知（一条里可能有几个）。结束的写了状态；Monitor 每来一条事件也发通知，不写状态，还在盯着；Monitor 到期那条单独认
function finished(text, bg) {
  for (const m of text.matchAll(/<task-notification>([\s\S]*?)<\/task-notification>/g)) {
    const id = /<task-id>([\w-]+)<\/task-id>/.exec(m[1])?.[1], status = /<status>(\w+)<\/status>/.exec(m[1])?.[1] || '';
    // Monitor 到期、自己结束时的通知不写状态，只在事件里写「[Monitor expired …]」这类
    const over = /<event>\s*\[Monitor (?:expired|ended|stopped|exited|finished|timed out)\b/i.test(m[1]);
    if (id && ((status && status !== 'running') || over)) bg.delete(id);
  }
}
// 它自己把后台任务停掉了（TaskStop / KillShell）
const STOPS = new Set(['TaskStop', 'KillShell', 'KillBash']);

// 把对话记录一行一行喂进来：哪些工具还没回、挂着哪些后台任务、定了什么时候回来。能接着喂，长记录只用读新加的那段
export function claudeScanner() {
  const st = { seen: false, ended: true, open: new Map(), bg: new Map(), wake: 0, wakeSet: 0, lastAt: 0 };
  const { open, bg } = st;
  function feed(line) {
    // 不是对话本身的行（整段请求快照、排队记录这些，一行能上百 KB）不解析
    if (line.startsWith('{"type":"') && !/^\{"type":"(?:user|assistant|system|attachment)"/.test(line)) return;
    let o; try { o = JSON.parse(line); } catch { return; }
    if (!o || o.isSidechain) return;
    const at = Date.parse(o.timestamp) || 0, content = o.message?.content;
    if (o.type === 'system') { if (o.subtype === 'stop_hook_summary') { st.ended = true; open.clear(); } return; }
    // 干活中间插进来的话、通知：通知里结束的后台任务划掉
    if (o.type === 'attachment' && o.attachment?.type === 'queued_command') { finished(textOf(o.attachment.prompt), bg); return; }
    if (o.type === 'assistant') {
      st.seen = true; st.lastAt = at; st.ended = false;
      for (const b of Array.isArray(content) ? content : []) if (b.type === 'tool_use') open.set(b.id, { name: b.name, input: b.input || {}, at });
      if (o.message?.stop_reason === 'end_turn') { st.ended = true; open.clear(); }
      return;
    }
    if (o.type !== 'user' || o.isMeta || o.isCompactSummary) return;
    st.seen = true; st.lastAt = at;
    const blocks = typeof content === 'string' ? [{ type: 'text', text: content }] : Array.isArray(content) ? content : [];
    for (const b of blocks) {
      if (b.type === 'tool_result') {
        const use = open.get(b.tool_use_id), text = textOf(b.content);
        open.delete(b.tool_use_id);
        if (use && STOPS.has(use.name) && !b.is_error) bg.delete(use.input.task_id || use.input.shell_id || '');
        if (use?.name === 'ScheduleWakeup') { const s = /\(in (\d+)s\)/.exec(text); st.wake = use.input.stop ? 0 : s ? at + Number(s[1]) * 1000 : st.wake; st.wakeSet = at; }
        const id = !b.is_error && startedId(use, text), written = /written to:\s*(.+?\.output)(?![\w.-])/.exec(text)?.[1] || '';
        // 后台命令的输出文件（“Output is being written to: …/<编号>.output”）：对话页点开看详情用
        // Monitor 开的时候写了多久到期（“expires in 30m”）：过了就不算还在盯，哪怕到期通知没记下来
        const ttl = /expires in (\d+(?:\.\d+)?)\s*(ms|s|m|h)\b/.exec(text), unit = { ms: 1, s: 1e3, m: 60e3, h: 3600e3 };
        if (id) bg.set(id, { name: use?.name || '', input: use?.input || {}, at, out: strayNetPath(written) ? '' : written, ...(ttl ? { until: at + Number(ttl[1]) * unit[ttl[2]] } : {}) });
        // 干活中途送进来的通知会接在别的工具返回后面
        else if (text.includes('<task-notification>')) finished(text, bg);
        st.ended = false;
      } else if (b.type === 'text' || typeof b === 'string') {
        const text = typeof b === 'string' ? b : b.text || '';
        if (/^\[Request interrupted/.test(text)) { st.ended = true; open.clear(); continue; }
        finished(text, bg);
        // 你说了一句话、定的时间到了它回来、后台任务的通知叫醒它：新的一轮开始
        st.ended = false;
        if (st.wake && at >= st.wake - 5000) st.wake = 0;
      }
    }
  }
  return { feed, state: st, background: opts => bgOf(st, opts) };
}
function scan(lines) { const sc = claudeScanner(); for (const line of lines) sc.feed(line); return sc.state; }

// 现在还挂着的后台任务（命令、Monitor、Workflow、后台子 Agent）和定好的回来时间；startedAt 之前的算已经没了
export function backgroundOf(lines, opts) { return bgOf(scan(lines), opts); }
function bgOf({ bg, wake, wakeSet }, { now = Date.now(), startedAt = 0 } = {}) {
  const jobs = [...bg].filter(([, t]) => t.at >= startedAt && !(t.until && now > t.until)).map(([id, t]) => ({ id, ...t }));
  const until = wake && wakeSet >= startedAt && now <= wake + LATE_MS ? wake : 0;
  return { jobs, wake: until, wakeSet: until ? wakeSet : 0 };
}

const unquoteArg = v => {
  if (typeof v !== 'string') return '';
  try { const p = JSON.parse(v); return typeof p === 'string' ? p : String(p ?? ''); } catch { return v; }
};

// Antigravity（agy acp）的对话记录（~/.gemini/antigravity-cli/brain/<会话>/.system_generated/logs/transcript.jsonl）：
// 扫出还在后台跑的命令 / 工作流 / 定时和派出去还没回的子 Agent，格式和 backgroundOf 对齐。
export function agyBackgroundOf(lines, opts = {}) {
  const sc = agyScanner(opts);
  for (const line of lines) sc.feed(line);
  return sc.background(opts);
}
// 同上，一行一行喂，能接着喂
export function agyScanner({ brainDir = '' } = {}) {
  const bg = new Map(), subs = new Map();
  let wake = 0, wakeSet = 0, wakeId = '', pendingWake = null;
  let lastCalls = [], callCursor = 0;

  function feed(line) {
    let o; try { o = JSON.parse(line); } catch { return; }
    if (!o || typeof o !== 'object') return;
    const at = Date.parse(o.created_at) || 0;
    const content = String(o.content || '');

    if (o.type === 'PLANNER_RESPONSE') {
      lastCalls = Array.isArray(o.tool_calls) ? o.tool_calls : [];
      callCursor = 0;
      pendingWake = null;
      return;
    }

    if (o.type === 'USER_INPUT') {
      pendingWake = null;
      return;
    }

    if (o.type === 'SYSTEM_MESSAGE') {
      if (/stopped due to server restart/i.test(content)) {
        bg.clear(); subs.clear(); wake = 0; wakeSet = 0; wakeId = ''; pendingWake = null;
        return;
      }
      // NotificationTimeoutSeconds 发来的「is still running」提醒表示任务还在跑，绝不能从 bg 里误删
      if (/\bis still running\b/i.test(content)) return;
      let woke = false;
      for (const m of content.matchAll(/\bsender=([0-9a-f-]{36}\/[\w-]+)|Task id "([0-9a-f-]{36}\/[\w-]+)"\s+(?:finished|was canceled|was cancelled|failed|stopped)/gi)) {
        const fid = m[1] || m[2];
        if (!fid) continue;
        bg.delete(fid);
        if (wakeId === fid) { wake = 0; wakeSet = 0; wakeId = ''; }
        woke = true;
      }
      for (const m of content.matchAll(/\bsender=([0-9a-f-]{36})(?=\s|$)/gi)) {
        subs.delete(m[1]);
        woke = true;
      }
      if (woke && at) pendingWake = { at };
      return;
    }

    if (o.type !== 'GENERIC') return;

    // 匹配对应的 PLANNER_RESPONSE 工具调用以拿更友好的描述；必须在任何早退 return 之前推进游标，避免同一轮多工具错位
    const call = lastCalls[callCursor] || null;
    if (callCursor < lastCalls.length) callCursor++;

    // 去掉 Antigravity 固定附带的 Created At / Completed At 头，后续按正文开头严格匹配，防止命令输出或读文件里的日志误触发
    const body = content.replace(/^(?:(?:Created|Completed) At:[^\n]*\n)+/i, '');

    // 主动停掉或查过列表确认没有在跑的后台任务
    if (/^No background tasks are currently running/i.test(body)) {
      bg.clear(); wake = 0; wakeSet = 0; wakeId = '';
      return;
    }
    const cancelMatch = /^Task "([0-9a-f-]{36}\/[\w-]+)"\s+cancell?ed/i.exec(body)
      || /cannot kill task "([0-9a-f-]{36}\/[\w-]+)":\s*task is not running/i.exec(body);
    if (cancelMatch) {
      bg.delete(cancelMatch[1]);
      if (wakeId === cancelMatch[1]) { wake = 0; wakeSet = 0; wakeId = ''; }
      return;
    }
    const stMatch = /^Task:\s*([0-9a-f-]{36}\/[\w-]+)\s*\nStatus:\s*(\w+)/i.exec(body);
    if (stMatch) {
      if (stMatch[2].toUpperCase() !== 'RUNNING') {
        bg.delete(stMatch[1]);
        if (wakeId === stMatch[1]) { wake = 0; wakeSet = 0; wakeId = ''; }
      }
      return;
    }

    // 查过子 Agent 列表或杀掉子 Agent：按实况清理 subs，绝不把列表里的历史 idle 子 Agent 当成新派出的
    if (/^(?:You have 0 active subagent|No active subagent)/i.test(body)) {
      subs.clear();
      return;
    }
    if (/(?:^|\n)You have \d+ active subagent\(s\):/i.test(body)) {
      const head = body.slice(body.search(/(?:^|\n)You have \d+ active subagent\(s\):/i));
      const idx = head.indexOf('[');
      let parsed = null;
      if (idx >= 0) { try { parsed = JSON.parse(head.slice(idx)); } catch {} }
      if (Array.isArray(parsed)) {
        const running = new Set(parsed.filter(x => x?.conversationId && String(x.state || '').toLowerCase() === 'running').map(x => x.conversationId));
        for (const id of [...subs.keys()]) if (!running.has(id)) subs.delete(id);
      } else {
        for (const m of body.matchAll(/"conversationId"\s*:\s*"([0-9a-f-]{36})"[^}]*?"state"\s*:\s*"([^"]+)"/gi)) {
          if (m[2].toLowerCase() !== 'running') subs.delete(m[1]);
        }
      }
      return;
    }
    if (/^Successfully killed \d+ subagent\(s\)/i.test(body)) {
      if (call?.name === 'manage_subagents') {
        const act = unquoteArg(call.args?.Action).toLowerCase();
        if (act === 'kill_all') subs.clear();
        else if (act === 'kill') {
          let ids = [];
          try { const v = JSON.parse(call.args?.ConversationIds || '[]'); if (Array.isArray(v)) ids = v; } catch {}
          for (const id of ids) subs.delete(String(id));
        }
      }
      return;
    }

    // 新挂起的后台任务（run_command / run_workflow / schedule）：只认系统原样写出的开头，不把命令输出里印到的旧日志当成新任务
    const bgMatch = /^Tool is running as a background task with task id:\s*([0-9a-f-]{36})\/([\w-]+)/i.exec(body);
    if (bgMatch) {
      const convId = bgMatch[1], shortId = bgMatch[2], fullId = `${convId}/${shortId}`;
      const desc = (/Task Description:\s*([^\n]+)/i.exec(body)?.[1] || '').trim();
      const BG_NAMES = new Set(['run_command', 'run_workflow', 'schedule']);
      const matchedCall = (call && BG_NAMES.has(call.name)) ? call : (lastCalls.find(c => BG_NAMES.has(c?.name)) || call);
      const args = matchedCall?.args || {};
      const toolName = String(matchedCall?.name || '');
      const durSec = Number(unquoteArg(args.DurationSeconds) || 0);
      const cron = unquoteArg(args.CronExpression).trim();
      if (toolName === 'schedule' && durSec > 0 && !cron) {
        wake = at + durSec * 1000;
        wakeSet = at;
        wakeId = fullId;
      } else {
        const name = toolName === 'run_workflow' ? '工作流' : toolName === 'schedule' ? '定时任务' : '后台命令';
        const task = (unquoteArg(args.toolSummary) || unquoteArg(args.Description) || unquoteArg(args.Prompt) || desc || unquoteArg(args.CommandLine) || '').trim();
        const out = brainDir ? path.join(brainDir, convId, '.system_generated', 'tasks', `${shortId}.log`) : '';
        bg.set(fullId, { id: shortId, fullId, name, task, at, out });
      }
      return;
    }

    // 派出去的后台子 Agent（invoke_subagent）：只认系统原样写出的 "Created the following subagent:" 开头
    const subBlock = /^Created the following subagent:\s*(\{[\s\S]*?\})/i.exec(body);
    const subMatch = subBlock && /"conversationId"\s*:\s*"([0-9a-f-]{36})"/i.exec(subBlock[1]);
    if (subMatch) {
      const sid = subMatch[1];
      const matchedCall = call?.name === 'invoke_subagent' ? call : (lastCalls.find(c => c?.name === 'invoke_subagent') || call);
      const args = matchedCall?.args || {};
      const role = (/role["']?\s*[:=]\s*["']([^"']+)["']/i.exec(subBlock[1])?.[1] || unquoteArg(args.Role) || unquoteArg(args.TypeName) || '子 Agent').trim();
      const task = (unquoteArg(args.Prompt) || role).trim();
      subs.set(sid, { id: sid, name: role, task, at });
    }
  }

  function background({ now = Date.now(), startedAt = 0 } = {}) {
    const jobs = [...bg.values()].filter(t => t.at >= startedAt);
    const agents = [...subs.values()].filter(t => t.at >= startedAt);
    const until = wake && wakeSet >= startedAt && now <= wake + LATE_MS ? wake : 0;
    const unhandledWake = pendingWake && pendingWake.at >= startedAt ? pendingWake : null;
    return { jobs, agents, wake: until, wakeSet: until ? wakeSet : 0, unhandledWake };
  }
  return { feed, background };
}

// lines：对话记录的若干行（JSON）。startedAt：现在这个终端会话是什么时候开的——比它早的后台任务、定时，Claude 重开以后就没了
export function phaseOf(lines, { now = Date.now(), startedAt = 0 } = {}) {
  const st = scan(lines);
  const { open, bg, ended, lastAt } = st;
  let { wake } = st;
  const { wakeSet } = st;
  if (!st.seen) return null;
  // 比现在这个终端会话还早的后台任务、定时、等着回答的工具：Claude 重开过，它们已经没了
  for (const [id, t] of bg) if (t.at < startedAt) bg.delete(id);
  for (const [id, t] of open) if (t.at < startedAt) open.delete(id);
  if (wake && (wakeSet < startedAt || now > wake + LATE_MS)) wake = 0;
  if (!ended) {
    const tools = [...open.values()];
    const ask = tools.find(t => ASKS.has(t.name));
    if (ask) return { phase: 'ask', tool: ask.name, since: ask.at };
    const slow = tools.find(t => !WORKERS.has(t.name) && now - t.at > SLOW_MS);
    if (slow) return { phase: 'wait', tool: slow.name, input: slow.input, since: slow.at, open: true };
    return { phase: 'run', tool: tools.at(-1)?.name || '', since: lastAt, open: tools.length > 0 };
  }
  const job = [...bg.values()].at(-1);
  if (job) return { phase: 'wait', tool: job.name, input: job.input, since: job.at, jobs: bg.size };
  if (wake) return { phase: 'wait', tool: 'ScheduleWakeup', since: lastAt, until: wake };
  return { phase: 'done', since: lastAt };
}
