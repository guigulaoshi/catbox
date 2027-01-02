// 归档页在手机上：名字长的不被截成一样的几个字，「本地还留几天」整句看得见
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

test('手机上的归档页：长名字折行显示全，「本地还留几天」不被截掉', { timeout: 60000, skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-trash-ui-'));
  const home = path.join(top, 'home'), box = path.join(top, 'box');
  await mkdir(home, { recursive: true }); await mkdir(path.join(box, '.catbox'), { recursive: true });
  await writeFile(path.join(box, '.catbox', 'chat.json'), JSON.stringify({ id: 'box', name: '箱子' }));
  await writeFile(path.join(home, 'roots.json'), JSON.stringify([{ id: 'box', dir: box }]));
  const cb = createCatbox({ home, selfDir: plat, catboxDir: path.join(top, 'nest'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => cb.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${cb.server.address().port}`;
  const post = (u, b) => fetch(base + u, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' }, body: JSON.stringify(b) }).then(r => r.json());
  const page = await browser.newPage({ viewport: { width: 360, height: 780 } });
  try {
    for (const tail of ['第一周', '第二周']) { const a = await post('/api/tree/add', { parent: 'box', name: `二零二六年十二月的视频选题与拍摄安排${tail}` }); await post('/api/tree/remove', { id: a.id }); }
    await page.goto(`${base}/raw/catbox/tabs/trash/index.html`);
    await page.waitForSelector('.item .what b');
    const rows = await page.$$eval('.item .what', ws => ws.map(w => ({ name: w.querySelector('b').innerText, cut: [...w.children].some(c => c.scrollWidth > c.clientWidth + 1 || c.scrollHeight > c.clientHeight + 1), meta: w.querySelector('small').innerText })));
    assert.deepEqual(rows.map(r => r.cut), [false, false], JSON.stringify(rows));
    assert.ok(rows.every(r => /本地还留 \d+ 天/.test(r.meta)), JSON.stringify(rows));
    assert.equal(await page.evaluate(() => document.scrollingElement.scrollWidth), 360);
  } finally {
    await page.close();
    cb.server.closeAllConnections?.(); cb.server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('归档确认点了「不再提醒」后，在归档页勾上「归档前先问一声」又会问', { timeout: 60000, skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-askagain-'));
  const home = path.join(top, 'home');
  await mkdir(home, { recursive: true });
  for (const id of ['a', 'b', 'c']) { await mkdir(path.join(top, id, '.catbox'), { recursive: true }); await writeFile(path.join(top, id, '.catbox', 'chat.json'), JSON.stringify({ id, name: `对话${id}` })); }
  await writeFile(path.join(home, 'roots.json'), JSON.stringify(['a', 'b', 'c'].map(id => ({ id, dir: path.join(top, id) }))));
  const cb = createCatbox({ home, selfDir: plat, catboxDir: path.join(top, 'nest'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => cb.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${cb.server.address().port}`;
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage();
  const drop = async id => {
    await page.click(`.node[data-id="${id}"] button.name`, { button: 'right' });
    await page.waitForSelector('#drop', { state: 'visible' });
    await page.click('#drop');
  };
  try {
    await page.goto(`${base}/`);
    await page.waitForSelector('.node[data-id="c"]');
    await drop('a');
    await page.waitForSelector('#notice[open] #notice-yes');
    await page.check('#notice-check');
    await page.click('#notice-yes');
    await page.waitForFunction(() => !document.querySelector('.node[data-id="a"]'));
    await drop('b');
    await page.waitForFunction(() => !document.querySelector('.node[data-id="b"]'));
    assert.equal(await page.$eval('#notice', d => d.open), false, '点过不再提醒就直接归档');

    const trash = await ctx.newPage();
    await trash.goto(`${base}/raw/catbox/tabs/trash/index.html`);
    await trash.waitForSelector('#askfirst');
    assert.equal(await trash.isChecked('#askfirst'), false, '现在是不问');
    await trash.check('#askfirst');
    await trash.reload(); await trash.waitForSelector('#askfirst');
    assert.equal(await trash.isChecked('#askfirst'), true, '勾上记住了');
    await trash.close();

    await drop('c');
    await page.waitForSelector('#notice[open] #notice-yes');
    assert.equal(await page.isChecked('#notice-check'), false);
  } finally {
    await ctx.close();
    cb.server.closeAllConnections?.(); cb.server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('存储页与归档页：首次加载断网/502 显示友好提示不留白，存储页用户对话名与文件名标 translate=no', { skip: browser ? false : '这台机器没装 Playwright' }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-inv-off-'));
  const home = path.join(top, 'runtime'), nest = path.join(top, 'chats', '猫窝');
  await mkdir(home, { recursive: true });
  await mkdir(path.join(nest, '.catbox'), { recursive: true });
  const cb = createCatbox({ home, selfDir: plat, catboxDir: nest, agentOptions: { models: async () => ({}) } });
  await new Promise(r => cb.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${cb.server.address().port}`;
  const page = await browser.newPage({ viewport: { width: 900, height: 700 } });
  try {
    await page.route('**/api/inventory*', r => r.fulfill({ status: 502, contentType: 'text/html', body: '<html>Bad Gateway</html>' }));
    await page.goto(`${base}/raw/catbox/tabs/inventory/storage.html?lang=zh`);
    await page.waitForSelector('#body .wait');
    assert.match(await page.textContent('#body .wait'), /没连上，稍后再试/);

    await page.unrouteAll();
    await page.route('**/api/inventory*', r => r.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify({
        disk: { total: 1000, free: 500 },
        sections: [{ owner: '旅行规划', size: 2048, groups: [{ name: '文件', size: 2048, items: [{ name: '行程.pdf', path: '/tmp/a', size: 2048 }] }] }],
      }),
    }));
    await page.goto(`${base}/raw/catbox/tabs/inventory/storage.html?lang=en`);
    await page.waitForSelector('h2.owner span');
    assert.equal(await page.$eval('h2.owner span', e => e.translate), false, '自定义对话名标 translate=no');
    assert.equal(await page.$eval('.what b', e => e.translate), false, '文件名标 translate=no');

    await page.unrouteAll();
    await page.route('**/api/trash', r => r.fulfill({ status: 502, contentType: 'text/html', body: '<html>Bad Gateway</html>' }));
    await page.goto(`${base}/raw/catbox/tabs/trash/index.html?lang=zh`);
    await page.waitForSelector('#list .empty');
    assert.match(await page.textContent('#list .empty'), /没连上，稍后再试/);
  } finally {
    await page.close();
    cb.server.closeAllConnections?.(); cb.server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('归档页从本地删：先查备份，没备份过、只有旧的、没查成的写明后果等用户定；删完不说「只在备份里有」', { timeout: 60000, skip: browser ? false : '这台机器没装 Playwright' }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-trash-look-')), home = path.join(top, 'home');
  await mkdir(home, { recursive: true });
  const cb = createCatbox({ home, selfDir: plat, catboxDir: path.join(top, 'nest'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => cb.server.listen(0, '127.0.0.1', r));
  const page = await browser.newPage({ viewport: { width: 360, height: 780 } });
  const at = new Date(2026, 5, 2, 9, 5).getTime(), base = { at, until: at + 1, moved: true, from: '/x', count: 1 };
  let items = [], answer = {}, purged = 0;
  try {
    await page.route('**/api/trash', r => r.fulfill({ json: { days: 30, items } }));
    await page.route('**/api/trash/check', r => r.fulfill(answer));
    await page.route('**/api/trash/purge', r => { purged++; items = [{ ...base, tid: 't', id: 'a', name: '甲', gone: 1, saved: 'none', canFetch: false }]; return r.fulfill({ json: { ok: true } }); });
    for (const [reply, said] of [[{ json: { state: 'old', at } }, /备份里只有 6月2日 09:05 的，之后改的找不回来/], [{ status: 502, body: '' }, /没查到备份里有没有/], [{ json: { state: 'none' } }, /还没备份过，删了找不回来/]]) {
      answer = reply; items = [{ ...base, tid: 't', id: 'a', name: '甲', gone: 0 }];
      await page.goto(`http://127.0.0.1:${cb.server.address().port}/raw/catbox/tabs/trash/index.html?lang=zh`);
      await page.click('.item button.danger');
      await page.waitForSelector('.item .what .err');
      assert.match(await page.textContent('.item .what .err'), said); assert.equal(await page.textContent('.item button.danger'), '确认从本地删除'); assert.equal(purged, 0, '等用户定');
    }
    await page.click('.item button.danger.sure');
    await page.waitForSelector('.item.gone');
    assert.match(await page.textContent('.item.gone .what'), /没备份过，找不回来/); assert.equal(await page.locator('.item button.main').count(), 0);
    items = ['full', ''].map((saved, i) => ({ ...base, tid: `g${i}`, id: `g${i}`, name: '乙', gone: 1, canFetch: true, ...(saved ? { saved } : {}) }));
    await page.reload(); await page.waitForSelector('.item.gone');
    const said = await page.$$eval('.item.gone small:first-of-type', xs => xs.map(x => x.textContent));
    assert.match(said[0], /只在备份里有/); assert.match(said[1], /备份里有的话能取回/, '以前删的没记下有没有，不打包票');
  } finally {
    await page.close();
    cb.server.closeAllConnections?.(); cb.server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
