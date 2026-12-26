// 定时任务删除：一点就删，原处留一窄行「已删除 xxx · 撤销」；撤销后带着原来的编号回到原来的位置；不管它的话重新打开页面就没了。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCatbox } from '../server.mjs';
import { openBrowser } from './_browser.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const browser = await openBrowser();
test.after(() => browser?.close());

test('定时任务：删除一点就删，留一窄行能撤销，重开页面就没了', { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-schedundo-'));
  const home = path.join(top, 'home'), dir = path.join(top, 'chat'), file = path.join(dir, '.catbox', 'schedules.json');
  await mkdir(path.join(dir, '.catbox'), { recursive: true });
  await writeFile(path.join(dir, '.catbox', 'chat.json'), JSON.stringify({ id: 'x', name: '测试' }));
  const tasks = [
    { id: 'a', name: '第一件', when: '0 4 * * *', command: 'true' },
    { id: 'b-old', name: '第二件', when: '30 4 * * *', prompt: '做点事' },
    { id: 'c', name: '第三件', when: '0 5 * * *', command: 'true' },
  ];
  await writeFile(file, JSON.stringify(tasks));
  await mkdir(home, { recursive: true });
  await writeFile(path.join(home, 'roots.json'), JSON.stringify([{ id: 'x', dir }]));
  const box = createCatbox({ home, selfDir: plat, catboxDir: path.join(top, 'nest'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${box.server.address().port}/raw/catbox/tabs/dev/index.html?id=x&view=todo`;
  const page = await browser.newPage({ viewport: { width: 700, height: 900 } });
  const ids = async () => JSON.parse(await readFile(file, 'utf8')).map(t => t.id);
  // 界面先变、文件后写：机器忙时等它写好再比（最多 5 秒）
  const idsBe = async want => { let got; for (let i = 0; i < 100; i++) { got = await ids().catch(() => null); if (JSON.stringify(got) === JSON.stringify(want)) return; await new Promise(r => setTimeout(r, 50)); } assert.deepEqual(got, want); };
  try {
    await page.goto(url);
    const second = page.locator('.sched', { hasText: '第二件' });
    await second.locator('.btn.more').click();
    await second.locator('.schedmenu:not([hidden])').waitFor({ state: 'visible' });
    await second.locator('.schedmenu:not([hidden]) button').first().scrollIntoViewIfNeeded();
    // 菜单展开不能被父卡片 overflow: hidden 裁切：所有按钮都在可视区域内且能直接命中
    const menuHit = await page.evaluate(() => {
      const sec = document.querySelector('.sched-sec');
      const btns = [...document.querySelectorAll('.schedmenu:not([hidden]) button')];
      return {
        overflow: getComputedStyle(sec).overflow,
        allHit: btns.length > 0 && btns.every(b => {
          const r = b.getBoundingClientRect();
          const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
          return hit === b || b.contains(hit);
        }),
      };
    });
    assert.equal(menuHit.overflow, 'visible', '定时任务卡片不裁切下拉菜单');
    assert.equal(menuHit.allHit, true, '定时任务管理菜单所有项均可直接点击');
    await second.locator('.schedmenu button', { hasText: '删除' }).click();
    // 一下就删了
    await page.waitForSelector('.sched.gone');
    await idsBe(['a', 'c']);
    // 删完页面还会因「变了」重画一遍，那一行可能刚被换掉：在页面里一次取完，取不到就等下一帧
    const tomb = await (await page.waitForFunction(() => { const e = document.querySelector('.sched.gone'); return e?.parentElement ? { text: e.textContent, h: e.getBoundingClientRect().height, i: [...e.parentElement.querySelectorAll('.sched')].indexOf(e) } : null; })).jsonValue();
    assert.match(tomb.text, /已删除.*第二件.*撤销/);
    assert.ok(tomb.h < 40, `窄窄一行（${tomb.h}px）`);
    assert.equal(tomb.i, 1, '留在原来的位置');
    // 撤销：原来的编号、原来的位置
    await page.click('.sched.gone button');
    await page.waitForFunction(() => !document.querySelector('.sched.gone'));
    await idsBe(['a', 'b-old', 'c']);
    // 撤销以后页面收到「变了」会重画一遍：等它画回三行再点，免得菜单刚开就被重画关掉
    await page.waitForFunction(() => document.querySelectorAll('.sched:not(.gone)').length === 3);
    // 再删一次不管它，重新打开页面就没了这一行
    await second.locator('.btn.more').click();
    await second.locator('.schedmenu button', { hasText: '删除' }).click();
    await page.waitForSelector('.sched.gone');
    await page.reload();
    await page.waitForSelector('.sched');
    assert.equal(await page.$('.sched.gone'), null);
    await idsBe(['a', 'c']);
    // 没做成（服务端回错）：这一节顶上写一句，不弹系统框
    let dialogs = 0; page.on('dialog', d => { dialogs++; void d.dismiss().catch(() => {}); });
    await page.route('**/api/schedules/save', r => r.fulfill({ status: 403, contentType: 'application/json', body: JSON.stringify({ error: '这段对话的定时任务文件坏了，先修好再改' }) }));
    const first = page.locator('.sched', { hasText: '第一件' });
    await first.locator('.btn.more').click();
    await first.locator('.schedmenu button', { hasText: '删除' }).click();
    await page.click('.sched.gone button');
    await page.waitForSelector('.schederr');
    assert.match(await page.textContent('.schederr'), /定时任务文件坏了/);
    assert.equal(dialogs, 0, '不弹系统框');
  } finally {
    await page.close();
    box.server.closeAllConnections?.(); box.server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
