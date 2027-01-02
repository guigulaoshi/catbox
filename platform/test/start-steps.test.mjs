// 第一次用的清单：做完的打勾记下来、之后没了也不翻出来；查不出来当没做；点「不用了」不再出现
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { STEPS, createStartSteps } from '../core/start-steps.mjs';
import { createDevices, deviceName } from '../lib/devices.mjs';
import { createCatbox } from '../server.mjs';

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

test('「连上手机」只认手机、平板：电脑浏览器登录进来的不打勾', async t => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-start-')), home = path.join(top, 'home'), chats = path.join(top, 'chats');
  await mkdir(home); await mkdir(chats); await writeFile(path.join(home, 'roots.json'), '[]');
  const box = createCatbox({ home, selfDir: path.resolve(import.meta.dirname, '..'), chatsDir: chats, catboxDir: path.join(chats, '猫窝'), agentOptions: { models: async () => ({}) } });
  t.after(async () => { box.server.closeAllConnections?.(); box.server.close(); await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const phone = async () => (await (await fetch(`http://127.0.0.1:${box.server.address().port}/api/start`)).json()).steps.find(s => s.id === 'phone').done;
  const join = ua => box.devices.pair(box.devices.newCode(), deviceName(ua), { fp: `${deviceName(ua)}|${ua}` });
  for (const ua of ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/130.0 Safari/537.36', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130.0 Safari/537.36', 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/130.0 Safari/537.36']) await join(ua);
  assert.equal(await phone(), false, '三台都是电脑');
  await join('Mozilla/5.0 (Linux; Android 14; Pixel 8 Build/AP1A; wv) AppleWebKit/537.36 Chrome/130.0 Mobile Safari/537.36');
  assert.equal(await phone(), true);
});

test('认手机：iPhone、iPad、安卓算；没记浏览器标识的老设备看名字', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'catbox-start-')); t.after(() => rm(dir, { recursive: true, force: true }));
  const has = async d => { const file = path.join(dir, 'devices.json'); await writeFile(file, JSON.stringify({ devices: [{ id: 'a', hash: 'a'.repeat(64), at: 1, seen: 1, ...d }] })); return createDevices({ file }).hasPhone(); };
  const ua = s => ({ name: 'x', fp: `x|Mozilla/5.0 (${s})` });
  assert.deepEqual([await has(ua('iPhone; CPU iPhone OS 18_0 like Mac OS X')), await has(ua('iPad; CPU OS 18_0 like Mac OS X')), await has(ua('Linux; Android 14; K')), await has(ua('Macintosh; Intel Mac OS X 10_15_7'))], [true, true, true, false]);
  assert.deepEqual([await has({ name: 'Pixel 8' }), await has({ name: 'iPhone Safari' }), await has({ name: 'Mac Chrome' }), await has({ name: 'Windows Edge' })], [true, true, false, false]);
});
