// 拿不到进程表时（Windows 的 processTable 是空的）后台任务照样认得出
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createCluster } from '../core/cluster.mjs';

const temp = name => mkdtempSync(path.join(tmpdir(), `cb-${name}-`));

test('拿不到进程表（Windows）：照对话服务报的会话编号读记录，后台命令认得出，跑完了就不再算', async () => {
  const top = temp('cluster'), chat = path.join(top, 'chat'), sid = '11111111-2222-3333-4444-555555555555';
  const dir = path.join(top, 'projects', chat.replace(/[^A-Za-z0-9]/g, '-')), file = path.join(dir, `${sid}.jsonl`);
  mkdirSync(chat); mkdirSync(dir, { recursive: true });
  const at = ms => new Date(Date.now() - ms).toISOString(), row = o => `${JSON.stringify(o)}\n`;
  writeFileSync(file, row({ type: 'assistant', timestamp: at(9e3), message: { content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'node build.mjs', run_in_background: true, description: '构建' } }] } })
    + row({ type: 'user', timestamp: at(8e3), message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: 'Command running in background with ID: bg1' }] } }));
  const make = sessions => createCluster({ tree: { nodes: async () => [{ id: 'p', name: 'p', dir: chat }] }, selfDir: top, claudeDir: path.join(top, 'projects'), ps: async () => '', sessions: async () => sessions });
  const live = [{ id: 'p', agent: 'claude', native: sid, startedAt: Date.now() - 60e3, phase: 'done' }];
  const jobs = async c => (await c.snapshot('catbox')).nodes.filter(n => n.kind === 'job').map(n => n.task);
  const c = make(live);
  assert.deepEqual(await jobs(c), ['构建']);
  assert.deepEqual(await jobs(make([])), [], '对话服务里已经没有这一段');
  assert.deepEqual(await jobs(make([{ ...live[0], startedAt: Date.now() + 120e3 }])), [], '进程重开以前起的不算');
  writeFileSync(file, readFileSync(file, 'utf8') + row({ type: 'user', timestamp: at(1e3), message: { content: '<task-notification>\n<task-id>bg1</task-id>\n<status>completed</status>\n</task-notification>' } }));
  assert.deepEqual(await jobs(c), []);
});
