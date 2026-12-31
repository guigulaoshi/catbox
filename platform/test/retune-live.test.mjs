// 同一个 Agent 里换模型、强度：Claude 在原来的进程里换。强度干着活也当场生效；模型等这一轮完了；命令行不认才重起。对话页先点换、再说话的，话等换好了才送
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { tuneFlags } from '../lib/agent/agents.mjs';
import { createClaudeDriver } from '../lib/agent/drivers/claude.mjs';
import { createSession } from '../lib/agent/session.mjs';
import { chatPageServer, openBrowser } from './_browser.mjs';
import { fakeCommand } from './_fake.mjs';

const browser = await openBrowser();
after(() => browser?.close());
const until = async (ok, what) => { for (const end = Date.now() + 10000; !(await ok());) { if (Date.now() > end) assert.fail(`等不到：${what}`); await new Promise(r => setTimeout(r, 10)); } };

// 假 Claude：收到的一行行记进 got.txt；说「完」这一轮才完；old 是不认当场换的旧版
// 真实 Claude CLI 收到 set_model 时会在 control_response 之前回显一条 isReplay + local_command_run 的 user 消息
const fake = old => `const fs = require('fs'), out = m => process.stdout.write(JSON.stringify(m) + '\\n'), got = x => fs.appendFileSync('got.txt', x + '\\n');
got('起 ' + process.argv.slice(2).filter((x, i, a) => /^--(model|effort)$/.test(a[i - 1])).join(' '));
let buf = '';
process.stdin.on('data', d => { buf += d; let i; while ((i = buf.indexOf('\\n')) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); if (!l.trim()) continue; const m = JSON.parse(l), r = m.request;
  if (r) { if (r.subtype !== 'initialize') got(r.subtype + ' ' + (r.model || JSON.stringify(r.settings))); const bad = ${old} && r.subtype !== 'initialize'; if (!bad && r.subtype === 'set_model') out({ type: 'user', message: { role: 'user', content: '<local-command-stdout>Set model to ' + r.model + '</local-command-stdout>' }, parent_tool_use_id: null, isReplay: true, local_command_run: { command: 'model', args: r.model } }); out({ type: 'control_response', response: { request_id: m.request_id, subtype: bad ? 'error' : 'success', ...(bad ? { error: 'unknown subtype' } : {}) } }); }
  else { got('话 ' + m.message.content); if (/完$/.test(m.message.content)) out({ type: 'result', subtype: 'success', is_error: false }); }
} });`;
async function rig(t, { old = false } = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), 'catbox-retune-')), bin = await fakeCommand(dir, 'claude', fake(old));
  const s = createSession({ id: 'r', agent: 'claude', options: { cwd: dir, model: 'opus', effort: 'high' }, drivers: { claude: (o, emit) => createClaudeDriver({ ...o, cwd: dir, bin, logRoot: dir }, emit) }, log: () => {} });
  t.after(async () => { s.close(); await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); });
  await s.start();
  return { s, got: async () => (await readFile(path.join(dir, 'got.txt'), 'utf8')).trim().split('\n') };
}
const notes = s => s.snapshot().items.filter(x => x.k === 'note').map(x => x.text);

test('换强度：闲着、干着活都当场生效，不重起、不说「本轮结束后」；接着说的话排在它后面', async t => {
  const { s, got } = await rig(t);
  assert.equal(s.retune({ model: 'opus', effort: 'low', label: '强度低' }), true);
  s.send('甲');
  await until(async () => (await got()).length === 3, '甲送到');
  s.retune({ model: 'opus', effort: 'max', label: '强度最高' });
  assert.equal(s.snapshot().switching, null);
  await until(async () => (await got()).length === 4, '干着活换到');
  assert.equal(s.phase, 'run');
  const all = await got();
  assert.match(all[0], /high/);
  assert.deepEqual(all.slice(1), ['apply_flag_settings {"effortLevel":"low"}', '话 甲', 'apply_flag_settings {"effortLevel":"max"}']);
  assert.deepEqual(notes(s), ['换成 强度低', '换成 强度最高']);
});

