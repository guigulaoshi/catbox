import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setImmediate, setTimeout as sleep } from 'node:timers/promises';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { killTree } from '../lib/os.mjs';
import { createTerm } from '../lib/term/service.mjs';
import { createRuns } from '../core/runs.mjs';
import { createButtonJobs, pushStage, updateOutput } from '../core/button-jobs.mjs';
import { launchError, updatePlan } from '../bin/agent-update.mjs';

test('平台任务进度进对话，运行期间拒绝重复启动，只有失败才交给 Agent', async () => {
  const notes = [], sent = [], starts = [];
  let finished = Promise.withResolvers();
  const jobs = createButtonJobs({
    runs: {
      start: async spec => { starts.push(spec); return { id: 'r1', log: '虚拟日志' }; },
      tail: async () => '=== Windows 实机 ===\n✔ Windows 实机 catbox：全过\n',
    },
    tree: { find: async () => ({}) },
    chat: { term: async (endpoint, opts) => {
      assert.equal(endpoint, 'agent/note');
      notes.push([opts.id, opts.body.text]);
      if (opts.body.text.endsWith('完成')) finished.resolve();
    } },
    alerts: { report: async message => { sent.push(message); finished.resolve(); } },
  });
  const spec = { chatId: 'demo', title: '推送', command: ['git', 'push'], summarize: pushStage };
  assert.equal((await jobs.start('push', spec)).ok, true);
  assert.equal((await jobs.start('push', spec)).status, 409);
  await setImmediate();
  assert.equal(starts[0].from, 'demo');
  assert.equal(starts[0].env.CATBOX_EDIT_ID, 'demo');
  starts[0].onExit({ code: 0 });
  await finished.promise;
  assert.deepEqual(notes.map(([id, text]) => [id, text]), [
    ['demo', '推送 · 开始'], ['demo', '推送 · Windows 实机'],
    ['demo', '推送 · ✔ Windows 实机 catbox：全过'], ['demo', '推送 · 完成'],
  ]);
  assert.equal(jobs.state('push').ok, true);
  assert.equal(sent.length, 0);

  finished = Promise.withResolvers();
  assert.equal((await jobs.start('update-claude', { chatId: 'demo', title: '更新 Claude', command: ['claude', 'update'] })).ok, true);
  await setImmediate();
  starts[1].onExit({ code: 7 });
  await finished.promise;
  assert.equal(jobs.state('update-claude').ok, false);
  assert.equal(notes.at(-1)[1], '更新 Claude · 失败 · 退出码 7');
  assert.equal(sent[0].to, 'demo');
  assert.match(sent[0].text, /退出码 7[\s\S]*虚拟日志/);
});

test('受管后台任务保留命令输出，并在结束时写完进度与结果', async () => {
  const home = await mkdtemp(path.join(tmpdir(), 'catbox-button-run-'));
  const tree = { find: async () => ({ id: 'demo' }), nodes: async () => [{ id: 'demo' }] };
  const runs = createRuns({ home, tree, rootDir: home });
  const completed = Promise.withResolvers(), lines = [];
  const jobs = createButtonJobs({
    runs, tree, alerts: { report: async () => completed.reject(new Error('测试命令意外失败')) },
    chat: { term: async (endpoint, { body }) => {
      lines.push(body.text);
      if (body.text === '推送 · 完成') completed.resolve();
    } },
  });
  try {
    const command = [process.execPath, '-e', "console.log('=== 提交档 ===')"];
    assert.equal((await jobs.start('push', { chatId: 'demo', title: '推送', cwd: home, command, summarize: pushStage })).running, true);
    await completed.promise;
    assert.deepEqual(lines, ['推送 · 开始', '推送 · 提交档', '推送 · 完成']);
    assert.equal(jobs.state('push').ok, true);
    assert.match(await runs.tail(jobs.state('push').logId), /提交档/);
  } finally {
    const id = jobs.state('push').logId;
    if (id) await runs.stop({ id });
    await rm(home, { recursive: true, force: true });
  }
});

test('Agent 更新走当前安装渠道，只操作已安装的对应程序', () => {
  const asArgs = (bin, args) => [bin, args];
  assert.deepEqual(updatePlan('codex', '/opt/bin/codex', '/opt/lib/node_modules/@openai/codex/bin/codex.js', asArgs), ['npm', ['install', '--global', '@openai/codex@latest']]);
  assert.deepEqual(updatePlan('antigravity', '/opt/bin/agy', '/opt/Caskroom/antigravity-cli/1/agy'), ['brew', ['upgrade', 'antigravity-cli']]);
  assert.deepEqual(updatePlan('claude', '/opt/bin/claude', '/opt/Caskroom/claude-code@latest/1/claude'), ['brew', ['upgrade', 'claude-code@latest']]);
  assert.deepEqual(updatePlan('claude', '/opt/bin/claude', '/opt/lib/node_modules/@anthropic-ai/claude-code/bin/claude.exe'), ['/opt/bin/claude', ['update']]);
  assert.equal(updatePlan('codex', '/other/codex', '/other/codex'), null);
  assert.equal(updatePlan('claude', '', ''), null);
});

