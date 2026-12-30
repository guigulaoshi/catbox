// 第一次用的清单：做完的打勾记下来、之后没了也不翻出来；查不出来当没做；点「不用了」不再出现
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { STEPS, createStartSteps } from '../core/start-steps.mjs';

test('做一步勾一步，全做完就不再出现；勾过的不再去查', async t => {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'catbox-start-')); t.after(() => rm(dataDir, { recursive: true, force: true }));
  const yes = new Set(), asked = [], checks = Object.fromEntries(STEPS.map(s => [s, async () => { asked.push(s); if (yes.has('坏')) throw new Error('查不了'); return yes.has(s); }]));
  const s = createStartSteps({ dataDir, checks }), done = v => v.steps.filter(x => x.done).map(x => x.id);
  let v = await s.view(); assert.deepEqual([v.show, done(v)], [true, []]);
  yes.add('chat'); v = await s.view(); assert.deepEqual(done(v), ['chat']);
  yes.delete('chat'); yes.add('坏'); asked.length = 0; v = await s.view(); assert.deepEqual([v.show, done(v)], [true, ['chat']]); assert.deepEqual(asked, ['agent', 'phone', 'backup']);
  yes.delete('坏'); for (const x of STEPS) yes.add(x); v = await s.view(); assert.equal(v.show, false); asked.length = 0; assert.equal((await s.view()).show, false); assert.deepEqual(asked, [], '做完了不再查');
});

test('「不用了」：记住，正好同时在查的不把它盖掉', async t => {
  const dataDir = await mkdtemp(path.join(tmpdir(), 'catbox-start-')); t.after(() => rm(dataDir, { recursive: true, force: true }));
  let go, asked; const hold = new Promise(r => { go = r; }), started = new Promise(r => { asked = r; });
  const s = createStartSteps({ dataDir, checks: Object.fromEntries(STEPS.map(x => [x, async () => { asked(); await hold; return x === 'agent'; }])) });
  const looking = s.view(); await started; const off = await s.off(); go(); const looked = await looking; assert.equal(off.show, false); assert.equal(looked.show, false);
  assert.deepEqual(JSON.parse(await readFile(path.join(dataDir, 'start.json'), 'utf8')), { off: true, done: ['agent'] });
});
