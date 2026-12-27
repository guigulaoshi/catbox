// 待办「执行」旁的下拉：swarm it! 弹窗用拉杆选段数（1 到机器上限，也不超过选中的条数），开始后选中的当场变成执行中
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

test('swarm it!：下拉 → 拉杆选段数 → 开始，发出去的段数和条目对', { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-todo-swarm-'));
  const home = path.join(top, 'runtime'), nest = path.join(top, 'chats', '猫窝');
  await mkdir(home, { recursive: true });
  await mkdir(path.join(nest, '.catbox'), { recursive: true });
  await writeFile(path.join(nest, '.catbox', 'todos.json'), JSON.stringify({ items: ['甲', '乙', '丙', '丁'].map((t, i) => ({ id: `t_${i}`, text: `做${t}`, status: 'todo', at: Date.now() - i })) }));
  const box = createCatbox({ home, selfDir: plat, catboxDir: nest, agentOptions: { models: async () => ({}) }, devOptions: { swarmCap: () => 8 } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const page = await browser.newPage({ viewport: { width: 1000, height: 800 } });
  let release, sent = null;
  const held = new Promise(r => { release = r; });
  try {
    await page.route('**/api/dev/todos/swarm', async route => { sent = route.request().postDataJSON(); await held; await route.fulfill({ status: 200, contentType: 'application/json', body: '{"chats":[]}' }); });
    await page.goto(`http://127.0.0.1:${box.server.address().port}/raw/catbox/tabs/dev/index.html?id=catbox&view=todo`);
    await page.waitForSelector('.todo-row.selectable');
    assert.ok(await page.locator('button[data-act="run-more"]').isDisabled(), '没选的时候下拉也不能点');
    for (const t of ['做甲', '做乙', '做丙']) await page.locator('.todo-row.selectable', { hasText: t }).click();
    await page.click('button[data-act="run-more"]');
    const [dlg] = await Promise.all([page.waitForEvent('popup'), page.click('.exec-menu button[data-act="swarm"]')]);   // 不在外壳里时开成新页；在外壳里是外壳的弹窗
    const slider = dlg.locator('input[type=range]');
    await dlg.waitForFunction(() => document.querySelector('button[data-act="swarm-go"]')?.disabled === false);
    assert.equal(await slider.getAttribute('max'), '3', '上限不超过选中的条数');
    assert.equal(await slider.getAttribute('min'), '1');
    await slider.fill('3');
    assert.equal(await dlg.locator('.swarm-n').textContent(), '3 段');
    assert.equal(await dlg.locator('.swarm-per').textContent(), '每段 1 条');
    await slider.fill('2');
    assert.equal(await dlg.locator('.swarm-per').textContent(), '每段 1–2 条');
    await Promise.all([dlg.waitForEvent('close'), dlg.click('button[data-act="swarm-go"]')]);
    await page.locator('.todo-row.doing', { hasText: '做甲' }).waitFor({ timeout: 8000 });
    assert.equal(await page.locator('.todo-row.doing').count(), 3, '选中的三条当场变成执行中');
    assert.equal(await page.locator('.todo-row.selectable', { hasText: '做丁' }).count(), 1, '没选的照旧');
    assert.equal(sent?.n, 2);
    assert.deepEqual(sent?.items.map(x => x.id).sort(), ['t_0', 't_1', 't_2']);
  } finally {
    release();
    await page.close(); box.server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});
