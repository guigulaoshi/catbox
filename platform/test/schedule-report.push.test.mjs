// 定时任务按时跑出错了：默认记进那段对话的「任务」、不叫 Agent；开了出错自动排查才发进对话；那段不成就换猫窝；手动点的不报
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createAlerts } from '../core/alerts.mjs';
import { createSchedules } from '../core/schedules.mjs';
import { shellArgv } from '../lib/os.mjs';

async function setup({ ownerOpens = true, auto = false, lang, logMax, onChange } = {}) {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-schedrep-'));
  const nodes = [{ id: 'catbox', name: '猫窝', dir: path.join(top, 'nest') }, { id: 'life', name: '生活', dir: path.join(top, 'life') }];
  for (const n of nodes) await mkdir(n.dir, { recursive: true });
  const tree = { nodes: async () => nodes, find: async id => nodes.find(n => n.id === id) || null };
  const sent = [], told = [], filed = [], posted = [];
  const chat = {
    ensure: async id => (id === 'life' && !ownerOpens ? { ok: false, error: '打不开' } : { ok: true, kind: 'chat' }),
    term: async (what, o) => { if (what === 'agent/send') { sent.push({ id: o.id, text: o.body.text }); return { ok: true, status: 200, json: async () => ({}) }; } return { ok: false, status: 404, json: async () => ({}) }; },
  };
  let clock = new Date(2026, 11, 16, 3, 0).getTime();
  const notify = (t, x) => told.push([t, x]), now = () => clock;
  const alerts = createAlerts({ chat, notify, now, auto: async () => auto, file: async p => (p.id === 'life' && !ownerOpens ? false : !!filed.push(p)) });
  const s = createSchedules({ home: path.join(top, 'home'), tree, chat, alerts, notices: { post: async (id, text) => { posted.push({ id, text }); } }, shell: shellArgv({ login: false }), notify, now, onChange, ...(lang ? { lang } : {}), ...(logMax ? { logMax } : {}) });
  const done = async () => { for (let i = 0; i < 100; i++) { if ((await s.check()).length) return; await new Promise(r => setTimeout(r, 30)); } throw new Error('没跑完'); };
  const at = (h, m) => { clock = new Date(2026, 11, 16, h, m).getTime(); };
  return { s, sent, told, filed, posted, done, at, top, cleanup: () => rm(top, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }) };
}

test('按时跑的命令出错：默认记进那段对话的「任务」并发通知，不叫 Agent；那段记不了记进猫窝', async () => {
  for (const ownerOpens of [true, false]) {
    const { s, sent, told, filed, done, at, cleanup } = await setup({ ownerOpens });
    try {
      await s.save('life', { name: '每日备份', when: '0 4 * * *', command: 'exit 2' });
      await s.tick(); at(4, 0); await s.tick(); await done();
      assert.deepEqual(sent, [], '没开自动排查：一个字都不发给 Agent');
      assert.deepEqual(filed.map(p => p.id), [ownerOpens ? 'life' : 'catbox']);
      assert.match(filed[0].text, /⚠️【定时任务「每日备份」按时跑出错了】[^]*日志：.*\.log[^]*exit 2$/, '给用户看的只有现场');
      assert.match(filed[0].ask, /看日志查清原因/, '给 Agent 的要求另放');
      assert.equal(told.length, 1, '也发系统通知');
    } finally { await cleanup(); }
  }
});

