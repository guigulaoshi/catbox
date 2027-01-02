// 假的 ACP Agent（测 lib/agent/drivers/acp.mjs 用）：一行一条 JSON-RPC；收到的请求都记进 FAKE_ACP_LOG
import { appendFileSync } from 'node:fs';
import readline from 'node:readline';
const log = process.env.FAKE_ACP_LOG;
const send = m => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`);
const note = (sessionId, update) => send({ method: 'session/update', params: { sessionId, update } });
let nextReq = 1000;
const waiting = new Map();
readline.createInterface({ input: process.stdin }).on('line', line => {
  const m = JSON.parse(line);
  if (m.id != null && !m.method) { waiting.get(m.id)?.(m.result); waiting.delete(m.id); return; }
  if (log) appendFileSync(log, `${JSON.stringify({ method: m.method, params: m.params })}\n`);
  const reply = result => send({ id: m.id, result });
  const p = m.params || {};
  switch (m.method) {
    case 'initialize': return reply({ agentCapabilities: { loadSession: true, sessionCapabilities: { list: {} } } });
    case 'session/list': return reply({ sessions: [{ sessionId: 'old-1', cwd: `file://${encodeURI(p.cwd || process.cwd())}`, updatedAt: '2026-12-01' }, { sessionId: 'other', cwd: '/elsewhere', updatedAt: '2026-12-09' }] });
    case 'session/load':
      if (p.sessionId === 'gone-1') return send({ id: m.id, error: { code: -32002, message: '找不到这段' } });
      if (p.sessionId === 'late-1') {
        reply({});
        // 模拟 agy：session/load 先返回，几毫秒后才异步推送旧历史重放
        setTimeout(() => {
          note(p.sessionId, { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: '昨天的旧问题' } });
          note(p.sessionId, { sessionUpdate: 'tool_call', title: '昨天的工具' });
          note(p.sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '昨天的旧回答' } });
        }, 25);
        return;
      }
      note(p.sessionId, { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: '以前问的' } });
      note(p.sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '以前' } });
      note(p.sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '答的' } });
      return reply({});
    case 'session/new': return reply({ sessionId: 'new-1' });
    case 'session/set_model': return reply({});
    case 'session/prompt': {
      const sid = p.sessionId;
      const text = p.prompt?.[0]?.text || '';
      if (text.includes('TRIGGER_LIMIT_ISO')) {
        return send({ id: m.id, error: { code: -32000, message: 'RESOURCE_EXHAUSTED: quota exceeded', data: { quotaResetTimeStamp: '2099-01-01T12:00:00Z' } } });
      }
      if (text.includes('TRIGGER_LIMIT_REL')) {
        return send({ id: m.id, error: { code: -32000, message: 'QUOTA_EXHAUSTED, try again after 15m30s' } });
      }
      if (text.includes('TRIGGER_BG_WAKE')) {
        note(sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '已放后台跑' } });
        reply({ stopReason: 'end_turn' });
        // 模拟 agy：session/prompt 已结束，后台任务完成后主动唤醒推工具与回复
        setTimeout(() => {
          note(sid, { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: '后台回来了' } });
          note(sid, { sessionUpdate: 'tool_call', title: '收尾命令' });
          note(sid, { sessionUpdate: 'tool_call_update', status: 'completed' });
          note(sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '后台全部跑完了' } });
        }, 40);
        return;
      }
      if (sid === 'late-1') {
        // 真实 LLM 处理 session/prompt 要花时间：回复晚于 25ms 的迟到历史重放，专门用来测重放是否漏进本轮
        setTimeout(() => {
          note(sid, { sessionUpdate: 'tool_call', title: '本轮工具' });
          note(sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '本轮新回复' } });
          reply({ stopReason: 'end_turn' });
        }, 60);
        return;
      }
      note(sid, { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: '正在思考…' } });
      note(sid, { sessionUpdate: 'tool_call', toolCallId: 'r1', title: '读文件' });
      note(sid, { sessionUpdate: 'tool_call_update', toolCallId: 'r1', status: 'in_progress' });
      const rid = nextReq++;
      waiting.set(rid, () => {
        note(sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '好的，' } });
        note(sid, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '做完了' } });
        reply({ stopReason: 'end_turn' });
      });
      return send({ id: rid, method: 'session/request_permission', params: { sessionId: sid, toolCall: { title: '写文件' }, options: [{ optionId: 'no', name: '拒绝', kind: 'reject_once' }, { optionId: 'yes', name: '允许', kind: 'allow_once' }] } });
    }
    default: return send({ id: m.id, error: { code: -32601, message: 'no' } });
  }
});
