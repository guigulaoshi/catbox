// 定时任务碰上停机、改时间、Agent 起不来：该补的补上，不该跑的不跑，没做成的不说成做完了
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createSchedules } from '../core/schedules.mjs';
import { alive, killTree } from '../lib/os.mjs';
import { until } from './_until.mjs';

const at = (d, h, m = 0) => new Date(2026, 5, d, h, m).getTime();
// 假的对话服务：发进去就记一笔；phase 是它现在的样子（空的是没开着），items 是对话记录
async function rig(t, tasks, { start = at(1, 17) } = {}) {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-sched-')), dir = path.join(top, 'p'), home = path.join(top, 'home'), file = path.join(dir, '.catbox', 'schedules.json');
  t.after(() => rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 }));
  await mkdir(path.dirname(file), { recursive: true });
  const nodes = [{ id: 'p', name: '甲', dir }], reply = j => ({ ok: true, status: 200, json: async () => j });
  const r = { file, clock: start, sent: [], reports: [], phase: 'run', items: [], wake: async () => {}, put: list => writeFile(file, JSON.stringify(list)), book: async () => JSON.parse(await readFile(path.join(home, 'schedules', 'state.json'), 'utf8')) };
  await r.put(tasks);
  const chat = { ensure: async () => ({ ok: true, kind: 'chat' }), term: async (api, o = {}) => {
    if (api === 'agent/send') { r.sent.push(o.body.text.match(/定时任务「(.+?)」/)?.[1]); r.items.push({ k: 'me', text: o.body.text }); return reply({}); }
    return reply(api === 'agent/snapshot' ? { items: r.items } : { sessions: r.phase ? [{ id: 'p', phase: r.phase }] : [] });
  } };
  r.make = () => createSchedules({ home, tree: { nodes: async () => nodes, find: async id => nodes.find(n => n.id === id) || null }, chat, wake: (...a) => r.wake(...a), notify: () => {}, alerts: { report: async x => { r.reports.push(x); } }, now: () => r.clock });
  // 手上这件答完了：下一次看就收
  r.answer = () => { r.items.push({ k: 'ai', text: '好了' }, { k: 'end' }); r.phase = 'idle'; };
  return r;
}
const ask = (id, when, more = {}) => ({ id, name: id, when, prompt: '做事', ...more });

test('一天好几次的：最早错过的那次太久了，十二小时内还有错过的照样补一次，只补一次', async t => {
  for (const when of ['thrice-daily', '0 */3 * * *']) {
    const r = await rig(t, [ask('t', when)]), s = r.make();
    await s.tick(); r.clock = at(2, 18, 10); await s.tick(); await s.tick();
    assert.deepEqual(r.sent, ['t'], when);
  }
  const r = await rig(t, [ask('t', '0 5 * * *')]), s = r.make();
  await s.tick(); r.clock = at(2, 18); await s.tick();
  assert.deepEqual(r.sent, [], '一天一次的过了十二小时不补');
});

test('排着队轮到了、还没跑起来主服务就停了：起来以后接着跑它，再跑后面的；跑过的不重跑', async t => {
  const r = await rig(t, [ask('a', 'nightly', { order: 1 }), ask('b', 'nightly', { order: 2 })]), old = r.make();
  await old.tick(); r.clock = at(2, 3);
  let stuck = false; r.wake = () => { stuck = true; return new Promise(() => {}); };
  void old.tick(); await until(() => stuck, '轮到第一件、正在叫醒服务');
  assert.deepEqual(r.sent, []);
  r.wake = async () => {}; r.clock += 60e3;
  const s = r.make(); await s.tick();
  assert.deepEqual(r.sent, ['a'], '没跑起来的那件接着跑');
  r.answer(); r.clock += 120e3; await s.tick(); await s.tick();
  assert.deepEqual(r.sent, ['a', 'b']);
  r.answer(); r.clock += 120e3; await s.tick(); await r.make().tick();
  assert.deepEqual(r.sent, ['a', 'b'], '都只跑一次');
});

test('排着队的时候直接在文件里改成别的时间：不按老时间跑；排着的过了十二小时不补', async t => {
  const r = await rig(t, [ask('a', 'nightly', { order: 1 }), ask('b', 'nightly', { order: 2 })]), s = r.make();
  await s.tick(); r.clock = at(2, 3); await s.tick(); assert.deepEqual(r.sent, ['a']);
  await r.put([ask('a', 'nightly'), ask('b', '0 9 * * *')]);
  r.answer(); r.clock += 120e3; await s.tick(); await s.tick();
  assert.deepEqual(r.sent, ['a']);
  const q = await rig(t, [ask('a', 'nightly', { order: 1 }), ask('b', 'nightly', { order: 2 })]), one = q.make();
  await one.tick(); q.clock = at(2, 3); await one.tick();
  q.answer(); q.clock = at(5, 20); const two = q.make(); await two.tick(); await two.tick();
  assert.deepEqual(q.sent, ['a'], '隔了几天的不补');
});

