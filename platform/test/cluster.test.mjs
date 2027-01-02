// 背景任务：只收幕后的——对话派的子 Agent（Claude subagents 记录）、对话在后台起的别家命令行（进程树）、对话挂着的后台命令 / Monitor / 定时；看得见的项目对话本身不算
import assert from 'node:assert/strict';
import { appendFile, mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createCluster, shortCmd } from '../core/cluster.mjs';
import { createFiles } from '../core/files.mjs';
import { waitingOf } from '../core/waiting.mjs';

test('背景任务：后台 codex exec 和未完成的子 Agent 挂在派它的对话下，做完的、看得见的对话不算', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-cluster-'));
  const self = path.join(top, 'platform'), projA = path.join(top, 'proj-a'), claudeDir = path.join(top, 'claude');
  await mkdir(self, { recursive: true }); await mkdir(projA, { recursive: true });
  const enc = d => d.replace(/[^A-Za-z0-9]/g, '-');
  const subDir = path.join(claudeDir, enc(projA), 'sess1', 'subagents');
  await mkdir(subDir, { recursive: true });
  await writeFile(path.join(subDir, 'agent-aaa.jsonl'), `${JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'WebFetch', input: { url: 'https://example.com/a' } }] } })}\n`);
  await writeFile(path.join(subDir, 'agent-aaa.meta.json'), JSON.stringify({ agentType: 'web-fetch', description: '读两篇文章', finished: false }));
  await writeFile(path.join(subDir, 'agent-bbb.jsonl'), '{}\n');
  await writeFile(path.join(subDir, 'agent-bbb.meta.json'), JSON.stringify({ agentType: 'Explore', description: '早做完了', finished: true }));
  await writeFile(path.join(subDir, 'agent-ccc.jsonl'), '{}\n');
  await writeFile(path.join(subDir, 'agent-ccc.meta.json'), JSON.stringify({ description: '一天前的' }));
  const old = new Date(Date.now() - 86400e3); await utimes(path.join(subDir, 'agent-ccc.jsonl'), old, old);
  const ps = async () => [
    `100 1 01:00 node ${path.join(self, 'chat-server.mjs')}`,
    '200 100 00:50 claude -p --input-format stream-json --verbose',
    '300 200 00:10 /bin/zsh -c bash run.sh',
    '301 300 00:09 /opt/homebrew/bin/codex exec -m gpt-6-luna -s danger-full-access --json 用 demo 技能打开页面',
    '400 200 00:40 npx @playwright/mcp',
    '410 200 00:40 /opt/agent/bin/node_repl',
    '411 200 00:40 /opt/agent/bin/node_repl',
    '412 200 00:40 /opt/agent/bin/codex-code-mode-host',
    '413 200 00:40 "/opt/Agent Tools/node_repl" --stdio',
    '414 200 00:40 node scripts/doctor.mjs /opt/agent/bin/node_repl',
    '415 200 00:40 npm ls @playwright/mcp',
    // git 自带的文件监视进程，外面包着 shell：不算；命令里提到它、后面还接着别的活的照算
    `416 200 00:40 /bin/sh -c exec 3<&0; "$@" & watcher=$!; wait $watcher sh /usr/bin/git -c core.alternateRefsCommand=f() { git --git-dir="$1" for-each-ref; }; f -c core.fsmonitor= fsmonitor--daemon run`,
    '417 416 00:40 /usr/bin/git -c core.fsmonitor= fsmonitor--daemon run',
    '418 200 00:40 /bin/zsh -c git fsmonitor--daemon run && npm test',
    '419 200 00:40 (node)',   // 正在退出、只剩名字的：不当成后台命令
    '500 1 00:30 codex exec 不归猫窝管的',
  ].join('\n');
  const cwdOf = async () => `p200\nfcwd\nn${projA}\n`;
  const tree = { nodes: async () => [{ id: 'a', name: '项目甲', dir: projA, parent: '' }, { id: 'catbox', name: '猫窝', dir: self, parent: '' }] };
  try {
    const { nodes } = await createCluster({ tree, selfDir: self, claudeDir, ps, cwdOf }).snapshot();
    const talk = nodes.filter(n => n.kind === 'talk');
    assert.deepEqual(talk.map(n => n.id), ['a'], '只列有幕后 Agent 的对话当锚点');
    const agents = nodes.filter(n => n.kind === 'agent');
    assert.equal(agents.length, 2);
    const sub = agents.find(n => n.id === 'saaa');
    assert.equal(sub.parent, 'a'); assert.equal(sub.task, '读两篇文章'); assert.match(sub.step, /读网页/);
    const cx = agents.find(n => n.id === 'p301');
    assert.equal(cx.parent, 'a'); assert.equal(cx.agent, 'codex'); assert.equal(cx.task, '用 demo 技能打开页面');
    assert.deepEqual(nodes.filter(n => n.kind === 'job').map(n => n.id), ['pj300', 'pj414', 'pj415', 'pj418']);
    // 正在说话的：这一轮里才起的（10 秒前那条）是前台命令，不算；这一轮以前就开着的照算
    const now = Date.now(), run = await createCluster({ tree, selfDir: self, claudeDir, ps, cwdOf, now: () => now, sessions: async () => [{ id: 'a', phase: 'run', runAt: now - 20e3 }] }).snapshot();
    assert.deepEqual(run.nodes.filter(n => n.kind === 'job').map(n => n.id), ['pj414', 'pj415', 'pj418']);
    // Claude 外面包的那层 shell 不露给人看
    const wrapped = await createCluster({ tree, selfDir: self, claudeDir, cwdOf, ps: async () => [`100 1 01:00 node ${path.join(self, 'chat-server.mjs')}`, '200 100 00:50 claude -p', "300 200 00:40 /bin/zsh -c source /x/snapshot-zsh-1.sh 2>/dev/null || true && eval 'npm run dev' < /dev/null && pwd -P >| /tmp/x"].join('\n') }).snapshot();
    assert.equal(wrapped.nodes.find(n => n.kind === 'job').task, 'npm run dev');
  } finally { await rm(top, { recursive: true, force: true }); }
});

