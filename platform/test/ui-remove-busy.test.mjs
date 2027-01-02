// 归档 / 彻底删除还在忙的对话（含下级在忙、只后台在跑）：确认框里说一声会被打断，「不再提醒」过也照问
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openBrowser } from './_browser.mjs';
import { shellBox } from './_shell.mjs';

const browser = await openBrowser();
test.after(() => browser?.close());

test('忙着的对话归档前确认框说明会打断，中英文、下级在忙都有', { timeout: 60000, skip: browser ? false : '这台机器没装 Playwright' }, async () => {
  const cb = await shellBox([{ id: 'a', name: '甲' }]);
  const kid = (await fetch(`${cb.base}/api/tree/add`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' }, body: JSON.stringify({ parent: 'a', name: '乙' }) }).then(r => r.json())).id;
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage();
  const busy = new Map();   // 对话编号 → 要冒充的状态
  await page.addInitScript(() => localStorage.setItem('catbox.skipArchiveConfirm', 'true'));
  await page.route(/\/api\/tree(\?.*)?$/, async r => {
    const res = await r.fetch(), j = await res.json();
    for (const n of j.nodes) Object.assign(n, busy.get(n.id));
    await r.fulfill({ response: res, json: j });
  });
  const ask = async (lang, state) => {
    busy.clear();
    for (const [id, s] of Object.entries(state)) busy.set(id, s);
    await page.goto(`${cb.base}/?lang=${lang}`);
    await page.click('.node[data-id="a"] button.name', { button: 'right' });
    await page.click('#drop');
    await page.waitForSelector('#notice[open]');
    const text = await page.textContent('#notice-msg');
    await page.click('#notice-no');
    return text;
  };
  try {
    assert.ok(kid.startsWith('a.'), kid);
    assert.match(await ask('zh', { a: { phase: 'run' } }), /归档「甲」[\s\S]*\n它现在还在忙，确认后会被打断。$/);
    assert.match(await ask('zh', { a: { bg: true } }), /它现在还在忙/);
    assert.match(await ask('zh', { [kid]: { phase: 'ask' } }), /它的下级对话还在忙，确认后会被打断。$/);
    assert.match(await ask('zh', { a: { phase: 'run' } }), /\n它的 1 个下级对话一起归档。\n它现在还在忙/, '写明下级一起归档');
    const en = await ask('en', { a: { phase: 'run' } });
    assert.match(en, /\nIts sub-chat will be archived too\.\n/);
    assert.match(en, /Archive “甲”[\s\S]*\nIt’s still working; confirming will interrupt it\.$/);
    assert.match(await ask('en', { [kid]: { bg: true } }), /\nIts sub-chats are still working; confirming will interrupt them\.$/);
  } finally {
    await ctx.close();
    await cb.close();
  }
});
