// 交接稿（lib/agent/handoff.mjs）：从 Claude / Codex 记录和对话条目里读出问答、改过的文件、跑过的命令（失败的标出来），写成交接稿
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, claudeWork, codexWork, handoffCommand, handoffText, itemsWork, latestCodex, transcript } from '../lib/agent/handoff.mjs';
import { parseLog } from '../lib/agent/transcript.mjs';

const L = o => JSON.stringify(o);
const T1 = '2026-12-10T01:00:00Z', T2 = '2026-12-10T02:00:00Z';

test('Claude 记录：去掉系统提醒、同一条回答拼起来、记改过的文件和失败的命令，子 Agent 的不算', () => {
  const text = [
    L({ type: 'user', timestamp: T1, message: { content: '<system-reminder>别管</system-reminder>帮我改一下' } }),
    L({ type: 'assistant', timestamp: T1, message: { id: 'm1', content: [{ type: 'text', text: '好' }, { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'npm test' } }] } }),
    L({ type: 'user', timestamp: T1, message: { content: [{ type: 'tool_result', tool_use_id: 't1', is_error: true }] } }),
    L({ type: 'assistant', timestamp: T2, message: { id: 'm1', content: [{ type: 'text', text: '修好了' }, { type: 'tool_use', id: 't2', name: 'Edit', input: { file_path: '/a.js' } }] } }),
    L({ type: 'assistant', isSidechain: true, message: { content: [{ type: 'text', text: '子 Agent' }] } }),
    L({ type: 'user', message: { content: [{ type: 'text', text: '[Request interrupted by user]' }] } }),
    '不是 JSON',
  ].join('\n');
  const w = claudeWork(text);
  assert.deepEqual(w.turns.map(t => [t.who, t.text]), [['me', '帮我改一下'], ['ai', '好\n\n修好了']]);
  assert.deepEqual(w.files.map(f => f.path), ['/a.js']);
  assert.deepEqual(w.commands.map(c => [c.cmd, c.failed]), [['npm test', true]]);
  assert.deepEqual(after(w, Date.parse(T2)).files.map(f => f.path), ['/a.js']);
  assert.equal(after(w, Date.parse(T2)).commands.length, 0);
});

test('没登录、额度用完时它自己写进记录的英文报错：对话记录和交接稿里都不当回复', () => {
  const text = [
    L({ type: 'user', timestamp: T1, message: { content: 'hi' } }),
    L({ type: 'assistant', timestamp: T1, isApiErrorMessage: true, error: 'authentication_failed', message: { id: 'e1', content: [{ type: 'text', text: 'Not logged in · Please run /login' }] } }),
    L({ type: 'assistant', timestamp: T2, isApiErrorMessage: true, error: 'rate_limit', message: { id: 'e2', content: [{ type: 'text', text: "You've hit your limit" }] } }),
  ].join('\n');
  assert.deepEqual(parseLog(text.split('\n')).map(x => x.k), ['me']);
  assert.deepEqual(claudeWork(text).turns.map(t => t.who), ['me']);
});

test('Codex 记录：新老两种命令写法、补丁改的文件、失败的命令、环境说明不算', () => {
  const text = [
    L({ type: 'session_meta', payload: { cwd: '/w', id: 'c-1' } }),
    L({ type: 'response_item', timestamp: T1, payload: { type: 'message', role: 'user', content: [{ text: '<environment_context>x' }] } }),
    L({ type: 'response_item', timestamp: T1, payload: { type: 'message', role: 'user', content: [{ text: '跑测试' }] } }),
    L({ type: 'response_item', timestamp: T1, payload: { type: 'function_call', name: 'shell', call_id: 'k1', arguments: L({ command: ['npm', 'test'] }) } }),
    L({ type: 'response_item', timestamp: T1, payload: { type: 'function_call_output', call_id: 'k1', output: 'Exit code: 1' } }),
    L({ type: 'response_item', timestamp: T1, payload: { type: 'custom_tool_call', name: 'apply_patch', input: '*** Begin Patch\n*** Update File: /w/a.js\n*** Add File: /w/b.js\n' } }),
    L({ type: 'event_msg', timestamp: T2, payload: { type: 'item_completed', item: { type: 'commandExecution', command: 'ls', exitCode: 0 } } }),
    L({ type: 'event_msg', timestamp: T2, payload: { type: 'item_completed', item: { type: 'fileChange', changes: [{ path: '/w/c.js' }] } } }),
    L({ type: 'response_item', timestamp: T2, payload: { type: 'message', role: 'assistant', content: [{ text: '好了' }] } }),
  ].join('\n');
  const w = codexWork(text);
  assert.deepEqual([w.cwd, w.id], ['/w', 'c-1']);
  assert.deepEqual(w.turns.map(t => [t.who, t.text]), [['me', '跑测试'], ['ai', '好了']]);
  assert.deepEqual(w.commands.map(c => [c.cmd, c.failed]), [['npm test', true], ['ls', false]]);
  assert.deepEqual(w.files.map(f => f.path), ['/w/a.js', '/w/b.js', '/w/c.js']);
});