test('背景任务：活着的对话挂着的后台命令、Monitor、定时回来都列出来，做完的、停掉的、过期的、进程重开前的、进程已经没了的不算', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-bgjobs-'));
  const self = path.join(top, 'platform'), projA = path.join(top, 'proj-a'), claudeDir = path.join(top, 'claude');
  await mkdir(self, { recursive: true }); await mkdir(projA, { recursive: true });
  const enc = d => d.replace(/[^A-Za-z0-9]/g, '-');
  const sid = '11111111-2222-3333-4444-555555555555';
  await mkdir(path.join(claudeDir, enc(projA)), { recursive: true });
  const now = Date.now(), ts = ms => new Date(now - ms).toISOString();
  const use = (id, name, input, ago) => ({ type: 'assistant', timestamp: ts(ago), message: { content: [{ type: 'tool_use', id, name, input }] } });
  const res = (id, text, ago) => ({ type: 'user', timestamp: ts(ago), message: { content: [{ type: 'tool_result', tool_use_id: id, content: text }] } });
  const log = [
    use('t0', 'Bash', { command: 'sleep 999', run_in_background: true, description: '进程重开前的' }, 3600e3), res('t0', 'Command running in background with ID: old1', 3600e3),
    use('m3', 'Monitor', { description: '过了到期时间的' }, 2400e3), res('m3', 'Monitor started (task monold9, expires in 30m unless the source ends first)', 2400e3),
    use('m2', 'Monitor', { description: '到期通知夹在别的工具返回里' }, 290e3), res('m2', 'Monitor started (task monexp7, expires in 30m)', 290e3),
    use('m2b', 'Bash', { command: 'ls' }, 280e3), res('m2b', 'a.txt\n<task-notification>\n<task-id>monexp7</task-id>\n<summary>Monitor event: "x"</summary>\n<event>[Monitor expired after 30m with 9 events delivered. Re-arm it if you still need the watch.]</event>\n</task-notification>', 280e3),
    use('g1', 'Bash', { command: 'node watch.mjs', run_in_background: true, description: '进程已经没了的后台命令' }, 310e3), res('g1', 'Command running in background with ID: gone1', 310e3),
    use('g2', 'Monitor', { command: "tail -f a.log | grep --line-buffered 'ERR'", description: '进程已经没了的 Monitor' }, 305e3), res('g2', 'Monitor started (task gone2xyz, expires in 30m)', 305e3),
    use('t1', 'Bash', { command: 'python3 -m http.server', run_in_background: true, description: '起镜像服务' }, 300e3), res('t1', `Command running in background with ID: bg1. Output is being written to: ${path.join(top, 'A B', 'tasks', 'bg1.output')}`, 300e3),
    use('t1b', 'Bash', { command: 'node scan.mjs --all', description: '前台跑超时转到后台的扫描' }, 260e3), res('t1b', 'Command did not complete within its 600s timeout and was moved to the background (ID: mv1). Output is being written to: /tmp/x/tasks/mv1.output.', 260e3),
    use('t2', 'Monitor', { description: '等 Windows 那边' }, 250e3), res('t2', 'Monitor started (task mon123abc, expires in 600s)', 250e3),
    use('t3', 'Bash', { command: 'npm test', run_in_background: true, description: '跑测试' }, 200e3), res('t3', 'Command running in background with ID: bg2', 200e3),
    { type: 'user', timestamp: ts(150e3), message: { content: '<task-notification><task-id>bg2</task-id><status>completed</status></task-notification>' } },
    use('t4', 'Bash', { command: 'tail -f x', run_in_background: true, description: '看日志' }, 120e3), res('t4', 'Command running in background with ID: bg3', 120e3),
    use('t5', 'TaskStop', { task_id: 'bg3' }, 100e3), res('t5', 'stopped', 100e3),
    use('t6', 'ScheduleWakeup', { delaySeconds: 180 }, 60e3), res('t6', 'Scheduled (in 180s)', 60e3),
    { type: 'assistant', timestamp: ts(59e3), message: { stop_reason: 'end_turn', content: [{ type: 'text', text: '三分钟后回来' }] } },
  ];
  await writeFile(path.join(claudeDir, enc(projA), `${sid}.jsonl`), log.map(o => JSON.stringify(o)).join('\n') + '\n');
  // Monitor 回话里不写输出文件：在同一个任务目录里按编号找
  await mkdir(path.join(top, 'A B', 'tasks'), { recursive: true }); await writeFile(path.join(top, 'A B', 'tasks', 'mon123abc.output'), 'x');
  // 还在跑的后台命令是 Claude 底下的一个 shell（eval '<命令>'）；进程没了的那两条记录里没写结束，也不能算在等
  const ps = async () => [`100 1 01:00:00 node ${path.join(self, 'chat-server.mjs')}`, `200 100 10:00 claude -p --verbose --resume ${sid} --model opus`, `300 200 05:00 /bin/zsh -c source snap.sh && eval 'python3 -m http.server' < /dev/null`, `301 200 04:00 /bin/zsh -c source snap.sh && eval 'node scan.mjs --all' < /dev/null`].join('\n');
  const cwdOf = async () => `p200\nfcwd\nn${projA}\n`;
  const tree = { nodes: async () => [{ id: 'a', name: '项目甲', dir: projA, parent: '' }] };
  try {
    const { nodes } = await createCluster({ tree, selfDir: self, claudeDir, ps, cwdOf, now: () => now }).snapshot();
    assert.deepEqual(nodes.filter(n => n.kind === 'talk').map(n => n.id), ['a']);
    const jobs = nodes.filter(n => n.kind === 'job');
    assert.deepEqual(jobs.map(n => n.task).sort(), ['起镜像服务', '前台跑超时转到后台的扫描', '等 Windows 那边', jobs.find(n => n.id === 'wa')?.task].sort());
    assert.ok(jobs.every(n => n.parent === 'a'));
    assert.equal(jobs.find(n => n.id === 'wa').phase, 'wait');
    assert.match(jobs.find(n => n.id === 'wa').task, /^\d\d:\d\d 回来接着干$/);
    assert.equal(jobs.find(n => n.id === 'jmon123abc').name, '盯着');
    assert.equal(jobs.find(n => n.id === 'jbg1').out, path.join(top, 'A B', 'tasks', 'bg1.output'), '后台命令带上输出文件');
    assert.ok(jobs.find(n => n.id === 'jmv1'), '前台跑超时被挪到后台的命令也算在等');
    assert.equal(jobs.find(n => n.id === 'jmon123abc').out, path.join(top, 'A B', 'tasks', 'mon123abc.output'), 'Monitor 按编号找到输出文件');
  } finally { await rm(top, { recursive: true, force: true }); }
});

