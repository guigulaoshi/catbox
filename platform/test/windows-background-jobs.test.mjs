// Windows：查不到别的进程的工作目录，后台任务照对话服务报的会话读记录、拿整张进程表核对（rowsOf）。命令行照真机上 Claude 起的样子写
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createCluster } from '../core/cluster.mjs';

const SID = '11111111-2222-3333-4444-555555555555';
const at = ms => new Date(Date.now() - ms).toISOString();
const use = (id, name, input) => ({ type: 'assistant', timestamp: at(9e3), message: { content: [{ type: 'tool_use', id, name, input }] } });
const res = (id, content) => ({ type: 'user', timestamp: at(8e3), message: { content: [{ type: 'tool_result', tool_use_id: id, content }] } });
const BASH = `node -e "setTimeout(()=>{},45001)" 'C:\\tmp x' "it's 中文"`;
const bashCmd = `"C:\\Program Files\\Git\\bin\\bash.exe" -c "source /c/x.sh 2>/dev/null || true && { eval 'node -e \\"setTimeout(()=>{},45001)\\" '\\"'\\"'C:\\tmp x'\\"'\\"' \\"it'\\"'\\"'s 中文\\"' < /dev/null; }"`;
const psCmd = `C:\\WINDOWS\\System32\\cmd.exe /d /s /c ""C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -Command "Invoke-Expression -Command $__claudeCodeScript" > "C:\\Temp\\claude\\tasks\\bgps0001.output" 2>&1"`;

function rig(t, records, { table = [], sessions } = {}) {
  const top = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'cb-winbg-'))), chat = path.join(top, 'chat');
  t.after(() => rmSync(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const dir = path.join(top, 'projects', chat.replace(/[^A-Za-z0-9]/g, '-'));
  mkdirSync(chat); mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, `${SID}.jsonl`), records.map(r => `${JSON.stringify(r)}\n`).join(''));
  const state = { table, asked: 0, sessions: sessions === undefined ? [{ id: 'p', agent: 'claude', native: SID, startedAt: Date.now() - 60e3, phase: 'done' }] : sessions };
  const c = createCluster({ tree: { nodes: async () => [{ id: 'p', name: 'p', dir: chat }] }, selfDir: top, claudeDir: path.join(top, 'projects'), agyDir: path.join(top, 'agy'), rowsOf: async () => { state.asked++; return state.table.map((cmd, i) => ({ pid: i + 10, ppid: 1, cmd })); }, sessions: async () => state.sessions });
  return { state, jobs: async () => (await c.snapshot('catbox')).nodes.filter(n => n.kind === 'job').map(n => n.task) };
}
const both = [
  use('t1', 'Bash', { command: BASH, run_in_background: true, description: '构建' }), res('t1', 'Command running in background with ID: bgsh0001. Output is being written to: C:\\Temp\\claude\\tasks\\bgsh0001.output'),
  use('t2', 'PowerShell', { command: 'Start-Sleep -Seconds 46', run_in_background: true, description: '等一会儿' }), res('t2', 'Command running in background with ID: bgps0001. Output is being written to: C:\\Temp\\claude\\tasks\\bgps0001.output'),
];

test('后台命令还在进程表里就算在跑：Bash 的引号多转一道也对得上，PowerShell 的按输出文件认', async t => {
  const r = rig(t, both, { table: ['explorer.exe', bashCmd, psCmd] });
  assert.deepEqual((await r.jobs()).sort(), ['构建', '等一会儿'].sort());
});

test('进程没了就不再算，哪怕记录里没写到结束通知：不会一直挂着不收', async t => {
  const r = rig(t, both, { table: ['explorer.exe', psCmd] });
  assert.deepEqual(await r.jobs(), ['等一会儿']);
  r.state.table = ['explorer.exe'];
  assert.deepEqual(await r.jobs(), []);
});

test('前台跑超时挪到后台的 PowerShell 命令，命令行里认不出：信记录', async t => {
  const r = rig(t, [use('t1', 'PowerShell', { command: 'npm run build', description: '打包' }), res('t1', 'Command did not complete within its 600s timeout and was moved to the background (ID: bgps0002). Output is being written to: C:\\Temp\\bgps0002.output')], { table: ['explorer.exe'] });
  assert.deepEqual(await r.jobs(), ['打包']);
});

test('没有后台任务就不去查进程表；对话已经收掉的不算', async t => {
  const idle = rig(t, [use('t1', 'Bash', { command: 'ls' }), res('t1', 'a.txt')], { table: ['explorer.exe'] });
  assert.deepEqual(await idle.jobs(), []);
  assert.equal(idle.state.asked, 0);
  assert.deepEqual(await rig(t, both, { table: [bashCmd, psCmd], sessions: [] }).jobs(), []);
});

test('进程表、对话清单没拿到：报错（调用方当还在等），不当成后台没活', async t => {
  await assert.rejects(rig(t, both, { table: [] }).jobs(), /进程表没拿到/);
  await assert.rejects(rig(t, both, { table: [bashCmd], sessions: null }).jobs(), /对话清单没拿到/);
});
