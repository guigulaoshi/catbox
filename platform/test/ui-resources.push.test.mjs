// 「开发 › 资源」：独享的资源写谁在用、在干什么、谁在排队，对话名点了能跳；强制放开后轮到排队的；共用服务不在「进行中」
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

test('资源页：谁在用、谁在等、强制放开，共用服务在这页不在「进行中」', { skip: browser ? false : '这台机器没装 Playwright' }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-res-'));
  const home = path.join(top, 'home');
  await mkdir(path.join(home, 'release'), { recursive: true });
  await writeFile(path.join(home, 'release', 'windows.json'), '{"ssh":"u@10.0.0.9"}');
  for (const [id, name] of [['a', '甲'], ['b', '乙']]) { await mkdir(path.join(top, id, '.catbox'), { recursive: true }); await writeFile(path.join(top, id, '.catbox', 'chat.json'), JSON.stringify({ id, name })); }
  await writeFile(path.join(home, 'roots.json'), JSON.stringify([{ id: 'a', dir: path.join(top, 'a') }, { id: 'b', dir: path.join(top, 'b') }]));
  const box = createCatbox({ home, selfDir: plat, catboxDir: path.join(top, 'nest'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${box.server.address().port}`;
  const take = b => fetch(`${base}/api/locks/take`, { method: 'POST', headers: { 'X-Catbox': '1', 'Content-Type': 'application/json' }, body: JSON.stringify(b) }).then(r => r.json());
  const page = await browser.newPage({ viewport: { width: 900, height: 700 } });
  try {
    assert.equal((await take({ name: 'windows', chat: 'a', what: '换装', pid: process.pid })).ok, true);
    assert.equal((await take({ name: 'windows', chat: 'b', what: '跑测试', pid: process.pid })).ok, false);
    await page.goto(`${base}/raw/catbox/tabs/dev/index.html?id=catbox#res`);
    const chromeRow = page.locator('.svc.res[data-name="chrome"]');
    await chromeRow.waitFor();
    assert.match(await chromeRow.textContent(), /主浏览器.*Chrome.*空闲/, '主浏览器默认列在独享资源里');
    const winRow = page.locator('.svc.res[data-name="windows"]');
    const line = winRow.locator('.resline');
    await line.waitFor();
    assert.deepEqual(await line.locator('button').allTextContents(), ['甲', '乙'], '在用的和在等的');
    assert.match(await line.textContent(), /在用 · 换装 · .* · 在等/);
    assert.equal(await page.locator('.resshared .svc').count() > 0, true, '共用服务在资源页');
    page.once('dialog', d => d.accept());
    await winRow.locator('.acts button').click();
    // 强制放开后排队的乙轮上：页面跟着重画成乙在用
    await page.waitForFunction(() => document.querySelector('.svc.res[data-name="windows"] .resline button')?.textContent === '乙');
    // 一打开停在「资源」（没读过开发数据）也切得到别的页签
    await page.click('#subtabs [data-tab="procs"]');
    await page.waitForFunction(() => document.querySelector('#subtabs [data-tab="procs"]').getAttribute('aria-selected') === 'true' && !document.querySelector('#body .cb-loading') && !document.querySelector('#body .resshared'));
    await page.click('#subtabs [data-tab="tests"]');
    await page.waitForFunction(() => document.querySelector('#subtabs [data-tab="tests"]').getAttribute('aria-selected') === 'true' && !document.querySelector('#body .cb-loading'));
    await page.click('#subtabs [data-tab="procs"]');
    await page.waitForFunction(() => !document.querySelector('#body .cb-loading') && !document.querySelector('#body .resshared'));
    assert.deepEqual(await page.locator('#body .svc .what b').allTextContents().then(t => t.filter(x => ['主服务', '对话服务'].includes(x))), [], '「进行中」不列服务');
  } finally { await page.close(); box.server.closeAllConnections?.(); box.server.close(); await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
});