test('按时跑的命令第一行带 ⚠️：发通知，在那段对话里写一行（结论、日志），不叫 Agent、不记进「任务」；没带的、手动点的不写', async () => {
  const { s, sent, told, filed, posted, done, at, cleanup } = await setup();
  try {
    await s.save('life', { name: '读数', when: '0 4 * * *', command: "echo '⚠️ 有 2 条要看'; echo 细节" });
    await s.save('life', { name: '安静', when: '0 5 * * *', command: 'echo 一切正常' });
    await s.tick(); at(4, 0); await s.tick(); await done();
    assert.deepEqual(told.map(x => x[1]), ['有 2 条要看']);
    assert.equal(posted.length, 1);
    assert.equal(posted[0].id, 'life');
    assert.match(posted[0].text, /^⚠️【定时任务「读数」】有 2 条要看\n日志：.*\.log$/);
    assert.match(await readFile(posted[0].text.split('日志：')[1], 'utf8'), /细节/, '日志路径真的打得开');
    at(5, 0); await s.tick(); await done();
    await s.start('life', '读数'); await done();
    assert.equal(posted.length, 1, '没事的、手动点的都不写');
    assert.deepEqual([sent, filed], [[], []]);
  } finally { await cleanup(); }
});

test('开了出错自动排查，按时跑的命令出错：发进那段对话，带结论和日志路径，也发通知', async () => {
  const { s, sent, told, done, at, cleanup } = await setup({ auto: true });
  try {
    await s.save('life', { name: '每日备份', when: '0 4 * * *', command: "node bin/没有这个.mjs" });
    await s.tick(); at(4, 0); await s.tick(); await done();
    assert.equal(sent.length, 1, '发进对话一次');
    assert.equal(sent[0].id, 'life', '发进这条任务所在的对话');
    assert.match(sent[0].text, /^⚠️【定时任务「每日备份」按时跑出错了】出错了：/);
    assert.match(sent[0].text, /日志：.*\.log/);
    assert.match(sent[0].text, /node bin\/没有这个\.mjs[^]*看日志查清原因/);
    assert.equal(told.length, 1, '也发系统通知');
  } finally { await cleanup(); }
});

test('手动点的出错不发进对话；成功的不发', async () => {
  const { s, sent, filed, done, at, cleanup } = await setup();
  try {
    await s.save('life', { name: '坏的', when: '0 4 * * *', command: 'exit 3' });
    await s.start('life', '坏的'); await done();
    assert.deepEqual([sent, filed], [[], []], '手动点的：结果当场看得到，不报');
    await s.save('life', { name: '好的', when: '0 5 * * *', command: 'echo 好了' });
    await s.toggle('life', '坏的', true);
    await s.tick(); at(5, 0); await s.tick(); await done();
    assert.deepEqual([sent, filed], [[], []], '成功的不报');
  } finally { await cleanup(); }
});

test('开了出错自动排查、那段对话打不开：发进猫窝', async () => {
  const { s, sent, done, at, cleanup } = await setup({ ownerOpens: false, auto: true });
  try {
    await s.save('life', { name: '每日备份', when: '0 4 * * *', command: 'exit 2' });
    await s.tick(); at(4, 0); await s.tick(); await done();
    assert.equal(sent.length, 1);
    assert.equal(sent[0].id, 'catbox');
    assert.match(sent[0].text, /「生活」那段对话打不开/);
  } finally { await cleanup(); }
});

test('任务编号是 .. 也跳不出自己的记录目录：删任务不会把整个 schedules/ 删掉，看记录读不到别处', async () => {
  const { s, top, cleanup } = await setup();
  const { writeFile, readFile, mkdir: mk } = await import('node:fs/promises');
  const root = path.join(top, 'home', 'schedules');
  try {
    // 存的时候不收 .. 当编号
    const r = await s.save('life', { id: '..', name: '整理', when: '0 4 * * *', command: 'echo hi' });
    assert.notEqual(r.id, '..', '编号 .. 不收，照名字另起');
    // Agent 直接手写进 schedules.json 的 .. 编号：删它不能连带删掉 schedules/ 里别的东西
    await mk(root, { recursive: true });
    await writeFile(path.join(root, '留着.txt'), 'x');
    const f = path.join(top, 'life', '.catbox', 'schedules.json');
    const list = JSON.parse(await readFile(f, 'utf8'));
    await writeFile(f, JSON.stringify([...list, { id: '..', name: '坏编号', when: '0 4 * * *', command: 'echo hi' }]));
    await s.remove('life', '..');
    assert.equal(await readFile(path.join(root, '留着.txt'), 'utf8'), 'x', 'schedules/ 里别的记录还在');
    // 看记录：owner、id 都写 ..，也读不到 schedules/ 外面的日志
    await writeFile(path.join(top, 'home', '20260101-000000.log'), '外面的');
    const got = await s.log('..', '..', '20260101-000000');
    assert.equal(got.text, '', '读不到 schedules/ 外面的文件');
  } finally { await cleanup(); }
});

