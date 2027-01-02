// 定时任务列表里时间写成话：工作日、周末、一周几天、每月几号这些常定的也不露 cron；英文界面跟着换
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openBrowser } from './_browser.mjs';
import { until } from './_until.mjs';
import { byTime, atText, kindOf, summarizeSched, untilText, whenText } from '../tabs/dev/sched.js';
import { roundsOf, tookText } from '../tabs/dev/sched-runs.js';
import { createSchedules, nextAfter, parseWhen } from '../core/schedules.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const CASES = [
  ['nightly', '每晚 12 点（顺序）', 'Nightly at midnight (queued)'],
  ['monthly', '每月 1 日零点（顺序）', 'Monthly on the 1st at midnight (queued)'],
  ['weekly', '每周五晚 12 点（顺序）', 'Fridays at midnight (queued)'],
  ['thrice-daily', '每天 05:00、11:00、16:00（顺序）', 'Daily at 05:00, 11:00, 16:00 (queued)'],
  ['0 9 * * *', '每天 09:00', 'Daily at 09:00'],
  ['30 8 * * 1-5', '工作日 08:30', 'Weekdays at 08:30'],
  ['0 10 * * 0,6', '周末 10:00', 'Weekends at 10:00'],
  ['0 9 * * 5,1,3', '每周一、周三、周五 09:00', 'Monday, Wednesday, Friday at 09:00'],
  ['0 20 * * 0,2', '每周二、周日 20:00', 'Tuesday, Sunday at 20:00'],
  ['15 7 1 * *', '每月 1 日 07:15', 'Monthly on day 1 at 07:15'],
  ['0 4 1 1 *', '每年1月1日 04:00', 'Yearly on 1/1 at 04:00'],
];

const browser = await openBrowser();
test.after(() => browser?.close());
test('定时时间写成话：工作日、周末、一周几天、每月几号', () => {
  for (const [w, zh] of CASES) assert.equal(whenText(w), zh, w);
  assert.equal(whenText('0 9 * 3 *'), '0 9 * 3 *', '认不出的照原样');
  // 同年不赘余年份，跨年显式带年份
  const now2026 = new Date(2026, 5, 1, 10, 0, 0).getTime();
  assert.equal(whenText('2026-06-15 09:30', now2026), '6月15日 09:30 一次');
  assert.equal(whenText('2027-06-15 09:30', now2026), '2027年6月15日 09:30 一次');
  assert.equal(atText(new Date(2026, 5, 15, 9, 30).getTime(), now2026), '6月15日 09:30');
  assert.equal(atText(new Date(2027, 5, 15, 9, 30).getTime(), now2026), '2027年6月15日 09:30');
  assert.equal(atText(new Date(2025, 11, 31, 23, 59).getTime(), now2026), '2025年12月31日 23:59');
});

test('定时任务：刚删、还能撤销的那行留在原处；正看着的这段的排前面', () => {
  const t1 = { owner: 'plan.trip', id: 's1', name: '核对机票' };
  const t2 = { owner: 'plan.trip', id: 's2', name: '核对酒店' };
  const t3 = { owner: 'catbox', id: 's3', name: '每日巡检' };
  // 删除唯一一条定时任务后进入撤销态
  const goneOnly = new Map([['plan.trip/s1', { t: t1, at: 0 }]]);
  const sOnly = summarizeSched([], goneOnly, { id: 'catbox' });
  assert.equal(sOnly.tasks.length, 1);
  assert.equal(sOnly.tasks[0].gone, true);

  const goneOne = new Map([['plan.trip/s1', { t: t1, at: 0 }]]);
  const sMixed = summarizeSched([t2, t3], goneOne, { id: 'catbox' });
  assert.deepEqual(sMixed.tasks.map(t => [t.id, !!t.gone]), [['s3', false], ['s1', true], ['s2', false]]);

  // 别处恢复后自动清理过期的 gone 记录
  const sRestored = summarizeSched([t1, t2], goneOne, { id: 'catbox' });
  assert.deepEqual(sRestored.tasks.map(t => [t.id, !!t.gone]), [['s1', false], ['s2', false]]);
  assert.deepEqual(sRestored.obsoleteGoneKeys, ['plan.trip/s1']);
});

