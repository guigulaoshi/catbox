// 重启、换人接手时不丢东西也不误伤：平台代发的话不顶替用户回答；收掉对话时最后几句进档案；
// 主服务换了一个，等着换的 Agent、等着回传的跨对话任务接着等，后台进程出错退出照样报；端口上碰巧是别的程序的不停。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAgentHost } from '../lib/agent/host.mjs';
import { createSession } from '../lib/agent/session.mjs';
import { createArchive } from '../lib/agent/archive.mjs';
import { createSwitch } from '../lib/agent/switch.mjs';
import { createUsage } from '../lib/agent/usage.mjs';
import { createAlerts } from '../core/alerts.mjs';
import { createBgResume, genOf } from '../core/bg-resume.mjs';
import { createInventory } from '../core/inventory.mjs';
import { createLimits } from '../core/limits.mjs';
import { createMaintenance } from '../core/maintenance.mjs';
import { createProcs } from '../core/procs.mjs';
import { createRelay } from '../core/relay.mjs';
import { createRuns } from '../core/runs.mjs';
import { createSchedules } from '../core/schedules.mjs';
import { IS_WIN, alive, killTree, shellArgv } from '../lib/os.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const until = async (ok, what, ms = 10000) => { for (const end = Date.now() + ms; !(await ok());) { if (Date.now() > end) assert.fail(`等不到：${what}`); await sleep(20); } };
const temp = async t => { const d = await mkdtemp(path.join(tmpdir(), 'handover-')); t.after(() => rm(d, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })); return d; };
const shell = shellArgv({ login: false });
// 假驱动：记下送给 Agent 的话和当成回答的话，事件由测试发
const fake = () => { const d = { sent: [], answered: [] }; d.make = (o, emit) => { d.emit = emit; return { kind: 'claude', id: () => 'n1', async start() {}, async history() { return []; }, send: t => d.sent.push(t), answerText: t => { d.answered.push(t); return true; }, answer: () => true, interrupt() {}, close() {} }; }; return d; };

test('Agent 在等用户回答时，平台代发的话排着，不当成回答；答完这一轮再送', async () => {
  const d = fake(), s = createSession({ id: 'x', agent: 'claude', drivers: { claude: d.make } });
  await s.start();
  try {
    s.send('开始');
    d.emit({ t: 'ask', ask: { id: 'q', questions: [] } });
    assert.equal(s.phase, 'ask');
    assert.equal(s.send('【定时任务】到点了', { by: 'platform' }), true);
    assert.equal(s.phase, 'ask'); assert.deepEqual(d.answered, []); assert.deepEqual(d.sent, ['开始']);
    s.send('选第一个');
    assert.deepEqual(d.answered, ['选第一个']);
    d.emit({ t: 'asked', id: 'q' });
    d.emit({ t: 'turn', phase: 'done' });
    assert.deepEqual(d.sent, ['开始', '【定时任务】到点了']);
  } finally { s.close(); }
});

test('正在说的时候收掉（重开、重启对话服务）：说到一半的回复、刚发还没回的话都进档案', async t => {
  const top = await temp(t), archiveDir = path.join(top, 'archive');
  for (const [id, live] of [['半句', d => { d.emit({ t: 'ai', text: '写了很长一段', key: 'k' }); }], ['没回', () => {}]]) {
    const d = fake(), host = createAgentHost({ runtimeDir: path.join(top, 'run'), archiveDir, drivers: { claude: d.make }, version: async () => '' });
    const s = await host.open(id, { cwd: path.join(top, id), spec: { agent: 'claude' } });
    s.send('把这件事做了'); live(d);
    host.shutdown(); await host.flush();
    const got = (await createArchive({ dir: archiveDir }).recent(id, { home: path.join(top, id) })).map(x => x.text);
    assert.ok(got.includes('把这件事做了'), id);
    if (id === '半句') assert.ok(got.includes('写了很长一段'));
  }
});