test('交给 Agent 的定时任务：按时跑的写「没有人在旁边、不要问」，用户手动点运行的不这么写', async () => {
  const { s, sent, at, cleanup } = await setup();
  try {
    const { id } = await s.save('life', { name: '早报', when: '0 6 * * *', prompt: '看看今天有什么事' });
    await s.start('life', id);
    assert.equal(sent.length, 1);
    assert.match(sent[0].text, /用户手动点了运行/);
    assert.doesNotMatch(sent[0].text, /没有人在旁边/, '手动点的人就在旁边');
    await s.tick(); at(6, 0); await s.tick();
    for (let i = 0; i < 50 && sent.length < 2; i++) await new Promise(r => setTimeout(r, 20));
    assert.match(sent[1]?.text || '', /平台按时发来的，没有人在旁边等着/);
  } finally { await cleanup(); }
});

test('schedules.json 写坏了：报给那段对话一次（里面的任务不会跑），再存也不拿新内容盖掉坏文件', async () => {
  const { s, filed, top, cleanup } = await setup();
  try {
    const file = path.join(top, 'life', '.catbox', 'schedules.json');
    await mkdir(path.dirname(file), { recursive: true });
    const bad = '[{"id":"backup","name":"备份","when":"0 4 * * *","command":"true"},]';
    await writeFile(file, bad);
    await s.tick(); await s.tick(); await s.list('catbox');
    // 报是后台发出去的；同一份坏内容记没记过是读文件时当场定的，后两回读时根本不再报，所以等到第一份送到就够了
    const about = () => filed.filter(x => /定时任务文件读不懂/.test(x.text));
    for (const end = Date.now() + 10000; !about().length;) { if (Date.now() > end) assert.fail('等不到：坏文件报给那段对话'); await new Promise(r => setTimeout(r, 10)); }
    assert.equal(about().length, 1, '只报一次');
    assert.equal(about()[0].id, 'life', '报给写坏了的那段对话');
    await assert.rejects(s.save('life', { name: '新的', when: '0 5 * * *', command: 'true' }), /定时任务文件坏了/);
    await assert.rejects(s.toggle('life', 'backup', true), /定时任务文件坏了/);
    await assert.rejects(s.remove('life', 'backup'), /定时任务文件坏了/);
    assert.equal(await readFile(file, 'utf8'), bad, '坏文件原样留着');
    // 修好了照常
    await writeFile(file, '[{"id":"backup","name":"备份","when":"0 4 * * *","command":"true"}]');
    assert.deepEqual((await s.list('life')).map(t => t.id), ['backup']);
  } finally { await cleanup(); }
});

test('定时命令写了巨大的日志（超过 2 GB）：看记录只读末尾一段，照样看得到最后几行、不报错', async () => {
  const { s, done, top, cleanup } = await setup();
  try {
    const { id } = await s.save('life', { name: '同步照片', when: '0 4 * * *', command: 'echo 开始同步' });
    await s.start('life', id); await done();
    assert.match((await s.log('life', id)).text, /开始同步/);
    const { readdir: rd, open: op } = await import('node:fs/promises');
    const log = (await rd(path.join(top, 'home'), { recursive: true })).find(f => f.endsWith('.log'));
    const fh = await op(path.join(top, 'home', log), 'r+');
    const end = Buffer.from('\n同步完了：共 12000 张\n');
    await fh.truncate(2362232013); await fh.write(end, 0, end.length, 2362232013); await fh.close();
    const got = await s.log('life', id);
    assert.match(got.text, /同步完了：共 12000 张\n$/);
    assert.ok(got.text.length <= 60000);
  } finally { await cleanup(); }
});