test('背景任务：带 talks=1 时，范围内正在跑或等你回答的对话本身也列上，本项目和各下级都算，别的项目不算', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-bgtalks-'));
  const self = path.join(top, 'platform');
  await mkdir(self, { recursive: true });
  const tree = { nodes: async () => [
    { id: 'catbox', name: '猫窝', dir: self, parent: '' },
    { id: 'a', name: '甲', parent: '' }, { id: 'a.x', name: '甲下一', parent: 'a' }, { id: 'a.y', name: '甲下二', parent: 'a' }, { id: 'b', name: '乙', parent: '' },
  ] };
  const phases = async () => new Map([['a', 'run'], ['a.x', 'ask'], ['a.y', 'idle'], ['b', 'run']]);
  const ps = async () => '';
  try {
    const c = createCluster({ tree, selfDir: self, claudeDir: path.join(top, 'claude'), ps, phases });
    assert.deepEqual((await c.snapshot('a')).nodes, [], '不带 talks=1 时照旧只列幕后的');
    const { nodes } = await c.snapshot('a', { talks: true });
    assert.deepEqual(nodes.map(n => [n.id, n.busy, n.phase]), [['a', 'run', 'run'], ['a.x', 'ask', 'wait']]);
    const all = await c.snapshot('catbox', { talks: true });
    assert.deepEqual(all.nodes.map(n => n.id).sort(), ['a', 'a.x', 'b']);
    // 前台停了、后台仍有测试的对话也列上，不带 busy。
    const w = createCluster({ tree, selfDir: self, claudeDir: path.join(top, 'claude'), ps, phases, waits: () => ['a.y', 'zz'] });
    assert.deepEqual((await w.snapshot('a', { talks: true })).nodes.map(n => [n.id, n.busy, n.phase]), [['a', 'run', 'run'], ['a.x', 'ask', 'wait'], ['a.y', undefined, 'anchor']]);
    assert.deepEqual((await w.snapshot('a')).nodes, []);
    const bad = createCluster({ tree, selfDir: self, claudeDir: path.join(top, 'claude'), ps, phases, waits: () => { throw new Error('坏了'); } });
    assert.equal((await bad.snapshot('a', { talks: true })).nodes.length, 2);
  } finally { await rm(top, { recursive: true, force: true }); }
});

