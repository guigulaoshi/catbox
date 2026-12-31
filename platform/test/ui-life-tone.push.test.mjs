// 生活模板「任务」页：服务在别的端口，外壳只能发 { catbox: 'tone' } 消息；系统深色、皮肤浅色时要变浅
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { openBrowser } from './_browser.mjs';

const tpl = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../templates/life/tasks');

test('生活「任务」页收外壳发来的皮肤深浅', async t => {
  if (!existsSync(tpl)) return t.skip('没有这个模板（只导出平台时）');
  const browser = await openBrowser();
  if (!browser) return t.skip('没装 Playwright');
  const dir = await mkdtemp(path.join(tmpdir(), 'lifetone-'));
  const { createSecretaryServer } = await import(pathToFileURL(path.join(tpl, 'server.mjs')).href);
  const server = createSecretaryServer({ projectDir: dir, catboxUrl: 'http://127.0.0.1:9' });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const ctx = await browser.newContext({ viewport: { width: 390, height: 800 }, colorScheme: 'dark' });
  try {
    await ctx.route(u => !u.href.startsWith(base), r => r.abort());
    const page = await ctx.newPage();
    await page.goto(`${base}/?dir=${encodeURIComponent(dir)}`);
    await page.waitForFunction(() => typeof window.catboxTone === 'function');
    await page.evaluate(() => window.postMessage({ catbox: 'tone', tone: 'light' }, '*'));
    await page.waitForFunction(() => document.documentElement.dataset.mode === 'light', null, { timeout: 3000 }).catch(() => {});
    assert.equal(await page.evaluate(() => document.documentElement.dataset.mode), 'light');
  } finally {
    await ctx.close();
    await browser.close();
    server.closeAllConnections?.();
    await new Promise(r => server.close(r));
    await rm(dir, { recursive: true, force: true });
  }
});
