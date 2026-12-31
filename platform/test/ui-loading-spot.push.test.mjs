// 整页在等的时候，圈都落在同一点：和外壳垫在框底下的那个（center 30% / 26px）重合，框换成页面、页面从一个换到另一个时圈不跳；外壳三栏的圈在同一条线上
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { holdRoute, openBrowser } from './_browser.mjs';
import { shellBox } from './_shell.mjs';

const browser = await openBrowser();
test.after(() => browser?.close());
const skip = browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）';
let box;
test.before(async () => { if (browser) box = await shellBox([{ id: 'work', name: '工作' }]); });
test.after(() => box?.close());

const PAGES = ['context/index.html?id=catbox', 'context/index.html?id=catbox&tab=files', 'dev/index.html?id=catbox', 'dev/run.html?id=x', 'dev/tier.html?tier=push', 'dev/commit.html?hash=x', 'dev/waiting.html?id=catbox', 'file/index.html?id=catbox&path=a.md', 'inventory/storage.html?id=catbox', 'tokens/index.html', 'trash/index.html', 'write/index.html?id=catbox', 'settings/fallback.html', 'need/index.html?id=catbox', 'wait/index.html?id=catbox&url=%2Fsvc%2F4999%2F', 'feedback/index.html'];
// 圈的上沿、中线：::before 相对它的框定位
const spot = () => [...document.querySelectorAll('.cb-page, .cb-pane')].filter(e => e.checkVisibility()).map(e => { const s = getComputedStyle(e, '::before'), r = e.getBoundingClientRect(); return { y: r.top + parseFloat(s.top), x: r.left + parseFloat(s.left) + parseFloat(s.width) / 2, w: s.width }; });

for (const [name, viewport] of [['电脑的右栏', { width: 620, height: 860 }], ['手机', { width: 390, height: 780 }]]) test(`${name}：各页接口没回来时，转圈都在 30% 高处、左右居中`, { skip }, async () => {
  const page = await browser.newPage({ viewport });
  try {
    await page.route(/\/(?:api|svc)\//, () => {});   // 接口和本机服务一律不回
    const got = {};
    for (const p of PAGES) {
      await page.goto(`${box.base}/raw/catbox/tabs/${p}${p.includes('?') ? '&' : '?'}lang=zh`, { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => [...document.styleSheets].length && document.querySelector('.cb-page') && getComputedStyle(document.querySelector('.cb-page')).position === 'fixed');
      got[p] = await page.evaluate(spot);
    }
    const y = 0.3 * (viewport.height - 26) + 2, x = viewport.width / 2;
    assert.deepEqual(Object.entries(got).filter(([, all]) => all.length !== 1 || all.some(r => Math.abs(r.y - y) > 1 || Math.abs(r.x - x) > 8 || r.w !== '22px')), []);
  } finally { await page.close(); }
});

test('等对话列表时三栏都转圈，圈在同一条线上；列表来了左边的收掉', { skip }, async () => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  try {
    const tree = holdRoute(page, '**/api/tree*');
    await tree.ready;
    await page.goto(box.base, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#tree .cb-pane');
    const veils = () => page.evaluate(() => ['talks', 'views'].map(id => { const e = document.getElementById(id), r = e.getBoundingClientRect(), s = getComputedStyle(e); return s.backgroundImage.includes('loading.svg') && s.backgroundPosition === '50% 30%' ? r.top + 0.3 * (r.height - 26) + 2 : null; }));
    const left = await page.$eval('#left', e => e.getBoundingClientRect().toJSON()), [ring, ...more] = await page.evaluate(spot), all = await veils();
    assert.deepEqual(more, []);
    assert.ok(Math.abs(ring.x - left.left - left.width / 2) <= 1 && all.every(y => y !== null && Math.abs(y - ring.y) <= 1), JSON.stringify([ring, all]));
    tree.release();
    await page.waitForSelector('.node[data-id="work"]');
    assert.deepEqual(await veils(), [null, null]);
  } finally { await page.close(); }
});
