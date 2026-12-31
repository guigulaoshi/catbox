// 点停下就全停：中途补的、它还没看到的话不送，写明没送到、原话还回来放回输入框；看到了的、平台代发的不受影响
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSession } from '../lib/agent/session.mjs';
import { chatPageServer, openBrowser } from './_browser.mjs';

const browser = await openBrowser();
test.after(() => browser?.close());
// pull：Claude 那样说得清撤回了哪几句；不给就是说不清的（Codex）
async function rig({ kind = 'claude', pull = null } = {}) {
  const sent = []; let emit;
  const s = createSession({ id: 'x', agent: 'claude', log: () => {}, options: {}, drivers: { claude: (_o, e) => { emit = e; return { kind, id: () => 'n', async start() {}, async history() { return []; }, answer: () => false, send(t) { sent.push(t); e({ t: 'turn', phase: 'run' }); }, interrupt: () => pull?.(), close() {} }; } } });
  await s.start();
  const me = t => s.snapshot().items.find(x => x.k === 'me' && x.text === t);
  return { s, sent, me, emit: e => emit(e) };
}

test('Claude：撤回成了的标没送到、原话还回来；没撤成的（已经看到了）不动', async () => {
  const r = await rig({ pull: async () => ['乙'] });
  r.s.send('干活'); r.s.send('甲'); r.s.send('乙');
  const back = r.s.interrupt(); r.emit({ t: 'turn', phase: 'done' });
  assert.deepEqual(await back, ['乙']);
  assert.deepEqual([r.me('乙').unsent, r.me('乙').broke, r.me('甲').unsent, r.me('干活').unsent], [true, 'stop', undefined, undefined]);
  assert.deepEqual(r.sent, ['干活', '甲', '乙'], '停下以后不再送');
  r.s.close();
});

test('说不清的那家：插进去以后没说话、没动手的算没看到；动过手的不算', async () => {
  for (const seen of [false, true]) {
    const r = await rig();
    r.s.send('干活'); r.emit({ t: 'tool', label: '跑命令 x' }); r.s.send('补一句');
    if (seen) r.emit({ t: 'tool', label: '看 y' });
    const back = r.s.interrupt(); r.emit({ t: 'turn', phase: 'done' });
    assert.deepEqual(await back, seen ? [] : ['补一句'], String(seen));
    assert.equal(!!r.me('补一句').unsent, !seen);
    r.s.close();
  }
});

test('不能插话的那家：用户排着的不送了，别的对话派来的照旧接着做', async () => {
  const r = await rig({ kind: 'acp' });
  r.s.send('干活'); r.s.send('用户补的'); r.s.send('【跨对话消息 #1】派来的', { by: 'platform' });
  const back = r.s.interrupt(); r.emit({ t: 'turn', phase: 'done' });
  assert.deepEqual(await back, ['用户补的']);
  assert.deepEqual(r.sent, ['干活', '【跨对话消息 #1】派来的']);
  r.s.close();
});

test('同样的话说过两遍：只撤还排着的那一条，派来的活不会被顺手删掉', async () => {
  const r = await rig({ kind: 'acp' });
  r.s.send('继续'); r.s.send('继续'); r.s.send('【跨对话消息 #1】派来的', { by: 'platform' });
  const back = r.s.interrupt(); r.emit({ t: 'turn', phase: 'done' });
  assert.deepEqual(await back, ['继续']);
  assert.deepEqual(r.s.snapshot().items.filter(x => x.text === '继续').map(x => !!x.unsent), [false, true]);
  assert.deepEqual(r.sent, ['继续', '【跨对话消息 #1】派来的']);
  r.s.close();
});

// 预热：gate 不放就一直在打开
async function warm(options = {}, cachedItems = []) {
  const sent = []; let emit, open; const gate = new Promise(r => { open = r; });
  const s = createSession({ id: 'x', agent: 'claude', log: () => {}, options, cachedItems, drivers: { claude: (_o, e) => { emit = e; return { kind: 'acp', id: () => 'n', async start() { await gate; }, async history() { return []; }, answer: () => false, interrupt() {}, close() {}, send(t) { sent.push(t.split('【用户这次说的】\n').pop()); e({ t: 'turn', phase: 'run' }); } }; } } });
  const job = s.start(); await new Promise(r => setImmediate(r));
  return { s, sent, emit: e => emit(e), up: async () => { open(); await job; }, me: t => s.snapshot().items.find(x => x.k === 'me' && x.text === t) };
}

