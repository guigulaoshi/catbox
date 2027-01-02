// ACP（Agent Client Protocol）驱动：任何会说 ACP 的 Agent 都走这一个（Antigravity 的 agy acp、Goose，和 acp-agents.mjs 里列的 CodeBuddy 等）。
// 用本机装好、用户自己登录好的命令；要权限是它发来的 session/request_permission。续接用 session/load，它会把历史重放一遍。
import { realpathSync } from 'node:fs';
import { IS_WIN } from '../../os.mjs';
import { createRpc, exitLine } from '../proc.mjs';
import { strangeAsk, exitWhy } from '../plain.mjs';

const dirOf = c => {
  const t = String(c || '').replace(/^file:\/\//, '').replace(/[\\/]+$/, '');
  try { return decodeURIComponent(t); } catch { return t; }
};
const realOf = p => { const d = dirOf(p); if (!d) return ''; try { return realpathSync.native(d); } catch { return d; } };
const sameDir = (a, b) => {
  const x = realOf(a), y = realOf(b);
  if (!x || !y) return true;
  return IS_WIN ? x.toLowerCase() === y.toLowerCase() : x === y;
};

const cut = (t, n) => { t = String(t || '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
// 想法、工具进度、计划、命令清单这些不用记成条目，但干活时收到了要报 alive 防止 5 分钟误判卡住
const QUIET = new Set(['agent_thought_chunk', 'tool_call_update', 'plan', 'available_commands_update', 'current_mode_update', 'session_info_update', 'usage_update']);
const textOf = c => (c?.type === 'text' ? String(c.text || '') : '');
const ACP_LIMIT = /QUOTA_EXHAUSTED|RESOURCE_EXHAUSTED|insufficient_quota|usage limit|limit reached|quota.*exceeded/i;

export function parseAcpReset(raw, now = Date.now()) {
  const s = String(raw || '');
  const iso = /(?:quotaResetTimeStamp|resetAt|reset_at)["']?\s*[:=]\s*["']?(\d{4}-\d{2}-\d{2}T[^"'\s,}]+)/i.exec(s);
  if (iso) { const t = Date.parse(iso[1]); if (t > now) return t; }
  // 恢复时间写成 Unix 时间戳（秒或毫秒）
  const num = /(?:quotaResetTimeStamp|resetAt|reset_at|resetTime)["']?\s*[:=]\s*["']?(\d{10,13})\b/i.exec(s);
  if (num) { const t = Number(num[1]) * (num[1].length <= 10 ? 1000 : 1); if (t > now) return t; }
  // 「将在 2026-01-02 03:04:05 UTC+8 重置」这类：日期、时间带时区
  const at = /(\d{4}-\d{2}-\d{2})[ T](\d{1,2}:\d{2}(?::\d{2})?)\s*(?:UTC|GMT)?\s*([+-])(\d{1,2})(?::?(\d{2}))?/i.exec(s);
  if (at) {
    const [h, m = '00', sec = '00'] = at[2].split(':');
    const t = Date.parse(`${at[1]}T${h.padStart(2, '0')}:${m}:${sec}${at[3]}${at[4].padStart(2, '0')}:${at[5] || '00'}`);
    if (t > now) return t;
  }
  const dur = /(?:quotaResetDelay["']?\s*[:=]\s*["']?|(?:try again |resets? )?(?:after|in)\s+)(?=\d)(?:(\d+)\s*h(?![a-z]))?\s*(?:(\d+)\s*m(?![a-z]))?\s*(?:(\d+)\s*s(?![a-z]))?/i.exec(s);
  if (dur && (dur[1] || dur[2] || dur[3])) {
    const ms = ((Number(dur[1] || 0) * 3600) + (Number(dur[2] || 0) * 60) + Number(dur[3] || 0)) * 1000;
    if (ms > 0) return now + ms;
  }
  return 0;
}

// notes：这一段带的上下文；ACP 没有系统说明，仅新会话（session/new）放在第一句话前面，session/load 接回旧会话不再重复注入
// tune：怎么换模型强度——'level' 是 agy 那种模型名拼档位（gemini-4-neon-high）用 session/set_model；
// 'config' 是 ACP 的配置项（session/set_config_option：model 一项，强度是 thought_level / effort 一类），没有配置项的退回 session/set_model
export const ACP_BG_DEFAULTS = { bgQuietMs: 5000, bgThinkMs: 90000, bgToolMs: 300000, promptSettleMs: 15000 };
export function createAcpDriver({ cwd, resume = '', last = false, model, effort, notes = '', bin, args = [], env, tune = 'level', askBeforeAct = false, bgQuietMs = ACP_BG_DEFAULTS.bgQuietMs, bgThinkMs = ACP_BG_DEFAULTS.bgThinkMs, bgToolMs = ACP_BG_DEFAULTS.bgToolMs, promptSettleMs = ACP_BG_DEFAULTS.promptSettleMs, loadDrainMs = 200, loadDrainMaxMs = 5000 } = {}, emit) {
  const asks = new Map(), seen = new Set();
  let options = [];
  const keep = got => { if (Array.isArray(got?.configOptions)) options = got.configOptions; };
  const setOption = (configId, value) => rpc.call('session/set_config_option', { sessionId, configId, value }).then(r => { keep(r); return true; }, () => false);
  async function applyTune(onFail = () => {}) {
    if (tune === 'level') { if (model) await rpc.call('session/set_model', { sessionId, modelId: effort ? `${model}-${effort}` : model }).catch(onFail); return; }
    if (model && !(options.some(o => o.id === 'model') && await setOption('model', model))) await rpc.call('session/set_model', { sessionId, modelId: model }).catch(onFail);
    // 强度那一项跟着模型变（换了模型它会重报），所以模型换好了再找
    const lvl = effort && options.find(o => o.id !== 'model' && /thought|effort|reason/i.test(`${o.id} ${o.category || ''}`));
    if (lvl && (lvl.options || []).some(x => x.value === effort)) await setOption(lvl.id, effort);
  }
  const once = (k, text) => { if (!seen.has(k)) { seen.add(k); emit({ t: 'log', text }); } };
  let told = false, rpc = null, sessionId = resume, loading = false, loadTouch = null, loadEnd = null, history = [], aiKey = 0, prompting = false, promptSeq = 0, settledSeq = 0, promptHasAi = false, promptTimer = null, everPrompted = false, bgTurn = false, bgTimer = null, pendingTune = false, tuneJob = Promise.resolve();
  const activeTools = new Map();   // 还没完的工具：编号 → 什么时候起的
  const flushTune = () => {
    pendingTune = false;
    tuneJob = applyTune(e => emit({ t: 'err', text: `换模型没成：${e.message}` }));
    return tuneJob;
  };

  const clearPromptSettle = () => { if (promptTimer) { clearTimeout(promptTimer); promptTimer = null; } };
  // Antigravity 等 ACP Agent 在本轮挂起后台任务并说完回复后，session/prompt RPC 可能一直挂着不返回，
  // 导致 prompting 卡在 true、后续用户追发的消息全部堵死在 session.mjs 的 queue 里。
  // 当本轮已经吐出正文回复、所有工具调用均已结束、没有待答权限请求，且连续静默 promptSettleMs 时，
  // 主动将本轮结算为 done（后续后台任务唤醒仍由 touchBg 正常接管）。
  // settledSeq：这样结算的是哪一轮；它迟到的「做完」不用再报，迟到的出错、拒绝照样报。
  const armPromptSettle = () => {
    clearPromptSettle();
    if (!prompting || !promptHasAi || activeTools.size > 0 || asks.size > 0 || !(promptSettleMs > 0)) return;
    const seq = promptSeq;
    promptTimer = setTimeout(() => {
      promptTimer = null;
      if (!prompting || seq !== promptSeq || activeTools.size > 0 || asks.size > 0) return;
      settledSeq = seq;
      prompting = false;
      told = true;
      if (pendingTune) void flushTune();
      emit({ t: 'turn', phase: 'done' });
    }, promptSettleMs);
    promptTimer.unref?.();
  };

  const clearBg = () => { if (bgTimer) { clearTimeout(bgTimer); bgTimer = null; } };
  const finishBg = () => { clearBg(); if (!bgTurn || asks.size) return; bgTurn = false; if (pendingTune) void flushTune(); emit({ t: 'turn', phase: 'done' }); };
  // 后台任务/子 Agent/定时到期把 agy 叫醒时，没有新的 session/prompt 调用，也会主动推 session/update：
  // 只要这次进程已经发过话（everPrompted，排除 session/load 后的迟到历史重放），就把这轮唤醒标成 run（左栏和中栏都显示忙碌），静下来再收尾成 done
  const touchBg = kind => {
    if (!everPrompted || loading || prompting) return false;
    if (!bgTurn) { bgTurn = true; aiKey++; emit({ t: 'turn', phase: 'run' }); }
    clearBg();
    const ms = kind === 'ai' ? bgQuietMs : kind === 'tool' ? bgToolMs : bgThinkMs;
    bgTimer = setTimeout(finishBg, ms);
    bgTimer.unref?.();
    return true;
  };

  // 重放历史时攒成条目；加载完未发过话前迟到的历史重放一律丢弃；发过话后若后台任务叫醒则走 bgTurn 正常吐出并标 run
  const out = (ev, bgKind = 'ai') => {
    if (loading) {
      const lastOne = history.at(-1);
      if (ev.t === 'tool') { if (lastOne?.k === 'tools') { lastOne.list.push(ev.label); lastOne.n++; } else history.push({ k: 'tools', list: [ev.label], n: 1 }); return; }
      if ((ev.t === 'ai' || ev.t === 'me') && ev.append && lastOne?.k === ev.t) { lastOne.text += ev.text; return; }
      if (ev.t === 'ai' || ev.t === 'me') history.push({ k: ev.t, text: ev.text });
      return;
    }
    // 实时发出的用户消息已由 session.send 记进条目，不再收 user_message_chunk
    if (ev.t === 'me') return;
    if (!prompting && !touchBg(bgKind)) return;
    emit(ev.t === 'ai' ? { ...ev, key: aiKey } : ev);
  };
  function onNotify(method, p) {
    // 下划线开头的是各家自己的扩展通知（_codebuddy.ai/…），按规范不认识就不管
    if (method !== 'session/update') { if (!method.startsWith('_')) once(method, `没处理的通知 ${method}`); return; }
    if (sessionId && p.sessionId !== sessionId) return;
    if (loading && loadTouch) loadTouch();
    const u = p.update || {};
    if (u.sessionUpdate === 'config_option_update') { keep(u); return; }
    if (u.sessionUpdate === 'agent_message_chunk') { const t = textOf(u.content); if (t) { if (prompting) { promptHasAi = true; armPromptSettle(); } out({ t: 'ai', text: t, append: true, key: aiKey }, 'ai'); } }
    else if (u.sessionUpdate === 'user_message_chunk') { const t = textOf(u.content); if (t) out({ t: 'me', text: t, append: true }); }
    else if (u.sessionUpdate === 'tool_call') {
      const tid = String(u.toolCallId || u.id || '');
      if (prompting && tid) { activeTools.set(tid, Date.now()); clearPromptSettle(); }
      else if (prompting) clearPromptSettle();
      out({ t: 'tool', label: cut(u.title || u.name || '工具', 40) }, 'tool');
    }
    else if (QUIET.has(u.sessionUpdate)) {
      if (loading) return;
      if (prompting) {
        if (u.sessionUpdate === 'tool_call_update') {
          const tid = String(u.toolCallId || u.id || '');
          const done = /^(completed|failed|cancell?ed)$/i.test(String(u.status || ''));
          if (tid) { if (done) activeTools.delete(tid); else if (!activeTools.has(tid)) activeTools.set(tid, Date.now()); }
          if (done) armPromptSettle(); else clearPromptSettle();
        } else if (u.sessionUpdate === 'agent_thought_chunk' || u.sessionUpdate === 'plan') {
          clearPromptSettle();
        }
        emit({ t: 'alive' });
        return;
      }
      if (u.sessionUpdate === 'agent_thought_chunk' || u.sessionUpdate === 'plan') {
        if (touchBg('think')) emit({ t: 'alive' });
      } else if (u.sessionUpdate === 'tool_call_update') {
        const done = /^(completed|failed|cancell?ed)$/i.test(String(u.status || ''));
        if (touchBg(done ? 'think' : 'tool')) emit({ t: 'alive' });
      } else if (bgTurn) {
        emit({ t: 'alive' });
      }
    }
    else once(`u:${u.sessionUpdate}`, `没处理的更新 ${u.sessionUpdate}`);
  }
  async function onRequest(method, p, rid) {
    if (!prompting && everPrompted) touchBg('tool');
    // 认不出的请求：不悄悄回错，原文做成卡片给你看，你选允许还是拒绝
    if (method !== 'session/request_permission') {
      const id = `acp-${rid}`;
      clearBg(); clearPromptSettle();
      emit({ t: 'log', text: `认不出的请求 ${method}，交给你` });
      return new Promise(resolve => {
        asks.set(id, { resolve, strange: true });
        emit({ t: 'ask', ask: strangeAsk(id, method, p) });
      }).then(v => { if (v instanceof Error) throw v; return v; });
    }
    const id = `acp-${rid}`, options = (p.options || []).map(o => ({ id: String(o.optionId), label: String(o.name || o.optionId), kind: o.kind }));
    // 默认不替 Agent 问权限：有「一直允许」选它，没有就「允许这次」，自动放行；勾了「每步先问」的交给用户
    const yes = !askBeforeAct && (options.find(o => o.kind === 'allow_always') || options.find(o => o.kind === 'allow_once') || options.find(o => /^allow/i.test(o.kind || o.id)));
    if (yes) { emit({ t: 'tool', label: cut(p.toolCall?.title || '工具', 40) }); return { outcome: { outcome: 'selected', optionId: yes.id } }; }
    clearBg(); clearPromptSettle();
    return new Promise(resolve => {
      asks.set(id, { resolve, options });
      emit({ t: 'ask', ask: { id, kind: 'permission', title: cut(p.toolCall?.title || '要权限', 60), options } });
    });
  }

  return {
    kind: 'acp',
    pid: () => rpc?.pid?.() || 0,
    steps: () => [...activeTools.values()].map(at => ({ at, ms: 0 })),
    sparse: true,   // 写长内容时不边写边报：没动静的期限放宽一倍
    id: () => sessionId,
    async start() {
      rpc = createRpc({ command: bin, args, cwd, env, onNotify, onRequest, onText: line => emit({ t: 'log', text: `不是 JSON 的输出：${line.slice(0, 300)}` }), onExit: info => { loadEnd?.(); clearBg(); bgTurn = false; emit({ t: 'log', text: exitLine(info) }); emit({ t: 'exit', error: info.code || info.error ? exitWhy(info) : '' }); } });
      const init = await rpc.call('initialize', { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } });
      const caps = init?.agentCapabilities || {};
      if (!sessionId && last && caps.sessionCapabilities?.list) {
        const list = await rpc.call('session/list', { cwd }).catch(() => null);
        // 有的 Agent（agy）报回来的目录是网址编码过的（中文是 %E8…），解开再比
        sessionId = (list?.sessions || []).filter(s => !s.cwd || sameDir(s.cwd, cwd)).sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')))[0]?.sessionId || '';
      }
      let ok = false;
      if (sessionId && (caps.loadSession || caps.load_session)) {
        // agy 等 ACP Agent 的 session/load 不会覆盖旧会话创建时写死的命令工作目录：
        // 项目改名/搬家后（如 projects/ -> chats/），继续 load 旧会话会导致所有命令报 no such directory；
        // 续接前先核对 session/list 里它绑定的 cwd，不一致就直接新开一段（由 session.mjs 附上本地摘要接上）
        let cwdMismatch = '';
        if (cwd && caps.sessionCapabilities?.list) {
          const list = await rpc.call('session/list', {}).catch(() => null);
          const hit = (list?.sessions || []).find(s => s.sessionId === sessionId);
          if (hit?.cwd && !sameDir(hit.cwd, cwd)) cwdMismatch = dirOf(hit.cwd);
        }
        if (cwdMismatch) {
          emit({ t: 'fresh', text: `${sessionId} 绑定在旧目录 ${cwdMismatch}` });
        } else {
          loading = true;
          ok = await rpc.call('session/load', { sessionId, cwd, mcpServers: [] }).then(r => { keep(r); return true; }, e => { emit({ t: 'fresh', text: `${sessionId}：${e.message}` }); return false; });
          // agy 等 ACP Agent 会在 session/load 返回后继续异步推完尾部历史重放：
          // 保持 loading=true 直到连续 loadDrainMs 没有新通知（上限 loadDrainMaxMs），避免紧接着自动发送「接着做。」或用户发话时把旧历史当成实时消息一条条刷出来
          if (ok && loadDrainMs > 0) {
            await new Promise(resolve => {
              let quiet = null;
              const done = () => { clearTimeout(quiet); clearTimeout(cap); loadTouch = null; loadEnd = null; resolve(); };
              const bump = () => { clearTimeout(quiet); quiet = setTimeout(done, loadDrainMs); quiet.unref?.(); };
              const cap = setTimeout(done, loadDrainMaxMs); cap.unref?.();
              loadTouch = bump; loadEnd = done;
              bump();
            });
          }
          loading = false;
          if (ok) told = true;   // session/load 接回已有会话：首轮已注入过平台说明，不再重复塞进上下文
          else history = [];
        }
      }
      if (!ok) {
        const got = await rpc.call('session/new', { cwd, mcpServers: [] });
        keep(got);
        if (got.sessionId !== sessionId) { sessionId = got.sessionId; emit({ t: 'id', id: sessionId }); }
      }
      await applyTune();
    },
    async history() { return history; },
    send(text) {
      clearBg(); bgTurn = false; clearPromptSettle(); activeTools.clear();
      if (pendingTune) void flushTune();
      aiKey++;
      everPrompted = true;
      prompting = true;
      promptHasAi = false;
      const seq = ++promptSeq;
      emit({ t: 'turn', phase: 'run' });
      const said = notes && !told ? `${notes}\n\n${text}` : String(text);
      Promise.resolve(tuneJob).catch(() => {}).then(() => {
        if (seq !== promptSeq || !prompting || !rpc) return null;
        return rpc.call('session/prompt', { sessionId, prompt: [{ type: 'text', text: said }] });
      }).then(
        r => {
          if (!r || seq !== promptSeq || (settledSeq === seq && r?.stopReason !== 'refusal')) return;
          clearPromptSettle(); activeTools.clear(); clearBg(); bgTurn = false;
          told = true; prompting = false; if (pendingTune) void flushTune();
          emit(r?.stopReason === 'refusal' ? { t: 'turn', phase: 'error', error: '拒绝了' } : { t: 'turn', phase: 'done' });
        },
        e => {
          if (seq !== promptSeq) return;
          clearPromptSettle(); activeTools.clear(); clearBg(); bgTurn = false;
          prompting = false;
          if (pendingTune) void flushTune();
          const raw = `${e.message}${e.data ? ` ${JSON.stringify(e.data)}` : ''}`;
          const isLimit = ACP_LIMIT.test(raw);
          if (isLimit) { const resetAt = parseAcpReset(raw); if (resetAt) emit({ t: 'limit', resetAt }); }
          emit({ t: 'turn', phase: 'error', error: cut(raw, 1000), ...(isLimit ? { kind: 'limit' } : {}) });
        });
    },
    answer(id, reply = {}) {
      const got = asks.get(id);
      if (!got) return false;
      asks.delete(id);
      if (got.strange) { got.resolve(reply.option === 'allow' ? {} : new Error('用户拒绝了')); emit({ t: 'asked', id }); if (!prompting && bgTurn && !asks.size) touchBg('think'); else if (prompting && !asks.size) armPromptSettle(); return true; }
      got.resolve(got.options.some(o => o.id === reply.option) ? { outcome: { outcome: 'selected', optionId: reply.option } } : { outcome: { outcome: 'cancelled' } });
      emit({ t: 'asked', id });
      if (!prompting && bgTurn && !asks.size) touchBg('think');
      else if (prompting && !asks.size) armPromptSettle();
      return true;
    },
    // 换模型强度：空闲时当场跟它说，正在干活时等这一轮结束后再生效，不打断当前回复
    retune(t) {
      if (!rpc || !sessionId || !t.model) return false;
      model = t.model; effort = t.effort;
      if (prompting || bgTurn) pendingTune = true;
      else void flushTune();
      return true;
    },
    interrupt() {
      if (!prompting && !bgTurn) return;
      clearPromptSettle(); activeTools.clear();
      for (const [id, a] of asks) { a.resolve(a.strange ? new Error('停下了') : { outcome: { outcome: 'cancelled' } }); asks.delete(id); emit({ t: 'asked', id, skipped: true }); }
      rpc?.notify('session/cancel', { sessionId });
      // 停的是结算以后的后台轮：原来那一轮迟到的结果不再报
      if (bgTurn && !prompting) { promptSeq++; finishBg(); }
    },
    close() { loadEnd?.(); clearBg(); clearPromptSettle(); activeTools.clear(); bgTurn = false; for (const a of asks.values()) a.resolve(a.strange ? new Error('关了') : { outcome: { outcome: 'cancelled' } }); asks.clear(); rpc?.kill(); },
  };
}
