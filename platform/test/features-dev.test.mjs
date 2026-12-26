// 开发页数据：覆盖率与 E2E、待办、错误报告、事件总线、待办汇总
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { execFile, execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInventory } from '../core/inventory.mjs';
import { codeStamp, codeStampAsync, createDev, parseTestOutput, recordE2eRun, TEST_TIERS } from '../core/dev.mjs';

const platRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
// 等条件成立（超时只做兜底，等不到就失败并说是在等什么）
const until = async (ok, what, ms = 10000) => { for (const end = Date.now() + ms; !(await ok());) { if (Date.now() > end) assert.fail(`等不到：${what}`); await new Promise(r => setTimeout(r, 15)); } };

test('开发数据：解析 Node 原生覆盖率、按端分类并记录 E2E 结果', async () => {
  const sample = [
    '✔ 树：平台排第一 (5.2ms)',
    '✔ 移动端与安卓外壳契约：返回导航 (1.5ms)',
    '✖ iOS 适配测试 (2.0ms)',
    'ℹ pass 2',
    'ℹ fail 1',
    'ℹ duration_ms 123.4',
    'ℹ start of coverage report',
    'ℹ --------------------------------------------------',
    'ℹ file       | line % | branch % | funcs % | uncovered lines',
    'ℹ --------------------------------------------------',
    'ℹ core       |        |          |         |',
    'ℹ  tree.mjs  |  85.50 |    70.00 |   80.00 | 10-12',
    'ℹ platform   |        |          |         |',
    'ℹ  agent     |        |          |         |',
    'ℹ   host.mjs |  62.25 |    55.00 |   50.00 | 30-40',
    'ℹ all files  |  74.10 |    64.20 |   68.50 |',
    'ℹ end of coverage report',
    '✖ failing tests:',
    '✖ iOS：断线恢复 (72ms)',
  ].join('\n');

  const parsed = parseTestOutput(sample);
  assert.equal(parsed.pass, 2);
  assert.equal(parsed.fail, 1);
  assert.equal(parsed.ok, false);
  assert.equal(parsed.tiers.mac.pass, 1);
  assert.equal(parsed.tiers.android.pass, 1);
  assert.equal(parsed.tiers.ios.fail, 1);
  assert.equal(parsed.cases.filter(c => !c.ok).length, 1);
  assert.equal(parsed.coverage.line, 74.1);
  assert.equal(parsed.coverage.branch, 64.2);
  assert.equal(parsed.coverage.funcs, 68.5);
  assert.equal(parsed.coverage.files.length, 2);
  assert.equal(parsed.coverage.files[0].file, 'platform/agent/host.mjs');
  assert.equal(parsed.coverage.files[1].file, 'core/tree.mjs');

  const top = await mkdtemp(path.join(tmpdir(), 'catbox-e2e-'));
  try {
    const file = path.join(top, 'dev-e2e.json');
    const b1 = await recordE2eRun(file, { platform: 'mac', ok: true, pass: 6, fail: 0, durationMs: 4200, target: 'Electron' });
    const b2 = await recordE2eRun(file, { platform: 'android', ok: true, pass: 5, fail: 0, durationMs: 8100, target: 'Pixel 7 Pro' });
    assert.equal(b1.mac.pass, 6);
    assert.equal(b2.android.target, 'Pixel 7 Pro');
  } finally {
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
test('项目待办队列（core/dev.mjs）：按项目存储、贴图持久化防清理、勾选执行派发到对话与状态流转', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-todo-'));
  const home = path.join(top, 'runtime');
  const projDir = path.join(top, 'demo');
  const upDir = path.join(home, 'uploads', 'demo');
  await mkdir(upDir, { recursive: true });
  await mkdir(projDir, { recursive: true });
  const imgSrc = path.join(upDir, 'shot.png');
  await writeFile(imgSrc, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));

  const sent = [];
  const fakeChat = {
    async ensure(id) { return { ok: true, kind: 'chat', id }; },
    async term(ep, opts) { sent.push({ ep, ...opts }); return { ok: true }; },
  };
  const tree = { nodes: async () => [{ id: 'demo', name: '演示项目', dir: projDir }] };
  let clock = Date.now();
  const dev = createDev({ home, selfDir: platRoot, tree, chat: fakeChat, todoFile: path.join(top, 'self-todos.json'), now: () => clock });
  try {
    const added = await dev.mutateTodo({ id: 'demo', action: 'add', text: '把按钮调大', images: [imgSrc] });
    assert.equal(added.length, 1);
    assert.equal(added[0].status, 'todo');
    assert.equal(added[0].images.length, 1);
    assert.match(added[0].images[0], /^\.catbox\/todo-assets\/.*shot\.png$/, '临时上传贴图应持久化拷贝进 .catbox/todo-assets/');
    // 对话目录外的图（桌面截图）：也拷进来，原图删了待办页照样能看
    const outside = path.join(top, 'desktop', 'screen.png');
    await mkdir(path.dirname(outside), { recursive: true });
    await writeFile(outside, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    const [far] = await dev.mutateTodo({ id: 'demo', action: 'add', text: '照截图改', images: [outside] });
    assert.match(far.images[0], /^\.catbox\/todo-assets\/.*screen\.png$/, '对话目录外的图应拷进 .catbox/todo-assets/');
    await rm(outside);
    assert.ok((await readFile(path.join(projDir, far.images[0]))).length, '原图删了，拷进来的那份还在');
    await dev.mutateTodo({ id: 'demo', action: 'remove', itemId: far.id });

    // 等别人处理（waiting）：可直接添加或从待办切换，不随「执行」派发给 Agent，可切回待办或完成
    const withWaiting = await dev.mutateTodo({ id: 'demo', action: 'add', text: '等对方回复 PR', status: 'waiting' });
    const waitItem = withWaiting.find(x => x.text === '等对方回复 PR');
    assert.equal(waitItem.status, 'waiting');
    assert.ok(waitItem.waitingAt > 0);
    const runWait = await dev.runTodos({ id: 'demo', itemIds: [waitItem.id] });
    assert.equal(runWait.status, 400, '等别人处理的条目不能被直接执行');
    const backTodo = await dev.mutateTodo({ id: 'demo', action: 'status', itemId: waitItem.id, status: 'todo' });
    assert.equal(backTodo.find(x => x.id === waitItem.id).status, 'todo');
    await dev.mutateTodo({ id: 'demo', action: 'remove', itemId: waitItem.id });

    // 待议条目不会跟着「执行」发出去；支持选项解析、点击拍板与行内小讨论
    const triageAdded = await dev.mutateTodo({
      id: 'demo',
      action: 'add',
      kind: 'triage',
      text: '调试开关一直开着（插线就能读 Cookie）。选项：A 只在调试包开；B 加一个设置开关，默认关；C 维持现状（需解锁手机）。推荐 B：默认安全，验收照样能用。',
    });
    const triageIt = triageAdded.find(x => x.kind === 'triage');
    assert.ok(triageIt);

    const was = process.env.CATBOX_PORT; process.env.CATBOX_PORT = '4510';
    const runRes = await dev.runTodos({ id: 'demo', itemIds: [added[0].id, triageIt.id] }).finally(() => { if (was == null) delete process.env.CATBOX_PORT; else process.env.CATBOX_PORT = was; });
    assert.equal(runRes.status, 200);
    assert.equal(runRes.started, 1, '待议条目不跟着执行发出去');
    assert.equal(runRes.todos.find(x => x.id === added[0].id).status, 'doing', '点击执行后应立即进入「正在执行」');
    assert.equal(runRes.todos.find(x => x.id === triageIt.id).status, 'todo', '待议条目保持未执行');
    assert.equal(sent.length, 1);
    assert.equal(sent[0].ep, 'agent/send');
    assert.equal(sent[0].id, 'demo');
    assert.match(sent[0].body.text, /【执行待办/);
    assert.match(sent[0].body.text, /127\.0\.0\.1:4510\/api\/dev\/todos/, '勾完成的地址是这一套自己的端口（试用版、别的端口上起的不勾到正式版去）');
    assert.match(sent[0].body.text, /把按钮调大/);
    assert.match(sent[0].body.text, /配图：/);

    // 点击选项直接拍板：从待议转成可执行，正文保留背景与最终决定
    const pickRes = await dev.replyTriage({ id: 'demo', itemId: triageIt.id, pick: 'B' });
    assert.equal(pickRes.status, 200);
    assert.equal(pickRes.decided, true);
    assert.equal(pickRes.item.kind, undefined, '点选项后从待议转为可执行');
    assert.match(pickRes.item.text, /调试开关一直开着/);
    assert.match(pickRes.item.text, /已定：B 加一个设置开关，默认关/);
    assert.equal(pickRes.item.thread.length, 1);
    // 网慢时页面没跟上，用户又点了几下：已经拍过的不再改，「已定」只记一次
    for (const k of ['B', 'A']) {
      const again = await dev.replyTriage({ id: 'demo', itemId: triageIt.id, pick: k });
      assert.equal(again.status, 200);
      assert.equal(again.already, true);
    }
    const after = (await dev.readScopeTodos('demo')).find(x => x.id === triageIt.id);
    assert.equal(after.text.match(/已定：/g).length, 1, '重复点不重复记已定');
    assert.equal(after.thread.length, 1);
    await dev.mutateTodo({ id: 'demo', action: 'remove', itemId: triageIt.id });

    const done = await dev.mutateTodo({ id: 'demo', action: 'status', itemId: added[0].id, status: 'done' });
    assert.equal(done[0].status, 'done');
    const asset = path.join(projDir, added[0].images[0]);
    assert.ok(await stat(asset).then(() => true, () => false));
    const keep = await dev.mutateTodo({ id: 'demo', action: 'add', text: '留着的', images: [imgSrc] });
    const cleared = await dev.mutateTodo({ id: 'demo', action: 'clearDone' });
    assert.deepEqual(cleared.map(x => x.text), ['留着的']);
    assert.equal(await stat(asset).then(() => true, () => false), false, '清掉的待办，它的图跟着删');
    const kept = path.join(projDir, keep[0].images[0]);
    assert.ok(await stat(kept).then(() => true, () => false), '还在的待办的图不动');
    // 删了能撤销：一天里连图原样放回原处；过了一天再有改动，图才清掉
    await dev.mutateTodo({ id: 'demo', action: 'add', text: '后加的' });
    const afterDel = await dev.mutateTodo({ id: 'demo', action: 'remove', itemId: keep[0].id });
    assert.deepEqual(afterDel.map(x => x.text), ['后加的']);
    assert.ok(await stat(kept).then(() => true, () => false), '刚删的待办，图先留着（还能撤销）');
    const back = await dev.mutateTodo({ id: 'demo', action: 'restore', itemId: keep[0].id });
    assert.deepEqual(back.map(x => x.text), ['后加的', '留着的'], '放回原来的位置');
    assert.deepEqual(back[1].images, keep[0].images, '图一起回来');
    assert.deepEqual((await dev.mutateTodo({ id: 'demo', action: 'restore', itemId: keep[0].id })).map(x => x.text), ['后加的', '留着的'], '再撤销一次不重复');
    await dev.mutateTodo({ id: 'demo', action: 'remove', itemId: keep[0].id });
    clock += 25 * 3600e3;
    await dev.mutateTodo({ id: 'demo', action: 'remove', itemId: afterDel[0].id });
    assert.equal(await stat(kept).then(() => true, () => false), false, '删掉过了一天的待办，它的图跟着删');
    assert.deepEqual((await dev.mutateTodo({ id: 'demo', action: 'restore', itemId: keep[0].id })), [], '过了一天不能再放回');

    // 待办是一棵树：子项目对话往猫窝记的，照样记回子项目自己，猫窝只汇总
    const subList = await dev.mutateTodo({ id: 'catbox', from: 'demo', action: 'add', text: '子项目的事' });
    assert.deepEqual(subList.map(x => x.text), ['子项目的事']);
    const mine = await dev.mutateTodo({ id: 'catbox', from: 'catbox', action: 'add', text: '猫窝自己的事' });
    assert.deepEqual(mine.map(x => x.text), ['猫窝自己的事'], '猫窝自己的列表里没有子项目的事');

    // 上级汇总时，下级的待办带层级名（相对这一层）
    const kidDir = path.join(projDir, 'kid');
    await mkdir(kidDir, { recursive: true });
    const tree2 = { nodes: async () => [{ id: 'demo', name: '演示项目', dir: projDir }, { id: 'demo.kid', name: '孩子', dir: kidDir }] };
    const dev2 = createDev({ home, selfDir: platRoot, tree: tree2, chat: fakeChat, todoFile: path.join(top, 'self-todos.json') });
    await dev2.mutateTodo({ id: 'demo.kid', from: 'demo.kid', action: 'add', text: '孙项目的事' });
    const pathIn = async (scope, text) => (await dev2.readScopeTodos(scope)).find(x => x.text === text)?.ownerPath;
    assert.deepEqual(await pathIn('catbox', '孙项目的事'), ['演示项目', '孩子']);
    assert.deepEqual(await pathIn('catbox', '猫窝自己的事'), []);
    assert.deepEqual(await pathIn('demo', '孙项目的事'), ['孩子']);
    assert.deepEqual(await pathIn('demo', '子项目的事'), []);
  } finally {
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
test('客户端错误报告（core/dev.mjs）：按项目写入统一日志并可在开发日志接口读取', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-ui-log-'));
  const home = path.join(top, 'runtime');
  const emitted = [];
  const dev = createDev({ home, selfDir: platRoot, tree: { nodes: async () => [] }, events: { emit: (...args) => emitted.push(args), addWatcher: () => {} } });
  try {
    let response;
    const handled = await dev.handle({
      req: { method: 'POST' },
      res: {},
      url: new URL('http://127.0.0.1/api/dev/logs/report'),
      body: async () => ({ id: 'demo', source: '页面脚本', message: 'TypeError: bad state', detail: 'at view.js:2' }),
      send: (status, value) => { response = { status, value }; },
    });
    assert.equal(handled, true);
    assert.equal(response.status, 200);
    assert.deepEqual(response.value, { ok: true });
    assert.deepEqual(emitted, [['logs', { id: 'demo' }]]);
    await dev.handle({
      req: { method: 'POST' }, res: {},
      url: new URL('http://127.0.0.1/api/dev/logs/report'),
      body: async () => ({ id: 'demo', level: 'settings', source: '自媒体账号', message: '抖音登录失效了', detail: '刷新数据时跳到了登录页' }),
      send: (status, value) => { response = { status, value }; },
    });
    assert.deepEqual(emitted[1], ['logs', { id: 'demo' }]);
    await dev.handle({
      req: { method: 'GET' }, res: {},
      url: new URL('http://127.0.0.1/api/dev/logs?id=demo&level=settings'),
      send: (status, value) => { response = { status, value }; },
    });
    assert.equal(response.status, 200);
    assert.equal(response.value.items.length, 1);
    assert.equal(response.value.counts.error, 1);
    assert.equal(response.value.counts.settings, 1);
    assert.match(response.value.items[0].message, /抖音登录失效了/);
    assert.match(response.value.items[0].detail, /刷新数据时跳到了登录页/);
    assert.equal((await readFile(path.join(home, 'logs', 'demo.ui.log'), 'utf8')).includes('demo'), true);
  } finally {
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
test('开发日志：「2026/01/02 - 03:04:05」这种斜杠写法的时间也认得出', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-logs-'));
  const prevHome = process.env.CATBOX_HOME, prevAppData = process.env.CATBOX_APP_DATA;
  process.env.CATBOX_HOME = path.join(top, 'runtime');
  process.env.CATBOX_APP_DATA = path.join(top, 'app');
  try {
    await mkdir(process.env.CATBOX_APP_DATA, { recursive: true });
    await writeFile(path.join(process.env.CATBOX_APP_DATA, 'app.log'), '[GIN] 2026/01/02 - 03:04:05 ERROR 示例服务出错\n');
    const dev = createDev({ home: path.join(top, 'runtime'), selfDir: platRoot, tree: { nodes: async () => [] } });
    let response;
    await dev.handle({ req: { method: 'GET' }, res: {}, url: new URL('http://127.0.0.1/api/dev/logs?id=catbox'), send: (status, value) => { response = value; } });
    const hit = response.items.find(i => /示例服务出错/.test(i.message));
    assert.ok(hit, '列出来了');
    assert.equal(hit.at, new Date(2026, 0, 2, 3, 4, 5).getTime());
  } finally {
    if (prevHome === undefined) delete process.env.CATBOX_HOME; else process.env.CATBOX_HOME = prevHome;
    if (prevAppData === undefined) delete process.env.CATBOX_APP_DATA; else process.env.CATBOX_APP_DATA = prevAppData;
    await rm(top, { recursive: true, force: true });
  }
});

test('开发日志：对话编号拼不出 ../ 去读外壳数据目录以外的 app.log；外壳日志按系统找目录', async () => {
  const { shellDataDir } = await import('../lib/os.mjs');
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-logs-'));
  const was = process.env.HOME, prevHome = process.env.CATBOX_HOME, prevAppData = process.env.CATBOX_APP_DATA;
  process.env.HOME = top;
  delete process.env.CATBOX_HOME;
  delete process.env.CATBOX_APP_DATA;
  try {
    const evil = path.join(shellDataDir({ home: top }), 'chats', '../../../outside', 'app.log');
    await mkdir(path.dirname(evil), { recursive: true });
    await writeFile(evil, '2026-01-01T00:00:00Z ERROR 外面的秘密\n');
    const own = path.join(shellDataDir({ home: top }), 'app.log');
    await mkdir(path.dirname(own), { recursive: true });
    await writeFile(own, '2026-01-01T00:00:00Z ERROR 外壳自己的错\n');
    const dev = createDev({ home: path.join(top, 'runtime'), selfDir: platRoot, tree: { nodes: async () => [] } });
    let response;
    const get = async id => { await dev.handle({ req: { method: 'GET' }, res: {}, url: new URL(`http://127.0.0.1/api/dev/logs?id=${encodeURIComponent(id)}`), send: (status, value) => { response = { status, value }; } }); return response.value.items.map(i => i.message).join('\n'); };
    assert.doesNotMatch(await get('../../../outside'), /外面的秘密/);
    assert.match(await get('catbox'), /外壳自己的错/, '外壳日志从这个系统的外壳数据目录读');
    // 中文名的对话（编号是中文）：它自己的外壳日志照样列出来
    const zh = path.join(shellDataDir({ home: top }), 'chats', '生活.旅行', 'app.log');
    await mkdir(path.dirname(zh), { recursive: true });
    await writeFile(zh, '2026-01-01T00:00:00Z ERROR 旅行页的外壳程序出错\n');
    assert.match(await get('生活.旅行'), /旅行页的外壳程序出错/);
    assert.doesNotMatch(await get('生活..'), /外壳自己的错|旅行页/);
    // 隔离实例（自定义 CATBOX_HOME 且非本仓库默认 runtime）不串读宿主机外壳日志；显式传 CATBOX_APP_DATA 时读对应目录
    process.env.CATBOX_HOME = path.join(top, 'runtime');
    delete process.env.CATBOX_APP_DATA;
    assert.doesNotMatch(await get('catbox'), /外壳自己的错/, '隔离 CATBOX_HOME 不串读宿主机外壳日志');
    const customApp = path.join(top, 'custom-app');
    await mkdir(customApp, { recursive: true });
    await writeFile(path.join(customApp, 'app.log'), '2026-01-01T00:00:00Z ERROR 隔离外壳日志\n');
    process.env.CATBOX_APP_DATA = customApp;
    assert.match(await get('catbox'), /隔离外壳日志/, '显式 CATBOX_APP_DATA 时读取对应外壳日志');
  } finally {
    if (was === undefined) delete process.env.HOME; else process.env.HOME = was;
    if (prevHome === undefined) delete process.env.CATBOX_HOME; else process.env.CATBOX_HOME = prevHome;
    if (prevAppData === undefined) delete process.env.CATBOX_APP_DATA; else process.env.CATBOX_APP_DATA = prevAppData;
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
test('数据热更新事件总线（core/events.mjs）：按需启停监听、SSE 推送与多端局部刷新', async () => {
  const { createEvents } = await import('../core/events.mjs');
  const events = createEvents();
  let started = 0, stopped = 0;
  events.addWatcher(() => { started++; }, () => { stopped++; });
  assert.equal(started, 0, '无前端连接时不应启动监听');

  const chunks = [];
  let closeCb = null;
  const fakeReq = { method: 'GET', on: (ev, fn) => { if (ev === 'close') closeCb = fn; } };
  const fakeRes = { writeHead: () => {}, write: s => chunks.push(s) };

  assert.equal(events.handle({ req: fakeReq, res: fakeRes, url: new URL('http://127.0.0.1/api/events') }), true);
  assert.equal(started, 1, '首个连接接入时应启动监听');
  assert.equal(events.clientCount(), 1);
  assert.equal(chunks[0], ': ok\n\n');

  events.emit('todos', { id: 'catbox' });
  assert.match(chunks[1], /^event: todos\ndata: .*"id":"catbox"/);

  closeCb();
  assert.equal(events.clientCount(), 0);
  assert.equal(stopped, 1, '无连接后应自动关闭监听');

  // 确认前端无定时轮询残留，且内嵌子框经 BroadcastChannel 复用外壳唯一 SSE 连接（防占满 6 条同源连接上限）
  const shellJs = await readFile(path.join(platRoot, 'web/shell.js'), 'utf8');
  const devJs = await readFile(path.join(platRoot, 'tabs/dev/dev.js'), 'utf8');
  const skillsJs = await readFile(path.join(platRoot, 'tabs/context/context.js'), 'utf8');
  assert.doesNotMatch(devJs, /schedulePoll/, '开发页不应再使用轮询函数');
  assert.match(shellJs, /new BroadcastChannel\('catbox-events'\)/, '外壳应经 BroadcastChannel 转发 SSE 事件');
  assert.match(devJs, /new BroadcastChannel\('catbox-events'\)/, '开发页内嵌时应复用 BroadcastChannel');
  assert.match(skillsJs, /new BroadcastChannel\('catbox-events'\)/, '技能页内嵌时应复用 BroadcastChannel');
  assert.match(devJs, /new EventSource\('\/api\/events'\)/);
});
test('平台待办汇总全树子项目与存储页 SSE 去轮询', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-alltodos-'));
  const home = path.join(top, 'runtime');
  const projA = path.join(top, 'proj-a');
  await mkdir(home, { recursive: true });
  await mkdir(projA, { recursive: true });
  const tree = { nodes: async () => [{ id: 'catbox', name: '猫窝', dir: platRoot }, { id: 'projA', name: '子项目A', dir: projA }] };
  const dev = createDev({ home, selfDir: platRoot, tree, todoFile: path.join(top, 'self-todos.json') });
  try {
    await dev.mutateTodo({ id: 'catbox', action: 'add', text: '平台任务' });
    const subAdded = await dev.mutateTodo({ id: 'projA', action: 'add', text: '子项目任务' });
    const st = await dev.status();
    assert.equal(st.todos.length, 2, '平台待办应同时汇总平台与子项目待办');
    assert.ok(st.todos.some(x => x.owner === 'catbox' && x.ownerName === '猫窝' && x.text === '平台任务'));
    assert.ok(st.todos.some(x => x.owner === 'projA' && x.ownerName === '子项目A' && x.text === '子项目任务'));

    await dev.mutateTodo({ id: 'projA', action: 'status', itemId: subAdded[0].id, status: 'done' });
    const afterClear = await dev.mutateTodo({ id: 'catbox', action: 'clearDone', all: true });
    assert.equal(afterClear.length, 1, '平台清除已完成应同时清理子项目已完成条目');
    assert.equal(afterClear[0].owner, 'catbox');

    const invJs = await readFile(path.join(platRoot, 'tabs/inventory/inventory.js'), 'utf8');
    assert.match(invJs, /new EventSource\('\/api\/events'\)/, '存储页应改用 SSE 事件热更新');
    assert.doesNotMatch(invJs, /setTimeout\(load,\s*2000\)/, '存储页不应保留 2 秒轮询');
  } finally {
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('测试四类：测完记下代码指纹，跟现在的一样才算「测的就是它」；没提交的改动也算进去', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-stamp-'));
  const git = (...a) => execFileSync('git', ['-C', top, ...a], { stdio: 'ignore' });
  try {
    const dir = path.join(top, 'platform');
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, 'a.mjs'), 'export {}\n');
    await writeFile(path.join(top, 'other.txt'), '1');
    git('init', '-q'); git('add', '-A'); git('-c', 'user.email=a@b', '-c', 'user.name=a', 'commit', '-qm', 'x');
    const s1 = codeStamp(dir);
    assert.match(s1, /^[0-9a-f]{12}$/);
    await writeFile(path.join(top, 'other.txt'), '2');
    assert.equal(codeStamp(dir), s1, '目录外面的改动不算');
    await writeFile(path.join(dir, 'a.mjs'), 'export const x = 1\n');
    const s2 = codeStamp(dir);
    assert.notEqual(s2, s1, '没提交的改动也算');
    git('add', '-A'); git('-c', 'user.email=a@b', '-c', 'user.name=a', 'commit', '-qm', 'y');
    assert.equal(codeStamp(dir), s2, '提交了内容没变，指纹不变');
    assert.equal(codeStamp(path.join(top, 'nope')), '', '不在 Git 里给空');
    // 主服务里用不卡事件循环的那份：算出来一样
    assert.equal(await codeStampAsync(dir), codeStamp(dir));
    assert.equal(await codeStampAsync(path.join(top, 'nope')), '');
    assert.deepEqual(TEST_TIERS.map(t => [t.id, t.name]), [['commit', '提交'], ['push', '推送'], ['review', '优化'], ['tester', '模拟'], ['export', '导出']], '四类加导出：两类自动脚本、两类用户叫起的 Agent 活，导出只在点了名的对话里');
    assert.deepEqual(TEST_TIERS.filter(t => t.manual).map(t => t.id), ['review', 'tester']);
  } finally { await rm(top, { recursive: true, force: true }); }
});

test('测试四类：每档带最近 30 次的时间、耗时和结果，不带每条用例明细，失败的用例名去重', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-tiers-'));
  const home = path.join(top, 'runtime');
  await mkdir(home, { recursive: true });
  const dev = createDev({ home, selfDir: platRoot, tree: { nodes: async () => [{ id: 'catbox', name: '猫窝', dir: platRoot }] }, todoFile: path.join(top, 'todos.json') });
  try {
    const runs = Array.from({ length: 35 }, (_, i) => ({ at: 1e12 - i * 1000, durationMs: 40000 + i, ok: i !== 1, pass: 290, fail: i === 1 ? 2 : 0, cases: [{ name: '甲', ok: i !== 1 }, { name: '甲', ok: i !== 1 }, { name: '乙', ok: true }] }));
    await writeFile(path.join(home, 'dev-tests.json'), JSON.stringify({ runs }));
    await writeFile(path.join(home, 'push-tests.json'), JSON.stringify({ runs: [{ at: 5, durationMs: 9, ok: false, pass: 1, fail: 1, failed: ['导出体检', '导出体检'] }] }));
    const stamp = codeStamp(platRoot);
    await writeFile(path.join(home, 'release-tests.json'), JSON.stringify({ runs: [{ at: 9, durationMs: 1, ok: true, pass: 1, fail: 0, stamp, partial: true }, { at: 8, durationMs: 1, ok: true, pass: 9, fail: 0, stamp: 'old' }] }));
    const tiers = (await dev.status()).tests.tiers;
    assert.deepEqual(tiers.map(t => t.id), ['commit', 'push', 'review', 'tester']);
    assert.equal(tiers[0].runs.length, 30, '最多 30 次');
    assert.equal(tiers[0].runs[0].durationMs, 40000);
    assert.equal(tiers[0].runs[0].cases, undefined, '不带用例明细');
    assert.deepEqual(tiers[0].runs[1].failed, ['甲'], '提交前那档从用例里找没过的，去重');
    assert.deepEqual(tiers[1].runs[0].failed, ['导出体检']);
    assert.deepEqual(tiers[2].runs, [], '审核还没跑过');
    assert.equal(tiers[3].runs[0].partial, true);
    assert.equal(tiers[3].current, false, '只跑了一部分的不算测过这份代码，看最近一次跑全的');
  } finally { await rm(top, { recursive: true, force: true }); }
});

test('导出那档只在 chat.json 的 tests 点了名的对话里显示，猫窝的测试框不列；测些什么列出各项检查', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-tiers-export-'));
  const home = path.join(top, 'runtime'), chatDir = path.join(top, 'pub'), plainDir = path.join(top, 'plain');
  for (const d of [home, path.join(chatDir, '.catbox'), path.join(plainDir, '.catbox')]) await mkdir(d, { recursive: true });
  await writeFile(path.join(chatDir, '.catbox', 'chat.json'), JSON.stringify({ id: 'pub', tests: ['export', 'commit'] }));
  await writeFile(path.join(plainDir, '.catbox', 'chat.json'), JSON.stringify({ id: 'plain' }));
  // 记录里带着指纹（真记录都有）：比的是整个仓库的
  // 导出的仓库没有自己的 Git，拿不到指纹（空的就不算测过这份）
  const stamp = codeStamp(path.dirname(platRoot));
  await writeFile(path.join(home, 'export-tests.json'), JSON.stringify({ runs: [{ at: 7, durationMs: 3, ok: true, pass: 7, fail: 0, stamp, steps: [{ name: '密钥扫描', ok: true }] }] }));
  const nodes = [{ id: 'catbox', name: '猫窝', dir: platRoot }, { id: 'catbox.pub', name: '上线', dir: chatDir }, { id: 'catbox.plain', name: '别的', dir: plainDir }];
  const dev = createDev({ home, selfDir: platRoot, tree: { nodes: async () => nodes }, todoFile: path.join(top, 'todos.json') });
  try {
    assert.deepEqual((await dev.status()).tests.tiers.map(t => t.id), ['commit', 'push', 'review', 'tester'], '猫窝不列导出');
    const pub = await dev.projectStatus('catbox.pub');
    assert.deepEqual(pub.tests.tiers.map(t => t.id), ['export'], '只接点了名、只在对话里显示的那档');
    assert.equal(pub.tests.tiers[0].runs[0].pass, 7);
    assert.equal(pub.tests.tiers[0].current, !!stamp, '测的就是整个仓库现在这份');
    assert.equal(pub.tests.tiers[0].commitsSincePush, null, '没有推送记录时为 null');
    assert.equal((await dev.projectStatus('catbox.plain')).tests.tiers, undefined);
    const plan = await dev.tierPlan('export', 'catbox.pub');
    assert.equal(plan.commitsSincePush, null);
    for (const w of ['不该带的文件', '私人词', '密钥扫描', '逐文件审查', '上线仓库历史']) assert.ok(plan.sections[0].items.some(i => i.name === w), w);
    assert.equal((await dev.tierRun('export', 7, 'catbox.pub')).steps[0].name, '密钥扫描');
    // 独立临时仓库验证：写好 release/state.json 的 published.commit 后准确统计距上次推送新增提交数
    const gitTop = path.join(top, 'repo'), gitSelf = path.join(gitTop, 'platform');
    await mkdir(gitSelf, { recursive: true });
    await mkdir(path.join(home, 'release'), { recursive: true });
    const g = (...a) => execFileSync('git', ['-C', gitTop, '-c', 'commit.gpgsign=false', ...a], {
      encoding: 'utf8',
      env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' },
      windowsHide: true,
    }).trim();
    g('init', '-q', '-b', 'main');
    for (const n of ['1', '2', '3']) { await writeFile(path.join(gitSelf, 'f.txt'), n); g('add', '-A'); g('commit', '-qm', `c${n}`); }
    const pushed = g('rev-parse', 'HEAD~2');
    await writeFile(path.join(home, 'release', 'state.json'), JSON.stringify({ published: { at: 6, commit: pushed, repos: [] } }));
    const dev2 = createDev({ home, selfDir: gitSelf, tree: { nodes: async () => nodes }, todoFile: path.join(top, 'todos.json') });
    assert.equal((await dev2.projectStatus('catbox.pub')).tests.tiers[0].commitsSincePush, 2, '距上次推送新增 2 条提交');
    assert.equal((await dev2.tierPlan('export', 'catbox.pub')).commitsSincePush, 2, '测些什么弹窗也带距上次推送新增提交数');
  } finally { await rm(top, { recursive: true, force: true }); }
});

test('测试记录记在哪：工作树归主目录，导出的克隆、别处装的不记进这台的主目录', async () => {
  const { testHome } = await import('../core/dev.mjs');
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-testhome-'));
  const saved = process.env.CATBOX_HOME;
  delete process.env.CATBOX_HOME;
  try {
    const main = path.join(top, 'CatBox');
    await mkdir(path.join(main, 'runtime'), { recursive: true });
    await mkdir(path.join(main, '.worktrees', 'x', 'platform'), { recursive: true });
    await mkdir(path.join(main, 'runtime', 'oss', 'catbox', 'platform'), { recursive: true });
    assert.equal(testHome(path.join(main, 'platform')), path.join(main, 'runtime'));
    assert.equal(testHome(path.join(main, '.worktrees', 'x', 'platform')), path.join(main, 'runtime'), '工作树归主目录');
    assert.notEqual(testHome(path.join(main, 'runtime', 'oss', 'catbox', 'platform')), path.join(main, 'runtime'), '导出的克隆不记进主目录');
    process.env.CATBOX_HOME = path.join(top, 'h');
    assert.equal(testHome(path.join(main, 'platform')), path.join(top, 'h'));
  } finally {
    if (saved === undefined) delete process.env.CATBOX_HOME; else process.env.CATBOX_HOME = saved;
    await rm(top, { recursive: true, force: true });
  }
});

test('待办：同时记十几条（Agent 一口气记好几条、用户边记边勾）一条不丢', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-todorace-'));
  const proj = path.join(top, 'p');
  await mkdir(proj, { recursive: true });
  const dev = createDev({ home: path.join(top, 'runtime'), selfDir: platRoot, tree: { nodes: async () => [{ id: 'p', name: '甲', dir: proj }] }, todoFile: path.join(top, 'self.json') });
  try {
    const first = await dev.mutateTodo({ id: 'p', action: 'add', text: '先有的' });
    await Promise.all([
      ...Array.from({ length: 12 }, (_, i) => dev.mutateTodo({ id: 'p', action: 'add', text: `第${i}条` })),
      dev.mutateTodo({ id: 'p', action: 'status', itemId: first[0].id, status: 'done' }),
    ]);
    const all = JSON.parse(await readFile(path.join(proj, '.catbox', 'todos.json'), 'utf8')).items;
    assert.equal(all.length, 13, '一条不丢');
    assert.equal(all.find(x => x.text === '先有的').status, 'done', '同时勾的也记上');
  } finally {
    await rm(top, { recursive: true, force: true });
  }
});

test('数据库查询只给读：VACUUM INTO、ATTACH、改数据的语句一律不跑，查询照常', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-dbro-'));
  const proj = path.join(top, 'p');
  await mkdir(proj, { recursive: true });
  const d = new DatabaseSync(path.join(proj, 'notes.sqlite3')); d.exec("create table t(a); insert into t values ('甲')"); d.close();
  const dev = createDev({ home: path.join(top, 'runtime'), selfDir: platRoot, tree: { nodes: async () => [{ id: 'p', name: '甲', dir: proj }] }, todoFile: path.join(top, 'self.json') });
  try {
    const ok = await dev.queryDatabase({ id: 'p', sql: '-- 看看\nSELECT a FROM t' });
    assert.deepEqual(ok.rows, [['甲']]);
    assert.ok((await dev.queryDatabase({ id: 'p', sql: 'WITH x AS (SELECT 1 AS n) SELECT n FROM x' })).rows);
    assert.ok((await dev.queryDatabase({ id: 'p', sql: 'PRAGMA table_info(t)' })).rows);
    // 两列同名（两张表连起来查各取 id）：各是各的值，不都成后一个
    assert.deepEqual((await dev.queryDatabase({ id: 'p', sql: "SELECT 1 AS id, 2 AS id, x'00ff' AS b" })).rows, [[1, 2, '<2 字节>']]);
    // 19 位的大整数（平台视频编号、纳秒时间）：照原样出来，不让整个查询报错；小的还是数字
    assert.deepEqual((await dev.queryDatabase({ id: 'p', sql: 'SELECT 7312345678901234567 AS vid, 42 AS n, -9007199254740993 AS neg, 1.5 AS f' })).rows, [['7312345678901234567', 42, '-9007199254740993', 1.5]]);
    const out = path.join(top, 'written.bin');
    for (const sql of [`VACUUM INTO '${out}'`, `/* x */ vacuum into '${out}'`, `ATTACH DATABASE '${out}' AS x`, "DELETE FROM t", 'PRAGMA user_version = 3', 'PRAGMA writable_schema(1)', 'PRAGMA wal_checkpoint(TRUNCATE)', 'PRAGMA user_version(99)', 'WITH x AS (SELECT 1) DELETE FROM t', 'SELECT 1; DROP TABLE t']) {
      const r = await dev.queryDatabase({ id: 'p', sql });
      assert.equal(r.status, 400, `不跑：${sql}`);
    }
    assert.deepEqual((await dev.queryDatabase({ id: 'p', sql: "SELECT 'DELETE' AS word" })).rows, [['DELETE']], '字符串字面量里的关键词不误杀');
    assert.equal(await stat(out).then(() => true, () => false), false, '没写出文件');
  } finally { await rm(top, { recursive: true, force: true }); }
});

test('页面陷进出错循环一直报同一条错：一分钟只记一次、只发一次事件，日志不无限涨；过了一分钟再记', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-ui-flood-'));
  const home = path.join(top, 'runtime');
  const emitted = [];
  let clock = 1_000_000;
  const dev = createDev({ home, selfDir: platRoot, now: () => clock, tree: { nodes: async () => [] }, events: { emit: (...a) => emitted.push(a), addWatcher: () => {} } });
  const report = message => dev.handle({ req: { method: 'POST' }, res: {}, url: new URL('http://127.0.0.1/api/dev/logs/report'), body: async () => ({ id: 'demo', source: '页面脚本', message, detail: 'x'.repeat(2000) }), send: () => {} });
  try {
    for (let i = 0; i < 500; i++) await report('ResizeObserver loop');
    await report('另一条错');
    assert.equal(emitted.length, 2);
    const size = (await stat(path.join(home, 'logs', 'demo.ui.log'))).size;
    assert.ok(size < 10_000, `日志 ${size} 字节`);
    clock += 61e3;
    await report('ResizeObserver loop');
    assert.equal(emitted.length, 3);
  } finally { await rm(top, { recursive: true, force: true }); }
});

test('试用版、测试另起的一套不推送：跟正在用的那份共用仓库，点了也不把真仓库推出去', async () => {
  const dev = createDev({ home: await mkdtemp(path.join(tmpdir(), 'catbox-nopush-')), selfDir: platRoot, tree: { nodes: async () => [] } });
  const was = process.env.CATBOX_STAGING; process.env.CATBOX_STAGING = '1';
  try {
    let got = null;
    await dev.handle({ req: { method: 'POST' }, url: new URL('http://x/api/dev/push'), send: (status, j) => { got = { status, ...j }; }, body: async () => ({}) });
    assert.equal(got?.status, 403);
    assert.equal(got.ok, false);
  } finally { if (was == null) delete process.env.CATBOX_STAGING; else process.env.CATBOX_STAGING = was; }
});

test('推送按钮把指定对话与固定 Git 命令交给平台任务，配对设备也能触发', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-push-'));
  const calls = [];
  const jobs = {
    state: () => ({ running: true }),
    start: async (key, spec) => { calls.push({ key, spec }); return { ok: true, running: true, chat: spec.chatId }; },
  };
  const dev = createDev({ home: top, selfDir: platRoot, tree: { nodes: async () => [] }, buttonJobs: jobs });
  const call = async method => {
    let got;
    await dev.handle({ req: { method }, url: new URL('http://x/api/dev/push'), remote: true, send: (status, j) => { got = { status, ...j }; }, body: async () => ({ id: 'catbox', command: 'custom' }) });
    return got;
  };
  try {
    assert.deepEqual(await call('POST'), { status: 202, ok: true, running: true, chat: 'catbox' });
    assert.equal(calls[0].key, 'push');
    assert.deepEqual(calls[0].spec.command, ['git', 'push']);
    assert.equal((await call('GET')).running, true);
  } finally { await rm(top, { recursive: true, force: true }); }
});

test('试用版、测试另起的一套不清缓存：缓存是这台电脑共用的，点「删」也不挪进废纸篓', async () => {
  const home = await mkdtemp(path.join(tmpdir(), 'catbox-invtrash-'));
  const inv = createInventory({ home, tree: { nodes: async () => [] }, toolsDir: path.join(home, 'tools'), trash: path.join(home, 'Trash'), every: 0 });
  const was = process.env.CATBOX_STAGING; process.env.CATBOX_STAGING = '1';
  try {
    let got = null;
    await inv.handle({ req: { method: 'POST' }, url: new URL('http://x/api/inventory/trash'), send: (status, j) => { got = { status, ...j }; }, body: async () => ({ path: path.join(home, 'cache') }) });
    assert.equal(got?.status, 403);
  } finally { if (was == null) delete process.env.CATBOX_STAGING; else process.env.CATBOX_STAGING = was; await rm(home, { recursive: true, force: true }); }
});

test('待办文件写坏了：再记、再勾都停下说清楚，不拿新的一条盖掉原来全部的待办，也不把它们的图当没人用删掉', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-todobad-'));
  const proj = path.join(top, 'demo');
  await mkdir(path.join(proj, '.catbox', 'todo-assets'), { recursive: true });
  const file = path.join(proj, '.catbox', 'todos.json'), img = path.join(proj, '.catbox', 'todo-assets', 'a.png');
  const bad = '{"items":[{"id":"t_1","text":"原来的事","status":"todo","images":[".catbox/todo-assets/a.png"]},]}';
  await writeFile(file, bad); await writeFile(img, 'x');
  const dev = createDev({ home: path.join(top, 'runtime'), selfDir: platRoot, tree: { nodes: async () => [{ id: 'demo', name: '甲', dir: proj }] }, todoFile: path.join(top, 'self.json') });
  try {
    await assert.rejects(dev.mutateTodo({ id: 'demo', action: 'add', text: '新的事' }), /待办文件坏了/);
    await assert.rejects(dev.mutateTodo({ id: 'demo', action: 'remove', itemId: 't_1' }), /待办文件坏了/);
    assert.equal(await readFile(file, 'utf8'), bad, '坏文件原样留着');
    assert.ok(await stat(img).then(() => true, () => false), '图还在');
    // 修好了照常；没有文件的照常从空的开始
    await writeFile(file, bad.replace('},]', '}]'));
    assert.deepEqual((await dev.mutateTodo({ id: 'demo', action: 'add', text: '新的事' })).map(x => x.text), ['新的事', '原来的事']);
  } finally { await rm(top, { recursive: true, force: true }); }
});
test('手写的待办（别的 Agent 应用里直接改文件）：顶层写成数组、漏了 id 的都照常列出，能勾、能删', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-todohand-'));
  const proj = path.join(top, 'demo');
  await mkdir(path.join(proj, '.catbox'), { recursive: true });
  const file = path.join(proj, '.catbox', 'todos.json');
  await writeFile(file, JSON.stringify([{ text: '买牛奶' }, { text: '买牛奶' }, { id: 'x1', text: '有编号的', status: 'done' }]));
  const dev = createDev({ home: path.join(top, 'runtime'), selfDir: platRoot, tree: { nodes: async () => [{ id: 'demo', name: '甲', dir: proj }] }, todoFile: path.join(top, 'self.json') });
  try {
    const items = await dev.readScopeTodos('demo');
    assert.deepEqual(items.map(x => x.text), ['买牛奶', '买牛奶', '有编号的']);
    assert.equal(new Set(items.map(x => x.id)).size, 3, '编号各不相同');
    assert.deepEqual((await dev.readScopeTodos('demo')).map(x => x.id), items.map(x => x.id), '每次读出来编号一样');
    const after = await dev.mutateTodo({ id: 'demo', action: 'status', itemId: items[1].id, status: 'done' });
    assert.deepEqual(after.map(x => x.status), ['todo', 'done', 'done']);
    assert.ok(Array.isArray(JSON.parse(await readFile(file, 'utf8')).items), '写回成平台的格式');
  } finally { await rm(top, { recursive: true, force: true }); }
});

