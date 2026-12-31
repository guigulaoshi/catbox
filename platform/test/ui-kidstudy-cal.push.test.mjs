// 学习计划模板的日历：手机窄屏上每格的「上学 / 休」标签不拆成竖排的单字，也不压着日期数字
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { openBrowser } from './_browser.mjs';

const tpl = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../templates/kidstudy');

test('学习计划日历：320 宽下标签一行写完、不压日期', async t => {
  if (!existsSync(tpl)) return t.skip('没有这个模板（只导出平台时）');
  const browser = await openBrowser();
  if (!browser) return t.skip('没装 Playwright');
  const dir = await mkdtemp(path.join(tmpdir(), 'kidcal-'));
  const { createKidStudyServer } = await import(pathToFileURL(path.join(tpl, 'server.mjs')).href);
  const app = createKidStudyServer({ dataDir: dir, port: 0, host: '127.0.0.1' });
  const { port } = await app.start();
  try {
    for (const width of [320, 375]) {
      const ctx = await browser.newContext({ viewport: { width, height: 760 }, hasTouch: true, isMobile: true });
      await ctx.route(u => !u.href.startsWith(`http://127.0.0.1:${port}`), r => r.abort());
      const page = await ctx.newPage();
      await page.goto(`http://127.0.0.1:${port}/`);
      await page.locator('.cal-cell .cal-school-tag').first().waitFor();
      const bad = await page.$$eval('.cal-cell', cells => cells.map(c => {
        const tag = c.querySelector('.cal-school-tag'), num = c.querySelector('.cal-day-num');
        const tr = tag.getBoundingClientRect(), nr = num.getBoundingClientRect();
        const lineH = parseFloat(getComputedStyle(tag).fontSize) * 1.6;
        const overlap = tr.left < nr.right && nr.left < tr.right && tr.top < nr.bottom && nr.top < tr.bottom;
        return (tr.height > lineH || overlap) ? `${num.textContent}${tag.textContent} 高 ${Math.round(tr.height)}${overlap ? ' 压着日期' : ''}` : '';
      }).filter(Boolean));
      assert.deepEqual(bad, [], `${width} 宽日历标签挤坏了`);
      await ctx.close();
    }
  } finally {
    await app.stop();
    await browser.close();
    await rm(dir, { recursive: true, force: true });
  }
});
