// 定时任务列表里时间写成话：工作日、周末、一周几天、每月几号这些常定的也不露 cron；英文界面跟着换
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openBrowser } from './_browser.mjs';
import { atText, kindOf, summarizeSched, whenText } from '../tabs/dev/sched.js';
import { createSchedules, nextAfter, parseWhen } from '../core/schedules.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const CASES = [
  ['nightly', '每天半夜（顺序）', 'Nightly (queued)'],
  ['0 9 * * *', '每天 09:00', 'Daily at 09:00'],
  ['30 8 * * 1-5', '工作日 08:30', 'Weekdays at 08:30'],
  ['0 10 * * 0,6', '周末 10:00', 'Weekends at 10:00'],
  ['0 9 * * 5,1,3', '每周一、周三、周五 09:00', 'Monday, Wednesday, Friday at 09:00'],
  ['0 20 * * 0,2', '每周二、周日 20:00', 'Tuesday, Sunday at 20:00'],
  ['15 7 1 * *', '每月 1 日 07:15', 'Monthly on day 1 at 07:15'],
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

test('定时任务计数一致性：待撤销删除条目不计入顶部总计数与分组计数', () => {
  const t1 = { owner: 'plan.trip', id: 's1', name: '核对机票' };
  const t2 = { owner: 'plan.trip', id: 's2', name: '核对酒店' };
  const t3 = { owner: 'catbox', id: 's3', name: '每日巡检' };
  // 删除唯一一条定时任务后进入撤销态
  const goneOnly = new Map([['plan.trip/s1', { t: t1, at: 0 }]]);
  const sOnly = summarizeSched([], goneOnly, { id: 'catbox' });
  assert.equal(sOnly.activeCount, 0, '顶部总计数排除待撤销条目');
  assert.equal(sOnly.groupCounts.get('plan'), 0, '子分组计数排除待撤销条目');
  assert.equal(sOnly.tasks.length, 1);
  assert.equal(sOnly.tasks[0].gone, true);

  // 多条任务删一条进入撤销态：顶部总计数等于各分组有效计数之和
  const goneOne = new Map([['plan.trip/s1', { t: t1, at: 0 }]]);
  const sMixed = summarizeSched([t2, t3], goneOne, { id: 'catbox' });
  assert.equal(sMixed.activeCount, 2);
  assert.equal(sMixed.groupCounts.get(''), 1);
  assert.equal(sMixed.groupCounts.get('plan'), 1);
  assert.equal(sMixed.activeCount, [...sMixed.groupCounts.values()].reduce((a, b) => a + b, 0));

  // 别处恢复后自动清理过期的 gone 记录
  const sRestored = summarizeSched([t1, t2], goneOne, { id: 'catbox' });
  assert.equal(sRestored.activeCount, 2);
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
    ];
    const inputs = [...CASES.map(c => c[1]), ...extra.map(c => c[0])];
    const expected = [...CASES.map(c => c[2]), ...extra.map(c => c[1])];
    const got = await page.evaluate(list => list.map(s => window.catboxT(s)), inputs);
    assert.deepEqual(got, expected);
  } finally { await page.close(); }
});

test('半夜顺序队列（nightly）：跨对话按 order 逐个串行执行、不撞车，前一个失败照样推进下一个', async () => {
  assert.equal(parseWhen('nightly')?.nightly, true);
  const d0 = new Date(2026, 11, 23, 2, 50, 0).getTime();
  const next = new Date(nextAfter('nightly', d0));
  assert.equal(next.getHours(), 3);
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
    // 第一次 tick：登记下次执行时刻（03:00）
    await sched.tick();
    // 推进到 03:01 触发半夜队列
    clock = new Date(2026, 11, 23, 3, 1, 0).getTime();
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
    for (let i = 0; i < 100 && !(await sched.list('catbox')).find(x => x.id === 't-mid')?.running; i++) await new Promise(r => setTimeout(r, 30));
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
    for (let i = 0; i < 100 && !(await readFile(orderLog, 'utf8').catch(() => '')).includes('end:late'); i++) await new Promise(r => setTimeout(r, 30));
    for (let i = 0; i < 100 && (await sched.list('catbox')).some(x => x.running || x.queued); i++) await new Promise(r => setTimeout(r, 30));

    const lines = (await readFile(orderLog, 'utf8')).trim().split('\n');
    assert.deepEqual(lines, ['start:first', 'end:first', 'start:mid', 'end:mid', 'start:late', 'end:late'], '严格按 order 逐个串行完成');
  } finally {
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('列在哪一栏：夜里每天一次的算每晚，每小时或更密的算每小时，别的都算其他', () => {
  const by = k => ['nightly', ' Nightly', '30 4 * * *', '0 23 * * *', '0 6 * * *', '7 * * * *', '*/10 * * * *', '0 9 * * *', '15 */6 * * *', '0 5 1 * *', '0 4 * * 1', '2027-01-02 04:00', ''].filter(w => kindOf(w) === k);
  assert.deepEqual([by('nightly'), by('hourly')], [['nightly', ' Nightly', '30 4 * * *', '0 23 * * *', '0 6 * * *'], ['7 * * * *', '*/10 * * * *']]);
  assert.equal(by('other').length, 6);
});

test('只读 GET /api/schedules 读取（含顺手收已结束任务）不触发 onChange 事件', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-sched-ro-'));
  const home = path.join(top, 'home'), dirA = path.join(top, 'a');
  await mkdir(path.join(dirA, '.catbox'), { recursive: true });
  await mkdir(home, { recursive: true });
  const doneDir = path.join(home, 'schedules', 'a_t1');
  await mkdir(doneDir, { recursive: true });
  await writeFile(path.join(doneDir, 'r1.log'), 'ok\n');
  await writeFile(path.join(doneDir, 'r1.code'), '0');
  await writeFile(path.join(home, 'schedules.json'), JSON.stringify({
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
    assert.equal(items[0].running, false, '顺手收进了已结束任务的记录');
    assert.equal(changes, 0, '只读 list() 不得触发 onChange 事件');
  } finally {
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
