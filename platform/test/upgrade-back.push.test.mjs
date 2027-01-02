// 更新猫窝的收尾和退回：重启后的几步、手动退一版、设置页上看到的
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { back, finish } from '../bin/self-update.mjs';
import { run } from '../bin/upgrade.mjs';
import { createSelfUpdate, runFile } from '../core/self-update.mjs';
import { readState, setState, stateFile } from '../core/upgrade.mjs';
import { createCatbox } from '../server.mjs';
import { openBrowser } from './_browser.mjs';
import { env, g, put, text, release, world, agent, merge, plat } from './_upgrade.mjs';

process.env.CATBOX_TEST = '1'; process.env.CATBOX_PORT = '1';   // 收尾喊主服务的那一声不能喊到正式版
const browser = await openBrowser(); test.after(() => browser?.close());

test('退到不认 uid 的旧版：服务停好以后，把换之前的那份记录放回去', async t => {
  const w = await world(t); t.after(() => { process.exitCode = 0; delete process.env.CATBOX_DATA; }); const data = process.env.CATBOX_DATA = path.join(w.top, 'data'); await mkdir(data);
  await w.start([{ id: 'claude' }]); await run({ ...w, next: async () => {}, runner: agent(w, async () => { await merge(w.root); return { status: 'ok' }; }) });
  await put(w.home, 'seen.json', '新'); await put(w.home, 'catbox.sqlite3-wal', '新'); await put(w.home, 'before-uid/seen.json', '旧'); await put(w.home, 'before-uid/state.json', '旧定时'); await put(w.home, 'before-uid/pins.json', '旧置顶'); let bad = '对话打不开'; const starts = [];
  await finish({ ...w, start: async a => { starts.push(a.join(' ')); if (a[0] === 'restart') { assert.equal(await text(w.home, 'seen.json'), '旧', '起之前就放好'); bad = ''; } return 0; }, check: async () => bad, shell: async () => {}, runner: agent(w, async () => null) });
  assert.deepEqual(starts, ['all --wait', 'stop', 'restart']); assert.deepEqual([await text(w.home, 'schedules/state.json'), await text(data, 'pins.json'), existsSync(path.join(w.home, 'catbox.sqlite3-wal')), existsSync(path.join(w.home, 'before-uid'))], ['旧定时', '旧置顶', false, false]);
});

test('换成新版了：以前没做成时记的待议了结掉；只差外壳的，外壳那条留着', async t => {
  const w = await world(t), settled = [], up = createSelfUpdate({ root: w.root, home: w.home, settle: async x => { settled.push(x); } });
  await put(w.home, path.basename(runFile(w.home)), JSON.stringify({ phase: 'failed', error: 'x', repos: [] })); await up.reportFailure(); assert.deepEqual(settled, []);
  for (const phase of ['app', 'done']) { await writeFile(runFile(w.home), JSON.stringify({ phase, error: 'x', repos: [] })); await up.reportFailure(); }
  assert.ok(settled.every(x => x.includes('更新猫窝没做完'))); assert.deepEqual(settled.map(x => x.includes('猫窝更新好了，桌面外壳还是旧的')), [false, true]);
});

test('接着上次做的：上次没管到、现在也要换的仓库补留原样；上一版欠着的几步一起交代', async t => {
  const w = await world(t), two = path.join(w.root, 'templates', 'mine'); await w.start([{ id: 'claude' }]);
  await run({ ...w, next: async () => {}, runner: agent(w, async () => { await merge(w.root); return { status: 'ok', after: ['把数据迁一下'] }; }) });
  const s = await readState(w.home); await writeFile(stateFile(w.home), JSON.stringify({ ...s, phase: 'owed', settled: 'done', pid: 0, pidAt: 0, at: 1 })); await rm(runFile(w.home));
  await release(w.src, 'v0.0.11', { 'platform/a.txt': 'three\n' }); await w.start([{ id: 'claude' }]); let facts;
  await run({ ...w, next: async () => {}, runner: agent(w, async () => { facts = JSON.parse(await text(w.up, 'survey.json')); return { status: 'fail', summary: '先不做' }; }) });
  assert.ok(facts.notes.some(n => /把数据迁一下/.test(n)), JSON.stringify(facts.notes));
  // 补留的放在后面的目录，不盖掉头一个
  const { keep } = await import('../core/upgrade.mjs'); execFileSync('git', ['clone', '-q', w.src, two], { env, stdio: 'ignore' }); await put(two, '我的.txt', '乙\n');
  const [k] = await keep([{ dir: two, slug: 'x/y', sha: g(two, 'rev-parse', 'HEAD') }], w.home, 1); assert.match(k.files[0].copy, /repo-1/);
});