const switchRig = ({ held, dir, ensure = async () => ({ ok: true, kind: 'chat' }) }) => {
  let agent = 'claude'; const said = [], cleared = [];
  const store = { find: async id => ({ id }), ownAgent: async () => agent, ownTunes: async () => ({}), setAgent: async (_, a) => { agent = a; }, setTune: async () => {}, setHandoff: async () => {}, doneHandoff: async () => {} };
  const agents = { names: async () => [{ id: 'claude', name: 'Claude' }, { id: 'codex', name: 'Codex' }], shell: async id => ({ id, tune: {} }), choices: async () => ({ models: [], efforts: [] }) };
  const reply = j => ({ ok: true, status: 200, json: async () => j });
  const chat = { ensure, term: async (api, o = {}) => {
    if (api === 'close') return reply(await held());
    if (api === 'agent/send') said.push(o.body.text);
    if (api === 'agent/switching' && o.body.clear) cleared.push(o.id);
    return reply({ sessions: [] });
  } };
  const make = () => createSwitch({ agents, chat, store, dir: path.join(dir, 'h'), wait: 1, holdMs: 30, pendingFile: path.join(dir, 'pending.json'), usage: { forModel: async () => [] } });
  return { make, said, cleared, agent: () => agent };
};

test('等着换 Agent 时又改主意换回来：正在问的那一次也作罢', async t => {
  let n = 0, gate; const wait = new Promise(r => { gate = r; });
  const r = switchRig({ dir: await temp(t), held: async () => { if (++n === 1) return { held: true, reason: 'bg' }; await wait; return {}; } });
  const sw = r.make();
  assert.equal((await sw.move('a', 'codex')).held, true);
  await until(() => n >= 2, '定时器去问第二次');
  await sw.move('a', 'claude');
  gate();
  await until(() => r.cleared.length > 0, '「等待切换」的提示收掉');
  for (let i = 0; i < 5; i++) await new Promise(setImmediate);
  assert.equal(r.agent(), 'claude'); assert.ok(r.cleared.length, '「等待切换」的提示收掉');
});

test('等着换 Agent 时主服务重启：新的主服务接着等、换过去，并替用户说接着做', async t => {
  let busy = true; const dir = await temp(t), r = switchRig({ dir, held: async () => (busy ? { held: true, reason: 'bg' } : {}) });
  await r.make().move('a', 'codex', { label: 'Codex X', say: '接着做' });
  await until(async () => (await readFile(path.join(dir, 'pending.json'), 'utf8').catch(() => '')).includes('codex'), '落盘');
  // 换一个实例接手（旧的那个的定时器也在，两边谁先换过去都一样）
  busy = false;
  await r.make().resume();
  assert.equal(r.agent(), 'codex'); assert.ok(r.said.includes('接着做'));
});

test('额度用完换备用模型：后台还挂着换不过去时不往旧 Agent 发话', async () => {
  const sent = [], moved = [];
  const chat = { ensure: async () => ({ ok: true }), term: async (api, o) => { if (api === 'sessions') return { ok: true, json: async () => ({ sessions: [{ id: 'p', phase: 'error', limit: { at: 1 } }] }) }; sent.push(o.body.text); return { ok: true }; } };
  const switcher = { usage: { forModel: async () => [] }, current: async () => ({ agent: 'claude', model: 'a' }), catalog: async () => [{ agent: 'claude', group: 'Claude', model: 'a', name: 'A' }, { agent: 'codex', group: 'Codex', model: 'b', name: 'B' }], move: async (id, to, o) => { moved.push(o.say); return { held: true }; } };
  const l = createLimits({ chat, switcher, agents: { onLimit: async () => ({ mode: 'switch', fallbacks: ['codex:b'] }) }, store: { setTune: async () => {} }, log: () => {} });
  await l.check(); await l.check(); l.stop();
  assert.equal(moved.length, 1); assert.match(moved[0], /换成 Codex B 接着做/); assert.deepEqual(sent, []);
});

test('重启后接着做后台的活：发完以后读后台失败，也不从头再发', async t => {
  const file = path.join(await temp(t), 'w.json'); let gen = 'A', broken = false; const sent = [];
  const r = createBgResume({ file, gen: async () => genOf(gen), waitingAll: async () => { if (broken) throw new Error('读不到进程表'); return { a: [{ kind: 'job', name: '导出' }] }; }, send: async id => { sent.push(id); return true; } });
  await r.tick(); gen = 'B'; broken = true;
  for (let i = 0; i < 3; i++) await r.tick().catch(() => {});
  assert.deepEqual(sent, ['a']);
});

test('用量记录里的恢复时间早就过了：不当成过期一直重取', async () => {
  let n = 0, fresh = 0; const old = Math.floor(Date.now() / 1000) - 3600;
  const u = createUsage({ onFresh: () => fresh++, codex: async () => { n++; return { rate_limits: { primary: { used_percent: 100, window_minutes: 300, resets_at: old } } }; } });
  for (let i = 0; i < 10; i++) { await u.forModel('codex', 'x').catch(() => []); await sleep(2); }
  assert.equal(n, 1, `取了 ${n} 次`); assert.equal(fresh, 0);
});

