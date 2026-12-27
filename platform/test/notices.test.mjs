// 平台写给用户看的留痕：写进对话、左栏亮黄点、手机通知栏列出来，看过就灭；写不进的补写；从头到尾不叫 Agent
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createNotices } from '../core/notices.mjs';
import { createCatbox } from '../server.mjs';

const plat = path.dirname(import.meta.dirname);
const temp = async t => { const d = await mkdtemp(path.join(tmpdir(), 'catbox-notice-')); t.after(() => rm(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })); return d; };

test('写进对话只用记录接口；对话服务没起来时先亮黄点，重启主服务后补写，只写一次', async t => {
  const home = await temp(t), calls = [];
  let up = false;
  const chat = { term: async (api, o) => { if (!up) throw new Error('没起来'); calls.push([api, o.id, o.body.text]); return { ok: true }; } };
  const a = createNotices({ home, chat, now: () => 100 });
  assert.equal(await a.post('x', '⚠️ 有事\n日志：y.log'), false);
  assert.deepEqual(a.over('x', {}), { phase: 'done', doneAt: 100, notice: '⚠️ 有事' });
  up = true;
  const b = createNotices({ home, chat, now: () => 200 });
  await b.flush(); await b.flush();
  assert.deepEqual(calls, [['agent/note', 'x', '⚠️ 有事\n日志：y.log']]);
});

test('黄点：看过的、之后又干完过的不算；Agent 正在干活、在等回答时不盖掉', async t => {
  const n = createNotices({ home: await temp(t), chat: {}, now: () => 100 });
  await n.mark('x', '⚠️ 有事');
  const at = o => { const r = n.over('x', o); return [r.phase, r.doneAt]; };
  assert.deepEqual(at({ phase: 'idle', doneAt: 50, seenAt: 60 }), ['done', 100]);
  assert.deepEqual(at({ phase: 'done', doneAt: 50, seenAt: 100 }), ['done', 50]);
  assert.deepEqual(at({ phase: 'done', doneAt: 150 }), ['done', 150]);
  assert.deepEqual(at({ phase: 'run', doneAt: 50 }), ['run', 50]);
  assert.deepEqual(at({ phase: 'ask', doneAt: 50 }), ['ask', 50]);
  assert.deepEqual(n.over('y', { phase: '', doneAt: 0 }), { phase: '', doneAt: 0 });
});

test('干完了、出错停下还没看：进程收掉、主服务重启都还在；看过、又开始干活才划掉；改名跟着走，删掉不留，无痕的不写盘', async t => {
  const home = await temp(t), open = async () => { const n = createNotices({ home, chat: {} }); await n.load(); return n; };
  const disk = async () => Object.keys(JSON.parse(await readFile(path.join(home, 'notices.json'), 'utf8')).done).sort();
  let n = await open();
  n.over('a', { phase: 'done', doneAt: 100, seenAt: 50 });
  n.over('b', { phase: 'error', doneAt: 90 });
  n.over('h', { phase: 'done', doneAt: 80, hidden: true });
  const gone = id => n.over(id, { phase: '', doneAt: 0, seenAt: 50 });
  assert.deepEqual([gone('a'), gone('b'), gone('h')], [{ phase: 'done', doneAt: 100 }, { phase: 'error', doneAt: 90 }, { phase: 'done', doneAt: 80 }]);
  await n.remap({ a: 'a2' });
  assert.deepEqual(await disk(), ['a2', 'b'], '无痕的不写盘');
  n = await open();
  assert.deepEqual([gone('a2'), gone('b')], [{ phase: 'done', doneAt: 100 }, { phase: 'error', doneAt: 90 }]);
  assert.deepEqual(n.over('a2', { seenAt: 100 }), { phase: '', doneAt: 0 }, '看过了');
  assert.deepEqual(gone('a2'), { phase: '', doneAt: 0 });
  n.over('b', { phase: 'run' });
  assert.deepEqual(gone('b'), { phase: '', doneAt: 0 }, '又开始干活了');
  n.over('c', { phase: 'done', doneAt: 200 });
  await n.forget(['c']);
  assert.deepEqual(await disk(), []);
});

test('删掉、改名走了的编号，晚到的那一拍不记回来；对话转成无痕后盘上那份撤掉', async t => {
  const home = await temp(t), n = createNotices({ home, chat: {}, now: () => 500 });
  await n.load();
  const disk = async () => JSON.parse(await readFile(path.join(home, 'notices.json'), 'utf8')).done;
  n.over('a', { phase: 'done', doneAt: 100 });
  await n.forget(['a']);
  n.over('a', { phase: 'done', doneAt: 100 });
  assert.deepEqual(n.over('a', {}), { phase: '', doneAt: 0 });
  assert.equal(n.over('a', { phase: 'done', doneAt: 600 }).doneAt, 600);
  assert.equal(n.over('a', {}).doneAt, 600, '同名新建的对话照常记');
  n.over('a', { phase: 'done', doneAt: 600, hidden: true });
  await n.mark('z');   // 排在写盘队列后面
  assert.deepEqual(await disk(), {});
});

