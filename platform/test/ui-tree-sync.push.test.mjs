// 上级对话开着「系统 › 任务」时，下级对话归档、恢复、改名、移走：待办、定时、执行对话清单和待议黄点跟着换，不留点不动的旧条目
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCatbox } from '../server.mjs';
import { openBrowser, untilIn } from './_browser.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const browser = await openBrowser();
test.after(() => browser?.close());
const skip = browser ? false : '这台机器没装 Playwright';

async function world() {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-tree-sync-'));
  const home = path.join(top, 'home'), life = path.join(top, 'life'), trip = path.join(life, 'trip'), work = path.join(top, 'work');
  for (const d of [home, ...[life, trip, work].map(x => path.join(x, '.catbox'))]) await mkdir(d, { recursive: true });
  await writeFile(path.join(life, '.catbox', 'chat.json'), JSON.stringify({ id: 'life', name: '生活' }));
  await writeFile(path.join(trip, '.catbox', 'chat.json'), JSON.stringify({ id: 'trip', name: '旅行' }));
  await writeFile(path.join(work, '.catbox', 'chat.json'), JSON.stringify({ id: 'work', name: '工作' }));
  await writeFile(path.join(life, '.catbox', 'todos.json'), JSON.stringify({ items: [{ id: 't_own', status: 'todo', text: 'Water the plants', target: 'life.trip', at: Date.now() }] }));
  await writeFile(path.join(trip, '.catbox', 'todos.json'), JSON.stringify({ items: [{ id: 't_kid', status: 'todo', text: 'Book the hotel', at: Date.now() }] }));
  await writeFile(path.join(trip, '.catbox', 'schedules.json'), JSON.stringify([{ id: 'pack', name: 'Pack bags', when: '0 9 * * *', command: 'echo ok' }]));
  await writeFile(path.join(home, 'roots.json'), JSON.stringify([{ id: 'life', dir: life }, { id: 'work', dir: work }]));
  const box = createCatbox({ home, selfDir: plat, chatsDir: top, catboxDir: path.join(top, 'nest'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${box.server.address().port}`;
  const post = async (u, body) => { const r = await fetch(base + u, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' }, body: JSON.stringify(body) }); const j = await r.json(); assert.equal(r.status, 200, `${u} ${JSON.stringify(j)}`); return j; };
  return { base, post, close: async () => { box.server.closeAllConnections?.(); box.server.close(); await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } };
}

for (const [view, own, sub] of [['todo', ['Water the plants'], ['Book the hotel']], ['run', [], ['Pack bags']]]) test(`${view === 'todo' ? '待办' : '任务'}页开着时下级对话归档、恢复、改名、移走，${view === 'todo' ? '待办' : '定时'}跟着换`, { skip }, async () => {
  const w = await world();
  const page = await browser.newPage({ viewport: { width: 1300, height: 900 } });
  page.setDefaultTimeout(15000);
  try {
    await page.goto(w.base);
    await page.click('.node[data-id="life"] .name');
    await page.evaluate(v => window.catboxGo('life', v), view);
    const frameEl = await page.waitForSelector(`iframe[src*="view=${view}"]`);
    const dev = await frameEl.contentFrame();
    const see = (want, not = []) => untilIn(dev, ([a, b]) => { const t = document.getElementById('body')?.textContent || ''; return a.every(x => t.includes(x)) && b.every(x => !t.includes(x)); }, [want, not], { timeout: 15000 });
    const targets = () => dev.$$eval('select.todo-target', l => l.map(s => s.value));
    await see([...own, ...sub]);

    await w.post('/api/tree/remove', { id: 'life.trip' });
    await see(own, sub);
    if (view === 'todo') assert.deepEqual(await targets(), ['life'], '执行对话指着归档掉的下级：改回自己');

    const { items } = await (await fetch(`${w.base}/api/trash`)).json();
    await w.post('/api/trash/restore', { tid: items[0].tid });
    await see([...own, ...sub]);

    await w.post('/api/tree/rename', { id: 'life.trip', name: 'Lisbon' });
    await see(['Lisbon'], ['旅行']);

    await w.post('/api/tree/move', { id: 'life.trip', parent: 'work', beforeId: '' });
    await see(own, sub);
  } finally { await page.close(); await w.close(); }
});

// 单独打开的页面收不到对话树变化：点到已经归档的条目，说人话并当场收掉
test('点到已经归档了的下级待办：提示这段对话没了，列表跟着刷新', { skip }, async () => {
  const w = await world();
  const page = await browser.newPage({ viewport: { width: 900, height: 800 } });
  page.setDefaultTimeout(15000);
  const said = [];
  page.on('dialog', d => { said.push(d.message()); void d.dismiss().catch(() => {}); });
  try {
    await page.goto(`${w.base}/raw/catbox/tabs/dev/index.html?id=life&view=todo&lang=en`);
    const row = page.locator('.todo-row', { hasText: 'Book the hotel' });
    await row.locator('.todo-del').waitFor();
    await w.post('/api/tree/remove', { id: 'life.trip' });
    await row.locator('.todo-del').click();
    await row.waitFor({ state: 'detached' });
    assert.deepEqual(said, ['No such chat']);
  } finally { await page.close(); await w.close(); }
});