test('报警时对话服务不在：记下来，恢复后补送，主服务重启也记得；系统通知只弹一次', async t => {
  const home = await temp(t); let up = false; const sent = [], notes = [];
  const chat = { ensure: async () => ({ ok: up, kind: 'chat' }), term: async (_, o) => { sent.push(o.body.text); return { ok: true }; } };
  const make = () => createAlerts({ home, chat, auto: async () => true, notify: () => notes.push(1), retryMs: 30 });
  assert.deepEqual(await make().report({ to: 'a', text: '⚠️ 坏了', key: 'k' }), { sent: '', filed: '' });
  up = true;
  const b = make(); await b.retry(); await b.retry();
  await until(async () => sent.length > 0 && (await readFile(path.join(home, 'alerts-pending.json'), 'utf8').catch(() => '')).trim() === '[]', '补送并清空');
  assert.equal(notes.length, 1); assert.ok(sent.every(x => /坏了/.test(x)));
  assert.deepEqual(JSON.parse(await readFile(path.join(home, 'alerts-pending.json'), 'utf8')), []);
});

test('后台一直做的事连着三次不成才报，成一次从头数；断网就会失败的不报', async () => {
  const got = [], a = createAlerts({ notify: (x, y) => got.push(y) });
  const w = a.streak('x', '清扫停了', '说明');
  w.fail(new Error('1')); w.fail(new Error('2')); w.ok(); w.fail(new Error('3')); w.fail(new Error('4'));
  for (let i = 0; i < 5; i++) await new Promise(setImmediate);
  assert.equal(got.length, 0);
  w.fail(new Error('5'));
  await until(() => got.length === 1, '第三次失败报出');
  const asked = []; createMaintenance({ tasks: [{ id: 'a', interval: 1, delay: 1, run() {} }, { id: 'b', offline: true, interval: 1, delay: 1, run() {} }], streak: t => { asked.push(t.id); return null; } });
  assert.deepEqual(asked, ['a']);
});

test('换了一个主服务以后，后台进程和服务出错退出照样报；被收掉的不报', { skip: IS_WIN && 'Windows 上 spawnCommand 不 detached（防孙进程弹黑窗），父进程退出时子进程跟着停' }, async t => {
  const home = await temp(t), tree = { nodes: async () => [n], find: async () => n, trail: async () => [n] };
  const slash = p => String(p).replace(/\\/g, '/');
  const go = path.join(home, 'go'), stop = path.join(home, 'stop'), waitJs = path.join(home, 'wait.cjs');
  await writeFile(waitJs, `const fs = require('fs'); const [g, c] = process.argv.slice(2); const end = Date.now() + 15000; const t = setInterval(() => { if (fs.existsSync(g) || Date.now() > end) { clearInterval(t); process.exit(Number(c)); } }, 30);\n`);
  const waitExit = code => `"${slash(process.execPath)}" "${slash(waitJs)}" "${slash(go)}" ${code}`;
  const stayAlive = `"${slash(process.execPath)}" "${slash(waitJs)}" "${slash(stop)}" 0`;
  const n = { id: 'demo', name: '演示', services: [{ name: '会崩', command: waitExit(3), cwd: home, port: 0 }, { name: '被收', command: stayAlive, cwd: home, port: 0 }, { name: '有口', command: `"${slash(process.execPath)}" -e ""`, cwd: home, port: 1 }] };
  const reports = [], crashes = [], mk = a => createRuns({ home, tree, rootDir: home, shell, listeners: async () => new Map(), rows: async () => [], cwds: async () => new Map(), alerts: a });
  const pid = async k => JSON.parse(await readFile(path.join(home, 'procs.json'), 'utf8'))[`demo/${k}`].pid;
  // 上一个主服务：另起一个进程，起好就没了
  const old = `import { createRuns } from ${JSON.stringify(new URL('../core/runs.mjs', import.meta.url).href)}; import { createProcs } from ${JSON.stringify(new URL('../core/procs.mjs', import.meta.url).href)};
    const n = ${JSON.stringify(n)}, home = ${JSON.stringify(home)}, shell = ${JSON.stringify(shell)}, tree = { nodes: async () => [n], find: async () => n, trail: async () => [n] };
    await createRuns({ home, tree, rootDir: home, shell }).start({ from: 'demo', name: '上传', command: ${JSON.stringify(waitExit(4))}, idle: 0 });
    const p = createProcs({ home, tree, shell }); await p.start('demo', '会崩'); await p.start('demo', '被收'); process.exit(0);`;
  const was = spawn(process.execPath, ['--input-type=module', '-e', old], { stdio: ['ignore', 'ignore', 'inherit'] });
  assert.equal(await new Promise(r => was.once('exit', r)), 0);
  const run = Object.values(JSON.parse(await readFile(path.join(home, 'runs.json'), 'utf8')))[0];
  const dead = await pid('会崩'), kill = await pid('被收');
  const second = mk({ report: async r => { reports.push(r.text); } });
  const p2 = createProcs({ home, tree, shell, onCrash: x => { crashes.push([x.name, x.code]); }, listeners: async () => new Map(), links: async () => [], rows: async () => [], isUp: async () => false });
  await writeFile(go, ''); killTree(kill); await writeFile(stop, '');
  await until(() => !alive(dead) && !alive(run.pid) && !alive(kill), '都退了');
  await second.sweep(); await second.sweep(); await p2.tick(); await p2.tick();
  assert.equal(reports.filter(x => /退出码 4/.test(x)).length, 1); assert.deepEqual(crashes, [['会崩', 3]]);
});

