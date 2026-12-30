import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import net from 'node:net';
import { chmod, mkdtemp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { renameRetry } from '../lib/portable.mjs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { readJsonStrict, renameRetrySync } from '../lib/agent/jsonfile.mjs';
import { createDevices } from '../lib/devices.mjs';
import { createChats } from '../core/chats.mjs';
import { createRecycle } from '../core/recycle.mjs';
import { createGoogleAuth } from '../core/google-auth.mjs';
import { createTheme } from '../core/theme.mjs';
import { createAgents } from '../lib/agent/agents.mjs';
import { createSchedules } from '../core/schedules.mjs';
import { createDev, recordTestRun } from '../core/dev.mjs';
import { createPlatform } from '../lib/server.mjs';
import { createTools } from '../core/tools.mjs';
import { createLimits } from '../core/limits.mjs';
import { createBgResume, createTierWatchdog } from '../core/bg-resume.mjs';
import { createHostStore } from '../app/hosts.mjs';

test('数据：readJsonStrict 拒绝坏 JSON，renameRetrySync 在 EPERM/EBUSY 后重试成功', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'cb-dl-json-'));
  try {
    const missing = path.join(dir, 'none.json');
    assert.deepEqual(await readJsonStrict(missing, { ok: true }), { ok: true });
    const bad = path.join(dir, 'bad.json');
    await writeFile(bad, '{broken');
    await assert.rejects(() => readJsonStrict(bad, {}), { code: 'ECORRUPT' });

    let tries = 0;
    renameRetrySync('a', 'b', {
      doRename: () => {
        tries++;
        if (tries < 3) throw Object.assign(new Error('busy'), { code: tries === 1 ? 'EPERM' : 'EBUSY' });
      },
      wait: () => {},
    });
    assert.equal(tries, 3);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('数据：关键状态文件（devices/chats/recycle/google-auth/theme）损坏时绝不静默清空覆盖', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'cb-dl-corrupt-'));
  try {
    const broken = '{broken-json';

    // devices.json
    const devFile = path.join(dir, 'devices.json');
    await writeFile(devFile, broken);
    const devices = createDevices({ file: devFile });
    assert.deepEqual(await devices.list(), []);
    await assert.rejects(() => devices.setWeb({ enabled: true }), { code: 'ECORRUPT' });
    assert.equal(await readFile(devFile, 'utf8'), broken);

    // chats.json
    const chatFile = path.join(dir, 'chats.json');
    await writeFile(chatFile, broken);
    const chats = createChats({ file: chatFile, tree: { find: async () => null, trail: async () => [] }, agents: {} });
    await assert.rejects(() => chats.setAgent('demo', 'codex'), { code: 'ECORRUPT' });
    assert.equal(await readFile(chatFile, 'utf8'), broken);

    // archived/index.json（启动 sweep 绝不覆写损坏索引）
    const trashDir = path.join(dir, 'archived');
    await mkdir(trashDir, { recursive: true });
    const trashFile = path.join(trashDir, 'index.json');
    await writeFile(trashFile, broken);
    const recycle = createRecycle({ dir: trashDir, tree: { nodes: async () => [] }, talks: { all: async () => ({}) } });
    await assert.rejects(() => recycle.sweep(), { code: 'ECORRUPT' });
    assert.equal(await readFile(trashFile, 'utf8'), broken);

    // google tokens.json
    const gDir = path.join(dir, 'google');
    await mkdir(gDir, { recursive: true });
    const tokFile = path.join(gDir, 'tokens.json');
    await writeFile(tokFile, broken);
    const ga = createGoogleAuth({ dir: gDir });
    await assert.rejects(() => ga.add({ refresh_token: 'r1', scope: '' }), { code: 'ECORRUPT' });
    assert.equal(await readFile(tokFile, 'utf8'), broken);

    // theme.json（GET /i18n.js 不覆盖损坏文件）
    const themeFile = path.join(dir, 'theme.json');
    await writeFile(themeFile, broken);
    const { fileURLToPath } = await import('node:url');
    const theme = createTheme({ dataDir: dir, root: path.resolve(fileURLToPath(new URL('..', import.meta.url))) });
    let ended = '';
    await theme.handle({
      req: { method: 'GET', headers: { 'accept-language': 'en-US' } },
      res: { writeHead() {}, end(s) { ended = String(s); } },
      url: new URL('http://127.0.0.1:4500/i18n.js'),
      send() {},
      body: async () => ({}),
    });
    assert.match(ended, /CATBOX_LANG/);
    assert.equal(await readFile(themeFile, 'utf8'), broken);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('数据：devices.json 含畸形 hash 时 check 不崩且并发配对不丢设备', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'cb-dl-dev-'));
  try {
    const file = path.join(dir, 'devices.json');
    await writeFile(file, JSON.stringify({ devices: [{ id: 'bad', name: '坏条目', hash: 'short' }] }));
    const d = createDevices({ file });
    const c1 = d.newCode(), c2 = d.newCode();
    const [t1, t2] = await Promise.all([d.pair(c1, 'Phone A'), d.pair(c2, 'Phone B')]);
    assert.ok(t1 && t2);
    assert.ok(await d.check(t1), '坏 hash 条目不能令合法设备校验崩溃');
    assert.ok(await d.check(t2));
    assert.equal((await d.list()).length, 3);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('并发：agents.save / recordTestRun / schedules.toggle 与 prompt 并发启动不互相覆盖或重发', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'cb-dl-conc-'));
  try {
    // agents.save 串行不互盖
    // 读设置先扣着：每轮等事件循环把微任务跑空（能来读的都来了），再把扣着的一起放行——不串行的话两份一定读到同一版、后写的盖掉先写的
    let disk = { current: 'claude', overrides: {}, custom: [] };
    const held = [];
    const drive = async p => { let fin = false; p.then(() => { fin = true; }, () => { fin = true; }); while (!fin) { await new Promise(r => setImmediate(r)); held.splice(0).forEach(r => r()); } return p; };
    const agents = createAgents({
      store: {
        read: () => new Promise(r => held.push(r)).then(() => structuredClone(disk)),
        write: async v => { disk = structuredClone(v); },
      },
      has: () => true,
      models: async () => ({}),
    });
    await drive(Promise.all([agents.save({ window: 300000 }), agents.save({ askBeforeAct: true })]));
    assert.equal(disk.window, 300000);
    assert.equal(disk.askBeforeAct, true);

    // recordTestRun 串行不丢记录
    const testFile = path.join(dir, 'dev-tests.json');
    await Promise.all([
      recordTestRun(testFile, { at: 1, ok: true }),
      recordTestRun(testFile, { at: 2, ok: true }),
      recordTestRun(testFile, { at: 3, ok: true }),
    ]);
    const savedRuns = JSON.parse(await readFile(testFile, 'utf8')).runs;
    assert.equal(savedRuns.length, 3);

    // schedules：重复显式 id 去重、并发 toggle 不互盖、prompt 并发 start 只发一次
    const chatDir = path.join(dir, 'chat');
    await mkdir(path.join(chatDir, '.catbox'), { recursive: true });
    await writeFile(path.join(chatDir, '.catbox', 'schedules.json'), JSON.stringify([
      { id: 'dup', name: '任务一', when: '0 9 * * *', prompt: '一' },
      { id: 'dup', name: '任务二', when: '0 10 * * *', prompt: '二' },
    ]));
    // 开对话先扣着：两次 start 要么都走到开对话（重发了），要么后一次已经回「在跑」，到这一步再放行——先后由测试定，不靠毫秒
    let sends = 0, ensures = 0, letGo;
    const ensureGate = new Promise(r => { letGo = r; });
    const sched = createSchedules({
      home: dir,
      tree: {
        nodes: async () => [{ id: 'demo', name: '示例', dir: chatDir }],
        find: async id => (id === 'demo' ? { id: 'demo', name: '示例', dir: chatDir } : null),
      },
      chat: {
        ensure: async () => { ensures++; await ensureGate; return { ok: true, kind: 'chat' }; },
        term: async () => { sends++; return { ok: true }; },
      },
    });
    const list = await sched.list('demo');
    assert.deepEqual(list.map(x => x.id), ['dup', 'dup-2']);
    await Promise.all([sched.toggle('demo', 'dup', true), sched.toggle('demo', 'dup-2', true)]);
    const afterToggle = await sched.list('demo');
    assert.deepEqual(afterToggle.map(x => x.off), [true, true]);

    let settled = 0;
    const starts = [sched.start('demo', 'dup'), sched.start('demo', 'dup')];
    for (const p of starts) p.then(() => { settled++; }, () => { settled++; });
    for (const end = Date.now() + 10000; !(ensures >= 2 || settled >= 1);) { if (Date.now() > end) assert.fail('等不到：两次 start 都走到开对话、或后一次回「在跑」'); await new Promise(r => setImmediate(r)); }
    letGo();
    const [r1, r2] = await Promise.all(starts);
    assert.equal(sends, 1, '并发触发同一条 prompt 定时任务只应发送一次');
    assert.ok((r1.started && r2.running) || (r2.started && r1.running));

    // dev.mjs：重复显式 todo id 去重
    const todoFile = path.join(chatDir, '.catbox', 'todos.json');
    await writeFile(todoFile, JSON.stringify({ items: [{ id: 'same', text: '一' }, { id: 'same', text: '二' }] }));
    const dev = createDev({ home: dir, dataDir: dir, selfDir: dir, catboxDir: chatDir, todoFile, tree: { nodes: async () => [] } });
    let todoPayload = null;
    await dev.handle({
      req: { method: 'GET', headers: {} },
      res: null,
      url: new URL('http://127.0.0.1:4500/api/dev/todos?id=catbox'),
      send: (_, v) => { todoPayload = v; },
      body: async () => ({}),
    });
    assert.deepEqual((todoPayload.todos || todoPayload.items).map(x => x.id), ['same', 'same-2']);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('静态页文件没了：回 500 和一句通用的话，不是空的 200，也不露本机路径', async () => {
  const root = path.join(tmpdir(), 'catbox-no-such-root');
  const { server } = createPlatform({ devices: { check: async () => null }, term: async () => {}, root, pages: { '/x': 'x.html' } });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const was = console.error; console.error = () => {};
  try {
    const r = await fetch(`http://127.0.0.1:${server.address().port}/x`, { signal: AbortSignal.timeout(5000) });   // 以前出错的 Promise 没人接，请求一直挂着
    assert.equal(r.status, 500);
    const text = await r.text();
    assert.match(text, /服务出错了/);
    assert.doesNotMatch(text, /catbox-no-such-root|ENOENT/);
  } finally { console.error = was; server.close(); }
});

test('编码与生命周期：HTTP 请求体拆碎 UTF-8 中文不乱码；tools spawn 失败正常收尾；损坏状态容错', async () => {
  // UTF-8 分片测试（把一个 3 字节汉字拆在两个 TCP chunk 里发给 createPlatform）
  let gotBody = null;
  const { server } = createPlatform({
    devices: { check: async () => null },
    term: async () => {},
    handlers: [async ({ url, body, send }) => {
      if (url.pathname === '/api/echo') { gotBody = await body(); send(200, gotBody); return true; }
      return false;
    }],
    root: tmpdir(),
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const dir = await mkdtemp(path.join(tmpdir(), 'cb-dl-life-'));
  try {
    const port = server.address().port;
    const payload = Buffer.from(JSON.stringify({ msg: '中文猫窝测试' }), 'utf8');
    // 在第一个中文字符的 3 字节正中间切开
    const idx = payload.indexOf(0xe4);
    assert.ok(idx > 0);
    const rawResp = await new Promise((resolve, reject) => {
      const sock = net.connect(port, '127.0.0.1', () => {
        sock.write(`POST /api/echo HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nX-Catbox: 1\r\nContent-Type: application/json\r\nContent-Length: ${payload.length}\r\nConnection: close\r\n\r\n`);
        sock.write(payload.subarray(0, idx + 1));
        setTimeout(() => sock.end(payload.subarray(idx + 1)), 15);
      });
      const out = [];
      sock.on('data', d => out.push(d));
      sock.on('end', () => resolve(Buffer.concat(out).toString('utf8')));
      sock.on('error', reject);
    });
    assert.equal(gotBody?.msg, '中文猫窝测试');
    assert.ok(rawResp.includes('中文猫窝测试'));

    // tools.install：子进程 spawn 触发 error 时不悬挂、正确标记 failed
    const tools = createTools({
      registry: [{ id: 'fake', name: '假工具', use: '测试', bin: 'no-such-bin', managed: true, install: { mac: 'echo ok', linux: 'echo ok', win: 'echo ok' } }],
      toolsDir: path.join(dir, 'tools'),
      home: dir,
      run: () => {
        const em = new EventEmitter();
        setTimeout(() => em.emit('error', new Error('spawn ENOENT')), 5);
        return em;
      },
    });
    const inst = await tools.install('fake');
    assert.equal(await inst.done, false);

    // limits / bg-resume / hosts 损坏容错
    const badLim = path.join(dir, 'limit-waits.json');
    await writeFile(badLim, '{bad');
    const lim = createLimits({ chat: { term: async () => null }, agents: { onLimit: async () => ({ mode: 'wait', fallbacks: [] }) }, switcher: {}, store: {}, file: badLim });
    await lim.check();

    const badBg = path.join(dir, 'bg.json');
    await writeFile(badBg, '{bad');
    const bg = createBgResume({ file: badBg, gen: async () => 'g1', waitingAll: async () => ({}), send: async () => true });
    assert.deepEqual(await bg.tick(), []);
    const wd = createTierWatchdog({ file: badBg, busy: async () => false, waiting: async () => false, send: async () => true });
    assert.equal(await wd.tick(), false);

    const hostsFile = path.join(dir, 'hosts.json');
    await writeFile(hostsFile, JSON.stringify({ current: 'bad1', hosts: [{ id: 'bad1', origin: 'not a url', name: '' }] }));
    const hs = createHostStore({ file: hostsFile });
    assert.equal(hs.active().name, 'not a url');
  } finally {
    server.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('开发页未提交改动：中文文件名照原样显示，新文件和改过的文件行数都算得对', async () => {
  const { execFileSync } = await import('node:child_process');
  const dir = await mkdtemp(path.join(tmpdir(), 'catbox-cnfile-'));
  try {
    const g = (...a) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a]);
    g('init', '-q');
    await mkdir(path.join(dir, 'platform'), { recursive: true });
    await writeFile(path.join(dir, '说明.md'), '一\n');
    g('add', '-A'); g('commit', '-qm', 'init');
    await writeFile(path.join(dir, '说明.md'), '一\n二\n三\n');
    await writeFile(path.join(dir, '新笔记.md'), '甲\n乙\n');
    await writeFile(path.join(dir, '无换行.md'), '丙\n丁');
    const dev = createDev({ home: dir, dataDir: dir, selfDir: path.join(dir, 'platform'), tree: { nodes: async () => [] } });
    const list = (await dev.status()).uncommitted.list.map(x => [x.file, x.added]).sort();
    assert.deepEqual(list, [['新笔记.md', 2], ['无换行.md', 2], ['说明.md', 2]]);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

// 临时搭一段对话「记录」和它的归档：fail.putBack 为真时会话记录放不回，时间由 now.at 拨
async function recycleBed(t) {
  const { createTree } = await import('../core/tree.mjs');
  const top = await mkdtemp(path.join(tmpdir(), 'cb-dl-recycle-'));
  t.after(() => rm(top, { recursive: true, force: true }));
  const chatsDir = path.join(top, 'chats'), data = path.join(chatsDir, '.catbox'), rootsFile = path.join(data, 'roots.json'), dir = path.join(data, 'archived'), index = path.join(dir, 'index.json');
  const chat = path.join(chatsDir, '记录');
  await mkdir(path.join(chat, '.catbox'), { recursive: true });
  await writeFile(path.join(chat, '.catbox', 'chat.json'), JSON.stringify({ id: 'note' }));
  await mkdir(data, { recursive: true });
  const roots = JSON.stringify([{ id: 'note', dir: chat }]);
  await writeFile(rootsFile, roots);
  const tree = createTree({ rootsFile, chatsDir, trash: dir, self: { id: 'catbox', name: '猫窝', dir: path.join(top, 'nest') } });
  const fail = { putBack: false }, now = { at: Date.now() };
  const book = { note: { native: 'x' } }, reports = [];
  const talks = { all: async () => ({ ...book }), forget: async ids => { for (const i of ids) delete book[i]; }, putBack: async r => { if (fail.putBack) throw new Error('存不进'); Object.assign(book, r); } };
  const recycle = createRecycle({ dir, tree, talks, now: () => now.at, log: () => {}, alerts: { report: async m => { reports.push(m); } } });
  return { chat, rootsFile, dir, index, tree, recycle, book, reports, fail, now };
}

test('归档以后整个 CatBox 目录挪了地方：恢复到现在的位置', async t => {
  const { chat, dir, tree, recycle } = await recycleBed(t);
  const { tid } = await recycle.put('note');
  const top = path.dirname(path.dirname(chat)), moved = `${top}-moved`;
  t.after(() => rm(moved, { recursive: true, force: true }));
  await renameRetry(top, moved);
  const at = p => moved + p.slice(top.length);
  const { createTree } = await import('../core/tree.mjs'), { createRecycle } = await import('../core/recycle.mjs');
  const rootsFile = at(path.join(top, 'chats', '.catbox', 'roots.json'));
  await writeFile(rootsFile, '[]');
  const next = createTree({ rootsFile, chatsDir: at(path.join(top, 'chats')), trash: at(dir), self: { id: 'catbox', name: '猫窝', dir: at(path.join(top, 'nest')) } });
  await createRecycle({ dir: at(dir), tree: next, talks: { all: async () => ({}), forget: async () => {}, putBack: async () => {} }, log: () => {} }).restore(tid);
  assert.ok(await stat(path.join(at(chat), '.catbox', 'chat.json')), '目录回到新位置');
  assert.equal(await stat(top).then(() => true, () => false), false, '旧位置不重新建出来');
});

test('归档不了的先说，不等收掉对话以后', async t => {
  const { recycle, index, dir } = await recycleBed(t);
  await recycle.check('note');
  await mkdir(dir, { recursive: true }); await writeFile(index, '{坏');
  await assert.rejects(recycle.check('note'));
  await assert.rejects(recycle.check('没有的'), /没有这段对话/);
});

test('归档、恢复中途出错：要么完全没变，要么能重试成功', async t => {
  const { chat, rootsFile, dir, index, tree, recycle, book, fail } = await recycleBed(t);
  const there = p => stat(p).then(() => true, () => false);
  const intact = async why => { assert.ok(await there(chat), why); assert.ok((await tree.nodes()).some(n => n.id === 'note'), why); assert.ok(book.note, why); };

  // 索引坏了：目录不动
  await mkdir(dir, { recursive: true }); await writeFile(index, '{坏');
  await assert.rejects(recycle.put('note'));
  await intact('索引坏了');
  await rm(dir, { recursive: true });
  // 归档目录建不出来（被一个文件占着）：清单不改
  await writeFile(dir, '占着');
  await assert.rejects(recycle.put('note'));
  await intact('挪不走');
  await rm(dir);

  const { tid } = await recycle.put('note');
  assert.equal(await there(chat), false);
  const archived = async why => { assert.equal(await there(chat), false, why); assert.equal((await recycle.items()).length, 1, why); };
  await writeFile(rootsFile, '{坏');
  await assert.rejects(recycle.restore(tid));
  await archived('清单读不懂');
  assert.equal(book.note, undefined);
  await writeFile(rootsFile, '[]');
  fail.putBack = true;
  await assert.rejects(recycle.restore(tid));
  await archived('会话记录放不回');
  fail.putBack = false;
  await recycle.restore(tid);
  await intact('修好后重试成功');
  assert.deepEqual(await recycle.items(), []);
});

test('两条归档都过期，头一条删不掉：不挡后面的，报一次', { skip: (process.platform === 'win32' && 'Windows 上改权限拦不住删除') || (process.getuid?.() === 0 && 'root 不受目录权限限制') }, async t => {
  const { dir, index, recycle, reports, now } = await recycleBed(t);
  const old = ['aa-1', 'bb-2'];
  for (const x of old) { await mkdir(path.join(dir, x, '记录'), { recursive: true }); await writeFile(path.join(dir, x, '记录', 'f'), 'x'); }
  await writeFile(index, JSON.stringify(old.map(x => ({ tid: x, id: x, name: x, at: now.at, ids: [x], trashed: path.join(dir, x, '记录') }))));
  await chmod(path.join(dir, 'aa-1', '记录'), 0o500);
  now.at += 31 * 86400e3;
  try {
    assert.equal(await recycle.sweep(), 1);
    assert.deepEqual((await readdir(dir)).sort(), ['aa-1', 'index.json']);
    assert.equal(reports.length, 1);
    assert.match(reports[0].text, /aa-1/);
  } finally { await chmod(path.join(dir, 'aa-1', '记录'), 0o700); }
});

test('读完请求体以后接口才出错：照样回话并记日志；程序自己的英文报错不露给页面', async () => {
  const platform = createPlatform({ devices: { check: async () => null }, term: async () => {}, root: tmpdir(), handlers: [async ({ url, body }) => {
    if (!url.pathname.startsWith('/api/t-')) return false;
    const j = await body();
    if (url.pathname === '/api/t-plain') throw new Error('这个名字用过了');
    if (url.pathname === '/api/t-sys') throw Object.assign(new Error('EACCES: /Users/x'), { code: 'EACCES' });
    return j.none.name;
  }] });
  await new Promise(r => platform.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${platform.server.address().port}`, say = console.error, logged = [];
  console.error = (...a) => logged.push(a);
  try {
    const post = async (p, body) => { const r = await fetch(base + p, { method: 'POST', headers: { 'X-Catbox': '1', 'Content-Type': 'application/json' }, body, signal: AbortSignal.timeout(4000) }); return [r.status, (await r.json()).error]; };
    assert.deepEqual(await post('/api/t-plain', '{}'), [400, '这个名字用过了']);
    assert.deepEqual(await post('/api/t-plain', '{坏'), [400, '请求格式不正确']);
    assert.equal(logged.length, 0);
    assert.deepEqual(await post('/api/t-sys', '{}'), [500, '文件读写失败，看看磁盘是不是满了、文件夹有没有权限']);
    assert.deepEqual(await post('/api/t-bug', '{}'), [500, '服务出错了']);
    assert.equal(logged.length, 2);
  } finally { console.error = say; await new Promise(r => { platform.server.close(r); platform.server.closeAllConnections(); }); }
});

test('归档挪不动（只读、磁盘满）：对话留在原处，归档里不留空目录', { skip: process.platform === 'win32' || process.getuid?.() === 0 ? '这里改权限拦不住写' : false }, async t => {
  const { chat, dir, recycle } = await recycleBed(t), up = path.dirname(chat);
  await mkdir(dir, { recursive: true });
  await chmod(up, 0o500);
  try { await assert.rejects(recycle.put('note'), /EACCES|EPERM/); }
  finally { await chmod(up, 0o700); }
  assert.ok((await stat(chat)).isDirectory());
  assert.deepEqual(await readdir(dir), []);
});

test('定时：叫醒服务的当中任务被删掉，命令和交给对话的都不再跑、状态不冒出来；停了的按时不跑', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'cb-dl-sched-'));
  try {
    let during = async () => {};
    const sent = [], node = { id: 'q', name: 'q', dir };
    const s = createSchedules({ home: dir, tree: { nodes: async () => [node], find: async () => node }, wake: () => during(), notify() {}, alerts: { report: async () => {} },
      chat: { ensure: async () => ({ ok: true, kind: 'chat' }), term: async api => { sent.push(api); return { ok: true, json: async () => ({}) }; } } });
    for (const body of [{ command: 'echo 1' }, { prompt: '做一件事' }]) {
      const { id } = await s.save('q', { name: '任务', when: '0 3 * * *', ...body });
      during = () => s.remove('q', id);
      assert.deepEqual(await s.start('q', id, { timer: true }), { stopped: true });
      assert.deepEqual(JSON.parse(await readFile(path.join(dir, 'schedules', 'state.json'), 'utf8')), {});
      during = async () => {};
      const again = await s.save('q', { name: '任务', when: '0 3 * * *', ...body });
      during = () => s.toggle('q', again.id, true);
      assert.deepEqual(await s.start('q', again.id, { timer: true }), { stopped: true });
      during = async () => {};
      await s.remove('q', again.id);
    }
    assert.deepEqual(sent, []);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
