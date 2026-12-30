// 后台命令/子 Agent 仍在运行时，即使服务端报 stuck 也不误弹「好几分钟没动静了」；同时覆盖 agyScanner 收到 is still running 不误删后台任务、以及 cluster 进程树兜底检出长命令
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { agyScanner } from '../lib/agent/phase.mjs';
import { createCluster, isAuxProcess } from '../core/cluster.mjs';
import { chatPageServer, openBrowser } from './_browser.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const browser = await openBrowser();
test.after(() => browser?.close());

test('agyScanner：收到 NotificationTimeoutSeconds 的 is still running 提醒时不误删后台任务，finished 时才删', () => {
  const sc = agyScanner();
  const conv = '11111111-2222-3333-4444-555555555555';
  const t0 = Date.now();
  sc.feed(JSON.stringify({
    type: 'PLANNER_RESPONSE',
    created_at: new Date(t0).toISOString(),
    tool_calls: [{ name: 'run_command', args: { toolSummary: 'Upload long video' } }],
  }));
  sc.feed(JSON.stringify({
    type: 'GENERIC',
    created_at: new Date(t0 + 1000).toISOString(),
    content: `Tool is running as a background task with task id: ${conv}/task-1\n`,
  }));
  assert.equal(sc.background({ now: t0 + 2000, startedAt: t0 - 1000 }).jobs.length, 1, '挂起后记为 1 条后台任务');

  // 10 分钟后系统发出仍在运行提醒（带 sender=conv/task-1 和 is still running）
  sc.feed(JSON.stringify({
    type: 'SYSTEM_MESSAGE',
    created_at: new Date(t0 + 600000).toISOString(),
    content: `[Message] sender=${conv}/task-1 content=Task id "${conv}/task-1" is still running after 10m.`,
  }));
  assert.equal(sc.background({ now: t0 + 601000, startedAt: t0 - 1000 }).jobs.length, 1, 'is still running 提醒绝不误删后台任务');

  // 真正结束后才删掉，并记录 unhandledWake 供 agy acp 掉唤醒时兜底
  sc.feed(JSON.stringify({
    type: 'SYSTEM_MESSAGE',
    created_at: new Date(t0 + 900000).toISOString(),
    content: `[Message] sender=${conv}/task-1 content=Task id "${conv}/task-1" finished with result: Command exited with code 0.`,
  }));
  const afterDone = sc.background({ now: t0 + 901000, startedAt: t0 - 1000 });
  assert.equal(afterDone.jobs.length, 0, 'finished 后正确清理');
  assert.equal(afterDone.unhandledWake?.at, t0 + 900000, 'finished 后记下未处理的后台唤醒时间戳');

  // 模型一旦接着回复，unhandledWake 立刻清空
  sc.feed(JSON.stringify({
    type: 'PLANNER_RESPONSE',
    created_at: new Date(t0 + 902000).toISOString(),
    content: '继续处理',
  }));
  assert.equal(sc.background({ now: t0 + 903000, startedAt: t0 - 1000 }).unhandledWake, null, '回复后清空 unhandledWake');
});

test('cluster 进程树兜底：Agent 根进程下运行 >= 5s 的非 MCP 子进程自动识别为后台命令，不误报 MCP', async () => {
  const chatServer = path.join(plat, 'chat-server.mjs');
  const fakePs = async () => [
    `100 1 10:00 node ${chatServer}`,
    '200 100 05:00 /opt/homebrew/bin/antigravity acp --dangerously-skip-permissions',
    '201 200 05:00 node /tmp/playwright-mcp --headless',
    '203 200 05:00 node /home/a/.codebuddy/plugins/cache/x/mcp/start.mjs',
    '202 200 02:30 node templates/media/bin/wrap-up.mjs media.demo',
  ].join('\n');
  const fakeCwd = async () => 'p200\nn/tmp/demo-chat\n';
  const cl = createCluster({
    tree: { nodes: async () => [{ id: 'demo', name: '演示', dir: '/tmp/demo-chat', missing: false }] },
    selfDir: plat,
    ps: fakePs,
    cwdOf: fakeCwd,
  });
  const snap = await cl.snapshot('demo');
  const jobs = snap.nodes.filter(n => n.kind === 'job');
  assert.equal(jobs.length, 1, '识别出 1 个非 MCP 长命令子进程');
  assert.match(jobs[0].task, /wrap-up\.mjs/, '任务摘要包含实际命令');
});

