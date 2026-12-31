// 写稿不丢字、不被打断：一直不停手也存、刷新那一下没存完的补回来；连上电脑交完了正写着的页面不收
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

test('写稿：连续打字也存、刷新不丢、连上不收页', { timeout: 90000, skip }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-wkeep-')), home = path.join(top, 'home'), chats = path.join(top, 'chats'), tpl = path.join(top, 'templates', 'film');
  for (const d of [home, chats, tpl]) await mkdir(d, { recursive: true });
  await writeFile(path.join(home, 'roots.json'), '[]');
  await writeFile(path.join(tpl, 'template.json'), JSON.stringify({ name: '片子', offline: { docs: [{ path: '稿.txt', name: '文案' }] } }));
  const box = createCatbox({ home, selfDir: plat, chatsDir: chats, catboxDir: path.join(chats, '猫窝'), templatesDir: path.dirname(tpl), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${box.server.address().port}`, id = await box.tree.add({ name: '旧片', template: 'film' }), file = path.join((await box.tree.find(id)).dir, '稿.txt');
  const OLD = '大家好。今天说三件事。第一件很简单。最后总结。'; await writeFile(file, OLD);
  const ctx = await browser.newContext({ viewport: { width: 1200, height: 800 } });
  await ctx.addInitScript(() => localStorage.setItem('catbox-offline', '1'));
  const page = await ctx.newPage(); let block = true;
  await page.route('**/api/sync/push', r => (block ? r.abort() : r.continue()));
  const writer = async () => { const w = await (await page.waitForSelector('#views iframe:not([data-off])[src*="tabs/write/"]')).contentFrame(); await w.waitForSelector('textarea'); return w; };
  const doc = () => page.evaluate(i => window.catboxOutbox.docs(window.catboxOutbox.uidOf(i))[0]?.text, id);
  const openWrite = async () => { await page.click(`.node[data-id="${id}"] button.name`); await page.click('#tabs [data-tkey="write"]'); return writer(); };
  try {
    await page.goto(base);
    await page.waitForFunction(i => window.catboxOutbox?.docs(window.catboxOutbox.uidOf(i)).length === 1, id);
    await page.evaluate(async ([i, t]) => window.catboxOutbox.edit({ uid: window.catboxOutbox.uidOf(i), id: i, path: '稿.txt' }, `${t}甲`, t), [id, OLD]);
    let w = await openWrite();
    // 一直不停手：没有哪次停满 0.3 秒，也存进去了
    await w.evaluate(async () => { const a = document.querySelector('textarea'); a.focus(); for (let i = 0; i < 90; i++) { a.value += '字'; a.dispatchEvent(new Event('input')); await new Promise(r => requestAnimationFrame(r)); } });
    assert.match(await doc(), /甲字{10,}/, '打着字就存过');
    // 最后几个字刚打完就刷新：补得回来
    await w.evaluate(() => { const a = document.querySelector('textarea'); a.value += '末尾这句'; a.dispatchEvent(new Event('input')); window.top.__old = 1; window.top.location.reload(); });
    // 等换成新载入的那一页，别点在旧页上
    await page.waitForFunction(i => !window.__old && window.catboxOutbox?.docs(window.catboxOutbox.uidOf(i)).length === 1, id);
    w = await openWrite();
    await w.waitForFunction(() => document.querySelector('textarea').value.endsWith('末尾这句'));
    await page.waitForFunction(i => window.catboxOutbox.docs(window.catboxOutbox.uidOf(i))[0].text.endsWith('末尾这句'), id);
    // 正写着时连上、交完了：页面还在
    await w.evaluate(() => { const a = document.querySelector('textarea'); a.focus(); a.value += '。'; a.dispatchEvent(new Event('input')); });
    await page.waitForFunction(i => window.catboxOutbox.docs(window.catboxOutbox.uidOf(i))[0].text.endsWith('。'), id);
    block = false;
    await page.evaluate(() => window.catboxOutbox.flush());
    await page.waitForFunction(i => { const d = window.catboxOutbox.docs(window.catboxOutbox.uidOf(i))[0]; return d.text === d.base.text && !d.sent; }, id);
    await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
    assert.equal(await page.$eval('#tabs [aria-selected="true"]', b => b.dataset.tkey), 'write', '交完了也不收，能接着写');
    assert.ok(await w.$('textarea'), '还是同一页，字接着写');
  } finally { await page.unrouteAll({ behavior: 'ignoreErrors' }).catch(() => {}); await ctx.close(); box.server.closeAllConnections?.(); await new Promise(r => box.server.close(r)); await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});

test('上次打开某一页时外壳卡死了：这次不自动回去、说一声；平常的照旧回到上次那页', { timeout: 60000, skip }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-trial-')), home = path.join(top, 'home'), dir = path.join(top, 'a');
  await mkdir(path.join(dir, '.catbox'), { recursive: true }); await mkdir(home);
  await writeFile(path.join(dir, 'p.html'), '<!doctype html><p>页</p>');
  await writeFile(path.join(dir, '.catbox', 'chat.json'), JSON.stringify({ id: 'a', name: '甲', tabs: [{ id: 'p', name: '页', file: 'p.html' }] }));
  await writeFile(path.join(home, 'roots.json'), JSON.stringify([{ id: 'a', dir }]));
  const box = createCatbox({ home, selfDir: plat, catboxDir: path.join(top, 'nest'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${box.server.address().port}`, ctx = await browser.newContext({ viewport: { width: 1200, height: 800 } }), page = await ctx.newPage();
  const now = () => page.$eval('#tabs [aria-selected="true"] .tlabel', b => b.textContent);
  try {
    await page.goto(base);
    await page.click('.node[data-id="a"] button.name');
    await page.click('#tabs button:has-text("页")');
    await page.reload(); await page.waitForSelector('#tabs [aria-selected="true"]');
    await page.waitForFunction(() => document.querySelector('.node[aria-current="true"]')?.dataset.id === 'a');
    assert.equal(await now(), '页', '平常：回到上次那页');
    const mark = await page.evaluate(() => localStorage.getItem('catbox.tabTrial'));
    assert.match(mark, /^"a\|/, '回去时记了一笔');
    // 没来得及划掉就没了：新开一页，带着那笔
    const next = await ctx.newPage();
    await next.addInitScript(m => localStorage.setItem('catbox.tabTrial', m), mark);
    await next.goto(base); await next.waitForSelector('#tabs [aria-selected="true"]');
    await next.waitForFunction(() => document.querySelector('.node[aria-current="true"]')?.dataset.id === 'a');
    assert.equal(await next.$eval('#tabs [aria-selected="true"]', b => b.dataset.tkey), 'settings');
    await next.waitForFunction(() => /卡住了/.test(document.getElementById('offbar-text').textContent));
  } finally { await ctx.close(); box.server.closeAllConnections?.(); await new Promise(r => box.server.close(r)); await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});
