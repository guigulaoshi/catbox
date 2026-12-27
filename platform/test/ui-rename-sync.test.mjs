// 对话改名后左栏和模板默认空白页跟着换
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
const skip = browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）';

test('改名：左栏和开着的右栏空白页显示新名字', { skip }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-rename-'));
  const home = path.join(top, 'home'), tpls = path.join(top, 'templates'), trip = path.join(top, 'trip');
  await mkdir(path.join(tpls, 'trip'), { recursive: true });
  await writeFile(path.join(tpls, 'trip', 'template.json'), JSON.stringify({ name: '旅行', description: '一趟旅行', en: { name: 'Trip', description: 'A trip' }, tabs: [{ id: 'plan', name: '行程', file: 'site/index.html', empty: 'empty.html' }] }));
  await writeFile(path.join(tpls, 'trip', 'empty.html'), '<html><body><h1 id="t">{{name}}</h1></body></html>');
  await mkdir(path.join(trip, '.catbox'), { recursive: true });
  await writeFile(path.join(trip, '.catbox', 'chat.json'), JSON.stringify({ id: 'trip', name: '旧名字', template: 'trip' }));
  await mkdir(home, { recursive: true });
  await writeFile(path.join(home, 'roots.json'), JSON.stringify([{ id: 'trip', dir: trip }]));
  const box = createCatbox({ home, selfDir: plat, catboxDir: path.join(top, 'nest'), templatesDir: tpls, agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${box.server.address().port}`;
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await page.route('**/term/chat**', r => r.fulfill({ contentType: 'text/html', body: '' }));
  const title = page.frameLocator('iframe[src*="/raw/trip/site/index.html"]').locator('#t');
  try {
    await page.goto(base);
    await page.click('#tree .node[data-id="trip"] .name');
    await title.filter({ hasText: '旧名字' }).waitFor();
    const r = await fetch(`${base}/api/tree/rename`, { method: 'POST', headers: { 'X-Catbox': '1', 'Content-Type': 'application/json' }, body: JSON.stringify({ id: 'trip', name: '新名字' }) });
    assert.equal(r.status, 200);
    await page.locator('#tree .node[data-id="trip"] .name').filter({ hasText: '新名字' }).waitFor();
    await title.filter({ hasText: '新名字' }).waitFor();
  } finally {
    await page.close();
    await new Promise(r => box.server.close(r)); await box.stop?.();
    await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});
