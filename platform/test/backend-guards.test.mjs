// 后端几处「没拿到」不当成「没有」、送不到的隔一会儿再送、断开就收：清单读不了不覆盖，进程表没拿到不当后台没活，
// 跨对话结果送不进去留着再送，长定时分段定，刚存就到点的照跑，发文件断开就关，换了上级的对话、归档、用量、配图不串不丢
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs, { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import http from 'node:http';
import { syncBuiltinESMExports } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { PassThrough } from 'node:stream';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createCatbox } from '../server.mjs';
import { createAndroidUpdate } from '../core/android-update.mjs';
import { createBgResume } from '../core/bg-resume.mjs';
import { createChats } from '../core/chats.mjs';
import { createCluster } from '../core/cluster.mjs';
import { createDev } from '../core/dev.mjs';
import { createFiles } from '../core/files.mjs';
import { createLimits } from '../core/limits.mjs';
import { createRelay } from '../core/relay.mjs';
import { createSchedules } from '../core/schedules.mjs';
import { createTokens } from '../core/tokens.mjs';
import { createTree } from '../core/tree.mjs';
import { createWaiting } from '../core/waiting.mjs';
import { waitingProbe } from '../chat-server.mjs';
import { createAgentHost } from '../lib/agent/host.mjs';
import { processTable } from '../lib/os.mjs';
import { sendFile } from '../lib/send-file.mjs';

const put = (f, text = '') => { mkdirSync(path.dirname(f), { recursive: true }); writeFileSync(f, typeof text === 'string' ? text : JSON.stringify(text)); };
const temp = t => { const d = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'catbox-guard-'))); t.after(() => rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })); return d; };
const until = async (ok, what, ms = 10000) => { for (const end = Date.now() + ms; !(await ok());) { if (Date.now() > end) assert.fail(`等不到：${what}`); await new Promise(r => setTimeout(r, 10)); } };
const reply = res => (status, value) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(value)); };
const js = o => ({ ok: true, status: 200, json: async () => o });
// 权限挡得住读的只有普通用户的 Mac、Linux
const noPerm = process.platform === 'win32' || process.getuid?.() === 0 ? '这里去掉读权限也照样读得出来' : false;

