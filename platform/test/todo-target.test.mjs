// 待办记在别的对话、但选了交给这一段：这段（和它的上级）的待办页也列出来，在这里改的是原来那条；清除已完成不动那段对话别的记录
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCatbox } from '../server.mjs';
import { openBrowser } from './_browser.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const browser = await openBrowser();
test.after(() => browser?.close());

test('选了交给这段对话的待办，在这段的待办页看得到、改得动', { skip: browser ? false : '这台机器没装 Playwright' }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-target-')), home = path.join(top, 'home'), nest = path.join(top, 'nest'), a = path.join(top, 'a'), b = path.join(top, 'b'), sub = path.join(b, 'sub');
  for (const d of [home, ...[nest, a, b, sub].map(x => path.join(x, '.catbox'))]) await mkdir(d, { recursive: true });
  await writeFile(path.join(a, '.catbox', 'chat.json'), JSON.stringify({ id: 'a', name: '甲' }));
  await writeFile(path.join(b, '.catbox', 'chat.json'), JSON.stringify({ id: 'b', name: '乙' }));
  await writeFile(path.join(sub, '.catbox', 'chat.json'), JSON.stringify({ id: 'sub', name: '乙下级' }));
  await writeFile(path.join(home, 'roots.json'), JSON.stringify([{ id: 'a', dir: a }, { id: 'b', dir: b }]));
  const file = path.join(a, '.catbox', 'todos.json'), at = Date.now();
  await writeFile(file, JSON.stringify({ items: [
    { id: 'own', text: '甲自己的', status: 'todo', at }, { id: 'sent', text: '交给乙的', status: 'todo', target: 'b', at }, { id: 'deep', text: '交给下级的', status: 'todo', target: 'b.sub', at },
    { id: 'd1', text: '乙做完的', status: 'done', done: true, target: 'b', at }, { id: 'd2', text: '甲做完的', status: 'done', done: true, at },
  ] }));
  await writeFile(path.join(nest, '.catbox', 'todos.json'), JSON.stringify({ items: [{ id: 'n1', text: '猫窝交来的', status: 'todo', target: 'b', at }, { id: 'n2', text: '猫窝自己的', status: 'todo', at }] }));
  const box = createCatbox({ home, selfDir: plat, catboxDir: nest, agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${box.server.address().port}`, page = await browser.newPage({ viewport: { width: 390, height: 800 } });
  const post = body => fetch(`${base}/api/dev/todos`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' }, body: JSON.stringify(body) });
  page.setDefaultTimeout(8000);
  try {
    const ids = async id => (await (await fetch(`${base}/api/dev/todos?id=${id}&scope=1`)).json()).todos.map(t => t.id).sort();
    const tree = (await (await fetch(`${base}/api/tree`)).json()).nodes.map(n => n.id);
    assert.ok(tree.includes('b.sub'), JSON.stringify(tree));
    assert.deepEqual(await ids('b'), ['d1', 'deep', 'n1', 'sent']);
    assert.deepEqual(await ids('b.sub'), ['deep']);
    assert.deepEqual(await ids('a'), ['d1', 'd2', 'deep', 'own', 'sent'], '原来那段照旧全有');
    assert.equal((await ids('catbox')).length, 7, '猫窝汇总不重复');
    await page.goto(`${base}/raw/catbox/tabs/dev/index.html?id=b&view=todo&lang=zh`);
    await page.locator('.todo-row.selectable', { hasText: '交给乙的' }).waitFor();
    assert.equal(await page.locator('.todo-row.selectable').count(), 3);
    // 在别处刚选给它的：开着的页面当场出现
    await post({ id: 'a', action: 'target', itemId: 'own', target: 'b' });
    await page.locator('.todo-row.selectable', { hasText: '甲自己的' }).waitFor();
    await page.click('text=清除已完成');
    await page.waitForFunction(() => !document.querySelector('[data-fold="done"]'));
    await page.locator('.todo-row', { hasText: '交给乙的' }).locator('.todo-del').click();
    await page.waitForSelector('.todo-row.gone');
    assert.deepEqual(JSON.parse(await readFile(file, 'utf8')).items.map(x => x.id).sort(), ['d2', 'deep', 'own'], '删的是原来那条；甲自己做完的还在');
  } finally {
    await page.close(); box.server.closeAllConnections?.(); box.server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