test('定时时间英文：跟着界面语言换', { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const page = await browser.newPage();
  try {
    await page.setContent('<body></body>');
    await page.evaluate(() => { window.CATBOX_LANG = 'en'; });
    await page.addScriptTag({ content: await readFile(path.join(plat, 'web/i18n.js'), 'utf8') });
    const extra = [
      ['6月15日 09:30 一次', 'Once on 6/15 at 09:30'],
      ['2027年6月15日 09:30 一次', 'Once on 2027/6/15 at 09:30'],
      ['下次 6月15日 09:30', 'Next 6/15 09:30'],
      ['下次 2027年6月15日 09:30', 'Next 2027/6/15 09:30'],
      ['上次 2025年12月31日 23:59', 'Last 2025/12/31 23:59'],
      ['2027年6月15日 09:30', '2027/6/15 09:30'],
      ['到6月15日为止', 'Until 6/15'],
      ['到2027年6月15日为止', 'Until 2027/6/15'],
    ];
    const inputs = [...CASES.map(c => c[1]), ...extra.map(c => c[0])];
    const expected = [...CASES.map(c => c[2]), ...extra.map(c => c[1])];
    const got = await page.evaluate(list => list.map(s => window.catboxT(s)), inputs);
    assert.deepEqual(got, expected);
  } finally { await page.close(); }
});

