// 左栏黄点和手机通知说的是同一批：干完了、出错停下还没看的都亮；对话进程收掉以后照样亮；点开看过两边一起灭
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

test('没看过的黄点和通知对得上：出错的、进程收掉了的也在，点开看过一起灭', { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-unread-')), home = path.join(top, 'home');
  const ids = ['a', 'b', 'c'];
  await mkdir(path.join(home, 'run'), { recursive: true });
  for (const id of ids) { await mkdir(path.join(top, id, '.catbox'), { recursive: true }); await writeFile(path.join(top, id, '.catbox', 'chat.json'), JSON.stringify({ id, name: `对话${id}` })); }
  await writeFile(path.join(home, 'roots.json'), JSON.stringify(ids.map(id => ({ id, dir: path.join(top, id) }))));
  await writeFile(path.join(home, 'run', 'term.json'), JSON.stringify({ port: 1, token: 'test' }));
  let sessions = [{ id: 'a', kind: 'chat', agent: 'claude', phase: 'done', doneAt: 100 }, { id: 'b', kind: 'chat', agent: 'claude', phase: 'error', doneAt: 200 }];
  const box = createCatbox({ home, selfDir: plat, catboxDir: path.join(top, 'nest'), agentOptions: { models: async () => ({}) }, fetchImpl: async u => Response.json(new URL(u).pathname === '/api/sessions' ? { sessions } : {}) });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${box.server.address().port}`, page = await browser.newPage({ viewport: { width: 1300, height: 860 } });
  const dots = want => page.waitForFunction(w => [...document.querySelectorAll('.node[data-id]')].filter(n => ['ask', 'done'].includes(n.dataset.phase)).map(n => n.dataset.id).join() === w, want, { timeout: 10000 });
  const told = async () => (await (await fetch(`${base}/api/notify`)).json()).attention.map(x => x.id).join();
  try {
    await page.goto(base);
    await dots('a,b');
    assert.equal(await told(), 'a,b');
    sessions = [];   // 闲久了，进程都收掉
    await page.reload();
    await dots('a,b');
    await page.click('.node[data-id="b"] button.name');
    await dots('a');
    for (const end = Date.now() + 5000; Date.now() < end && (await told()) !== 'a';) await page.evaluate(() => new Promise(r => requestAnimationFrame(r)));
    assert.equal(await told(), 'a', '看过的手机通知也撤');
  } finally {
    await page.close(); box.server.closeAllConnections?.(); box.server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});