test('发进了没开着的对话、Agent 没起来：不说成做完了，写明这句还留着', async t => {
  const r = await rig(t, [ask('t', '0 3 * * *')]), s = r.make();
  await s.tick(); r.clock = at(2, 3); await s.tick(); assert.deepEqual(r.sent, ['t']);
  r.phase = ''; r.clock += 70e3; await s.tick();
  const h = (await s.list('p'))[0].history?.[0] || Object.values(await r.book()).find(x => x.history)?.history[0];
  assert.equal(h.ok, false); assert.match(h.summary, /没起来.*下次打开/); assert.equal(r.reports.length, 1);
});

test('功能包撤过定时的，对话换编号时记号跟着走，不报错', async t => {
  const r = await rig(t, [ask('t', '0 3 * * *')]), s = r.make();
  await s.tick();
  const book = path.join(path.dirname(path.dirname(path.dirname(r.file))), 'home', 'schedules', 'state.json'), st = await r.book();
  await writeFile(book, JSON.stringify({ ...st, __withdrawn: { 'p/x': { off: false } } }));
  await s.remap({ p: 'q' });
  assert.deepEqual(Object.keys((await r.book()).__withdrawn), ['q/x']);
});

test('停、删正在跑的命令：不理会退出信号的也收干净了才算停，马上再点不会两份一起跑', async t => {
  const r = await rig(t, []), dir = path.dirname(path.dirname(r.file)), script = path.join(dir, 'stubborn.mjs'), log = path.join(dir, 'pids');
  await writeFile(script, `import { appendFileSync } from 'node:fs';\nprocess.on('SIGTERM', () => {});\nappendFileSync(${JSON.stringify(log)}, process.pid + '\\n');\nsetInterval(() => {}, 1000);\n`);
  const pids = async () => (await readFile(log, 'utf8').catch(() => '')).trim().split('\n').filter(Boolean).map(Number);
  t.after(async () => { for (const p of await pids()) if (alive(p)) killTree(p, 'SIGKILL'); });
  await r.put([{ id: 'x', name: '慢活', when: '0 4 * * *', command: `node "${script.replaceAll('\\', '/')}"` }]);
  const s = r.make();
  const begin = async n => { await s.start('p', 'x'); return (await until(async () => { const l = await pids(); return l.length === n && l; }, `第 ${n} 次跑起来`)).at(-1); };
  const one = await begin(1); await s.stop('p', 'x');
  assert.equal(alive(one), false, '停了就真没了');
  const two = await begin(2); await s.remove('p', 'x');
  assert.equal(alive(two), false, '删了也一样');
});

test('命令跑到一半进程没了（猫窝重启、退出时一起收掉）：说清是被打断、下次再跑，不只写「出错了」；自己报错退出的照原样', async t => {
  const r = await rig(t, []), dir = path.dirname(path.dirname(r.file)), ready = path.join(dir, 'c-ready'), hold = path.join(dir, 'hold.mjs');
  await writeFile(hold, `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(ready)}, '1');\nsetInterval(() => {}, 1000);\n`);
  await r.put([{ id: 'c', name: 'c', when: '0 5 1 1 *', command: `node "${hold.replaceAll('\\', '/')}"` }, { id: 'd', name: 'd', when: '0 5 1 1 *', command: 'echo 坏了 >&2; exit 2' }]);
  const s = r.make();
  await s.start('p', 'c');
  await until(async () => existsSync(ready), '命令先真跑起来再杀，避免 Windows MSYS2 fork 半路报错');
  await killTree((await r.book())['p/c'].run.pid);
  await until(async () => { await s.check(); return (await r.book())['p/c'].history?.length; }, '收掉的记上了');
  const last = (await r.book())['p/c'].history[0];
  assert.equal(last.ok, false); assert.equal(last.cut, true); assert.match(last.summary, /被打断了/);
  await s.start('p', 'd'); await until(async () => { await s.check(); return (await r.book())['p/d'].history?.length; }, '出错的记上了');
  const bad = (await r.book())['p/d'].history[0]; assert.match(bad.summary, /^出错了：坏了/); assert.equal(bad.cut, undefined);
});

