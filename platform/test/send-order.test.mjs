// 话该送给谁、什么时候送：旧模型没额度时等换好再送；没送到就点停下的不送；预热时说的不丢；等换模型的观察期里排着的先送
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createSession } from '../lib/agent/session.mjs';
import { turnReply } from '../lib/agent/turn-reply.mjs';
import { createAgentHost } from '../lib/agent/host.mjs';

const sleep = ms => new Promise(r => setTimeout(r, ms));
const until = async (ok, what, ms = 5000) => { for (const end = Date.now() + ms; !(await ok());) { if (Date.now() > end) assert.fail(`等不到：${what}`); await sleep(5); } };
const gate = () => { let open; const p = new Promise(r => { open = r; }); return { p, open }; };
// 假驱动：sent 记「哪个模型收到什么」；boots[i].start 可以卡住起动；limitOn 的模型一说话就报额度用完
function rig({ kind = 'claude', limitOn = '', start = () => {} } = {}) {
  const sent = [], boots = [];
  const make = (o, emit) => {
    const rec = { model: o.model, emit, closed: false, interrupted: 0 }, n = boots.push(rec) - 1;
    return {
      kind, id: () => 'n1', start: async () => start(n), history: async () => [], answer: () => false, interrupt() { rec.interrupted++; }, close() { rec.closed = true; },
      send(t) { sent.push(`${rec.model}:${t}`); emit({ t: 'turn', phase: 'run' }); if (rec.model === limitOn) emit({ t: 'turn', phase: 'error', error: 'usage limit', kind: 'limit' }); },
    };
  };
  return { sent, boots, drivers: { claude: make } };
}
const session = (r, more = {}) => createSession({ id: 'x', agent: 'claude', drivers: r.drivers, options: { model: 'old' }, log: () => {}, ...more });

test('额度用完后同一家换模型：问后台的空档里、后台还在忙时说的话，都等换好了只送给新模型', async () => {
  for (const bg of ['空闲', '在忙']) {
    const r = rig({ limitOn: 'old' }), asked = gate(), hits = []; let busy = bg === '在忙';
    const s = session(r, { holdMs: 20, bgBusy: async () => { await asked.p; return busy; }, onLimit: v => hits.push(v) });
    await s.start();
    try {
      s.send('干活');
      assert.ok(s.limit(), '停在额度上');
      s.retune({ model: 'new', label: 'New' });
      assert.equal(s.send('接着做'), true);
      assert.deepEqual(r.sent, ['old:干活'], `后台${bg}：不发给旧模型`);
      assert.deepEqual(s.queued(), ['接着做']);
      asked.open();
      if (busy) {
        await until(() => s.snapshot().items.some(x => /等任务结束后换成/.test(x.text || '')), '挂起等后台');
        // 后台跑完把旧模型叫醒，又撞一次额度：不当成新的一次停下
        const n = hits.length;
        r.boots[0].emit({ t: 'turn', phase: 'run' }); s.send('还有这句'); r.boots[0].emit({ t: 'turn', phase: 'error', error: 'usage limit', kind: 'limit' });
        assert.equal(hits.length, n); assert.equal(r.sent.length, 1);
        busy = false;
      }
      await until(() => r.sent.length === 2, '换好后送出');
      assert.equal(r.sent[1], bg === '在忙' ? 'new:接着做\n\n还有这句' : 'new:接着做');
    } finally { s.close(); }
  }
});

test('额度用完的对话刚点开还在预热：换模型后说的话也只送给新模型', async () => {
  const r = rig({ limitOn: 'old' }), up = gate(), s = createSession({ id: 'x', agent: 'claude', drivers: { claude: (o, e) => { const d = r.drivers.claude(o, e); return r.boots.length === 1 ? { ...d, start: () => up.p } : d; } }, options: { model: 'old' }, limit: { at: 1 }, log: () => {} });
  const started = s.start();
  try {
    s.retune({ model: 'new', label: 'New' }); s.send('接着做');
    up.open(); await started;
    await until(() => r.sent.length === 1, '送出');
    assert.deepEqual(r.sent, ['new:接着做']);
  } finally { s.close(); }
});