test('还在打开时点停下：用户说的撤掉放回，派来的照做；只有派来的，停的就是最前面那一件', async () => {
  const r = await warm();
  r.s.send('用户的'); r.s.send('【跨对话消息 #1】派来的', { by: 'platform' });
  assert.deepEqual(await r.s.interrupt(), ['用户的']); assert.equal(r.s.phase, 'run', '还有要做的');
  await r.up(); assert.deepEqual(r.sent, ['【跨对话消息 #1】派来的']); assert.ok(r.me('用户的').unsent); r.s.close();
  const q = await warm();
  for (const n of [1, 2]) q.s.send(`【跨对话消息 #${n}】活`, { by: 'platform' });
  assert.deepEqual(await q.s.interrupt(), []); await q.up();
  assert.deepEqual(q.sent, ['【跨对话消息 #2】活']); assert.equal(q.me('【跨对话消息 #1】活').broke, 'stop', '等结果的知道停了'); q.s.close();
});

test('重启后还在打开时点停下：不接着做，重启前排着的用户的话放回来、不再送，派来的照做', async () => {
  const at = Date.now() - 5000, was = [{ k: 'me', text: '长任务', at }, { k: 'me', text: '重启前补的', at: at + 1 }, { k: 'me', text: '【跨对话消息 #1】活', at: at + 2, by: 'platform' }];
  const r = await warm({ prompt: '接着做。', again: true, open: [at], rest: [{ text: '重启前补的', at: at + 1, by: '' }, { text: '【跨对话消息 #1】活', at: at + 2, by: 'platform' }], earlier: was.map(x => ({ ...x })) }, was);
  assert.deepEqual(await r.s.interrupt(), ['重启前补的']);
  await r.up(); assert.deepEqual(r.sent, ['【跨对话消息 #1】活']);
  assert.deepEqual([r.me('长任务').broke, !!r.me('长任务').unsent, r.me('重启前补的').unsent], ['stop', false, true]);
  r.s.close();
});

test('对话页：点停下，没送到的几句放回输入框（接在正写着的后面），贴的图变回卡片，那句底下写明没送到', { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  let push = null; const at = Date.now(), late = { k: 'me', text: '顺便看看这张（贴了一张图：/tmp/up/a.png）', at };
  const srv = await chatPageServer(async (req, res, p) => {
    if (p === '/term/api/open') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{"kind":"chat"}'); }
    if (p === '/term/api/agent/image') { res.writeHead(200, { 'Content-Type': 'image/svg+xml' }); return res.end('<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"/>'); }
    if (p === '/term/api/agent/stop') { push({ op: 'put', i: 1, item: { ...late, unsent: true, broke: 'stop' } }); push({ op: 'phase', phase: 'done', now: Date.now() }); res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ phase: 'done', back: [late.text] })); }
    if (p === '/term/api/agent/stream') { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); push = m => res.write(`data: ${JSON.stringify(m)}\n\n`); push({ op: 'reset', items: [{ k: 'me', text: '干活', at: at - 1000 }, late], phase: 'run', runAt: at, now: Date.now() }); return; }
  });
  const page = await browser.newPage({ viewport: { width: 390, height: 800 } });
  try {
    await page.goto(`${srv.base}/term/chat?id=x`);
    await page.waitForFunction(() => document.querySelectorAll('#log .row.me').length === 2);
    await page.evaluate(() => askStop());
    await page.waitForSelector('#log .waits');
    assert.equal(await page.textContent('#log .waits'), '停下了，这句没送到');
    await page.waitForFunction(() => document.getElementById('text').value === '顺便看看这张');
    assert.equal(await page.$$eval('#pics .pic', x => x.length), 1);
    // 那一句又画一遍（重连、换主题都会）：放回来的字和图还在
    await page.evaluate(() => drawAll());
    assert.deepEqual(await page.evaluate(() => [document.getElementById('text').value, document.querySelectorAll('#pics .pic').length]), ['顺便看看这张', 1]);
  } finally { await page.close(); srv.close(); }
});
