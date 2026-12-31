// 「任务」页的定时：一次性提醒在最上面占整行，每晚/每小时/每月并排（有才显示，窄了上下排），其他时间在最下面占整行；哪段对话的是标题前的小标签；中英文都不撑破
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { openBrowser } from './_browser.mjs';
import { shellBox } from './_shell.mjs';

const browser = await openBrowser();
test.after(() => browser?.close());

test('定时分栏：一次性提醒置顶，周期栏按频次排序（每小时 > 每日三次 > 每晚 > 每月），其他在下面，不叠「定时」总抬头', { skip: browser ? false : '这台机器没装 Playwright' }, async () => {
  const s = await shellBox([{ id: 'a', name: '生活' }, { id: 'b', name: '自媒体' }]);
  const put = async (id, tasks) => { await mkdir(path.join(s.top, id, '.catbox'), { recursive: true }); await writeFile(path.join(s.top, id, '.catbox', 'schedules.json'), JSON.stringify(tasks.map(([name, when], i) => ({ id: `t${i}`, name, when, prompt: '看看' })))); };
  await put('a', [['每小时巡检', '22 * * * *'], ['查邮箱', 'thrice-daily'], ['每天提醒', '0 9 * * *'], ['每月恢复演练', '0 5 1 * *'], ['查票和天气', '0 5 * * *'], ['每周复盘', '0 9 * * 1'], ['提醒报名', '2099-01-02 09:00']]);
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
        ['nightly', lang === 'zh' ? '每晚' : 'Nightly', '3', ['每天提醒', '查票和天气', '抓各平台数据']],
        ['monthly', lang === 'zh' ? '每月' : 'Monthly', '1', ['每月恢复演练']],
        ['other', lang === 'zh' ? '其他时间' : 'Other times', '1', ['每周复盘']],
      ]);
      const [once, hour, thrice, night, month, other] = cols;
      assert.ok(once.y < hour.y, '一次性提醒在最上面');
      // 四个周期栏：宽时两两并排；窄屏一栏一行
      if (width === 760) assert.deepEqual([hour.y === thrice.y, thrice.x > hour.x, night.y === month.y, night.y > hour.y, once.w > hour.w * 1.8, other.w > hour.w * 1.8, other.y > month.y], Array(7).fill(true));
      else assert.ok([hour, thrice, night, month, other].every((c, k, all) => !k || (c.y > all[k - 1].y && c.x === all[0].x)), '窄屏上下排');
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
    assert.deepEqual(rows.map(x => x[0]).sort(), [...Array(7).fill('生活'), '自媒体']);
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
