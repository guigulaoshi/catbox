// 左栏搜索匹配对话和上级，展开收起的分支；回车打开第一个，Esc 清空。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCatbox } from '../server.mjs';
import { holdRoute, openBrowser } from './_browser.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const browser = await openBrowser();
test.after(() => browser?.close());

test('左栏搜索：过滤、标字、展开收起的分支；回车打开、Esc 清空、没结果说一声', { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-tsearch-'));
  const home = path.join(top, 'home');
  const chat = async (dir, j) => { await mkdir(path.join(dir, '.catbox'), { recursive: true }); await writeFile(path.join(dir, '.catbox', 'chat.json'), JSON.stringify(j)); };
  await chat(path.join(top, 'life'), { id: 'life', name: '生活' });
  await chat(path.join(top, 'life', 'a'), { id: 'a', name: '海边旅行' });
  await chat(path.join(top, 'life', 'b'), { id: 'b', name: '山里旅行' });
  await chat(path.join(top, 'work'), { id: 'work', name: 'Weekly Notes' });
  await chat(path.join(top, 'old'), { id: 'old', name: '旧的旅行' });
  await mkdir(home, { recursive: true });
  await writeFile(path.join(home, 'roots.json'), JSON.stringify(['life', 'work', 'old'].map(id => ({ id, dir: path.join(top, id) }))));
  await writeFile(path.join(home, 'hidden.json'), JSON.stringify({ ids: ['old'] }));
  const box = createCatbox({ home, selfDir: plat, catboxDir: path.join(top, 'nest'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const rows = () => page.$$eval('#tree .node', l => l.map(e => e.dataset.id));
  try {
    await page.goto(`http://127.0.0.1:${box.server.address().port}/`);
    await page.waitForSelector('.node[data-id="life.a"]');
    // 新对话、搜索、归档排成一行；左栏拖到最窄、换成手机宽，都不折行、不挤出去，搜索框还能打字
    for (const [w, left] of [[1280, 0], [1280, 150], [390, 0]]) {
      await page.setViewportSize({ width: w, height: 800 });
      const got = await page.evaluate(left => {
        document.documentElement.style.setProperty('--left', left ? `${left}px` : ''); if (!left) document.documentElement.style.removeProperty('--left');
        const bar = document.querySelector('.leftfoot'), b = bar.getBoundingClientRect(), parts = [...bar.children].map(e => [e.id || e.className, e.getBoundingClientRect()]);
        return { ids: parts.map(x => x[0]), row: parts.every(([, r]) => r.top >= b.top && r.bottom <= b.bottom + 1 && r.left >= b.left - 1 && r.right <= b.right + 1), input: document.querySelector('#treeq').getBoundingClientRect().width, height: b.height };
      }, left);
      assert.deepEqual(got.ids, ['addroot', 'leftsearch', 'recycle']);
      assert.ok(got.row && got.input >= 40 && got.height < 60, `${w}/${left}：${JSON.stringify(got)}`);
    }
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.click('.node[data-id="old"] .name', { button: 'right' });
    assert.ok((await page.locator('#menu button:visible').allInnerTexts()).includes('归档'));
    assert.ok(!(await page.locator('#menu button:visible').allInnerTexts()).includes('隐藏'));
    await page.press('body', 'Escape');
    // 收起「生活」：点右边的小箭头
    await page.click('.node[data-id="life"] .caret');
    await page.waitForFunction(() => !document.querySelector('.node[data-id="life.a"]'));
    assert.deepEqual(await rows(), ['life', 'work', 'old'], '折叠只影响选中的分支');

    await page.fill('#treeq', '旅行');
    await page.waitForFunction(() => document.querySelector('.node[data-id="life.a"]'));
    assert.deepEqual(await rows(), ['life', 'life.a', 'life.b', 'old'], '只留对上的和上级，收起的展开');
    assert.equal(await page.$eval('.node[data-id="life.a"] mark', e => e.textContent), '旅行', '对上的字标出来');

    await page.fill('#treeq', 'weekly');
    await page.waitForFunction(() => document.querySelectorAll('#tree .node').length === 1);
    assert.deepEqual(await rows(), ['work'], '不分大小写');

    await page.fill('#treeq', '没有这个');
    await page.waitForSelector('#tree .noresult');

    await page.fill('#treeq', '山里');
    await page.press('#treeq', 'Enter');
    await page.waitForFunction(() => document.querySelector('.node[data-id="life.b"]')?.getAttribute('aria-current') === 'true');

    await page.press('#treeq', 'Escape');
    await page.waitForFunction(() => document.querySelector('#treeq').value === '');
    assert.ok((await rows()).includes('old'), '清空后还原列表');
    await page.press('#treeq', 'Escape');
    assert.ok(await page.$eval('#treeq-x', e => e.hidden), '清空后再按一次退出搜索，叉子收起');
  } finally {
    await page.close();
    box.server.closeAllConnections?.(); box.server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

// 左栏底下那一行：有无痕对话、归档有两位数，是最挤的时候
const footBox = async (opt, run) => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-tfoot-')), home = path.join(top, 'home'), roots = [];
  await mkdir(home, { recursive: true });
  for (const id of opt.chats || []) { const dir = path.join(top, id); await mkdir(path.join(dir, '.catbox'), { recursive: true }); await writeFile(path.join(dir, '.catbox', 'chat.json'), JSON.stringify({ id, name: id, ...(id === 'priv' ? { hidden: true } : {}) })); roots.push({ id, dir }); }
  await writeFile(path.join(home, 'roots.json'), JSON.stringify(roots));
  const box = createCatbox({ home, selfDir: plat, chatsDir: path.join(top, 'chats'), catboxDir: path.join(top, 'nest'), templatesDir: path.join(top, 'none'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, ...opt.ctx }), page = await ctx.newPage();
  try {
    if (opt.trash) await page.route('**/api/trash', r => r.fulfill({ json: { items: Array.from({ length: opt.trash }, (_, i) => ({ id: `t${i}`, name: 'x' })) } }));
    await run(page, `http://127.0.0.1:${box.server.address().port}/?lang=${opt.lang || 'zh'}`);
  } finally { await ctx.close(); box.server.closeAllConnections?.(); await new Promise(r => box.server.close(r)); await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
};
const skip = browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）';

test('左栏底下那一行最挤的时候：点进搜索、打了字，输入框都够宽；叉子一点就中，别的钮回得来，键盘走得到', { skip }, () => footBox({ chats: ['one', 'priv'], trash: 12 }, async (page, url) => {
  await page.goto(url); await page.waitForSelector('.node[data-id="one"]'); await page.waitForFunction(() => document.getElementById('recycle-n').textContent === '12');
  assert.equal(await page.getAttribute('#recycle', 'aria-label'), '归档，12 条');
  assert.match(await page.getAttribute('#toggle-hidden', 'aria-label'), /无痕对话/);
  const look = () => page.evaluate(() => { const at = s => document.querySelector(s).getBoundingClientRect(), b = at('.leftfoot'), q = at('#treeq'), seen = [...document.querySelectorAll('.leftfoot > button, .leftsearch button:not([hidden])')].filter(e => e.getBoundingClientRect().width); return { input: q.width, out: seen.filter(e => { const r = e.getBoundingClientRect(); return r.left < b.left - 1 || r.right > b.right + 1 || r.bottom > b.bottom + 1; }).length, seen: seen.map(e => e.id), x: at('#treeq-x').right <= b.right + 1 }; });
  for (const [w, left, least] of [[1280, 150, 70], [1280, 232, 150], [390, 0, 300]]) {
    await page.setViewportSize({ width: w, height: 800 });
    await page.evaluate(left => (left ? document.documentElement.style.setProperty('--left', `${left}px`) : document.documentElement.style.removeProperty('--left')), left);
    if (w === 390) await page.evaluate(() => { const c = document.getElementById('cols'); c.scrollTo({ left: 0, behavior: 'instant' }); });
    const all = ['addroot', 'toggle-hidden', 'recycle'], idle = await look();
    assert.deepEqual([idle.seen, idle.out], [all, 0], `${w}/${left}`);
    // 点放大镜那块也算点搜索：窄的时候输入框只剩一小截
    await page.click('.leftsearch > svg');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'treeq');
    const on = await look(); assert.ok(on.input >= least && on.seen.join() === 'treeq-x', JSON.stringify(on));
    await page.keyboard.type('on');
    const typed = await look(); assert.ok(typed.input >= least && typed.x && !typed.out, `${w}/${left}：${JSON.stringify(typed)}`); assert.deepEqual(typed.seen, ['treeq-x']);
    await page.click('#treeq-x');
    assert.deepEqual(await page.evaluate(() => [document.getElementById('treeq').value, document.activeElement.id]), ['', 'treeq']);
    // 没字时再点叉子：退出搜索，别的钮都回来
    await page.click('#treeq-x');
    assert.deepEqual([await page.evaluate(() => document.activeElement.id), (await look()).seen], ['', all]);
    // 键盘往下走：收着的钮走到了就露出来
    await page.focus('#treeq'); await page.keyboard.press('Tab');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'toggle-hidden');
    assert.deepEqual((await look()).seen, all);
    await page.evaluate(() => document.activeElement.blur());
  }
  await page.click('#recycle'); await page.waitForSelector('#popup[open]');
}));

test('左栏底下那一行在触屏上：每个钮至少 44px，打了字叉子也是；英文的读屏名带个数', { skip }, () => footBox({ chats: ['one', 'priv'], trash: 12, lang: 'en', ctx: { viewport: { width: 1180, height: 820 }, hasTouch: true, isMobile: true } }, async (page, url) => {
  await page.addInitScript(() => localStorage.setItem('catbox.widths', JSON.stringify({ left: 150 })));
  await page.goto(url); await page.waitForSelector('.node[data-id="one"]'); await page.waitForFunction(() => document.getElementById('recycle').getAttribute('aria-label') === 'Archive, 12');
  const sizes = sel => page.$$eval(sel, l => l.map(e => { const r = e.getBoundingClientRect(); return [r.width, r.height]; }));
  const ok = l => l.length && l.every(([w, h]) => w >= 44 && h >= 44);
  const idle = await sizes('.leftfoot > button'); assert.ok(idle.length === 3 && ok(idle), JSON.stringify(idle));
  const [[w]] = await sizes('.leftsearch'), [bar] = await sizes('.leftfoot'); assert.ok(w >= 40 && bar[0] >= 180, `搜索还剩 ${w}，整行 ${bar[0]}`);
  await page.tap('.leftsearch > svg'); await page.keyboard.type('on');
  const x = await sizes('#treeq-x'); assert.ok(ok(x), JSON.stringify(x));
}));

test('左栏还没取到时不露「新对话」，取到了才有；一段对话都没有时说一声', { skip }, () => footBox({}, async (page, url) => {
  const { ready, release } = holdRoute(page, '**/api/tree'); await ready;
  await page.goto(url); await page.waitForSelector('#tree .cb-loading');
  assert.equal(await page.isVisible('#addroot'), false);
  release();
  await page.waitForSelector('#addroot');
  assert.equal(await page.innerText('#tree .noresult'), '还没有对话');
}));

test('搜着时新建对话：清掉搜索，新建的看得见', { skip }, () => footBox({ chats: ['one'] }, async (page, url) => {
  await page.goto(url); await page.waitForSelector('.node[data-id="one"]');
  await page.fill('#treeq', 'one'); await page.waitForFunction(() => document.querySelector('.node mark'));
  await page.focus('#recycle'); await page.keyboard.press('Shift+Tab'); await page.keyboard.press('Shift+Tab'); await page.keyboard.press('Shift+Tab');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'addroot');
  assert.ok((await page.locator('#addroot').boundingBox()).width >= 34, '打着字时用键盘走到的钮要露出来');
  await page.keyboard.press('Enter'); await page.waitForSelector('#ask[open]:not(:has(.cb-loading))');
  await page.fill('#ask-name', 'fresh'); await page.keyboard.press('Enter');
  await page.waitForFunction(() => [...document.querySelectorAll('.node .label')].some(e => e.textContent === 'fresh'));
  assert.equal(await page.inputValue('#treeq'), '');
}));

test('左栏一次都没取到（/api/tree 一直出错）：不留一片空白，说没取到、给重试，点了取到就画出来', { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-tfail-'));
  const home = path.join(top, 'home');
  await mkdir(path.join(top, 'life', '.catbox'), { recursive: true });
  await writeFile(path.join(top, 'life', '.catbox', 'chat.json'), JSON.stringify({ id: 'life', name: '生活' }));
  await mkdir(home, { recursive: true });
  await writeFile(path.join(home, 'roots.json'), JSON.stringify([{ id: 'life', dir: path.join(top, 'life') }]));
  const box = createCatbox({ home, selfDir: plat, catboxDir: path.join(top, 'nest'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  try {
    let broken = true;
    await page.route('**/api/tree', r => (broken ? r.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"坏了"}' }) : r.continue()));
    await page.goto(`http://127.0.0.1:${box.server.address().port}/`);
    await page.waitForSelector('#tree .treefail button');
    broken = false;
    await page.click('#tree .treefail button');
    await page.waitForSelector('.node[data-id="life"]');
    assert.equal(await page.$$eval('#tree .treefail', l => l.length), 0, '取到了就不再说没取到');
  } finally {
    await page.close();
    box.server.closeAllConnections?.(); box.server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