test('背景任务：Antigravity 的后台命令、工作流、子 Agent 和定时回来都能识别，做完/取消/重启前的不算，日志能经 /api/file/read 读出', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-agybg-'));
  const self = path.join(top, 'platform'), projA = path.join(top, 'proj-a'), agyDir = path.join(top, 'brain');
  const convId = '22687a10-b65d-44e3-be6f-3a135cc8e877';
  const subRun = '140ce338-298e-4687-9265-8145facb5f43';
  const subDone = '228eecca-cbc7-4975-baf5-cb96f645aa2f';
  await mkdir(self, { recursive: true }); await mkdir(projA, { recursive: true });
  await mkdir(path.join(agyDir, convId, '.system_generated', 'logs'), { recursive: true });
  await mkdir(path.join(agyDir, convId, '.system_generated', 'tasks'), { recursive: true });
  const taskLog = path.join(agyDir, convId, '.system_generated', 'tasks', 'task-101.log');
  await writeFile(taskLog, '正在打包 APK...\n');

  const now = Date.now(), ts = ms => new Date(now - ms).toISOString();
  const transcript = [
    // 重启前遗留的任务：应该被 startedAt 过滤掉
    { step_index: 1, type: 'GENERIC', status: 'RUNNING', created_at: ts(3600e3), content: `Tool is running as a background task with task id: ${convId}/task-old\nTask Description: 旧任务` },
    // 正在跑的后台命令
    { step_index: 10, type: 'PLANNER_RESPONSE', created_at: ts(300e3), tool_calls: [{ name: 'run_command', args: { toolSummary: '"打包并跑测试"', CommandLine: '"npm test"' } }] },
    { step_index: 11, type: 'GENERIC', status: 'RUNNING', created_at: ts(300e3), content: `Tool is running as a background task with task id: ${convId}/task-101\nTask Description: npm test` },
    // 已经做完的后台命令（收到 SYSTEM_MESSAGE finished）
    { step_index: 12, type: 'GENERIC', status: 'RUNNING', created_at: ts(250e3), content: `Tool is running as a background task with task id: ${convId}/task-102\nTask Description: 已完成任务` },
    { step_index: 13, type: 'SYSTEM_MESSAGE', created_at: ts(200e3), content: `[Message] sender=${convId}/task-102 Task id "${convId}/task-102" finished with result: ok` },
    // 被取消的后台命令
    { step_index: 14, type: 'GENERIC', status: 'RUNNING', created_at: ts(180e3), content: `Tool is running as a background task with task id: ${convId}/task-103\nTask Description: 被停掉的` },
    { step_index: 15, type: 'GENERIC', status: 'DONE', created_at: ts(170e3), content: `Task "${convId}/task-103" cancelled.` },
    // 两个子 Agent：一个在跑，一个已回话
    { step_index: 16, type: 'PLANNER_RESPONSE', created_at: ts(150e3), tool_calls: [{ name: 'invoke_subagent', args: { Role: '"图标生成器"', Prompt: '"画生活图标"' } }] },
    { step_index: 17, type: 'GENERIC', status: 'DONE', created_at: ts(150e3), content: `Created the following subagent: {"conversationId":"${subRun}","role":"图标生成器"}` },
    { step_index: 18, type: 'GENERIC', status: 'DONE', created_at: ts(140e3), content: `Created the following subagent: {"conversationId":"${subDone}","role":"查代码"}` },
    { step_index: 19, type: 'SYSTEM_MESSAGE', created_at: ts(130e3), content: `[Message] sender=${subDone} done` },
    // 定时回来（一次性 schedule）
    { step_index: 20, type: 'PLANNER_RESPONSE', created_at: ts(60e3), tool_calls: [{ name: 'schedule', args: { DurationSeconds: '300', Prompt: '"回来检查部署"' } }] },
    { step_index: 21, type: 'GENERIC', status: 'RUNNING', created_at: ts(60e3), content: `Tool is running as a background task with task id: ${convId}/task-104\nTask Description: timer` },
    // 普通命令输出里印出旧日志中的后台任务提示：不能被误认成新挂起的后台任务
    { step_index: 22, type: 'PLANNER_RESPONSE', created_at: ts(30e3), tool_calls: [{ name: 'run_command', args: { toolSummary: '"查日志"' } }] },
    { step_index: 23, type: 'GENERIC', status: 'DONE', created_at: ts(30e3), content: `Created At: 2026-12-18T09:00:00-08:00\nCompleted At: 2026-12-18T09:00:01-08:00\nCommand output:\nTool is running as a background task with task id: ${convId}/task-999\nTask Description: 假任务` },
    // manage_subagents list 输出包含历史 idle 子 Agent：绝不能当成新派出的子 Agent，且已知但变成 idle 的应清掉
    { step_index: 24, type: 'PLANNER_RESPONSE', created_at: ts(25e3), tool_calls: [{ name: 'invoke_subagent', args: { Role: '"会被杀掉"', Prompt: '"临时活"' } }, { name: 'invoke_subagent', args: { Role: '"列表变空闲"', Prompt: '"早做完"' } }] },
    { step_index: 25, type: 'GENERIC', status: 'DONE', created_at: ts(25e3), content: `Created At: 2026-12-18T09:00:00-08:00\nCompleted At: 2026-12-18T09:00:01-08:00\nCreated the following subagent:\n{"conversationId":"33333333-3333-3333-3333-333333333333"}` },
    { step_index: 26, type: 'GENERIC', status: 'DONE', created_at: ts(25e3), content: `Created At: 2026-12-18T09:00:00-08:00\nCompleted At: 2026-12-18T09:00:01-08:00\nCreated the following subagent:\n{"conversationId":"44444444-4444-4444-4444-444444444444"}` },
    { step_index: 27, type: 'PLANNER_RESPONSE', created_at: ts(20e3), tool_calls: [{ name: 'manage_subagents', args: { Action: '"kill"', ConversationIds: '["33333333-3333-3333-3333-333333333333"]' } }, { name: 'manage_subagents', args: { Action: '"list"' } }] },
    { step_index: 28, type: 'GENERIC', status: 'DONE', created_at: ts(20e3), content: `Created At: 2026-12-18T09:00:05-08:00\nCompleted At: 2026-12-18T09:00:06-08:00\nSuccessfully killed 1 subagent(s) and their descendants.` },
    { step_index: 29, type: 'GENERIC', status: 'DONE', created_at: ts(20e3), content: `Created At: 2026-12-18T09:00:06-08:00\nCompleted At: 2026-12-18T09:00:06-08:00\nYou have 3 active subagent(s):\n${JSON.stringify([
      { role: '历史旧子Agent', type: 'image-generator', conversationId: '55555555-5555-5555-5555-555555555555', state: 'idle' },
      { role: '列表变空闲', type: 'research', conversationId: '44444444-4444-4444-4444-444444444444', state: 'idle' },
      { role: '图标生成器', type: 'image-generator', conversationId: subRun, state: 'running' },
    ])}` },
    // read_file 读到含 subagent 和 conversationId 的文本，也不能误判成新子 Agent
    { step_index: 30, type: 'PLANNER_RESPONSE', created_at: ts(15e3), tool_calls: [{ name: 'read_file', args: { Path: '"/tmp/log.txt"' } }] },
    { step_index: 31, type: 'GENERIC', status: 'DONE', created_at: ts(15e3), content: `Showing lines 1-2 of 2\n1: subagent {"conversationId":"66666666-6666-6666-6666-666666666666","role":"假子Agent"}` },
    // manage_task kill 返回目标已结束错误：顺手清掉
    { step_index: 32, type: 'GENERIC', status: 'RUNNING', created_at: ts(12e3), content: `Tool is running as a background task with task id: ${convId}/task-105\nTask Description: 已结束但尝试杀` },
    { step_index: 33, type: 'GENERIC', status: 'ERROR', created_at: ts(10e3), content: `Created At: 2026-12-18T09:00:10-08:00\nCompleted At: 2026-12-18T09:00:11-08:00\nEncountered error in step execution: cannot kill task "${convId}/task-105": task is not running (status: DONE)` },
  ];
  await writeFile(path.join(agyDir, convId, '.system_generated', 'logs', 'transcript.jsonl'), transcript.map(o => JSON.stringify(o)).join('\n') + '\n');

  const tree = { nodes: async () => [{ id: 'a', name: '猫窝', dir: projA, parent: '' }] };
  const sessions = async () => [{ id: 'a', agent: 'antigravity', native: convId, phase: 'done', startedAt: now - 600e3 }];
  try {
    const { nodes } = await createCluster({ tree, selfDir: self, claudeDir: path.join(top, 'claude'), agyDir, ps: async () => '', sessions, now: () => now }).snapshot('a');
    assert.deepEqual(nodes.filter(n => n.kind === 'talk').map(n => n.id), ['a']);
    const items = waitingOf(nodes, 'a');
    assert.equal(items.length, 3);
    assert.deepEqual(items.find(x => x.kind === 'job'), { kind: 'job', name: '后台命令', task: '打包并跑测试', file: taskLog });
    assert.deepEqual(items.find(x => x.kind === 'agent'), { kind: 'agent', name: '图标生成器', task: '画生活图标' });
    assert.equal(items.find(x => x.kind === 'wake')?.kind, 'wake');

    // 验证 /api/file/read 放行 Antigravity 后台任务日志（点底条能打开看详情）
    const files = createFiles({ tree, agyDir });
    let status = 0, body = null;
    await files.handle({
      req: { method: 'GET', headers: {} },
      res: {},
      url: new URL(`http://127.0.0.1/api/file/read?path=${encodeURIComponent(taskLog)}`),
      send: (s, b) => { status = s; body = b; },
    });
    assert.equal(status, 200);
    assert.match(body?.text || '', /正在打包 APK/);
  } finally { await rm(top, { recursive: true, force: true }); }
});

