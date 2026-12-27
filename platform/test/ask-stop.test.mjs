// 有提问挂着时按停止（或 Esc）：Claude 命令行在等这个提问的回答、不理打断，原来要等 15 秒硬收掉进程；
// 现在先把提问以「拒绝并打断」回掉再打断，当场停下，进程留着接着用
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createClaudeDriver } from '../lib/agent/drivers/claude.mjs';
import { createSession } from '../lib/agent/session.mjs';
import { fakeCommand } from './_fake.mjs';

const sleep = ms => new Promise(r => setTimeout(r, ms));
const until = async (ok, ms = 5000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await ok()) return true; await sleep(30); } return false; };

// 假 Claude 命令行：第一句话先问一个选择题；问题挂着时照真命令行那样不理打断；收到带 interrupt 的拒绝就结束这一轮
const FAKE = `const out = m => process.stdout.write(JSON.stringify(m) + '\\n');
let buf = '', asking = false;
process.stdin.on('data', d => { buf += d; let i; while ((i = buf.indexOf('\\n')) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); if (!l.trim()) continue; const m = JSON.parse(l);
  if (m.type === 'control_request' && m.request.subtype === 'initialize') out({ type: 'control_response', response: { request_id: m.request_id, subtype: 'success' } });
  else if (m.type === 'user' && !asking) { asking = true; out({ type: 'control_request', request_id: 'q1', request: { subtype: 'can_use_tool', tool_name: 'AskUserQuestion', input: { questions: [{ question: '换成哪种？', header: '方案', multiSelect: false, options: [{ label: '甲' }, { label: '乙' }] }] } } }); }
  else if (m.type === 'control_request' && m.request.subtype === 'interrupt') { if (!asking) out({ type: 'result', subtype: 'success', is_error: false }); }
  else if (m.type === 'control_response' && asking && m.response.response?.interrupt) { asking = false; out({ type: 'result', subtype: 'error_during_execution', is_error: true }); }
} });`;

test('提问挂着时按停止：当场停下，不等 15 秒把进程收掉', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'catbox-ask-stop-'));
  const bin = await fakeCommand(dir, 'claude', FAKE);
  const s = createSession({ id: 't1', agent: 'claude', stopMs: 60000, options: { cwd: dir }, drivers: { claude: (o, emit) => createClaudeDriver({ ...o, cwd: dir, bin }, emit) }, log: () => {} });
  try {
    await s.start();
    s.send('帮我改备份');
    assert.ok(await until(() => s.phase === 'ask'), '先问了一个选择题');
    s.interrupt();
    assert.ok(await until(() => ['done', 'idle'].includes(s.phase), 3000), `当场停下（现在 ${s.phase}）`);
    assert.equal(s.snapshot().items.find(x => x.k === 'ask').skipped, true, '没答就停下的提问不记成已回答');
  } finally { s.close?.(); await rm(dir, { recursive: true, force: true, maxRetries: 3 }); }
});
