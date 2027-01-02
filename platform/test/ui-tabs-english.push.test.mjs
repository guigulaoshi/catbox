// 手机英文：页签换成英文比中文宽，选中的那个照样整个露出来
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openBrowser } from './_browser.mjs';
import { shellBox } from './_shell.mjs';

const browser = await openBrowser();
test.after(() => browser?.close());

test('英文手机上点「系统」最右边的页签：不被屏幕边截掉', { timeout: 60000, skip: browser ? false : '这台机器没装 Playwright' }, async () => {
  const s = await shellBox([]), ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale: 'en-US' });
  try {
    await ctx.addInitScript(() => localStorage.setItem('catbox.lang', 'en'));
    const page = await ctx.newPage();
    await page.goto(`${s.base}/?lang=en`);
    await page.locator('button[data-pane=right]').tap();
    const last = page.locator('.setnav button').last();
    await page.waitForFunction(() => /^[\x20-\x7e]+$/.test([...document.querySelectorAll('.setnav button')].at(-1)?.textContent || ''));
    // 前提：英文下真的放不下，不然这条测不出东西
    assert.ok(await page.evaluate(() => { const n = document.querySelector('.setnav'); return n.scrollWidth > n.clientWidth; }), '英文页签比屏幕宽');
    await last.evaluate(b => b.click());
    await page.waitForFunction(() => { const b = [...document.querySelectorAll('.setnav button')].at(-1); return b.getAttribute('aria-current') === 'page' && /^[\x20-\x7e]+$/.test(b.textContent) && b.getBoundingClientRect().right <= innerWidth; }, null, { timeout: 15000 });
  } finally { await ctx.close(); await s.close(); }
});
