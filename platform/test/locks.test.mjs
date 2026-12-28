// 独享资源的锁（core/locks.mjs）：先来先轮、放了轮下一个、占着的进程没了自动放、排队的不来问了去掉、在等的对话算后台忙；
// 脚本用的 withLock 排队等、做完放，连不上平台直接做
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLocks } from '../core/locks.mjs';
import { lockResources, parseAdb } from '../core/lock-resources.mjs';
import { holdLock, withLock } from '../lib/lock-client.mjs';
import { lockName, parse, targets } from '../bin/adb-lock.mjs';
import { AGENT_PATH } from '../lib/agent/proc.mjs';
import { execFile, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import http from 'node:http';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { busyInBackground, waitingOf } from '../core/waiting.mjs';

const HUMAN = fileURLToPath(new URL('../../skills/mac-computer-use/scripts/human', import.meta.url));

// 可控的时钟和定时：不真等
function fake() {
  let t = 1000, ticks = [];
  return { now: () => t, add: ms => { t += ms; }, every: fn => { ticks.push(fn); return { unref() {} }; }, stop: () => { ticks = []; }, later: () => 0, cancel: () => {}, tick: () => ticks.forEach(f => f()) };
}

test('锁：第一个拿到，后来的排队并知道谁占着、前面几个；放了轮到下一个；强制放开也轮', async () => {
  const c = fake(), dead = new Set();
  const locks = createLocks({ alive: pid => !dead.has(pid), now: c.now, every: c.every, stop: c.stop, later: c.later, cancel: c.cancel });
  const a = await locks.take({ name: 'windows', chat: 'a', what: '换装', pid: 1 });
  assert.equal(a.ok, true);
  const b = await locks.take({ name: 'windows', chat: 'b', what: '跑测试', pid: 2 });
  const d = await locks.take({ name: 'windows', chat: 'd', pid: 3 });
  assert.deepEqual([b.ok, b.ahead, b.holder.chat, b.holder.what, d.ahead], [false, 1, 'a', '换装', 2]);
  assert.deepEqual(locks.waits().map(w => w.chat), ['b', 'd'], '在等的对话');
  locks.give({ name: 'windows', ticket: a.ticket });
  assert.equal((await locks.take({ name: 'windows', chat: 'b', pid: 2, ticket: b.ticket })).ok, true, '放了轮到下一个');
  locks.give({ name: 'windows', force: true });
  assert.equal((await locks.take({ name: 'windows', chat: 'd', pid: 3, ticket: d.ticket })).ok, true, '强制放开也轮到下一个');
  locks.close();
});

test('锁：占着的进程没了自动放；排队的进程没了、或隔太久没再来问，从队里去掉', async () => {
  const c = fake(), dead = new Set();
  const locks = createLocks({ alive: pid => !dead.has(pid), now: c.now, every: c.every, stop: c.stop, later: c.later, cancel: c.cancel, staleMs: 60e3 });
  await locks.take({ name: 'adb:x', chat: 'a', pid: 1 });
  const b = await locks.take({ name: 'adb:x', chat: 'b', pid: 2 });
  const d = await locks.take({ name: 'adb:x', chat: 'd', pid: 3 });
  dead.add(1); dead.add(2);
  c.tick();
  assert.deepEqual(locks.list()[0].holder.chat, 'd', '占着的和排第一的进程都没了：轮到 d');
  const e = await locks.take({ name: 'adb:x', chat: 'e', pid: 4 });
  c.add(61e3); c.tick();
  assert.equal(locks.list()[0].queue.length, 0, 'e 一分钟没再来问：去掉');
  assert.equal(e.ok, false); assert.ok(b && d);
  dead.add(3); c.tick();
  assert.deepEqual(locks.list(), [], '都没了：锁也没了');
  locks.close();
});

test('锁：等着拿的请求在别人放锁那一刻就拿到，不用等到下一次来问', async () => {
  const c = fake();
  const locks = createLocks({ alive: () => true, now: c.now, every: c.every, stop: c.stop, later: c.later, cancel: c.cancel });
  const a = await locks.take({ name: 'windows', chat: 'a', pid: 1 });
  const pending = locks.take({ name: 'windows', chat: 'b', pid: 2, wait: 25000 });
  locks.give({ name: 'windows', ticket: a.ticket });
  assert.equal((await pending).ok, true);
  locks.close();
});

test('锁：排队会通知资源页，只读查询不抢先授锁，清扫后唤醒等待请求', async () => {
  const c = fake(), dead = new Set();
  let changes = 0, cancelWait;
  const locks = createLocks({ ...c, alive: pid => !dead.has(pid), onChange: () => changes++, later: fn => { cancelWait = fn; } });
  try {
    await locks.take({ name: 'windows', chat: 'a', pid: 1 });
    const pending = locks.take({ name: 'windows', chat: 'b', pid: 2, wait: 25000 });
    const queued = changes;
    dead.add(1);
    const holderBeforeTick = locks.list()[0].holder.chat;
    const waitingBeforeTick = locks.waits().map(e => e.chat);
    c.tick();
    const afterTick = changes;
    cancelWait();
    assert.equal(queued, 2);
    assert.equal(holderBeforeTick, 'a');
    assert.deepEqual(waitingBeforeTick, ['b']);
    assert.equal(afterTick, 3);
    assert.equal((await pending).ok, true);
  } finally { locks.close(); }
});

test('在等资源的对话：左栏算后台忙，任务里列出等的是谁占着的哪个资源', () => {
  const waits = [{ chat: 'b', name: 'windows', holder: { chat: 'a', what: '换装' } }];
  assert.ok(busyInBackground([], {}, waits).has('b'));
  assert.deepEqual(waitingOf([], 'b', {}, waits), [{ kind: 'lock', name: 'windows', task: 'a · 换装', chat: 'a' }]);
  assert.deepEqual(waitingOf([], 'a', {}, waits), []);
});

test('withLock：有人占着就排队、说一声谁占着，轮到了做、做完放；连不上平台直接做', async () => {
  const c = fake();
  const locks = createLocks({ alive: () => true, now: c.now, every: c.every, stop: c.stop, later: c.later, cancel: c.cancel });
  const fetchImpl = async (url, { body }) => {
    // 不挂着等：立即回「还没轮到」，排队的提示和接着问的那一轮由测试一步步走
    const b = JSON.parse(body), r = url.endsWith('/take') ? await locks.take({ ...b, wait: 0 }) : locks.give(b);
    return { ok: true, json: async () => r };
  };
  const first = await locks.take({ name: 'windows', chat: 'a', what: '换装', pid: 1 });
  const said = [], order = [];
  const job = withLock('windows', '跑测试', async () => { order.push('做'); return 7; }, { fetchImpl, chat: 'b', say: m => { said.push(m); if (said.length === 1) locks.give({ name: 'windows', ticket: first.ticket }); } });
  assert.equal(await job, 7);
  assert.deepEqual(order, ['做']);
  assert.match(said[0], /等「windows」：a 在换装/);
  assert.deepEqual(locks.list(), [], '做完放了');
  assert.equal(await withLock('windows', 'x', async () => 'ran', { fetchImpl: async () => { throw new Error('连不上'); } }), 'ran');
  locks.close();
});

test('资源列表：默认含本机主浏览器 chrome，adb 连着的手机按型号、模拟器按编号，没授权或离线的不列', async () => {
  const out = parseAdb('List of devices attached\nABC123  device usb:1 product:x model:Pixel_7_Pro device:y\nemulator-5554  device product:sdk\nZZZ  unauthorized usb:2\n');
  assert.deepEqual(out, [
    { name: 'adb:ABC123', label: 'Pixel 7 Pro', kind: 'phone' },
    { name: 'adb:emulator-5554', label: '模拟器 5554', kind: 'emulator' },
  ]);
  const res = await lockResources({ home: '/nonexistent-catbox-home', adb: async () => out });
  assert.deepEqual(res[0], { name: 'chrome', label: '主浏览器', note: 'Chrome', kind: 'browser' });
  assert.deepEqual(res[1], { name: 'screen', label: '电脑屏幕', note: '键鼠与前台窗口', kind: 'screen' });
  assert.equal(res.length, 4);
});

test('多资源锁防死锁：全有或全无（申请不到全不锁），并发交叉顺序不死锁，放锁整票释放', async () => {
  const c = fake();
  const locks = createLocks({ alive: () => true, now: c.now, every: c.every, stop: c.stop, later: c.later, cancel: c.cancel });
  // B 被占用、A 空闲
  const holdB = await locks.take({ name: 'B', chat: 'h', what: '占着B', pid: 1 });
  assert.equal(holdB.ok, true);
  // 申请 [A, B]：因 B 被占，必须一个都不锁（A 仍空闲）
  const wantAB = await locks.take({ names: ['A', 'B'], chat: 'ab', what: '要AB', pid: 2 });
  assert.equal(wantAB.ok, false);
  assert.equal(locks.list().find(x => x.name === 'A')?.holder, null, '申请不到 AB 时绝不锁住空闲的 A');
  // 别人此时可以立刻拿到空闲的 A
  const holdA = await locks.take({ name: 'A', chat: 'onlyA', what: '单用A', pid: 3 });
  assert.equal(holdA.ok, true, '未被锁住的 A 可被别人立刻拿到');
  // 先放 B：A 仍被占着，ab 还是拿不到（仍不锁 B）
  locks.give({ ticket: holdB.ticket });
  assert.equal(locks.list().find(x => x.name === 'B')?.holder, null, '只放了 B 而 A 仍被占时，不锁 B');
  // 再放 A：A 和 B 同时空闲，ab 立刻一次性原子拿到两把锁
  locks.give({ ticket: holdA.ticket });
  const gotAB = await locks.take({ names: ['A', 'B'], chat: 'ab', pid: 2, ticket: wantAB.ticket });
  assert.equal(gotAB.ok, true);
  assert.deepEqual(gotAB.names, ['A', 'B']);
  // 另一方以相反顺序 [B, A] 申请：排队等，不死锁；ab 放锁后立刻拿到两把锁
  const pendingBA = locks.take({ names: ['B', 'A'], chat: 'ba', pid: 4, wait: 25000 });
  locks.give({ ticket: gotAB.ticket });
  const gotBA = await pendingBA;
  assert.equal(gotBA.ok, true);
  assert.deepEqual(gotBA.names, ['A', 'B']);
  // 强制放开其中一个资源时，同一票持有的全部资源一并放开
  locks.give({ name: 'A', force: true });
  assert.deepEqual(locks.list(), [], '强制放开整票释放');
  locks.close();
});

test('多资源锁防死锁：同一进程已持锁再申请其他锁时直接拒绝', async () => {
  const c = fake();
  const locks = createLocks({ alive: () => true, now: c.now, every: c.every, stop: c.stop, later: c.later, cancel: c.cancel });
  const holdA = await locks.take({ name: 'A', chat: 'a', pid: 10 });
  assert.equal(holdA.ok, true);
  await assert.rejects(
    () => locks.take({ name: 'B', chat: 'a', pid: 10 }),
    /已持有其他资源锁/,
    '禁止拿着 A 再申请 B',
  );
  // withLock 遇到 HTTP 400 拒绝时必须抛错，不能静默绕过锁执行
  const fetch400 = async (url, { body }) => {
    try {
      const b = JSON.parse(body), r = url.endsWith('/take') ? await locks.take({ ...b, wait: 0 }) : locks.give(b);
      return { ok: true, status: 200, json: async () => r };
    } catch (e) {
      return { ok: false, status: 400, json: async () => ({ error: e.message }) };
    }
  };
  await assert.rejects(
    () => withLock('B', '嵌套拿B', async () => 'bad', { fetchImpl: fetch400, chat: 'a', pid: 10 }),
    /已持有其他资源锁/,
  );
  locks.give({ ticket: holdA.ticket });
  locks.close();
});

test('锁：同一段对话拿着一把时，别的进程再申另一把也拒绝并说清占着什么；同一样照常排队；按对话占的手机、屏幕不受影响', async () => {
  const c = fake();
  const locks = createLocks({ alive: () => true, now: c.now, every: c.every, stop: c.stop, later: c.later, cancel: c.cancel });
  const a = await locks.take({ name: 'windows', chat: 'a', what: '跑测试', pid: 10 });
  await assert.rejects(() => locks.take({ name: 'chrome', chat: 'a', pid: 11 }), /这段对话已持有其他资源锁「windows」（跑测试）.*「chrome」.*一次申完/);
  await assert.rejects(() => locks.take({ names: ['chrome', 'windows'], chat: 'a', pid: 11 }), /不能再单独申「chrome」/);
  assert.equal(locks.list().find(x => x.name === 'chrome'), undefined, '拒绝的不留在队里');
  assert.equal((await locks.take({ name: 'chrome', chat: 'b', pid: 12 })).ok, true, '别的对话照常拿');
  const again = await locks.take({ name: 'windows', chat: 'a', pid: 13 });
  assert.equal(again.ok, false, '同一样东西：另一条命令排队');
  // 对话里敲 adb、动键鼠：有时限、会自己放，照常
  assert.equal((await locks.take({ name: 'adb:x', chat: 'a', what: 'adb', pid: 14, hold: true })).ok, true);
  assert.equal((await locks.take({ name: 'screen', chat: 'a', what: '点', pid: 15, hold: true })).ok, true);
  locks.give({ ticket: a.ticket });
  assert.equal((await locks.take({ name: 'windows', chat: 'a', pid: 13, ticket: again.ticket })).ok, true);
  locks.give({ ticket: again.ticket });
  // 只是按对话占着手机：装机脚本、实机测试照常拿
  const inst = await locks.take({ name: 'adb:x', chat: 'a', what: '装机', pid: 16 });
  assert.equal(inst.ok, true);
  locks.give({ ticket: inst.ticket });
  assert.equal((await locks.take({ name: 'windows', chat: 'a', pid: 17 })).ok, true);
  // 没报对话的只认进程，互不相干的命令行不串
  assert.equal((await locks.take({ name: 'm', pid: 20 })).ok, true);
  assert.equal((await locks.take({ name: 'n', pid: 21 })).ok, true);
  await assert.rejects(() => locks.take({ name: 'o', pid: 20 }), /这个进程已持有/);
  locks.close();
});

test('bin/lock：嵌套着再拿另一样退出 75 且里面的命令不跑；嵌套同一样、一次申两样照常；装机脚本在外层锁里照常', async () => {
  const locks = createLocks();
  const server = http.createServer(async (req, res) => {
    let b = ''; for await (const d of req) b += d;
    await locks.handle({ req, url: new URL(req.url, 'http://x'), body: async () => JSON.parse(b || '{}'), send: (s, v) => { res.writeHead(s, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(v)); } });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  try {
    const LOCK = fileURLToPath(new URL('../bin/lock.mjs', import.meta.url)), node = process.execPath;
    const env = { ...process.env, CATBOX_EDIT_ID: 'me', CATBOX_LOCK_API: '', CATBOX_LOCK_HELD: '', CATBOX_API: `http://127.0.0.1:${server.address().port}` };
    const run = args => new Promise(r => execFile(node, [LOCK, ...args], { env }, (e, out, err) => r({ code: e?.code ?? 0, out, err })));
    const say = [node, '-e', 'console.log("做了")'];
    const bad = await run(['A', '--', node, LOCK, 'B', '--', ...say]);
    assert.equal(bad.code, 75); assert.equal(bad.out, ''); assert.match(bad.err, /已持有其他资源锁「A」/); assert.doesNotMatch(bad.err, /at /, '不露堆栈');
    assert.match((await run(['A', '--', node, LOCK, 'A', '--', ...say])).out, /做了/);
    assert.match((await run(['A', 'B', '--', node, LOCK, 'B', '--', ...say])).out, /做了/);
    assert.deepEqual(locks.list(), [], '跑完都放了');
  } finally { locks.close(); server.close(); }
});

test('withLock 多资源：一次传数组同时申请，全部拿到后执行并一并释放', async () => {
  const c = fake();
  const locks = createLocks({ alive: () => true, now: c.now, every: c.every, stop: c.stop, later: c.later, cancel: c.cancel });
  const fetchImpl = async (url, { body }) => {
    const b = JSON.parse(body), r = url.endsWith('/take') ? await locks.take({ ...b, wait: 0 }) : locks.give(b);
    return { ok: true, status: 200, json: async () => r };
  };
  const first = await locks.take({ name: 'chrome', chat: 'a', what: '发帖', pid: 1 });
  const said = [];
  const res = await withLock(['chrome', 'windows'], '联调', async () => {
    assert.deepEqual(locks.list().map(x => [x.name, x.holder.chat]).sort(), [['chrome', 'b'], ['windows', 'b']]);
    return 'ok';
  }, { fetchImpl, chat: 'b', pid: 2, say: m => { said.push(m); if (said.length === 1) locks.give({ ticket: first.ticket }); } });
  assert.equal(res, 'ok');
  assert.match(said[0], /等「chrome, windows」：a 在发帖/);
  assert.deepEqual(locks.list(), [], '做完两把锁一起放了');
  locks.close();
});

test('手机按对话占：接着用不用再拿、自己的脚本照常能拿、别人排队；说完话一分钟没用放、忙着十分钟没用放；能提前放', async () => {
  const c = fake(), busy = new Set(['a']);
  const locks = createLocks({ alive: pid => pid !== 99, now: c.now, every: c.every, stop: c.stop, later: c.later, cancel: c.cancel, chatBusy: async id => busy.has(id) });
  const hold = (chat, x = {}) => locks.take({ name: 'adb:p', chat, what: 'adb shell', pid: 99, hold: true, ...x });
  const who = () => locks.list()[0]?.holder?.chat;
  const settle = async () => { c.tick(); await new Promise(r => setImmediate(r)); };
  assert.equal((await locks.take({ name: 'adb:p', chat: 'a', pid: 1, hold: true })).ok, true);
  await settle();
  assert.equal(who(), 'a', '起它的那条命令跑完了也还占着');
  assert.equal((await hold('a')).ok, true);
  const b = await locks.take({ name: 'adb:p', chat: 'b', pid: 2 });
  assert.deepEqual([b.ok, b.holder.chat], [false, 'a']);
  const own = await locks.take({ name: 'adb:p', chat: 'a', what: '装安卓 App', pid: 3 });
  assert.equal(own.ok, true, '自己的装机脚本不用等自己');
  locks.give({ name: 'adb:p', ticket: own.ticket });
  assert.equal(who(), 'a', '脚本用完还给这段对话，排队的插不进来');
  c.add(5 * 60e3); await locks.take({ name: 'adb:p', chat: 'b', pid: 2, ticket: b.ticket }); await settle();
  assert.equal(who(), 'a', '还在忙：五分钟没用不放');
  c.add(5 * 60e3 + 1); const later = await locks.take({ name: 'adb:p', chat: 'b', pid: 2, ticket: b.ticket }); await settle();
  assert.equal(who(), 'b', '忙着但十分钟没用：放给排队的');
  locks.give({ name: 'adb:p', ticket: later.ticket });
  busy.clear(); await locks.take({ name: 'adb:p', chat: 'a', pid: 4, hold: true });
  c.add(59e3); await settle(); assert.equal(who(), 'a');
  c.add(2e3); await settle(); assert.equal(who(), undefined, '说完话一分钟没用：放');
  await locks.take({ name: 'adb:p', chat: 'a', pid: 4, hold: true });
  locks.give({ name: 'adb:p', chat: 'b', hold: true }); assert.equal(who(), 'a', '别人放不掉');
  locks.give({ name: 'adb:p', chat: 'a', hold: true }); assert.equal(who(), undefined, '用完提前放');
  await locks.take({ name: 'adb:p', chat: 'a', pid: 4, hold: true });
  await locks.take({ name: 'adb:p', chat: 'a', pid: 3 });
  locks.give({ name: 'adb:p', force: true }); assert.equal(who(), undefined, '强制放开连底下那层一起');
  locks.close();
});

test('对话里敲的 adb 命令：认得出要占哪台、哪些只读放行', () => {
  assert.deepEqual([parse(['-s', 'X', 'shell', 'input', 'tap']), parse(['shell', 'getprop', 'a']).free, parse(['devices']).free, parse(['-e', 'install', 'a.apk']).free], [{ serial: 'X', tid: '', how: '', sub: 'shell input tap', free: false, all: false }, true, true, false]);
  const two = 'List of devices attached\nP1\tdevice usb:1 transport_id:3\nemulator-5554\tdevice transport_id:4\n', air = `${two}adb-AB12 (2)._adb-tls-connect._tcp device transport_id:5\n10.0.0.2:5555 device transport_id:6\n`;
  const go = (line, text = two) => { const g = parse(line.split(' ')); return g.free ? '放行' : targets(g, text).join(','); };
  assert.deepEqual([go('shell ls'), go('-e shell ls'), go('-d shell ls'), go('shell ls', 'List\nP1 device usb:1'), go('-t 4 shell ls'), go('--one-device P1 shell ls')], ['', 'emulator-5554', 'P1', 'P1', 'emulator-5554', 'P1']);
  assert.deepEqual([go('-s X wait-for-device install a.apk'), go('-s X wait-for-device'), go('-s X shell getprop ro.a'), go('-s X shell getprop a; input tap 1 1'), go('-s X shell getprop a && ls')], ['X', '放行', '放行', 'X', 'X'], '接在后面的命令也要占');
  assert.deepEqual([go('kill-server', air), go('disconnect', air), go('disconnect 10.0.0.2', air)], ['P1,emulator-5554,adb-AB12 (2)._adb-tls-connect._tcp,10.0.0.2:5555', 'adb-AB12 (2)._adb-tls-connect._tcp,10.0.0.2:5555', '10.0.0.2:5555'], '会断掉别人手机的要先占住那几台');
  assert.match(lockName('adb-AB12 (2)._adb-tls-connect._tcp'), /^[\w.:@-]{1,80}$/);
});

test('对话里敲 adb：自动占住再跑，别的对话占着就不跑、说清是谁；只读的、不在对话里的直接放行', { skip: process.platform === 'win32' && '假 adb 是 sh 脚本，Windows 上跑不了' }, async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'catbox-adb-')), locks = createLocks({});
  const srv = http.createServer(async (req, res) => { let b = ''; for await (const x of req) b += x; await locks.handle({ req, url: new URL(req.url, 'http://x'), body: async () => JSON.parse(b), send: (s, j) => { res.writeHead(s); res.end(JSON.stringify(j)); } }); });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  try {
    await writeFile(path.join(dir, 'adb'), '#!/bin/sh\necho "真 adb $*"\n', { mode: 0o755 });
    const run = (args, chat) => new Promise(r => execFile('adb', args, { env: { ...process.env, PATH: `${AGENT_PATH}:${dir}:${path.dirname(process.execPath)}:/usr/bin:/bin`, CATBOX_EDIT_ID: chat, CATBOX_API: `http://127.0.0.1:${srv.address().port}`, CATBOX_LOCK_API: '' } }, (e, out, err) => r({ code: e?.code || 0, out: out.trim(), err })));
    assert.deepEqual(await run(['-s', 'P1', 'shell', 'ls'], ''), { code: 0, out: '真 adb -s P1 shell ls', err: '' });
    assert.deepEqual(locks.list(), [], '不在对话里：不占');
    assert.equal((await run(['-s', 'P1', 'shell', 'input', 'tap'], 'a')).out, '真 adb -s P1 shell input tap');
    assert.deepEqual([locks.list()[0].name, locks.list()[0].holder.chat, locks.list()[0].holder.what], ['adb:P1', 'a', 'adb shell input tap']);
    assert.equal((await run(['-s', 'P1', 'shell', 'getprop'], 'b')).code, 0, '只读的不用等');
    const st = await holdLock('adb:P1', 'x', { api: `http://127.0.0.1:${srv.address().port}`, chat: 'b' });
    assert.deepEqual([st.ok, st.holder.chat, locks.list()[0].queue.length], [false, 'a', 0], '拿不到就从队里出来');
    assert.match((await holdLock('adb:坏 名', 'x', { api: `http://127.0.0.1:${srv.address().port}`, chat: 'b' })).refused, /资源名不对/, '平台不收的不能当连不上放行');
  } finally { locks.close(); srv.closeAllConnections(); srv.close(); await rm(dir, { recursive: true, force: true }); }
});