test('换模型：干着活时等这一轮完了，在同一个进程里换，排在下一句前面；又换回来就当没换过', async t => {
  const { s, got } = await rig(t);
  s.send('甲');
  s.retune({ model: 'sonnet', effort: 'high', label: 'Sonnet' });
  assert.deepEqual([s.snapshot().switching?.state, notes(s).at(-1)], ['wait', '将在本轮结束后换成 Sonnet']);
  s.retune({ model: 'opus', effort: 'high', label: 'Opus' });
  assert.equal(s.snapshot().switching, null);
  s.retune({ model: 'sonnet', effort: 'high', label: 'Sonnet' });
  s.send('乙完');
  await until(() => s.phase === 'done' && !s.snapshot().switching, '这一轮完');
  await until(async () => (await got()).some(x => x.startsWith('set_model sonnet')), 'set_model 送到');
  assert.equal(s.phase, 'done', 'set_model 回显的 isReplay user 消息不得把状态重新置为 run');
  s.send('丙');
  await until(async () => (await got()).includes('话 丙'), '丙送到');
  const all = await got();
  assert.equal(all.filter(x => x.startsWith('起')).length, 1, '没有重起');
  assert.deepEqual(all.slice(1).map(x => x.replace(/^(set_model sonnet)(\[1m\])?$/, '$1')), ['话 甲', '话 乙完', 'set_model sonnet', '话 丙']);
});

test('haiku 不带 [1m]，别的照带', () => {
  assert.equal(tuneFlags('claude', { model: 'haiku', context: '1m' }, ''), '--model haiku');
  assert.equal(tuneFlags('claude', { model: 'opus', context: '1m' }, ''), "--model 'opus[1m]'");
});

test('旧版命令行不认当场换：照旧重起，用新的强度', async t => {
  const { s, got } = await rig(t, { old: true });
  s.retune({ model: 'opus', effort: 'low', label: '强度低' });
  await until(async () => (await got()).filter(x => x.startsWith('起')).length === 2, '重起');
  assert.match((await got()).findLast(x => x.startsWith('起')), /low/);
  await until(() => !s.snapshot().switching, '提示收掉');
});

test('对话页：点了换强度马上说话，话等换好了才送；同一个 Agent 干着活时不先说「本轮结束后」', { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const sent = [];
  let phase = 'idle';
  const srv = await chatPageServer(async (req, res, p) => {
    if (p === '/term/api/open') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{"kind":"chat"}'); }
    if (p === '/term/api/agent/stream') { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); return void res.write(`data: ${JSON.stringify({ op: 'reset', items: [], phase, now: Date.now() })}\n\n`); }
    if (p === '/term/api/agent/send') { let b = ''; for await (const c of req) b += c; sent.push(JSON.parse(b).text); res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{}'); }
  });
  const page = await browser.newPage({ viewport: { width: 1000, height: 800 } }), tune = effort => ({ catbox: 'tune', tunes: {}, agent: 'claude', model: 'a', effort, models: [{ agent: 'claude', group: 'Claude', model: 'a', name: '甲', efforts: ['low', 'high'] }] });
  try {
    for (phase of ['idle', 'run']) {
      sent.length = 0;
      await page.goto(`${srv.base}/term/chat?id=k&lang=zh`);
      await page.evaluate(t => postMessage(t, '*'), tune('high'));
      await page.waitForFunction(() => !document.querySelector('.under').hidden);
      await page.evaluate(() => choose({ agent: 'claude', model: 'a', effort: 'low' }));
      assert.match(await page.textContent('#switching'), /正在换成 甲/);
      assert.doesNotMatch(await page.textContent('#switching'), /本轮结束后/);
      await page.fill('#text', '你好'); await page.keyboard.press('Enter');
      await page.waitForFunction(() => document.querySelector('.row.me.sending'));
      assert.deepEqual(sent, [], '还没换好，不送');
      await page.evaluate(t => postMessage(t, '*'), tune('low'));
      await until(() => sent.length === 1, '换好了送出');
      assert.deepEqual(sent, ['你好']);
    }
  } finally { await page.close(); srv.close(); }
});