test('任务名里有换行、制表：存成一行（发进对话的第一行「【定时任务「…」】」不被拆开）', async () => {
  const { s, cleanup } = await setup();
  try {
    await s.save('life', { name: '早上\n看看\t邮件', when: '0 4 * * *', prompt: '看邮件' });
    assert.equal((await s.list('life')).find(t => t.id)?.name, '早上 看看 邮件');
  } finally { await cleanup(); }
});

test('按时跑的命令卡在循环里一直打印：输出超了上限就收掉，报给对话说输出太多', async () => {
  const { s, filed, at, cleanup } = await setup({ logMax: 200 * 1024 });
  try {
    await s.save('life', { name: '刷屏', when: '0 4 * * *', command: 'node -e "for(;;) process.stdout.write(\'x\'.repeat(1e4) + \'\\n\')"' });
    await s.tick(); at(4, 0); await s.tick();
    let got = [];
    for (let i = 0; i < 200 && !got.length; i++) { await new Promise(r => setTimeout(r, 50)); got = await s.check(); }
    assert.equal(got.length, 1, '收掉了、记了一笔');
    assert.match(got[0].summary, /^输出太多（超过 0 MB），收掉了$|^输出太多/);
    assert.equal(filed.length, 1, '报给对话');
    assert.match(filed[0].text, /输出太多/);
  } finally { await cleanup(); }
});

test('手写的 schedules.json 漏了 id：不悄悄丢掉，照名字补一个，列得出、按时跑、改一条时写回去', async () => {
  const { s, sent, at, top, cleanup } = await setup();
  try {
    const file = path.join(top, 'life', '.catbox', 'schedules.json');
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, JSON.stringify([{ name: 'drink', when: '0 9 * * *', prompt: '提醒喝水' }, { name: 'drink', when: '0 15 * * *', prompt: '再提醒' }]));
    const tasks = await s.list('life');
    assert.deepEqual(tasks.map(t => t.id), ['drink', 'drink-2']);
    await s.tick(); at(9, 0); await s.tick();
    assert.ok(sent.some(x => x.id === 'life' && /提醒喝水/.test(x.text)), '按时发进了对话');
    await s.toggle('life', 'drink-2', true);
    assert.deepEqual(JSON.parse(await readFile(file, 'utf8')).map(t => [t.id, !!t.off]), [['drink', false], ['drink-2', true]]);
  } finally { await cleanup(); }
});

test('不经接口直接改了 schedules.json（Agent 手写）：下一圈发现就发事件，没变不发', async () => {
  let changes = 0;
  const { s, top, cleanup } = await setup({ onChange: () => changes++ });
  try {
    await s.tick();
    const base = changes;
    await mkdir(path.join(top, 'life', '.catbox'), { recursive: true });
    await writeFile(path.join(top, 'life', '.catbox', 'schedules.json'), JSON.stringify([{ id: 'tick', name: '打点', when: '59 23 * * *', command: 'echo tick' }]));
    await s.tick();
    assert.ok(changes > base, '手写进去的任务发了事件');
    const after = changes;
    await s.tick(); await s.tick();
    assert.equal(changes, after, '没再变就不发');
  } finally { await cleanup(); }
});