test('底下正在重起时点停下：排着的话不送、不去打断没起好的驱动，以后也不补送', async () => {
  const up = gate(), r = rig({ start: n => (n === 1 ? up.p : undefined) }), s = session(r);
  await s.start();
  try {
    s.reload('配置更新');
    assert.equal(s.asleep, true);
    s.send('清空目录');
    assert.equal(s.phase, 'run');
    s.interrupt();
    assert.equal(s.phase, 'done');
    up.open();
    await until(() => !s.snapshot().switching && r.boots.length === 2, '重起');
    s.send('你好');
    await until(() => r.sent.length === 1, '下一句照常送');
    assert.match(r.sent[0], /你好$/); assert.ok(!r.sent[0].includes('清空目录'));
    assert.equal(r.boots[1].interrupted, 0);
  } finally { s.close(); }
});

test('重起中（没在干活时）说的话也算在干活，能点停下', async () => {
  const up = gate(), r = rig({ start: n => (n === 1 ? up.p : undefined) }), s = session(r);
  await s.start();
  try {
    s.retune({ model: 'new' });
    s.send('甲');
    await until(() => r.boots.length === 2, '开始重起');
    assert.equal(s.phase, 'run');
    s.interrupt(); assert.equal(s.phase, 'done');
  } finally { up.open(); s.close(); }
});

test('等换模型时后台刚结束的观察期里：排着的话先送，不跟着等', async () => {
  let busy = true;
  const r = rig({ kind: 'acp' }), s = session(r, { holdMs: 5, bgSettleMs: 60000, bgBusy: async () => busy });
  await s.start();
  try {
    s.retune({ model: 'new', label: 'New' });
    await until(() => s.snapshot().switching?.reason === 'bg', '挂起');
    s.send('一'); s.send('二'); busy = false;
    r.boots[0].emit({ t: 'turn', phase: 'done' });
    await until(() => r.sent.length === 2, '观察期里送出');
    assert.deepEqual(r.sent, ['old:一', 'old:二']);
  } finally { s.close(); }
});

test('预热时说的话：Agent 起不来、收掉、服务停了都还在；停下的留在对话里但不补送', async t => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-warm-'));
  t.after(() => rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
  const where = id => ({ cwd: path.join(top, id), spec: { agent: 'claude', tune: {} } });
  let up = gate(), fail = false;
  const r = rig({ start: async () => { await up.p; if (fail) throw new Error('not logged in'); } });
  const host = () => createAgentHost({ runtimeDir: path.join(top, 'run'), archiveDir: path.join(top, 'archive'), drivers: r.drivers, version: () => '' });
  const texts = s => s.snapshot().items.filter(x => x.k === 'me').map(x => x.text);
  const h = host();
  try {
    // 起不来
    fail = true;
    const a = await h.open('a', where('a'), { background: true }); a.send('第一件'); up.open();
    await until(() => a.phase === 'gone', '起不来');
    // 收掉
    up = gate(); fail = false;
    (await h.open('b', where('b'), { background: true })).send('第二件'); h.close('b');
    // 停下
    const c = await h.open('c', where('c'), { background: true }); c.send('第三件'); c.interrupt();
    assert.equal(c.phase, 'idle');
    // 服务停了：没送出去的原话记下来，重新打开时照发
    const d = await h.open('d', where('d'), { background: true }); d.send('甲'); d.send('乙');
    h.shutdown(); await h.flush();
    const cut = JSON.parse(await readFile(path.join(top, 'run', 'interrupted.json'), 'utf8')).d;
    assert.deepEqual([cut.go, cut.rest.map(x => x.text)], ['', ['甲', '乙']], '还没开工，没有要接着做的');
  } finally { h.closeAll(); }
  up.open();
  const h2 = host();
  try {
    assert.deepEqual(texts(await h2.open('a', where('a'))), ['第一件']);
    assert.deepEqual(texts(await h2.open('b', where('b'))), ['第二件']);
    const c = await h2.open('c', where('c'));
    assert.deepEqual(texts(c), ['第三件']);
    r.sent.length = 0; c.send('你好');
    assert.ok(!r.sent[0].includes('第三件'));
    r.sent.length = 0;
    const d = await h2.open('d', where('d'));
    await until(() => r.sent.length, '照发');
    assert.equal(r.sent.length, 1); assert.ok(r.sent[0].endsWith('甲\n\n乙'));
    assert.deepEqual(texts(d), ['甲', '乙'], '不另画一遍');
  } finally { h2.closeAll(); await h2.flush(); }
});