test('收尾：勾了「每步先问」的不起 Agent；记成失败、还欠着几步的不当做完；旧数据放不回去也把服务起回来、说清', async t => {
  const w = await world(t), data = path.join(w.top, 'data'), was = process.env.CATBOX_DATA; process.env.CATBOX_DATA = data; t.after(() => { if (was === undefined) delete process.env.CATBOX_DATA; else process.env.CATBOX_DATA = was; process.exitCode = 0; });
  await mkdir(data); await w.start([{ id: 'claude' }]); await run({ ...w, next: async () => {}, runner: agent(w, async () => { await merge(w.root); return { status: 'ok', after: ['看一眼'] }; }) });
  await writeFile(path.join(data, 'agents.json'), '{"askBeforeAct":true}'); let asked = 0; const go = () => finish({ ...w, start: async () => 0, check: async () => '', shell: async () => {}, runner: async () => { asked++; } });
  await go(); assert.equal(asked, 0); assert.deepEqual([(await readState(w.home)).phase, JSON.parse(await text(runFile(w.home))).phase], ['owed', 'app']); assert.match(JSON.parse(await text(runFile(w.home))).error, /每步先问/);
  await writeFile(path.join(data, 'agents.json'), '{}'); await setState(w.home, { phase: 'failed', settled: 'stuck' }); await go(); assert.equal(asked, 0); assert.match(JSON.parse(await text(runFile(w.home))).error, /看一眼/); assert.equal((await readState(w.home)).phase, 'owed');
  // 手动退：旧份放不回去（占位的是个目录）
  await mkdir(path.join(w.home, 'before-uid')); await writeFile(path.join(w.home, 'before-uid', 'chats.json'), '{"旧":1}'); await writeFile(path.join(w.home, 'before-uid', 'seen.json'), '{}'); await writeFile(path.join(w.home, 'chats.json'), '{"新":1}'); await mkdir(path.join(w.home, 'seen.json'));
  const calls = []; await back({ root: w.root, home: w.home, to: 'v0.0.9', start: async a => { calls.push(a[0]); } }); assert.deepEqual(calls, ['stop', 'restart']); assert.equal(await text(w.home, 'before-back', 'chats.json'), '{"新":1}', '退之前的留着'); assert.equal(await text(w.home, 'chats.json'), '{"旧":1}', '一份放不了不耽误别的'); assert.equal(existsSync(path.join(w.home, 'before-uid', 'seen.json')), true);
});

test('手动退回一版（back）：停服务、退代码、放回那版读得懂的数据再起来，退掉的留成分支；有没提交的改动不动', async t => {
  const w = await world(t); t.after(() => { delete process.env.CATBOX_DATA; }); process.env.CATBOX_DATA = w.home; const was = g(w.root, 'rev-parse', 'HEAD'); g(w.root, 'fetch', '-q', 'origin', 'tag', 'v0.0.10'); g(w.root, 'merge', '-q', 'v0.0.10'); await put(w.home, 'seen.json', '新'); await put(w.home, 'before-uid/seen.json', '旧'); const starts = [], start = async a => { starts.push(a[0]); return 0; };
  await put(w.root, 'platform/a.txt', '改着\n'); await assert.rejects(back({ ...w, to: was, start }), /有本地改动/); g(w.root, 'checkout', '-q', '--', '.'); await assert.rejects(back({ ...w, to: 'nope', start }), /没有这个提交/); assert.deepEqual(starts, []);
  const branch = await back({ ...w, to: was, start }); assert.deepEqual(starts, ['stop', 'restart']); assert.equal(g(w.root, 'rev-parse', 'HEAD'), was); assert.equal(await text(w.home, 'seen.json'), '旧'); assert.equal(g(w.root, 'show', `${branch}:platform/a.txt`), 'two');
});

