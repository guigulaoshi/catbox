// 彻底删除无痕对话后，带名字的零碎也不留：报警记事键、删空的会话目录；对话服务的日志不写无痕对话的名字
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createAlerts } from '../core/alerts.mjs';
import { dropAgentFiles } from '../core/agent-files.mjs';
import { createSession } from '../lib/agent/session.mjs';

test('忘掉对话时，报警的记事键一起去掉，别的对话的留着', async () => {
  const home = mkdtempSync(path.join(tmpdir(), 'catbox-leftover-'));
  try {
    const alerts = createAlerts({ home, file: async () => true, notify: () => {} });
    await alerts.report({ key: 'schedule:secret:job', to: 'secret', text: '示例' });
    await alerts.report({ key: 'schedule:plain:job', to: 'plain', text: '示例' });
    await alerts.forget(['secret']);
    assert.deepEqual(Object.keys(JSON.parse(readFileSync(path.join(home, 'alerts.json'), 'utf8'))), ['schedule:plain:job']);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('会话记录删空的目录一起删，还有别的东西的留着', async () => {
  const home = mkdtempSync(path.join(tmpdir(), 'catbox-leftover-'));
  const id = '11111111-2222-3333-4444-555555555555', other = '99999999-2222-3333-4444-555555555555';
  const at = (...p) => path.join(home, '.claude', 'projects', ...p);
  try {
    for (const d of ['only', 'shared']) { mkdirSync(at(d), { recursive: true }); writeFileSync(at(d, `${id}.jsonl`), ''); }
    writeFileSync(at('shared', `${other}.jsonl`), '');
    await dropAgentFiles([id], { home });
    assert.equal(existsSync(at('only')), false);
    assert.equal(existsSync(at('shared', `${other}.jsonl`)), true);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('无痕对话的日志不带名字和目录', async () => {
  const lines = [];
  const drivers = { claude: (o, emit) => ({ start: async () => emit({ t: 'log', text: `出错 secret-room /x/secret-room/a` }), history: async () => [], send() {}, stop() {}, close() {}, native: () => '' }) };
  const s = createSession({ id: 'secret-room', agent: 'claude', secret: true, drivers, options: { cwd: '/x/secret-room' }, log: l => lines.push(l) });
  await s.start();
  s.close();
  assert.ok(lines.length > 0);
  assert.ok(!lines.join('\n').includes('secret-room'), lines.join('\n'));
});
