// 「任务」页的定时：一次性提醒在最上面占整行，每晚/每小时/每月并排（有才显示，窄了上下排），其他时间在最下面占整行；哪段对话的是标题前的小标签；中英文都不撑破
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { openBrowser } from './_browser.mjs';
import { shellBox } from './_shell.mjs';

const browser = await openBrowser();
test.after(() => browser?.close());

test('定时分栏：一次性提醒置顶，周期栏按频次排序（每小时 > 每日三次 > 每晚 > 每周 > 每月），其他在下面，不叠「定时」总抬头', { skip: browser ? false : '这台机器没装 Playwright' }, async () => {
  const s = await shellBox([{ id: 'a', name: '生活' }, { id: 'b', name: '自媒体' }]);
  const put = async (id, tasks) => { await mkdir(path.join(s.top, id, '.catbox'), { recursive: true }); await writeFile(path.join(s.top, id, '.catbox', 'schedules.json'), JSON.stringify(tasks.map(([name, when], i) => ({ id: `t${i}`, name, when, prompt: '看看' })))); };
  await put('a', [['每小时巡检', '22 * * * *'], ['查邮箱', 'thrice-daily'], ['每天提醒', '0 9 * * *'], ['每月恢复演练', '0 5 1 * *'], ['查票和天气', '0 5 * * *'], ['每周复盘', '0 9 * * 1'], ['工作日提醒', '0 9 * * 1-5'], ['提醒报名', '2099-01-02 09:00']]);
  await put('b', [['抓各平台数据', 'nightly']]);
  const page = await browser.newPage({ viewport: { width: 760, height: 900 } });
  try {
    for (const lang of ['zh', 'en']) for (const width of [760, 390]) {
      await page.setViewportSize({ width, height: 900 }); await page.goto(`${s.base}/raw/catbox/tabs/dev/index.html?id=catbox&view=run&lang=${lang}`); await page.waitForSelector('.schedcol .sched');
      assert.equal(await page.locator('.sched-sec .gname').count(), 0, '不叠「定时」总抬头');
      const cols = await page.$$eval('.schedcol', all => all.map(c => { const r = c.getBoundingClientRect(); return { kind: c.dataset.kind, title: c.querySelector('.schedkind span').textContent, n: c.querySelector('.schedkind small')?.textContent || '', names: [...c.querySelectorAll('.sched .what b')].map(b => b.textContent), x: r.x, y: r.y, w: r.width }; }));
      assert.deepEqual(cols.map(c => [c.kind, c.title, c.n, c.names]), [
        ['once', lang === 'zh' ? '一次性提醒' : 'One-time reminders', '1', ['提醒报名']],
        ['hourly', lang === 'zh' ? '每小时' : 'Hourly', '1', ['每小时巡检']],
        ['thrice', lang === 'zh' ? '每日三次' : 'Three times a day', '1', ['查邮箱']],
        ['nightly', lang === 'zh' ? '每晚' : 'Nightly', '3', ['抓各平台数据', '每天提醒', '查票和天气']],
        ['weekly', lang === 'zh' ? '每周' : 'Weekly', '1', ['每周复盘']],
        ['monthly', lang === 'zh' ? '每月' : 'Monthly', '1', ['每月恢复演练']],
        ['other', lang === 'zh' ? '其他时间' : 'Other times', '1', ['工作日提醒']],
      ]);
      const [once, hour, thrice, night, week, month, other] = cols;
      assert.ok(once.y < hour.y, '一次性提醒在最上面');
      // 五个周期栏：宽时两两并排；窄屏一栏一行
      if (width === 760) assert.deepEqual([hour.y === thrice.y, thrice.x > hour.x, night.y === week.y, night.y > hour.y && month.y > night.y, once.w > hour.w * 1.8, other.w > hour.w * 1.8, other.y > month.y], Array(7).fill(true));
      else assert.ok([hour, thrice, night, week, month, other].every((c, k, all) => !k || (c.y > all[k - 1].y && c.x === all[0].x)), '窄屏上下排');
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `${lang} ${width} 不横着溢出`);
      if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}-${lang}-${width}.png` });
    }
    // 下级对话的从最上层写全；标题长了换行，不截断
    await s.box.tree.add({ parent: 'a', name: '下级' }); const kid = (await s.box.tree.nodes()).find(n => n.name === '下级'), grand = await s.box.tree.add({ parent: kid.id, name: '再下级' }), long = '一个很长很长的任务名'.repeat(4);
    const gdir = (await s.box.tree.find(grand)).dir; await writeFile(path.join(gdir, '.catbox', 'schedules.json'), JSON.stringify([{ id: 'g', name: long, when: 'nightly', prompt: '看看' }]));
    await page.goto(`${s.base}/raw/catbox/tabs/dev/index.html?id=catbox&view=run&lang=zh`); await page.waitForFunction(() => [...document.querySelectorAll('.sched .tag.owner')].some(t => t.textContent === '生活 › 下级 › 再下级'));
    if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}-path.png` });
    assert.deepEqual(await page.$$eval('.sched', all => all.filter(r => /再下级/.test(r.textContent)).map(r => { const t = r.querySelector('.tag.owner'), b = r.querySelector('.what b'); return [t.scrollWidth <= t.clientWidth, b.scrollWidth <= b.clientWidth || getComputedStyle(b).display === 'inline', getComputedStyle(b).whiteSpace]; })), [[true, true, 'normal']]);
    await rm(path.join(gdir, '.catbox', 'schedules.json')); await page.reload(); await page.waitForSelector('.schedcol .sched');
    // 哪段对话的写成标题前的小标签，跟标题在同一行；不另起一行抬头；看某一段自己的时不标
    const rows = await page.$$eval('.schedcol .sched', all => all.map(r => { const t = r.querySelector('.tag.owner'), b = r.querySelector('.what b'), a = t.getBoundingClientRect(), c = b.getBoundingClientRect(); return [t.textContent, b.textContent, a.right <= c.left && a.top < c.bottom && a.bottom > c.top, getComputedStyle(t).whiteSpace]; }));
    assert.deepEqual(rows.map(x => x[0]).sort(), [...Array(8).fill('生活'), '自媒体']);
    assert.ok(rows.every(x => x[2] && x[3] === 'nowrap'), JSON.stringify(rows));
    assert.equal(await page.locator('.schedcol details').count(), 0);
    await page.goto(`${s.base}/raw/catbox/tabs/dev/index.html?id=a&view=run&lang=zh`); await page.waitForSelector('.schedcol .sched');
    assert.equal(await page.locator('.sched .tag.owner').count(), 0);
  } finally { await page.close(); await s.close(); }
});