test('Agent 更新装好后新版本起不来时，说清是启动失败而不是更新失败', () => {
  const timeout = Object.assign(new Error('Agent 更新命令超时'), { code: 'ETIMEDOUT' });
  assert.match(launchError(timeout, true).message, /已经装好新版本.*Gatekeeper.*重启电脑/);
  assert.doesNotMatch(launchError(timeout, false).message, /Gatekeeper/);
  assert.match(launchError(new Error('更新命令退出码 2')).message, /已经装好新版本.*退出码 2/);
});

test('Agent 更新失败的原因同步写入任务状态、对话和待办', async () => {
  const finished = Promise.withResolvers(), started = Promise.withResolvers(), notes = [];
  const timeout = Object.assign(new Error('Agent 更新命令超时'), { code: 'ETIMEDOUT' });
  const reason = launchError(timeout, true).message;
  const jobs = createButtonJobs({
    runs: {
      start: async spec => { started.resolve(spec); return { id: 'r1', log: '更新日志' }; },
      tail: async () => `【进度】正在检查和安装更新\n【出错】${reason}\n`,
    },
    tree: { find: async () => ({}) },
    chat: { term: async (_endpoint, { body }) => notes.push(body.text) },
    alerts: { report: async message => finished.resolve(message) },
  });
  const key = 'update-antigravity';
  await jobs.start(key, { chatId: 'demo', title: '更新 Antigravity', command: ['agy', 'update'], ...updateOutput });
  (await started.promise).onExit({ code: 1 });
  const report = await finished.promise;
  assert.equal(jobs.state(key).error, reason);
  assert.equal(notes.at(-1), `更新 Antigravity · 失败 · ${reason}`);
  assert.ok(report.text.includes(reason));
});


test('平台运行记录在对话关闭时也能写进档案，重新打开后看得到', async () => {
  const home = await mkdtemp(path.join(tmpdir(), 'catbox-job-history-'));
  let opened = 0, sent = 0, term;
  try {
    term = await createTerm({
      port: 0, runtimeDir: path.join(home, 'run'), archiveDir: path.join(home, 'history'),
      resolve: async () => ({ cwd: home, spec: { agent: 'mock' } }),
      drivers: { mock: () => ({
        start: async () => { opened++; }, history: async () => [],
        send: () => { sent++; }, close: () => {},
      }) },
    });
    const url = endpoint => `http://127.0.0.1:${term.port}/api/${endpoint}?id=demo`;
    const auth = { Authorization: `Bearer ${term.token}`, 'Content-Type': 'application/json' };
    const post = (endpoint, body) => fetch(url(endpoint), { method: 'POST', headers: auth, body: JSON.stringify(body) });
    const first = '更新 Agent · 正在安装';
    assert.equal((await post('agent/note', { text: first })).status, 200);
    assert.equal(opened, 0);
    assert.equal((await post('open', { page: 'chat' })).status, 200);
    const result = '更新 Agent · 完成';
    assert.equal((await post('agent/note', { text: result })).status, 200);
    const { items } = await fetch(url('agent/snapshot'), { headers: auth }).then(r => r.json());
    assert.deepEqual(items.filter(m => m.k === 'note').map(m => m.text), [first, result]);
    assert.equal(opened, 1);
    assert.equal(sent, 0);
  } finally {
    await term?.close();
    await rm(home, { recursive: true, force: true });
  }
});

test('对话关着时平台写了一行：重新打开，以前的话都在，在 CatBox 外头接着聊的也按先后补上', async () => {
  const home = await mkdtemp(path.join(tmpdir(), 'catbox-note-merge-')), t0 = Date.now() - 3600e3;
  const say = (k, text, n) => ({ k, text, at: t0 + n * 1000 });
  let term, old = [say('me', '昨天的问题', 1), say('ai', '昨天的回答', 2)];
  const boot = async () => {
    term = await createTerm({ port: 0, runtimeDir: path.join(home, 'run'), archiveDir: path.join(home, 'history'), resolve: async () => ({ cwd: home, spec: { agent: 'mock', resume: 'n1' } }),
      drivers: { mock: () => ({ native: () => 'n1', start: async () => {}, history: async () => old, send() {}, close() {} }) } });
  };
  const call = (endpoint, body) => fetch(`http://127.0.0.1:${term.port}/api/${endpoint}?id=demo`, { ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}), headers: { Authorization: `Bearer ${term.token}`, 'Content-Type': 'application/json' } });
  const open = async () => { await call('open', { page: 'chat' }); return (await (await call('agent/snapshot')).json()).items.map(x => x.text); };
  try {
    await boot();
    await call('agent/note', { text: '第一行' });
    assert.deepEqual(await open(), ['昨天的问题', '昨天的回答', '第一行'], '档案里只有这一行：以前的话不丢');
    await term.close(); await boot();
    old = [...old, { k: 'me', text: '外头问的', at: Date.now() }];
    await call('agent/note', { text: '第二行' });
    assert.deepEqual(await open(), ['昨天的问题', '昨天的回答', '第一行', '外头问的', '第二行']);
  } finally { await term?.close(); await rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});