test('半夜顺序队列（nightly）：跨对话按 order 逐个串行执行、不撞车，前一个失败照样推进下一个', async () => {
  assert.equal(parseWhen('nightly')?.serial, true); assert.equal(parseWhen(' Thrice-Daily ')?.serial, true); assert.equal(parseWhen('constructor'), null); assert.ok(!parseWhen('0 3 * * *').serial);
  const hours = []; for (let t = new Date(2026, 11, 23, 0, 0).getTime(), i = 0; i < 4; i++) { t = nextAfter('thrice-daily', t); const d = new Date(t); hours.push(`${d.getDate()} ${d.getHours()}:${d.getMinutes()}`); }
  assert.deepEqual(hours, ['23 5:0', '23 11:0', '23 16:0', '24 5:0']);
  const wk = new Date(nextAfter('weekly', new Date(2026, 11, 25, 12, 0).getTime())); assert.deepEqual([parseWhen('weekly').serial, wk.getDay(), wk.getDate(), wk.getHours(), wk.getMinutes()], [true, 6, 26, 0, 0], '周五晚 12 点');
  const d0 = new Date(2026, 11, 22, 23, 50, 0).getTime();
  const next = new Date(nextAfter('nightly', d0));
  assert.equal(next.getHours(), 0);
  assert.equal(next.getMinutes(), 0);

  const top = await mkdtemp(path.join(tmpdir(), 'catbox-nightly-'));
  const home = path.join(top, 'home');
  const dirA = path.join(top, 'a'), dirB = path.join(top, 'b');
  await mkdir(path.join(dirA, '.catbox'), { recursive: true });
  await mkdir(path.join(dirB, '.catbox'), { recursive: true });
  await mkdir(home, { recursive: true });

  const orderLog = path.join(top, 'order.log');
  const gate1 = path.join(top, 'gate1');
  const gate2 = path.join(top, 'gate2');
  const worker = path.join(top, 'worker.mjs');
  await writeFile(worker, `import fs from 'node:fs';
const [log, name, gate, code] = process.argv.slice(2);
fs.appendFileSync(log, 'start:' + name + '\\n');
if (!gate) { fs.appendFileSync(log, 'end:' + name + '\\n'); process.exit(Number(code || 0)); }
const t = setInterval(() => {
  if (fs.existsSync(gate)) { clearInterval(t); fs.appendFileSync(log, 'end:' + name + '\\n'); process.exit(Number(code || 0)); }
}, 20);
`);
  const cmd = (name, gate = '', code = 0) => `${JSON.stringify(process.execPath)} ${JSON.stringify(worker)} ${JSON.stringify(orderLog)} ${name} ${JSON.stringify(gate)} ${code}`;

  await writeFile(path.join(dirA, '.catbox', 'schedules.json'), JSON.stringify([
    { id: 't-late', name: '后跑任务', when: 'nightly', order: 20, command: cmd('late') },
    { id: 't-pause', name: '待暂停任务', when: 'nightly', order: 30, command: cmd('pause') },
    { id: 't-first', name: '先跑任务（故意失败）', when: 'nightly', order: 10, command: cmd('first', gate1, 1) },
  ]));
  await writeFile(path.join(dirB, '.catbox', 'schedules.json'), JSON.stringify([
    { id: 't-mid', name: '中间任务', when: 'nightly', order: 15, command: cmd('mid', gate2, 0) },
  ]));

  const nodes = [
    { id: 'a', name: '甲', dir: dirA },
    { id: 'b', name: '乙', dir: dirB },
  ];
  let clock = d0;
  const sched = createSchedules({
    home,
    tree: { nodes: async () => nodes, find: async id => nodes.find(x => x.id === id) || null },
    chat: null,
    notify: () => {},
    alerts: { report: async () => {} },
    now: () => clock,
  });

  try {
    // 第一次 tick：登记下次执行时刻（00:00）
    await sched.tick();
    // 推进到 00:01 触发顺序队列
    clock = new Date(2026, 11, 23, 0, 1, 0).getTime();
    await sched.tick();

    // 只有 order=10 的 t-first 在跑，其余两个排在队列里（queued=true）
    let list = await sched.list('catbox');
    const byId = id => list.find(x => x.id === id);
    assert.equal(byId('t-first').running, true, 'order 最小的先跑');
    assert.equal(byId('t-mid').running, false, '第二个不能同时撞车');
    assert.equal(byId('t-mid').queued, true, '第二个标记为排队中');
    assert.equal(byId('t-late').running, false);
    assert.equal(byId('t-late').queued, true);

    // 放行第一个（故意退出码 1）：check 发现它结束后应自动推进到 t-mid，不卡死队列
    await writeFile(gate1, 'go');
    await until(async () => (await sched.list('catbox')).find(x => x.id === 't-mid')?.running, '第二个开跑');
    list = await sched.list('catbox');
    assert.equal(list.find(x => x.id === 't-first').running, false);
    assert.equal(list.find(x => x.id === 't-first').last?.ok, false, '第一个记为失败');
    assert.equal(list.find(x => x.id === 't-mid').running, true, '第一个失败后自动推进到第二个');
    assert.equal(list.find(x => x.id === 't-late').queued, true, '第三个仍在排队');

    // 暂停排队中的任务：应立即移出半夜排队队列，不再同时显示「暂停了」和「排队中」
    assert.equal(list.find(x => x.id === 't-pause').queued, true, '第四个最初在排队');
    await sched.toggle('a', 't-pause', true);
    list = await sched.list('catbox');
    assert.equal(list.find(x => x.id === 't-pause').off, true, '已暂停');
    assert.equal(list.find(x => x.id === 't-pause').queued, false, '暂停后立即移出排队队列');

    // 放行第二个：自动推进到第三个 t-late 并全部完成
    await writeFile(gate2, 'go');
    // 列一次就收一次记录、推进一次队列
    await until(async () => !(await sched.list('catbox')).some(x => x.running || x.queued), '队列跑空');

    const lines = (await readFile(orderLog, 'utf8')).trim().split('\n');
    assert.deepEqual(lines, ['start:first', 'end:first', 'start:mid', 'end:mid', 'start:late', 'end:late'], '严格按 order 逐个串行完成');

    // 每日三次的挂在同一条队上：到点一起排进来，照样一件一件跑
    await rm(gate2); await sched.save('a', { id: 't-late', when: 'thrice-daily', name: '后跑任务', command: cmd('late'), order: 20 }); await sched.save('b', { id: 't-mid', when: 'thrice-daily', name: '中间任务', command: cmd('mid', gate2, 0), order: 15 });
    await sched.tick(); clock = new Date(2026, 11, 23, 5, 0, 30).getTime(); await sched.tick();
    list = await sched.list('catbox');
    assert.deepEqual(['t-mid', 't-late'].map(id => { const x = list.find(y => y.id === id); return [x.running, x.queued]; }), [[true, false], [false, true]]);
    await writeFile(gate2, 'go'); await until(async () => !(await sched.list('catbox')).some(x => x.running || x.queued), '三次那批跑空');
  } finally {
    // 半路没过时手上那件还在等：放它走、等它退了再删目录
    await writeFile(gate1, 'go').catch(() => {}); await writeFile(gate2, 'go').catch(() => {});
    await until(async () => !(await sched.list('catbox')).some(x => x.running), '在跑的退了', 5000).catch(() => {});
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('列在哪一栏：一次性的排最上，每日三次单独一栏，别的每天跑的都算每晚，每小时或更密算每小时，每周几算每周，每月几号算每月，别的算其他', () => {
  const by = k => ['nightly', ' Nightly', 'thrice-daily', '30 4 * * *', '0 23 * * *', '0 6 * * *', '7 * * * *', '*/10 * * * *', '0 9 * * *', '7 5,11,16 * * *', '15 */6 * * *', '0 5 1 * *', 'monthly', '0 4 * * 1', 'Weekly', '0 9 * * 1-5', '2027-01-02 04:00', ''].filter(w => kindOf(w) === k);
  assert.deepEqual(by('once'), ['2027-01-02 04:00']);
  assert.deepEqual(by('thrice'), ['thrice-daily', '7 5,11,16 * * *']);
  assert.deepEqual(by('nightly'), ['nightly', ' Nightly', '30 4 * * *', '0 23 * * *', '0 6 * * *', '0 9 * * *', '15 */6 * * *']);
  assert.deepEqual(by('hourly'), ['7 * * * *', '*/10 * * * *']);
  assert.deepEqual(by('monthly'), ['0 5 1 * *', 'monthly']);
  assert.deepEqual(by('weekly'), ['0 4 * * 1', 'Weekly']);
  assert.deepEqual(by('other'), ['0 9 * * 1-5', '']);
  assert.equal(whenText('7 5,11,16 * * *'), '每天 05:07、11:07、16:07');
});

test('只读 GET /api/schedules 读取（含顺手收已结束任务）不触发 onChange 事件', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-sched-ro-'));
  const home = path.join(top, 'home'), dirA = path.join(top, 'a');
  await mkdir(path.join(dirA, '.catbox'), { recursive: true });
  await mkdir(home, { recursive: true });
  const logs = path.join(home, 'schedules', 'a', 't1');
  await mkdir(logs, { recursive: true });
  await writeFile(path.join(logs, 'r1.log'), 'ok\n');
  await writeFile(path.join(logs, 'r1.code'), '0');
  await writeFile(path.join(home, 'schedules', 'state.json'), JSON.stringify({
    'a/t1': { run: { at: Date.now() - 1000, pid: 999999, log: 'r1' } },
  }));
  await writeFile(path.join(dirA, '.catbox', 'schedules.json'), JSON.stringify([
    { id: 't1', name: '任务', when: '0 9 * * *', command: 'echo ok' },
  ]));
  const nodes = [{ id: 'a', name: '甲', dir: dirA }];
  let changes = 0;
  const sched = createSchedules({
    home,
    tree: { nodes: async () => nodes, find: async id => nodes.find(x => x.id === id) || null },
    chat: null,
    notify: () => {},
    alerts: { report: async () => {} },
    onChange: () => { changes++; },
  });
  try {
    const items = await sched.list('catbox');
    assert.equal(items.length, 1);
    assert.deepEqual([items[0].running, items[0].last?.ok, items[0].last?.summary], [false, true, 'ok'], '顺手收进了已结束任务的记录');
    assert.equal(changes, 0, '只读 list() 不得触发 onChange 事件');
    await sched.tick();
    assert.equal(changes, 1, '欠着的那次由下一次定时补发');
  } finally {
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('执行情况：每条最近几次的起止和结果；用时照退出码落地的时刻算，不算到平台看见的时候；按栏分轮，一轮里照先后、合计用时', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-sched-past-')), dir = path.join(top, 'a'), home = path.join(top, 'home'), logs = path.join(home, 'schedules', 'a', 't1');
  try {
    await mkdir(path.join(dir, '.catbox'), { recursive: true }); await mkdir(logs, { recursive: true });
    const at = Date.now() - 600e3, done = at + 42e3;
    await writeFile(path.join(logs, 'r1.log'), 'ok\n'); await writeFile(path.join(logs, 'r1.code'), '0');
    await utimes(path.join(logs, 'r1.code'), done / 1000, done / 1000);
    await writeFile(path.join(home, 'schedules', 'state.json'), JSON.stringify({ 'a/t1': { run: { at, pid: 999999, log: 'r1' } } }));
    await writeFile(path.join(dir, '.catbox', 'schedules.json'), JSON.stringify([{ id: 't1', name: '任务', when: 'nightly', command: 'echo ok' }, { id: 't2', name: '没跑过', when: 'nightly', command: 'true' }]));
    const nodes = [{ id: 'a', name: '甲', dir }];
    const sched = createSchedules({ home, tree: { nodes: async () => nodes, find: async id => nodes.find(x => x.id === id) || null }, chat: null, notify: () => {}, alerts: { report: async () => {} } });
    let got; await sched.handle({ req: { method: 'GET' }, url: new URL('http://x/api/schedules/runs?id=a'), send: (c, j) => { got = [c, j]; }, body: async () => ({}) });
    assert.equal(got[0], 200); assert.deepEqual(Object.keys(got[1].runs), ['a/t1', 'a/t2']); assert.deepEqual(got[1].runs['a/t2'], []);
    const [run] = got[1].runs['a/t1']; assert.equal(run.ok, true); assert.ok(Math.abs(run.end - done) < 2000, `用时 ${run.end - run.at}`);
  } finally { await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
  assert.deepEqual([400, 45e3, 200e3, 180e3, 3900e3, 7200e3].map(tookText), ['1 秒', '45 秒', '3 分 20 秒', '3 分', '1 小时 5 分', '2 小时']);
  const t = (d, h, m = 0) => new Date(2026, 5, d, h, m).getTime(), one = (at, min, ok = true) => ({ at, end: at + min * 60e3, ok, summary: '' });
  const A = { owner: 'a', id: 'x', when: 'thrice-daily' }, B = { owner: 'a', id: 'y', when: 'thrice-daily' };
  const rounds = roundsOf('thrice', [A, B], { 'a/x': [one(t(2, 5, 9), 2), one(t(1, 16, 0), 3)], 'a/y': [one(t(2, 5, 0), 9), one(t(1, 11, 0), 4, false)] });
  assert.deepEqual(rounds.map(r => [r.at, r.took / 60e3, r.rows.map(x => x.task.id)]), [[t(2, 5, 0), 11, ['y', 'x']], [t(1, 16, 0), 3, ['x']], [t(1, 11, 0), 4, ['y']]]);
  assert.equal(roundsOf('nightly', [A, B], { 'a/x': [one(t(2, 0), 1)], 'a/y': [one(t(2, 5), 1), one(t(1, 3), 1)] }).length, 2, '每晚按天算一轮');
  assert.deepEqual(roundsOf('weekly', [A, B], { 'a/x': [one(t(6, 0), 1), one(t(12, 23), 1)], 'a/y': [one(t(5, 23), 1)] }).map(r => r.rows.length), [2, 1], '每周从周六零点算一轮');
  assert.equal(roundsOf('nightly', [A], { 'a/x': Array.from({ length: 12 }, (_, i) => one(t(20 - i, 3), 1)) }).length, 7, '最多七轮');
});

test('截止日期：下次落在截止之后就是不再跑了；一次都跑不到的不收；撤销删除的照样放回；错过太久的一次性提醒留下记录', async () => {
  assert.equal(untilText('2026-06-15', new Date(2026, 0, 1).getTime()), '到6月15日为止');
  assert.equal(untilText('2027-06-15', new Date(2026, 0, 1).getTime()), '到2027年6月15日为止');
  assert.equal(untilText(''), '');
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-until-')), dir = path.join(top, 'a');
  await mkdir(path.join(dir, '.catbox'), { recursive: true });
  const nodes = [{ id: 'a', name: '甲', dir }];
  let clock = new Date(2026, 5, 15, 8, 0).getTime();
  const sched = createSchedules({ home: path.join(top, 'home'), tree: { nodes: async () => nodes, find: async id => nodes.find(x => x.id === id) || null }, chat: null, notify: () => {}, alerts: { report: async () => {} }, now: () => clock });
  const api = async (url, body) => { let out; await sched.handle({ req: { method: body ? 'POST' : 'GET' }, url: new URL(url, 'http://x'), send: (code, j) => { out = { code, j }; }, body: async () => body }); return out; };
  const one = async id => (await api('/api/schedules?id=a')).j.tasks.find(t => t.id === id);
  try {
    const daily = { id: 'd', name: '每天', when: '0 9 * * *', command: 'true', until: '2026-06-15' };
    assert.equal((await api('/api/schedules/save', { owner: 'a', task: daily })).code, 200, '今天九点还跑得到');
    assert.equal((await one('d')).next, new Date(2026, 5, 15, 9, 0).getTime());
    await sched.tick();
    clock = new Date(2026, 5, 15, 9, 30).getTime();
    const late = await api('/api/schedules/save', { owner: 'a', task: { ...daily, id: 'e' } });
    assert.match(late.j.error, /一次都跑不到/, '今天的点已经过了、截止又是今天');
    assert.equal((await api('/api/schedules/save', { owner: 'a', task: { ...daily, id: 'e', at: 0 } })).code, 200, '撤销删除：原样放回');
    assert.equal((await one('e')).next, 0, '下次在截止之后：不再跑了');
    await api('/api/schedules/save', { owner: 'a', task: { id: 'r', name: '提醒', when: '2026-06-15 10:00', command: 'true' } });
    await sched.tick();
    await until(async () => !(await one('d')).running, '九点那条补跑完');   // 等它真退了：Windows 上起得慢，不等就留下一个没人收的进程
    clock = new Date(2026, 5, 16, 10, 0).getTime();
    await sched.tick();
    const missed = await one('r');
    assert.equal(missed.next, 0);
    assert.equal(missed.last.ok, false);
    assert.match(missed.last.summary, /错过了/);
  } finally { await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
});

test('一次性提醒：默认谁先到谁在上面；拖过的照拖的，新加的按时间插进去；过了的放最后，正在跑的还在上面', () => {
  const now = new Date(2026, 5, 2, 12).getTime(), t = (id, when, more = {}) => ({ id, owner: 'a', when, next: 1, ...more });
  const list = [t('later', '2026-06-09 09:00'), t('done', '2026-06-01 08:00', { next: 0, order: 1 }), t('soon', '2026-06-02T18:30'), t('paused', '2026-06-05 09:00', { off: true, next: 0 }), t('next-year', '2027-01-01 00:00'), t('running', '2026-06-02 12:00', { next: 0, running: true })];
  assert.deepEqual(byTime(list, now).map(x => x.id), ['running', 'soon', 'paused', 'later', 'next-year', 'done']);
  const dragged = [t('far', '2026-06-20 09:00', { order: 10 }), t('near', '2026-06-04 09:00', { order: 20 }), t('mid', '2026-06-10 09:00', { order: 30 })];
  assert.deepEqual(byTime([...dragged, t('new', '2026-06-06 09:00'), t('last', '2026-07-01 09:00')], now).map(x => x.id), ['new', 'far', 'near', 'mid', 'last']);
});
