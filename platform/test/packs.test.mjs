// 功能包的服务端：没开零负担、各跑各的进程、坏了只坏自己、只能写自己的目录、后台任务打开才登记关掉就撤、包没了自动撤、关了数据留着
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { renameRetry } from '../lib/portable.mjs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCatbox } from '../server.mjs';
import { createCards, readCards } from '../lib/cards.mjs';
import { alive, shellArgv } from '../lib/os.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
async function pack(dir, id, { card = {}, api = '', ui = true } = {}) {
  await mkdir(path.join(dir, id), { recursive: true });
  const w = (f, s) => writeFile(path.join(dir, id, f), s);
  await w('card.json', JSON.stringify({ name: `包${id}`, description: '说明', en: { name: id, description: 'About' }, preview: 'p.svg', ...card }));
  await w('p.svg', '<svg xmlns="http://www.w3.org/2000/svg"/>');
  if (ui) await w('card.js', 'export default () => {}');
  if (api) await w('api.mjs', api);
}
const task = { id: 'night', name: '夜里算一遍', en: { name: 'Nightly pass' }, when: 'nightly' };
const gone = async pid => { for (let i = 0; i < 200 && alive(pid); i++) await new Promise(r => setTimeout(r, 25)); return !alive(pid); };

test('后台接口：没开的不起进程；各在各的进程；读得到公共接口；写不了别处；死循环、崩溃、超时只停自己；关掉就收', { timeout: 60000 }, async () => {
  const top = await realpath(await mkdtemp(path.join(tmpdir(), 'packs-'))), dir = path.join(top, 'shipped'), file = path.join(top, 'chat', 'cards.json'), shared = path.join(top, 'shared.mjs'), logs = [];
  await writeFile(shared, 'export const fans = () => [1, 2, 3];');
  const ok = 'import { writeFileSync, existsSync, readFileSync } from "node:fs"; import path from "node:path"; const f = c => path.join(c.dataDir, "n"); export async function handle(req, ctx) { if (req.path === "/pid") return { pid: process.pid }; if (req.path === "/out") { try { writeFileSync(path.join(ctx.dataDir, "..", "..", "x"), "1"); return "写出去了"; } catch (e) { return e.code; } } if (req.method === "POST") { writeFileSync(f(ctx), String(req.body.n)); return { status: 201, body: { ok: true } }; } return { n: existsSync(f(ctx)) ? readFileSync(f(ctx), "utf8") : null, fans: (await ctx.shared.fans()).length, q: req.query.q }; }';
  await pack(dir, 'good', { api: ok }); await pack(dir, 'other', { api: ok });
  await pack(dir, 'loop', { card: { timeout: 1 }, api: 'export function handle() { for (;;); }' });
  await pack(dir, 'crash', { api: 'export function handle() { process.exit(3); }' });
  await pack(dir, 'throws', { api: 'export function handle() { throw new Error("机密路径 /x"); }' });
  await pack(dir, 'svc', { card: { service: ['node', 'serve.mjs'] }, api: 'export async function handle(req, ctx) { const u = await ctx.service(); return { said: await (await fetch(u)).text(), pid: Number(await (await fetch(u + "/pid")).text()) }; }' });
  await writeFile(path.join(dir, 'svc', 'serve.mjs'), 'import http from "node:http"; http.createServer((q, r) => r.end(q.url === "/pid" ? String(process.pid) : "服务在")).listen(process.env.PORT, "127.0.0.1");');
  const c = createCards({ dir, file, page: 'stats', shared, log: m => logs.push(m) });
  const get = (id, p = '/', x = {}) => c.call(id, { path: p, ...x });
  try {
    assert.equal((await get('good')).status, 404, '没开的不给用');
    assert.equal(existsSync(path.join(top, 'chat')), false, '没开的什么都不建');
    await c.save({ on: { good: true, other: true, loop: true, crash: true, throws: true } });
    assert.deepEqual(await get('good', '/', { query: { q: '甲' } }), { status: 200, body: { n: null, fans: 3, q: '甲' } });
    const a = (await get('good', '/pid')).body.pid, b = (await get('other', '/pid')).body.pid;
    assert.ok(a !== b && a !== process.pid, '各在各的进程');
    if (process.allowedNodeEnvironmentFlags.has('--permission')) assert.equal((await get('good', '/out')).body, 'ERR_ACCESS_DENIED');
    assert.deepEqual(await get('good', '/', { method: 'POST', body: { n: 7 } }), { status: 201, body: { ok: true } });
    // 别人死循环的时候，这边照常
    const [stuck, fine] = await Promise.all([get('loop'), get('good')]);
    assert.deepEqual([stuck.status, fine.status, fine.body.n], [504, 200, '7']);
    const bad = await get('throws'); assert.deepEqual([bad.status, bad.body.error], [500, '这个功能出错了'], '不露内部报错'); assert.match(logs.join('\n'), /机密路径/);
    for (let i = 0; i < 3; i++) assert.equal((await get('crash')).status, 503);
    assert.match((await get('crash')).body.error, /歇一分钟/, '接连崩的不一直重起');
    assert.equal((await get('good', '/pid')).body.pid, a, '别人崩了，它的进程没动');
    // 自带的服务：打开前要确认；用到才起；关掉跟着收
    const ask = await c.handle('POST', { on: { svc: true } });
    assert.deepEqual([ask.status, ask.body.ask[0].service], [409, true]);
    await c.save({ on: { svc: true }, confirm: ['svc'] });
    const s = (await get('svc')).body; assert.equal(s.said, '服务在');
    await c.save({ on: { svc: false, good: false } });
    assert.ok(await gone(s.pid) && await gone(a), '关掉就收干净');
    // 关了数据留着，再开接着用；删数据要先关
    assert.equal((await c.list()).cards.find(x => x.id === 'good').hasData, true);
    await c.save({ on: { good: true } }); assert.equal((await get('good')).body.n, '7');
    assert.equal((await c.handle('POST', { wipe: 'good' })).status, 400);
    await c.save({ on: { good: false } }); await c.save({ wipe: 'good' });
    assert.equal(existsSync(path.join(top, 'chat', 'packs', 'stats', 'good')), false);
    // 界面文件：只给几种，不给后台代码，跳不出去
    assert.ok(await c.asset('good', 'card.js')); for (const [id, f] of [['good', 'api.mjs'], ['good', '../other/card.js'], ['../shipped/good', 'card.js'], ['good', 'card.json.bak']]) assert.equal(await c.asset(id, f), '');
  } finally { c.close(); await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});

test('写得不对的不收；本机写的单独放、编号带 my-、打开要确认', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'packs-bad-')), dir = path.join(top, 'shipped'), chat = path.join(top, 'chat'), mine = path.join(chat, 'my-packs', 'stats');
  try {
    await pack(dir, 'a', { card: { on: true, tasks: [{ ...task, prompt: '看看' }] } });
    await pack(dir, 'b', { card: { tasks: [{ ...task, when: '* * * * *', prompt: 'x' }] } });
    await pack(dir, 'c', { card: { tasks: [task] } }); await pack(dir, 'my-d'); await pack(mine, 'e'); await pack(mine, 'my-f');
    const { problems, cards } = await readCards(dir);
    assert.deepEqual(cards, []); const all = problems.join('\n');
    for (const re of [/a：.*不能默认打开/, /b：.*when 只能写/, /c：.*既没有 prompt 也没有 api\.mjs/, /my-d：.*留给本机写的/]) assert.match(all, re);
    assert.match((await readCards(mine, { local: true })).problems.join(), /e：.*以 my- 开头/);
    const c = createCards({ dir, file: path.join(chat, 'cards.json'), page: 'stats' });
    assert.deepEqual((await c.list()).cards.map(x => [x.id, x.local, x.on]), [['my-f', true, false]]);
    const r = await c.handle('POST', { on: { 'my-f': true } });
    assert.deepEqual([r.status, r.body.ask[0].local], [409, true]);
    assert.equal((await c.save({ on: { 'my-f': true }, confirm: ['my-f'] })).cards[0].on, true);
  } finally { await rm(top, { recursive: true, force: true }); }
});

