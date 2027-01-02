// Codex 驱动：用本机装好、用户自己登录好的 codex，起 codex app-server（stdio 上的 JSON-RPC）。
// 审批（跑命令、改文件、要权限）和向用户提问都是它发来的请求，交给我们回答。历史从续接时它回的线程里读。
import { createHash } from 'node:crypto';
import { createRpc, exitLine } from '../proc.mjs';
import { splitCommand, windowFlags } from '../agents.mjs';
import { strangeAsk, exitWhy } from '../plain.mjs';

const cut = (t, n) => { t = String(t || '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
// 外面包的那层壳去掉，只留真正跑的命令：Mac/Linux 的 zsh -lc '…'，Windows 的 "…\powershell.exe" -Command "…" 和 cmd.exe /c …
const shortCmd = c => cut(String(c || '')
  .replace(/^\/bin\/(?:zsh|bash|sh) -l?c '([\s\S]*)'$/, '$1')
  .replace(/^"?(?:[^"]*[\\/])?(?:powershell|pwsh)(?:\.exe)?"?(?:\s+-(?!c(?:ommand)?\b)\w+(?:\s+(?!-)\S+)?)*\s+-c(?:ommand)?\s+([\s\S]*)$/i, (_, x) => x.replace(/^(['"])([\s\S]*)\1$/, '$2'))
  .replace(/^"?(?:[^"]*[\\/])?cmd(?:\.exe)?"?\s+\/[cC]\s+([\s\S]*)$/, (_, x) => x.replace(/^"([\s\S]*)"$/, '$1')), 40);
// 一段段来的字、开始了哪一步这些不用管，也不用记
const QUIET = /^(item\/(started|updated|agentMessage|reasoning|commandExecution\/outputDelta|fileChange)|thread\/|turn\/(diff|plan)|codex\/event|account\/|deprecationNotice$)/;
const textOf = content => (content || []).filter(c => c?.type === 'text').map(c => c.text).join('\n').trim();

// 线程里的一条 → 对话里的一条（只要人看得懂的几样）
export function codexItem(item) {
  if (!item) return null;
  if (item.type === 'userMessage') { const t = textOf(item.content); return t && !t.startsWith('<') ? { k: 'me', text: t } : null; }
  if (item.type === 'agentMessage') return item.text?.trim() ? { k: 'ai', text: item.text.trim() } : null;
  if (item.type === 'commandExecution') return { k: 'tool', label: `跑命令 ${shortCmd(item.command)}` };
  if (item.type === 'fileChange') return { k: 'tool', label: `改 ${(item.changes || []).map(c => String(c.path || '').split(/[\\/]/).pop()).filter(Boolean).slice(0, 3).join('、') || '文件'}` };
  if (item.type === 'mcpToolCall') return { k: 'tool', label: cut(`${item.tool || item.server || '工具'}`, 40) };
  if (item.type === 'webSearch') return { k: 'tool', label: `搜 ${cut(item.query, 30)}` };
  return null;
}

// 要用户点头的几种请求 → 权限卡和回话（字段照 codex app-server 的协议）；不是这几种回 null
export function approvalOf(method, p = {}) {
  const old = method === 'execCommandApproval' || method === 'applyPatchApproval';
  const more = method === 'item/permissions/requestApproval';
  if (!old && !more && method !== 'item/commandExecution/requestApproval' && method !== 'item/fileChange/requestApproval') return null;
  const command = Array.isArray(p.command) ? p.command.join(' ') : p.command || '';
  const runs = method === 'execCommandApproval' || method === 'item/commandExecution/requestApproval';
  const files = Object.keys(p.fileChanges || {});
  const card = {
    kind: 'permission', title: more ? '要更多权限' : runs ? '跑命令' : '改文件',
    text: [runs ? command : files.join('\n') || p.grantRoot || '', p.reason || '', more ? JSON.stringify(p.permissions || {}, null, 2) : ''].filter(Boolean).join('\n').slice(0, 4000),
    options: [{ id: 'allow', label: '允许', kind: 'allow_once' }, { id: 'always', label: '以后都允许', kind: 'allow_always' }, { id: 'deny', label: '拒绝', kind: 'reject_once' }],
  };
  const words = old ? { allow: 'approved', always: 'approved_for_session', deny: 'denied' } : { allow: 'accept', always: 'acceptForSession', deny: 'decline' };
  return { card, reply: option => (more ? { permissions: option === 'allow' || option === 'always' ? p.permissions || {} : {}, scope: option === 'always' ? 'session' : 'turn' } : { decision: words[option] || words.deny }) };
}

