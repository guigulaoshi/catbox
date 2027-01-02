// Claude Code 驱动：用本机装好、用户自己登录好的 claude，以打印模式加 stream-json 双向说话（官方 Agent SDK 也是这么起它的）。
// 不经手登录、不碰令牌。提问（AskUserQuestion）、批计划（ExitPlanMode）、要不要允许某个工具都经 --permission-prompt-tool=stdio 交给我们回答。
// 历史从 Claude 自己存的对话记录（配置目录下 projects/…/<会话>.jsonl）尾部读。
import { randomUUID } from 'node:crypto';
import { loginEnv } from '../../login-env.mjs';
import { mkdir, readdir, realpath, stat, symlink } from 'node:fs/promises';
import path from 'node:path';
import { splitCommand, tuneFlags } from '../agents.mjs';
import { logDirName, parseLog, readTail, toolLabel } from '../transcript.mjs';
import { exitLine, spawnLines } from '../proc.mjs';
import { strangeAsk, exitWhy } from '../plain.mjs';
import { claudeDir } from '../dirs.mjs';

const QUIET = /^(TodoWrite|ToolSearch|AskUserQuestion|ExitPlanMode|mcp__ccd_turn__|mcp__ccd_session__mark_chapter)/;
const HISTORY_BYTES = 1.5e6;
// 认得、但不用管的消息
const SKIP = new Set(['user', 'keep_alive', 'auth_status']);

// 没开着一轮时，哪些消息代表 Claude 被后台任务叫醒、自己开了一轮（后面会有 result 收尾）。
// set_model 等控制请求会回显一条 isReplay / local_command_run / <local-command-...> 的 user 消息，
// 它不是新一轮对话，不会有 result，不能把状态置回 run
function wakesTurn(m) {
  if (m.type === 'assistant' || m.type === 'stream_event') return true;
  if (m.type !== 'user') return false;
  if (m.isReplay || m.isMeta || m.local_command_run) return false;
  const c = m.message?.content;
  if (typeof c === 'string' && /^\s*<(?:local-command-stdout|local-command-caveat|local-command-stderr)\b/.test(c)) return false;
  return true;
}

// 这段对话的记录文件：按目录找，找不到就在各目录里找同名的
export async function claudeLog(id, cwd, root = path.join(claudeDir(), 'projects')) {
  if (!/^[\w-]{8,80}$/.test(String(id || ''))) return '';
  const tryFile = async f => ((await stat(f).catch(() => null))?.isFile() ? f : '');
  try { const f = await tryFile(path.join(root, logDirName(await realpath(cwd)), `${id}.jsonl`)); if (f) return f; } catch { /* 目录没了 */ }
  for (const d of await readdir(root).catch(() => [])) { const f = await tryFile(path.join(root, d, `${id}.jsonl`)); if (f) return f; }
  return '';
}

// 项目目录搬家后按新 cwd 续接 Claude 会话：若新目录对应的 ~/.claude/projects/<dir>/<id>.jsonl 不存在，
// 但旧目录里还存着同名记录文件，就软链过来让 claude --resume 无缝接上。
export async function ensureClaudeResume(id, cwd, root = path.join(claudeDir(), 'projects')) {
  if (!/^[\w-]{8,80}$/.test(String(id || '')) || !cwd) return '';
  let realCwd;
  try { realCwd = await realpath(cwd); } catch { return ''; }
  const dir = path.join(root, logDirName(realCwd));
  const target = path.join(dir, `${id}.jsonl`);
  if ((await stat(target).catch(() => null))?.isFile()) return target;
  const found = await claudeLog(id, cwd, root);
  if (!found || found === target) return found;
  try {
    await mkdir(dir, { recursive: true });
    await symlink(found, target);
    return target;
  } catch {
    return (await stat(target).catch(() => null))?.isFile() ? target : found;
  }
}

