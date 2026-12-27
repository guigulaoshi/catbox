// 开着的对话在别处归档了：说清去哪了；打到一半的字摆在框里，从归档恢复后回到这段的草稿
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { realpath } from 'node:fs/promises';
import { openBrowser } from './_browser.mjs';
import { shellBox } from './_shell.mjs';

const browser = await openBrowser();
test.after(() => browser?.close());

test('开着的对话在别处归档：弹出说明、草稿能找回；自己归档的不弹', { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const s = await shellBox([{ id: 'catbox', name: '猫窝' }, { id: 'notes', name: '笔记' }, { id: 'other', name: '别的' }]);
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } }), page = await ctx.newPage();
  const post = (p, body) => fetch(s.base + p, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' }, body: JSON.stringify(body) }).then(async r => { assert.equal(r.status, 200, `${p} ${await r.clone().text()}`); return r.json(); });
  try {
    await page.goto(`${s.base}/?lang=zh`);
    await page.click('.node[data-id="notes"] .name');
    await page.waitForSelector('#talks iframe[data-ready]:not([data-off])', { state: 'attached' });
    await page.evaluate(() => { localStorage.setItem('catbox-draft:notes', JSON.stringify({ text: '打到一半' })); });
    await post('/api/tree/remove', { id: 'notes' });
    await page.waitForSelector('#notice[open]');
    assert.match(await page.textContent('#notice-msg'), /「笔记」已在别处归档或删除。\n归档的能从左栏底下的「归档」恢复。/);
    assert.equal(await page.inputValue('#notice-quote'), '打到一半');
    assert.equal(await page.evaluate(() => localStorage.getItem('catbox-draft:notes')), null);
    await page.click('#notice-yes');
    const { items } = await fetch(`${s.base}/api/trash`).then(r => r.json());
    await post('/api/trash/restore', { tid: items[0].tid });
    await page.waitForFunction(() => (localStorage.getItem('catbox-draft:notes') || '').includes('打到一半'));
    // 这一页自己归档的不弹「在别处」
    await page.click('.node[data-id="other"] .name', { button: 'right' });
    await page.evaluate(() => localStorage.setItem('catbox-draft:other', JSON.stringify({ text: '自己归档前打的' })));
    await page.click('#drop');
    await page.click('#notice-yes');
    await page.waitForSelector('.node[data-id="other"]', { state: 'detached' });
    assert.equal(await page.isHidden('#notice'), true);
    // 清单里还没带编号的那段，自己归档再恢复，草稿一样回得来
    const gone = (await fetch(`${s.base}/api/trash`).then(r => r.json())).items.find(x => x.id === 'other');
    await post('/api/trash/restore', { tid: gone.tid });
    await page.waitForFunction(() => (localStorage.getItem('catbox-draft:other') || '').includes('自己归档前打的'));
    // 新建的对话一开始就带编号
    const { id } = await post('/api/tree/add', { name: 'fresh' });
    const made = (await fetch(`${s.base}/api/tree`).then(r => r.json())).nodes.find(n => n.id === id);
    assert.ok(made.uid);
    assert.ok(made.dir.startsWith(s.top) || made.dir.startsWith(await realpath(s.top)), `测试建的对话要落在临时目录：${made.dir}`);
  } finally { await ctx.close(); await s.close(); }
});
