// 「任务」页的定时：每晚、每小时各占一栏并排，窄了上下排，别的在下面占整行；同一段对话在两栏里各收各的；中英文都不撑破
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { openBrowser } from './_browser.mjs';
import { shellBox } from './_shell.mjs';

const browser = await openBrowser();
test.after(() => browser?.close());

test('定时分栏：每晚和每小时单独拿出来，其他的在下面', { skip: browser ? false : '这台机器没装 Playwright' }, async () => {
  const s = await shellBox([{ id: 'a', name: '生活' }, { id: 'b', name: '自媒体' }]);
  const put = async (id, tasks) => { await mkdir(path.join(s.top, id, '.catbox'), { recursive: true }); await writeFile(path.join(s.top, id, '.catbox', 'schedules.json'), JSON.stringify(tasks.map(([name, when], i) => ({ id: `t${i}`, name, when, prompt: '看看' })))); };
  await put('a', [['查邮箱，把没读的记进待办', '22 * * * *'], ['查票和天气', '0 5 * * *'], ['同步手表数据', '15 */6 * * *'], ['提醒报名', '2099-01-02 09:00']]);
  await put('b', [['抓各平台数据', 'nightly']]);
  const page = await browser.newPage({ viewport: { width: 760, height: 900 } });
  try {
    for (const lang of ['zh', 'en']) for (const width of [760, 390]) {
      await page.setViewportSize({ width, height: 900 }); await page.goto(`${s.base}/raw/catbox/tabs/dev/index.html?id=catbox&view=run&lang=${lang}`); await page.waitForSelector('.schedcol .sched');
      const cols = await page.$$eval('.schedcol', all => all.map(c => { const r = c.getBoundingClientRect(); return { kind: c.dataset.kind, title: c.querySelector('.schedkind span').textContent, n: c.querySelector('.schedkind small')?.textContent || '', names: [...c.querySelectorAll('.sched .what b')].map(b => b.textContent), x: r.x, y: r.y, w: r.width }; }));
      assert.deepEqual(cols.map(c => [c.kind, c.title, c.n, c.names]), [['nightly', lang === 'zh' ? '每晚' : 'Nightly', '2', ['查票和天气', '抓各平台数据']], ['hourly', lang === 'zh' ? '每小时' : 'Hourly', '1', ['查邮箱，把没读的记进待办']], ['other', lang === 'zh' ? '其他时间' : 'Other times', '2', ['同步手表数据', '提醒报名']]]);
      const [night, hour, other] = cols;
      if (width === 760) { assert.equal(night.y, hour.y, '并排'); assert.ok(hour.x > night.x && other.w > night.w * 1.8 && other.y > night.y); } else assert.ok(night.x === hour.x && hour.y > night.y && other.y > hour.y, '上下排');
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `${lang} ${width} 不横着溢出`);
      if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}-${lang}-${width}.png` });
    }
    // 「生活」在每晚那栏收起，每小时那栏还开着；重开还记得
    const open = () => page.$$eval('.sgroup', all => all.map(d => `${d.closest('.schedcol').dataset.kind}/${d.querySelector('b').textContent}/${d.open}`));
    await page.locator('.schedcol[data-kind="nightly"] .sgroup summary', { hasText: '生活' }).click(); await page.waitForFunction(() => /nightly/.test(localStorage.getItem('catbox-sched-fold') || '')); await page.reload(); await page.waitForSelector('.schedcol .sgroup');
    assert.deepEqual((await open()).filter(x => /生活/.test(x)), ['nightly/生活/false', 'hourly/生活/true', 'other/生活/true']);
  } finally { await page.close(); await s.close(); }
});
