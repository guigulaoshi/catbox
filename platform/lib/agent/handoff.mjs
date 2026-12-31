// 换 Agent 时的交接：读各家的对话记录（Claude、Codex 的 jsonl，对话方式的条目），整理成交接稿给新 Agent 先读；带一句话启动新 Agent 的命令。
import { open, readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { codexDir } from './dirs.mjs';
import { cliError } from './transcript.mjs';

const RECENT_CHARS = 40000;    // 交接稿里最近的原话最多这么多字（从最近的往前留）
export const HISTORY_CHARS = 2e6;     // 全部原话另存一份，最多这么多字
const LEDGER_MAX = 60;         // 工作账每样最多列这么多条
export const LEVELS = { minimal: '最小', low: '低', medium: '中', high: '高', xhigh: '超高', max: '最高', ultra: '极致' };
export const cut = (s, n) => { s = String(s).replace(/\s+/g, ' ').trim(); return s.length > n ? `${s.slice(0, n - 1)}…` : s; };

// 一段对话读出来的东西：turns 一问一答（at 是时间，读不到是 0），files 改过的文件，commands 跑过的命令（failed 失败了）
export const work = () => ({ turns: [], files: [], commands: [] });
const FILE_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
const userText = t => String(t || '').replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim();

// Claude 对话记录（jsonl）
export function claudeWork(text) {
  const w = work(), byId = new Map();
  for (const line of String(text).split('\n')) {
    let o; try { o = JSON.parse(line); } catch { continue; }
    if (!o || o.isSidechain || o.isMeta || o.isCompactSummary) continue;
    const at = Date.parse(o.timestamp) || 0, content = o.message?.content;
    if (o.type === 'user') {
      if (typeof content === 'string') { const t = userText(content); if (t && !t.startsWith('<')) w.turns.push({ who: 'me', text: t, at }); continue; }
      for (const b of Array.isArray(content) ? content : []) {
        if (b.type === 'tool_result' && b.is_error && byId.has(b.tool_use_id)) byId.get(b.tool_use_id).failed = true;
        else if (b.type === 'text') { const t = userText(b.text); if (t && !t.startsWith('<') && !/^\[Request interrupted/.test(t)) w.turns.push({ who: 'me', text: t, at }); }
      }
    } else if (o.type === 'assistant' && !cliError(o)) {
      for (const b of Array.isArray(content) ? content : []) {
        if (b.type === 'text' && b.text?.trim()) {
          const last = w.turns.at(-1);
          if (last?.who === 'ai' && last.mid && last.mid === o.message?.id) last.text += `\n\n${b.text.trim()}`;
          else w.turns.push({ who: 'ai', text: b.text.trim(), at, mid: o.message?.id });
        } else if (b.type === 'tool_use') {
          const i = b.input || {};
          if (FILE_TOOLS.has(b.name) && (i.file_path || i.notebook_path)) w.files.push({ path: i.file_path || i.notebook_path, at });
          if (b.name === 'Bash' && i.command) { const c = { cmd: i.command, failed: false, at }; w.commands.push(c); byId.set(b.id, c); }
        }
      }
    }
  }
  for (const t of w.turns) delete t.mid;
  return w;
}
// Codex 对话记录（rollout-*.jsonl）；它自己塞进去的环境说明（< 开头的）不算。命令和改文件的写法几个版本不一样，认得出的都记
export function codexWork(text) {
  const w = work(), byId = new Map();
  let cwd = '', id = '';
  for (const line of String(text).split('\n')) {
    let d; try { d = JSON.parse(line); } catch { continue; }
    const p = d?.payload || {}, at = Date.parse(d.timestamp) || 0;
    if (d.type === 'session_meta') { cwd = p.cwd || cwd; id = p.id || id; continue; }
    if (d.type === 'response_item' && p.type === 'message' && ['user', 'assistant'].includes(p.role)) {
      const t = (p.content || []).filter(c => c && typeof c.text === 'string').map(c => c.text).join('\n').trim();
      if (t && !t.startsWith('<')) w.turns.push({ who: p.role === 'user' ? 'me' : 'ai', text: t, at });
      continue;
    }
    // 老写法：function_call shell，参数里 command 是一组词
    if (d.type === 'response_item' && p.type === 'function_call' && /shell|exec/.test(p.name || '')) {
      let a = {}; try { a = JSON.parse(p.arguments || '{}'); } catch { /* 读不出就不记 */ }
      const cmd = Array.isArray(a.command) ? a.command.join(' ') : a.cmd || a.command || '';
      if (cmd) { const c = { cmd, failed: false, at }; w.commands.push(c); byId.set(p.call_id, c); }
      continue;
    }
    if (d.type === 'response_item' && p.type === 'function_call_output' && byId.has(p.call_id)) {
      const out = typeof p.output === 'string' ? p.output : JSON.stringify(p.output || '');
      if (/"exit_code":\s*[1-9]|Exit code:\s*[1-9]/.test(out)) byId.get(p.call_id).failed = true;
      continue;
    }
    if (d.type === 'response_item' && p.type === 'custom_tool_call' && p.name === 'apply_patch') {
      for (const m of String(p.input || '').matchAll(/^\*\*\* (?:Update|Add|Delete) File: (.+)$/gm)) w.files.push({ path: m[1].trim(), at });
      continue;
    }
    // 新写法：event_msg 里完成的条目
    const item = d.type === 'event_msg' && p.type === 'item_completed' ? p.item || {} : null;
    if (item && /command/i.test(item.type || '') && item.command) w.commands.push({ cmd: item.command, failed: Number(item.exitCode ?? item.exit_code ?? 0) !== 0, at });
    if (item && /file.?change|patch/i.test(item.type || '')) for (const c of item.changes || []) if (c?.path) w.files.push({ path: c.path, at });
  }
  return { cwd, id, ...w };
}
// 对话方式的条目（platform/agent/session.mjs）：任何 Agent 都一样；工具只有一行说明，记成“做过的事”
export function itemsWork(items) {
  const w = work();
  for (const it of items || []) {
    if ((it.k === 'me' || it.k === 'ai') && it.text) w.turns.push({ who: it.k, text: it.text, at: it.at || 0 });
    if (it.k === 'tools') for (const label of it.list || []) w.commands.push({ cmd: label, failed: false, at: it.at || 0 });
  }
  return w;
}
// 只要 since 以后的（读不到时间的照留）
export const after = (w, since) => (since ? { ...w, turns: w.turns.filter(t => !t.at || t.at >= since), files: w.files.filter(t => !t.at || t.at >= since), commands: w.commands.filter(t => !t.at || t.at >= since) } : w);
export const claudeTurns = text => claudeWork(text).turns;
export const codexTurns = text => { const { cwd, turns } = codexWork(text); return { cwd, turns }; };

// 原话排成 markdown；最多留 limit 个字，从最近的往前留。回 { text, kept }
export function transcript(turns, from, limit) {
  const said = turns.map(t => `**${t.who === 'me' ? '我' : from}**：${t.text}`);
  let body = '', kept = 0;
  for (let i = said.length - 1; i >= 0 && body.length + said[i].length < limit; i--) { body = `${said[i]}\n\n${body}`; kept++; }
  return { text: body.trim(), kept };
}
// 工作账：改过的文件、跑过的命令（失败的标出来），各留最近的一些
function ledger({ files = [], commands = [] }) {
  const out = [];
  const f = [...new Set(files.map(x => (typeof x === 'string' ? x : x.path)))].slice(-LEDGER_MAX), c = commands.slice(-LEDGER_MAX);
  if (f.length) out.push('改过的文件：', '', ...f.map(x => `- ${x}`), '');
  if (c.length) out.push('做过的事（✗ 是失败了的）：', '', ...c.map(x => `- ${x.failed ? '✗ ' : ''}${cut(x.cmd, 200)}`), '');
  return out;
}

// 交接稿。back：换回原来停放的那个 Agent（它自己记得以前的事，这里只写中间别人做的那一截）；history：全部原话另存的那个文件
// earlier：换回停放的 Agent 时，它不在的这段里更早的几份交接稿（别的 Agent 做的），按先后；cut：换的时候那一轮还没做完、被打断了；halted：最后一轮是用户点了停下的
export function handoffText({ from, to, project, cwd, turns, files = [], commands = [], history = '', back = false, earlier = [], cut: stopped = false, halted = false }) {
  const head = [`# 交接：${project || cwd}`, ''];
  head.push(back ? `你之前做过这段对话的活，中间交给 ${from} 做了一段，现在交回给你（${to}）。工作目录：${cwd}` : `这段对话原来是 ${from} 在做，现在交给 ${to}。工作目录：${cwd}`, '');
  head.push('以工作区为准：下面的记录和文件对不上时，信文件；动手改之前先看一眼那个文件现在是什么样。', '');
  if (earlier.length) head.push('你不在的时候还换过别的 Agent，这几份交接稿按先后写着他们做的，先读：', '', ...earlier.map(f => `- ${f}`), '');
  if (halted) head.push(`最后那件事是用户自己叫停的：不要接着做、也不要重做，等用户说下一步。`, '');
  else if (stopped) head.push(`换过来的时候 ${from} 那一轮还没做完，被打断了：先看它做到哪了。`, '');
  if (!turns.length && !commands.length) {
    head.push(`${from} 的对话记录读不到。先看工作目录里的文件弄清做到哪了，再问我下一步。`);
    return head.join('\n') + '\n';
  }
  const book = ledger({ files, commands });
  if (book.length) head.push(`## ${from} 的工作账`, '', ...book);
  const { text, kept } = transcript(turns, from, RECENT_CHARS);
  head.push(`## 我和 ${from} 的对话${kept < turns.length ? `（太长，只留了最近的 ${kept} 条）` : ''}`, '');
  if (kept < turns.length && history) head.push(`更早的原话全在 ${history}，要查用 grep 搜，不用整篇读。`, '');
  head.push(text || '（没有对话）', '', '---', '', halted ? '读完等我说话：叫停的那件不要自己接着做，我说什么就做什么。' : '读完接着做，没做完的接着做完；不清楚的先问我。');
  return head.join('\n') + '\n';
}

// 第一行整行读出来：session_meta 里带着整份系统说明，一行常有几十 KB；超过 limit 还没换行的当读不出
async function firstLine(file, limit = 4 << 20) {
  let fh;
  try {
    fh = await open(file, 'r');
    const parts = [], buf = Buffer.alloc(65536);
    for (let size = 0; size < limit;) {
      const { bytesRead } = await fh.read(buf, 0, buf.length, size);
      if (!bytesRead) break;
      const chunk = buf.subarray(0, bytesRead), nl = chunk.indexOf(10);
      parts.push(Buffer.from(nl >= 0 ? chunk.subarray(0, nl) : chunk));
      if (nl >= 0) break;
      size += bytesRead;
    }
    return Buffer.concat(parts).toString('utf8');
  } catch { return ''; }
  finally { await fh?.close().catch(() => {}); }
}

// 一个目录里最近的 Codex 对话：~/.codex/sessions/年/月/日/rollout-*.jsonl，开头 session_meta 的 cwd 对得上的里头最新的
export async function latestCodex(cwd, root = path.join(codexDir(), 'sessions')) {
  const files = [];
  const walk = async (d, depth) => {
    for (const e of await readdir(d, { withFileTypes: true }).catch(() => [])) {
      const f = path.join(d, e.name);
      if (e.isDirectory() && depth < 3) await walk(f, depth + 1);
      else if (e.isFile() && e.name.startsWith('rollout-') && e.name.endsWith('.jsonl')) files.push(f);
    }
  };
  await walk(root, 0);
  const dated = await Promise.all(files.map(async f => [f, (await stat(f).catch(() => null))?.mtimeMs || 0]));
  for (const [f] of dated.sort((a, b) => b[1] - a[1]).slice(0, 300)) {
    // 先只读第一行 session_meta，命中目标目录后再读完整文件，避免把几百个大 jsonl 全部载入内存
    const head = await firstLine(f);
    let p = null; try { p = JSON.parse(head).payload; } catch { /* 第一行不是 session_meta */ }
    // codex exec 跑的（生图、做封面这类一次性的）不是对话，不算
    // 只认人开的对话（命令行、编辑器里的；老记录没写来源的也算）：codex exec 跑的、子 Agent 的都不算
    if (p?.cwd === cwd && (p.source == null || p.source === 'cli' || p.source === 'vscode') && p.originator !== 'codex_exec') {
      return await readFile(f, 'utf8').catch(() => '');
    }
  }
  return '';
}

// 启动时带一句话给新 Agent 的命令。resume：换回停放的那一段（Claude、Codex 按会话编号接）；不然 Claude 另给一个会话编号（以后按它接）
const q = s => `'${String(s).replace(/'/g, `'\\''`)}'`;
// 换 Agent 时那一轮被打断了：新的一开好就替用户发这一句，接着把活干完
export const CONTINUE = '接着做。';
export const handoffPrompt = (file, halted = false) => `这是从上一个 Agent 交接过来的对话，先读交接稿 ${file}，${halted ? '最后那件是用户叫停的，不要自己接着做，只按用户这次说的来。' : '然后接着做。'}`;
export const backPrompt = file => `这段对话中间交给别的 Agent 做了一段，现在交回给你。先读交接稿 ${file}（只写了中间那一截），然后接着做。`;
export function handoffCommand(shell, file, cli, resume = '') {
  if (!shell.start) return '';
  const prompt = resume ? backPrompt(file) : handoffPrompt(file);
  if (shell.id === 'claude') return `${shell.start.replace(/^claude\b/, resume ? `claude --resume ${resume}` : `claude --session-id ${cli}`)} ${q(prompt)}`;
  if (shell.id === 'codex' && resume) return `${shell.start.replace(/^codex\b/, `codex resume ${resume}`)} ${q(prompt)}`;
  return `${shell.start} ${q(prompt)}`;
}
// 能按会话编号接回去的（终端方式）；对话方式哪个都能接（驱动按编号 resume）
export const RESUMABLE = new Set(['claude', 'codex']);
// 会话编号要拼进命令：只认字母、数字、横线、下划线
export const NATIVE = /^[\w-]{8,80}$/;