test('新主服务接手已退出的后台进程与服务：按退出码文件补报异常退出，信号收掉的不报且不重复报', async t => {
  const home = await temp(t), logs = path.join(home, 'logs');
  await mkdir(logs, { recursive: true });
  const n = { id: 'demo', name: '演示', services: [{ name: '会崩', command: 'x', cwd: home, port: 0 }, { name: '被收', command: 'x', cwd: home, port: 0 }] };
  const tree = { nodes: async () => [n], find: async () => n, trail: async () => [n] };
  const codeOf = key => path.join(logs, `svc-${createHash('sha1').update(key).digest('hex').slice(0, 16)}.code`);
  await writeFile(path.join(home, 'runs.json'), JSON.stringify({ r1: { id: 'r1', from: 'demo', name: '上传', command: 'x', cwd: home, port: 0, pid: 99999999, idle: 0, at: 1, reg: 1 } }));
  await writeFile(path.join(logs, 'run-r1.exit'), '4\n');
  await writeFile(path.join(home, 'procs.json'), JSON.stringify({ 'demo/会崩': { pid: 99999998, at: 1, command: 'x' }, 'demo/被收': { pid: 99999997, at: 1, command: 'x' } }));
  await writeFile(codeOf('demo/会崩'), '3\n');
  await writeFile(codeOf('demo/被收'), '143\n');
  const reports = [], crashes = [];
  const second = createRuns({ home, tree, rootDir: home, shell, listeners: async () => new Map(), rows: async () => [], cwds: async () => new Map(), alive: () => false, alerts: { report: async r => { reports.push(r.text); } } });
  const p2 = createProcs({ home, tree, shell, onCrash: x => { crashes.push([x.name, x.code]); }, listeners: async () => new Map(), links: async () => [], rows: async () => [], isUp: async () => false });
  await second.sweep(); await second.sweep(); await p2.tick(); await p2.tick();
  assert.equal(reports.filter(x => /退出码 4/.test(x)).length, 1);
  assert.deepEqual(crashes, [['会崩', 3]]);
});

test('服务的端口上碰巧是别的程序：闲了不收、手动停说清楚，那个程序好好的', async t => {
  const home = await temp(t), away = await temp(t), dir = path.join(home, 'svc'); await mkdir(dir);
  const other = spawn(process.execPath, ['-e', "require('http').createServer().listen(0,'127.0.0.1',function(){console.log(this.address().port)})"], { cwd: away, stdio: ['ignore', 'pipe', 'inherit'] });
  try {
    const port = Number(await new Promise(r => other.stdout.once('data', r)));
    const n = { id: 'demo', name: '演示', services: [{ name: '小站', command: 'true', cwd: dir, port, idle: 1 }] };
    let clock = 1e6;
    const p = createProcs({ home, tree: { nodes: async () => [n], find: async () => n, trail: async () => [n] }, shell, now: () => clock, links: async () => [] });
    await p.tick(); clock += 10 * 60e3; await p.tick();
    await assert.rejects(p.stop('demo', '小站'), /别的程序/);
    assert.ok(alive(other.pid));
  } finally {
    if (other.exitCode == null) { const exited = new Promise(r => other.once('exit', r)); killTree(other.pid); await exited; }
  }
});

