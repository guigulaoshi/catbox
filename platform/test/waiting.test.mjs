// 输入框上方只显示本对话的后台任务、子 Agent、定时回来和资源排队。
// 另外 /api/chat/icon 把模板页面引到这段对话的图标（和左栏同一份）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { foregroundOf, parseAgentTrace, waitingDetail, waitingOf, waitingTalks } from '../core/waiting.mjs';
import { createSession } from '../lib/agent/session.mjs';
import { BUILTIN_AGENTS, IMAGE_AGENTS, IMAGE_MODELS } from '../lib/agent/agents.mjs';
import { createCatbox } from '../server.mjs';
import { chatPageServer, openBrowser } from './_browser.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const browser = await openBrowser();
const until = async (ok, what, ms = 10000) => { for (const end = Date.now() + ms; !(await ok());) { if (Date.now() > end) assert.fail(`等不到：${what}`); await new Promise(r => setTimeout(r, 10)); } };
test.after(() => browser?.close());

test('waitingOf：只列这段对话自己的，顺着幕后 Agent 找到派它的对话', () => {
  const nodes = [
    { id: 'a', kind: 'talk', parent: '' },
    { id: 'a.b', kind: 'talk', parent: '' },
    { id: 'j1', kind: 'job', parent: 'a', name: '后台命令', task: '上传备份', phase: 'run', out: '/tmp/claude-501/x/s/tasks/j1.output' },
    { id: 's1', kind: 'agent', parent: 'a', name: 'Explore', task: '查代码', phase: 'run' },
    { id: 'p1', kind: 'agent', parent: 's1', name: 'codex', task: '子任务', phase: 'run' },
    { id: 'wa', kind: 'job', parent: 'a', name: '定时回来', task: '09:30 回来接着干', phase: 'wait' },
    { id: 'j2', kind: 'job', parent: 'a.b', name: '后台命令', task: '下级的', phase: 'run' },
  ];
  assert.deepEqual(waitingOf(nodes, 'a'), [
    { kind: 'job', name: '后台命令', task: '上传备份', file: '/tmp/claude-501/x/s/tasks/j1.output' },
    { kind: 'agent', name: 'Explore', task: '查代码' },
    { kind: 'agent', name: 'codex', task: '子任务' },
    { kind: 'wake', name: '', task: '09:30' },
  ]);
  assert.deepEqual(waitingOf(nodes, 'a.b'), [{ kind: 'job', name: '后台命令', task: '下级的' }]);

  const liveTests = {
    commit: { pid: 100, at: 1, doing: ['核心那批'], chat: 'a' },
    'tpl:media:push': { pid: 101, at: 2, doing: ['npm test'], chat: 'a' },
    'run:200': { pid: 200, at: 3, doing: ['waiting.test.mjs'], chat: 'other' },
  };
  const withTests = waitingOf(nodes, 'a', liveTests);
  assert.deepEqual(withTests.slice(0, 2), [
    { kind: 'test', name: '提交档', task: '核心那批' },
    { kind: 'test', name: '推送档', task: 'media · npm test' },
  ]);
  assert.ok(waitingTalks([], liveTests).has('a'), '正在跑测试的对话也算后台在等');
  assert.ok(waitingTalks([], liveTests).has('other'));
});