test('只有一种周期栏、又有一次性提醒时，那一栏铺满整行，不空半边；待办按最后看到的那份显示', { skip: browser ? false : '这台机器没装 Playwright' }, async () => {
  const s = await shellBox([{ id: 'a', name: '生活' }]), dir = path.join(s.top, 'a', '.catbox');
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, 'schedules.json'), JSON.stringify([{ id: 'x', name: '半夜跑', when: 'nightly', command: 'true' }, { id: 'y', name: '提醒', when: '2099-01-02 09:00', command: 'true' }]));
  await writeFile(path.join(dir, 'todos.json'), JSON.stringify({ items: [{ id: 't1', text: '刚加的这条', status: 'todo', at: 1 }] }));
  const page = await browser.newPage({ viewport: { width: 1100, height: 900 } });
  try {
    await page.goto(`${s.base}/raw/catbox/tabs/dev/index.html?id=a&view=run&lang=zh`); await page.waitForSelector('.schedcol .sched');
    const w = await page.$$eval('.schedcol', all => all.map(c => Math.round(c.getBoundingClientRect().width)));
    assert.equal(w.length, 2); assert.equal(w[0], w[1], `每晚那栏铺满：${w}`);
    // 离线冷开：整页那份是早先存的，待办那份是最后看到的
    await page.route(u => u.pathname === '/api/dev', async r => { const res = await r.fetch(), j = await res.json(); await r.fulfill({ response: res, json: { ...j, todos: [] } }); });
    await page.goto(`${s.base}/raw/catbox/tabs/dev/index.html?id=a&view=todo&lang=zh`);
    await page.waitForFunction(() => document.body.innerText.includes('刚加的这条'));
  } finally { await page.unrouteAll({ behavior: 'ignoreErrors' }); await page.close(); await s.close(); }
});

