// 定时任务碰上停机、改时间、Agent 起不来：该补的补上，不该跑的不跑，没做成的不说成做完了
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createSchedules } from '../core/schedules.mjs';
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
