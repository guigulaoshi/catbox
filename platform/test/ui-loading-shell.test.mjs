// 等数据要有加载动画（外壳：左栏、新对话框、对话框；平台自带的页在 ui-loading-pages.push.test.mjs）：读的不是页面本地就有的，等的时候是 .cb-loading 转圈，数据来了换掉；
// 读失败不画成「没有 / 暂无」。接口用 page.route 拦住，放行前看转圈、放行后看换掉。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { holdRoute as hold, openBrowser, spinning as spin } from './_browser.mjs';
import { shellBox } from './_shell.mjs';

const browser = await openBrowser();
test.after(() => browser?.close());
const skip = browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）';

let box, base;
test.before(async () => {
  if (!browser) return;
  box = await shellBox([{ id: 'work', name: '工作' }]);
  base = box.base;
});
test.after(() => box?.close());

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