test('/api/chat/icon：引到这段对话的图标', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-chaticon-'));
  const home = path.join(top, 'home'), tpls = path.join(top, 'templates'), dir = path.join(top, 'trip'), own = path.join(top, 'own');
  await mkdir(path.join(tpls, 'trip'), { recursive: true });
  await writeFile(path.join(tpls, 'trip', 'template.json'), JSON.stringify({ name: '旅游', icon: 'icon.svg', tabs: [{ id: 'a', name: '页面', url: 'http://127.0.0.1:1/' }] }));
  await writeFile(path.join(tpls, 'trip', 'icon.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
  for (const [d, j] of [[dir, { id: 'trip', name: '里斯本', template: 'trip' }], [own, { id: 'own', name: '自己的', icon: '.catbox/icon.svg' }]]) {
    await mkdir(path.join(d, '.catbox'), { recursive: true });
    await writeFile(path.join(d, '.catbox', 'chat.json'), JSON.stringify(j));
  }
  await writeFile(path.join(own, '.catbox', 'icon.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
  await mkdir(home, { recursive: true });
  await writeFile(path.join(home, 'roots.json'), JSON.stringify([{ id: 'trip', dir }, { id: 'own', dir: own }]));
  const box = createCatbox({ home, selfDir: plat, catboxDir: path.join(top, 'nest'), templatesDir: tpls, agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const at = id => fetch(`http://127.0.0.1:${box.server.address().port}/api/chat/icon?id=${encodeURIComponent(id)}`, { redirect: 'manual' }).then(r => [r.status, r.headers.get('location')]);
  try {
    { const [code, to] = await at('trip'); assert.equal(code, 302); assert.match(to, /^\/api\/templates\/icon\/trip\?v=\d+$/); }
    assert.match((await at('own'))[1], /^\/raw\/own\/\.catbox\/icon\.svg/);
    assert.deepEqual(await at('catbox'), [302, '/logo.svg']);
    assert.deepEqual(await at('没有'), [302, '/cat-default.svg']);
  } finally {
    box.server.closeAllConnections?.(); box.server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('对话页：后台在等的写在输入框上面，等完了收掉', { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  let push = null, items = [{ kind: 'job', name: '后台命令', task: '上传备份到 Drive', file: '/tmp/claude-501/x/s/tasks/j1.output' }, { kind: 'lock', name: 'Windows', task: '换装', chat: 'kid' }], asked = 0;
  const srv = await chatPageServer(async (req, res, p) => {
    if (p === '/api/chat/waiting') { asked++; res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ items })); }
    if (p === '/term/api/open') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{"kind":"chat"}'); }
    if (p === '/term/api/agent/stream') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
      const say = m => res.write(`data: ${JSON.stringify(m)}\n\n`);
      say({ op: 'reset', items: [{ k: 'user', text: '做完上传备份', at: Date.now() }], phase: 'idle', now: Date.now() });
      push = say;
      return;
    }
  });
  const server = srv.server;
  const page = await browser.newPage({ viewport: { width: 900, height: 700 } });
  try {
    // 一轮干完后再看两眼的间隔调短（正式是 2 秒、6 秒），测试不用干等
    await page.addInitScript(() => { window.CATBOX_BG_RETRY = [200, 600]; });
    await page.goto(`http://127.0.0.1:${server.address().port}/term/chat?id=demo`);
    await page.waitForFunction(() => !document.getElementById('bgwait').hidden, null, { timeout: 5000 });
    const text = await page.$eval('#bgwait', e => e.textContent);
    assert.match(text, /后台/);
    assert.match(text, /上传备份到 Drive/);
    assert.match(text, /等资源.*Windows/);
    const box = await page.$eval('#bgwait', e => { const r = e.getBoundingClientRect(), t = document.getElementById('text').getBoundingClientRect(); return { above: r.bottom <= t.top, oneLine: r.height < 26 }; });
    assert.ok(box.above && box.oneLine, '在输入框上面，一行');
    // 后台命令定位到运行详情，资源排队跳到占用方。底条标签打开详情。
    await page.evaluate(() => { window.__opened = []; window.open = u => { window.__opened.push(u); }; window.addEventListener('message', e => { if (e.data?.catbox === 'go') window.__opened.push(`go:${e.data.id}`); }); });
    await page.click('#bgwait button.bgitem >> nth=0');
    await page.click('#bgwait button.bgitem >> nth=1');
    await page.click('#bgwait .bglabel');
    await page.waitForFunction(() => window.__opened.length >= 3, null, { timeout: 3000 });
    const opened = await page.evaluate(() => window.__opened);
    assert.match(opened[0], /tabs\/dev\/waiting\.html\?id=demo&focus=0/);
    assert.equal(opened[1], 'go:kid');
    assert.match(opened[2], /tabs\/dev\/waiting\.html\?id=demo$/);
    // 又干了一轮，后台的都等完了：这一行收掉
    items = [];
    const before = asked;
    push({ op: 'phase', phase: 'run' });
    push({ op: 'phase', phase: 'idle' });
    await page.waitForFunction(() => document.getElementById('bgwait').hidden, null, { timeout: 5000 });
    assert.ok(asked > before, '一轮干完又看了一眼');
    // 一轮刚干完时 Monitor 还没记上，过一会儿才有：过一会儿再看能看到
    // 一轮干完页面当场看一眼、再隔 200、600 各看一眼：等前两眼都看过（都是空的）再记上，只能靠最后那眼看到
    let seen = asked;
    push({ op: 'phase', phase: 'run' });
    push({ op: 'phase', phase: 'idle' });
    await until(() => asked >= seen + 2, '一轮干完当场看一眼、过一会儿又看一眼');
    items = [{ kind: 'job', name: '盯着', task: '等 Photos 新条目处理完' }];
    await page.waitForFunction(() => !document.getElementById('bgwait').hidden, null, { timeout: 5000 });
    assert.match(await page.$eval('#bgwait', e => e.textContent), /等 Photos 新条目处理完/);
    // 在别的对话时开始等的：切回这段对话（外壳发 active）就看一眼
    items = [];
    seen = asked;
    push({ op: 'phase', phase: 'run' });
    push({ op: 'phase', phase: 'idle' });
    await page.waitForFunction(() => document.getElementById('bgwait').hidden, null, { timeout: 5000 });
    // 三眼都看完了，后面不会自己再看：之后能看到只能是切回来那一眼
    await until(() => asked >= seen + 3, '一轮干完的三眼都看完');
    items = [{ kind: 'job', name: '后台命令', task: '导出视频' }];
    await page.evaluate(() => window.postMessage({ catbox: 'active', on: true }, '*'));
    await page.waitForFunction(() => !document.getElementById('bgwait').hidden, null, { timeout: 1500 });
    // 同名子 Agent（name === task）：底条显示子 Agent 个数且名字只显示一次；多个子 Agent 合并计数
    items = [{ kind: 'agent', name: 'Icon Worker', task: 'Icon Worker' }];
    await page.evaluate(() => window.postMessage({ catbox: 'active', on: true }, '*'));
    await page.waitForFunction(() => document.getElementById('bgwait').textContent.includes('Icon Worker'), null, { timeout: 3000 });
    const dupText = await page.$eval('#bgwait', e => e.textContent);
    assert.match(dupText, /1 个子 Agent/);
    assert.equal(dupText.split('Icon Worker').length - 1, 1, 'name 与 task 相同时底条不重复显示');
    items = [
      { kind: 'agent', name: 'Worker A', task: '任务一' },
      { kind: 'agent', name: 'Worker B', task: '任务二' },
      { kind: 'agent', name: 'Worker C', task: '任务三' },
    ];
    await page.evaluate(() => window.postMessage({ catbox: 'active', on: true }, '*'));
    await page.waitForFunction(() => document.getElementById('bgwait').textContent.includes('3 个子 Agent'), null, { timeout: 3000 });
    const multiText = await page.$eval('#bgwait', e => e.textContent);
    assert.match(multiText, /3 个子 Agent.*Worker A/);
    // 测试进行中（即使对话正在 run）：收到 BroadcastChannel tests 事件立刻显示「后台 · 测试中」底条，同时前台条显示正在干什么并可点击弹出详情
    items = [{ kind: 'test', name: '提交档', task: '核心那批' }];
    push({ op: 'phase', phase: 'run' });
    push({ op: 'put', i: 1, item: { k: 'tools', n: 2, list: ['读 waiting.mjs', '跑 npm test'] } });
    await page.evaluate(() => new BroadcastChannel('catbox-events').postMessage({ topic: 'tests', data: {} }));
    await page.waitForFunction(() => document.getElementById('bgwait').classList.contains('testing'), null, { timeout: 3000 });
    const fgText = await page.$eval('#working', e => e.textContent);
    assert.match(fgText, /前台.*第 2 步 · 跑 npm test/);
    await page.evaluate(() => { window.__opened = []; });
    await page.click('#working');
    await page.waitForFunction(() => window.__opened.length >= 1, null, { timeout: 3000 });
    assert.match(await page.evaluate(() => window.__opened[0]), /tabs\/dev\/waiting\.html\?id=demo&focus=fg/);
    const testText = await page.$eval('#bgwait', e => e.textContent);
    assert.match(testText, /后台 · 测试中.*提交档.*核心那批/);
    const testBox = await page.$eval('#bgwait', e => {
      const r = e.getBoundingClientRect(), t = document.getElementById('text').getBoundingClientRect(), w = document.getElementById('working').getBoundingClientRect();
      const fgRing = document.querySelector('#working .ring')?.getBoundingClientRect();
      const bgRing = document.querySelector('#bgwait .ring')?.getBoundingClientRect();
      return { above: r.bottom <= t.top, oneLine: r.height < 26, workingAbove: w.height > 0 && w.bottom <= r.top, ringsAligned: !!fgRing && !!bgRing && Math.abs(fgRing.left - bgRing.left) < 1 };
    });
    assert.ok(testBox.above && testBox.oneLine, '测试中底条在输入框上面且单行');
    assert.ok(testBox.workingAbove, '前台运行条在后台条上面');
    assert.ok(testBox.ringsAligned, '前后台使用同一旋转环且左对齐');
    // 断线重连（phase=gone → reset 仍是 idle）：即使 bgPhase 不是 run，也要重新拉一次 waiting
    items = [];
    await page.evaluate(() => new BroadcastChannel('catbox-events').postMessage({ topic: 'tests', data: {} }));
    await page.waitForFunction(() => document.getElementById('bgwait').hidden, null, { timeout: 3000 });
    push({ op: 'phase', phase: 'gone', closed: true });
    items = [{ kind: 'test', name: '推送档', task: '英文界面巡检' }];
    await page.waitForFunction(() => document.getElementById('bgwait').classList.contains('testing'), null, { timeout: 5000 });
    assert.match(await page.$eval('#bgwait', e => e.textContent), /后台 · 测试中.*推送档.*英文界面巡检/);
    // 英文界面：测试中、档位与步骤名全部翻成英文，不留中文；procs 事件也能实时刷新 #bgwait
    await page.goto(`http://127.0.0.1:${server.address().port}/term/chat?id=demo&lang=en`);
    await page.waitForFunction(() => document.getElementById('bgwait').classList.contains('testing'), null, { timeout: 5000 });
    const enText = await page.$eval('#bgwait', e => e.textContent);
    assert.match(enText, /Background · Testing.*Push tier.*English UI audit/);
    assert.doesNotMatch(enText, /[\u4e00-\u9fff]/, '英文界面测试底条不留中文');

    // 停留在对话页时收到 procs 广播：后台任务出现与结束都能实时刷新 #bgwait
    items = [{ kind: 'job', name: '后台命令', task: 'sync-worker' }];
    await page.evaluate(() => new BroadcastChannel('catbox-events').postMessage({ topic: 'procs', data: {} }));
    await page.waitForFunction(() => document.getElementById('bgwait').textContent.includes('sync-worker'), null, { timeout: 3000 });
    items = [];
    await page.evaluate(() => new BroadcastChannel('catbox-events').postMessage({ topic: 'procs', data: {} }));
    await page.waitForFunction(() => document.getElementById('bgwait').hidden, null, { timeout: 3000 });

    // 英文界面：前台状态条 #working 只翻开头的工具动作动词，后面的命令保持 translate="no" 且不残留中文
    push({ op: 'phase', phase: 'run' });
    push({ op: 'put', i: 1, item: { k: 'tools', n: 2, list: ['读文件 waiting.mjs', '跑命令 echo hi'] } });
    await page.waitForFunction(() => document.getElementById('workwhat').textContent.includes('Run echo hi'), null, { timeout: 3000 });
    const fgEn = await page.$eval('#working', e => ({
      text: e.textContent,
      title: e.title,
      argNo: e.querySelector('#workwhat [translate="no"]')?.textContent || '',
    }));
    assert.match(fgEn.text, /Foreground.*Step 2 · Run echo hi/);
    assert.doesNotMatch(fgEn.text, /[\u4e00-\u9fff]/, '英文界面前台状态条不留中文');
    assert.doesNotMatch(fgEn.title, /[\u4e00-\u9fff]/, '英文界面前台状态条 title 不留中文');
    assert.equal(fgEn.argNo, 'echo hi');
  } finally {
    await page.close();
    server.closeAllConnections?.(); server.close();
  }
});

test('parseAgentTrace 与 waitingDetail：提取子 Agent 步数与每步动作、命令实时输出与测试进展', async () => {
  const agyTrace = [
    JSON.stringify({ type: 'USER_INPUT', content: 'start' }),
    JSON.stringify({ type: 'PLANNER_RESPONSE', created_at: '2026-12-18T10:00:01Z', status: 'DONE', model: 'gemini-3-pro', tool_calls: [{ name: 'read_file', arguments: { Path: '/tmp/a/foo.mjs' } }] }),
    JSON.stringify({ type: 'PLANNER_RESPONSE', created_at: '2026-12-18T10:00:05Z', status: 'RUNNING', content: '正在检查输出日志', tool_calls: [{ name: 'run_command', arguments: { CommandLine: 'npm test', toolSummary: 'Run tests' } }] }),
  ].join('\n');
  const agy = parseAgentTrace(agyTrace, 'agy');
  assert.equal(agy.totalSteps, 2);
  assert.equal(agy.model, 'gemini-3-pro');
  assert.equal(agy.steps.length, 2);
  assert.match(agy.steps[0].detail, /read_file.*foo\.mjs/);
  assert.equal(agy.steps[1].status, 'run');
  assert.match(agy.steps[1].detail, /Run tests/);
  assert.equal(agy.latestText, '正在检查输出日志');

  const claudeTrace = [
    JSON.stringify({ type: 'assistant', timestamp: '2026-12-18T10:01:00Z', message: { model: 'claude-sonnet', content: [{ type: 'tool_use', name: 'Bash', input: { description: 'Run build', command: 'npm run build' } }] } }),
    JSON.stringify({ type: 'assistant', timestamp: '2026-12-18T10:01:10Z', message: { model: 'claude-sonnet', content: [{ type: 'text', text: '编译通过，准备打包' }] } }),
  ].join('\n');
  const cl = parseAgentTrace(claudeTrace, 'claude');
  assert.equal(cl.totalSteps, 1);
  assert.equal(cl.model, 'claude-sonnet');
  assert.match(cl.steps[0].detail, /Run build/);
  assert.equal(cl.latestText, '编译通过，准备打包');

  const top = await mkdtemp(path.join(tmpdir(), 'catbox-waitdetail-'));
  try {
    const outFile = path.join(top, 'job.output');
    const traceFile = path.join(top, 'transcript.jsonl');
    await writeFile(outFile, 'step 1 ok\nstep 2 running...\n');
    await writeFile(traceFile, agyTrace);
    const now = Date.now();
    const nodes = [
      { id: 'a', kind: 'talk', parent: '' },
      { id: 'j1', kind: 'job', parent: 'a', name: '后台命令', task: '跑基准', phase: 'run', out: outFile, at: now - 12000 },
      { id: 's1', kind: 'agent', parent: 'a', name: 'Audit Worker', task: '巡检', phase: 'run', file: traceFile, at: now - 30000 },
      { id: 'w1', kind: 'job', parent: 'a', name: '定时回来', task: '15:30 回来', phase: 'wait', at: now + 60000 },
    ];
    const liveTests = {
      push: { pid: 123, at: now - 5000, doing: ['英文界面巡检'], chat: 'a', steps: [{ name: '提交档', ok: true, durationMs: 4200 }] },
    };
    const items = await waitingDetail({
      nodes, id: 'a', liveTests, now,
      fg: { agent: 'antigravity', phase: 'run', runAt: now - 8000, items: [{ k: 'me', text: 'hi' }, { k: 'tools', n: 2, list: ['read a.mjs', 'run tests'] }] },
    });
    assert.equal(items.length, 5);
    assert.equal(items[0].kind, 'fg');
    assert.equal(items[0].totalSteps, 2);
    assert.equal(items[0].task, 'run tests');
    assert.equal(items[1].kind, 'test');
    assert.deepEqual(items[1].doing, ['英文界面巡检']);
    assert.equal(items[1].steps.length, 1);
    assert.match(items[1].runUrl, /tabs\/dev\/run\.html\?tier=push&at=/);
    assert.equal(items[2].kind, 'job');
    assert.match(items[2].logTail, /step 2 running/);
    assert.equal(items[3].kind, 'agent');
    assert.equal(items[3].totalSteps, 2);
    assert.equal(items[3].steps.length, 2);
    assert.equal(items[4].kind, 'wake');
    assert.equal(items[4].remainingMs, 60000);
    assert.equal(foregroundOf({ phase: 'idle', items: [] }), null);
  } finally {
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('Antigravity 在所有 Agent 与生图选项中排第一', () => {
  assert.equal(BUILTIN_AGENTS[0].id, 'antigravity');
  assert.equal(IMAGE_AGENTS[0], 'antigravity');
  assert.equal(Object.keys(IMAGE_MODELS)[0], 'antigravity');
});

test('后台任务详情弹窗（waiting.html）：展示步数、每步动作、实时输出与英文界面', { skip: browser ? false : '这台机器没装 Playwright' }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-waitui-'));
  const home = path.join(top, 'home');
  await mkdir(home, { recursive: true });
  const box = createCatbox({ home, selfDir: plat, catboxDir: path.join(top, 'nest'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const port = box.server.address().port;
  const page = await browser.newPage({ viewport: { width: 820, height: 680 } });
  try {
    const mockDetail = {
      items: [
        {
          id: 'fg', kind: 'fg', name: 'Antigravity', task: '跑命令 echo hi', elapsedMs: 12000, totalSteps: 2,
          steps: [
            { step: 1, tool: '', detail: '读文件 waiting.mjs', status: 'done', at: Date.now() - 8000 },
            { step: 2, tool: '', detail: '跑命令 echo hi', status: 'run', at: Date.now() - 2000 },
          ],
        },
        {
          kind: 'test', name: '推送档', task: '英文界面巡检', elapsedMs: 18000,
          doing: ['英文界面巡检'],
          steps: [{ name: '提交档', ok: true, durationMs: 4200 }],
          runUrl: '/raw/catbox/tabs/dev/run.html?tier=push&live=1',
        },
        {
          kind: 'agent', name: 'Code Reviewer', task: '检查边界条件', model: 'gemini-3-pro',
          elapsedMs: 45000, totalSteps: 2,
          steps: [
            { step: 1, tool: 'read_file', detail: 'read_file · waiting.mjs', status: 'done', at: Date.now() - 20000 },
            { step: 2, tool: 'run_command', detail: 'Run unit tests', status: 'run', at: Date.now() - 3000 },
          ],
          latestText: 'Checking edge cases in parser',
        },
        {
          kind: 'job', name: '后台命令', task: 'Benchmark', elapsedMs: 9000,
          file: '/tmp/bench.log', logTail: 'pass 12/12\nall green',
        },
      ],
    };
    await page.route('**/api/chat/waiting/detail*', route => route.fulfill({
      status: 200, contentType: 'application/json', body: JSON.stringify(mockDetail),
    }));

    await page.goto(`http://127.0.0.1:${port}/raw/catbox/tabs/dev/waiting.html?id=catbox&focus=fg`);
    await page.waitForSelector('.w-card.focus', { timeout: 5000 });
    // 等两帧让 focus 的 requestAnimationFrame 跑完，确认首张卡片不会把 .w-top 和刷新按钮顶出视口
    const topPos = await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => {
      const top = document.querySelector('.w-top').getBoundingClientRect();
      const btn = document.querySelector('.w-top .w-btn').getBoundingClientRect();
      r({ scrollY: window.scrollY, topTop: top.top, btnTop: btn.top, scrollable: document.documentElement.scrollHeight > window.innerHeight });
    }))));
    assert.equal(topPos.scrollable, true, '内容高度应超过视口以真正触发滚动回归');
    assert.equal(topPos.scrollY, 0, '聚焦首张卡片时页面保持在顶部');
    assert.ok(topPos.topTop >= 0 && topPos.btnTop >= 0, '.w-top 状态栏与刷新按钮完整留在可视区内');
    const zh = await page.$eval('#root', e => e.textContent);
    assert.match(zh, /共 4 项任务运行中/);
    assert.match(zh, /前台/);
    assert.match(zh, /已执行 2 步/);
    assert.match(zh, /read_file · waiting\.mjs/);
    assert.match(zh, /Run unit tests/);
    assert.match(zh, /pass 12\/12/);
    assert.match(zh, /已完成 1 步/);

    await page.goto(`http://127.0.0.1:${port}/raw/catbox/tabs/dev/waiting.html?id=catbox&lang=en`);
    await page.waitForSelector('.w-card', { timeout: 5000 });
    const en = await page.$eval('#root', e => e.textContent);
    assert.match(en, /4 tasks running/);
    assert.match(en, /Foreground/);
    assert.match(en, /Run echo hi/);
    assert.match(en, /Read waiting\.mjs/);
    assert.doesNotMatch(en, /跑命令|读文件/, '英文界面 waiting.html 工具动词前缀不留中文');
    assert.match(en, /2 steps executed/);
    assert.match(en, /1 step completed/);
    assert.match(en, /Live output/);
    const enUi = await page.evaluate(() => {
      const out = [];
      const w = document.createTreeWalker(document.getElementById('root'), NodeFilter.SHOW_TEXT);
      for (let n; (n = w.nextNode());) {
        if (n.parentElement?.closest('[translate="no"]')) continue;
        out.push(n.nodeValue);
      }
      return out.join(' ');
    });
    assert.doesNotMatch(enUi, /[\u4e00-\u9fff]/, '英文界面详情弹窗 UI 文案不留中文');
  } finally {
    await page.close();
    box.server.closeAllConnections?.(); box.server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('运行概况：前台带上这一轮在做的那句话；测试带平时要多久；brief 只留最后一步、不带命令日志', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'catbox-wait-brief-'));
  try {
    const log = path.join(dir, 'job.log');
    await writeFile(log, 'line one\nline two\n');
    const now = 1_000_000;
    const fg = { phase: 'run', agent: 'claude', runAt: now - 5000, items: [
      { k: 'me', text: '旧的那句' }, { k: 'ai', text: '好' },
      { k: 'me', text: '把新版打包发出去' },
      { k: 'tools', list: ['跑命令 读配置', '跑命令 打包'], n: 2, at: now - 1000 },
    ] };
    const base = { nodes: [{ id: 'c', kind: 'talk' }, { id: 'j', kind: 'job', parent: 'c', name: '后台命令', task: '等打包', at: now - 3000, out: log }], id: 'c', now, fg,
      liveTests: { push: { chat: 'c', at: now - 60000, doing: ['推送档自动测试'] } }, expect: async tier => (tier === 'push' ? 240000 : 0) };
    const full = await waitingDetail(base);
    const f = full.find(x => x.kind === 'fg');
    assert.equal(f.ask, '把新版打包发出去', '这一轮在做的那句话');
    assert.equal(f.steps.length, 2);
    assert.equal(full.find(x => x.kind === 'test').expectMs, 240000, '测试平时要多久');
    assert.match(full.find(x => x.kind === 'job').logTail, /line two/);
    const brief = await waitingDetail({ ...base, brief: true });
    assert.deepEqual(brief.find(x => x.kind === 'fg').steps.map(s => s.detail), ['跑命令 打包'], 'brief 只留最后一步');
    assert.equal(brief.find(x => x.kind === 'job').logTail, undefined, 'brief 不带命令日志');
    const noExpect = await waitingDetail({ ...base, expect: async () => 0 });
    assert.equal('expectMs' in noExpect.find(x => x.kind === 'test'), false, '不知道平时要多久就不写');
  } finally { await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
});

test('foregroundOf 与 session：连续工具步骤维护独立时间戳，老记录缺少 ats 时仅末步带时间', async () => {
  const now = 1_700_000_000_000;
  // 带 ats 的新记录：每步各自保留独立时间戳
  const withAts = foregroundOf({
    phase: 'run',
    agent: 'antigravity',
    runAt: now - 10_000,
    items: [
      { k: 'me', text: '排查问题' },
      { k: 'tools', list: ['读文件 a.mjs', '跑命令 npm test', '改文件 b.mjs'], ats: [now - 9000, now - 5000, now - 1000], n: 3, at: now - 1000 },
    ],
  }, now);
  assert.deepEqual(withAts.steps.map(s => s.at), [now - 9000, now - 5000, now - 1000]);

  // 无 ats 的老记录：只在最后一步显示块时间戳，其余步为 0 不重复伪造
  const legacy = foregroundOf({
    phase: 'run',
    agent: 'antigravity',
    runAt: now - 10_000,
    items: [
      { k: 'me', text: '旧记录' },
      { k: 'tools', list: ['读文件 a.mjs', '跑命令 npm test', '改文件 b.mjs'], n: 3, at: now - 2000 },
    ],
  }, now);
  assert.deepEqual(legacy.steps.map(s => s.at), [0, 0, now - 2000]);

  // session.mjs 合并连续 tool 事件时同步维护 ats 且与 list 同步截断到 30 条
  let emit = null;
  const origNow = Date.now;
  let clock = now;
  Date.now = () => clock;
  try {
    const sess = createSession({
      id: 'demo',
      agent: 'mock',
      drivers: {
        mock: (_o, e) => {
          emit = e;
          return { kind: 'mock', start: async () => {}, send: () => {}, history: async () => [], close: () => {}, interrupt: () => {} };
        },
      },
    });
    await sess.start();
    sess.send('干活');
    emit({ t: 'turn', phase: 'run' });
    for (let i = 1; i <= 32; i++) {
      clock = now + i * 1000;
      emit({ t: 'tool', label: `步骤 ${i}` });
    }
    const snap = sess.snapshot();
    const toolsItem = snap.items.find(x => x.k === 'tools');
    assert.equal(toolsItem.n, 32);
    assert.equal(toolsItem.list.length, 30);
    assert.equal(toolsItem.ats.length, 30);
    assert.equal(toolsItem.ats[0], now + 3000);
    assert.equal(toolsItem.ats[29], now + 32000);
    const fg = foregroundOf(snap, now + 33000);
    assert.equal(fg.steps.length, 30);
    assert.equal(fg.steps[0].at, now + 3000);
    assert.equal(fg.steps[29].at, now + 32000);
    sess.close({ persist: false });
  } finally {
    Date.now = origNow;
  }
});
