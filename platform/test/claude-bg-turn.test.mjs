// 这一轮说完以后，后台命令、Monitor、子 Agent 跑完把 Claude 叫醒、它自己开一轮接着干：这时也算「在干」，
// 不然平台当它闲着，把它起的临时进程按「对话闲了 15 分钟」收掉；在后台还等着东西的对话同样不算闲
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createClaudeDriver } from '../lib/agent/drivers/claude.mjs';
import { createSession } from '../lib/agent/session.mjs';
import { waitingTalks } from '../core/waiting.mjs';
import { fakeCommand } from './_fake.mjs';
import { until } from './_until.mjs';


// 假 Claude：第一句话回一句就结束这一轮；测试写下 wake 文件它才自己醒来（像后台命令跑完了），写下 finish 文件才结束这一轮
const FAKE = `const fs = require('node:fs'); const out = m => process.stdout.write(JSON.stringify(m) + '\\n');
const say = text => out({ type: 'assistant', message: { content: [{ type: 'text', text }] } });
const when = (file, fn) => { const t = setInterval(() => { if (!fs.existsSync(file)) return; clearInterval(t); fn(); }, 10); };
let buf = '';
process.stdin.on('data', d => { buf += d; let i; while ((i = buf.indexOf('\\n')) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); if (!l.trim()) continue; const m = JSON.parse(l);
  if (m.type === 'control_request' && m.request.subtype === 'initialize') out({ type: 'control_response', response: { request_id: m.request_id, subtype: 'success' } });
  else if (m.type === 'user') {
    say('先去后台跑着'); out({ type: 'result', subtype: 'success', is_error: false });
    when('wake', () => { say('后台跑完了，接着做'); when('finish', () => { say('做完了'); out({ type: 'result', subtype: 'success', is_error: false }); }); });
  }
} });`;

test('Claude 被后台叫醒自己开一轮：这一轮里算在干，结果来了才算做完', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'catbox-bg-turn-'));
  const bin = await fakeCommand(dir, 'claude', FAKE);
  const s = createSession({ id: 'b1', agent: 'claude', options: { cwd: dir }, drivers: { claude: (o, emit) => createClaudeDriver({ ...o, cwd: dir, bin }, emit) }, log: () => {} });
  const now = () => { let x; s.listen(m => { x = m; })(); return x; };
  try {
    await s.start();
    s.send('跑个长的');
    await until(() => s.phase === 'done' && now().items.some(x => x.text === '先去后台跑着'), '第一轮说完');
    await writeFile(path.join(dir, 'wake'), '');
    await until(() => now().items.some(x => x.text === '后台跑完了，接着做'), '自己醒了');
    assert.equal(s.phase, 'run', '醒来这一轮算在干');
    await writeFile(path.join(dir, 'finish'), '');
    await until(() => s.phase === 'done' && now().items.some(x => x.text === '做完了'), '结果来了算做完');
  } finally { s.close?.(); await rm(dir, { recursive: true, force: true, maxRetries: 3 }); }
});

test('在后台还等着东西的对话算忙（后台命令、子 Agent、定好的回来时间），只等别的对话回话的不算', () => {
  const nodes = [
    { kind: 'talk', id: 'a' }, { kind: 'job', id: 'a-j', parent: 'a', name: '后台命令', task: '跑测试' },
    { kind: 'talk', id: 'b' }, { kind: 'agent', id: 'b-s', parent: 'b', name: 'Explore' },
    { kind: 'talk', id: 'c' }, { kind: 'wake', id: 'c-w', parent: 'c', phase: 'wait', task: '20:30' },
    { kind: 'talk', id: 'd' },
  ];
  assert.deepEqual([...waitingTalks(nodes)].sort(), ['a', 'b', 'c']);
});

test('Claude 手头哪几步还没出结果：结果来了就拿掉，放到后台的当场就拿掉；这一轮完了清空', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'catbox-steps-'));
  const bin = await fakeCommand(dir, 'claude', `const out = m => process.stdout.write(JSON.stringify(m) + '\\n'); let buf = '';
const use = (id, name, input) => out({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input }] } }), back = id => out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] } });
process.stdin.on('data', d => { buf += d; let i; while ((i = buf.indexOf('\\n')) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); if (!l.trim()) continue; const m = JSON.parse(l), text = m.message?.content;
  if (m.type === 'control_request') out({ type: 'control_response', response: { request_id: m.request_id, subtype: 'success' } });
  else if (text === '起') { use('a', 'Bash', { command: 'x', timeout: 600000 }); use('b', 'Monitor', { timeout_ms: 3600000 }); back('b'); }
  else if (text === '回') back('a');
  else { use('c', 'Bash', { command: 'y' }); out({ type: 'result', subtype: 'success', is_error: false }); }
} });`);
  const got = [], d = createClaudeDriver({ cwd: dir, bin }, ev => got.push(ev)), alive = () => got.filter(e => e.t === 'alive').length;
  try {
    await d.start();
    d.send('起');
    await until(() => alive() === 1, '放到后台的有结果了');
    assert.deepEqual(d.steps().map(x => x.ms), [600000]);
    d.send('回');
    await until(() => alive() === 2, '结果来了算有动静');
    assert.deepEqual(d.steps(), []);
    d.send('完');
    await until(() => got.some(e => e.phase === 'done'), '这一轮完了');
    assert.deepEqual(d.steps(), []);
  } finally { d.close(); await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});

test('Claude 写一大段时只有碎片：算有动静，不说它没动静；启动时叫它边写边报', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'catbox-partial-'));
  const bin = await fakeCommand(dir, 'claude', `const out = m => process.stdout.write(JSON.stringify(m) + '\\n'); let buf = '';
process.stdin.on('data', d => { buf += d; let i; while ((i = buf.indexOf('\\n')) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); if (!l.trim()) continue; const m = JSON.parse(l);
  if (m.type === 'control_request') out({ type: 'control_response', response: { request_id: m.request_id, subtype: process.argv.includes('--include-partial-messages') ? 'success' : 'error' } });
  else out({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'input_json_delta', partial_json: '{' } } }); } });`);
  const got = [], d = createClaudeDriver({ cwd: dir, bin }, ev => got.push(ev));
  try {
    await d.start();
    assert.ok(d.pid() > 0);
    d.send('写个长文件');
    await until(() => got.some(e => e.t === 'alive'), '碎片报成有动静');
    assert.ok(!got.some(e => e.t === 'ai' || e.t === 'log'), '碎片不进对话、不进日志');
  } finally { d.close(); await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});