test('背景任务：记录里夹着大段请求快照、Monitor 来过事件通知时，它照样列出来；之后只读新加的，结束通知到了就划掉', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-bgbig-'));
  const self = path.join(top, 'platform'), projA = path.join(top, 'proj-a'), claudeDir = path.join(top, 'claude');
  await mkdir(self, { recursive: true }); await mkdir(projA, { recursive: true });
  const enc = d => d.replace(/[^A-Za-z0-9]/g, '-');
  const sid = '11111111-2222-3333-4444-666666666666';
  await mkdir(path.join(claudeDir, enc(projA)), { recursive: true });
  const file = path.join(claudeDir, enc(projA), `${sid}.jsonl`);
  const now = Date.now(), ts = ms => new Date(now - ms).toISOString();
  const use = (id, name, input, ago) => ({ type: 'assistant', timestamp: ts(ago), message: { content: [{ type: 'tool_use', id, name, input }] } });
  const res = (id, text, ago) => ({ type: 'user', timestamp: ts(ago), message: { content: [{ type: 'tool_result', tool_use_id: id, content: text }] } });
  const blob = ago => ({ type: 'api-request-blob', timestamp: ts(ago), message: { role: 'user', content: [{ type: 'text', text: 'x'.repeat(200e3) }] } });
  const lines = o => o.map(x => JSON.stringify(x)).join('\n') + '\n';
  // 进程起来之前：一大段旧记录（超过一块），里面开过一个后台命令
  const before = [use('t0', 'Bash', { command: 'sleep 999', run_in_background: true, description: '进程重开前的' }, 7200e3), res('t0', 'Command running in background with ID: old1', 7200e3)];
  for (let i = 0; i < 30; i++) before.push(blob(7000e3));
  const after = [use('t1', 'Monitor', { description: '盯着那台电脑' }, 500e3), res('t1', 'Monitor started (task monbig1, expires in 1800s)', 500e3)];
  for (let i = 0; i < 30; i++) after.push(blob(400e3 - i * 1e3));
  // Monitor 每来一条事件都发一条不写状态的通知：它还在盯着
  after.push({ type: 'user', timestamp: ts(300e3), message: { content: '<task-notification>\n<task-id>monbig1</task-id>\n<summary>Monitor event: "盯着那台电脑"</summary>\n<event>那边跑完了一半</event>\n</task-notification>' } });
  await writeFile(file, lines([...before, ...after]));
  const ps = async () => [`100 1 05:00:00 node ${path.join(self, 'chat-server.mjs')}`, `200 100 10:00 claude -p --verbose --resume ${sid} --model opus`].join('\n');
  const cwdOf = async () => `p200\nfcwd\nn${projA}\n`;
  const tree = { nodes: async () => [{ id: 'a', name: '项目甲', dir: projA, parent: '' }] };
  try {
    const cluster = createCluster({ tree, selfDir: self, claudeDir, ps, cwdOf, now: () => now });
    let jobs = (await cluster.snapshot()).nodes.filter(n => n.kind === 'job');
    assert.deepEqual(jobs.map(n => n.task), ['盯着那台电脑'], '快照挤不掉 Monitor，事件通知不算结束，进程起来前的不算');
    await appendFile(file, lines([{ type: 'user', timestamp: ts(10e3), message: { content: '<task-notification><task-id>monbig1</task-id><status>completed</status></task-notification>' } }]));
    jobs = (await cluster.snapshot()).nodes.filter(n => n.kind === 'job');
    assert.deepEqual(jobs, [], '新加的结束通知接着读到');
  } finally { await rm(top, { recursive: true, force: true }); }
});

