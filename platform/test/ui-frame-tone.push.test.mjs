// 皮肤和系统深浅相反时（网页、手机里打开）：右栏同源页面拿到的 data-mode 跟皮肤走；浅色皮肤也要明说 light，不然页面落回系统的深色
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCatbox } from '../server.mjs';
import { openBrowser } from './_browser.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const browser = await openBrowser();
test.after(() => browser?.close());

// 跟模板页一样的写法：系统深色时变深，除非外壳说了 light
const PAGE = `<!doctype html><style>:root{--bg:#ffffff}@media (prefers-color-scheme: dark){:root:not([data-mode=light]){--bg:#000000}}:root[data-mode=dark]{--bg:#000000}body{background:var(--bg)}</style><body>页面</body>`;

test('右栏页面的深浅跟皮肤，不跟系统', { skip: browser ? false : '这台机器没装 Playwright' }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-ftone-'));
  const home = path.join(top, 'home'), proj = path.join(top, 'proj');
  await mkdir(path.join(proj, '.catbox'), { recursive: true });
  await writeFile(path.join(proj, '.catbox', 'chat.json'), JSON.stringify({ id: 'proj', name: '页面测试', tabs: [{ id: 'pg', name: '看板', file: 'page.html' }] }));
  await writeFile(path.join(proj, 'page.html'), PAGE);
  await mkdir(home, { recursive: true });
  await writeFile(path.join(home, 'roots.json'), JSON.stringify([{ id: 'proj', dir: proj }]));
  const box = createCatbox({ home, selfDir: plat, catboxDir: path.join(top, 'nest'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const pages = [];
  try {
    for (const [skin, system, bg] of [['light', 'dark', 'rgb(255, 255, 255)'], ['dark', 'light', 'rgb(0, 0, 0)']]) {
      await writeFile(path.join(home, 'theme.json'), JSON.stringify({ mode: skin, lang: 'zh' }));
      const page = await browser.newPage({ viewport: { width: 1280, height: 700 }, colorScheme: system });
      pages.push(page);
      await page.goto(`http://127.0.0.1:${box.server.address().port}/`);
      await page.waitForSelector('.node[data-id="proj"]');
      await page.evaluate(() => window.catboxGo('proj'));
      await page.waitForFunction(() => [...document.querySelectorAll('iframe')].some(f => /page\.html/.test(f.src) && f.contentDocument?.body?.textContent));
      const frame = page.frames().find(f => /page\.html/.test(f.url()));
      await frame.waitForFunction(b => getComputedStyle(document.body).backgroundColor === b, bg, { timeout: 5000 }).catch(() => {});
      const got = await frame.evaluate(() => ({ mode: document.documentElement.dataset.mode, bg: getComputedStyle(document.body).backgroundColor }));
      assert.deepEqual(got, { mode: skin, bg }, `${skin} 皮肤、系统 ${system}`);
      await page.close();
    }
  } finally {
    for (const p of pages) await p.close().catch(() => {});
    box.server.closeAllConnections?.();
    await new Promise(r => box.server.close(r));
    await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});