test('配对设备（手机、平板）加待办跟本机一样能带图，拷进对话', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-todoimg-'));
  const home = path.join(top, 'runtime'), proj = path.join(top, 'proj'), outside = path.join(top, 'elsewhere.png');
  await mkdir(home, { recursive: true });
  await mkdir(proj, { recursive: true });
  await writeFile(outside, 'png');
  const tree = { nodes: async () => [{ id: 'catbox', name: '猫窝', dir: platRoot }, { id: 'proj', name: '项目', dir: proj }] };
  const dev = createDev({ home, selfDir: platRoot, tree, todoFile: path.join(top, 'self-todos.json') });
  const post = async (payload, remote) => {
    let out;
    await dev.handle({ req: { method: 'POST' }, res: null, url: new URL('http://x/api/dev/todos'), send: (c, j) => { out = j; }, body: async () => payload, remote });
    return out;
  };
  try {
    const far = await post({ id: 'proj', action: 'add', text: '手机上记的', images: [outside] }, true);
    assert.equal(far.todos[0].images.length, 1, '配对设备带来的图照收');
    const near = await post({ id: 'proj', action: 'add', text: '本机记的', images: [outside] }, false);
    assert.equal(near.todos[0].images.length, 1, '本机（Agent）带的图照旧拷进来');
  } finally {
    await rm(top, { recursive: true, force: true });
  }
});
test('待办图片接口跟 /raw 一样：对话 .local 里的、软链指到外面的不给看，正常的照给', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-todoimg2-'));
  const home = path.join(top, 'runtime'), proj = path.join(top, 'proj'), outside = path.join(top, 'outside.png');
  await mkdir(path.join(proj, '.local'), { recursive: true });
  await mkdir(path.join(proj, 'pics'), { recursive: true });
  await mkdir(home, { recursive: true });
  await writeFile(path.join(proj, '.local', 'key.png'), 'PRIVATE');
  await writeFile(path.join(proj, 'pics', 'ok.png'), 'FINE');
  await writeFile(outside, 'OUTSIDE');
  const { symlink } = await import('node:fs/promises');
  await symlink(outside, path.join(proj, 'pics', 'link.png'));
  const tree = { nodes: async () => [{ id: 'catbox', name: '猫窝', dir: platRoot }, { id: 'proj', name: '项目', dir: proj }] };
  const dev = createDev({ home, selfDir: platRoot, tree, todoFile: path.join(top, 'self-todos.json') });
  const get = async p => {
    let code = 0, body = '';
    const res = { writeHead: c => { code = c; }, end: b => { body = String(b); } };
    await dev.handle({ req: { method: 'GET' }, res, url: new URL(`http://x/api/dev/todo-img?id=proj&p=${encodeURIComponent(p)}`), send: c => { code = c; }, body: async () => ({}) });
    return { code, body };
  };
  try {
    assert.deepEqual(await get('pics/ok.png'), { code: 200, body: 'FINE' });
    assert.equal((await get('.local/key.png')).code, 404, '.local 里的不给');
    assert.equal((await get('pics/link.png')).code, 404, '软链指到外面的不给');
    assert.equal((await get(outside)).code, 404, '对话外面的不给');
  } finally {
    await rm(top, { recursive: true, force: true });
  }
});

