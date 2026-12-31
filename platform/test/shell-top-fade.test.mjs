// 左栏选中的那一行：闲着时不垫底图、不加阴影，只有前台在忙才叠流光
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { openBrowser } from './_browser.mjs';

const browser = await openBrowser();
test.after(() => browser?.close());

test('选中框：闲着没有底图和阴影，前台忙时叠流光', { skip: browser ? false : '这台机器没装 Playwright' }, async () => {
  const css = await readFile(new URL('../web/shell.css', import.meta.url), 'utf8'), page = await browser.newPage();
  try {
    await page.setContent(`<style>${css}</style><button class="home" aria-current="true">a</button><div class="tree"><div class="node" data-depth="0" aria-current="true">b</div><div class="node" data-depth="2" aria-current="true">c</div></div>`);
    const look = () => page.$$eval('[aria-current="true"]', list => list.map(el => { const under = getComputedStyle(el, '::before'); return [under.backgroundImage === 'none', under.backgroundColor, getComputedStyle(el).boxShadow]; }));
    const idle = [true, 'rgba(0, 0, 0, 0)', 'none'];
    assert.deepEqual(await look(), [idle, idle, idle]);
    await page.$$eval('[aria-current="true"]', list => { for (const el of list) el.dataset.phase = 'run'; });
    assert.deepEqual((await look()).map(x => x[0]), [false, false, false]);
  } finally { await page.close(); }
});