test('Antigravity 子 Agent：异常报错停下、说完回复静默 idle、超时僵尸或截断列表中的非 running，都不再永久挂在后台条里', async () => {
  const { agySubAlive } = await import('../core/cluster.mjs');
  const { agyScanner } = await import('../lib/agent/phase.mjs');
  const now = Date.now();
  const ago = ms => now - ms;
  const line = o => JSON.stringify(o);

  // 纯函数判定覆盖
  assert.equal(agySubAlive(line({ type: 'GENERIC', status: 'ERROR', error: 'blocked' }), ago(30e3), now), false, 'status=ERROR 超过缓冲期算已停');
  assert.equal(agySubAlive(line({ type: 'ERROR_MESSAGE', status: 'DONE', error: 'blocked\nRetries remaining: 0' }), ago(30e3), now), false, '重试耗尽算已停');
  assert.equal(agySubAlive(line({ type: 'PLANNER_RESPONSE', status: 'DONE', content: '做完了' }), ago(30e3), now), false, '无 tool_calls 的 PLANNER_RESPONSE 算已 idle');
  assert.equal(agySubAlive(line({ type: 'GENERIC', status: 'DONE', content: 'ok' }), ago(11 * 60e3), now), false, '超过 10 分钟无写入算僵尸');
  assert.equal(agySubAlive(line({ type: 'PLANNER_RESPONSE', status: 'DONE', tool_calls: [{ name: 'run_command' }] }), ago(30e3), now), true, '带 tool_calls 说明工具在跑');
  assert.equal(agySubAlive(line({ type: 'GENERIC', status: 'DONE', content: 'tool out' }), ago(30e3), now), true, '刚拿到工具结果模型正在思考');
  assert.equal(agySubAlive(line({ type: 'GENERIC', status: 'ERROR' }), ago(3e3), now), true, '刚出错 3 秒内留缓冲不误判');
  const longTool = line({ type: 'PLANNER_RESPONSE', status: 'DONE', tool_calls: [{ name: 'run_command' }] });
  assert.equal(agySubAlive(longTool, ago(2 * 3600e3), now, { parentAlive: true }), true, '派它的进程活着、工具还在跑：两小时没写也算在跑');
  assert.equal(agySubAlive(longTool, ago(2 * 3600e3), now), false, '派它的进程没了：工具没回的也不算');
  assert.equal(agySubAlive(line({ type: 'GENERIC', status: 'DONE', content: 'ok' }), ago(11 * 60e3), now, { parentAlive: true }), false, '没在跑工具、10 分钟没写：进程活着也算僵尸');

  // 截断的 manage_subagents list 输出仍能清理可见的非 running 子 Agent
  const subTrunc = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
  const subKeep = 'bbbbbbbb-cccc-dddd-eeee-ffffffffffff';
  const ts = ms => new Date(now - ms).toISOString();
  const sc = agyScanner();
  for (const o of [
    { step_index: 1, type: 'GENERIC', status: 'DONE', created_at: ts(60e3), content: `Created the following subagent:\n{"conversationId":"${subTrunc}","role":"被截断清掉"}` },
    { step_index: 2, type: 'GENERIC', status: 'DONE', created_at: ts(55e3), content: `Created the following subagent:\n{"conversationId":"${subKeep}","role":"仍在跑"}` },
    { step_index: 3, type: 'GENERIC', status: 'DONE', created_at: ts(10e3), content: `The tool's output was truncated due to being too long.\n\nHere is a preview:\nYou have 180 active subagent(s):\n[{"role":"被截断清掉","conversationId":"${subTrunc}","state":"errored"}<truncated>{"role":"仍在跑","conversationId":"${subKeep}","state":"running"}]` },
  ]) sc.feed(JSON.stringify(o));
  const bg = sc.background({ now, startedAt: now - 120e3 });
  assert.deepEqual(bg.agents.map(a => a.id), [subKeep], '截断列表里的 errored 子 Agent 应被清掉');

  // 端到端 cluster：未发回信但自身 transcript 已 ERROR 的子 Agent 自动消失，仍在跑工具的保留
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-agysub-'));
  const self = path.join(top, 'platform'), projA = path.join(top, 'proj-a'), agyDir = path.join(top, 'agy');
  const convId = '99999999-aaaa-bbbb-cccc-dddddddddddd';
  const subErr = '11111111-aaaa-bbbb-cccc-000000000001';
  const subLive = '11111111-aaaa-bbbb-cccc-000000000002';
  await mkdir(self, { recursive: true }); await mkdir(projA, { recursive: true });
  for (const id of [convId, subErr, subLive]) await mkdir(path.join(agyDir, id, '.system_generated', 'logs'), { recursive: true });
  await writeFile(path.join(agyDir, convId, '.system_generated', 'logs', 'transcript.jsonl'), [
    { step_index: 1, type: 'GENERIC', status: 'DONE', created_at: ts(120e3), content: `Created the following subagent:\n{"conversationId":"${subErr}","role":"异常退出子Agent"}` },
    { step_index: 2, type: 'GENERIC', status: 'DONE', created_at: ts(100e3), content: `Created the following subagent:\n{"conversationId":"${subLive}","role":"正在干活子Agent"}` },
  ].map(x => JSON.stringify(x)).join('\n') + '\n');
  const errFile = path.join(agyDir, subErr, '.system_generated', 'logs', 'transcript.jsonl');
  const liveFile = path.join(agyDir, subLive, '.system_generated', 'logs', 'transcript.jsonl');
  await writeFile(errFile, line({ step_index: 1, type: 'GENERIC', status: 'ERROR', error: 'blocked by safety filter' }) + '\n');
  await writeFile(liveFile, line({ step_index: 1, type: 'PLANNER_RESPONSE', status: 'DONE', tool_calls: [{ name: 'run_command' }] }) + '\n');
  const { utimes } = await import('node:fs/promises');
  await utimes(errFile, new Date(ago(60e3)), new Date(ago(60e3)));
  await utimes(liveFile, new Date(ago(30e3)), new Date(ago(30e3)));
  const tree = { nodes: async () => [{ id: 'a', name: '猫窝', dir: projA, parent: '' }] };
  const sessions = async () => [{ id: 'a', agent: 'antigravity', native: convId, phase: 'done', startedAt: now - 300e3 }];
  try {
    const { nodes } = await createCluster({ tree, selfDir: self, claudeDir: path.join(top, 'claude'), agyDir, ps: async () => '', sessions, now: () => now }).snapshot('a');
    const items = waitingOf(nodes, 'a');
    assert.deepEqual(items.map(x => x.name), ['正在干活子Agent'], '已 ERROR 的子 Agent 不再挂在后台条里');
  } finally { await rm(top, { recursive: true, force: true }); }
});