test('待议解析与行内小讨论（tabs/dev/triage.js + core/dev.mjs）：拆出选项与推荐、输入选项直转、追问留待议、拍板转可执行', async () => {
  const { parseTriage, matchDirectPick } = await import('../tabs/dev/triage.js');
  const p1 = parseTriage({
    text: '签名口令写死在脚本里。选项：A 挪进环境变量（旧手机可覆盖装，因为证书不变）；B 不改（只靠仓库不公开）。推荐 A：改动小更安全。',
  });
  assert.equal(p1.body, '签名口令写死在脚本里。');
  assert.equal(p1.options.length, 2);
  assert.equal(p1.options[0].key, 'A');
  assert.equal(p1.options[0].rec, true);
  assert.equal(p1.options[0].reason, '改动小更安全');
  assert.equal(p1.options[1].key, 'B');
  assert.ok(!p1.options[1].rec);
  assert.equal(matchDirectPick('选 A', p1.options)?.key, 'A');
  assert.equal(matchDirectPick('B', p1.options)?.key, 'B');
  assert.equal(matchDirectPick('A 会影响老手机吗？', p1.options), null);

  const top = await mkdtemp(path.join(tmpdir(), 'catbox-triage-reply-'));
  const home = path.join(top, 'runtime'), proj = path.join(top, 'proj');
  await mkdir(home, { recursive: true });
  await mkdir(proj, { recursive: true });
  const calls = [];
  const dev = createDev({
    home,
    selfDir: platRoot,
    tree: { nodes: async () => [{ id: 'proj', name: '项目', dir: proj }] },
    todoFile: path.join(top, 'self-todos.json'),
    triageDecide: async ({ input }) => {
      calls.push(input);
      if (input.includes('？')) {
        return { decided: false, reply: '不会影响覆盖安装。', options: [{ key: 'A', label: '挪进环境变量', rec: true }, { key: 'B', label: '维持现状' }] };
      }
      return { decided: true, reply: '已定下来。', todoText: '把签名口令挪进环境变量并更新文档' };
    },
  });
  try {
    const [it1] = await dev.mutateTodo({ id: 'proj', action: 'add', kind: 'triage', text: '口令放哪？', options: [{ key: 'A', label: '环境变量', rec: true }, { key: 'B', label: '维持现状' }] });
    // 输入纯选项文字「选A」：直接转可执行，不调 Agent
    const r0 = await dev.replyTriage({ id: 'proj', itemId: it1.id, text: '选A' });
    assert.equal(r0.status, 200);
    assert.equal(r0.decided, true);
    assert.equal(r0.item.kind, undefined);
    assert.equal(calls.length, 0, '明确输入选项号时直接拍板，不调 Agent');

    const [it2] = await dev.mutateTodo({ id: 'proj', action: 'add', kind: 'triage', text: '口令放哪？选项：A 环境变量；B 维持现状。推荐 A。' });
    // 追问：留在待议并记进 thread
    const r1 = await dev.replyTriage({ id: 'proj', itemId: it2.id, text: '会影响旧手机吗？' });
    assert.equal(r1.status, 200);
    assert.equal(r1.decided, false);
    assert.equal(r1.item.kind, 'triage');
    assert.equal(r1.item.thread.length, 2);
    assert.equal(r1.item.options.length, 2);
    // 拍板：转为可执行并合并正文
    const r2 = await dev.replyTriage({ id: 'proj', itemId: it2.id, text: '那就按环境变量改并顺手写进文档' });
    assert.equal(r2.status, 200);
    assert.equal(r2.decided, true);
    assert.equal(r2.item.kind, undefined);
    assert.equal(r2.item.options, undefined);
    assert.equal(r2.item.text, '把签名口令挪进环境变量并更新文档');
    assert.equal(r2.item.thread.length, 4);
  } finally {
    await rm(top, { recursive: true, force: true });
  }
});