// 进程号会被系统复用：定时任务的进程死了没写退出码，号又被别的程序拿去，到点清扫不能把那个程序当成「跑了太久」收掉
test('定时：记下的进程号被登记以后才起的别的程序占着，不当成还在跑，也不收它', async () => {
  const { spawn } = await import('node:child_process');
  const { s, at, top, cleanup } = await setup();
  const other = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], { stdio: 'ignore' });
  try {
    const t = await s.save('life', { name: '慢活', when: '0 4 * * *', command: 'sleep 30' });
    await s.start('life', t.id);
    const stateFile = path.join(top, 'home', 'schedules', 'state.json');
    const st = JSON.parse(await readFile(stateFile, 'utf8'));
    const r = st[`life/${t.id}`].run;
    const { killTree } = await import('../lib/os.mjs');
    killTree(r.pid, 'SIGKILL');
    // 号换成「登记十分钟后才起的」那个程序
    r.pid = other.pid; r.born = Date.now() - 10 * 60e3;
    await writeFile(stateFile, JSON.stringify(st));
    at(9, 0);
    await s.check();
    assert.equal(other.exitCode, null, '别的程序没被收');
    assert.equal(other.signalCode, null, '别的程序没被收');
    const after = JSON.parse(await readFile(stateFile, 'utf8'))[`life/${t.id}`];
    assert.ok(!after.run, '不再当它还在跑');
    assert.notEqual(after.history?.[0]?.summary, '跑了太久，收掉了', '没当成跑太久去收');
  } finally { other.kill('SIGKILL'); await cleanup(); }
});

test('英文界面下：定时报错卡片与 ⚠️ 留痕正文输出英文', async () => {
  const { s, filed, posted, done, at, cleanup } = await setup({ lang: async () => 'en' });
  try {
    await s.save('life', { name: 'Daily backup', when: '0 4 * * *', command: 'echo boom >&2; exit 2' });
    await s.save('life', { name: 'Check meter', when: '0 5 * * *', command: "echo '⚠️ 2 items need attention'" });
    await s.tick(); at(4, 0); await s.tick(); await done();
    assert.equal(filed.length, 1);
    assert.match(filed[0].text, /^⚠️ \[Scheduled task "Daily backup" failed\] Failed: boom\nLog: .*\.log\nCommand \(in .*\): echo boom >&2; exit 2$/);
    assert.doesNotMatch(filed[0].text + filed[0].ask, /[\u4e00-\u9fff]/);
    at(5, 0); await s.tick(); await done();
    assert.equal(posted.length, 1);
    assert.match(posted[0].text, /^⚠️ \[Scheduled task "Check meter"\] 2 items need attention\nLog: .*\.log$/);
    assert.doesNotMatch(posted[0].text, /[\u4e00-\u9fff]/);
  } finally { await cleanup(); }
});

test('手动点的交给对话的任务发不进去：当场回原因，不发系统通知', async () => {
  const { s, told, filed, cleanup } = await setup({ ownerOpens: false });
  try {
    await s.save('life', { name: '问一句', when: '0 4 * * *', prompt: '看看' });
    assert.match((await s.start('life', '问一句')).failed, /打不开/);
    assert.deepEqual([told, filed], [[], []]);
  } finally { await cleanup(); }
});

test('删了又撤销：上次的结果和日志跟着回来；不带原位置新建的同名任务不接老的', async () => {
  const { s, done, cleanup } = await setup({ auto: false });
  try {
    const { id } = await s.save('life', { name: '每日备份', when: '0 4 * * *', command: 'echo 好了' });
    await s.start('life', id); await done();
    const was = (await s.list('life')).find(x => x.id === id);
    assert.ok(was.last, '跑过一次');
    await s.remove('life', id);
    await s.save('life', { id, name: '每日备份', when: '0 4 * * *', command: 'echo 好了', at: 0 });
    const back = (await s.list('life')).find(x => x.id === id);
    assert.deepEqual(back.last, was.last);
    assert.match(JSON.stringify(await s.log('life', id)), /好了/);
    await s.remove('life', id);
    await s.save('life', { id, name: '每日备份', when: '0 4 * * *', command: 'echo 好了' });
    assert.ok(!(await s.list('life')).find(x => x.id === id).last);
  } finally { await cleanup(); }
});