test('退回到不认无痕另存的旧版：无痕对话的条目合回老清单、位置不变，运行目录那份留底', async t => {
  const w = await world(t); t.after(() => { delete process.env.CATBOX_DATA; }); const data = process.env.CATBOX_DATA = path.join(w.top, 'data'); await mkdir(data);
  const was = g(w.root, 'rev-parse', 'HEAD'); g(w.root, 'fetch', '-q', 'origin', 'tag', 'v0.0.10'); g(w.root, 'merge', '-q', 'v0.0.10');
  const j = (dir, f, v) => put(dir, f, JSON.stringify(v)), up = path.join(w.top, 'chats', 'a');
  await j(data, 'roots.json', [{ id: 'a', dir: up }, { id: 'b', dir: 'chats/b' }]); await j(w.home, 'hidden-roots.json', [{ id: 's', dir: 'chats/s', after: 'a' }]);
  await j(data, 'pins.json', { ids: ['b'] }); await j(w.home, 'hidden-pins.json', { ids: [{ id: 's', after: '' }] });
  await j(up, 'catbox.json', { name: '甲', children: [{ id: 'k' }] }); await j(up, '.catbox/chat.json', { id: 'a', order: ['k'] }); await j(w.home, 'hidden-children.json', { u1: { dir: up, children: [{ id: 'h', after: 'k' }], order: [{ id: 'h', after: '' }] } });
  await back({ ...w, to: was, start: async () => 0 });
  const read = async (...a) => JSON.parse(await text(...a));
  assert.deepEqual(await read(data, 'roots.json'), [{ id: 'a', dir: up }, { id: 's', dir: 'chats/s' }, { id: 'b', dir: 'chats/b' }]); assert.deepEqual(await read(data, 'pins.json'), { ids: ['s', 'b'] });
  assert.deepEqual(await read(up, 'catbox.json'), { name: '甲', children: [{ id: 'k' }, { id: 'h' }] }); assert.deepEqual((await read(up, '.catbox/chat.json')).order, ['h', 'k']);
  assert.deepEqual(['hidden-roots.json', 'hidden-pins.json', 'hidden-children.json'].map(f => [existsSync(path.join(w.home, f)), existsSync(path.join(w.home, 'before-back', f))]), Array(3).fill([false, true]));
});

test('管更新的进程被杀、Agent 还在后台：再点一次先收掉它，不会两个一起改', async t => {
  const w = await world(t), kid = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', detached: process.platform !== 'win32' }), gone = new Promise(r => kid.on('exit', r)); t.after(() => kid.kill('SIGKILL'));
  await w.start([{ id: 'claude' }]); await setState(w.home, { handPid: kid.pid, handPidAt: Date.now() });
  await run({ ...w, next: async () => {}, runner: agent(w, async () => { await gone; await merge(w.root); return { status: 'ok' }; }) });
  assert.equal((await readState(w.home)).phase, 'wait');
});