test('每句话记上接它的那一轮什么时候完的：插话跟着这一轮，排着的、这一轮没看到的归下一轮', async () => {
  const ended = s => s.snapshot().items.filter(x => x.k === 'me').map(x => !!x.endAt);
  for (const kind of ['claude', 'acp']) {
    const r = rig({ kind }), s = session(r);
    await s.start();
    const on = e => r.boots[0].emit(e);
    try {
      s.send('一'); on({ t: 'ai', text: '在看', key: '1' });
      s.send('二');
      assert.deepEqual(ended(s), [false, false], `${kind}：一轮没完都不记`);
      on({ t: 'ai', text: '好了', key: '2' }); on({ t: 'turn', phase: 'done' });
      assert.deepEqual(ended(s), kind === 'acp' ? [true, false] : [true, true], `${kind}：${kind === 'acp' ? '排着的这才送过去' : '插进去的一起完'}`);
      if (kind === 'acp') { on({ t: 'ai', text: '二也好了', key: '3' }); on({ t: 'turn', phase: 'done' }); assert.deepEqual(ended(s), [true, true]); continue; }
      s.send('三'); on({ t: 'ai', text: '答三', key: '4' }); s.send('四'); on({ t: 'turn', phase: 'done' });
      assert.deepEqual(ended(s), [true, true, true, false], '插进去以后这一轮没再说话：没看到它');
      on({ t: 'turn', phase: 'run' }); on({ t: 'ai', text: '答四', key: '5' }); on({ t: 'turn', phase: 'done' });
      assert.deepEqual(ended(s), [true, true, true, true]);
    } finally { s.close(); }
  }
});

test('平台代发的：对方正忙就排着，一条一轮，回话各认各的；用户插话照旧当场送', async () => {
  const r = rig(), s = session(r); await s.start();
  const A = '【跨对话消息 #aaaa 来自「甲」】\n写长文', B = '【跨对话消息 #bbbb 来自「甲」】\n只回苹果', C = '【执行待办（共 1 项）】做丙';
  // 归属按毫秒记的时刻认：每件事隔开一毫秒
  const emit = (...e) => { for (const x of e) { const t = Date.now(); while (Date.now() === t); r.boots[0].emit(x); } }, items = () => s.snapshot().items, of = m => turnReply(items(), m.slice(0, 12));
  try {
    s.send(A, { by: 'platform' }); s.send(B, { by: 'platform' }); s.send(C, { by: 'platform' });
    assert.deepEqual(r.sent, [`old:${A}`], '后两条没有插进去');
    s.send('顺便用中文'); assert.equal(r.sent.at(-1), 'old:顺便用中文', '用户自己插的话当场送');
    emit({ t: 'ai', text: '长文', key: '1' });
    assert.deepEqual([of(B).queued, of(B).reply], [true, ''], '还没轮到：屏上的话不是答它的');
    emit({ t: 'turn', phase: 'done' });
    assert.equal(r.sent.at(-1), `old:${B}`, '上一轮完了才轮到，单独一轮');
    assert.deepEqual([of(A).ended, of(A).reply, of(B).ended, of(B).reply], [true, '长文', false, '']);
    emit({ t: 'ai', text: '苹果', key: '2' }, { t: 'turn', phase: 'done' });
    assert.deepEqual([of(B).ended, of(B).reply, r.sent.at(-1)], [true, '苹果', `old:${C}`]);
    emit({ t: 'ai', text: '丙做完了', key: '3' }, { t: 'turn', phase: 'done' });
    assert.deepEqual([of(A).reply, of(B).reply, of(C).reply, r.sent.length], ['长文', '苹果', '丙做完了', 4]);
    // 几条回传一起到：不用认是答谁的，并成一轮
    s.send('干别的'); for (const t of ['【跨对话回复 #1111 来自「乙」】一', '【跨对话回复 #2222 来自「丙」】二']) s.send(t, { by: 'platform' });
    emit({ t: 'turn', phase: 'done' }); assert.equal(r.sent.length, 6); assert.match(r.sent.at(-1), /一\n\n【跨对话回复 #2222/);
  } finally { s.close(); }
});