test('待办选定执行/思考对话（target）：可执行按选定对话派发，待议在选定对话里思考并自动回写结果', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-todo-target-'));
  const home = path.join(top, 'runtime'), proj = path.join(top, 'proj'), helper = path.join(top, 'helper');
  await mkdir(home, { recursive: true });
  await mkdir(proj, { recursive: true });
  await mkdir(helper, { recursive: true });
  const sent = [];
  let snapItems = [];
  let phase = 'idle';
  const fakeChat = {
    async ensure(id) { return { ok: true, kind: 'chat', id }; },
    async term(ep, opts = {}) {
      if (ep === 'agent/send') {
        sent.push({ id: opts.id, text: opts.body?.text || '' });
        phase = 'run';
        snapItems = [...snapItems, { k: 'me', text: opts.body?.text || '' }];
        return { ok: true };
      }
      if (ep === 'sessions') return { ok: true, json: async () => ({ sessions: [{ id: 'helper', phase }] }) };
      if (ep === 'agent/snapshot') return { ok: true, json: async () => ({ items: snapItems }) };
      return { ok: false, status: 404 };
    },
  };
  const tree = { nodes: async () => [{ id: 'catbox', name: '猫窝', dir: top }, { id: 'proj', name: '子项目', dir: proj }, { id: 'helper', name: '助手对话', dir: helper }] };
  const dev = createDev({ home, selfDir: platRoot, tree, chat: fakeChat, triagePollMs: 15, triageWaitMaxMs: 5000, todoFile: path.join(top, 'self-todos.json') });
  try {
    // 1. 可执行待办切换目标对话：派发到选定的 helper，但完成回调仍指回原 owner（proj）
    const [doIt] = await dev.mutateTodo({ id: 'proj', action: 'add', text: '把接口补完' });
    await dev.mutateTodo({ id: 'proj', action: 'target', itemId: doIt.id, target: 'helper' });
    const runRes = await dev.runTodos({ id: 'proj', itemIds: [doIt.id] });
    assert.equal(runRes.status, 200);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].id, 'helper', '按选定的 target 对话派发');
    assert.match(sent[0].text, /"id":"proj"/, '标完成仍回写到原待办所属对话');
    assert.equal((await dev.readScopeTodos('catbox')).find(x => x.id === doIt.id)?.runBy, 'helper', '执行中记着在哪段对话里做');
    phase = 'idle';

    // 2. 待议待办在选定对话里思考：先追问（未定留待议），再拍板（转可执行）
    const [triIt] = await dev.mutateTodo({ id: 'proj', action: 'add', kind: 'triage', target: 'helper', text: '缓存多久？选项：A 5分钟；B 1小时。' });
    const rep1 = await dev.replyTriage({ id: 'proj', itemId: triIt.id, text: '1小时会不会读到旧数据？' });
    assert.equal(rep1.status, 200);
    assert.equal(rep1.pending, true);
    assert.equal(rep1.sessionId, 'helper');
    assert.equal(sent[1].id, 'helper', '待议追问发进选定的对话里思考');
    assert.match(sent[1].text, /【待议讨论 #/);
    const mid = await dev.readScopeTodos('catbox');
    assert.equal(mid.find(x => x.id === triIt.id)?.thinking?.sessionId, 'helper');

    // 模拟选定对话思考完成（未定，带更新选项）
    snapItems = [...snapItems, { k: 'ai', text: '会有轻微延迟。\n```json\n{"decided":false,"reply":"1小时可能看到旧数据，建议5分钟。","options":[{"key":"A","label":"5分钟","rec":true},{"key":"B","label":"1小时"}]}\n```' }];
    phase = 'done';
    await until(async () => !(await dev.readScopeTodos('catbox')).find(x => x.id === triIt.id)?.thinking, '选定的对话想完、卡片不再显示在想');
    const after1 = (await dev.readScopeTodos('catbox')).find(x => x.id === triIt.id);
    assert.equal(after1.kind, 'triage', '未拍板继续留在待议');
    assert.equal(after1.thread.length, 2);
    assert.match(after1.thread[1].text, /建议5分钟/);
    assert.equal(after1.options[0].rec, true);

    // 第 2 轮：在选定对话里拍板 → 自动转可执行
    const rep2 = await dev.replyTriage({ id: 'proj', itemId: triIt.id, text: '那就按5分钟加上主动失效来做' });
    assert.equal(rep2.pending, true);
    snapItems = [...snapItems, { k: 'ai', text: '```json\n{"decided":true,"reply":"已转成可执行待办。","todoText":"缓存设5分钟并加主动失效"}\n```' }];
    phase = 'done';
    await until(async () => !(await dev.readScopeTodos('catbox')).find(x => x.id === triIt.id)?.thinking, '选定的对话想完、卡片不再显示在想');
    const after2 = (await dev.readScopeTodos('catbox')).find(x => x.id === triIt.id);
    assert.equal(after2.kind, undefined, '拍板后自动转入可执行');
    assert.equal(after2.text, '缓存设5分钟并加主动失效');
  } finally {
    await rm(top, { recursive: true, force: true });
  }
});

