// 背景任务（原名「集群」）：藏在幕后干活的东西（左栏看得见的项目对话本身不算）。三类：
//   1. 对话派出去的子 Agent（Claude 的 Agent/Task 工具，记录在 ~/.claude/projects/<目录>/<会话>/subagents/agent-*.jsonl，旁边 meta.json 写了做什么、做完没）；
//   2. 对话在后台起的别家命令行（codex exec、claude -p、agy……），从进程树找：对话服务起的 Agent 进程下面又起的 Agent 进程；
//   3. 对话挂着的后台任务（后台命令、Monitor、Workflow）和定好的回来时间（ScheduleWakeup），从这段对话的 Claude 记录里读，
//      只算 Claude 进程还活着的对话、进程起来以后开的（进程重开过，之前的就没了）。
// GET /api/cluster?id=<项目> → { nodes: [{ id, name, parent, kind: 'talk' | 'agent' | 'job', phase, agent?, task?, step?, at? }] }：
// talk 是派活的那段对话（图上的锚点，只列有背景任务的），agent 是幕后的 Agent，job 是后台任务，parent 指向派它的对话或上一层幕后 Agent。
// 加 &talks=1：列出范围内有前台活动或自身后台任务的对话。
import { open, readdir, readFile, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { agyScanner, claudeScanner } from '../lib/agent/phase.mjs';
import { toolLabel } from '../lib/agent/transcript.mjs';
import { claudeTaskRoots, cwdTable, IS_WIN, processRows, processTable } from '../lib/os.mjs';
import { claudeDir as claudeHome } from '../lib/agent/dirs.mjs';
import { createMcpServers, mcpMatcher } from './mcp-servers.mjs';

const AGENT_BIN = /(?:^|\/)(claude|codex|agy|antigravity|goose|codebuddy|gemini|cursor-agent|copilot|kiro-cli|qoder)(?:\s|$)/;
const AUX_PROC = /(?:playwright-mcp|mcp-server|@modelcontextprotocol|chrome-headless-shell|Google Chrome|catbox-run\.mjs|language_server|esbuild)/i;
const CODEX_TOOL_HOST = /^(?:codex-code-mode-host|node_repl)(?:\.exe)?$/i;
const PLAYWRIGHT_MCP = /(?:^|[\s"'\\/])(?:npx|node|bun)(?:\.(?:exe|cmd))?["']?\s+(?:(?:-y|--yes)\s+)?["']?(?:[^\s"']*[\\/])?@playwright[\\/]mcp(?:[\\/@\s"']|$)/i;
// 各家 Agent 装在自己目录里（~/.<哪家>/…/plugins/…）的插件带的 MCP 服务：跟着 Agent 一直在，不是在干活。只认直接跑的那个脚本，自己项目里叫 mcp 的不算
const PLUGIN_MCP = /^(?:"[^"]*[\\/]|\S*[\\/])?(?:node|bun|deno|uv|python[\d.]*)(?:\.exe)?"?\s+(?:run\s+)?(?:-\S+\s+)*["']?(?:(?!\s+(?:[-~\\/]|[a-z]:))[^"';&|])*[\\/]\.[\w-]+[\\/](?:[^"';&|]*[\\/])?plugins[\\/](?:[^"';&|]*[\\/])?(?:mcp|mcp[-_][\w.-]+|[\w.-]+[-_]mcp)(?:[\\/][^\\/\s"';&|]+)*?(?:\.[cm]?[jt]s|\.py)(?=["'\s]|$)/i;

// git 自带的文件监视进程（Agent 命令行为了看改动快自己起的，外面可能包一层 shell）：跟着 Agent 一直在，不是在干活
const GIT_WATCH = /\bgit(?:\.exe)?["']?\s[\s\S]*\bfsmonitor--daemon\s+run\b[^\n;&|]*$/;

export function isAuxProcess(cmd) {
  if (/^\([^)]*\)$/.test(String(cmd).trim())) return true;   // 正在退出的进程，系统只剩个名字「(node)」：认不出是什么，不当成在干活
  if (AUX_PROC.test(cmd) || PLAYWRIGHT_MCP.test(cmd) || PLUGIN_MCP.test(cmd) || GIT_WATCH.test(cmd)) return true;
  const [, quoted, bare] = /^(?:"([^"]+)"|(\S+))/.exec(cmd) || [];
  const executable = (quoted || bare || '').split(/[\\/]/).at(-1);
  return CODEX_TOOL_HOST.test(executable);
}

const BOOL_FLAGS = new Set(['--json', '--verbose', '--skip-git-repo-check', '--full-auto', '--dangerously-bypass-approvals-and-sandbox', '--dangerously-skip-permissions', '-p', '--print', '--ephemeral', '--yolo']);
const RUN_FRESH_MS = 10 * 60e3;
const cut = (s, n) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? `${s.slice(0, n - 1)}…` : s; };
// 给人看的命令：程序和脚本只留文件名，长路径不占地方、认得出是哪个脚本
// Claude 的命令外面包着一层 shell（source 快照 && eval '真正的命令' …）：只看里面那句
const unwrap = cmd => { const m = /\beval '((?:[^']|'\\'')*)'/.exec(cmd) || /\beval "((?:[^"\\]|\\.)*)"/.exec(cmd); return m ? m[1].replaceAll("'\\''", "'") : cmd; };
// ps 把命令里的换行、制表写成 \012、\011：只在给人看时还原，比对命令的照原样
export const shortCmd = cmd => unwrap(String(cmd)).replace(/\\01[125]/g, ' ').replace(/"([^"]*[\\/])([^"\\/]+)"|(?<=^|\s)(?:~|[A-Za-z]:|\.{1,2})?[\\/](?:[^\s"'\\/]+[\\/])+(?=[^\s"'\\/])/g, (m, dir, base) => (base !== undefined ? base : ''));
const encodeDir = d => d.replace(/[^A-Za-z0-9]/g, '-');
// ps 的 etime：[[dd-]hh:]mm:ss → 毫秒
const etimeMs = e => { const [d, rest] = e.includes('-') ? e.split('-') : ['0', e]; return (rest.split(':').map(Number).reduce((s, x) => s * 60 + x, 0) + Number(d) * 86400) * 1000; };
const JOB_NAMES = { Bash: '后台命令', PowerShell: '后台命令', Monitor: '盯着', Workflow: '工作流' };

// 命令行里交给它的那句话：跳过开关和开关的值，剩下的就是任务
function taskOfCmd(cmd) {
  const t = cmd.split(/\s+/).slice(1);
  let i = 0, rest = [];
  while (i < t.length) {
    const x = t[i];
    if (x === 'exec' || x === 'e' || x === 'run' || x === 'acp') { i++; continue; }
    if (x.startsWith('-')) { i += BOOL_FLAGS.has(x) || x.includes('=') ? 1 : 2; rest = []; continue; }
    rest.push(x); i++;
  }
  return cut(rest.join(' '), 80);
}

// 读 Antigravity 子 Agent 自己的 transcript.jsonl 末行判断它是否还在跑：
// 异常报错停下（status=ERROR/FAILED/CANCELLED 或重试耗尽）、说完最后一轮回复进入 idle（无 tool_calls）、或超过 RUN_FRESH_MS 毫无写入，都算已结束，不再挂在后台条里；
// 末行是发出去还没回的工具调用、派它的 Antigravity 进程也还活着（parentAlive），就是工具在跑（长命令可以很久不写），不按多久没写算没了
const AGY_SUB_SETTLE_MS = 15e3;
export function agySubAlive(tailText, mtimeMs, nowMs = Date.now(), { parentAlive = false } = {}) {
  let last = null;
  const lines = String(tailText || '').trim().split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    const s = lines[i].trim();
    if (!s) continue;
    try { last = JSON.parse(s); break; } catch { /* 忽略半行 */ }
  }
  const inTool = last && typeof last === 'object' && Array.isArray(last.tool_calls) && last.tool_calls.length && !/^(ERROR|FAILED|CANCELLED)$/i.test(String(last.status || ''));
  if (parentAlive && inTool) return true;
  if (nowMs - mtimeMs > RUN_FRESH_MS) return false;
  if (!last || typeof last !== 'object') return true;
  if (nowMs - mtimeMs <= AGY_SUB_SETTLE_MS) return true;
  const st = String(last.status || '').toUpperCase();
  if (st === 'ERROR' || st === 'FAILED' || st === 'CANCELLED') return false;
  if (last.type === 'ERROR_MESSAGE' && /Retries remaining:\s*0\b/i.test(`${last.error || ''}\n${last.content || ''}`)) return false;
  if (last.type === 'PLANNER_RESPONSE' && st === 'DONE' && (!Array.isArray(last.tool_calls) || !last.tool_calls.length)) return false;
  return true;
}

// 读文件末尾一段（子 Agent 记录可能很大）
async function tail(file, bytes = 96 * 1024) {
  const fh = await open(file, 'r').catch(() => null);
  if (!fh) return '';
  try {
    const { size } = await fh.stat();
    const start = Math.max(0, size - bytes), buf = Buffer.alloc(size - start);
    await fh.read(buf, 0, buf.length, start);
    return buf.toString('utf8');
  } finally { await fh.close(); }
}
// 后台任务跟着 Agent 进程走，所以从进程起来那一刻往后的记录都要看：记录里夹着整段请求快照这种一行上百 KB 的，
// 只读末尾一段会把早先起的 Monitor、后台命令挤出去。头一回往回找到起点，之后每次只读新加的那段接着喂。
const STEP = 4 << 20;
async function startOffset(fh, size, since) {
  let end = size;
  while (end > 0) {
    const start = Math.max(0, end - STEP), buf = Buffer.alloc(end - start);
    await fh.read(buf, 0, buf.length, start);
    const times = [...buf.toString('latin1').matchAll(/"(?:timestamp|created_at)":"([^"]+)"/g)].map(m => Date.parse(m[1])).filter(Number.isFinite);
    // 这一块里已经有进程起来之前的行：从再往前一块开始读，起点落在半行里也不丢起来之后的第一行
    if (times.some(t => t < since)) return Math.max(0, start - STEP);
    end = start;
  }
  return 0;
}
function follow(cache, file, since, make) {
  // 同一份记录同时来两回（几个页面一起取）排着读，不重复喂
  const key = `lock:${file}`, prev = cache.get(key) || Promise.resolve();
  const run = prev.catch(() => {}).then(() => followNow(cache, file, since, make));
  cache.set(key, run);
  run.finally(() => { if (cache.get(key) === run) cache.delete(key); }).catch(() => {});
  // 好久没人看的扔掉，记录换了的跟着换
  for (const [k, v] of cache) if (v?.used && Date.now() - v.used > 30 * 60e3) cache.delete(k);
  return run;
}
async function followNow(cache, file, since, make) {
  const fh = await open(file, 'r').catch(() => null);
  if (!fh) return null;
  try {
    const { size } = await fh.stat();
    let c = cache.get(file);
    if (!c || size < c.pos) { c = { pos: await startOffset(fh, size, since), rest: null, sc: make() }; c.skipFirst = c.pos > 0; cache.set(file, c); }
    while (c.pos < size) {
      const n = Math.min(STEP, size - c.pos), chunk = Buffer.alloc(n);
      await fh.read(chunk, 0, n, c.pos);
      c.pos += n;
      const buf = c.rest ? Buffer.concat([c.rest, chunk]) : chunk;
      let from = 0;
      for (let i = buf.indexOf(10); i >= 0; i = buf.indexOf(10, from)) {
        if (c.skipFirst) c.skipFirst = false;
        else if (i > from) c.sc.feed(buf.toString('utf8', from, i));
        from = i + 1;
      }
      // 还没写完的半行留着下回接上；夹在中间的超大行（快照）不攒着，反正不解析
      c.rest = from < buf.length ? buf.subarray(from) : null;
      if (c.rest && c.rest.length > 64 << 20) { c.rest = null; c.skipFirst = true; }
    }
    c.used = Date.now();
    return c.sc;
  } finally { await fh.close(); }
}
// 被停掉（TaskStop、用户按停）的子 Agent，Claude 不给 meta 写 finished，只在它记录末尾留一句「被打断」；之后又叫它接着做的，末尾就不是这句了
export function interrupted(text) {
  const lines = text.split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    let j; try { j = JSON.parse(lines[i]); } catch { continue; }
    if (j?.type !== 'user' && j?.type !== 'assistant') continue;
    const c = j.message?.content, first = typeof c === 'string' ? c : Array.isArray(c) && c.length === 1 ? c[0]?.text : '';
    return j.type === 'user' && String(first || '').startsWith('[Request interrupted by user');
  }
  return false;
}
function lastStep(text) {
  const lines = text.split('\n').filter(Boolean).reverse();
  for (const l of lines) {
    let j; try { j = JSON.parse(l); } catch { continue; }
    const c = j?.message?.content;
    if (j?.type === 'assistant' && Array.isArray(c)) {
      const t = [...c].reverse().find(b => b?.type === 'tool_use');
      if (t) return cut(toolLabel(t.name, t.input || {}), 60);
    }
  }
  return '';
}

// 后台命令、Monitor 是 Claude 底下真跑着的一个 shell（命令行里是 eval '<那条命令>'）：以进程为准，
// 记录里的结束通知有好几种写法（带状态、不带状态的到期、中途接在别的返回后面），漏认一种就会一直显示在等。
// 拿不到子进程（cmds 为空值）或没有命令（Monitor 的 ws）时只能信记录
export function running(job, cmds) {
  const cmd = job?.input?.command;
  if (!Array.isArray(cmds) || typeof cmd !== 'string' || !['Bash', 'PowerShell', 'Monitor'].includes(job.name)) return true;
  // Windows 的 PowerShell 工具：命令经环境变量传，命令行里只看得到它的输出文件；前台跑超时挪到后台的连这个也没有，只能信记录
  if (job.name === 'PowerShell') return !job.input.run_in_background || cmds.some(c => c.includes(`${job.id}.output`));
  const first = cmd.split('\n').map(l => l.trim()).find(Boolean);
  if (!first) return true;
  const probe = first.slice(0, 80), quoted = first.replace(/'/g, "'\\''").slice(0, 80);
  if (cmds.some(c => c.includes(quoted) || c.includes(probe))) return true;
  // Windows 的命令行里引号、反斜杠多转一道：都去掉再比
  const bare = t => t.replace(/[\\"'\s]+/g, ''), want = bare(probe);
  return !!want && cmds.some(c => bare(c).includes(want));
}

export function createCluster({ tree, selfDir, mcpServers = createMcpServers(), claudeDir = path.join(claudeHome(), 'projects'), agyDir = path.join(homedir(), '.gemini', 'antigravity-cli', 'brain'), now = Date.now, ps = null, rowsOf = !ps && IS_WIN ? processRows : null, cwdOf = cwdTable, phases = async () => new Map(), sessions = null, waits = async () => [] }) {
  const chatServer = path.join(selfDir, 'chat-server.mjs');
  const real = p => realpath(p).catch(() => path.resolve(p));
  const followed = new Map();

  // turnAt：正在说话的对话这一轮从什么时候开始的（编号 → 时刻）
  async function processes(byDir, turnAt = new Map()) {
    const rows = (await (ps || processTable)()).split('\n').map(l => /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(l)).filter(Boolean)
      .map(m => ({ pid: +m[1], ppid: +m[2], etime: m[3], cmd: m[4] }));
    const server = rows.find(r => r.cmd.includes(chatServer));
    if (!server) return { agents: [], live: [], alive: new Set() };
    const kids = new Map();
    for (const r of rows) { if (!kids.has(r.ppid)) kids.set(r.ppid, []); kids.get(r.ppid).push(r); }
    const roots = (kids.get(server.pid) || []).filter(r => AGENT_BIN.test(r.cmd.split(/\s+/)[0]) || AGENT_BIN.test(r.cmd));
    if (!roots.length) return { agents: [], live: [], alive: new Set() };
    // 对话进程是哪段对话：看它的工作目录
    const talkOf = new Map();
    let pid = 0;
    for (const l of (await cwdOf(roots.map(r => r.pid))).split('\n')) {
      if (l[0] === 'p') pid = +l.slice(1);
      else if (l[0] === 'n' && pid) { const id = byDir.get(await real(l.slice(1))); if (id) talkOf.set(pid, id); }
    }
    const out = [], bgProcs = [], cmdsByTalk = new Map();
    const isMcp = mcpMatcher(await mcpServers([...byDir.keys()]).catch(() => [])), aux = cmd => isAuxProcess(cmd) || isMcp(cmd);
    const isAgentCmd = cmd => AGENT_BIN.test(cmd.split(/\s+/)[0]) || /^(?:\S*\/)?(?:node|bun)\s+\S*(?:codex|claude|agy)\S*/.test(cmd);
    const walk = (r, parent, talk) => {
      for (const k of kids.get(r.pid) || []) {
        const bin = AGENT_BIN.exec(k.cmd.split(/\s+/)[0]) || (/^(?:\S*\/)?(?:node|bun)\s+\S*(codex|claude|agy)\S*/.exec(k.cmd));
        if (bin) {
          const id = `p${k.pid}`;
          out.push({ id, kind: 'agent', parent, talk, agent: bin[1], name: bin[1], task: taskOfCmd(k.cmd), phase: 'run', since: k.etime });
          walk(k, id, talk);
        } else walk(k, parent, talk);
      }
    };
    const live = [];
    for (const r of roots) {
      const t = talkOf.get(r.pid);
      if (!t) continue;
      walk(r, t, t);
      // 进程树兜底：Agent 根进程底下仍在跑的非 MCP/非子 Agent 长命令（>= 5 秒），就算记录漏判也能检出它在干活
      for (const k of kids.get(r.pid) || []) {
        if (isAgentCmd(k.cmd) || aux(k.cmd)) continue;
        const dur = etimeMs(k.etime);
        if (dur < 5000) continue;
        // 这一轮里才起的是它正等着跑完的前台命令，不是挂在后台的（算进去的话，重启后会叫它把跑完的命令再跑一遍）
        if (turnAt.has(t) && now() - dur >= turnAt.get(t) - 2000) continue;
        const isBareShell = /^(?:-\S*|(?:\/usr\/bin\/|\/bin\/)?(?:zsh|bash|sh))$/.test(k.cmd.trim());
        if (isBareShell && !(kids.get(k.pid)?.length)) continue;
        bgProcs.push({ id: `pj${k.pid}`, kind: 'job', parent: t, talk: t, name: '后台命令', task: cut(shortCmd(k.cmd), 60), phase: 'run', at: now() - dur });
      }
      const sid = /--(?:resume|session-id)[= ]([0-9a-f-]{36})/.exec(r.cmd)?.[1];
      // 它底下全部子孙进程的命令行：后台命令、Monitor 还在不在，看这里有没有它那条命令
      const cmds = [], nonAux = [], down = (p, served = false) => {
        for (const k of kids.get(p) || []) {
          cmds.push(k.cmd);
          const isBareShell = /^(?:-\S*|(?:\/usr\/bin\/|\/bin\/)?(?:zsh|bash|sh))$/.test(k.cmd.trim());
          const mcp = served || isMcp(k.cmd);   // 服务自己又起的（uv 起 python、npx 起 node）跟着它算
          if (!mcp && !isAuxProcess(k.cmd) && !(isBareShell && !(kids.get(k.pid)?.length))) nonAux.push(k.cmd);
          down(k.pid, mcp);
        }
      };
      down(r.pid);
      cmdsByTalk.set(t, [...(cmdsByTalk.get(t) || []), ...nonAux]);
      if (sid) live.push({ talk: t, sid, startedAt: now() - etimeMs(r.etime), cmds });
    }
    // alive：有 Agent 进程活着的对话（Antigravity 子 Agent 跑长工具时靠它判断）
    return { agents: out, live, alive: new Set(talkOf.values()), bgProcs, cmdsByTalk };
  }

  // Windows 查不到别的进程的工作目录，从进程树对不回是哪段对话：活着的对话照对话服务报的算，后台命令还在不在拿整张进程表核对。
  // 查进程表要起 PowerShell，记录里真有后台任务才查，一次快照里共用一份；没拿到就报错，不当成后台没活
  function reported(liveSessions, nodes) {
    if (!liveSessions) throw new Error('对话清单没拿到');
    const ids = new Set(nodes.map(n => n.id)), mine = liveSessions.filter(s => ids.has(s.id));
    let table = null;
    const cmds = () => (table ||= rowsOf().then(rows => { if (!rows.length) throw new Error('进程表没拿到'); return rows.map(r => r.cmd); }));
    return { agents: [], alive: new Set(mine.map(s => s.id)), live: mine.filter(s => s.agent === 'claude' && s.native).map(s => ({ talk: s.id, sid: s.native, startedAt: Number(s.startedAt) || 0, cmds })) };
  }

  // 活着的对话挂着的后台任务：读它那份 Claude 记录的尾部
  async function jobs(live, nodes) {
    const out = [];
    for (const { talk, sid, startedAt, cmds = null } of live) {
      const n = nodes.find(x => x.id === talk);
      if (!n?.dir) continue;
      let file = path.join(claudeDir, encodeDir(await real(n.dir)), `${sid}.jsonl`);
      if (!(await stat(file).catch(() => null))) file = path.join(claudeDir, encodeDir(n.dir), `${sid}.jsonl`);
      const sc = await follow(followed, file, startedAt - 60e3, claudeScanner).catch(() => null);
      const { jobs: list, wake } = sc ? sc.background({ now: now(), startedAt: startedAt - 60e3 }) : { jobs: [], wake: 0 };
      // 输出文件：回话里写了的照写；Monitor 这类没写的，到同一个任务目录里按编号找
      const dirs = [...new Set([...list.filter(j => j.out).map(j => path.dirname(j.out)), ...claudeTaskRoots().map(r => path.join(r, encodeDir(n.dir), sid, 'tasks'))])];
      const outOf = async j => { if (j.out) return j.out; for (const d of dirs) { const f = path.join(d, `${j.id}.output`); if (await stat(f).catch(() => null)) return f; } return ''; };
      const have = typeof cmds === 'function' ? (list.length ? await cmds() : null) : cmds;
      for (const j of list) {
        if (j.name === 'Agent' || j.name === 'Task') continue; // 后台子 Agent 在上面按 subagents 记录列了
        if (!running(j, have)) continue;
        const i = j.input || {};
        out.push({ id: `j${j.id}`, kind: 'job', parent: talk, talk, name: JOB_NAMES[j.name] || j.name, task: cut(i.description || i.command || toolLabel(j.name, i), 60), phase: 'run', at: j.at, out: await outOf(j) });
      }
      if (wake) { const t = new Date(wake); out.push({ id: `w${talk}`, kind: 'job', parent: talk, talk, name: '定时回来', task: `${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')} 回来接着干`, phase: 'wait', at: wake }); }
    }
    return out;
  }

  // 子 Agent 还在不在跑：派它的那份 Claude 进程还活着（live 里有这个会话、它是进程起来以后开的）就只认记录里写没写做完，
  // 不看多久没动静（子 Agent 跑长命令、等它自己的后台任务时记录可以很久不写）；进程不归平台管的，才退回「十分钟没动静算没了」
  async function subagents(nodes, live = []) {
    const out = [];
    const since = new Map(live.map(l => [l.sid, l.startedAt]));
    for (const n of nodes) {
      if (!n.dir) continue;
      // 记录按真实路径归目录，对话目录经软链时两个名字都看
      const bases = [...new Set([await real(n.dir), n.dir].map(d => path.join(claudeDir, encodeDir(d))))];
      for (const [base, sess] of (await Promise.all(bases.map(async b => (await readdir(b).catch(() => [])).map(x => [b, x])))).flat()) {
        const dir = path.join(base, sess, 'subagents');
        for (const f of (await readdir(dir).catch(() => [])).filter(x => x.endsWith('.jsonl'))) {
          const file = path.join(dir, f), st = await stat(file).catch(() => null);
          if (!st) continue;
          const up = since.get(sess);
          if (up !== undefined ? st.mtimeMs < up - 60e3 : now() - st.mtimeMs > RUN_FRESH_MS) continue;
          let meta = {};
          try { meta = JSON.parse(await readFile(file.replace(/\.jsonl$/, '.meta.json'), 'utf8').catch(() => '{}')) || {}; } catch { meta = {}; }
          if (meta.finished) continue;
          const end = await tail(file);
          if (interrupted(end)) continue;
          out.push({ id: `s${f.replace(/^agent-|\.jsonl$/g, '')}`, kind: 'agent', parent: n.id, talk: n.id, agent: 'claude', name: meta.agentType || '子 Agent', task: cut(meta.description, 60), step: lastStep(end), model: meta.model || '', phase: 'run', at: st.mtimeMs, file });
        }
      }
    }
    return out;
  }

  // 活着的 Antigravity 对话挂着的后台任务与子 Agent：读 ~/.gemini/antigravity-cli/brain/<会话>/.system_generated/logs/transcript.jsonl
  async function liveAgySubs(subs, parentAlive) {
    const out = [];
    for (const a of subs) {
      const subLog = path.join(agyDir, a.id, '.system_generated', 'logs', 'transcript.jsonl');
      const subSt = await stat(subLog).catch(() => null);
      if (subSt) {
        const text = await tail(subLog, 16 * 1024);
        if (!agySubAlive(text, subSt.mtimeMs, now(), { parentAlive })) continue;
      } else if (now() - (Number(a.at) || 0) > RUN_FRESH_MS) {
        continue;
      }
      out.push({ ...a, subFile: subSt ? subLog : '' });
    }
    return out;
  }

  async function agyJobs(liveSessions, nodes, alive = new Set(), cmdsByTalk = new Map()) {
    const out = [];
    const allowed = new Set(nodes.map(n => n.id));
    for (const s of liveSessions) {
      if (s.agent !== 'antigravity' || !s.native || !allowed.has(s.id)) continue;
      if (!/^[0-9a-f-]{36}$/i.test(s.native)) continue;
      const file = path.join(agyDir, s.native, '.system_generated', 'logs', 'transcript.jsonl');
      if (!(await stat(file).catch(() => null))) continue;
      const since = (Number(s.startedAt) || 0) - 60e3;
      const sc = await follow(followed, file, since, () => agyScanner({ brainDir: agyDir })).catch(() => null);
      const { jobs: list, agents: subs, wake } = sc ? sc.background({ now: now(), startedAt: since }) : { jobs: [], agents: [], wake: 0 };
      const liveCmds = cmdsByTalk.has(s.id) ? cmdsByTalk.get(s.id) : null;
      for (const j of list) {
        // 后台命令（run_command）如果已运行超过 10 秒且操作系统进程树里该对话底下已无任何非 MCP 命令子进程，说明命令已异常退出，不再长期挂假任务
        if (j.name === '后台命令' && Array.isArray(liveCmds) && liveCmds.length === 0 && now() - (Number(j.at) || 0) > 10000) continue;
        const outFile = j.out && (await stat(j.out).catch(() => null)) ? j.out : '';
        out.push({ id: `aj${j.id}`, kind: 'job', parent: s.id, talk: s.id, name: j.name || '后台命令', task: cut(j.task, 60), phase: 'run', at: j.at, out: outFile });
      }
      for (const a of await liveAgySubs(subs, alive.has(s.id))) {
        out.push({ id: `as${a.id.slice(0, 12)}`, kind: 'agent', parent: s.id, talk: s.id, agent: 'antigravity', name: cut(a.name || '子 Agent', 30), task: cut(a.task, 60), phase: 'run', at: a.at, ...(a.subFile ? { file: a.subFile } : {}) });
      }
      if (wake) {
        const t = new Date(wake);
        out.push({ id: `aw${s.id}`, kind: 'job', parent: s.id, talk: s.id, name: '定时回来', task: `${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')} 回来接着干`, phase: 'wait', at: wake });
      }
    }
    return out;
  }

  async function snapshot(scope = 'catbox', { talks = false } = {}) {
    const all = (await tree.nodes()).filter(n => !n.missing);
    const nodes = scope === 'catbox' ? all : all.filter(n => n.id === scope || n.id.startsWith(`${scope}.`));
    const byDir = new Map();
    for (const n of nodes) if (n.dir) byDir.set(await real(n.dir), n.id);
    const listed = sessions ? await sessions().catch(() => null) : [];
    const turnAt = new Map((listed || []).filter(s => s.phase === 'run' || s.phase === 'ask').map(s => [s.id, Number(s.runAt) || 0]));
    const got = rowsOf ? null : await processes(byDir, turnAt);
    const procRes = got || reported(listed, nodes), liveSessions = listed || [];
    const { agents: procs, live, alive, bgProcs = [], cmdsByTalk = new Map() } = procRes;
    const [subs, claudeJobs, agyItems] = await Promise.all([subagents(nodes, live), jobs(live, nodes), agyJobs(liveSessions, nodes, alive, cmdsByTalk)]);
    const hasTrackedJob = new Set([...claudeJobs, ...agyItems].filter(x => x.kind === 'job').map(x => x.talk));
    const fallbackJobs = bgProcs.filter(x => !hasTrackedJob.has(x.talk));
    const agents = [...subs, ...procs, ...claudeJobs, ...agyItems, ...fallbackJobs];
    const state = talks
      ? (sessions ? new Map(liveSessions.map(x => [x.id, x.phase])) : await phases().catch(() => new Map()))
      : new Map();
    const busy = id => { const p = state.get(id); return p === 'run' || p === 'ask' ? p : ''; };
    // 加 talks 时，后台仍有任务的对话也列上（没有 busy，phase 'anchor'）。
    const waiting = talks ? new Set(await Promise.resolve().then(waits).catch(() => [])) : new Set();
    const ids = [...new Set([...agents.map(a => a.talk), ...nodes.filter(n => busy(n.id) || waiting.has(n.id)).map(n => n.id)])];
    const anchors = ids.map(id => { const n = nodes.find(x => x.id === id), b = busy(id); return { id, kind: 'talk', name: n?.name || id, parent: '', phase: b ? (b === 'ask' ? 'wait' : 'run') : 'anchor', ...(b ? { busy: b } : {}) }; });
    return { nodes: [...anchors, ...agents.map(({ talk, ...a }) => a)] };
  }

  // 检出已收到后台任务完成通知、但 agy acp 未自动发起下一轮的空闲 Antigravity 对话
  async function pendingWakes() {
    const out = {};
    if (!sessions) return out;
    const [nodes, liveSessions] = await Promise.all([
      tree.nodes().then(ns => ns.filter(n => !n.missing)).catch(() => []),
      sessions().then(l => l || [], () => []),
    ]);
    const allowed = new Set(nodes.map(n => n.id));
    for (const s of liveSessions) {
      if (s.agent !== 'antigravity' || !s.native || !allowed.has(s.id)) continue;
      if (s.phase === 'run' || s.phase === 'ask') continue;
      if (!/^[0-9a-f-]{36}$/i.test(s.native)) continue;
      const file = path.join(agyDir, s.native, '.system_generated', 'logs', 'transcript.jsonl');
      if (!(await stat(file).catch(() => null))) continue;
      const since = (Number(s.startedAt) || 0) - 60e3;
      const sc = await follow(followed, file, since, () => agyScanner({ brainDir: agyDir })).catch(() => null);
      const { jobs: list, agents: subs, unhandledWake } = sc ? sc.background({ now: now(), startedAt: since }) : { jobs: [], agents: [], unhandledWake: null };
      if (!unhandledWake || list.length) continue;
      if ((await liveAgySubs(subs, true)).length) continue;
      out[s.id] = unhandledWake;
    }
    return out;
  }

  async function handle({ req, url, send }) {
    if (req.method === 'GET' && url.pathname === '/api/cluster') { send(200, await snapshot(url.searchParams.get('id') || 'catbox', { talks: url.searchParams.get('talks') === '1' })); return true; }
    return false;
  }
  return { snapshot, pendingWakes, handle };
}