async function box(t) {
  const top = realpathSync.native(mkdtempSync(path.join(tmpdir(), 'catbox-guard-')));
  let b;
  // 主服务一起来会在这个目录里跑一次 git，Windows 上忙时它好几秒才退，退之前目录删不掉：多等一会儿
  t.after(async () => { b?.server.closeAllConnections?.(); if (b?.server.listening) await new Promise(r => b.server.close(r)); await rm(top, { recursive: true, force: true, maxRetries: 15, retryDelay: 100 }); });
  const home = path.join(top, 'home'), chats = path.join(top, 'chats'), none = path.join(top, 'none'), self = path.join(top, 'self');
  put(path.join(home, 'roots.json'), '[]'); mkdirSync(chats, { recursive: true }); put(path.join(self, 'catbox.json'), '{}');
  b = createCatbox({ home, selfDir: self, chatsDir: chats, catboxDir: path.join(chats, '猫窝'), agentOptions: { models: async () => ({}), has: () => true }, tokenOptions: { claudeRoot: none, codexRoot: none, agyRoot: none, codebuddyRoot: none, gooseDb: none } });
  await new Promise(r => b.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${b.server.address().port}`;
  const post = async (p, body) => { const r = await fetch(`${base}${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' }, body: JSON.stringify(body) }); return { status: r.status, ...await r.json() }; };
  const add = async (name, more = {}) => (await post('/api/tree/add', { name, ...more })).id;
  return { top, home, chats, b, post, add, base };
}

test('清单在但读不出来：左栏照样打开，新建、改名、移动、补编号都拒绝，原内容一字不变', { skip: noPerm }, async t => {
  const top = temp(t), chats = path.join(top, 'chats'), data = path.join(chats, '.catbox'), nest = path.join(chats, 'nest');
  mkdirSync(data, { recursive: true }); mkdirSync(nest, { recursive: true });
  const broken = [], tree = createTree({ home: data, self: { id: 'catbox', dir: nest, name: 'n' }, rootDir: top, chatsDir: chats, onBroken: x => broken.push(path.basename(x.file)) });
  await tree.add({ name: 'aa' }); await tree.add({ name: 'bb' });
  const shut = async (file, fn) => { const was = readFileSync(file, 'utf8'); chmodSync(file, 0); try { await fn(); } finally { chmodSync(file, 0o644); } assert.equal(readFileSync(file, 'utf8'), was, `${file} 原样`); };
  await shut(tree.rootsFile, async () => {
    assert.deepEqual((await tree.nodes()).map(n => n.id), ['catbox']);
    await assert.rejects(tree.add({ name: 'cc' }), /先修好再改/);
  });
  const chatJson = path.join(chats, 'aa', '.catbox', 'chat.json'), uid = await tree.uidFor('aa');
  writeFileSync(chatJson, JSON.stringify({ id: 'aa', template: 'x', tabs: [{ name: 'p', url: '/p' }] }));
  await shut(chatJson, async () => {
    assert.ok((await tree.nodes()).some(n => n.id === 'aa'), '读不出来的对话还挂着');
    assert.equal(await tree.uidFor('aa'), uid, '照对照表认回原来的，不发新的');
    rmSync(path.join(data, 'uids.json')); const blank = createTree({ home: data, self: { id: 'catbox', dir: nest, name: 'n' }, rootDir: top, chatsDir: chats }); await assert.rejects(blank.uidFor('aa'), /坏了，先修好再改/, '没记过的不往坏文件上补');
    await assert.rejects(tree.rename('aa', '新名字'), /坏了，先修好再改/);
  });
  const list = path.join(chats, 'aa', 'catbox.json');
  put(list, { children: [{ id: 'k1', name: 'k1', dir: 'k1' }] });
  await shut(list, async () => {
    assert.ok((await tree.nodes()).some(n => n.id === 'aa'));
    await assert.rejects(tree.add({ parent: 'aa', name: 'k2' }), /先修好再改/);
    assert.ok(!existsSync(path.join(chats, 'aa', 'k2')), '没建成就不留目录');
    await assert.rejects(tree.move({ id: 'bb', parent: 'aa' }), /先修好再改/);
  });
  assert.ok(broken.includes('roots.json') && broken.includes('chat.json') && broken.includes('catbox.json'), '都报出来了');
});

test('Agent 设置文件写坏了：看得到默认的，存的时候拒绝，不拿默认的盖掉', async t => {
  const { home, base } = await box(t), file = path.join(home, 'agents.json');
  const bad = '{"current":"claude","custom":[{"id":"mine","command":"mine -p"}]},';
  put(file, bad);
  assert.equal((await fetch(`${base}/api/agents`)).status, 200);
  const r = await fetch(`${base}/api/agents`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' }, body: JSON.stringify({ hiddenModels: [] }) });
  assert.equal(r.status, 500);
  assert.equal(readFileSync(file, 'utf8'), bad);
});

test('进程表拿空了再拿一次，还是空的抛错；不支持的系统照旧给空', async () => {
  const waits = [];
  assert.equal(await processTable({ once: async ms => { waits.push(ms); return waits.length < 2 ? '' : '1 0 01:00 x'; } }), '1 0 01:00 x');
  assert.ok(waits[1] > waits[0], '第二次多等一会儿');
  await assert.rejects(processTable({ once: async () => '' }), /进程表没拿到/);
  assert.equal(await processTable({ once: null }), '');
});

test('进程表没拿到：后台在等什么回 503，对话服务当还在等；重启前记下的后台清单不被空的盖掉', async t => {
  const top = temp(t), sid = '11111111-1111-1111-1111-111111111111';
  const good = ['10 1 01:00:00 node /fake/platform/chat-server.mjs', `11 10 59:00 claude --resume ${sid}`, '12 11 30:00 /bin/zsh -c eval ffmpeg -i long.mov out.mov'].join('\n');
  let ok = true;
  const cluster = createCluster({ tree: { nodes: async () => [{ id: 'c', name: 'c', dir: top }] }, selfDir: '/fake/platform', claudeDir: top, agyDir: top, ps: async () => { if (ok) return good; throw new Error('进程表没拿到'); }, cwdOf: async () => `p11\nn${top}\n` });
  const w = createWaiting({ cluster });
  const srv = http.createServer((req, res) => void w.handle({ req, url: new URL(req.url, 'http://x'), send: reply(res) }));
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  try {
    const port = srv.address().port;
    const at = p => fetch(`http://127.0.0.1:${port}/api/chat/${p}?id=c`).then(r => r.status);
    const probe = waitingProbe(`http://127.0.0.1:${port}`);
    const file = path.join(top, 'bg.json');
    const resume = createBgResume({ file, gen: async () => 'g1', send: async () => true, waitingAll: async () => { const { nodes } = await cluster.snapshot(); return { c: nodes.filter(n => n.kind === 'job').map(n => ({ kind: n.kind, name: n.name, task: n.task })) }; } });
    // 路径写法是 Mac、Linux 的
    if (process.platform !== 'win32') { assert.equal(await at('waiting'), 200); assert.equal(await probe('c'), true); }
    await resume.tick();
    const was = readFileSync(file, 'utf8');
    ok = false;
    assert.equal(await at('waiting'), 503);
    assert.equal(await at('waiting/detail'), 503);
    assert.equal(await probe('c'), true, '查不到不当成没活');
    await assert.rejects(resume.tick());
    assert.equal(readFileSync(file, 'utf8'), was);
  } finally { srv.closeAllConnections(); srv.close(); }
});

// 一个派活的 a、一个干活的 b；state 里定 b 做完没有、a 打不打得开
function relayRig(home, state, opts = {}) {
  const chat = {
    ensure: async id => (id === 'a' && state.down ? { ok: false, status: 503 } : { ok: true, kind: 'chat' }),
    term: async (api, o = {}) => {
      if (api === 'sessions') return js({ sessions: [{ id: 'b', phase: state.done ? 'done' : 'run' }] });
      if (api === 'agent/snapshot') return o.id === 'b' && state.shut ? { ok: false, status: 404 } : js({ items: state[o.id] });
      if (api === 'agent/send') { state[o.id].push({ k: 'me', text: o.body.text, at: Date.now() }); if (o.id === 'a' && state.lost) { state.lost = false; return null; } return js({}); }
      return null;
    },
  };
  return createRelay({ home, tree: { nodes: async () => state.nodes }, talks: { all: async () => ({}) }, chat, pollMs: 5, retryMs: 10, notify: (t, m) => state.notes.push(m), ...opts });
}
const relayState = () => ({ nodes: [{ id: 'a', name: '甲', dir: '/x' }, { id: 'b', name: '乙', dir: '/y' }], a: [], b: [], notes: [] });
const openBook = home => { try { return JSON.parse(readFileSync(path.join(home, 'relays-open.json'), 'utf8')); } catch { return []; } };

test('跨对话结果送不回去：连结果留着隔一会儿再送，主服务重启接着送，只送一遍；对话换了编号跟着走', async t => {
  const home = temp(t), state = { ...relayState(), down: true };
  let relay = relayRig(home, state);
  try {
    await relay.send({ from: 'a', to: 'b', text: '干活', force: true });
    assert.equal(relay.isOpen('b'), true);
    state.b.push({ k: 'ai', text: '结论在这' }); state.done = true;
    await until(() => openBook(home)[0]?.tries >= 2, '送不成的连结果记着');
    assert.equal(openBook(home)[0].result.reply, '结论在这');
    assert.equal(relay.isOpen('b'), false, '只差送回去的不拦着移动');
    await relay.remap({ a: 'p.a' });
    relay.stopAll();
    state.nodes = [{ id: 'p.a', name: '甲', dir: '/x' }];   // 干活的那段后来归档了，结果照样送
    state['p.a'] = state.a; state.down = false;
    relay = relayRig(home, state);
    await relay.resume();
    await until(() => !openBook(home).length, '送到了划掉');
    assert.equal(state.a.length, 1);
    assert.match(state.a[0].text, /^【跨对话回复 #\w+ 来自「乙」（id: b）】[\s\S]*结论在这$/);
  } finally { relay.stopAll(); }
});

test('跨对话结果送进去了但没得到回话：不再送第二遍；一直送不进的到时候作罢并说一声', async t => {
  const home = temp(t), state = { ...relayState(), lost: true, done: true }, relay = relayRig(home, state);
  try {
    state.b.push = function (x) { Array.prototype.push.call(this, x); if (x.k === 'me') Array.prototype.push.call(this, { k: 'ai', text: '好了' }); };
    await relay.send({ from: 'a', to: 'b', text: '干活', force: true });
    await until(() => state.a.length && !openBook(home).length, '认出已经送到了');
    assert.equal(state.a.length, 1);
  } finally { relay.stopAll(); }

  const home2 = temp(t), s2 = { ...relayState(), down: true, done: true }, r2 = relayRig(home2, s2, { giveUpMs: 1 });
  try {
    s2.b.push = state.b.push;
    await r2.send({ from: 'a', to: 'b', text: '干活' });
    await until(() => s2.notes.some(x => /没送回去/.test(x)), '作罢时说一声');
    await until(() => !openBook(home2).length, '作罢后划掉');
    assert.equal(s2.a.length, 0);
  } finally { r2.stopAll(); }
});

test('跨对话派的活做到一半对方被归档：回话照实说没做完，不说对方已完成', async t => {
  const home = temp(t), state = relayState(), relay = relayRig(home, state);
  try {
    await relay.send({ from: 'a', to: 'b', text: '干活', force: true });
    state.nodes = state.nodes.slice(0, 1); state.shut = true;
    await until(() => state.a.length, '回一句');
    assert.match(state.a[0].text, /归档或删掉了，这件事可能没做完/);
    assert.doesNotMatch(state.a[0].text, /对方已完成/);
  } finally { relay.stopAll(); }
});

test('跨对话任务等太久：回一句还没做完；停着的时候做完的不当成超时，对方没了的照实说', async t => {
  const home = temp(t), state = relayState();
  let relay = relayRig(home, state, { bgMaxMs: 30 });
  try {
    await relay.send({ from: 'a', to: 'b', text: '干活', force: true });
    await until(() => state.a.length, '回一句');
    assert.match(state.a[0].text, /还没做完，不再等了，结果看对方对话/);
    await until(() => !openBook(home).length, '说过就划掉');
    relay.stopAll();
    const job = (tag, to) => ({ tag, from: 'a', to, mark: `【跨对话消息 #${tag}`, startedAt: Date.now() - 86400e3, hops: 1 });
    put(path.join(home, 'relays-open.json'), [job('aaaa', 'b'), job('bbbb', 'gone')]);
    Object.assign(state, { a: [], b: [{ k: 'me', text: '【跨对话消息 #aaaa 来自' }, { k: 'ai', text: '早做完了' }], done: true });
    relay = relayRig(home, state, { bgMaxMs: 30 });
    await relay.resume();
    await until(() => state.a.length === 2, '两条都有回话');
    assert.match(state.a.find(x => x.text.includes('#aaaa')).text, /早做完了$/);
    assert.match(state.a.find(x => x.text.includes('#bbbb')).text, /对方对话已经不在了/);
  } finally { relay.stopAll(); }
});

test('恢复时间在一个月后：定时器分段定，没到点不催；重启后这么久的也还记着', async t => {
  const dir = temp(t), file = path.join(dir, 'waits.json'), day = 86400e3, real = globalThis.setTimeout;
  let now = 1_800_000_000_000;
  const at = now - 1000, resetAt = now + 30 * day, sent = [], armed = [];
  const chat = { ensure: async () => ({ ok: true }), term: async (api, o) => { if (api === 'sessions') return js({ sessions: [{ id: 'c', phase: 'error', limit: { at, resetAt } }] }); sent.push(now); return js({}); } };
  const mk = () => createLimits({ chat, agents: { onLimit: async () => ({ mode: 'wait', fallbacks: [] }) }, switcher: {}, store: {}, file, now: () => now, log: () => {} });
  globalThis.setTimeout = (fn, ms) => { armed.push({ fn, ms }); return { unref() {} }; };
  try {
    await mk().check();
    for (let i = 0; i < 10; i++) { const x = armed.pop(); assert.ok(x.ms > 0 && x.ms < 2 ** 31, `一次定 ${x.ms} 毫秒`); now += x.ms; await x.fn(); }
    assert.deepEqual(sent, []);
    // 十天后重启：还没到点的记号不因为旧就扔掉
    armed.length = 0;
    await mk().resume();
    assert.equal(armed.length, 1);
    for (let i = 0; i < 40 && !sent.length; i++) { const x = armed.pop(); now += x.ms; await x.fn(); }
    assert.equal(sent.length, 1);
    assert.ok(sent[0] >= resetAt);
  } finally { globalThis.setTimeout = real; }
});

test('刚存的任务没等到下一圈就到点了照跑；直接写进文件、见到时刚过点的一次性任务补跑一次，暂停过、跑过的不补', async t => {
  const top = temp(t), dir = path.join(top, 'c'), file = path.join(dir, '.catbox', 'schedules.json');
  mkdirSync(dir);
  let now = new Date(2026, 11, 20, 11, 49, 50).getTime();
  const node = { id: 'c', name: 'c', dir }, ran = [];
  const chat = { ensure: async () => ({ ok: true, kind: 'chat' }), term: async (api, o) => { if (api === 'agent/send') ran.push(/「(.+?)」/.exec(o.body.text)[1]); return js({ sessions: [{ id: 'c', phase: 'done' }], items: ran.map(n => [{ k: 'me', text: '' }, { k: 'ai', text: '好' }]).flat() }); } };
  const s = createSchedules({ home: top, tree: { nodes: async () => [node], find: async id => (id === 'c' ? node : null) }, chat, now: () => now, notify: () => {}, alerts: { report: async () => {} } });
  await s.tick();
  await s.save('c', { name: 'once', when: '2026-12-20 11:50', prompt: 'x' });
  await s.save('c', { name: 'daily', when: '50 11 * * *', prompt: 'x' });
  now += 15000;
  await s.save('c', { id: 'daily', name: 'daily', when: '50 11 * * *', prompt: '改了说法' });   // 到点了、还没轮到时只改内容，不算过这一次
  await s.tick();
  assert.deepEqual(ran.sort(), ['daily', 'once']);
  const list = JSON.parse(readFileSync(file, 'utf8')), once = (id, when, more = {}) => ({ id, name: id, when, prompt: 'x', ...more });
  put(file, [...list, once('late', '2026-12-20 11:45'), once('old', '2026-12-19 11:45'), once('off', '2026-12-20 11:46', { off: true })]);
  ran.length = 0;
  await s.tick();
  assert.deepEqual(ran, ['late'], '太久的、暂停的不补');
  put(file, [...list, once('late', '2026-12-20 11:45'), once('off', '2026-12-20 11:46')]);
  now += 20000; await s.tick(); now += 20000; await s.tick();
  await s.toggle('c', 'once', true); await s.toggle('c', 'once', false);
  now += 20000; await s.tick();
  assert.deepEqual(ran, ['late'], '只补一次；取消暂停的过点任务不跑');
});

test('发文件：对方中途断开、或还没开始发就走了，文件都关掉', async t => {
  const top = temp(t), real = fs.createReadStream, opened = [];
  put(path.join(top, 'v.mp4'), 'x'.repeat(8 << 20)); put(path.join(top, 'run', 'p.png'), 'x'.repeat(8 << 20));
  put(path.join(top, 'CatBox.apk'), 'x'.repeat(8 << 20)); put(path.join(top, 'CatBox.apk.json'), { packageName: 'local.catbox.workbench', versionCode: 1, size: 8 << 20, sha256: 'x' });
  fs.createReadStream = (...a) => { const s = real(...a); if (a[0].startsWith(top)) opened.push(s); return s; };
  syncBuiltinESMExports();
  let host, srv;
  try {
    const node = { id: 'c', name: 'c', dir: top };
    const files = createFiles({ tree: { nodes: async () => [node], find: async () => node } });
    const apk = createAndroidUpdate({ selfDir: top, home: top });
    host = createAgentHost({ runtimeDir: path.join(top, 'run'), drivers: {}, version: async () => '' });
    let hangUp = null, handled = 0;   // hangUp：请求一到就让对方断开，等断干净了才轮到处理
    srv = http.createServer(async (req, res) => {
      const url = new URL(req.url, 'http://x'), send = reply(res);
      if (hangUp) { const gone = new Promise(r => res.once('close', r)); hangUp(); await gone; setImmediate(() => { handled++; }); }
      if (url.pathname === '/apk') return void apk.streamApk(req, res, send);
      if (url.pathname.startsWith('/raw/')) return void files.handle({ req, res, url, send });
      void host.handle({ req, res, url, id: 'c', send });
    });
    await new Promise(r => srv.listen(0, '127.0.0.1', r));
    const port = srv.address().port;
    const get = (p, early) => new Promise(ok => {
      const q = http.get({ port, path: p, agent: false }, r => { r.on('error', () => {}); r.once('data', () => { q.destroy(); ok(); }); });
      q.on('error', () => ok()); q.on('close', () => ok());
      hangUp = early ? () => q.destroy() : null;
    });
    const paths = ['/raw/c/v.mp4', '/apk', `/api/agent/image?path=${encodeURIComponent(path.join(top, 'run', 'p.png'))}`];
    for (const p of paths) await get(p);
    assert.deepEqual([...new Set(opened.map(s => path.basename(s.path)))].sort(), ['CatBox.apk', 'p.png', 'v.mp4'], '三处都是边读边发');
    await until(() => opened.every(s => s.closed), '断开了就关');
    for (const [i, p] of paths.entries()) { await get(p, true); await until(() => handled === i + 1, '断开后才处理'); }
    await host.handle({ req: { method: 'GET', headers: {} }, res: { destroyed: true }, url: new URL(paths[2], 'http://x'), id: 'c', send() {} });   // 排在前面的都处理完了
    await until(() => opened.every(s => s.closed), '人走了才轮到发的也不留着');
    // 正在打开文件的那一下断开：关掉、不抛错；已经断开的不去打开
    const mid = new PassThrough();
    sendFile(mid, path.join(top, 'v.mp4'));
    mid.destroy();
    await until(() => opened.at(-1).closed, '打开时断开的也关掉');
    const n = opened.length;
    sendFile({ destroyed: true }, path.join(top, 'v.mp4'));
    assert.equal(opened.length, n);
  } finally { srv?.closeAllConnections(); srv?.close(); host?.closeAll(); fs.createReadStream = real; syncBuiltinESMExports(); }
});

test('最上层的外部目录对话移成下级：接着自己那段会话，不被目录里别的会话顶掉；清空过的也不接回旧的', async t => {
  const top = temp(t), dir = path.join(top, 'repo'), logs = path.join(top, '.claude', 'projects', dir.replace(/[^A-Za-z0-9]/g, '-'));
  mkdirSync(dir);
  const mine = 'aaaaaaaa-1111-1111-1111-111111111111', other = 'bbbbbbbb-2222-2222-2222-222222222222';
  for (const id of [mine, other]) put(path.join(logs, `${id}.jsonl`), `${JSON.stringify({ cwd: dir })}\n`);
  const file = path.join(top, 'chats.json'), node = { id: 'p.repo', name: 'repo', dir, parent: 'p' };
  const chats = createChats({ file, tree: { find: async () => node, trail: async () => [node] }, agents: { shell: async () => ({ id: 'claude', start: 'claude' }) }, home: top });
  put(file, { 'p.repo': { agent: 'claude', natives: { claude: mine } } });
  assert.equal((await chats.resolve('p.repo')).spec.resume, mine);
  assert.equal((await chats.all())['p.repo'].adopted, true);
  put(file, { 'p.repo': { agent: 'claude', clearedAt: 5, past: [{ at: 5, cleared: true, natives: { claude: mine } }] } });
  assert.equal((await chats.resolve('p.repo')).spec.resume, undefined);
  put(file, { 'p.repo': { agent: 'claude' } });
  assert.ok((await chats.resolve('p.repo')).spec.resume, '没开过的照样接上目录里的');
});

test('上级移动以后，归档里它的下级恢复到它现在的下面；同名的新上级不沾', async t => {
  const { chats, b, add, post, base } = await box(t), trash = async () => (await (await fetch(`${base}/api/trash`)).json()).items;
  const up = await add('up'), kid = await add('kid', { parent: up }), other = await add('other');
  await b.chats.setAgent(kid, 'codex');
  assert.equal((await post('/api/tree/remove', { id: kid })).status, 200);
  const moved = await post('/api/tree/move', { id: up, parent: other });
  assert.equal(await add('up'), up, '原来的编号又有了新的一段');
  const [item] = await trash();
  assert.equal(item.id, `${moved.id}.kid`);
  assert.equal((await post('/api/trash/restore', { tid: item.tid })).status, 200);
  const n = await b.tree.find(`${moved.id}.kid`);
  assert.equal(n.dir, path.join(chats, 'other', 'up', 'kid'));
  assert.equal(await b.chats.ownAgent(n.id), 'codex');
  assert.equal(await b.tree.find(`${up}.kid`), null);

  // 上级后来也归档了、又有了同名的一段：先恢复原来的上级，不挂到新的下面
  const k2 = await add('k2', { parent: up });
  await post('/api/tree/remove', { id: k2 });
  await post('/api/tree/remove', { id: up });
  await add('up');
  const r = await post('/api/trash/restore', { tid: (await trash()).find(x => x.id === k2).tid });
  assert.equal(r.status, 400);
  assert.match(r.error, /先恢复上级/);
});

test('按编号查用量：编号里的下划线、百分号按字面比，不带进别的对话的下级', async t => {
  const top = temp(t), none = path.join(top, 'none');
  const k = createTokens({ home: top, tree: { nodes: async () => [] }, talks: { all: async () => ({}) }, claudeRoot: none, codexRoot: none, agyRoot: none, codebuddyRoot: none, gooseDb: '' });
  // 先关库再删临时目录：Windows 上开着的文件删不掉
  try {
    await k.scan(true);
    const db = new DatabaseSync(path.join(top, 'catbox.sqlite3'));
    try { for (const id of ['a-b.kid', 'a_b.kid', 'a_b']) db.prepare("INSERT INTO token_daily (day, talk_id, agent, total_tokens, turns) VALUES ('2026-12-20', ?, 'claude', 1, 1)").run(id); } finally { db.close(); }
    let got;
    await k.handle({ req: { method: 'GET' }, url: new URL('http://x/api/tokens?id=a_b'), send: (_s, v) => { got = v; } });
    assert.deepEqual(Object.keys(got.daily[0].byTalk).sort(), ['a_b', 'a_b.kid']);
  } finally { k.close(); }
});

test('待办配图：.local 里的拷进来；不给看的、没有的、不是图的报出来，这条不存', async t => {
  const top = temp(t), home = path.join(top, 'runtime'), dir = path.join(top, 'demo');
  const pic = (...p) => { const f = path.join(top, ...p); put(f, 'png'); return f; };
  const dev = createDev({ home, selfDir: top, tree: { nodes: async () => [{ id: 'demo', name: 'demo', dir }] }, chat: null, todoFile: path.join(top, 'self.json') });
  const add = images => dev.mutateTodo({ id: 'demo', action: 'add', text: '看图', images });
  const local = pic('demo', '.local', 'shot.png');
  const [it] = await add([local, pic('runtime', 'uploads', 'up.png'), pic('demo', 'in.png')]);
  assert.equal(it.images.length, 3);
  assert.match(it.images[0], /^\.catbox\/todo-assets\/.*shot\.png$/);
  assert.ok(existsSync(path.join(dir, it.images[0])));
  assert.equal(it.images[2], 'in.png');
  for (const [f, why] of [[pic('signing', 's.png'), /不给看的目录/], [pic('runtime', 'run', 'r.png'), /不给看的目录/], [path.join(top, 'none.png'), /没找到/], [pic('demo', 'a.txt'), /只能是图片/]]) await assert.rejects(add([local, f]), why);
  assert.equal(JSON.parse(readFileSync(path.join(dir, '.catbox', 'todos.json'), 'utf8')).items.length, 1);
  // 原来配着的图没了：改别的不受影响
  rmSync(path.join(dir, 'in.png'));
  const [edited] = await dev.mutateTodo({ id: 'demo', action: 'edit', itemId: it.id, text: '改了', images: it.images });
  assert.equal(edited.images.length, 2);
});

test('跨对话转发跳数由平台接着数：转到第 4 手拒掉，回话回来不清零，用户自己开口从头数', async t => {
  const home = temp(t), state = { a: [], b: [], c: [], d: [], e: [], done: [] };
  const chat = {
    ensure: async () => ({ ok: true, kind: 'chat' }),
    term: async (api, o = {}) => {
      if (api === 'sessions') return js({ sessions: ['a', 'b', 'c', 'd', 'e'].map(id => ({ id, phase: state.done.includes(id) ? 'done' : 'run' })) });
      if (api === 'agent/snapshot') return o.id === 'b' && state.shut ? { ok: false, status: 404 } : js({ items: state[o.id] });
      if (api === 'agent/send') { state[o.id].push({ k: 'me', text: o.body.text, at: Date.now() }); return js({}); }
      return null;
    },
  };
  const nodes = ['a', 'b', 'c', 'd', 'e'].map(id => ({ id, name: `对话${id}`, dir: `/${id}` }));
  const relay = createRelay({ home, tree: { nodes: async () => nodes }, talks: { all: async () => ({}) }, chat, pollMs: 5, retryMs: 10, notify: () => {} });
  const pass = (from, to, extra = {}) => relay.send({ from, to, text: '接着办', force: true, callback: false, ...extra });
  try {
    await pass('a', 'b');
    await pass('b', 'c');
    await pass('c', 'd');
    await assert.rejects(() => pass('d', 'e'), /超过最大跳数/);
    assert.equal(state.e.length, 0);
    // c 派给 e 一件要回话的：回话回到 c，c 还在第 2 跳上，再转两手就到头
    await pass('c', 'e', { callback: true });
    state.e.push({ k: 'ai', text: '办好了' });
    state.done.push('e', 'c');
    await until(() => state.c.some(x => x.text.startsWith('【跨对话回复')), '回话送到');
    state.done.length = 0;
    await pass('c', 'd');
    await assert.rejects(() => pass('d', 'e'), /超过最大跳数/);
    // 用户自己开口、或没在干活时（定时任务、脚本代发）从头数
    state.d.push({ k: 'me', text: '帮我转一下' });
    await pass('d', 'a');
    state.done.push('a');
    state.a.push({ k: 'me', text: state.d.find(x => x.text.startsWith('【跨对话消息')).text });
    await pass('a', 'b');
    assert.match(state.b.at(-1).text, /】（第 1 跳）\n/);
  } finally { relay.stopAll(); }
});

test('待办、定时文件坏了：接口报出是哪段对话，不当成空的', async t => {
  const top = temp(t), dir = path.join(top, 'demo');
  put(path.join(dir, '.catbox', 'todos.json'), '{"items":[');
  put(path.join(dir, '.catbox', 'schedules.json'), '[{');
  const node = { id: 'demo', name: '示例', dir }, tree = { nodes: async () => [node], find: async id => (id === 'demo' ? node : null) };
  const get = async (handler, url) => { let got; await handler.handle({ req: { method: 'GET' }, url: new URL(url, 'http://x'), send: (_s, v) => { got = v; } }); return got; };
  const dev = createDev({ home: path.join(top, 'runtime'), selfDir: top, tree, chat: null, todoFile: path.join(top, 'self.json') });
  for (const q of ['id=demo', 'id=demo&scope=1']) {
    const got = await get(dev, `/api/dev/todos?${q}`);
    assert.deepEqual([[...got.todos], got.todosBroken], [[], [{ id: 'demo', name: '示例' }]], q);
  }
  const s = createSchedules({ home: top, tree, chat: null, notify: () => {}, alerts: { report: async () => {} } });
  const got = await get(s, '/api/schedules?id=demo');
  assert.deepEqual([got.tasks, got.broken], [[], [{ id: 'demo', name: '示例' }]]);
});

test('跨对话任务在运行期间被 forget：不再写回结果、不再回传、不再弹窗', async t => {
  const home = temp(t), state = relayState();
  const relay = relayRig(home, state);
  try {
    await relay.send({ from: 'a', to: 'b', text: '去干活', force: true });
    assert.equal(relay.isOpen('b'), true);
    await relay.forget(['a']);
    assert.equal(openBook(home).length, 0);
    state.b.push({ k: 'ai', text: '做完了' });
    state.done = true;
    // 等 waitDone 的下一轮 poll 跑完
    let polls = 0;
    const orig = state.nodes;
    state.nodes = orig;
    await until(() => ++polls >= 5, '等后台轮询结束');
    assert.equal(openBook(home).length, 0, 'forget 后不再落盘');
    assert.equal(state.a.length, 0, 'forget 后不再回传发起方');
    assert.equal(state.notes.length, 0, 'forget 后不再弹窗通知');
  } finally { relay.stopAll(); }
});

test('定时任务并发取消/删除：start 的 fail 与 tick 的 catch 不再写死记录或报警', async t => {
  const top = temp(t), dir = path.join(top, 'demo');
  const node = { id: 'demo', name: '示例', dir };
  let exists = true;
  const tree = { nodes: async () => (exists ? [node] : []), find: async id => (exists && id === 'demo' ? node : null) };
  const ensureGate = Promise.withResolvers(), ensureStarted = Promise.withResolvers();
  const reported = [];
  const chat = {
    ensure: async () => { ensureStarted.resolve(); return ensureGate.promise; },
    term: async () => ({ ok: true, json: async () => ({}) }),
  };
  const s = createSchedules({ home: top, tree, chat, notify: () => {}, alerts: { report: async x => reported.push(x) } });
  const { id } = await s.save('demo', { name: '提醒', when: '* * * * *', prompt: '做一下' });
  const starting = s.start('demo', id, { timer: true });
  await ensureStarted.promise;
  // 还在 ensure 时手动 stop（或删掉）
  await s.stop('demo', id);
  ensureGate.resolve({ ok: false, error: '打不开' });
  const res = await starting;
  assert.deepEqual(res, { stopped: true }, '已停止的任务 fail 不再写回失败历史');
  assert.equal(reported.length, 0, '已停止的任务不报警');

  // tick 中 start 抛错且此时对话/任务已被删：不记历史、不报警
  const top2 = temp(t), dir2 = path.join(top2, 'gone');
  let alive = true, clock = Date.parse('2026-12-01T10:00:00');
  const n2 = { id: 'gone', name: '将删', dir: dir2 };
  let findCalls = 0;
  const t2 = {
    nodes: async () => (alive ? [n2] : []),
    find: async id => {
      findCalls++;
      // 第 1 次是 save，第 2 次是 tick -> start -> find：模拟刚进 start 时对话已删
      if (findCalls >= 2) alive = false;
      return alive && id === 'gone' ? n2 : null;
    },
  };
  const s2 = createSchedules({ home: top2, tree: t2, chat: null, now: () => clock, notify: () => {}, alerts: { report: async x => reported.push(x) } });
  await s2.save('gone', { name: '将删任务', when: '* * * * *', prompt: '跑' });
  await s2.tick();
  clock += 60e3;
  await s2.tick();
  assert.equal(reported.length, 0, '已删对话在 tick.catch 中不再报警');
  const st = JSON.parse(readFileSync(path.join(top2, 'schedules', 'state.json'), 'utf8'));
  const entry = Object.values(st).find(x => x && Array.isArray(x.history) && x.history.length);
  assert.equal(entry, undefined, '已删对话在 tick.catch 中不再写回失败历史');
});

test('对话服务顶层 catch 错误脱敏：errno 与英文运行时错误返回「内部错误」，中文与带 status 原样返回', async t => {
  const { createTerm } = await import('../lib/term/service.mjs');
  const top = temp(t);
  let errToThrow = null;
  const svc = await createTerm({
    port: 0,
    runtimeDir: top,
    resolve: async () => { if (errToThrow) throw errToThrow; return null; },
  });
  t.after(() => svc.close());
  const postOpen = async () => {
    const r = await fetch(`http://127.0.0.1:${svc.port}/api/open?id=demo`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${svc.token}`, 'Content-Type': 'application/json' },
      body: '{}',
    });
    return { status: r.status, body: await r.json() };
  };
  errToThrow = Object.assign(new Error('ENOENT: no such file /Users/secret/x.json'), { code: 'ENOENT' });
  assert.deepEqual(await postOpen(), { status: 500, body: { error: '内部错误' } });
  errToThrow = new TypeError('Cannot read properties of undefined (reading "foo")');
  assert.deepEqual(await postOpen(), { status: 500, body: { error: '内部错误' } });
  errToThrow = new Error('找不到这条记录');
  assert.deepEqual(await postOpen(), { status: 400, body: { error: '找不到这条记录' } });
  errToThrow = Object.assign(new Error('custom status msg'), { status: 418 });
  assert.deepEqual(await postOpen(), { status: 418, body: { error: 'custom status msg' } });
});

test('定时：读列表时顺手收了跑完的，下一圈补说一次「变了」，不一直说；做完后用户接着聊别的，结论还是那一条的', async t => {
  const top = temp(t), node = { id: 'c', name: 'c', dir: path.join(top, 'c') };
  let events = 0, items = [], phase = 'run';
  const chat = { ensure: async () => ({ ok: true, kind: 'chat' }), term: async (api, o) => { if (api === 'agent/send') items = [{ k: 'me', text: o.body.text, at: 1 }]; return js({ sessions: [{ id: 'c', phase }], items }); } };
  const s = createSchedules({ home: top, tree: { nodes: async () => [node], find: async () => node }, chat, notify: () => {}, alerts: { report: async () => {} }, onChange: () => { events++; } });
  const { id } = await s.save('c', { name: '早报', when: '0 4 1 1 *', prompt: '写' });
  await s.tick();
  await s.start('c', id);
  items.push({ k: 'ai', text: '写好了', at: 2 });
  assert.equal((await s.list('c'))[0].running, true);
  items[0].endAt = 3; items.push({ k: 'me', text: '另一件事', at: 4 }, { k: 'ai', text: '另一件在做', at: 5 });
  events = 0;
  const [got] = await s.list('c');
  assert.deepEqual([got.running, got.last?.summary], [false, '写好了']);
  assert.equal(events, 0, '读列表自己不说，免得来回取');
  await s.tick(); assert.equal(events, 1, '下一圈补上');
  await s.tick(); assert.equal(events, 1);
});