test('看门狗只停真是自己的旧进程：号给了别的程序的不碰', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'handover-'));
  let other, dog;
  t.after(async () => {
    for (const p of [dog, other]) {
      if (!p) continue;
      if (p.exitCode === null && p.signalCode === null) { const exited = new Promise(r => p.once('exit', r)); p.kill(); await exited; }
    }
    await rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  });
  other = spawn(process.execPath, ['-e', 'setInterval(()=>{},1e5)'], { stdio: 'ignore' });
  await writeFile(path.join(dir, 'watchdog.pid'), JSON.stringify({ pid: other.pid, at: Date.now() - 3600e3 }));
  dog = spawn(process.execPath, [path.join(plat, 'bin', 'app-watchdog.mjs'), '--pid', String(process.pid), '--user-data', dir, '--poll', '100'], { stdio: 'ignore' });
  // 看门狗正在写的那一下读到的是半截，下一圈再读
  const holder = async () => { try { return JSON.parse(await readFile(path.join(dir, 'watchdog.pid'), 'utf8')).pid; } catch { return 0; } };
  await until(async () => await holder() === dog.pid, '看门狗接手');
  assert.ok(alive(other.pid));
});

test('跨对话派出去的任务：主服务重启后回话照样送到，送完划掉', async t => {
  const home = await temp(t), nodes = [{ id: 'a', name: '甲', dir: home }, { id: 'b', name: '乙', dir: home }];
  let done = false, mark = ''; const back = [];
  const reply = j => ({ ok: true, status: 200, json: async () => j });
  const chat = { ensure: async () => ({ ok: true, kind: 'chat' }), term: async (api, o = {}) => {
    if (api === 'sessions') return reply({ sessions: [{ id: 'b', phase: done ? 'done' : 'run' }] });
    if (api === 'agent/snapshot') return reply({ items: [{ k: 'me', text: mark }, ...(done ? [{ k: 'ai', text: '办好了' }] : [])] });
    if (o.id === 'b') mark = o.body.text; else back.push(o.body.text);
    return reply({});
  } };
  const make = () => createRelay({ home, tree: { nodes: async () => nodes }, talks: { all: async () => ({}) }, chat, pollMs: 10, notify: () => {} });
  const one = make();
  // 派的时候乙是闲的
  const was = chat.term; chat.term = async (api, o) => (api === 'sessions' ? reply({ sessions: [] }) : was(api, o));
  await one.send({ from: 'a', to: 'b', text: '查一下' }); chat.term = was;
  const open = path.join(home, 'relays-open.json');
  await until(async () => (await readFile(open, 'utf8').catch(() => '')).includes('"b"'), '落盘');
  one.stopAll();
  const two = make(); await two.resume();
  assert.equal(two.relays().length, 1);
  done = true;
  await until(() => back.length > 0, '回话送到'); assert.match(back[0], /办好了/);
  await until(async () => (await readFile(open, 'utf8')).trim() === '[]', '划掉'); two.stopAll();
  assert.equal(back.length, 1);
});

test('定时交给 Agent 的任务出错：报进对话；手动停的不报', async t => {
  const home = await temp(t), n = { id: 'a', name: '甲', dir: path.join(home, 'a') }; await mkdir(n.dir);
  let clock = new Date(2026, 11, 16, 3, 0).getTime(), mark = ''; const reports = [];
  const chat = { ensure: async () => ({ ok: true, kind: 'chat' }), term: async (api, o) => {
    if (api === 'agent/send') { mark = o.body.text; return { ok: true }; }
    const j = api === 'sessions' ? { sessions: [{ id: 'a', phase: 'error' }] } : { items: [{ k: 'me', text: mark }, { k: 'note', text: '服务出错' }] };
    return { ok: true, status: 200, json: async () => j };
  } };
  const s = createSchedules({ home, tree: { nodes: async () => [n], find: async () => n }, chat, shell, notify: () => {}, now: () => clock, alerts: { report: async r => { reports.push(r.text); return {}; } } });
  await s.save('a', { name: '早报', when: '0 4 * * *', prompt: '写早报' });
  await s.tick(); clock += 3600e3; await s.tick(); clock += 120e3; await s.check();
  assert.equal(reports.length, 1); assert.match(reports[0], /早报」按时跑出错了】出错了：服务出错/);
});

