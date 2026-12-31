// 学习计划模板的「学校进度」：没有测验时写「暂无测验安排」、不挂跳转提示；概念题入口只在有题时出现，名字按数据里的题目类别写，不写死某一次测验
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { openBrowser } from './_browser.mjs';

const tpl = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../templates/kidstudy');

async function schoolTab(browser, dir) {
  const { createKidStudyServer } = await import(pathToFileURL(path.join(tpl, 'server.mjs')).href);
  const app = createKidStudyServer({ dataDir: dir, port: 0, host: '127.0.0.1' });
  const { port } = await app.start();
  const ctx = await browser.newContext({ viewport: { width: 390, height: 800 } });
  // 出错也要收掉服务和页面，不然测试进程一直不退、整档卡住
  try {
  await ctx.route(u => !u.href.startsWith(`http://127.0.0.1:${port}`), r => r.abort());
  const page = await ctx.newPage();
  // 不带语言时页面跟着浏览器语言走（无头浏览器是英文），这里断言的是中文界面
  await page.goto(`http://127.0.0.1:${port}/?lang=zh`);
  await page.locator('.nav-btn[data-tab=school]').click();
  await page.locator('.section-title', { hasText: '学校测验排期' }).waitFor();
  const r = await page.evaluate(() => {
    const quiz = [...document.querySelectorAll('.section-title')].find(h => h.textContent.includes('学校测验排期'));
    return { hint: quiz.querySelector('span')?.textContent || '', card: quiz.parentElement.innerText, concept: document.querySelector('[data-open=math-concept]')?.parentElement.innerText || '' };
  });
  return r;
  } finally { await ctx.close().catch(() => {}); await app.stop(); }
}

test('学校进度：空数据不显示写死的概念题，有题时按类别写', async t => {
  if (!existsSync(tpl)) return t.skip('没有这个模板（只导出平台时）');
  const browser = await openBrowser();
  if (!browser) return t.skip('没装 Playwright');
  const root = await mkdtemp(path.join(tmpdir(), 'kidschool-'));
  try {
    const empty = await schoolTab(browser, path.join(root, 'a'));
    assert.equal(empty.hint, '', '没有测验就不挂「点日期跳转日历」');
    assert.match(empty.card, /暂无测验安排/);
    assert.equal(empty.concept, '', '没有概念题就不显示入口');

    const dir = path.join(root, 'b'), tab = path.join(dir, '.catbox/tabs/plan');
    await mkdir(tab, { recursive: true });
    await writeFile(path.join(tab, 'progress.json'), JSON.stringify({ mathConcepts: [{ id: 'q1', topic: '图形', prompt: '几条边？', answer: '3' }, { id: 'q2', topic: '钱币', prompt: '一共多少？', answer: '5' }] }));
    const some = await schoolTab(browser, dir);
    assert.match(some.concept, /图形 \/ 钱币/);
    assert.doesNotMatch(some.concept, /1 月|3D|美元/);
  } finally {
    await browser.close();
    await rm(root, { recursive: true, force: true });
  }
});