test('排着队跑的能拖着改先后：鼠标拖、键盘上下键都存下来；只有一条的、自己写了钟点的没有把手；没存上写明、退回原样', { skip: browser ? false : '这台机器没装 Playwright' }, async () => {
  const s = await shellBox([{ id: 'a', name: '生活' }, { id: 'b', name: '自媒体' }]), file = id => path.join(s.top, id, '.catbox', 'schedules.json');
  const put = async (id, tasks) => { await mkdir(path.dirname(file(id)), { recursive: true }); await writeFile(file(id), JSON.stringify(tasks.map(([tid, name, when]) => ({ id: tid, name, when, command: 'true' })))); };
  await put('a', [['one', '第一件', 'weekly'], ['two', '第二件', 'weekly'], ['own', '自己的钟点', '0 9 * * 1'], ['solo', '只有一条', 'nightly'], ['r2', '后提醒', '2099-03-01 09:00'], ['r1', '先提醒', '2099-02-01 09:00']]);
  await put('b', [['three', '第三件', 'weekly']]);
  const page = await browser.newPage({ viewport: { width: 760, height: 900 } });
  const names = () => page.$$eval('[data-kind="weekly"] .sched .what b', all => all.map(b => b.textContent));
  const settled = want => page.waitForFunction(w => !document.querySelector('[data-saving], .sched.drag') && [...document.querySelectorAll('[data-kind="weekly"] .sched .what b')].map(b => b.textContent).join() === w, want.join());
  try {
    await page.goto(`${s.base}/raw/catbox/tabs/dev/index.html?id=catbox&view=run&lang=zh`); await page.waitForSelector('.schedgrip');
    assert.deepEqual(await names(), ['第一件', '第二件', '第三件', '自己的钟点']);
    assert.deepEqual([await page.locator('[data-kind="weekly"] .schedgrip').count(), await page.locator('[data-kind="nightly"] .schedgrip').count()], [3, 0]);
    const mid = async i => { const r = await page.locator('[data-kind="weekly"] .schedgrip').nth(i).boundingBox(); return [r.x + r.width / 2, r.y + 20]; };
    const drag = async (from, to, dy) => { const [x, y] = await mid(from), [, ty] = await mid(to); await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x, ty + dy, { steps: 12 }); if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}-drag.png` }); await page.mouse.up(); };
    await drag(2, 0, -12); await settled(['第三件', '第一件', '第二件', '自己的钟点']);
    await page.reload(); await page.waitForSelector('.schedgrip'); assert.deepEqual(await names(), ['第三件', '第一件', '第二件', '自己的钟点'], '刷新后还在');
    await page.locator('[data-kind="weekly"] .schedgrip').nth(1).focus(); await page.keyboard.press('ArrowDown'); await settled(['第三件', '第二件', '第一件', '自己的钟点']);
    assert.match(await page.evaluate(() => document.activeElement.getAttribute('aria-label')), /第一件/, '把手还拿着焦点');
    const once = () => page.$$eval('[data-kind="once"] .sched .what b', all => all.map(b => b.textContent));
    assert.deepEqual(await once(), ['先提醒', '后提醒'], '默认谁先到谁在上面');
    await page.locator('[data-kind="once"] .schedgrip').first().focus(); await page.keyboard.press('ArrowDown');
    await page.waitForFunction(() => !document.querySelector('[data-saving]') && document.querySelector('[data-kind="once"] .sched .what b').textContent === '后提醒');
    await page.reload(); await page.waitForSelector('.schedgrip'); assert.deepEqual(await once(), ['后提醒', '先提醒'], '拖过的刷新后还在');
    await page.route('**/api/schedules/order', r => r.fulfill({ status: 400, json: { error: '列表变了，刷新后再排' } }));
    await drag(0, 2, 20); await page.waitForSelector('.schederr'); await settled(['第三件', '第二件', '第一件', '自己的钟点']);
    assert.equal(await page.textContent('.schederr'), '列表变了，刷新后再排');
  } finally { await page.close(); await s.close(); }
});
