// 有提问挂着时用户直接在输入框里说话：Claude 命令行这时不收新消息（排到提问答完以后），对话就一直停在「等你回答」。
// 这句要当回答送回去（不选选项、带上原话），它照这句接着做；不另排一条
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createClaudeDriver } from '../lib/agent/drivers/claude.mjs';
import { createSession } from '../lib/agent/session.mjs';
import { fakeCommand } from './_fake.mjs';
import { until } from './_until.mjs';


// 假 Claude 命令行：第一句话先问一个选择题；问题挂着时来的话照真命令行那样不理（排着）；收到提问的回应才把回应原样说出来、结束这一轮
const FAKE = `const out = m => process.stdout.write(JSON.stringify(m) + '\\n');
let buf = '', asking = false, said = 0;
process.stdin.on('data', d => { buf += d; let i; while ((i = buf.indexOf('\\n')) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); if (!l.trim()) continue; const m = JSON.parse(l);
  if (m.type === 'control_request' && m.request.subtype === 'initialize') out({ type: 'control_response', response: { request_id: m.request_id, subtype: 'success' } });
  else if (m.type === 'user' && !asking && !said++) { asking = true; out({ type: 'control_request', request_id: 'q1', request: { subtype: 'can_use_tool', tool_name: 'AskUserQuestion', input: { questions: [{ question: '换成哪种？', header: '方案', multiSelect: false, options: [{ label: '甲' }, { label: '乙' }] }] } } }); }
  else if (m.type === 'control_response' && asking) { asking = false; const r = m.response.response || {}; out({ type: 'assistant', message: { content: [{ type: 'text', text: '收到：' + (r.message || JSON.stringify(r)) }] } }); out({ type: 'result', subtype: 'success', is_error: false }); }
} });`;

test('提问挂着时在输入框打字：当成对这个提问的回答送回去，对话接着做，不卡在「等你回答」', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'catbox-ask-typed-'));
  const bin = await fakeCommand(dir, 'claude', FAKE);
  const s = createSession({ id: 't1', agent: 'claude', options: { cwd: dir }, drivers: { claude: (o, emit) => createClaudeDriver({ ...o, cwd: dir, bin }, emit) }, log: () => {} });
  const now = () => { let x; s.listen(m => { x = m; })(); return x; };   // 现在的整份
  try {
    await s.start();
    s.send('帮我改备份');
    await until(() => s.phase === 'ask', '先问了一个选择题');
    s.send('先不改，保持原样');
    await until(() => now().items.some(x => x.k === 'ai' && /收到：.*先不改，保持原样/.test(x.text)), '这句当回答送到了');
    await until(() => ['done', 'idle'].includes(s.phase), '这一轮做完，不停在等你回答');
    assert.equal(s.queued().length, 0, '没有另排一条');
  } finally { s.close?.(); await rm(dir, { recursive: true, force: true, maxRetries: 3 }); }
});
