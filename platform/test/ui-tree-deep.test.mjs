// 左栏很深的对话（最多八层）：第三层往下一个样（小一号、淡一点），不会到了第六层反倒比上面几层更显眼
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

test('左栏深层对话的字号颜色一致', { skip: browser ? false : '这台机器没装 Playwright' }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-deep-'));
  const home = path.join(top, 'home');
  let dir = path.join(top, 'proj');
  const ids = [];
  for (let i = 0; i < 7; i++) {
    await mkdir(path.join(dir, '.catbox'), { recursive: true });
    await writeFile(path.join(dir, '.catbox', 'chat.json'), JSON.stringify({ id: `l${i}`, name: `第${i}层` }));
    ids.push(i ? `${ids[i - 1]}.l${i}` : 'l0');
    dir = path.join(dir, `l${i + 1}`);
  }
  await mkdir(home, { recursive: true });
  await writeFile(path.join(home, 'roots.json'), JSON.stringify([{ id: 'l0', dir: path.join(top, 'proj') }]));
  const box = createCatbox({ home, selfDir: plat, catboxDir: path.join(top, 'nest'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  try {
    await page.goto(`http://127.0.0.1:${box.server.address().port}/`);
    await page.waitForSelector(`.node[data-id="${ids[6]}"]`);
    const look = await page.$$eval('#tree .node', rows => rows.map(r => { const n = r.querySelector('.name'), cs = getComputedStyle(n); return { depth: +r.dataset.depth, cur: r.getAttribute('aria-current') === 'true', style: `${cs.fontSize} ${cs.color}` }; }));
    const deep = look.filter(x => x.depth >= 2 && !x.cur);
    assert.ok(deep.some(x => x.depth >= 5), '要有第五层往下的');
    assert.deepEqual([...new Set(deep.map(x => x.style))].length, 1, `第三层往下样子不一：${JSON.stringify(deep)}`);
    // 窗口刚过 820、左栏最窄时：最深那层的名字还露着一截，不被缩进挤没
    await page.setViewportSize({ width: 821, height: 900 });
    await page.waitForFunction(() => innerWidth === 821);
    await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
    const room = await page.$eval(`.node[data-id="${ids[6]}"] .name`, n => { const cs = getComputedStyle(n), icon = n.querySelector('img, svg, .picon'); return n.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) - (icon ? icon.getBoundingClientRect().width + 6 : 0); });
    assert.ok(room >= 40, `最深一层名字只剩 ${Math.round(room)}px`);
  } finally {
    await page.close();
    box.server.closeAllConnections?.(); box.server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