test('主服务中途重启：还在跑的接回来、照样拦重复，重启期间跑完的补上结果，失败只交给 Agent 一次', async () => {
  const home = await mkdtemp(path.join(tmpdir(), 'catbox-button-resume-')), file = path.join(home, 'button-jobs.json');
  const tree = { find: async () => ({ id: 'demo' }), nodes: async () => [{ id: 'demo' }] };
  // dies：这一个主服务随后就没了，等不到任务退出
  const boot = (dies = false) => {
    const over = Promise.withResolvers(), lines = [], sent = [];
    const runs = createRuns({ home, tree, rootDir: home });
    const jobs = createButtonJobs({
      runs: dies ? { ...runs, start: spec => runs.start({ ...spec, onExit: () => {} }) } : runs, tree, file, every: 20,
      chat: { term: async (_e, { body }) => { lines.push(body.text); if (body.text.endsWith('完成')) over.resolve(); } },
      alerts: { report: async m => { sent.push(m); over.resolve(); } },
    });
    return { runs, jobs, over: over.promise, lines, sent };
  };
  // 等到这个文件出现才按给的退出码结束
  const wait = (flag, code) => [process.execPath, '-e', `const fs=require('fs');const t=setInterval(()=>{if(fs.existsSync(${JSON.stringify(flag)})){clearInterval(t);process.exit(${code})}},20)`];
  const all = [];
  // 正式的主服务一直开着；这里没有服务撑着，任务一退、看结果的定时器又不占着进程，测试会提前收场
  const alive = setInterval(() => {}, 1000);
  const readBook = () => readFile(file, 'utf8').then(s => JSON.parse(s), () => ({}));
  const waitBook = async (pred, label) => {
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline && !pred(await readBook())) await sleep(25);
    assert.ok(pred(await readBook()), `等待 ${label} 超时`);
  };
  try {
    {
      const flag = path.join(home, 'go'), one = boot(true);
      all.push(one);
      assert.equal((await one.jobs.start('push', { chatId: 'demo', title: '推送', cwd: home, command: wait(flag, 0) })).ok, true);
      await waitBook(b => b.push?.run, 'push.run 写入');
      const two = boot();
      all.push(two);
      await two.jobs.resume(() => ({ changed: async () => { two.changed = true; } }));
      assert.equal(two.jobs.state('push').running, true);
      assert.deepEqual(two.jobs.runningChats(), ['demo']);
      assert.equal((await two.jobs.start('push', { chatId: 'demo', title: '推送', command: ['git', 'push'] })).status, 409);
      await writeFile(flag, '');
      await two.over;
      assert.deepEqual(two.jobs.runningChats(), []);
      await waitBook(b => !b.push, 'push 清理');
      assert.deepEqual([two.jobs.state('push').ok, two.changed, two.lines], [true, true, ['推送 · 完成']]);
    }
    // 重启期间失败的：照记录补一次结果，再起一回不重复报
    const book = { push: { chat: 'demo', title: '推送', group: 'push', at: 1, run: 'rgone1', log: 'x', said: ['开始'] } };
    await writeFile(path.join(home, 'logs', 'run-rgone1.exit'), '7');
    await writeFile(file, JSON.stringify(book));
    const three = boot();
    await three.jobs.resume(() => ({}));
    await three.over;
    assert.match(three.sent[0].text, /退出码 7/);
    await waitBook(b => !b.push, '失败任务清理');
    const four = boot();
    await four.jobs.resume(() => ({}));
    assert.equal(four.jobs.active('push'), false);
    assert.equal(three.sent.length + four.sent.length, 1);
    // 还没真正开始就重启的：说清楚没做
    await writeFile(file, JSON.stringify({ push: { ...book.push, run: '' } }));
    const five = boot();
    await five.jobs.resume(() => ({}));
    await five.over;
    assert.match(five.sent[0].text, /还没开始/);
  } finally {
    clearInterval(alive);
    for (const { runs } of all) for (const r of await runs.list()) { killTree(r.pid); await runs.stop({ id: r.id }); }
    await rm(home, { recursive: true, force: true });
  }
});