test('对话条目、原话截断、交接稿的几种写法、带话的启动命令', () => {
  const w = itemsWork([{ k: 'me', text: '问' }, { k: 'tools', list: ['读文件'] }, { k: 'ai', text: '答' }, { k: 'note', text: '提示' }]);
  assert.deepEqual([w.turns.length, w.commands.map(c => c.cmd)], [2, ['读文件']]);
  const long = Array.from({ length: 5 }, (_, i) => ({ who: 'me', text: `第${i}句`.padEnd(40, '。') }));
  const t = transcript(long, 'Codex', 120);
  assert.ok(t.kept < 5 && t.text.includes('第4句') && !t.text.includes('第0句'), '从最近的往前留');
  const none = handoffText({ from: 'Codex', to: 'Claude', cwd: '/w', turns: [] });
  assert.match(none, /对话记录读不到/);
  const back = handoffText({ from: 'Codex', to: 'Claude', cwd: '/w', project: '甲', turns: long, commands: [{ cmd: 'npm test', failed: true }], files: ['/a.js'], back: true, earlier: ['/h1.md'], cut: true, history: '/all.md' });
  assert.match(back, /^# 交接：甲/); assert.match(back, /交回给你（Claude）/); assert.match(back, /- \/h1\.md/); assert.match(back, /被打断了/);
  assert.match(back, /- ✗ npm test/); assert.match(back, /- \/a\.js/);
  const shell = { id: 'claude', start: 'claude --model x' };
  assert.equal(handoffCommand(shell, '/h.md', 'sid-1'), "claude --session-id sid-1 --model x '这是从上一个 Agent 交接过来的对话，先读交接稿 /h.md，然后接着做。'");
  assert.match(handoffCommand(shell, '/h.md', '', 'old-1'), /^claude --resume old-1 /);
  assert.match(handoffCommand({ id: 'codex', start: 'codex' }, "/it's.md", '', 'r-1'), /^codex resume r-1 '.*it'\\''s\.md/);
  assert.equal(handoffCommand({ id: 'x' }, '/h.md', ''), '');
});

test('最近的 Codex 对话：目录对得上、人开的里头最新的；codex exec 跑的不算', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'codex-'));
  try {
    const day = path.join(root, '2026', '12', '10');
    await mkdir(day, { recursive: true });
    const put = async (name, meta, ago) => { const f = path.join(day, name); await writeFile(f, `${L({ type: 'session_meta', payload: meta })}\n`); const t = new Date(Date.now() - ago); await utimes(f, t, t); };
    await put('rollout-a.jsonl', { cwd: '/w', source: 'cli', id: 'old' }, 60e3);
    await put('rollout-b.jsonl', { cwd: '/w', originator: 'codex_exec', id: 'exec' }, 1e3);
    await put('rollout-c.jsonl', { cwd: '/other', source: 'cli', id: 'other' }, 0);
    assert.match(await latestCodex('/w', root), /"id":"old"/);
    // session_meta 里带着整份系统说明，第一行常有几十 KB
    await put('rollout-d.jsonl', { cwd: '/w', source: 'vscode', id: 'long', base_instructions: { text: '说明'.repeat(40000) } }, 30e3);
    assert.match(await latestCodex('/w', root), /"id":"long"/);
    assert.equal(await latestCodex('/nope', root), '');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('记录里的提问：按停打断掉的读回来还是「没回答」', () => {
  const line = o => JSON.stringify({ timestamp: '2026-01-01T00:00:00Z', ...o });
  const read = result => parseLog([
    line({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'q1', name: 'AskUserQuestion', input: { questions: [{ question: '哪个？', options: [{ label: '甲' }] }] } }] } }),
    line({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'q1', ...result }] } }),
  ]);
  const ask = r => (r.items || r).find(x => x.k === 'ask');
  assert.equal(ask(read({ is_error: true, content: '用户打断了' })).skipped, true);
  assert.equal(ask(read({ content: '"哪个？"="甲"' })).skipped, undefined);
});