test('前台动键鼠的脚本：屏幕锁被别的对话占着就不做、退出 75、撤掉排队', { skip: (process.platform !== 'darwin' || !existsSync(HUMAN)) && '只在 Mac 上、带着这个技能时跑' }, async () => {
  const calls = [];
  const server = http.createServer((req, res) => { let body = ''; req.setEncoding('utf8'); req.on('data', c => { body += c; }); req.on('end', () => { calls.push([req.url, JSON.parse(body || '{}')]); res.end(JSON.stringify(req.url.endsWith('take') ? { ok: false, ticket: 't1', names: ['screen'] } : { ok: true })); }); });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const cache = await mkdtemp(path.join(tmpdir(), 'cb-human-'));
  try {
    const child = spawn(HUMAN, ['click', '1', '1'], { env: { ...process.env, CATBOX_EDIT_ID: 'me', CATBOX_CHAT_ID: 'me', CATBOX_LOCK_API: `http://127.0.0.1:${server.address().port}`, CATBOX_SCREEN_WAIT: '1', CATBOX_MAC_AX_CACHE: cache }, stdio: 'ignore' });
    assert.equal(await new Promise(r => child.on('close', r)), 75);
    assert.deepEqual(calls.map(c => c[0].split('/').pop()), ['take', 'take', 'give']);
    assert.equal(calls[1][1].ticket, 't1');
    assert.equal(calls[2][1].ticket, 't1');
  } finally { server.closeAllConnections(); server.close(); await rm(cache, { recursive: true, force: true }); }
});