test('后台任务怎么认：前台跑超时挪到后台的命令、不写 run_in_background 也放到后台的子 Agent 都算；前台跑完的子 Agent 不算', async () => {
  const { backgroundOf } = await import('../lib/agent/phase.mjs');
  const t = new Date().toISOString();
  const use = (id, name, input) => JSON.stringify({ type: 'assistant', timestamp: t, message: { content: [{ type: 'tool_use', id, name, input }] } });
  const res = (id, text) => JSON.stringify({ type: 'user', timestamp: t, message: { content: [{ type: 'tool_result', tool_use_id: id, content: text }] } });
  const lines = [
    use('a', 'Bash', { command: 'node scan.mjs' }), res('a', 'Command did not complete within its 600s timeout and was moved to the background (ID: mv2). Output is being written to: /tmp/claude/x/s/tasks/mv2.output.'),
    use('b', 'Agent', { description: '查一下', prompt: 'x' }), res('b', 'Async agent launched successfully.\nagentId: ag1 (internal ID)\nThe agent is working in the background.'),
    use('c', 'Agent', { description: '前台的', prompt: 'y' }), res('c', '查完了，结果如下。\nagentId: ag2'),
    use('d', 'Bash', { command: 'ls' }), res('d', 'a.txt'),
  ];
  const ids = backgroundOf(lines, { startedAt: 0 }).jobs.map(j => j.id).sort();
  assert.deepEqual(ids, ['ag1', 'mv2']);
});