test('拖着改先后：跨对话一起重排，只看得到一部分的只在自己那几个位置里换；正排着的这一轮跟着换；改内容没带先后的不冲掉', async t => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-sched-order-')), clock = { now: at(1, 17) }, sent = [];
  t.after(() => rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 }));
  const nodes = ['p', 'q'].map(id => ({ id, name: id, dir: path.join(top, id) })), file = id => path.join(top, id, '.catbox', 'schedules.json');
  for (const n of nodes) await mkdir(path.dirname(file(n.id)), { recursive: true });
  await writeFile(file('p'), JSON.stringify([ask('a', 'weekly', { order: 110 }), ask('c', 'weekly', { off: true }), ask('z', 'nightly', { order: 7 })]));
  await writeFile(file('q'), JSON.stringify([ask('b', 'weekly', { order: 120 }), ask('d', 'weekly', { order: 130 })]));
  let busy = '';
  const reply = j => ({ ok: true, status: 200, json: async () => j }), items = { p: [], q: [] };
  const chat = { ensure: async () => ({ ok: true, kind: 'chat' }), term: async (api, o = {}) => {
    if (api === 'agent/send') { const name = o.body.text.match(/定时任务「(.+?)」/)?.[1]; sent.push(name); busy = o.id || o.body.id || (['a', 'c'].includes(name) ? 'p' : 'q'); items[busy].push({ k: 'me', text: o.body.text }); return reply({}); }
    return reply(api === 'agent/snapshot' ? { items: items[o.id] || items[busy] || [] } : { sessions: nodes.map(n => ({ id: n.id, phase: n.id === busy ? 'run' : 'idle' })) });
  } };
  const s = createSchedules({ home: path.join(top, 'home'), tree: { nodes: async () => nodes, find: async id => nodes.find(n => n.id === id) || null }, chat, notify: () => {}, alerts: { report: async () => {} }, now: () => clock.now });
  const line = async () => (await s.list('catbox')).filter(x => x.when === 'weekly').sort((x, y) => (x.order ?? 100) - (y.order ?? 100)).map(x => x.id).join('');
  assert.equal(await line(), 'cabd');
  await s.reorder('weekly', ['q/d', 'p/a', 'q/b', 'p/c']); assert.equal(await line(), 'dabc');
  await s.reorder('weekly', ['q/b', 'q/d']); assert.equal(await line(), 'badc', '只看得到 q 的：只换它俩');
  assert.equal(JSON.parse(await readFile(file('p'), 'utf8')).find(x => x.id === 'z').order, 7, '别的触发点不动');
  assert.ok((await s.list('catbox')).filter(x => x.when === 'weekly').every(x => x.order < 100), '以后新加的排最后');
  await assert.rejects(s.reorder('weekly', ['q/b', 'q/没有']), /刷新/); await assert.rejects(s.reorder('0 9 * * *', []), /不排队/);
  await s.save('p', { id: 'a', name: 'a', when: 'weekly', prompt: '改了内容' }); assert.equal(await line(), 'badc', '没带先后的照原来的');
  // 周五晚 12 点到了：b 在跑，后面的当场换
  await s.tick(); clock.now = at(6, 0); await s.tick(); assert.deepEqual(sent, ['b']);
  await s.reorder('weekly', ['q/b', 'q/d', 'p/a']);
  for (const who of ['q', 'q', 'p']) { items[who].push({ k: 'ai', text: '好了' }, { k: 'end' }); busy = ''; clock.now += 120e3; await s.tick(); await s.tick(); }
  assert.deepEqual(sent, ['b', 'd', 'a', 'z'], '照换过的先后跑，暂停的不跑；每晚的排在每周后面');
});

test('撞在同一个零点：先每月、再每周、再每晚，同一种照先后；前面剩下的也一起排', async t => {
  // 2026 年 8 月 1 日是周六：三种撞在一起
  const r = await rig(t, [ask('n2', 'nightly', { order: 2 }), ask('n1', 'nightly', { order: 1 }), ask('w', 'weekly', { order: 90 }), ask('m', 'monthly')], { start: new Date(2026, 6, 31, 20).getTime() }), s = r.make();
  await s.tick(); r.clock = new Date(2026, 7, 1, 0, 0, 20).getTime(); await s.tick();
  for (let i = 0; i < 3; i++) { r.answer(); r.clock += 120e3; await s.tick(); r.phase = 'run'; await s.tick(); }
  assert.deepEqual(r.sent, ['m', 'w', 'n1', 'n2']);
});

test('平台换了共用触发点的钟点：记着老钟点的当场改成新的', async t => {
  const r = await rig(t, [ask('a', 'nightly')]), s = r.make();
  await s.tick(); const file = path.join(path.dirname(r.file), '..', '..', 'home', 'schedules', 'state.json'), st = JSON.parse(await readFile(file, 'utf8')), key = Object.keys(st).find(k => st[k].when === 'nightly');
  st[key].next = at(2, 3); await writeFile(file, JSON.stringify(st));
  await s.tick(); assert.equal((await s.list('p'))[0].next, at(2, 0));
});

test('一次性提醒拖了先后：存得住、只动一次性的；改了时间的重新按时间排', async t => {
  const r = await rig(t, [ask('a', '2026-06-05 09:00'), ask('b', '2026-06-06 09:00'), ask('c', '2026-06-07 09:00'), ask('n', 'nightly', { order: 5 })]), s = r.make();
  const line = async () => Object.fromEntries((await s.list('p')).map(x => [x.id, x.order]));
  await s.reorder('once', ['p/c', 'p/a', 'p/b']);
  let o = await line(); assert.ok(o.c < o.a && o.a < o.b); assert.equal(o.n, 5);
  await s.save('p', { id: 'a', name: '改了名字', when: '2026-06-05 09:00', prompt: '做事' }); assert.equal((await line()).a, o.a);
  await s.save('p', { id: 'a', name: 'a', when: '2026-06-08 09:00', prompt: '做事' }); assert.equal((await line()).a, undefined);
  await s.tick(); r.clock = at(6, 9, 1); await s.tick(); assert.deepEqual(r.sent.filter(x => x !== 'n'), ['b'], '到点照自己的时间跑，不照拖的先后');
});