test('withLock：主服务重启后干活的那头重新占上；外层已经拿着的里层不再排队', async () => {
  const fresh = () => { const c = fake(); return createLocks({ alive: () => true, now: c.now, every: c.every, stop: c.stop, later: c.later, cancel: c.cancel }); };
  let locks = fresh();
  const fetchImpl = async (url, { body }) => { const b = JSON.parse(body), r = url.endsWith('/take') ? await locks.take({ ...b, wait: 0 }) : locks.give(b); return { ok: true, json: async () => r }; };
  await withLock('windows', '长任务', async () => {
    locks.close(); locks = fresh();   // 重启：内存里的锁没了
    for (let i = 0; i < 200 && !locks.list().length; i++) await new Promise(r => setTimeout(r, 5));
    assert.equal(locks.list()[0]?.name, 'windows', '重新占上');
    assert.equal(await withLock('windows', '嵌套', async () => 'in', { fetchImpl, held: ['windows'] }), 'in');
  }, { fetchImpl, chat: 'a', beatMs: 5, held: [] });
  assert.deepEqual(locks.list(), [], '做完放的是新的那张票');
  locks.close();
});

test('锁：一次要几样的排在前面等久了，后来只要其中一样的不再插队；占着它等的那样的对话照常放行', async () => {
  const c = fake();
  const locks = createLocks({ ...c, alive: () => true });
  const a = await locks.take({ name: 'x', chat: 'a', pid: 1 });
  const both = await locks.take({ names: ['x', 'y'], chat: 'b', pid: 2 });
  const early = await locks.take({ name: 'y', chat: 'e', pid: 5 });
  assert.equal(early.ok, true, '刚排上时闲着的那样照常给别人');
  locks.give({ name: 'y', ticket: early.ticket });
  c.add(50e3); await locks.take({ names: ['x', 'y'], chat: 'b', pid: 2, ticket: both.ticket });
  c.add(11e3); await locks.take({ names: ['x', 'y'], chat: 'b', pid: 2, ticket: both.ticket });
  const late = await locks.take({ name: 'y', chat: 'd', pid: 3 });
  assert.deepEqual([both.ok, late.ok, late.ahead], [false, false, 1]);
  // a 占着 x，它再按对话占 y（敲 adb）不能排在等 x 的那个后面（互相等着）
  const own = await locks.take({ name: 'y', chat: 'a', pid: 4, hold: true });
  assert.equal(own.ok, true);
  locks.give({ name: 'y', chat: 'a', hold: true });
  assert.equal((await locks.take({ name: 'y', chat: 'd', pid: 3, ticket: late.ticket })).ok, false, '还是轮不到插队的');
  locks.give({ name: 'x', ticket: a.ticket });
  assert.equal((await locks.take({ names: ['x', 'y'], chat: 'b', pid: 2, ticket: both.ticket })).ok, true);
  locks.close();
});