test('存储清点写不进去：歇一阵再数，不跟着「变了」一遍遍扫', async t => {
  const top = await temp(t), home = path.join(top, 'file'); await writeFile(home, '');   // 数据目录是个文件，写不进
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('不联网'); });   // 不去问 Hugging Face 模型干什么用的
  let events = 0, inv; const again = () => { if (++events < 8) void inv.get(); };
  inv = createInventory({ home, tree: { nodes: async () => [] }, toolsDir: path.join(top, 't'), trash: path.join(top, 'trash'), codeDir: '', onChange: again });
  assert.equal((await inv.get()).scanning, true);
  // 要真数一遍本机的工具和缓存，机器忙时要好一会儿
  await until(() => events > 0, '第一次失败', 60000);
  await until(async () => (await inv.get()).failed === true, '记下失败并进入冷却');
  for (let i = 0; i < 5; i++) await new Promise(setImmediate);
  assert.equal(events, 1); assert.equal((await inv.get()).failed, true);
});

test('换 Agent 时原来那段没开着：交接稿照对话目录里的档案写；对话服务没回话时先等着，不写空稿', async t => {
  const dir = await temp(t), cwd = path.join(dir, 'c');
  await createArchive({ dir: path.join(dir, 'a') }).append('a', [{ k: 'me', text: '清空以前的', at: 1000 }, { k: 'me', text: '把封面改成蓝色', at: 5000 }, { k: 'ai', text: '改好了', at: 6000 }], { home: cwd });
  let agent = 'claude', up = false, file = '';
  const store = { find: async id => ({ id }), resolve: async () => ({ cwd, spec: { clearedAt: 2000 } }), ownAgent: async () => agent, ownTunes: async () => ({}), setAgent: async (_, a) => { agent = a; }, setTune: async () => {}, setHandoff: async (_, h) => { file = h.file; }, doneHandoff: async () => {} };
  const agents = { names: async () => [{ id: 'claude', name: 'Claude' }, { id: 'codex', name: 'Codex' }], shell: async id => ({ id, tune: {} }) };
  const chat = { ensure: async () => ({ ok: true }), term: async api => { if (!up) throw new Error('对话服务没起来'); return api === 'agent/snapshot' ? { ok: false, status: 404 } : { ok: true, json: async () => (api === 'sessions' ? { sessions: [] } : {}) }; } };
  const sw = createSwitch({ agents, chat, store, dir: path.join(dir, 'h'), wait: 1, holdMs: 10, usage: {} });
  assert.equal((await sw.move('a', 'codex')).held, true);
  assert.equal(agent, 'claude'); assert.equal(file, '');
  up = true;
  await until(() => agent === 'codex' && file, '对话服务起来后换过去');
  const text = await readFile(file, 'utf8');
  assert.match(text, /把封面改成蓝色[\s\S]*改好了/); assert.ok(!text.includes('清空以前的'), '清空过的不带'); assert.ok(!text.includes('读不到'));
});

test('清空对话那一刻本地还在月底、按世界时已到下个月：清空后说的照样读得到', async t => {
  const dir = await temp(t), home = path.join(dir, 'c'), a = createArchive({ dir: path.join(dir, 'a') });
  // 月末最后一小时和月初第一小时各试一次：时区在哪边都碰得到
  for (const end of [new Date(2026, 5, 30, 23, 0).getTime(), new Date(2026, 6, 1, 0, 30).getTime()]) {
    await a.append('a', [{ k: 'me', text: `新话${end}`, at: end + 60e3 }], { home });
    assert.ok((await a.recent('a', { home, since: end })).some(x => x.text === `新话${end}`));
  }
});

test('写档案失败一次：恢复后同样的几条补得上', async t => {
  const dir = await temp(t), home = path.join(dir, 'c'), a = createArchive({ dir: path.join(dir, 'a') }), items = [{ k: 'me', text: '别丢', at: Date.now() }];
  const month = path.join(home, '.catbox', 'history', a.monthOf(items[0].at));
  await mkdir(path.join(month, 'talk.jsonl'), { recursive: true });   // 占着文件名的目录：写必定失败
  await assert.rejects(a.append('a', items, { home }));
  await rm(month, { recursive: true });
  assert.equal(await a.append('a', items, { home }), 1);
  assert.equal(await a.append('a', items, { home }), 0, '写成了的不重复记');
  assert.deepEqual((await a.recent('a', { home })).map(x => x.text), ['别丢']);
});
