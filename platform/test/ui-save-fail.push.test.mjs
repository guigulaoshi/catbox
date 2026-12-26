// 点了没成（断网、服务在重启）：设置不装作存好了、按钮不一直卡在「正在数」，都说一声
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

test('设置、重新数：没连上时说一声，设置留着原来的值，按钮回到能点', { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-save-fail-'));
  const home = path.join(top, 'home');
  await mkdir(home, { recursive: true });
  await writeFile(path.join(home, 'roots.json'), '[]');
  await writeFile(path.join(home, 'agents.json'), JSON.stringify({ onLimit: { mode: 'wait', fallbacks: [] } }));
  const box = createCatbox({ home, selfDir: plat, catboxDir: path.join(top, 'nest'), templatesDir: path.join(top, 'templates'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${box.server.address().port}`;
  const page = await browser.newPage({ viewport: { width: 900, height: 900 } });
  const said = [];
  page.on('dialog', d => { said.push(d.message()); void d.dismiss().catch(() => {}); });
  const waitSaid = async () => { for (let i = 0; i < 60 && !said.length; i++) await page.waitForTimeout(50); return said.splice(0); };
  try {
    await page.goto(`${base}/raw/catbox/tabs/settings/index.html?lang=zh`);
    await page.click('#subtabs > :nth-child(2)');
    await page.waitForSelector('#limit-modes .pill');
    // 存好页面之后断网
    await page.route('**/api/agents', r => (r.request().method() === 'POST' ? r.abort('failed') : r.continue()));
    await page.click('#limit-modes .pill:nth-child(1)');
    assert.deepEqual(await waitSaid(), ['没连上，稍后再试'], '额度用完时');
    assert.equal(await page.$eval('#limit-modes .pill:nth-child(2)', b => b.getAttribute('aria-checked')), 'true', '还是原来那个（等恢复后接着做）');
    if (await page.$('#askact')) {
      const was = await page.$eval('#askact', c => c.checked);
      await page.$eval('#askact', c => c.click());
      assert.deepEqual(await waitSaid(), ['没连上，稍后再试'], '动手前先问');
      assert.equal(await page.$eval('#askact', c => c.checked), was, '勾没变');
    }

    await page.route('**/api/inventory/scan', r => r.fulfill({ status: 502, contentType: 'text/html', body: '<html>Bad Gateway</html>' }));
    await page.route('**/api/inventory?id=catbox', r => r.fulfill({ contentType: 'application/json', body: JSON.stringify({ sections: [] }) }));
    await page.goto(`${base}/raw/catbox/tabs/inventory/storage.html?id=catbox&lang=zh`);
    await page.waitForSelector('#again:not([disabled])');
    await page.click('#again');
    assert.deepEqual(await waitSaid(), ['没连上，稍后再试'], '重新数');
    assert.deepEqual(await page.$eval('#again', b => [b.disabled, b.textContent]), [false, '重新数']);
  } finally {
    await page.close();
    box.server.closeAllConnections?.(); box.server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