test('带票号续排：只放行同对话另一进程续排同一资源；同进程或同对话申新资源无论是否带票号都拒绝', async () => {
  const make = () => createLocks({ ...fake(), alive: () => true }), locks = make(), other = make();
  await other.take({ name: 'windows', chat: 'a', pid: 1 });
  const { ticket } = await other.take({ name: 'windows', chat: 'a', pid: 2 });   // 先排上的同对话另一进程
  await locks.take({ name: 'windows', chat: 'a', pid: 1 });
  // 同对话另一进程带 ticket 续排同一资源（extra.length === 0）：放行排队
  const sameRes = await locks.take({ name: 'windows', chat: 'a', pid: 2, ticket });
  assert.deepEqual([sameRes.ok, sameRes.ahead], [false, 1]);
  // 同对话已持 windows，带 ticket 申新资源 chrome（!hold && extra.length）：拒绝
  await assert.rejects(() => locks.take({ name: 'chrome', chat: 'a', pid: 2, ticket }), /已持有/);
  // 同进程 pid=1 已持 windows，带 ticket 申同一资源或新资源：一律拒绝
  await assert.rejects(() => locks.take({ name: 'windows', chat: 'a', pid: 1, ticket }), /已持有/);
  await assert.rejects(() => locks.take({ name: 'chrome', chat: 'a', pid: 1, ticket }), /已持有/);
  locks.close(); other.close();
});

