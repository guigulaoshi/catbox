// 等数据要有加载动画（外壳：左栏、新对话框、对话框；平台自带的页在 ui-loading-pages.push.test.mjs）：读的不是页面本地就有的，等的时候是 .cb-loading 转圈，数据来了换掉；
// 读失败不画成「没有 / 暂无」。接口用 page.route 拦住，放行前看转圈、放行后看换掉。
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

// 拦住一个接口：返回放行函数（不给 body 就照常转给服务器）
function hold(page, pattern) {
  let open;
  const gate = new Promise(r => { open = r; });
  const ready = page.route(pattern, async route => { const how = await gate; if (how?.abort) await route.abort(); else if (how?.body != null) await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(how.body) }); else await route.continue(); });
  return { ready, release: how => open(how) };
}
const spin = (page, sel) => page.$eval(sel, e => !!e.querySelector('.cb-loading') || e.matches('.cb-loading')).catch(() => false);

let top, box, base;
test.before(async () => {
  if (!browser) return;
  top = await mkdtemp(path.join(tmpdir(), 'catbox-loading-'));
  const home = path.join(top, 'home'), work = path.join(top, 'work');
  await mkdir(path.join(work, '.catbox'), { recursive: true });
  await writeFile(path.join(work, '.catbox', 'chat.json'), JSON.stringify({ id: 'work', name: '工作' }));
  await mkdir(home, { recursive: true });
  await writeFile(path.join(home, 'roots.json'), JSON.stringify([{ id: 'work', dir: work }]));
  box = createCatbox({ home, selfDir: plat, catboxDir: path.join(top, 'nest'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${box.server.address().port}`;
});
test.after(async () => {
  if (!box) return;
  box.server.closeAllConnections?.(); await new Promise(r => box.server.close(r));
  await box.close?.().catch?.(() => {});
  await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});

test('外壳：左栏等对话列表、新对话框等模板、对话框等对话页时都转圈，来了换掉', { skip }, async () => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  try {
    const tree = hold(page, '**/api/tree*'), chat = hold(page, '**/term/chat*');
    await Promise.all([tree.ready, chat.ready]);
    await page.goto(base, { waitUntil: 'domcontentloaded' });
    assert.equal(await spin(page, '#tree'), true, '左栏等 /api/tree 时转圈');
    tree.release();
    await page.waitForSelector('.node[data-id="work"]');
    assert.equal(await spin(page, '#tree'), false, '列表来了转圈换掉');
    await page.click('.node[data-id="work"] .name');
    await page.waitForSelector('#talks iframe:not([data-off])', { state: 'attached' });
    assert.equal(await page.$eval('#talks iframe:not([data-off])', f => f.hasAttribute('data-loading') && getComputedStyle(f).backgroundImage.includes('loading.svg')), true, '对话页没载完：框上转圈');
    chat.release({ body: {} });
    await page.waitForFunction(() => !document.querySelector('#talks iframe:not([data-off])').hasAttribute('data-loading'));

    const tpl = hold(page, '**/api/templates*');
    await tpl.ready;
    await page.click('.addroot');
    await page.waitForSelector('#ask[open]');
    assert.equal(await spin(page, '#ask form'), true, '新对话框先打开，模板那块转圈');
    assert.equal(await page.isDisabled('#ask-yes'), true, '模板没回来前「好」不能点');
    tpl.release();
    await page.waitForFunction(() => !document.querySelector('#ask .cb-loading'));
    assert.equal(await page.isDisabled('#ask-yes'), false);
    await page.click('#ask-no');
    await page.waitForFunction(() => !document.querySelector('#ask').open);
  } finally { await page.close(); }
});
