// 选了深色（或浅色）皮肤、系统却是另一种时（网页、手机里打开）：等服务页、「需要工具」页、「页面还没生成」页的字色跟皮肤走，不跟系统走
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCatbox } from '../server.mjs';
import { openBrowser } from './_browser.mjs';

const platRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const PAGES = [
  '/raw/catbox/tabs/wait/index.html?id=catbox&url=http://127.0.0.1:1/',
  '/raw/catbox/tabs/need/index.html?id=catbox&url=x',
  '/raw/catbox/tabs/还没有/index.html',
  '/raw/catbox/tabs/file/index.html?path=AGENTS.md',
];
const INK = { dark: 'rgb(236, 238, 243)', light: 'rgb(20, 21, 26)' };
const PAPER = { dark: 'rgb(22, 23, 28)', light: 'rgb(255, 255, 255)' };
const BAD = { dark: 'rgb(248, 113, 113)', light: 'rgb(198, 40, 40)' };

test('皮肤和系统深浅相反时，平台说明页的字色、不透明底色与错误色都跟皮肤', async t => {
  const browser = await openBrowser();
  if (!browser) return t.skip('没装 Playwright');
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-theme-')), home = path.join(top, 'home');
  await mkdir(home, { recursive: true });
  const box = createCatbox({ home, selfDir: platRoot, agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${box.server.address().port}`;
  try {
    for (const [skin, system] of [['dark', 'light'], ['light', 'dark']]) {
      await writeFile(path.join(home, 'theme.json'), JSON.stringify({ mode: skin, lang: 'zh' }));
      const ctx = await browser.newContext({ colorScheme: system });
      // 只看样式：页面自己的脚本（查工具、等服务好了就跳走、拉文件内容）不跑
      await ctx.route(/\/(need|wait|file)\.js(\?|$)/, r => r.fulfill({ contentType: 'text/javascript', body: '' }));   // 给空的，不掐断：掐断会被兜底当成没取到，自己重载
      const page = await ctx.newPage();
      for (const p of PAGES) {
        await page.goto(base + p);
        await page.waitForFunction(() => [...document.styleSheets].some(s => (s.href || '').endsWith('/theme.css')));
        const { ink, bg, bad, whyColor } = await page.evaluate(() => {
          const cs = getComputedStyle(document.body);
          const probe = document.createElement('span');
          probe.style.color = 'var(--bad)';
          document.body.appendChild(probe);
          const badColor = getComputedStyle(probe).color;
          probe.remove();
          const why = document.getElementById('why');
          return { ink: cs.color, bg: cs.backgroundColor, bad: badColor, whyColor: why ? getComputedStyle(why).color : null };
        });
        assert.equal(ink, INK[skin], `${skin} 皮肤、系统 ${system}：${p} 字色该跟皮肤`);
        assert.notEqual(bg, 'rgba(0, 0, 0, 0)', `${skin} 皮肤、系统 ${system}：${p} 背景不能透明`);
        assert.equal(bg, PAPER[skin], `${skin} 皮肤、系统 ${system}：${p} 底色该跟皮肤`);
        if (p.includes('/tabs/wait/') || p.includes('/tabs/need/')) {
          assert.equal(bad, BAD[skin], `${skin} 皮肤、系统 ${system}：${p} --bad 该跟皮肤`);
          if (whyColor) assert.equal(whyColor, BAD[skin], `${skin} 皮肤、系统 ${system}：${p} #why 该用皮肤 --bad`);
        }
      }
      await ctx.close();
    }
  } finally {
    await browser.close();
    await new Promise(r => box.server.close(r));
    await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});
