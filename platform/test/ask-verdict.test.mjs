// 权限卡片收起后写明点的是允许还是拒绝：三家驱动的选项编号、种类各不相同，会话这一层统一记成 allowed / denied
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fakeCommand } from './_fake.mjs';
import { createSession } from '../lib/agent/session.mjs';
import { approvalOf, createCodexDriver } from '../lib/agent/drivers/codex.mjs';

const CARDS = {
  plan: { kind: 'plan', title: '批计划', options: [{ id: 'allow', label: '批准' }, { id: 'deny', label: '再想想' }] },
  claude: { kind: 'permission', title: '跑命令 ls', options: [{ id: 'allow', label: '允许' }, { id: 'always', label: '以后都允许' }, { id: 'deny', label: '拒绝' }] },
  codex: approvalOf('item/commandExecution/requestApproval', { command: 'ls' }).card,
  acp: { kind: 'permission', title: '跑 ls', options: [{ id: 'proceed_once', label: 'Allow', kind: 'allow_once' }, { id: 'cancel', label: 'Reject', kind: 'reject_once' }] },
};

for (const [kind, card] of Object.entries(CARDS)) {
  const agent = kind === 'plan' ? 'claude' : kind;
  test(`${kind}：卡片记下已允许 / 已拒绝，没答的不记`, async () => {
    let emit;
    const asks = new Set();
    const driver = () => ({
      kind: agent, id: () => 'n1', start: async () => {}, history: async () => [], send() {}, interrupt() {}, close() {},
      answer(id) { if (!asks.delete(id)) return false; emit({ t: 'asked', id }); return true; },
    });
    const s = createSession({ id: 't1', agent, options: { cwd: '.' }, drivers: { [agent]: (o, e) => { emit = e; return driver(); } }, log: () => {} });
    try {
      await s.start();
      const [yes, no] = [card.options[0].id, card.options.at(-1).id];
      for (const [id, option] of [['a', yes], ['b', no]]) {
        asks.add(id);
        emit({ t: 'ask', ask: { id, ...card } });
        assert.ok(s.answer(id, { option }));
      }
      emit({ t: 'ask', ask: { id: 'c', ...card } });
      emit({ t: 'asked', id: 'c', skipped: true });
      const got = s.snapshot().items.filter(x => x.k === 'ask');
      assert.deepEqual(got.map(x => x.verdict), ['allowed', 'denied', undefined]);
    } finally { s.close?.(); }
  });
}

// 假 codex app-server：把开线程时带的权限参数记下来
const FAKE = `const fs = require('node:fs'); let buf = '';
process.stdin.on('data', d => { buf += d; let i; while ((i = buf.indexOf('\\n')) >= 0) { const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1);
  if (m.id === undefined) continue;
  if (m.method === 'thread/start') fs.writeFileSync('params.json', JSON.stringify(m.params));
  process.stdout.write(JSON.stringify({ id: m.id, result: { thread: { id: 'n1' } } }) + '\\n'); } });`;

test('codex 开着「每步先问」用 on-request（只在出沙箱时才问），关着不问', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'catbox-codex-ask-'));
  try {
    const bin = await fakeCommand(dir, 'codex', FAKE);
    for (const [askBeforeAct, policy] of [[true, 'on-request'], [false, 'never']]) {
      const d = createCodexDriver({ cwd: dir, bin, askBeforeAct }, () => {});
      try { await d.start(); } finally { d.close(); }
      const got = JSON.parse(await readFile(path.join(dir, 'params.json'), 'utf8'));
      assert.equal(got.approvalPolicy, policy);
      assert.equal(got.approvalsReviewer, askBeforeAct ? 'user' : undefined, '越界时问用户，不让别的模型代批');
    }
  } finally { await rm(dir, { recursive: true, force: true, maxRetries: 3 }); }
});

const EDIT = `let buf = ''; const out = m => process.stdout.write(JSON.stringify(m) + '\\n');
process.stdin.on('data', d => { buf += d; let i; while ((i = buf.indexOf('\\n')) >= 0) { const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1);
  if (m.id === undefined || !m.method) continue;
  out({ id: m.id, result: { thread: { id: 'n1' }, turn: { id: 'u1' } } });
  if (m.method === 'turn/start') { out({ method: 'item/started', params: { item: { type: 'fileChange', id: 'f1', changes: [{ path: '示例.txt' }] } } });
    out({ id: 7, method: 'item/fileChange/requestApproval', params: { threadId: 'n1', turnId: 'u1', itemId: 'f1' } }); } } });`;

test('codex 改文件的权限卡写明要改哪些文件', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'catbox-codex-edit-'));
  try {
    const bin = await fakeCommand(dir, 'codex', EDIT);
    const { promise, resolve } = Promise.withResolvers();
    const d = createCodexDriver({ cwd: dir, bin, askBeforeAct: true }, ev => { if (ev.t === 'ask') resolve(ev.ask); });
    try { await d.start(); d.send('改一下'); assert.equal((await promise).text, '示例.txt'); } finally { d.close(); }
  } finally { await rm(dir, { recursive: true, force: true, maxRetries: 3 }); }
});