test('待议选定对话边界加固：忙时先等上一轮结束不串回复、ask 时不抢答、重复提交防重入、异常退出暴露报错', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-todo-harden-'));
  const home = path.join(top, 'runtime'), proj = path.join(top, 'proj');
  await mkdir(home, { recursive: true });
  await mkdir(proj, { recursive: true });
  const sent = [];
  let snapItems = [{ k: 'me', text: '用户上一轮的问题' }];
  let phase = 'run';
  const fakeChat = {
    async ensure(id) { return { ok: true, kind: 'chat', id }; },
    async term(ep, opts = {}) {
      if (ep === 'agent/send') {
        sent.push({ id: opts.id, text: opts.body?.text || '' });
        phase = 'run';
        snapItems = [...snapItems, { k: 'me', text: opts.body?.text || '' }];
        return { ok: true };
      }
      if (ep === 'sessions') return { ok: true, json: async () => ({ sessions: [{ id: 'proj', phase }] }) };
      if (ep === 'agent/snapshot') return { ok: true, json: async () => ({ items: snapItems }) };
      return { ok: false, status: 404 };
    },
  };
  const tree = { nodes: async () => [{ id: 'catbox', name: '猫窝', dir: top }, { id: 'proj', name: '子项目', dir: proj }] };
  const dev = createDev({ home, selfDir: platRoot, tree, chat: fakeChat, triagePollMs: 15, triageWaitMaxMs: 5000, todoFile: path.join(top, 'self-todos.json') });
  try {
    const [tri] = await dev.mutateTodo({ id: 'proj', action: 'add', kind: 'triage', text: '方案选哪个？选项：A 方案一；B 方案二。' });
    // 1. 目标对话正在跑上一轮（phase === 'run'）：先等它结束再发，不能抢先发进队列，也不能重入
    const rBusy = await dev.replyTriage({ id: 'proj', itemId: tri.id, text: '方案一会不会慢？' });
    assert.equal(rBusy.status, 200);
    assert.equal(rBusy.pending, true);
    assert.equal(sent.length, 0, '上一轮未结束时不提前发进对话，避免排队串回复');

    // 思考期间重复提交应报 409 防重入
    const dup = await dev.replyTriage({ id: 'proj', itemId: tri.id, text: '再点一次' });
    assert.equal(dup.status, 409);

    // 上一轮完成（吐出上一轮的无关回复）→ watcher 才真正发出本条待议，绝不把上一轮回复当成本条答案
    snapItems = [...snapItems, { k: 'ai', text: '这是上一轮的无关回复' }];
    phase = 'done';
    await until(() => sent.length > 0, '上一轮结束后把待议发出去');
    assert.equal(sent.length, 1, '上一轮结束后才把待议消息发给目标对话');
    assert.match(sent[0].text, /【待议讨论 #/);

    // 本轮真正答复完成
    snapItems = [...snapItems, { k: 'ai', text: '```json\n{"decided":false,"reply":"方案一延迟可忽略。"}\n```' }];
    phase = 'done';
    await until(async () => !(await dev.readScopeTodos('catbox')).find(x => x.id === tri.id)?.thinking, '选定的对话想完、卡片不再显示在想');
    const afterBusy = (await dev.readScopeTodos('catbox')).find(x => x.id === tri.id);
    assert.equal(afterBusy.thread.at(-1)?.text, '方案一延迟可忽略。', '拿到的必须是本轮回复，不能串成上一轮回复');

    // 2. 目标对话停在 phase === 'ask'：挡住不抢答
    phase = 'ask';
    const rAsk = await dev.replyTriage({ id: 'proj', itemId: tri.id, text: '再问一句' });
    assert.equal(rAsk.status, 409);
    assert.match(rAsk.error, /等你回答/);

    // 3. 思考途中目标对话出错（无回复）：暴露 thinkError 不静默消失
    phase = 'idle';
    const rErr = await dev.replyTriage({ id: 'proj', itemId: tri.id, text: '还有别的坑吗？' });
    assert.equal(rErr.status, 200);
    phase = 'error';
    await until(async () => !(await dev.readScopeTodos('catbox')).find(x => x.id === tri.id)?.thinking, '选定的对话想完、卡片不再显示在想');
    const afterErr = (await dev.readScopeTodos('catbox')).find(x => x.id === tri.id);
    assert.match(afterErr.thinkError || '', /出错或已关闭/, '后台出错应把原因露给卡片，不能静默消失');
  } finally {
    await rm(top, { recursive: true, force: true });
  }
});

