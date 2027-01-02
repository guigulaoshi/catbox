// 全站统一长连接（/api/events 复用对话流）：
// 1. 连上 /api/events 首帧下发 hello(cid)；
// 2. POST /api/events/sub 订阅对话 A 收到 reset/put，切换对话 B 时立刻断开对话 A 上游连接；
// 3. 同一 cid 下不同 key（多标签页）并发订阅不同对话互不干扰；
// 4. 断开 /api/events 后全部上游对话流自动断开释放，无效 cid 返回 404。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createEvents } from '../core/events.mjs';
import { createPlatform } from '../lib/server.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const listen = srv => new Promise((resolve, reject) => {
  srv.once('error', reject);
  srv.listen(0, '127.0.0.1', () => resolve(srv.address().port));
});

test('统一长连接 /api/events 多路复用对话流：订阅、切换、多标签并发与断开释放', async () => {
  const closedIds = [];
  const waiters = new Map();
  const waitClose = id => new Promise((resolve, reject) => {
    if (closedIds.includes(id)) return resolve();
    const t = setTimeout(() => reject(new Error(`上游流 ${id} 未及时断开`)), 2000);
    waiters.set(id, () => { clearTimeout(t); resolve(); });
  });

  const upstreams = new Map();
  const termUp = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    if (u.pathname === '/api/agent/stream') {
      assert.equal(req.headers.authorization, 'Bearer tok-mux');
      const id = u.searchParams.get('id');
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
      res.write(`data: ${JSON.stringify({ op: 'reset', phase: 'idle', items: [{ k: 'ai', text: `hello-${id}` }] })}\n\n`);
      upstreams.set(id, res);
      req.on('close', () => {
        if (upstreams.get(id) === res) upstreams.delete(id);
        closedIds.push(id);
        waiters.get(id)?.();
        waiters.delete(id);
      });
      return;
    }
    res.writeHead(404); res.end();
  });
  const termPort = await listen(termUp);

  const events = createEvents({ termInfo: async () => ({ port: termPort, token: 'tok-mux' }) });
  const { server } = createPlatform({
    devices: { check: async () => null },
    term: async () => {},
    handlers: [ctx => events.handle(ctx)],
    root: plat,
  });
  const port = await listen(server);
  const base = `http://127.0.0.1:${port}`;

  // 收集单条 /api/events SSE 上的全部事件
  const got = [];
  const evWaiters = [];
  const nextEvent = pred => new Promise((resolve, reject) => {
    const hit = got.find(pred);
    if (hit) return resolve(hit);
    const t = setTimeout(() => reject(new Error('等待 SSE 事件超时')), 3000);
    evWaiters.push({ pred, fn: ev => { clearTimeout(t); resolve(ev); } });
  });

  const sseReq = http.get(`${base}/api/events?mux=1`, res => {
    res.setEncoding('utf8');
    let buf = '';
    res.on('data', chunk => {
      buf += chunk;
      for (let sep = buf.indexOf('\n\n'); sep >= 0; sep = buf.indexOf('\n\n')) {
        const frame = buf.slice(0, sep);
        buf = buf.slice(sep + 2);
        let ev = 'message', data = '';
        for (const line of frame.split('\n')) {
          if (line.startsWith('event: ')) ev = line.slice(7);
          else if (line.startsWith('data: ')) data = line.slice(6);
        }
        if (!data) continue;
        const item = { event: ev, data: JSON.parse(data) };
        got.push(item);
        for (let i = evWaiters.length - 1; i >= 0; i--) {
          if (evWaiters[i].pred(item)) {
            const w = evWaiters.splice(i, 1)[0];
            w.fn(item);
          }
        }
      }
    });
  });

  try {
    // 1. 首帧拿到 cid
    const hello = await nextEvent(e => e.event === 'hello');
    const cid = hello.data.cid;
    assert.ok(cid && cid.length >= 8);

    // 无效 cid 返回 404
    const bad = await fetch(`${base}/api/events/sub`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' }, body: JSON.stringify({ cid: 'nope', key: 'w1', chat: 'a' }) });
    assert.equal(bad.status, 404);

    // 2. 订阅对话 A，收到 reset 与后续增量 put
    const subA = await fetch(`${base}/api/events/sub`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' }, body: JSON.stringify({ cid, key: 'w1', chat: 'chatA', last: 40 }) });
    assert.equal(subA.status, 200);
    const resetA = await nextEvent(e => e.event === 'chat' && e.data.id === 'chatA' && e.data.msg?.op === 'reset');
    assert.equal(resetA.data.msg.items[0].text, 'hello-chatA');

    upstreams.get('chatA').write(`data: ${JSON.stringify({ op: 'put', i: 1, item: { k: 'ai', text: 'delta-A' } })}\n\n`);
    const putA = await nextEvent(e => e.event === 'chat' && e.data.id === 'chatA' && e.data.msg?.op === 'put');
    assert.equal(putA.data.msg.item.text, 'delta-A');

    // 3. 同一 key 切到对话 B：对话 A 上游连接自动断开，并收到对话 B 的 reset
    const closeA = waitClose('chatA');
    const subB = await fetch(`${base}/api/events/sub`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' }, body: JSON.stringify({ cid, key: 'w1', chat: 'chatB', last: 40 }) });
    assert.equal(subB.status, 200);
    await closeA;
    const resetB = await nextEvent(e => e.event === 'chat' && e.data.id === 'chatB' && e.data.msg?.op === 'reset');
    assert.equal(resetB.data.msg.items[0].text, 'hello-chatB');

    // 4. 另一个窗口 key=w2 在同一条长连接上并发订阅对话 C，与 w1 互不干扰
    const subC = await fetch(`${base}/api/events/sub`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' }, body: JSON.stringify({ cid, key: 'w2', chat: 'chatC', last: 40 }) });
    assert.equal(subC.status, 200);
    const resetC = await nextEvent(e => e.event === 'chat' && e.data.id === 'chatC' && e.data.msg?.op === 'reset');
    assert.equal(resetC.data.msg.items[0].text, 'hello-chatC');
    assert.ok(upstreams.has('chatB') && upstreams.has('chatC'));

    // 5. 断开 /api/events 后，所有上游订阅全部自动断开释放
    const closeB = waitClose('chatB');
    const closeC = waitClose('chatC');
    sseReq.destroy();
    await Promise.all([closeB, closeC]);
  } finally {
    sseReq.destroy();
    server.close(); server.closeAllConnections?.();
    termUp.close(); termUp.closeAllConnections?.();
  }
});

// 起一份只有事件总线的服务：上游流的个数看 ups，口令慢多少由 info 管
async function bus({ info = async t => t, ...opt } = {}) {
  const ups = new Map(), term = http.createServer((req, res) => {
    const id = new URL(req.url, 'http://x').searchParams.get('id'), set = ups.get(id) || ups.set(id, new Set()).get(id);
    res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write('data: {"op":"reset"}\n\n');
    set.add(res); res.on('close', () => set.delete(res));
  });
  const termPort = await listen(term), events = createEvents({ ...opt, termInfo: () => info({ port: termPort, token: 't' }) });
  const { server } = createPlatform({ devices: { check: async () => null }, term: async () => {}, handlers: [ctx => events.handle(ctx)], root: plat });
  const base = `http://127.0.0.1:${await listen(server)}`, seen = [];
  const sse = http.get(`${base}/api/events?mux=1`, res => { res.setEncoding('utf8'); res.on('data', c => seen.push(c)); res.on('error', () => {}); }); sse.on('error', () => {});
  const until = async (ok, why) => { for (let i = 0; i < 300; i++) { if (ok()) return; await new Promise(r => setTimeout(r, 10)); } assert.fail(why); };
  await until(() => /"cid"/.test(seen.join('')), '没等到 hello');
  const cid = /"cid":"(\w+)"/.exec(seen.join(''))[1];
  return {
    ups, events, sse, seen, until, n: id => ups.get(id)?.size || 0,
    sub: (chat, seq) => fetch(`${base}/api/events/sub`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' }, body: JSON.stringify({ cid, key: 'w', chat, ...(seq ? { seq } : {}) }) }).then(r => r.json()),
    close: () => { sse.destroy(); for (const s of [server, term]) { s.close(); s.closeAllConnections(); } },
  };
}

test('订阅照先后认：旧的后到不顶掉新的；等口令时退订、换订、断线，都不留下上游', async () => {
  let slow = null;
  const b = await bus({ info: async t => { const wait = slow; slow = null; if (wait) await wait; return t; } });
  try {
    assert.equal((await b.sub('a', 2)).ok, true);
    await b.until(() => b.n('a') === 1, '订上 a');
    assert.equal((await b.sub('', 1)).stale, true, '晚到的退订不算数');
    assert.equal(b.n('a'), 1);

    // 订 b 时口令来得慢，中间又订了 c：停在 c
    let go; slow = new Promise(r => { go = r; });
    const late = b.sub('b', 3);
    await b.until(() => slow === null, 'b 在等口令');
    await b.sub('c', 4);
    go(); assert.equal((await late).stale, true);
    await b.until(() => b.n('c') === 1 && !b.n('a'), '换到 c');
    assert.equal(b.n('b'), 0);

    // 订了马上退
    slow = new Promise(r => { go = r; });
    const gone = b.sub('d', 5);
    await b.until(() => slow === null, 'd 在等口令');
    await b.sub('', 6); go(); await gone;
    await b.until(() => !b.n('c'), 'c 退掉');
    assert.equal(b.n('d'), 0);

    // 等口令时整条断了
    slow = new Promise(r => { go = r; });
    const cut = b.sub('e', 7).catch(() => {});
    await b.until(() => slow === null, 'e 在等口令');
    b.sse.destroy(); await b.until(() => b.events.clientCount() === 0, '收掉这条');
    go(); await cut;
    assert.equal(b.n('e'), 0);
  } finally { b.close(); }
});

test('心跳页面看得见；对方一直不收，攒多了就断开', async () => {
  const b = await bus({ beatMs: 30, backlog: 1 << 20 });
  try {
    await b.until(() => b.seen.join('').includes('event: beat'), '没有心跳');
    await new Promise(r => { b.sse.once('response', r); if (b.sse.res) r(); });
    b.sse.res.pause();
    const big = 'x'.repeat(1 << 20);
    for (let i = 0; i < 64 && b.events.clientCount(); i++) { b.events.emit(`t${i}`, { big }); await new Promise(r => setImmediate(r)); }
    assert.equal(b.events.clientCount(), 0);
  } finally { b.close(); }
});