test('各家 Agent 插件目录里的 MCP 服务是常驻的，不当后台命令；自己项目里的、拿它当参数的照样算', () => {
  for (const c of ['node ~/.codebuddy/plugins/cache/builtin/sheet/1.0/mcp/start.mjs', '/opt/homebrew/bin/node --no-warnings /Users/a b/.claude/plugins/cache/x/sheet-mcp/dist/index.js --stdio', 'python3 /home/a/.codex/plugins/x/mcp/server.py',
    '"C:\\Program Files\\nodejs\\node.exe" "C:\\Users\\a\\.codebuddy\\plugins\\x\\mcp\\start.mjs"', 'uv run /home/a/.x/plugins/y/mcp.py']) assert.equal(isAuxProcess(c), true, c);
  for (const c of ['node /home/a/proj/mcp/start.mjs', 'node build.mjs /home/a/.x/plugins/y/mcp/start.mjs', 'node /home/a/.x/plugins/y/build.mjs', 'npm test; node /home/a/.x/plugins/y/mcp/start.mjs']) assert.equal(isAuxProcess(c), false, c);
});

test('cluster 进程存活校验：Antigravity 后台命令进程已死（无非 MCP 子进程）时不再长期挂假任务', async () => {
  const { mkdir, mkdtemp, rm, writeFile } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const brain = await mkdtemp(path.join(tmpdir(), 'catbox-agy-deadbg-'));
  const conv = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
  const t0 = Date.now() - 60000;
  try {
    const logDir = path.join(brain, conv, '.system_generated', 'logs');
    await mkdir(logDir, { recursive: true });
    await writeFile(path.join(logDir, 'transcript.jsonl'), [
      JSON.stringify({ type: 'PLANNER_RESPONSE', created_at: new Date(t0).toISOString(), tool_calls: [{ name: 'run_command', args: { toolSummary: 'Dead upload job' } }] }),
      JSON.stringify({ type: 'GENERIC', created_at: new Date(t0 + 1000).toISOString(), content: `Tool is running as a background task with task id: ${conv}/task-9\n` }),
    ].join('\n') + '\n');
    const chatServer = path.join(plat, 'chat-server.mjs');
    // 只有 Antigravity 根进程和 playwright-mcp，没有任何业务命令子进程存活
    const fakePs = async () => [
      `100 1 10:00 node ${chatServer}`,
      '200 100 05:00 /opt/homebrew/bin/antigravity acp --dangerously-skip-permissions',
      '201 200 05:00 node /tmp/playwright-mcp --headless',
    ].join('\n');
    const cl = createCluster({
      tree: { nodes: async () => [{ id: 'demo', name: '演示', dir: '/tmp/demo-chat', missing: false }] },
      selfDir: plat,
      agyDir: brain,
      ps: fakePs,
      cwdOf: async () => 'p200\nn/tmp/demo-chat\n',
      sessions: async () => [{ id: 'demo', agent: 'antigravity', native: conv, phase: 'run', startedAt: t0 - 5000 }],
    });
    const snap = await cl.snapshot('demo');
    assert.equal(snap.nodes.filter(n => n.kind === 'job').length, 0, '后台命令进程已死时自动过滤掉假后台任务');
  } finally {
    await rm(brain, { recursive: true, force: true });
  }
});

test('后台任务运行中收到 stuck 不误弹「好几分钟没动静了」，后台结束后仍 stuck 才显示', { skip: browser ? false : '这台机器没装 Playwright' }, async () => {
  let bgItems = [{ kind: 'bg', task: 'run background job' }];
  let sendSse = null;
  const srv = await chatPageServer(async (req, res, p) => {
    if (p === '/term/api/open') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{"kind":"chat"}'); }
    if (p === '/api/chat/waiting') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ items: bgItems })); }
    if (p === '/term/api/agent/stream') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
      sendSse = obj => res.write(`data: ${JSON.stringify(obj)}\n\n`);
      sendSse({ op: 'reset', items: [], phase: 'run', stuck: true, runAt: Date.now() - 360000, now: Date.now() });
      return;
    }
  });
  const page = await browser.newPage({ viewport: { width: 900, height: 700 } });
  try {
    await page.goto(`http://127.0.0.1:${srv.server.address().port}/term/chat?id=demo`);
    // 等后台条出来，确认「好几分钟没动静了」保持隐藏
    await page.waitForFunction(() => {
      const bg = document.getElementById('bgwait');
      return bg && !bg.hidden && bg.textContent.includes('run background job');
    });
    assert.equal(await page.evaluate(() => document.getElementById('stuck').hidden), true, '后台命令还在跑时不显示没动静提示');

    // 后台任务结束，再次触发 stuck 检查 -> 现在应显示提示条
    bgItems = [];
    sendSse({ op: 'stuck', stuck: true });
    await page.waitForFunction(() => {
      const s = document.getElementById('stuck');
      return s && !s.hidden;
    });
    assert.equal(await page.evaluate(() => document.getElementById('bgwait').hidden), true, '后台条已收起');
  } finally {
    await page.close();
    srv.server.closeAllConnections?.(); srv.server.close();
  }
});