test('提交详情接口（GET /api/dev/commit）：校验编号、返回提交说明/改动文件/代码差异，只读不发事件', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-commit-api-'));
  const repo = path.join(top, 'repo'), home = path.join(top, 'home');
  await mkdir(repo, { recursive: true });
  await mkdir(home, { recursive: true });
  const env = { ...process.env, GIT_AUTHOR_NAME: '测试员', GIT_AUTHOR_EMAIL: 'dev@example.com', GIT_COMMITTER_NAME: '测试员', GIT_COMMITTER_EMAIL: 'dev@example.com' };
  const git = (...a) => execFileSync('git', ['-C', repo, ...a], { env, encoding: 'utf8' }).trim();
  git('init', '-q');
  await writeFile(path.join(repo, 'a.txt'), 'line1\nline2\n');
  git('add', '.');
  git('commit', '-qm', '初始提交');
  await writeFile(path.join(repo, 'a.txt'), 'line1\nline2-changed\nline3\n');
  await writeFile(path.join(repo, '说明.md'), '# 标题\n');
  git('add', '.');
  git('commit', '-q', '-m', '第二条提交', '-m', '这里是详细正文说明');
  const sha = git('rev-parse', '--short', 'HEAD');

  const emitted = [];
  const dev = createDev({ home, selfDir: repo, events: { emit: (...a) => emitted.push(a), addWatcher() {} } });
  const call = async q => {
    let out = null;
    await dev.handle({
      req: { method: 'GET' },
      url: new URL(`http://127.0.0.1/api/dev/commit${q}`),
      send: (status, data) => { out = { status, data }; },
      body: async () => ({}),
    });
    return out;
  };
  try {
    const bad = await call('?hash=--all');
    assert.equal(bad.status, 400);
    assert.equal(bad.data.error, '提交编号不对');

    const miss = await call('?hash=deadbeef');
    assert.equal(miss.status, 404);
    assert.equal(miss.data.error, '找不到这条提交');

    const ok = await call(`?hash=${sha}`);
    assert.equal(ok.status, 200);
    assert.equal(ok.data.hash, sha);
    assert.equal(ok.data.subject, '第二条提交');
    assert.equal(ok.data.body, '这里是详细正文说明');
    assert.equal(ok.data.author, '测试员');
    assert.equal(ok.data.stats.files, 2);
    assert.equal(ok.data.stats.added, 3);
    assert.equal(ok.data.stats.deleted, 1);
    const aFile = ok.data.files.find(f => f.path === 'a.txt');
    assert.ok(aFile);
    assert.equal(aFile.status, 'M');
    assert.match(aFile.diff, /-line2/);
    assert.match(aFile.diff, /\+line2-changed/);
    const cnFile = ok.data.files.find(f => f.path === '说明.md');
    assert.ok(cnFile, '中文文件名不乱码、不丢失');
    assert.equal(cnFile.status, 'A');
    assert.deepEqual(emitted, [], '只读提交详情接口不发任何事件');
  } finally {
    await rm(top, { recursive: true, force: true });
  }
});