test('主服务重启：谁占着照旧认（进程没了的放掉），排队的那头等服务回来接着排，不抢着跑', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'catbox-locks-')), file = path.join(dir, 'locks.json');
  const dead = new Set();
  const fresh = () => createLocks({ ...fake(), alive: pid => !dead.has(pid), file });
  let locks = fresh(), down = false, missed = 0;
  const fetchImpl = async (url, { body }) => { await new Promise(r => setImmediate(r)); if (down) { missed++; throw new Error('连不上'); } const b = JSON.parse(body), r = url.endsWith('/take') ? await locks.take({ ...b, wait: 0 }) : locks.give(b); return { ok: true, json: async () => r }; };
  try {
    const a = await locks.take({ name: 'windows', chat: 'a', pid: 11 });
    await locks.take({ name: 'chrome', chat: 'gone', pid: 12 });
    let ran = false;
    const waiter = withLock('windows', '排队的', async () => { ran = true; }, { fetchImpl, chat: 'b', pid: 13, held: [], say: () => {}, retryMs: 2 });
    for (let i = 0; i < 200 && !locks.list()[0]?.queue.length; i++) await new Promise(r => setTimeout(r, 2));
    down = true; locks.close(); dead.add(12);
    locks = fresh();
    assert.deepEqual(locks.list().map(x => [x.name, x.holder.chat]), [['windows', 'a']]);
    down = false;
    for (let i = 0; i < 200 && !locks.list()[0]?.queue.length; i++) await new Promise(r => setTimeout(r, 2));
    assert.equal(ran, false, '占着的还没放');
    locks.give({ name: 'windows', ticket: a.ticket });
    await waiter;
    assert.equal(ran, true);
    assert.deepEqual(locks.list(), []);
    // 按对话占手机的那种也一样
    const x = await locks.take({ name: 'adb:x', chat: 'a', pid: 11, hold: true });
    const phone = holdLock('adb:x', '排队的', { chat: 'b', pid: 13, wait: 20000, fetchImpl, retryMs: 2 });
    for (let i = 0; i < 200 && !locks.list()[0]?.queue.length; i++) await new Promise(r => setTimeout(r, 2));
    down = true; missed = 0;
    for (let i = 0; i < 200 && !missed; i++) await new Promise(r => setTimeout(r, 2));
    assert.ok(missed, '排着队时问不到');
    down = false;
    locks.give({ name: 'adb:x', ticket: x.ticket });
    assert.equal((await phone)?.ok, true);
  } finally { locks.close(); await rm(dir, { recursive: true, force: true }); }
});