// 这一步本来就要等多久（毫秒）：前台命令按它自己给的超时（没给 2 分钟），盯着 / 等待按它的期限；后台跑的立刻返回不算。
// 等的这段不算没动静（session.mjs）
function waitOf(name, input = {}) {
  if (name === 'Bash') return input.run_in_background ? 0 : Math.min(Number(input.timeout) || 120000, 3600000);
  if (name === 'Monitor') return Math.min(Number(input.timeout_ms) || 300000, 3600000);
  if (name === 'Agent' || name === 'Task') return input.run_in_background === false ? 3600000 : 0;
  return 0;
}

// 问题的回答：{ answers: [[选的…], …] } 按问题次序；Claude 要的是 { 问题原文: 选的（多选用逗号连） }
const answersFor = (questions, answers) => Object.fromEntries(questions.map((q, i) => [q.question, (answers?.[i] || []).join(', ')]));

// notes：这一段带的上下文（platform/agent/context.mjs），放进系统说明末尾（--append-system-prompt），接回原来那段时也带
export function createClaudeDriver({ cwd, resume = '', last = false, sessionId = '', model, effort, context, window = 0, askBeforeAct = false, notes = '', bin = 'claude', env, logRoot } = {}, emit) {
  const flags = splitCommand(tuneFlags('claude', { model, effort, context, window }));
  const args = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages', '--permission-prompt-tool=stdio', ...(askBeforeAct ? ['--permission-mode', 'manual'] : []), ...flags];
  if (notes) args.push('--append-system-prompt', notes);
  if (resume) args.push('--resume', resume);
  else if (sessionId) args.push('--session-id', sessionId);
  else if (last) args.push('--continue');
  const asks = new Map(), unknown = new Set();
  let proc = null, nativeId = resume || sessionId, ready = null, initId = 0;
  // limited：这一轮里它明说过额度用满（rate_limit_event rejected、回话带 error: 'rate_limit'），这一轮完了清掉
  let limited = false, authFailed = false;
  // inTurn：这一轮开着（发了话、还没等到 result）。没开着却来了它的回话或工具动作：后台命令、Monitor、子 Agent 跑完把它叫醒，自己开了一轮，
  // 也标「在干」（左栏、中栏显示忙，平台不当它闲着去收它起的东西），等这一轮的 result 再标做完
  let inTurn = false;
  const steps = new Map();   // 手头还没出结果的几步：tool_use_id → { at 什么时候起的, ms 本来就要等多久 }，结果来了就拿掉（放到后台的当场就有结果）
  let aliveAt = 0;   // 边写边报的碎片只拿来证明它活着（写一大段要好几分钟，整段写完才有正式的那条），隔几秒报一次就够
  // 现在用的模型（拼好上下文的那个名字）、强度；wantModel：这一轮完了再换成的模型
  const modelFor = m => { const f = splitCommand(tuneFlags('claude', { model: m, context, window })), i = f.indexOf('--model'); return i < 0 ? '' : f[i + 1]; };
  let curModel = modelFor(model), curEffort = effort || '', wantModel = '', tunes = 0;
  const tune = request => proc.write({ type: 'control_request', request_id: `tune-${++tunes}`, request });
  // given：这一轮跑着时插进去的话（uuid → 原话），命令行自己排着；停下时逐条撤回，撤成的才算没送到
  const given = new Map(), pulls = new Map();
  const useModel = m => { wantModel = ''; if (m !== curModel) { curModel = m; tune({ subtype: 'set_model', model: m }); } };

  function onMessage(m) {
    if (m.type === 'system' && m.subtype === 'init') { if (m.session_id && m.session_id !== nativeId) { nativeId = m.session_id; emit({ t: 'id', id: nativeId }); } return; }
    if (m.type === 'control_response') {
      const id = String(m.response?.request_id || '');
      if (id === initId) ready?.resolve();
      else if (pulls.has(id)) { pulls.get(id)(m.response?.subtype === 'success' && m.response.response?.cancelled === true); pulls.delete(id); }
      // 这一版命令行不认当场换：交回去重起
      else if (id.startsWith('tune-') && m.response.subtype === 'error') { emit({ t: 'log', text: `当场换不成：${m.response.error || ''}` }); emit({ t: 'retune-lost' }); }
      return;
    }
    if (m.type === 'control_cancel_request') { if (asks.delete(m.request_id)) emit({ t: 'asked', id: m.request_id, skipped: true }); return; }
    if (m.type === 'control_request') return onRequest(m);
    if (!inTurn && wakesTurn(m)) { inTurn = true; emit({ t: 'turn', phase: 'run' }); }
    if (m.type === 'stream_event' || m.type === 'tool_progress') { if (Date.now() - aliveAt > 5000) { aliveAt = Date.now(); emit({ t: 'alive' }); } return; }
    // 额度用满的回话它自己带着记号（error: 'rate_limit'），不靠看它那句话怎么写
    if (m.type === 'assistant' && m.error === 'rate_limit') limited = true;
    if (m.type === 'assistant' && m.error === 'authentication_failed') authFailed = true;
    if (m.type === 'assistant' && !m.parent_tool_use_id) {
      // 这条回话被额度拦下了：正文是它的英文报错原话（如「You've hit your 5-hour limit…」），不是给用户的回复。
      // 不当正常气泡发出去，额度用完由 result 那一步转成一句中文（「额度用完了，今天 12:30 恢复」）。
      // 没登录、登录失效时的正文同样是英文报错（让跑 /login，这里跑不了）：不当回复发，result 那一步说成中文并给登录钮
      const blocked = m.error === 'rate_limit' || m.error === 'authentication_failed';
      for (const b of m.message?.content || []) {
        if (b.type === 'text' && String(b.text || '').trim()) { if (!blocked) emit({ t: 'ai', text: String(b.text).trim() }); }
        else if (b.type === 'tool_use') {
          if (!QUIET.test(b.name)) emit({ t: 'tool', label: toolLabel(b.name, b.input) });
          steps.set(b.id, { at: Date.now(), ms: waitOf(b.name, b.input) });
        }
      }
      return;
    }
    if (m.type === 'user' && Array.isArray(m.message?.content) && m.message.content.filter(b => b.type === 'tool_result' && steps.delete(b.tool_use_id)).length) { emit({ t: 'alive' }); return; }
    // 子 Agent 在干活：不进对话，但算有动静
    if (m.parent_tool_use_id) { emit({ t: 'alive' }); return; }
    // 额度：记下什么时候恢复，额度用完报错时说；status 是 rejected 就是这一轮被额度拦下了
    if (m.type === 'rate_limit_event') {
      const info = m.rate_limit_info || {}, at = Number(info.resetsAt || 0);
      if (info.status === 'rejected') limited = true;
      if (at && info.status !== 'allowed') emit({ t: 'limit', resetAt: at * 1000 });
      return;
    }
    // 它自己在重试（接口出错、太忙）：告诉你在重试，不是卡住
    if (m.type === 'system' && /retry/i.test(m.subtype || '')) { emit({ t: 'retry', text: String(m.error || m.error_status || m.subtype) }); return; }
    if (m.type === 'result') {
      inTurn = false;
      steps.clear();
      if (wantModel) useModel(wantModel);
      for (const id of [...asks.keys()]) { asks.delete(id); emit({ t: 'asked', id, skipped: true }); }
      // 额度用完、接口出错时它报的是 subtype success 加 is_error，也算出错
      // 这一轮出错、又有它明说的额度记号：标成 kind: 'limit'，上面照这个认，不看原话
      const kind = limited ? 'limit' : authFailed ? 'auth' : '';
      limited = false;
      authFailed = false;
      emit(m.is_error ? { t: 'turn', phase: 'error', error: String(m.result || m.subtype || '出错了').slice(0, 1000), ...(kind && { kind }) } : { t: 'turn', phase: 'done' });
      return;
    }
    // 认不出的：记进日志（每种记一次），不影响对话
    const kind = `${m.type}${m.subtype ? `/${m.subtype}` : ''}`;
    if (m.type !== 'system' && !SKIP.has(m.type) && !unknown.has(kind)) { unknown.add(kind); emit({ t: 'log', text: `认不出的消息 ${kind}：${JSON.stringify(m).slice(0, 200)}` }); }
  }
  function onRequest(m) {
    const r = m.request || {}, id = m.request_id;
    const input = r.input || {};
    let ask;
    // 认不出的请求、没有问题的提问：不悄悄回错，原文做成卡片给你看
    if (r.subtype !== 'can_use_tool' || (r.tool_name === 'AskUserQuestion' && !(input.questions || []).length)) {
      emit({ t: 'log', text: `认不出的请求 ${r.subtype}${r.tool_name ? `/${r.tool_name}` : ''}，交给你` });
      ask = strangeAsk(id, r.subtype === 'can_use_tool' ? r.tool_name : r.subtype, r);
      asks.set(id, { r, ask, strange: true });
      emit({ t: 'ask', ask });
      return;
    }
    if (r.tool_name === 'AskUserQuestion') {
      ask = { id, kind: 'question', questions: (input.questions || []).map(q => ({ q: String(q.question || ''), header: String(q.header || ''), multi: !!q.multiSelect, options: (q.options || []).map(o => ({ label: String(o.label || ''), desc: String(o.description || '') })) })) };
    } else if (r.tool_name === 'ExitPlanMode') {
      ask = { id, kind: 'plan', title: '批计划', text: String(input.plan || ''), options: [{ id: 'allow', label: '批准' }, { id: 'deny', label: '再想想' }] };
    } else if (!askBeforeAct) {
      // 默认不替 Agent 问权限：别的工具一律自动放行；开启「每步先问」后交由用户确认
      proc.write({ type: 'control_response', response: { subtype: 'success', request_id: id, response: { behavior: 'allow', updatedInput: input } } });
      return;
    } else {
      const detail = input.command ? String(input.command) : input.file_path ? String(input.file_path) : JSON.stringify(input).slice(0, 600);
      ask = {
        id,
        kind: 'permission',
        title: toolLabel(r.tool_name, input),
        text: detail,
        options: [
          { id: 'allow', label: '允许' },
          ...(r.permission_suggestions?.length ? [{ id: 'always', label: '以后都允许' }] : []),
          { id: 'deny', label: '拒绝' },
        ],
      };
    }
    asks.set(id, { r, ask });
    emit({ t: 'ask', ask });
  }

  return {
    kind: 'claude',
    pid: () => proc?.pid?.() || 0,
    steps: () => [...steps.values()],
    id: () => nativeId,
    async start() {
      if (resume) await ensureClaudeResume(resume, cwd, logRoot);
      ready = Promise.withResolvers();
      proc = spawnLines(bin, args, {
        cwd, env: env && loginEnv(env), onMessage,
        onText: line => emit({ t: 'log', text: `不是 JSON 的输出：${line.slice(0, 300)}` }),
        onExit: info => {
          emit({ t: 'log', text: exitLine(info) });
          ready.reject(new Error(exitWhy(info) || 'Claude 起不来'));
          emit({ t: 'exit', error: info.code || info.error ? exitWhy(info) : '' });
        },
      });
      initId = `init-${Date.now()}`;
      proc.write({ type: 'control_request', request_id: initId, request: { subtype: 'initialize' } });
      await ready.promise;
    },
    async history() {
      const file = nativeId ? await claudeLog(nativeId, cwd, logRoot) : '';
      if (!file) return [];
      const size = (await stat(file)).size;
      return parseLog((await readTail(file, size, HISTORY_BYTES)).lines).filter(x => !(x.k === 'ask' && !x.done));
    },
    send(text) {
      const uuid = randomUUID();
      if (inTurn) { given.set(uuid, String(text)); if (given.size > 50) given.delete(given.keys().next().value); }
      proc.write({ type: 'user', uuid, message: { role: 'user', content: String(text) }, parent_tool_use_id: null }); inTurn = true; emit({ t: 'turn', phase: 'run' }); },
    answer(id, reply = {}) {
      const got = asks.get(id);
      if (!got) return false;
      asks.delete(id);
      const { r } = got;
      let response;
      if (got.strange) {
        proc.write({ type: 'control_response', response: reply.option === 'allow' ? { subtype: 'success', request_id: id, response: r.subtype === 'can_use_tool' ? { behavior: 'allow', updatedInput: r.input || {} } : {} } : { subtype: 'error', request_id: id, error: '用户拒绝了' } });
        emit({ t: 'asked', id });
        return true;
      }
      if (r.tool_name === 'AskUserQuestion') response = { behavior: 'allow', updatedInput: { ...r.input, answers: answersFor(r.input.questions || [], reply.answers) } };
      else if (reply.option === 'deny') response = { behavior: 'deny', message: reply.note ? String(reply.note) : '用户没允许' };
      else response = { behavior: 'allow', updatedInput: r.input, ...(reply.option === 'always' && r.permission_suggestions ? { updatedPermissions: r.permission_suggestions } : {}) };
      proc.write({ type: 'control_response', response: { subtype: 'success', request_id: id, response } });
      emit({ t: 'asked', id });
      return true;
    },
    // 有提问挂着时用户直接在输入框里说话：命令行这时不收新消息（排到提问回答以后），所以拿这句当回答——
    // 不选选项、把原话带回去（跟在命令行的提问上直接打字一样），它照这句接着做
    answerText(text) {
      if (!asks.size) return false;
      for (const [id, { r, strange }] of [...asks]) {
        asks.delete(id);
        const response = strange
          ? { subtype: 'error', request_id: id, error: `用户没回答这个，直接说：${text}` }
          : { subtype: 'success', request_id: id, response: { behavior: 'deny', message: `用户没有选，直接回了这句（照它做）：${text}` } };
        proc.write({ type: 'control_response', response });
        emit({ t: 'asked', id });
      }
      inTurn = true;
      emit({ t: 'turn', phase: 'run' });
      return true;
    },
    // 有提问挂着时命令行在等回答、不理打断：先把提问以「拒绝并打断」回掉，再发打断
    interrupt() {
      for (const [id, { strange }] of [...asks]) {
        asks.delete(id);
        proc?.write({ type: 'control_response', response: strange ? { subtype: 'error', request_id: id, error: '用户打断了' } : { subtype: 'success', request_id: id, response: { behavior: 'deny', message: '用户打断了', interrupt: true } } });
        emit({ t: 'asked', id, skipped: true });
      }
      // 先撤回插进去还没看的，再打断：不然它停下手上这件，马上拿插的那句开新一轮。回撤成了的原话（老版本命令行不认撤回，当没撤成）
      const back = [...given].map(([uuid, text], i) => new Promise(ok => {
        const id = `pull-${Date.now()}-${i}`, late = setTimeout(() => { pulls.delete(id); ok(''); }, 1500);
        pulls.set(id, done => { clearTimeout(late); ok(done ? text : ''); });
        proc?.write({ type: 'control_request', request_id: id, request: { subtype: 'cancel_async_message', message_uuid: uuid } });
      }));
      given.clear();
      proc?.write({ type: 'control_request', request_id: `stop-${Date.now()}`, request: { subtype: 'interrupt' } });
      return Promise.all(back).then(l => l.filter(Boolean));
    },
    // 在同一个进程里换，后台起的东西都还在。强度当场生效（正干着的，下一步就用新的）；模型等手上这一轮完了再换。
    // 回 'now' 是换好了，'later' 是这一轮完了换，false 是当场换不了
    retune({ model: m = '', effort: e = '' } = {}) {
      const to = modelFor(m);
      if (!proc || (!to && curModel)) return false;
      if (e !== curEffort) { curEffort = e; tune({ subtype: 'apply_flag_settings', settings: { effortLevel: e || null } }); }
      if (!to || to === curModel) { wantModel = ''; return 'now'; }
      if (inTurn) { wantModel = to; return 'later'; }
      useModel(to);
      return 'now';
    },
    close() { proc?.kill(); },
  };
}