test('设置 › 通用：写明由谁来更新；更新时看得到做到哪和方案；要用户定的写出来；手机宽度中英文都不撑破', { skip: browser ? false : '这台机器没装 Playwright' }, async t => {
  const w = await world(t); await writeFile(path.join(w.home, 'roots.json'), '[]');
  const box = createCatbox({ home: w.home, selfDir: plat, catboxDir: path.join(w.top, 'nest'), templatesDir: path.join(w.top, 'templates'), agentOptions: { models: async () => ({}) }, selfUpdateOptions: { root: w.root } }); await createSelfUpdate({ root: w.root, home: w.home }).check(); await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${box.server.address().port}`, page = await browser.newPage({ viewport: { width: 320, height: 700 } }); page.setDefaultTimeout(10000);
  try {
    await fetch(`${base}/api/agents`, { method: 'POST', headers: { 'X-Catbox': '1', 'Content-Type': 'application/json' }, body: '{"askBeforeAct":true}' });
    const real = await (await fetch(`${base}/api/update`)).json(); assert.deepEqual([real.available, real.hand], [true, ''], '选了每步先问的：不起没人看着的 Agent'); let v = { ...real, hand: 'Claude' }; await page.route('**/api/update', r => r.fulfill({ json: v })); const ver = page.locator('#self-version'), open = lang => page.goto(`${base}/raw/catbox/tabs/settings/index.html?lang=${lang}#general`), fits = async () => assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    for (const [lang, re] of [['zh', /更新由它来做：Claude。先查清.*不停下来问权限/], ['en', /Updated by Claude\. It checks/]]) { await open(lang); await ver.getByText('Claude').waitFor(); assert.match(await ver.textContent(), re); await fits(); }
    await mkdir(w.up, { recursive: true }); await writeFile(path.join(w.up, 'plan.md'), '# 方案\n1. 换代码'); await writeFile(path.join(w.up, 'progress.txt'), '查现状\n正在合代码\n');
    await setState(w.home, { phase: 'agent', hands: [{ id: 'claude' }], hand: { id: 'claude' }, pid: process.pid, pidAt: Date.now() }); v = await (await fetch(`${base}/api/update`)).json(); assert.deepEqual([v.running, v.upgrade.step, v.error], [true, '正在合代码', '']);
    await open('zh'); await ver.getByText('正在合代码').waitFor(); assert.equal(await ver.getByRole('button').count(), 0); await ver.getByText('看升级方案').click(); await ver.locator('.selfplan ol li', { hasText: '换代码' }).waitFor(); await fits();
    v = { ...v, running: false, ask: true, error: '留你的还是用新版的？', upgrade: { ...v.upgrade, active: false, phase: 'ask' } }; await open('zh'); await ver.getByText('要你定一件事').waitFor(); assert.match(await ver.textContent(), /留你的还是用新版的/); assert.equal(await ver.getByText('更新失败').count(), 0);
  } finally { await page.close(); box.tokens.close(); box.server.closeAllConnections?.(); box.server.close(); }
});

test('重启后的几步没做成：不说成功，留着能重试；有一个数据文件放不回去，代码照退、照样重启、说清是哪个', async t => {
  const w = await world(t); t.after(() => { process.exitCode = 0; }); const upgrade = async (extra = async () => {}) => { await w.start([{ id: 'claude' }]); await run({ ...w, next: async () => {}, runner: agent(w, async () => { await merge(w.root); await extra(); return { status: 'ok', after: ['装依赖'] }; }) }); }, last = async () => JSON.parse(await text(runFile(w.home))), up = createSelfUpdate({ root: w.root, home: w.home });
  await upgrade(); await finish({ ...w, start: async () => 0, check: async () => '', shell: async ({ done }) => done(), runner: async () => { throw new Error('没登录'); } });
  let f = await last(); assert.equal(f.phase, 'app'); assert.match(f.error, /重启以后的几步没做完/); assert.match((await up.view()).appOld, /没做完/); assert.deepEqual((await readState(w.home)).after, ['装依赖']);
  await writeFile(runFile(w.home), JSON.stringify({ ...f, phase: 'applied', appOnly: true })); await up.takeFinish(); await finish({ ...w, start: async () => assert.fail('不用再重启'), check: async () => '', shell: async ({ done }) => done(), runner: agent(w, async () => ({ status: 'ok' })) }); assert.equal((await last()).phase, 'done');
  await release(w.src, 'v0.0.11', { 'b.txt': 'b\n' }); await w.start([{ id: 'claude' }]); const head = g(w.root, 'rev-parse', 'HEAD'), starts = []; let bad = '打不开';
  await run({ ...w, next: async () => {}, runner: agent(w, async () => { g(w.root, 'merge', '-q', '--no-edit', 'v0.0.11'); await writeFile(path.join(w.up, 'moved.json'), JSON.stringify([{ from: path.join(w.top, 'x.md'), copy: path.join(w.up, 'backup', '没有.md') }])); return { status: 'ok' }; }) });
  await finish({ ...w, start: async a => { starts.push(a[0]); if (a[0] === 'restart') bad = ''; return 0; }, check: async () => bad, shell: async () => {}, runner: agent(w, async () => null) });
  assert.deepEqual(starts, ['all', 'restart']); assert.equal(g(w.root, 'rev-parse', 'HEAD'), head); assert.match((await last()).error, /已经自动退回.*没放回去：.*x\.md/);
});