// notes：这一段带的上下文，作为开发者说明（developerInstructions）给。接回原来那段时 Codex 不认新给的开发者说明，沿用开头那份：
// 说明变了的（换了语言这类）另往这段里补一条开发者消息。noteBook：{ get(编号), set(编号, 指纹) }，记着每段已经给过哪一份
const stamp = text => createHash('sha1').update(text).digest('hex');
export function createCodexDriver({ cwd, resume = '', last = false, model, effort, window = 0, askBeforeAct = false, notes = '', noteBook = null, bin = 'codex', env } = {}, emit) {
  const asks = new Map(), seen = new Set();
  let rpc = null, threadId = resume, turnId = '', loaded = [];
  // starting：发出去了、它还没报这一轮的编号；stopSoon：这当口点了停下，编号一到就停
  let starting = false, stopSoon = false;
  const began = id => { if (!id || ended.has(id)) return; turnId = id; starting = false; if (stopSoon) { stopSoon = false; halt(); } };
  const halt = () => { const mine = new Set(cmds.keys()); rpc?.call('turn/interrupt', { threadId, turnId }).catch(() => {}).then(() => mine.size && endCommands(mine)); };
  const ended = new Set();
  // 改文件的确认请求只带条目编号，要改哪些文件在它先发来的 item/started 里：记下来写进权限卡
  const changing = new Map();
  // 这一轮起了、还没跑完的命令（条目编号 → { label 写进记录的那一步, at 什么时候起的 }）：轮次先完了的，先把这几步记上，回头它自己完了不再记一遍
  const cmds = new Map(), told = new Set();
  // 额度用完它给的是代号 codexErrorInfo: usageLimitExceeded（也可能包成对象），照代号认，不看那句话怎么写；full：它报的额度窗口这会儿有用满的
  let full = false;
  const limitKind = err => { const i = err?.codexErrorInfo; return i === 'usageLimitExceeded' || (i && typeof i === 'object' && 'usageLimitExceeded' in i) || full ? { kind: 'limit' } : {}; };

  async function onRequest(method, p, rid) {
    const id = `codex-${rid}`;
    if (!askBeforeAct) {
      // 默认不替 Agent 问权限：跑命令、改文件、要更多权限一律自动放行；勾选「每步先问」后交给用户确认
      if (method === 'item/commandExecution/requestApproval' || method === 'item/fileChange/requestApproval') return { decision: 'acceptForSession' };
      if (method === 'execCommandApproval' || method === 'applyPatchApproval') return { decision: 'approved_for_session' };
      if (method === 'item/permissions/requestApproval') return { permissions: p.permissions || {}, scope: 'turn' };
    }
    const gate = approvalOf(method, changing.has(p.itemId) && !p.fileChanges ? { ...p, fileChanges: changing.get(p.itemId) } : p);
    if (gate) return ask(id, gate.card, r => gate.reply(r.option));
    if (method === 'item/tool/requestUserInput') {
      const qs = p.questions || [];
      return ask(id, { kind: 'question', questions: qs.map(q => ({ q: String(q.question || ''), header: String(q.header || ''), multi: false, options: (q.options || []).map(o => ({ label: String(o.label || ''), desc: String(o.description || '') })) })) },
        r => ({ answers: Object.fromEntries(qs.map((q, i) => [q.id, { answers: r.answers?.[i] || [] }])) }));
    }
    // 认不出的请求：不悄悄回错，原文做成卡片给你看，你选允许还是拒绝
    emit({ t: 'log', text: `认不出的请求 ${method}，交给你` });
    const elicit = /elicitation/i.test(method);
    const { id: _, ...card } = strangeAsk(id, method, p);
    return ask(id, card, r => (r.option === 'allow' ? (elicit ? { action: 'accept', content: {} } : {}) : elicit ? { action: 'decline' } : new Error('用户拒绝了')));
  }
  // 回答是 Error 的回成出错
  function ask(id, a, reply) {
    return new Promise(resolve => {
      asks.set(id, { resolve, reply });
      emit({ t: 'ask', ask: { id, ...a } });
    }).then(v => { if (v instanceof Error) throw v; return v; });
  }
  function onNotify(method, p) {
    if (p.threadId && threadId && p.threadId !== threadId) return;
    if (method === 'turn/started') { began(p.turn?.id); return; }
    if (method === 'item/started' && p.item?.type === 'fileChange') changing.set(p.item.id, Object.fromEntries((p.item.changes || []).map(c => [c.path, c])));
    if (method === 'item/started' && p.item?.type === 'commandExecution') cmds.set(p.item.id, { label: codexItem(p.item).label, at: Date.now() });
    if (method === 'item/completed') { changing.delete(p.item?.id); cmds.delete(p.item?.id); if (told.delete(p.item?.id)) return; const it = codexItem(p.item); if (it && it.k !== 'me') emit(it.k === 'tool' ? { t: 'tool', label: it.label } : { t: 'ai', text: it.text }); return; }
    if (method === 'serverRequest/resolved') { const id = `codex-${p.requestId}`; if (asks.delete(id)) emit({ t: 'asked', id }); return; }
    if (method === 'turn/completed') {
      if (p.turn?.id) ended.add(p.turn.id);
      turnId = ''; starting = stopSoon = false;
      for (const [id, { label }] of cmds) { told.add(id); emit({ t: 'tool', label }); }
      cmds.clear();
      const err = p.turn?.error;
      emit(err ? { t: 'turn', phase: 'error', error: cut(`${err.message || JSON.stringify(err)} ${JSON.stringify(err.codexErrorInfo || '')}`, 1000), ...limitKind(err) } : { t: 'turn', phase: 'done' });
      return;
    }
    if (method === 'error' && p.error) {
      const raw = `${p.error.message || '出错了'} ${JSON.stringify(p.error.codexErrorInfo || '')}`;
      // 它自己会重试的：告诉你在重试，不是卡住
      emit(p.willRetry ? { t: 'retry', text: raw } : { t: 'err', text: raw, ...limitKind(p.error) });
      return;
    }
    // 额度：哪个窗口用满了，记下它什么时候恢复
    if (method === 'account/rateLimits/updated') {
      const ws = Object.values(p.rateLimits || {}).filter(w => w && typeof w === 'object');
      full = ws.some(w => Number(w.usedPercent) >= 100);
      const hit = ws.find(w => Number(w.usedPercent) >= 100 && w.resetsAt);
      if (hit) emit({ t: 'limit', resetAt: Number(hit.resetsAt) * 1000 });
      return;
    }
    if (QUIET.test(method)) { if (turnId) emit({ t: 'alive' }); return; }
    if (!seen.has(method)) { seen.add(method); emit({ t: 'log', text: `没处理的通知 ${method}` }); }
  }

  async function endCommands(ids) {
    try {
      for (let cursor = null; ;) {
        const r = await rpc.call('thread/backgroundTerminals/list', { threadId, ...(cursor ? { cursor } : {}) });
        for (const t of r?.data || []) if (ids.has(t.itemId)) await rpc.call('thread/backgroundTerminals/terminate', { threadId, processId: t.processId });
        if (!(cursor = r?.nextCursor)) return;
      }
    } catch (e) { emit({ t: 'log', text: `停下时没结束掉正在跑的命令：${e.message}` }); }   // 旧版 Codex 没有这个接口
  }

  return {
    kind: 'codex',
    pid: () => rpc?.pid?.() || 0,
    steps: () => [...cmds.values()].map(x => ({ at: x.at, ms: 0 })),
    id: () => threadId,
    async start() {
      rpc = createRpc({ command: bin, args: ['app-server', ...splitCommand(windowFlags('codex', window, model))], cwd, env, jsonrpc: false, onNotify, onRequest, onText: line => emit({ t: 'log', text: `不是 JSON 的输出：${line.slice(0, 300)}` }), onExit: info => { emit({ t: 'log', text: exitLine(info) }); emit({ t: 'exit', error: info.code || info.error ? exitWhy(info) : '' }); } });
      await rpc.call('initialize', { clientInfo: { name: 'catbox', title: 'CatBox', version: '1' }, capabilities: { experimentalApi: true } });   // 停下时结束后台命令的接口要它
      rpc.notify('initialized');
      if (!threadId && last) {
        const list = await rpc.call('thread/list', { cwd, limit: 5, sortKey: 'updated_at' }).catch(() => null);
        threadId = (list?.data || []).find(t => !t.cwd || t.cwd === cwd)?.id || '';
      }
      let got = null;
      // 每步先问用 on-request：工作目录里的命令和改文件直接做，要出沙箱（改目录外的文件、联网）才问；设置页照这个写明。
      // approvalsReviewer 写明交给用户：不写时 Codex 会照它自己的默认让另一个模型代批，越界了用户也看不到
      const extra = { approvalPolicy: askBeforeAct ? 'on-request' : 'never', ...(askBeforeAct ? { approvalsReviewer: 'user' } : {}), sandbox: askBeforeAct ? 'workspace-write' : 'danger-full-access', ...(model ? { model } : {}), ...(notes ? { developerInstructions: notes } : {}) };
      if (threadId) got = await rpc.call('thread/resume', { threadId, cwd, ...extra }).catch(e => { emit({ t: 'fresh', text: `${threadId}：${e.message}` }); return null; });
      const resumed = !!got;
      if (!got) { got = await rpc.call('thread/start', { cwd, ...extra }); }
      const id = got.thread?.id || threadId;
      if (id !== threadId) { threadId = id; emit({ t: 'id', id }); }
      if (notes && noteBook) {
        const told = !resumed || noteBook.get(id) === stamp(notes) || await rpc.call('thread/inject_items', { threadId: id, items: [{ type: 'message', role: 'developer', content: [{ type: 'input_text', text: `这段对话现在的说明（盖过前面同类的旧说明）：\n${notes}` }] }] })
          .then(() => true, e => { emit({ t: 'log', text: `新说明没补上：${e.message}` }); return false; });
        if (told) noteBook.set(id, stamp(notes));
      }
      loaded = (got.thread?.turns || []).flatMap(t => (t.items || []).map(codexItem)).filter(Boolean);
    },
    async history() {
      const out = [];
      for (const it of loaded) {
        if (it.k === 'tool') { const lastOne = out.at(-1); if (lastOne?.k === 'tools') { lastOne.list.push(it.label); lastOne.n++; } else out.push({ k: 'tools', list: [it.label], n: 1 }); }
        else out.push(it);
      }
      return out;
    },
    send(text) {
      // 这一轮还在跑：插话
      // 插不进去（那一轮刚好完了）：这句话另起一轮送，不丢
      if (turnId) { rpc.call('turn/steer', { threadId, expectedTurnId: turnId, input: [{ type: 'text', text: String(text) }] }).catch(e => { emit({ t: 'log', text: `插话没成：${e.message}` }); if (!turnId) this.send(text); else emit({ t: 'err', text: e.message }); }); return; }
      emit({ t: 'turn', phase: 'run' });
      starting = true;
      rpc.call('turn/start', { threadId, input: [{ type: 'text', text: String(text) }], ...(model ? { model } : {}), ...(effort ? { effort } : {}) })
        // 「这一轮完了」可能比 turn/start 的回复先到：完了的那轮不再记成正在跑，不然下一句话会插进一个已经完了的轮次、没有回音
        .then(r => began(r?.turn?.id), e => { starting = stopSoon = false; emit({ t: 'turn', phase: 'error', error: cut(e.message, 300) }); });
    },
    answer(id, reply = {}) {
      const got = asks.get(id);
      if (!got) return false;
      asks.delete(id);
      got.resolve(got.reply(reply));
      emit({ t: 'asked', id });
      return true;
    },
    // 换模型强度：下一轮开的时候带上（Codex 每一轮都能换）
    retune(t) { model = t.model || model; effort = t.effort; return true; },
    // 停下：turn/interrupt 只停它往下想，正在跑的命令会转到后台接着跑，得另外结束；以前几轮让它开着的（开发服务这类）不动
    interrupt() {
      if (!threadId) return;
      if (turnId) halt(); else if (starting) stopSoon = true;
    },
    close() { for (const [id, a] of asks) { a.resolve(a.reply({ option: 'cancel' })); asks.delete(id); } rpc?.kill(); },
  };
}
