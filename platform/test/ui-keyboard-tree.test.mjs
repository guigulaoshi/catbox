// 只用键盘：左栏重画焦点不丢；菜单键 / Shift+F10 开菜单、方向键挑、Esc 回到这一行；弹窗关掉焦点回原处
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openBrowser } from './_browser.mjs';
import { shellBox } from './_shell.mjs';

const browser = await openBrowser();
test.after(() => browser?.close());

test('左栏只用键盘：菜单进得去出得来，焦点不掉到页面外', { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const s = await shellBox([{ id: 'catbox', name: '猫窝' }, { id: 'notes', name: '笔记' }, { id: 'other', name: '别的' }]);
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } }), page = await ctx.newPage();
  const at = () => page.evaluate(() => { const a = document.activeElement; return `${a.closest('.node')?.dataset.id || ''}|${a.id || a.className || a.tagName}`; });
  const atIs = want => page.waitForFunction(w => { const a = document.activeElement; return `${a.closest('.node')?.dataset.id || ''}|${a.id || a.className || a.tagName}` === w; }, want, { timeout: 15000 }).catch(async () => assert.equal(await at(), want));
  try {
    await page.goto(`${s.base}/?lang=zh`);
    await page.focus('.node[data-id="notes"] .name');
    // 别处改了名、树重画了：焦点还在这一行
    await fetch(`${s.base}/api/tree/rename`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' }, body: JSON.stringify({ id: 'other', name: '别的2' }) });
    await page.waitForFunction(() => document.querySelector('.node[data-id="other"] .label')?.textContent === '别的2');
    await atIs('notes|name');
    for (const key of ['Shift+F10', 'ContextMenu']) {
      await page.keyboard.press(key);
      await atIs('|new');
      await page.keyboard.press('ArrowDown');
      await atIs('|pin');
      await page.keyboard.press('ArrowUp');
      await page.keyboard.press('ArrowUp');
      await atIs('|drop');
      await page.keyboard.press('Escape');
      assert.equal(await page.isHidden('#menu'), true);
      await atIs('notes|name');
    }
    // 改名框 Esc 关掉回到这一行
    await page.keyboard.press('Shift+F10');
    await page.focus('#rename');
    await page.keyboard.press('Enter');
    await page.waitForSelector('#rename-dlg[open]');
    await page.keyboard.press('Escape');
    await atIs('notes|name');
    // 置顶不弹框，办完也回到这一行
    await page.keyboard.press('Shift+F10');
    await page.focus('#pin');
    await page.keyboard.press('Enter');
    await page.waitForSelector('.node[data-id="notes"] .pin', { state: 'attached' });
    await atIs('notes|name');
    // 归档：这一行没了，焦点落到接着打开的那段上，不掉到页面外
    await page.keyboard.press('Shift+F10');
    await page.focus('#drop');
    await page.keyboard.press('Enter');
    await page.waitForSelector('#notice[open]');
    await page.keyboard.press('Enter');
    await page.waitForSelector('.node[data-id="notes"]', { state: 'detached' });
    await page.waitForFunction(() => document.activeElement && document.activeElement !== document.body);
    // 最上面那个钮（不在树里）开的菜单，Tab 关掉也回到它
    await page.focus('#home');
    await page.keyboard.press('Shift+F10');
    await page.waitForFunction(() => document.getElementById('menu').contains(document.activeElement));
    await page.keyboard.press('Tab');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'home');
    // 归档页里只用键盘恢复：列表重画后焦点还在弹窗里，不掉没
    await page.focus('#recycle');
    await page.keyboard.press('Enter');
    const trash = page.frameLocator('#popup-frame');
    await trash.locator('button.main').focus();
    await page.keyboard.press('Enter');
    await page.waitForSelector('.node[data-id="notes"]', { state: 'attached' });
    await page.waitForFunction(() => { const d = document.getElementById('popup-frame').contentDocument; return !d.querySelector('.item') && d.activeElement?.id === 'askfirst'; });
  } finally { await ctx.close(); await s.close(); }
});
