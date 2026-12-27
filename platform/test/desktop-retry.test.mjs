// 桌面「连不上这台电脑」页：错误码归成人话；自动重试越等越久、不重复探，换了电脑或停了就作废
import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { createAutoRetry, DELAYS, failKind, reachable } from '../app/retry.mjs';

test('错误码归类：证书、本机没网、对方没开服务，其余算对方不在', () => {
  for (const [code, kind] of [['ERR_CERT_AUTHORITY_INVALID', 'cert'], ['ERR_SSL_PROTOCOL_ERROR', 'cert'], ['ERR_INTERNET_DISCONNECTED', 'offline'], ['ERR_NETWORK_CHANGED', 'offline'],
    ['ERR_CONNECTION_REFUSED', 'refused'], ['ERR_CONNECTION_TIMED_OUT', 'away'], ['ERR_NAME_NOT_RESOLVED', 'away'], ['', 'away'], [undefined, 'away']]) assert.equal(failKind(code), kind, String(code));
});

// 假时钟：记下排了多久，fire() 当场到点
function rig(results = []) {
  const waits = [], probes = [];
  let timer = null, loads = 0;
  const retry = createAutoRetry({
    reload: () => { loads++; },
    probe: async o => { probes.push(o); const r = results.shift(); return typeof r === 'function' ? r() : !!r; },
    setTimer: (fn, ms) => { waits.push(ms); timer = fn; return 1; },
    clearTimer: () => { timer = null; },
  });
  return { retry, waits, probes, fire: () => { const fn = timer; timer = null; return fn?.(); }, armed: () => !!timer, loads: () => loads };
}

test('不通就越等越久、不重载；通了重载一次；又没载出来接着往后排', async () => {
  const r = rig([false, false, true]);
  r.retry.fail('https://a');
  await r.fire(); await r.fire();
  assert.deepEqual([r.waits, r.loads()], [DELAYS.slice(0, 3), 0]);
  await r.fire();
  assert.deepEqual([r.loads(), r.armed()], [1, false]);
  r.retry.fail('https://a');
  assert.equal(r.waits.at(-1), DELAYS[3]);
  for (let i = 0; i < 5; i++) await r.fire();
  assert.equal(r.waits.at(-1), DELAYS.at(-1), '到顶不再变长');
  r.retry.fail('https://b');
  assert.equal(r.waits.at(-1), DELAYS[0], '换了一台从头数');
});

test('网络回来马上探；正在探不重复；停了、换了电脑，半路那次作废', async () => {
  const hold = Promise.withResolvers(), r = rig([() => hold.promise, true]);
  await r.retry.wake();
  assert.deepEqual(r.probes, [], '没在等谁就不探');
  r.retry.fail('https://a');
  const first = r.retry.wake();
  await r.retry.wake();
  assert.deepEqual(r.probes, ['https://a']);
  r.retry.stop();
  hold.resolve(true); await first;
  assert.deepEqual([r.loads(), r.armed()], [0, false], '停了以后探通了也不重载');

  const hold2 = Promise.withResolvers(), s = rig([() => hold2.promise, true]);
  s.retry.fail('https://a');
  const old = s.retry.wake();
  s.retry.fail('https://b');
  hold2.resolve(true); await old;
  assert.deepEqual([s.loads(), s.armed()], [0, true], '前一台的结果不算数，新的照常排着');
  await s.fire();
  assert.deepEqual([s.probes, s.loads()], [['https://a', 'https://b'], 1]);
});

test('探端口：开着回 true，关着、地址不对回 false', async () => {
  const srv = net.createServer(s => s.destroy());
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const at = `http://127.0.0.1:${srv.address().port}`;
  assert.equal(await reachable(at), true);
  await new Promise(r => srv.close(r));
  assert.equal(await reachable(at), false);
  assert.equal(await reachable('不是地址'), false);
});

test('探得慢、下一次已经到点：那次探完照样接着排，不停在原地', async () => {
  const hold = Promise.withResolvers(), r = rig([() => hold.promise, false]);
  r.retry.fail('https://a');
  const slow = r.retry.wake();
  r.retry.fail('https://a');   // 期间手动重试又没连上，排了下一次
  await r.fire();              // 到点时上一次还没探完
  hold.resolve(false); await slow;
  assert.equal(r.armed(), true);
});