test('后台任务：确认了才登记进平台定时；用户改的不覆盖；真跑一次；关掉、包没了都撤；平台不在就不算打开；独立运行打开页面时补跑', { timeout: 60000 }, async () => {
  const top = await realpath(await mkdtemp(path.join(tmpdir(), 'packs-task-'))), home = path.join(top, 'home'), chat = path.join(top, '看板'), dir = path.join(top, 'ship ped\'s'), file = path.join(chat, '.catbox', 'cards.json');
  await mkdir(home, { recursive: true }); await mkdir(path.join(chat, '.catbox'), { recursive: true });
  await writeFile(path.join(chat, '.catbox', 'chat.json'), JSON.stringify({ id: 'board', name: '看板' })); await writeFile(path.join(home, 'roots.json'), JSON.stringify([{ id: 'board', dir: chat }]));
  const api = 'import { appendFileSync } from "node:fs"; import path from "node:path"; export const tasks = { night: ctx => { appendFileSync(path.join(ctx.dataDir, "ran"), "x"); return "算好了"; } };';
  await pack(dir, 'calc', { card: { tasks: [task, { id: 'talk', name: '写一句', en: { name: 'Write' }, when: '30 9 * * 1', prompt: '写一句总结' }], needs: { tools: ['restic'], connections: ['instagram'] } }, api });
  await pack(dir, 'plain');
  const box = createCatbox({ home, selfDir: plat, catboxDir: path.join(top, 'nest'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const platform = `http://127.0.0.1:${box.server.address().port}`, make = x => createCards({ dir, file, page: 'stats', chat, platform, log: () => {}, ...x });
  const c = make(), sched = async () => JSON.parse(await readFile(path.join(chat, '.catbox', 'schedules.json'), 'utf8').catch(() => '[]')), ran = () => readFile(path.join(chat, '.catbox', 'packs', 'stats', 'calc', 'ran'), 'utf8').catch(() => '');
  const post = (p, b) => fetch(`${platform}${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' }, body: JSON.stringify(b) });
  try {
    await c.save({ on: { plain: true } }); assert.deepEqual(await sched(), [], '没有任务的不碰定时');
    const r = await c.handle('POST', { on: { calc: true } });
    assert.equal(r.status, 409); assert.deepEqual(r.body.ask[0].tasks.map(t => [t.name, t.when, t.ai]), [['夜里算一遍', 'nightly', false], ['写一句', '30 9 * * 1', true]]);
    assert.ok(r.body.ask[0].lacking.some(x => x.kind === 'connection' && x.id === 'instagram'), '缺账号说出来');
    assert.deepEqual(await sched(), []); assert.equal((await c.list()).cards.find(x => x.id === 'calc').on, false);
    await c.save({ on: { calc: true }, confirm: ['calc'] });
    let l = await sched();
    assert.deepEqual(l.map(t => [t.id, t.name, t.when, !!t.command, !!t.prompt]), [['pack.stats.calc.night', '包calc · 夜里算一遍', 'nightly', true, false], ['pack.stats.calc.talk', '包calc · 写一句', '30 9 * * 1', false, true]]);
    // 照登记的那条命令真跑一次（与定时调度同样走 shellArgv，跨 Mac / Windows）
    const [sh, ...shFlags] = shellArgv();
    const out = await new Promise(ok => execFile(sh, [...shFlags, l[0].command], { cwd: chat, env: { ...process.env, CATBOX_API: platform } }, (e, o, x) => ok(`${o}${x}`)));
    assert.match(out, /^算好了/); assert.equal(await ran(), 'x');
    // 用户暂停了一条、删了一条：再对一遍也不改回来
    await post('/api/schedules/toggle', { owner: 'board', id: 'pack.stats.calc.night', off: true }); await post('/api/schedules/remove', { owner: 'board', id: 'pack.stats.calc.talk' });
    await make().sync(); l = await sched(); assert.deepEqual(l.map(t => [t.id, t.off]), [['pack.stats.calc.night', true]]);
    await c.save({ on: { calc: false } }); assert.deepEqual(await sched(), [], '关掉就撤');
    // 关着的时候旧命令还是被叫到：不跑
    await new Promise(ok => execFile(sh, [...shFlags, l[0].command], { cwd: chat, env: { ...process.env, CATBOX_API: platform } }, ok)); assert.equal(await ran(), 'x');
    // 平台不在：不算打开，说清楚
    const off = await make({ platform: 'http://127.0.0.1:9' }).handle('POST', { on: { calc: true }, confirm: ['calc'] });
    assert.equal(off.status, 502); assert.match(off.body.error, /没登记上/); assert.equal((await c.list()).cards.find(x => x.id === 'calc').on, false);
    // 升级后包没了：平台到点那一圈自己撤，用户自己的定时不动
    await c.save({ on: { calc: true }, confirm: ['calc'] }); await post('/api/schedules/save', { owner: 'board', task: { name: '自己的', when: '0 9 * * *', prompt: 'x' } });
    await rm(path.join(dir, 'calc'), { recursive: true });
    await box.schedules.tick();
    assert.deepEqual((await sched()).map(t => t.name), ['自己的']);
    // 独立运行：没有平台，打开页面时补跑一次，20 小时内不重跑
    await pack(dir, 'calc', { card: { tasks: [task] }, api });
    const solo = createCards({ dir, file: path.join(top, 'solo', 'cards.json'), page: 'stats', log: () => {} }), soloRan = path.join(top, 'solo', 'packs', 'stats', 'calc');
    try {
      await solo.save({ on: { calc: true }, confirm: ['calc'] });
      for (let i = 0; i < 200 && !existsSync(path.join(soloRan, '.last-night')); i++) { await solo.list(); await new Promise(ok => setTimeout(ok, 25)); }
      await solo.list(); assert.equal(await readFile(path.join(soloRan, 'ran'), 'utf8'), 'x');
    } finally { solo.close(); }
  } finally { c.close(); box.server.closeAllConnections?.(); box.server.close(); await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});

const until = async (ok, what) => { for (let i = 0; i < 400; i++) { const v = await ok(); if (v) return v; await new Promise(r => setTimeout(r, 25)); } assert.fail(`等不到：${what}`); };
// 假的平台：定时存在内存里；refuse(任务) 返回真的那条存不上
function fakePlatform(chat, refuse = () => false) {
  const tasks = new Map(), calls = [], say = (o, status = 200) => new Response(JSON.stringify(o), { status });
  const fetchImpl = async (u, o) => {
    const p = new URL(u).pathname, b = o.body && JSON.parse(o.body);
    if (b) calls.push([p.split('/').at(-1), b.task?.id || b.id]);
    if (p === '/api/tree') return say({ nodes: [{ id: 'board', dir: chat }] });
    if (p === '/api/schedules') return say({ tasks: [...tasks.values()] });
    if (p === '/api/schedules/save') { if (refuse(b.task)) return say({ error: '忙' }, 500); tasks.set(b.task.id, { ...b.task, owner: 'board' }); return say({}); }
    if (p === '/api/schedules/remove') { tasks.delete(b.id); return say({}); }
    return say({}, 404);
  };
  return { tasks, calls, fetchImpl };
}

test('模板服务被强行收掉（来不及收尾）：功能包起的服务、死循环的功能包都跟着没', { timeout: 60000 }, async () => {
  const top = await realpath(await mkdtemp(path.join(tmpdir(), 'packs-kill-'))), dir = path.join(top, 'shipped'), file = path.join(top, 'cards.json'), data = id => path.join(top, 'packs', 'stats', id, 'pid'), pids = [];
  await pack(dir, 'loop', { api: 'import { writeFileSync } from "node:fs"; import path from "node:path"; export function handle(req, ctx) { writeFileSync(path.join(ctx.dataDir, "pid"), String(process.pid)); for (;;); }' });
  await pack(dir, 'svc', { card: { service: ['node', 'serve.mjs'] }, api: 'export async function handle(req, ctx) { await ctx.service(); return {}; }' });
  await writeFile(path.join(dir, 'svc', 'serve.mjs'), 'import http from "node:http"; import { writeFileSync } from "node:fs"; import path from "node:path"; http.createServer((q, r) => r.end("ok")).listen(process.env.PORT, "127.0.0.1", () => writeFileSync(path.join(process.env.DATA_DIR, "pid"), String(process.pid)));');
  await writeFile(file, JSON.stringify({ stats: { on: { loop: true, svc: true } } }));
  const host = spawn(process.execPath, ['--input-type=module', '-e', `const { createCards } = await import(${JSON.stringify(new URL('../lib/cards.mjs', import.meta.url).href)}); const c = createCards({ dir: ${JSON.stringify(dir)}, file: ${JSON.stringify(file)}, page: 'stats' }); c.call('loop', {}); c.call('svc', {}); setInterval(() => {}, 1000);`], { stdio: 'ignore' });
  try {
    for (const id of ['loop', 'svc']) pids.push(Number(await until(() => readFile(data(id), 'utf8').catch(() => ''), `${id} 起来`)));
    assert.ok(pids.every(alive));
    host.kill('SIGKILL');
    assert.deepEqual(await Promise.all(pids.map(gone)), [true, true], '死循环的、常驻服务都收掉');
  } finally { host.kill('SIGKILL'); for (const p of pids) if (alive(p)) process.kill(p, 'SIGKILL'); await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});

test('几个后台任务只登记成一半：不算打开，已经登记的那条也撤掉；当时撤不掉的下次再撤', async () => {
  const top = await realpath(await mkdtemp(path.join(tmpdir(), 'packs-half-'))), chat = path.join(top, 'chat'), dir = path.join(top, 'shipped'), file = path.join(chat, '.catbox', 'cards.json');
  try {
    await mkdir(chat, { recursive: true });
    await pack(dir, 'two', { card: { tasks: [{ ...task, id: 'a', prompt: 'x' }, { ...task, id: 'b', prompt: 'y' }] } });
    let bad = true, down = false;
    const p = fakePlatform(chat, t => bad && t.id.endsWith('.b')), make = () => createCards({ dir, file, page: 'stats', chat, log: () => {}, fetchImpl: (u, o) => { if (down && u.endsWith('/remove')) throw new Error('断了'); return p.fetchImpl(u, o); } });
    assert.equal((await make().handle('POST', { on: { two: true }, confirm: ['two'] })).status, 502);
    assert.deepEqual(p.calls.map(x => x[0]), ['save', 'save', 'remove']);
    assert.deepEqual([...p.tasks.keys()], [], '登记成的那条撤了，不留着白花 AI 额度');
    down = true;
    assert.equal((await make().handle('POST', { on: { two: true }, confirm: ['two'] })).status, 502);
    assert.deepEqual([...p.tasks.keys()], ['pack.stats.two.a']);
    down = false; await make().sync();
    assert.deepEqual([...p.tasks.keys()], [], '服务下次起来对账时撤');
    bad = false; const last = make(); await last.save({ on: { two: true }, confirm: ['two'] }); await last.sync();   // 等存完后台那次对账也做完
    assert.deepEqual([...p.tasks.keys()], ['pack.stats.two.a', 'pack.stats.two.b']);
  } finally { await rm(top, { recursive: true, force: true }); }
});

test('后台任务正在别的进程里跑：关掉就停；删数据等它停了再删，不会又写回来', { timeout: 60000 }, async () => {
  const top = await realpath(await mkdtemp(path.join(tmpdir(), 'packs-wipe-'))), dir = path.join(top, 'shipped'), file = path.join(top, 'cards.json'), data = path.join(top, 'packs', 'stats', 'busy');
  await pack(dir, 'busy', { card: { tasks: [task] }, api: 'import { mkdirSync, writeFileSync } from "node:fs"; import path from "node:path"; export const tasks = { night: async ctx => { for (;;) { mkdirSync(ctx.dataDir, { recursive: true }); writeFileSync(path.join(ctx.dataDir, "n"), "1"); await new Promise(r => setTimeout(r, 10)); } } };' });
  await writeFile(file, JSON.stringify({ stats: { on: { busy: true } } }));
  // 两份各管各的进程，跟平台定时另起一个进程跑是一回事
  const make = () => createCards({ dir, file, page: 'stats', log: () => {} }), timer = make(), page = make();
  try {
    let ended = null;
    void timer.run('busy', 'night').then(() => { ended = '跑完了'; }, e => { ended = e.status; });
    await until(() => existsSync(path.join(data, 'n')), '任务在写');
    await page.save({ on: { busy: false } });
    assert.equal((await page.handle('POST', { wipe: 'busy' })).status, 200);
    await until(() => ended, '关了就停'); assert.equal(ended, 503);
    assert.equal(existsSync(data), false, '删干净了，没再写回来');
  } finally { timer.close(); page.close(); await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});

test('对话移动以后：本机写的包定时还在、照样跑；早先存的绝对路径也认；平台自己撤的包回来了重新登记，用户删的不登记', { timeout: 60000 }, async () => {
  const top = await realpath(await mkdtemp(path.join(tmpdir(), 'packs-move-'))), home = path.join(top, 'home'), dir = path.join(top, 'shipped'), old = path.join(top, '旧处'), chat = path.join(top, '新处');
  const api = `import { writeFileSync } from "node:fs"; import path from "node:path"; export const tasks = { night: ctx => { writeFileSync(path.join(ctx.dataDir, "ran"), "x"); return "算好了"; } };`;
  await mkdir(home, { recursive: true }); await mkdir(path.join(old, '.catbox'), { recursive: true });
  await writeFile(path.join(old, '.catbox', 'chat.json'), JSON.stringify({ id: 'board', name: '看板' })); await writeFile(path.join(home, 'roots.json'), JSON.stringify([{ id: 'board', dir: old }]));
  await pack(dir, 'ship', { card: { tasks: [{ ...task, id: 'keep' }, { ...task, id: 'drop' }] }, api }); await pack(path.join(old, '.catbox', 'my-packs', 'stats'), 'my-a', { card: { tasks: [task] }, api });
  const open = async () => { const box = createCatbox({ home, selfDir: plat, catboxDir: path.join(top, 'nest'), agentOptions: { models: async () => ({}) } }); await new Promise(r => box.server.listen(0, '127.0.0.1', r)); return box; };
  let box = await open(); const url = () => `http://127.0.0.1:${box.server.address().port}`, close = () => { box.server.closeAllConnections?.(); return new Promise(r => box.server.close(r)); };
  const make = at => createCards({ dir, file: path.join(at, '.catbox', 'cards.json'), page: 'stats', chat: at, platform: url(), log: () => {} });
  const sched = async (at = chat) => JSON.parse(await readFile(path.join(at, '.catbox', 'schedules.json'), 'utf8')), post = (p, b) => fetch(`${url()}${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' }, body: JSON.stringify(b) });
  const mine = 'pack.stats.my-a.night', keep = 'pack.stats.ship.keep', drop = 'pack.stats.ship.drop';
  try {
    await make(old).save({ on: { 'my-a': true, ship: true }, confirm: ['my-a', 'ship'] });
    const row = (await sched(old)).find(t => t.id === mine);
    assert.equal(row.pack, '.catbox/my-packs/stats/my-a');
    assert.equal((await (await fetch(`${url()}/api/schedules?id=board`)).json()).tasks.find(t => t.id === mine).pack, row.pack, '列表带着 pack，撤销时才交得回来');
    await close(); await renameRetry(old, chat); await writeFile(path.join(home, 'roots.json'), JSON.stringify([{ id: 'board', dir: chat }])); box = await open();
    await box.schedules.tick();
    assert.ok((await sched()).some(t => t.id === mine), '搬走以后还在');
    const [sh, ...flags] = shellArgv();
    const out = await new Promise(ok => execFile(sh, [...flags, row.command], { cwd: chat, env: { ...process.env, CATBOX_API: url() } }, (e, o, x) => ok(`${o}${x}`)));
    assert.match(out, /^算好了/, '不等模板服务重启也照样跑'); assert.ok(existsSync(path.join(chat, '.catbox', 'packs', 'stats', 'my-a', 'ran')));
    // 早先存的是旧目录的绝对路径
    await writeFile(path.join(chat, '.catbox', 'schedules.json'), JSON.stringify((await sched()).map(t => (t.id === mine ? { ...t, pack: path.join(old, '.catbox', 'my-packs', 'stats', 'my-a') } : t))));
    await box.schedules.tick();
    assert.ok((await sched()).some(t => t.id === mine), '绝对路径按现在的目录找');
    // 用户删一条、暂停一条；包没了，平台把剩下的撤了
    await post('/api/schedules/remove', { owner: 'board', id: drop }); await post('/api/schedules/toggle', { owner: 'board', id: keep, off: true });
    await renameRetry(path.join(dir, 'ship'), path.join(top, 'away')); await box.schedules.tick();
    assert.deepEqual((await sched()).map(t => t.id), [mine]);
    // 包回来了、模板服务重新起来（头一次取清单时对账）
    await renameRetry(path.join(top, 'away'), path.join(dir, 'ship')); await make(chat).list();
    await until(async () => (await sched()).length > 1, '重新登记');
    assert.deepEqual((await sched()).map(t => [t.id, !!t.off]), [[mine, false], [keep, true]], '平台撤的回来了、还暂停着；用户删的不回来');
    await box.schedules.tick(); assert.equal((await sched()).length, 2);
    assert.deepEqual((await (await fetch(`${url()}/api/schedules?id=board`)).json()).withdrawn, []);
  } finally { await close(); await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});