test('推送和测试统计：分别计算实际推送、待测提交与测试后新增提交', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-push-history-'));
  const home = path.join(top, 'runtime');
  const selfDir = path.join(top, 'platform');
  const templateDir = path.join(top, 'templates');
  const second = 1790000020;
  const git = (...args) => execFileSync('git', ['-C', top, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }).trim();
  const commit = async n => {
    await writeFile(path.join(selfDir, 'app.mjs'), `export default ${n};\n`);
    git('add', 'platform', 'templates');
    execFileSync('git', ['-C', top, '-c', 'user.email=a@b', '-c', 'user.name=a', 'commit', '-qm', String(n)], {
      env: { ...process.env, GIT_COMMITTER_DATE: `${second + n} +0000` },
      stdio: 'ignore', windowsHide: true,
    });
    return git('rev-parse', 'HEAD');
  };
  try {
    await Promise.all([mkdir(home), mkdir(selfDir), mkdir(templateDir)]);
    await writeFile(path.join(templateDir, 'README.md'), 'Templates\n');
    git('init', '-q');
    await commit(0);
    git('branch', 'pushed');
    git('branch', '--set-upstream-to=pushed');
    const dev = createDev({ home, selfDir, tree: { nodes: async () => [] } });
    const pending = async () => (await dev.status()).tests.pushPending;
    const head = await commit(1);
    assert.equal(await pending(), 1);
    const file = path.join(home, 'push-tests.json');
    const passed = { at: second * 1000 + 400, durationMs: 700, ok: true, stamp: codeStamp(selfDir), tplStamp: codeStamp(templateDir) };
    const older = Array.from({ length: 35 }, (_, i) => ({ at: 134 - i, ok: false }));
    const writeRuns = (...runs) => writeFile(file, JSON.stringify({ runs: [...runs, ...older] }));
    await writeRuns(passed);
    assert.equal(await pending(), 0, '旧记录的代码指纹也能识别这批提交已测过');
    const nextHead = await commit(2);
    const partial = { at: passed.at + 5000, ok: true, partial: true, head: nextHead };
    await writeRuns(partial, { ...passed, head });
    assert.equal(await pending(), 1, '推送档只跑了一部分时，不抵消这条待测提交');
    const updateUpstream = (sha, at, message = 'update by push') => execFileSync('git', ['-C', top, 'update-ref', '-m', message, 'refs/heads/pushed', sha], {
      env: { ...process.env, GIT_COMMITTER_DATE: `${at} +0000`, GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.com' },
      stdio: 'ignore', windowsHide: true,
    });
    updateUpstream(nextHead, second);
    updateUpstream(head, second + 1);
    updateUpstream(nextHead, second + 2);
    const fetched = await commit(3);
    updateUpstream(fetched, second + 3, 'fetch: fast-forward');
    await commit(4);
    const overview = { testRuns: 37, commitsSinceTest: 3, untestedPushes: 1 };
    const status = await dev.status();
    assert.equal(status.totalCommits, 5);
    assert.equal(status.unpushed.commits, 1);
    assert.deepEqual(status.tests.pushOverview, overview, '测试后新增提交含本地未推送的提交，未测推送另算');
    const review = { at: (second - 1) * 1000, durationMs: 300, ok: true };
    const tester = { at: second * 1000 + 1900, durationMs: 100, ok: true, bugs: [{ title: '页签没回到原处' }] };
    await writeFile(path.join(home, 'review-tests.json'), JSON.stringify({ runs: [review] }));
    await writeFile(path.join(home, 'release-tests.json'), JSON.stringify({ runs: [
      { at: tester.at + 8000, durationMs: 100, ok: true, pass: 8, groups: ['agents'] },
      { ...tester, at: tester.at + 6000, running: true },
      { ...tester, at: tester.at + 4000, note: '中断：开了新的一次' },
      tester,
    ] }));
    const manual = (await dev.status()).tests.tiers.filter(t => ['review', 'tester'].includes(t.id));
    assert.deepEqual(manual.map(t => t.commitsSinceTest), [5, 2], '按完成时间统计，运行中、中断和单独的自动验收不重置手工检查次数');
    assert.equal(manual[1].last.bugs, 1, '模拟的最近结果来自手工检查');
    assert.equal(manual[1].runs[0].automated, true, '单独的自动验收仍保留在历史中');
    assert.equal((await dev.tierPlan('tester')).commitsSinceTest, 2);
    assert.equal((await dev.tierRun('review', review.at)).commitsSinceRun, 5);
    assert.equal((await dev.tierRun('tester', tester.at + 4000)).commitsSinceRun, undefined);
    const request = async before => {
      let response;
      await dev.handle({ req: { method: 'GET' }, url: new URL(`http://localhost/api/dev/push-history${before ? '?before=' + before : ''}`), send: (status, body) => { response = { status, body }; } });
      assert.equal(response.status, 200);
      return response.body;
    };
    const first = await request();
    assert.equal(first.runs.length, 20);
    assert.equal(first.runs[0].partial, true);
    assert.deepEqual(first.overview, overview, '历史弹窗和测试标题用同一份统计');
    const more = await request(first.next);
    assert.equal(more.next, null);
    assert.deepEqual([...first.runs, ...more.runs].map(r => r.at), [partial.at, passed.at, ...older.map(r => r.at)]);
  } finally {
    await rm(top, { recursive: true, force: true });
  }
});

