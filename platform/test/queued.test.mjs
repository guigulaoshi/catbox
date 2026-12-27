// 页面收到事件重画要排队（web/queued.js）：不同时画两遍，画的时候又来的补画一遍
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { queued } from '../web/queued.js';

test('画着的时候又要画：等这遍画完再补一遍，几次都只补一遍；出错不卡住后面的', async () => {
  const gates = [];
  let running = 0, most = 0, boom = false;
  const draw = queued(async () => {
    most = Math.max(most, ++running);
    const g = Promise.withResolvers(); gates.push(g);
    try { await g.promise; if (boom) throw new Error('boom'); } finally { running--; }
  });
  const first = draw(), second = draw(), third = draw();
  assert.equal(gates.length, 1);
  gates[0].resolve();
  await new Promise(r => setImmediate(r));
  assert.equal(gates.length, 2);
  gates[1].resolve();
  await Promise.all([first, second, third]);
  assert.deepEqual([gates.length, most], [2, 1]);

  boom = true;
  const bad = draw(); gates.at(-1).resolve();
  await assert.rejects(bad, /boom/);
  boom = false;
  const good = draw(); gates.at(-1).resolve();
  await good;
  assert.equal(gates.length, 4);
});
