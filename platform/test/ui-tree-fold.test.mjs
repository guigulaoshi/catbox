// 左栏展开收起：点名字只管打开（再点一下也不收起），有下级的在右边放小箭头专管展开收起；右键/长按菜单里不放「收起下级 / 展开下级」；手机上箭头够大好点。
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

test('左栏：点名字只打开，小箭头负责展开收起，菜单不含收起下级', { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-fold-'));
  const home = path.join(top, 'home'), life = path.join(top, 'life'), work = path.join(top, 'work');
  const chat = async (dir, j) => { await mkdir(path.join(dir, '.catbox'), { recursive: true }); await writeFile(path.join(dir, '.catbox', 'chat.json'), JSON.stringify(j)); };
  await chat(life, { id: 'life', name: '生活' });
  await chat(path.join(life, 'trip'), { id: 'trip', name: '旅行' });
  await chat(path.join(life, 'trip', 'day'), { id: 'day', name: '一天' });
  await chat(work, { id: 'work', name: '工作' });
  await chat(path.join(top, 'nest', 'sub'), { id: 'sub', name: '下级' });
  await mkdir(home, { recursive: true });
  await writeFile(path.join(home, 'roots.json'), JSON.stringify([{ id: 'life', dir: life }, { id: 'work', dir: work }]));
  const box = createCatbox({ home, selfDir: plat, catboxDir: path.join(top, 'nest'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${box.server.address().port}`;
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const rows = () => page.$$eval('#tree .node', l => l.map(e => e.dataset.id));
  const picked = () => page.$eval('#tree .node[aria-current="true"]', e => e.dataset.id).catch(() => '');
  try {
    await page.goto(base);
    await page.waitForSelector('.node[data-id="life.trip"]');
    assert.equal(await page.$('.node[data-id="work"] .caret'), null, '没有下级的不放箭头');
    assert.equal(await page.getAttribute('.node[data-id="life"] .caret', 'aria-expanded'), 'true');
    await page.waitForSelector('#homecaret:not([hidden])');
    // 点名字：选中；再点一下也不收起
    await page.click('.node[data-id="life"] .name');
    await page.waitForFunction(() => document.querySelector('.node[data-id="life"]')?.getAttribute('aria-current') === 'true');
    await page.click('.node[data-id="life"] .name');
    await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));   // 点下去那一拍要收早收了，过两帧再数
    assert.deepEqual(await rows(), ['catbox.sub', 'life', 'life.trip', 'life.trip.day', 'work'], '再点名字不收起');
    // 换到别的对话后点生活的箭头：收起，选中的还是原来那个
    await page.click('.node[data-id="work"] .name');
    await page.waitForFunction(() => document.querySelector('.node[data-id="work"]')?.getAttribute('aria-current') === 'true');
    await page.click('.node[data-id="life"] .caret');
    await page.waitForFunction(() => !document.querySelector('.node[data-id="life.trip"]'));
    assert.equal(await picked(), 'work', '点箭头不换对话');
    assert.equal(await page.getAttribute('.node[data-id="life"] .caret', 'aria-expanded'), 'false');
    assert.equal(await page.textContent('.node[data-id="life"] .count'), '1', '收起时带个数');
    // 右键/长按菜单里不应出现「收起下级 / 展开下级」，再点小箭头展开
    await page.click('.node[data-id="life"] .name', { button: 'right' });
    await page.waitForSelector('#menu:not([hidden])');
    assert.equal(await page.$('#foldkids'), null, '左栏菜单里不应有收起/展开下级');
    await page.keyboard.press('Escape');
    await page.click('.node[data-id="life"] .caret');
    await page.waitForSelector('.node[data-id="life.trip"]');
    // 各层的箭头（猫窝、一级、二级）右边对齐成一列，点点在箭头左边
    const lined = async () => {
      const r = await page.$$eval('#homecaret, #tree .caret', l => l.map(e => Math.round(e.getBoundingClientRect().right)));
      assert.equal(r.length, 3, '猫窝、生活、旅行各一个箭头');
      assert.equal(new Set(r).size, 1, `箭头右边不齐：${r}`);
      const dot = await page.$eval('.node[data-id="life"] .dot', e => e.getBoundingClientRect().right);
      const car = await page.$eval('.node[data-id="life"] .caret', e => e.getBoundingClientRect().left);
      assert.ok(dot <= car, `点点在箭头左边 ${dot} ${car}`);
    };
    await lined();
    // 选中有下级的那一行，它的箭头也不能跑（选中行的子元素会被改定位）
    await page.click('.node[data-id="life"] .name');
    await page.waitForFunction(() => document.querySelector('.node[data-id="life"]')?.getAttribute('aria-current') === 'true');
    await lined();
    // 在干活的行（流光）的箭头也不跑
    await page.$eval('.node[data-id="life.trip"]', e => e.setAttribute('data-phase', 'run'));
    await lined();
    // 手机上箭头够大，也对齐
    await page.setViewportSize({ width: 390, height: 800 });
    await page.waitForFunction(() => innerWidth === 390);
    await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
    await lined();
    const w = await page.$eval('.node[data-id="life"] .caret', e => e.getBoundingClientRect().width);
    assert.ok(w >= 40, `手机上箭头至少 40px 宽，现在 ${w}`);
  } finally { await page.close(); box.server.closeAllConnections?.(); box.server.close(); await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});