test('背景任务：派它的对话进程还活着时，子 Agent 只看记录里写没写做完，很久没动静（跑长命令、等它自己的后台任务）照样算在跑；进程重开前开的不算', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-quietsub-'));
  const self = path.join(top, 'platform'), projA = path.join(top, 'proj-a'), claudeDir = path.join(top, 'claude');
  await mkdir(self, { recursive: true }); await mkdir(projA, { recursive: true });
  const enc = d => d.replace(/[^A-Za-z0-9]/g, '-');
  const sid = '11111111-2222-3333-4444-555555555555';
  const subDir = path.join(claudeDir, enc(projA), sid, 'subagents');
  await mkdir(subDir, { recursive: true });
  const now = Date.now();
  const sub = async (name, meta, ago) => {
    const f = path.join(subDir, `agent-${name}.jsonl`);
    await writeFile(f, '{}\n'); await writeFile(f.replace(/\.jsonl$/, '.meta.json'), JSON.stringify(meta));
    const t = new Date(now - ago); await utimes(f, t, t);
  };
  await sub('quiet', { description: '跑一整套长测试' }, 2 * 3600e3);       // 进程起来以后开的，两小时没写记录
  await sub('done', { description: '做完了', finished: true }, 3600e3);
  await sub('stale', { description: '进程重开前开的' }, 5 * 3600e3);       // 进程三小时前才起来
  await writeFile(path.join(claudeDir, enc(projA), `${sid}.jsonl`), '');
  const ps = async () => [`100 1 05:00:00 node ${path.join(self, 'chat-server.mjs')}`, `200 100 03:00:00 claude -p --verbose --resume ${sid}`].join('\n');
  const cwdOf = async () => `p200\nfcwd\nn${projA}\n`;
  const tree = { nodes: async () => [{ id: 'a', name: '项目甲', dir: projA, parent: '' }] };
  try {
    const { nodes } = await createCluster({ tree, selfDir: self, claudeDir, ps, cwdOf, now: () => now }).snapshot();
    assert.deepEqual(nodes.filter(n => n.kind === 'agent').map(n => n.id), ['squiet']);
    assert.deepEqual(waitingOf(nodes, 'a').map(x => x.task), ['跑一整套长测试'], '左栏照样算后台忙');
  } finally { await rm(top, { recursive: true, force: true }); }
});

test('给人看的后台命令：ps 写成 \\012 的换行还原成空格，路径照样只留文件名', () => {
  assert.equal(shortCmd('cd /tmp/a\\012P=demo.otio\\012node /x/y/run.mjs'), 'cd a P=demo.otio node run.mjs');
});