test('平台发现的问题记进「任务」：左栏那段亮黄点、手机通知列出来，点开看过两边都灭', async t => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-notice-')), home = path.join(top, 'home'), chats = path.join(top, 'chats'), nest = path.join(chats, '猫窝');
  await mkdir(home, { recursive: true }); await mkdir(nest, { recursive: true }); await writeFile(path.join(home, 'roots.json'), '[]');
  const staging = process.env.CATBOX_STAGING; process.env.CATBOX_STAGING = '1';   // 不弹真的系统通知
  const box = createCatbox({ home, selfDir: plat, chatsDir: chats, catboxDir: nest, agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  // 先关服务再删目录：Windows 上库还开着时目录删不掉，反过来写服务就一直关不上
  t.after(async () => {
    if (staging === undefined) delete process.env.CATBOX_STAGING; else process.env.CATBOX_STAGING = staging;
    box.server.closeAllConnections?.(); box.server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  const url = p => `http://127.0.0.1:${box.server.address().port}${p}`, get = async p => (await fetch(url(p))).json();
  const post = async (p, b) => (await fetch(url(p), { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' }, body: JSON.stringify(b) })).json();
  const node = async () => (await get('/api/tree')).nodes.find(n => n.id === 'catbox');
  assert.notEqual((await node()).phase, 'done');
  assert.equal((await box.alerts.report({ title: '坏了', text: '⚠️ 服务坏了\n日志：a.log', ask: '查清原因' })).filed, 'catbox');
  const n = await node();
  assert.equal(n.phase, 'done'); assert.ok(n.doneAt > n.seenAt);
  assert.deepEqual((await get('/api/notify')).attention.map(a => a.text), ['⚠️ 服务坏了']);
  await post('/api/chat/seen', { id: 'catbox', at: n.doneAt });
  assert.notEqual((await node()).phase, 'done');
});

test('forget 彻底清除指定对话的 marks 和 pending 并落盘；remap 同步改名', async t => {
  const home = await temp(t);
  let up = false;
  const calls = [];
  const chat = { term: async (_api, o) => { if (!up) throw new Error('down'); calls.push([o.id, o.body.text]); return { ok: true }; } };
  const n = createNotices({ home, chat, now: () => 100 });
  await n.post('secret', '⚠️ 无痕通知');
  await n.post('old.a', '⚠️ 旧名通知');
  await n.mark('keep', '保留');

  // forget 清理无痕对话
  await n.forget(['secret']);
  assert.deepEqual(n.over('secret', {}), { phase: '', doneAt: 0 });
  // remap 同步改名
  await n.remap({ 'old.a': 'new.a' });
  assert.deepEqual(n.over('old.a', {}), { phase: '', doneAt: 0 });
  assert.deepEqual(n.over('new.a', {}), { phase: 'done', doneAt: 100, notice: '⚠️ 旧名通知' });

  // 重新加载后仍生效，且补写只发给改名后的 new.a，不发给已清理的 secret
  up = true;
  const n2 = createNotices({ home, chat, now: () => 200 });
  await n2.load();
  assert.deepEqual(n2.over('secret', {}), { phase: '', doneAt: 0 });
  assert.deepEqual(n2.over('new.a', {}), { phase: 'done', doneAt: 100, notice: '⚠️ 旧名通知' });
  assert.deepEqual(n2.over('keep', {}), { phase: 'done', doneAt: 100, notice: '保留' });
  await n2.flush();
  assert.deepEqual(calls, [['new.a', '⚠️ 旧名通知']]);
});

test('flush 在锁外等网络：不阻塞并发 mark/post，且保留期间新增的 pending', async t => {
  const home = await temp(t);
  let mode = 'down', releaseSlow = null, slowStarted = null;
  const slowEntered = new Promise(r => { slowStarted = r; });
  const written = [];
  const chat = {
    term: async (_api, o) => {
      if (mode === 'down') throw new Error('down');
      if (mode === 'slow' && o.id === 'a') {
        slowStarted();
        await new Promise(r => { releaseSlow = r; });
        written.push([o.id, o.body.text]);
        return { ok: true };
      }
      if (mode === 'slow' && o.id === 'b') throw new Error('b down');
      written.push([o.id, o.body.text]);
      return { ok: true };
    },
  };
  const n = createNotices({ home, chat, now: () => 100 });
  assert.equal(await n.post('a', '第一条'), false);

  // 开始 flush，a 卡在慢网络中
  mode = 'slow';
  const flushing = n.flush();
  await slowEntered;

  // flush 尚未结束时，并发 mark 与 post 立即完成，不被锁阻塞
  let markDone = false;
  await n.mark('c', '并发黄点');
  markDone = true;
  assert.equal(markDone, true);
  assert.equal(await n.post('b', '期间新增'), false);

  // 放行慢网络，flush 完成，a 被移除，期间新增的 b 仍保留在 pending 中
  releaseSlow();
  await flushing;
  assert.deepEqual(written, [['a', '第一条']]);

  // 再次 flush 确认 b 还在并被补写
  mode = 'ok';
  await n.flush();
  assert.deepEqual(written, [['a', '第一条'], ['b', '期间新增']]);
});

test('flush 进行中 forget 已删除的无痕对话时，跳过对它的补写', async t => {
  const home = await temp(t);
  let mode = 'down', releaseSlow = null, slowStarted = null;
  const slowEntered = new Promise(r => { slowStarted = r; });
  const written = [];
  const chat = {
    term: async (_api, o) => {
      if (mode === 'down') throw new Error('down');
      if (o.id === 'a') {
        slowStarted();
        await new Promise(r => { releaseSlow = r; });
      }
      written.push([o.id, o.body.text]);
      return { ok: true };
    },
  };
  const n = createNotices({ home, chat, now: () => 100 });
  assert.equal(await n.post('a', '第一条'), false);
  assert.equal(await n.post('secret', '无痕留痕'), false);

  mode = 'ok';
  const flushing = n.flush();
  await slowEntered;
  await n.forget(['secret']);
  releaseSlow();
  await flushing;
  assert.deepEqual(written, [['a', '第一条']], '已被 forget 的无痕对话不应再被补写');
});
