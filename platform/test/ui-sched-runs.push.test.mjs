// 「任务」页的执行情况气泡：点周期栏的抬头看最近几轮各条用了多久，点一条的名字看它自己最近几次；中英文、窄屏都不出屏幕；一次性提醒没有
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { openBrowser } from './_browser.mjs';
import { shellBox } from './_shell.mjs';

const browser = await openBrowser();
test.after(() => browser?.close());

test('执行情况气泡：抬头看一栏的最近几轮，名字看一条的最近几次；没成的写原因；点别处收起', { skip: browser ? false : '这台机器没装 Playwright' }, async () => {
  const s = await shellBox([{ id: 'a', name: '生活' }, { id: 'b', name: '自媒体' }]);
  const put = async (id, tasks) => { await mkdir(path.join(s.top, id, '.catbox'), { recursive: true }); await writeFile(path.join(s.top, id, '.catbox', 'schedules.json'), JSON.stringify(tasks)); };
  await put('a', [{ id: 'x', name: '理一理文件', when: 'nightly', command: 'true' }, { id: 'once', name: '提醒', when: '2099-01-02 09:00', command: 'true' }, { id: 'new', name: '还没跑的', when: '0 5 1 * *', command: 'true' }]);
  await put('b', [{ id: 'y', name: '读各处数据', when: 'nightly', command: 'true' }]);
  const day = new Date(); day.setHours(3, 0, 0, 0);
  const at = (d, m) => +day - d * 86400e3 + m * 60e3, run = (t, sec, ok = true, summary = '做完了') => ({ at: t, end: t + sec * 1000, ok, summary });
  const runs = { 'a/x': [run(at(1, 6), 45), run(at(2, 6), 30, false, '出错了：磁盘满了')], 'b/y': [run(at(1, 0), 200), run(at(2, 0), 3900)], 'a/new': [], 'a/once': [] };
  const page = await browser.newPage({ viewport: { width: 760, height: 900 } });
  try {
    await page.route(u => u.pathname === '/api/schedules/runs', r => r.fulfill({ json: { runs } }));
    const pop = () => page.evaluate(() => { const p = document.querySelector('.schedpop:popover-open'), b = p?.getBoundingClientRect(); return p && { text: p.innerText.replace(/\s+/g, ' ').trim(), fits: b.left >= 0 && b.top >= 0 && b.right <= innerWidth && b.bottom <= innerHeight, over: [...p.querySelectorAll('.schedtook, h4, .schedpop-h')].filter(x => x.scrollWidth > x.clientWidth + 1).map(x => x.textContent), widths: [...p.querySelectorAll('.schedbar > i')].map(x => x.style.width) }; });
    for (const lang of ['zh', 'en']) for (const width of [760, 360]) {
      await page.setViewportSize({ width, height: 900 }); await page.goto(`${s.base}/raw/catbox/tabs/dev/index.html?id=catbox&view=run&lang=${lang}`); await page.waitForSelector('.schedcol .sched');
      assert.equal(await page.locator('[data-kind="once"] .schedface').count(), 0, '一次性提醒没有执行情况');
      await page.click('[data-kind="nightly"] .schedface'); await page.waitForSelector('.schedpop:popover-open .schedrun');
      let p = await pop();
      assert.equal(p.fits, true, `${lang} ${width} 出屏幕了`); assert.deepEqual(p.over, [], `${lang} ${width} 装不下`);
      assert.match(p.text, lang === 'zh' ? /昨天 03:00 共 4 分 5 秒 读各处数据 3 分 20 秒 理一理文件 45 秒/ : /yesterday 03:00 4 min 5 s in total 读各处数据 3 min 20 s 理一理文件 45 s/i);
      assert.match(p.text, lang === 'zh' ? /1 件没成 共 1 小时 5 分 读各处数据 1 小时 5 分 理一理文件 30 秒 出错了：磁盘满了/ : /1 failed 1 h 5 min in total 读各处数据 1 h 5 min 理一理文件 30 s/);
      if (lang === 'en') assert.equal(p.text.replace(/读各处数据|理一理文件|磁盘满了/g, '').match(/[一-鿿]/), null, p.text);
      if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}-col-${lang}-${width}.png` });
      await page.mouse.click(2, 890); await page.waitForFunction(() => !document.querySelector('.schedpop:popover-open'));
      await page.click('.sched .what b:text-is("理一理文件")'); await page.waitForSelector('.schedpop:popover-open .schedrun');
      p = await pop();
      assert.equal(p.fits, true); assert.match(p.text, lang === 'zh' ? /最近 2 次，成了 1 次 平均用 38 秒/ : /Last 2 runs, 1 succeeded 38 s on average/); assert.deepEqual(p.widths.map(x => Math.round(parseFloat(x))), [100, 67]);
      if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}-one-${lang}-${width}.png` });
      await page.keyboard.press('Escape'); await page.waitForFunction(() => !document.querySelector('.schedpop:popover-open'));
    }
    await page.click('[data-kind="monthly"] .schedface'); await page.waitForFunction(() => /yet/.test(document.querySelector('.schedpop:popover-open')?.textContent || ''));
  } finally { await page.close(); await s.close(); }
});

test('执行情况：一轮的合计等于列出来的几条相加（各条取整到秒）', { skip: browser ? false : '这台机器没装 Playwright' }, async () => {
  const s = await shellBox([{ id: 'a', name: '甲' }]), page = await browser.newPage({ viewport: { width: 760, height: 900 } });
  await mkdir(path.join(s.top, 'a', '.catbox'), { recursive: true });
  await writeFile(path.join(s.top, 'a', '.catbox', 'schedules.json'), JSON.stringify([{ id: 'x', name: '示例', when: 'nightly', command: 'true' }]));
  const at = new Date().setHours(3, 0, 0, 0), runs = { 'a/x': [{ at: at + 5000, end: at + 6400, ok: true }, { at, end: at + 1300, ok: true }] };
  try {
    await page.route(u => u.pathname === '/api/schedules/runs', r => r.fulfill({ json: { runs } }));
    await page.goto(`${s.base}/raw/catbox/tabs/dev/index.html?id=catbox&view=run&lang=zh`);
    await page.click('[data-kind="nightly"] .schedface'); await page.waitForSelector('.schedpop:popover-open .schedrun');
    assert.match((await page.innerText('.schedpop')).replace(/\s+/g, ' '), /共 2 秒 示例 1 秒 示例 1 秒/);
  } finally { await page.close(); await s.close(); }
});