test('正在跑的推送档测试（GET /api/dev/test-run）：点开返回实时进度与已完成各步，跑完落盘后无缝衔接', async () => {
  const { setLive } = await import('../core/test-plan.mjs');
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-live-run-'));
  const home = path.join(top, 'home');
  await mkdir(home, { recursive: true });
  let clock = 1797600000000;
  const dev = createDev({ home, selfDir: platRoot, now: () => clock });
  const getRun = async q => {
    let out = null;
    await dev.handle({
      req: { method: 'GET' },
      url: new URL(`http://127.0.0.1/api/dev/test-run${q}`),
      send: (status, data) => { out = { status, data }; },
      body: async () => ({}),
    });
    return out;
  };
  try {
    setLive(home, 'push', '推送档自动测试', { steps: [{ id: 'unit', name: '提交档（npm test）', ok: true, durationMs: 42000 }] });
    const liveData = JSON.parse(await readFile(path.join(home, 'tests-live.json'), 'utf8'));
    const started = liveData.push.at;
    clock = started + 55000;

    const r1 = await getRun(`?tier=push&at=${started}`);
    assert.equal(r1.status, 200);
    assert.equal(r1.data.running, true);
    assert.deepEqual(r1.data.doing, ['推送档自动测试']);
    assert.equal(r1.data.durationMs, 55000);
    assert.equal(r1.data.steps.length, 1);
    assert.equal(r1.data.steps[0].name, '提交档（npm test）');

    // 跑完后 live 摘掉、落盘到 push-tests.json：用原来点开的 at 照样能接上最终结果
    setLive(home, 'push', null);
    await writeFile(path.join(home, 'push-tests.json'), JSON.stringify({
      runs: [{ at: started - 500, durationMs: 90000, ok: true, pass: 2, fail: 0, steps: [{ name: '提交档（npm test）', ok: true }, { name: '推送档自动测试', ok: true }] }],
    }));
    const r2 = await getRun(`?tier=push&at=${started}`);
    assert.equal(r2.status, 200);
    assert.equal(r2.data.running, undefined);
    assert.equal(r2.data.pass, 2);
  } finally {
    await rm(top, { recursive: true, force: true });
  }
});

// 技能在私有总仓库的 skills/ 里；单独导出的平台仓库没有，跳过
const tierSkills = path.join(path.dirname(platRoot), 'skills');
test('测试四类：每类都有自己的技能；优化、模拟点开「测些什么」照技能里列了条目的几节（不含规矩）', { skip: existsSync(path.join(tierSkills, 'catbox-test-optimize')) ? false : '没有总仓库的技能目录' }, async () => {
  const { TEST_TIERS } = await import('../core/dev.mjs');
  const skills = tierSkills;
  for (const t of TEST_TIERS) assert.ok(existsSync(path.join(skills, t.skill, 'SKILL.md')), `${t.name}要有技能 ${t.skill}`);
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-tierplan-'));
  const dev = createDev({ home: top, selfDir: platRoot, tree: { nodes: async () => [{ id: 'catbox', name: '猫窝', dir: platRoot }] }, todoFile: path.join(top, 'todos.json') });
  const call = async url => { let out; await dev.handle({ req: { method: 'GET' }, res: {}, url: new URL(url, 'http://x'), send: (code, body) => { out = { code, body }; }, body: async () => ({}) }); return out; };
  try {
    const review = (await call('/api/dev/test-tier?tier=review')).body;
    assert.deepEqual(review.sections.map(s => s.title), ['上溯', '三步'], '先上溯上次优化以来的改动，再三步');
    assert.deepEqual(review.sections[1].items.map(i => i.name), ['审规范', '对齐规范和代码', '审代码'], '审核照顺序三步');
    const user = (await call('/api/dev/test-tier?tier=tester')).body;
    assert.deepEqual(user.sections.map(s => s.title), ['规定动作', '自由发挥', '找问题的法子']);
    assert.ok(user.sections.every(s => s.items.length), '每节都列了条目');
  } finally { await rm(top, { recursive: true, force: true }); }
});

test('开发 › 推送状态：命令行手动 git push 成功后，不再继续显示早于该推送的按钮失败红条', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-stale-push-'));
  const remote = path.join(top, 'remote.git');
  const repo = path.join(top, 'repo');
  const home = path.join(top, 'home');
  await mkdir(home, { recursive: true });
  const git = (cwd, ...args) => execFileSync('git', args, { cwd, stdio: 'pipe', encoding: 'utf8' });
  try {
    git(top, 'init', '--bare', remote);
    await mkdir(repo, { recursive: true });
    git(repo, 'init', '-b', 'main');
    git(repo, 'config', 'user.email', 'test@example.com');
    git(repo, 'config', 'user.name', 'Test');
    git(repo, 'remote', 'add', 'origin', remote);
    await writeFile(path.join(repo, 'a.txt'), 'v1\n');
    git(repo, 'add', 'a.txt');
    git(repo, 'commit', '-m', 'init');
    git(repo, 'push', '-u', 'origin', 'main');

    // 模拟一次早于后续命令行推送的按钮失败记录
    const oldFailAt = Date.now() - 60_000;
    const staleFail = { running: false, ok: false, at: oldFailAt, error: '旧的推送失败', logId: 'old1' };
    const dev = createDev({
      home,
      selfDir: repo,
      tree: { nodes: async () => [{ id: 'catbox', name: '猫窝', dir: repo }] },
      buttonJobs: { state: () => staleFail },
      todoFile: path.join(home, 'todos.json'),
    });
    const get = async p => {
      let out;
      await dev.handle({ req: { method: 'GET' }, res: {}, url: new URL(`http://127.0.0.1${p}`), send: (s, b) => { out = { s, b }; }, body: async () => ({}) });
      return out;
    };

    // 在失败记录之后，命令行成功推送了一次新提交
    await writeFile(path.join(repo, 'a.txt'), 'v2\n');
    git(repo, 'add', 'a.txt');
    git(repo, 'commit', '-m', 'fix');
    git(repo, 'push');

    // 即使后面又产生了新的未推送提交，也不应把旧失败红条复活
    await writeFile(path.join(repo, 'a.txt'), 'v3\n');
    git(repo, 'add', 'a.txt');
    git(repo, 'commit', '-m', 'next');

    const ov = await get('/api/dev');
    assert.equal(ov.s, 200);
    assert.equal(ov.b.push.ok, null, 'overview 不再展示已过期的按钮推送失败');
    assert.ok(!ov.b.push.error);

    const st = await get('/api/dev/push');
    assert.equal(st.s, 200);
    assert.equal(st.b.ok, null, 'GET /api/dev/push 不再展示已过期的按钮推送失败');
  } finally {
    await rm(top, { recursive: true, force: true });
  }
});

test('待议选项 key 归一化：传入多字符英文词（如 zh / browser）统一归成 A、B 单字母序号，不撑爆方块', async () => {
  const { normalizeOptions, matchDirectPick } = await import('../tabs/dev/triage.js');
  const opts = normalizeOptions([
    { key: 'zh', label: '一律默认中文', rec: true },
    { key: 'browser', label: '按浏览器语言' },
    { key: '3', label: '自定义' },
  ]);
  assert.deepEqual(opts.map(o => o.key), ['A', 'B', '3']);
  assert.equal(matchDirectPick('选B', opts)?.label, '按浏览器语言');
});

test('推送没成时写出真原因：去掉 git 收尾的套话，留钩子里没过的那几行', async () => {
  const { pushError } = await import('../core/dev.mjs');
  const err = ['跑推送档测试…', '✖ 某条测试没过', '  断言不对', 'error: failed to push some refs to \'github.com:x/y.git\'', 'hint: Updates were rejected'].join('\n');
  assert.equal(pushError(err), '跑推送档测试…\n✖ 某条测试没过\n  断言不对');
  assert.equal(pushError(''), '');
  assert.ok(pushError('x'.repeat(2000)).length <= 401);
});
