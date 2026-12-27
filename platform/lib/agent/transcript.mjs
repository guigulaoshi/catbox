// Claude 命令行的对话记录（~/.claude/projects/<目录>/<会话>.jsonl）：按启动目录找、只读尾部、解析成「我说的」「Agent 说的」「干了哪些活」「问你的选项」，工具调用写成一行说明。
import { open } from 'node:fs/promises';
import path from 'node:path';

// 一次读对话记录尾部多少；一条太长（贴图、大段命令输出）读不全就加倍，最多读这么多
export const CHUNK = 1.5e6, CHUNK_MAX = 64e6;

// Claude 按启动目录分目录存对话记录：路径里不是字母数字的都换成 -
export const logDirName = dir => dir.replace(/[^a-zA-Z0-9]/g, '-');

const base = p => path.basename(String(p || '')) || '';
const cut = (t, n) => { t = String(t || '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
// 干的活收成一行灰字：每样一个短说法
export function toolLabel(name, input = {}) {
  switch (name) {
    case 'Bash': return `跑命令 ${cut(input.description || input.command, 40)}`;
    case 'Read': return `看 ${base(input.file_path)}`;
    case 'Edit': case 'MultiEdit': case 'NotebookEdit': return `改 ${base(input.file_path || input.notebook_path)}`;
    case 'Write': return `写 ${base(input.file_path)}`;
    case 'Grep': case 'Glob': return `找 ${cut(input.pattern, 30)}`;
    case 'WebFetch': return `读网页 ${cut(input.url, 40)}`;
    case 'WebSearch': return `搜 ${cut(input.query, 30)}`;
    case 'Agent': case 'Task': return `派子任务 ${cut(input.description, 30)}`;
    case 'Skill': return `用技能 ${cut(input.skill, 30)}`;
    default: return cut(String(name).split('__').pop().replace(/_/g, ' '), 40);
  }
}
// 不显示的工具（任务清单、收尾框这类界面用的）
const QUIET = /^(TodoWrite|ToolSearch|mcp__ccd_turn__|mcp__ccd_session__mark_chapter)/;

// 用户那一条的字：去掉系统附带的提醒；斜杠命令显示成 /命令；本地命令的输出不显示
function userText(t) {
  t = String(t || '');
  if (/^\s*<(local-command-stdout|local-command-caveat|local-command-stderr)>/.test(t)) return '';
  const cmd = /<command-name>\/?([^<]*)<\/command-name>/.exec(t);
  if (cmd) { const args = /<command-args>([^<]*)<\/command-args>/.exec(t)?.[1] || ''; return `/${cmd[1].trim()}${args ? ` ${args.trim()}` : ''}`; }
  const bash = /^\s*<bash-input>([\s\S]*?)<\/bash-input>/.exec(t);
  if (bash) return `! ${bash[1].trim()}`;
  if (/^\s*<bash-std(out|err)>/.test(t)) return '';
  // 贴的图在字里留下的「[Image #1]」、没被认成图的图片路径：图已经另算张数，字里去掉
  return t.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').replace(/\[Image #\d+\]/g, '').replace(/\S*\/edit-chat-images\/\d+-\d+\.(png|jpg|webp|gif)/g, '').trim();
}

// 对话记录的若干行 → 条目。done：已经有回答的提问（tool_result 里能看到）
export const cliError = o => !!o.isApiErrorMessage && (o.error === 'authentication_failed' || o.error === 'rate_limit');
export function parseLog(lines) {
  const items = [], asks = new Map(), answered = new Set();
  const push = item => {
    const last = items.at(-1);
    if (item.k === 'tools' && last?.k === 'tools') {
      const prevAts = Array.isArray(last.ats) && last.ats.length === last.list.length
        ? last.ats
        : last.list.map((_, i) => (i === last.list.length - 1 ? Number(last.at) || 0 : 0));
      const addAts = Array.isArray(item.ats) && item.ats.length === item.list.length
        ? item.ats
        : item.list.map((_, i) => (i === item.list.length - 1 ? Number(item.at) || 0 : 0));
      last.list.push(...item.list);
      last.ats = [...prevAts, ...addAts];
      last.n += item.n;
      last.at = item.at;
      return;
    }
    if (item.k === 'ai' && last?.k === 'ai' && last.mid && last.mid === item.mid) { last.text += `\n\n${item.text}`; return; }
    items.push(item);
  };
  for (const line of lines) {
    let o; try { o = JSON.parse(line); } catch { continue; }
    if (!o || o.isSidechain) continue;
    const at = Date.parse(o.timestamp) || 0, content = o.message?.content;
    // Agent 干活中间插的话：记成附件
    // 来源可能是 human，也可能没写；带图的那条 prompt 是一组块（文字块加图片块）。任务通知、别的 Agent 发来的不算
    const q = o.type === 'attachment' && o.attachment?.type === 'queued_command' ? o.attachment : null;
    if (q && (q.origin == null || q.origin.kind === 'human') && (q.commandMode == null || q.commandMode === 'prompt')) {
      const blocks = Array.isArray(q.prompt) ? q.prompt : [{ type: 'text', text: q.prompt }];
      const text = userText(blocks.filter(b => b?.type === 'text').map(b => b.text).join('\n')), pics = blocks.filter(b => b?.type === 'image').length;
      if (text || pics) push({ k: 'me', text, pics, at });
      continue;
    }
    if (q) continue;
    if (o.type !== 'user' && o.type !== 'assistant') continue;
    if (o.type === 'user') {
      if (o.isCompactSummary) { push({ k: 'note', text: '前面的对话已经压缩', at }); continue; }
      if (o.isMeta) continue;
      const blocks = typeof content === 'string' ? [{ type: 'text', text: content }] : Array.isArray(content) ? content : [];
      let text = '', pics = 0;
      for (const b of blocks) {
        if (b.type === 'tool_result') {
          answered.add(b.tool_use_id);
          // 回答了提问：把选的那几个显示成我说的话
          const ask = asks.get(b.tool_use_id);
          if (ask) {
            const raw = typeof b.content === 'string' ? b.content : Array.isArray(b.content) ? b.content.map(x => x.text || '').join('\n') : '';
            const picks = [...raw.matchAll(/"[^"]*"="([^"]*)"/g)].map(m => m[1]);
            ask.done = true;
            // 按停打断掉的不算回答过（和当场看到的一样）
            if (b.is_error && raw.includes('用户打断了')) ask.skipped = true;
            if (picks.length) push({ k: 'me', text: picks.join('、'), at });
          }
        } else if (b.type === 'text') {
          if (/^\[Request interrupted/.test(b.text || '')) { push({ k: 'note', text: '已打断', at }); continue; }
          text += (text ? '\n' : '') + userText(b.text);
        } else if (b.type === 'image') pics++;
      }
      text = text.trim();
      if (text || pics) push({ k: 'me', text, pics, at });
      continue;
    }
    // 没登录、额度用完时它往记录里写的回话是英文报错原话：对话页已经用中文说过了，读记录时同样不当回复
    if (cliError(o)) continue;
    for (const b of Array.isArray(content) ? content : []) {
      if (b.type === 'text' && String(b.text || '').trim()) push({ k: 'ai', text: String(b.text).trim(), mid: o.message?.id || '', at });
      else if (b.type === 'tool_use') {
        if (b.name === 'AskUserQuestion') {
          const qs = (Array.isArray(b.input?.questions) ? b.input.questions : []).map(q => ({ q: String(q.question || ''), multi: !!q.multiSelect, options: (q.options || []).map(x => String(x.label || '')) }));
          const ask = { k: 'ask', tid: b.id, questions: qs, done: answered.has(b.id), at };
          asks.set(b.id, ask); push(ask);
        } else if (!QUIET.test(b.name)) push({ k: 'tools', list: [toolLabel(b.name, b.input)], ats: [at], n: 1, at });
      }
    }
  }
  for (const it of items) { delete it.mid; if (it.k === 'tools') { it.list = it.list.slice(-30); if (Array.isArray(it.ats)) it.ats = it.ats.slice(-30); } }
  return items;
}

// Codex 的对话记录（~/.codex/sessions/…/rollout-*.jsonl）→ 条目：你说的、它答的、用了哪些工具（连着的并成一组）
const CODEX_SETUP = /^\s*(<environment_context>|<user_instructions>|<permissions|<turn_aborted>|# AGENTS\.md)/;
export function parseCodexLog(lines) {
  const items = [];
  for (const line of lines) {
    let o; try { o = JSON.parse(line); } catch { continue; }
    if (o?.type !== 'response_item') continue;
    const p = o.payload || {}, at = Date.parse(o.timestamp) || 0;
    if (p.type === 'message' && (p.role === 'user' || p.role === 'assistant')) {
      const text = (Array.isArray(p.content) ? p.content : []).map(c => c?.text || '').join('\n').trim();
      if (!text || (p.role === 'user' && CODEX_SETUP.test(text))) continue;
      items.push({ k: p.role === 'user' ? 'me' : 'ai', text: p.role === 'user' ? userText(text) : text, at });
    } else if (['function_call', 'custom_tool_call', 'local_shell_call'].includes(p.type)) {
      const label = String(p.name || 'shell'), last = items.at(-1);
      if (last?.k === 'tools') { last.list.push(label); last.ats.push(at); last.n++; last.at = at; } else items.push({ k: 'tools', list: [label], ats: [at], n: 1, at });
    }
  }
  for (const it of items) if (it.k === 'tools') { it.list = it.list.slice(-30); if (Array.isArray(it.ats)) it.ats = it.ats.slice(-30); }
  return items;
}

// 读文件 [?, end) 的尾部，从第一个完整行开始；from 是这一段从哪开始（0 就是读到头了）
export async function readTail(file, end, want = CHUNK) {
  const fh = await open(file, 'r');
  try {
    const size = (await fh.stat()).size;
    end = Math.min(Number.isFinite(end) && end >= 0 ? end : size, size);
    for (;;) {
      const start = Math.max(0, end - want), buf = Buffer.alloc(end - start);
      await fh.read(buf, 0, buf.length, start);
      let skip = 0;
      if (start > 0) { skip = buf.indexOf(10) + 1; if (skip <= 0) { if (want >= CHUNK_MAX) return { lines: [], from: start, size }; want *= 2; continue; } }
      return { lines: buf.subarray(skip).toString('utf8').split('\n').filter(Boolean), from: start + skip, size };
    }
  } finally { await fh.close(); }
}
