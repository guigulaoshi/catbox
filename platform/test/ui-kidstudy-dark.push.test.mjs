// 学习计划模板深色模式：选中那天的格子底色反过来后，格子里的标签字和打了勾的对勾都要看得清（对比度够）
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { openBrowser } from './_browser.mjs';

const tpl = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../templates/kidstudy');

// 字和它底下第一层不透明底色（半透明的按 alpha 叠上去）的对比度
const CONTRAST = el => {
  const rgba = c => { const m = c.match(/[\d.]+/g).map(Number); return [m[0], m[1], m[2], m[3] ?? 1]; };
  const layers = [];
  for (let e = el; e; e = e.parentElement) { const c = rgba(getComputedStyle(e).backgroundColor); if (c[3] > 0) layers.push(c); if (c[3] >= 1) break; }
  let bg = [255, 255, 255];
  for (const [r, g, b, a] of layers.reverse()) bg = [r * a + bg[0] * (1 - a), g * a + bg[1] * (1 - a), b * a + bg[2] * (1 - a)];
  const lum = ([r, g, b]) => [r, g, b].map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }).reduce((s, v, i) => s + v * [0.2126, 0.7152, 0.0722][i], 0);
  const a = lum(rgba(getComputedStyle(el).color)), b = lum(bg);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
};

test('学习计划深色模式：选中格子里的标签、打勾的对勾看得清', async t => {
  if (!existsSync(tpl)) return t.skip('没有这个模板（只导出平台时）');
  const browser = await openBrowser();
  if (!browser) return t.skip('没装 Playwright');
  const dir = await mkdtemp(path.join(tmpdir(), 'kiddark-'));
  const { createKidStudyServer } = await import(pathToFileURL(path.join(tpl, 'server.mjs')).href);
  const app = createKidStudyServer({ dataDir: dir, port: 0, host: '127.0.0.1' });
  const { port } = await app.start();
  try {
    for (const scheme of ['dark', 'light']) {
      const ctx = await browser.newContext({ viewport: { width: 390, height: 800 }, colorScheme: scheme });
      await ctx.route(u => !u.href.startsWith(`http://127.0.0.1:${port}`), r => r.abort());
      const page = await ctx.newPage();
      await page.goto(`http://127.0.0.1:${port}/`);
      if (scheme === 'dark') {
        await page.locator('input[name=title]').fill('口算一页');
        await page.locator('.add-task-form button[type=submit]').click();
      }
      await page.locator('.cal-cell.is-selected .cal-chip').first().waitFor();
      const chips = await page.$$eval('.cal-cell.is-selected .cal-chip', (els, fn) => els.map(e => [e.textContent, new Function(`return (${fn})`)()(e)]), CONTRAST.toString());
      for (const [txt, r] of chips) assert.ok(r >= 3, `${scheme}：选中格子里「${txt}」对比度只有 ${r.toFixed(2)}`);
      await page.locator('[data-toggle]').first().click();
      await page.locator('.task-card.is-done .task-check').first().waitFor();
      const check = await page.locator('.task-card.is-done .task-check').first().evaluate((e, fn) => new Function(`return (${fn})`)()(e), CONTRAST.toString());
      assert.ok(check >= 3, `${scheme}：打了勾的对勾对比度只有 ${check.toFixed(2)}`);
      await page.locator('[data-toggle]').first().click();
      await page.locator('.task-card.is-done').waitFor({ state: 'detached' });
      await ctx.close();
    }
    // 服务在别的端口，外壳只能 postMessage：系统深色、皮肤浅色时要变浅
    const ctx = await browser.newContext({ viewport: { width: 390, height: 800 }, colorScheme: 'dark' });
    await ctx.route(u => !u.href.startsWith(`http://127.0.0.1:${port}`), r => r.abort());
    const page = await ctx.newPage();
    await page.goto(`http://127.0.0.1:${port}/`);
    await page.locator('.cal-cell').first().waitFor();
    await page.evaluate(() => window.postMessage({ catbox: 'tone', tone: 'light' }, '*'));
    await page.waitForFunction(() => document.documentElement.dataset.mode === 'light', null, { timeout: 3000 }).catch(() => {});
    assert.equal(await page.evaluate(() => document.documentElement.dataset.mode), 'light', '外壳发的浅色皮肤要收到');
    await ctx.close();
  } finally {
    await app.stop();
    await browser.close();
    await rm(dir, { recursive: true, force: true });
  }
});