test('locks.json 不持久化 asking，重启恢复历史遗留 asking: true 时自动清理并可正常过期释放', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'catbox-locks-ask-')), file = path.join(dir, 'locks.json');
  const c = fake();
  const busyGate = Promise.withResolvers();
  let busyCalls = 0;
  let locks = createLocks({ ...c, alive: () => true, file, idleMs: 1000, holdMs: 60000, chatBusy: async () => { busyCalls++; return busyGate.promise; } });
  try {
    const got = await locks.take({ name: 'adb:p1', chat: 'a', pid: 1, hold: true });
    assert.equal(got.ok, true);
    c.add(1500);
    c.tick();
    assert.equal(busyCalls, 1, '触发一次 chatBusy 探测');
    // 探测挂起期间，磁盘文件不得包含 asking 字段
    const rawWhileAsking = JSON.parse(await readFile(file, 'utf8'));
    assert.equal('asking' in rawWhileAsking.entries[0], false, 'asking 仅存内存，不落盘');
    locks.close();

    // 模拟历史版本遗留的 asking: true 落盘文件
    rawWhileAsking.entries[0].asking = true;
    await writeFile(file, JSON.stringify(rawWhileAsking));
    let busyCalls2 = 0;
    locks = createLocks({ ...c, alive: () => true, file, idleMs: 1000, holdMs: 60000, chatBusy: async () => { busyCalls2++; return false; } });
    const cleaned = JSON.parse(await readFile(file, 'utf8'));
    assert.equal('asking' in cleaned.entries[0], false, '恢复时清理遗留 asking 字段');
    c.tick();
    await new Promise(r => setImmediate(r));
    assert.equal(busyCalls2, 1, '清理后可正常触发 chatBusy');
    assert.deepEqual(locks.list(), [], '空闲后正常过期释放');
  } finally { locks.close(); await rm(dir, { recursive: true, force: true }); }
});
