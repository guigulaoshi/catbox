// 设置页版式：整列靠左、随右栏变宽到上限为止，区块都占满整列；写了 hidden 的（「添加备用模型」那一块）真藏起来。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCatbox } from '../server.mjs';
import { openBrowser } from './_browser.mjs';
import { until } from './_until.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const browser = await openBrowser();
test.after(() => browser?.close());

test('设置 › Agent：复选框启停对话模型，展示安装与发行版本', { skip: !browser }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-agent-settings-'));
  const home = path.join(top, 'home');
  await mkdir(home, { recursive: true });
  const claude = {
    current: '2.1.337', latest: '2.1.354', installedAt: Date.now() - 5 * 86400e3, canUpdate: true, models: { opus: 'Opus 5.5', fable: 'Fable 5.2' },
  };
  const cache = () => writeFile(path.join(home, 'agent-versions.json'), JSON.stringify({ agents: { claude } }));
  await cache();
  const box = createCatbox({ home, selfDir: plat, catboxDir: path.join(top, 'nest'), templatesDir: path.join(top, 'templates'), agentOptions: { has: a => a.id === 'claude', models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  page.setDefaultTimeout(8000);
  try {
    const url = `http://127.0.0.1:${box.server.address().port}/raw/catbox/tabs/settings/index.html?lang=zh#agent`;
    await page.goto(url);
    const opus = page.getByRole('checkbox', { name: 'Opus 5.5' }), using = page.locator('#chat-models .ag-who small');
    // 一家一行，收着时名字下面写着在用哪几个；点开才是版本和勾选，刷新后照旧开着
    await using.waitFor(); assert.match(await using.textContent(), /^Fable 5\.2、Opus 5\.5/); assert.equal(await opus.isVisible(), false);
    await page.click('#chat-models .ag-head');
    await opus.waitFor();
    assert.equal(await opus.evaluate(input => input.tagName + ':' + input.type), 'INPUT:checkbox');
    assert.equal(await opus.isChecked(), true);
    const saved = page.waitForResponse(r => r.url().endsWith('/api/agents/models') && r.request().method() === 'POST');
    await opus.press('Space');
    assert.deepEqual((await (await saved).json()).hidden, ['claude:opus']);
    await page.reload();
    await opus.waitFor();
    assert.equal(await opus.isChecked(), false);
    assert.equal(await page.getByRole('checkbox', { name: 'Fable 5.2' }).isChecked(), true);
    assert.doesNotMatch(await using.textContent(), /Opus/);
    const facts = page.locator('[data-agent-version="claude"]'), update = page.locator('#chat-models .ag-head').getByRole('button', { name: '更新', exact: true });
    await update.waitFor();
    assert.equal(await update.getAttribute('title'), '有新版 2.1.354');
    // 点更新不顺带把这一行收起来
    await page.route('**/api/agents/update', r => (r.request().method() === 'POST' ? r.fulfill({ json: { ok: true } }) : r.continue()));
    await update.click(); assert.equal(await page.$eval('#chat-models .ag', d => d.open), true); await update.waitFor();
    assert.deepEqual(await page.locator('[data-agent-version="claude"] .ag-version-value').allTextContents(), ['2.1.337', '2.1.354', '5天前']);
    assert.equal(await page.getByRole('button', { name: /全选|仅留默认/ }).count(), 0);
    assert.doesNotMatch(await page.locator('#chat-models .ag-head').textContent(), /\b\d+\/\d+\b/);

    Object.assign(claude, { current: claude.latest, canUpdate: false });
    await cache();
    await page.reload();
    await facts.getByText('已是最新', { exact: true }).waitFor();
    assert.equal(await page.locator('#chat-models .ag-head button').count(), 0);
  } finally {
    await page.close();
    box.server.closeAllConnections?.(); box.server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('设置页：存储旁边写一共占多大；备用模型那块只在「换备用模型」时出现；滑条、统计格和列表一样宽，跟着右栏变', { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-settings-'));
  const home = path.join(top, 'home');
  await mkdir(home, { recursive: true });
  await writeFile(path.join(home, 'roots.json'), '[]');
  await writeFile(path.join(home, 'agents.json'), JSON.stringify({ onLimit: { mode: 'wait', fallbacks: [] } }));
  const box = createCatbox({ home, selfDir: plat, catboxDir: path.join(top, 'nest'), templatesDir: path.join(top, 'templates'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const page = await browser.newPage({ viewport: { width: 700, height: 900 } });
  try {
    await page.route('**/api/inventory?id=catbox', r => r.fulfill({ contentType: 'application/json', body: JSON.stringify({ sections: [{ size: 1610612736 }, { size: 536870912 }] }) }));
    await page.goto(`http://127.0.0.1:${box.server.address().port}/raw/catbox/tabs/settings/index.html?lang=zh`);
    await page.waitForFunction(() => document.getElementById('storage-size').textContent);
    assert.equal(await page.textContent('#storage-size'), '2.0 GB', '存储旁边写着一共占多大');
    assert.equal(await page.$eval('#storage-open', b => b.textContent), '查看', '数字在按钮外面');
    await page.click('#subtabs > :nth-child(2)');
    await page.waitForSelector('#limit-modes .pill');
    const shown = () => page.$eval('#limit-backups', e => getComputedStyle(e).display !== 'none');
    assert.equal(await shown(), false, '「等恢复后接着做」时不显示备用模型');
    await page.click('#limit-modes .pill:nth-child(3)');
    await page.waitForFunction(() => !document.getElementById('limit-backups').hidden);
    assert.equal(await shown(), true, '「换备用模型」时显示');

    const width = sel => page.$eval(sel, e => Math.round(e.getBoundingClientRect().width));
    const col = await width('#pane-agent');
    // 上下文窗口：「默认」不露滑条，选「自定」才出来、占满那个框；再选「默认」收回去
    assert.equal(await page.isVisible('#windows'), false);
    await page.click('#winmode .pill:nth-child(2)'); await page.waitForSelector('#windows:visible');
    assert.deepEqual([await width('.winrow'), await width('#pane-agent .gen-group')], [col - 2, col], '上下文窗口滑条占满整列');
    await page.click('#winmode .pill:nth-child(1)'); await page.waitForSelector('#windows', { state: 'hidden' });
    // 说明只在问号里：点开一张小气泡，不出屏幕；页面上没有大段说明
    for (const tip of await page.locator('#pane-agent .tip:visible').all()) {
      await tip.click(); const b = await page.$eval('.tip-pop:popover-open', p => { const x = p.getBoundingClientRect(); return { n: p.textContent.length, fits: x.left >= 0 && x.right <= innerWidth && x.top >= 0 && x.bottom <= innerHeight }; });
      assert.ok(b.n > 10 && b.fits, JSON.stringify(b)); await page.keyboard.press('Escape'); await page.waitForFunction(() => !document.querySelector('.tip-pop:popover-open'));
    }
    await page.click('#subtabs > :nth-child(4)');
    await page.waitForSelector('.bk-stats');
    assert.equal(await width('.bk-stats'), await width('#pane-data'), '数据页统计格占满整列');
    // 手机上英文：「额度用完时」三个选项都在屏幕里，不切掉最后一个
    await page.setViewportSize({ width: 360, height: 740 });
    await page.goto(`http://127.0.0.1:${box.server.address().port}/raw/catbox/tabs/settings/index.html?lang=en`);
    await page.click('#subtabs > :nth-child(2)');
    await page.waitForSelector('#limit-modes .pill');
    const cut = await page.$$eval('#limit-modes .pill', l => l.filter(b => { const r = b.getBoundingClientRect(), box = b.parentElement.getBoundingClientRect(); return r.right > Math.min(innerWidth, box.right) + 1; }).map(b => b.textContent));
    assert.deepEqual(cut, [], '选项被切掉了');
    assert.equal(await page.$$eval('#limit-modes .pill', l => new Set(l.map(b => Math.round(b.getBoundingClientRect().top))).size), 1, '三个排在一行');
    // 选中的那道黄线整条画得出来：不伸出会被裁掉的框
    for (const url of ['settings/index.html', 'context/index.html?id=catbox']) {
      await page.goto(`http://127.0.0.1:${box.server.address().port}/raw/catbox/tabs/${url}`); await page.waitForSelector('#subtabs [aria-selected="true"]');
      assert.deepEqual(await page.$eval('#subtabs [aria-selected="true"]', b => { const s = getComputedStyle(b, '::after'), bar = b.parentElement; return [s.height, parseFloat(s.bottom) >= 0, b.getBoundingClientRect().bottom <= bar.getBoundingClientRect().top + bar.clientTop + bar.clientHeight + .5]; }), ['2px', true, true], url);
    }
    // 没选备份存哪：那句点得动，直接到「连接 › 备份与仓库」
    await page.goto(`http://127.0.0.1:${box.server.address().port}/raw/catbox/tabs/settings/index.html?lang=zh`);
    await page.click('#subtabs > :nth-child(4)'); await page.click('.bk-go');
    await page.waitForFunction(() => !document.getElementById('pane-conn').hidden && document.getElementById('sec-backup').getBoundingClientRect().top < innerHeight);
    // 「存储」弹窗里内容左右留白一样宽
    await page.setViewportSize({ width: 880, height: 620 });
    await page.goto(`http://127.0.0.1:${box.server.address().port}/raw/catbox/tabs/inventory/storage.html?id=catbox`); await page.waitForSelector('main');
    assert.ok(await page.$eval('main', m => { const r = m.getBoundingClientRect(); return Math.abs(r.left - (document.documentElement.clientWidth - r.right)) <= 1 && r.width >= 850; }), '存储页偏在一边');
  } finally {
    await page.close();
    box.server.closeAllConnections?.(); box.server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('设置页：Agent 和存储取得慢时，皮肤语言先出来，慢的那几块转圈，取到了换成内容', { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-settings-'));
  const home = path.join(top, 'home');
  await mkdir(home, { recursive: true });
  await writeFile(path.join(home, 'roots.json'), '[]');
  const box = createCatbox({ home, selfDir: plat, catboxDir: path.join(top, 'nest'), templatesDir: path.join(top, 'templates'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const page = await browser.newPage({ viewport: { width: 700, height: 900 } });
  let release;
  const gate = new Promise(r => { release = r; });
  try {
    await page.route('**/api/agents/models', async r => { await gate; await r.continue(); });
    await page.route('**/api/inventory?id=catbox', async r => { await gate; await r.fulfill({ contentType: 'application/json', body: JSON.stringify({ sections: [{ size: 1073741824 }] }) }); });
    await page.goto(`http://127.0.0.1:${box.server.address().port}/raw/catbox/tabs/settings/index.html?lang=zh`);
    await page.waitForSelector('#langs .pill[aria-checked="true"]', { timeout: 10000 });
    const waiting = () => page.evaluate(() => ['storage-size', 'pane-agent', 'integrations', 'connections'].filter(id => document.getElementById(id).dataset.wait));
    assert.deepEqual(await waiting(), ['storage-size', 'pane-agent', 'integrations', 'connections'], '慢的几块在转圈');
    assert.ok(await page.$eval('#storage-size .cb-loading.inline', e => e.checkVisibility()), '存储那里看得见转圈');
    release();
    await page.waitForFunction(() => document.getElementById('storage-size').textContent === '1.0 GB' && !document.getElementById('pane-agent').dataset.wait, null, { timeout: 10000 });
    assert.deepEqual(await waiting(), [], '取到了都不转了');
  } finally {
    release();
    await page.close();
    box.server.closeAllConnections?.(); box.server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('设置页：重新扫描完（inventory 事件）存储数字跟着变，不用重开页面', { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-settings-'));
  const home = path.join(top, 'home');
  await mkdir(home, { recursive: true });
  await writeFile(path.join(home, 'roots.json'), '[]');
  const box = createCatbox({ home, selfDir: plat, catboxDir: path.join(top, 'nest'), templatesDir: path.join(top, 'templates'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${box.server.address().port}`;
  const page = await browser.newPage({ viewport: { width: 700, height: 900 } });
  let size = 1073741824;
  try {
    await page.route('**/api/inventory?id=catbox', r => r.fulfill({ contentType: 'application/json', body: JSON.stringify({ sections: [{ size }] }) }));
    await page.goto(`${base}/raw/catbox/tabs/settings/index.html?lang=zh`);
    await page.waitForFunction(() => document.getElementById('storage-size').textContent === '1.0 GB', null, { timeout: 10000 });
    size = 3 * 1073741824;
    await fetch(`${base}/api/inventory/scan`, { method: 'POST', headers: { 'X-Catbox': '1' } });
    await page.waitForFunction(() => document.getElementById('storage-size').textContent === '3.0 GB', null, { timeout: 10000 });
  } finally {
    await page.close();
    box.server.closeAllConnections?.(); box.server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('设置 › 连接：配对的设备（https 进来的）跟本机一样有设备、网页版；只有 Google 授权不放（授权完跳回电脑本机地址）', { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-settings-'));
  const home = path.join(top, 'home');
  await mkdir(home, { recursive: true });
  await writeFile(path.join(home, 'roots.json'), '[]');
  const box = createCatbox({ home, selfDir: plat, catboxDir: path.join(top, 'nest'), templatesDir: path.join(top, 'templates'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${box.server.address().port}`;
  const ctx = await browser.newContext({ viewport: { width: 700, height: 900 }, ignoreHTTPSErrors: true });
  try {
    // 假装是从外面 https 进来的：同一套页面和接口，换成 https 的地址
    await ctx.route('https://catbox.test/**', async r => { const u = new URL(r.request().url()); if (u.pathname === '/api/events') return r.abort().catch(() => {}); try { const res = await fetch(base + u.pathname + u.search, { method: r.request().method(), headers: r.request().headers(), body: r.request().postData() || undefined }); await r.fulfill({ status: res.status, headers: Object.fromEntries(res.headers), body: Buffer.from(await res.arrayBuffer()) }); } catch { await r.abort().catch(() => {}); } });
    const acts = async url => {
      const page = await ctx.newPage();
      await page.goto(`${url}/raw/catbox/tabs/settings/index.html?lang=zh`);
      await page.getByText('连接', { exact: true }).first().click();
      await page.waitForFunction(() => document.querySelectorAll('#connections .int-row, #connections [class*=row]').length > 0, null, { timeout: 10000 });
      const got = await page.$$eval('#connections button', b => b.map(x => x.textContent.trim()));
      got.shown = await page.$$eval('#sec-web, #sec-devices', s => s.filter(x => !x.hidden).length);
      await page.close();
      return got;
    };
    const near = await acts(base), far = await acts('https://catbox.test');
    assert.ok(near.includes('授权'), '本机有授权');
    assert.ok(!far.includes('授权'), '配对的设备上没有 Google 授权');
    assert.equal(near.shown, 2); assert.equal(far.shown, 2, '配对的设备上也有设备、网页版');
  } finally {
    await ctx.close();
    box.server.closeAllConnections?.(); box.server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('设置 › 连接：点了授权没成（比如还没有 OAuth 客户端），原因写在那一行下面，不是点了没反应', { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-settings-'));
  const home = path.join(top, 'home');
  await mkdir(home, { recursive: true });
  await writeFile(path.join(home, 'roots.json'), '[]');
  const box = createCatbox({ home, selfDir: plat, catboxDir: path.join(top, 'nest'), templatesDir: path.join(top, 'templates'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const page = await browser.newPage({ viewport: { width: 700, height: 900 } });
  try {
    await page.route('**/api/connections/login', r => r.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ error: '缺少 Google OAuth 客户端' }) }));
    await page.goto(`http://127.0.0.1:${box.server.address().port}/raw/catbox/tabs/settings/index.html?lang=zh`);
    await page.getByText('连接', { exact: true }).first().click();
    await page.locator('#connections button', { hasText: '授权' }).first().click();
    await page.waitForSelector('#connections .int-err', { timeout: 5000 });
    assert.equal(await page.textContent('#connections .int-err'), '缺少 Google OAuth 客户端');
    // 再点：等这次的回话处理完（按钮放开就是处理完了，紧接着写错误），再数
    const again = page.waitForResponse(r => r.url().includes('/api/connections/login'));
    await page.locator('#connections button', { hasText: '授权' }).first().click();
    await again;
    await page.waitForFunction(() => [...document.querySelectorAll('#connections button')].some(b => b.textContent === '授权' && !b.disabled));
    assert.equal(await page.locator('#connections .int-err').count(), 1, '再点不叠一串');
  } finally {
    await page.close();
    box.server.closeAllConnections?.(); box.server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('设置 › 连接：Instagram 粘贴钥匙，重画时打到一半的留着，没成写原因，成了收起来显示账号', { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-settings-'));
  const home = path.join(top, 'home');
  await mkdir(home, { recursive: true });
  await writeFile(path.join(home, 'roots.json'), '[]');
  let bad = true;
  const box = createCatbox({ home, selfDir: plat, catboxDir: path.join(top, 'nest'), templatesDir: path.join(top, 'templates'), agentOptions: { models: async () => ({}) },
    fetchImpl: async (u, init) => (String(u).startsWith('https://graph.instagram.com/') ? (bad ? Response.json({ error: { code: 190 } }, { status: 400 }) : Response.json({ user_id: '1', username: 'demo_user' })) : fetch(u, init)) });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${box.server.address().port}`, page = await browser.newPage({ viewport: { width: 390, height: 900 } });
  try {
    await page.goto(`${base}/raw/catbox/tabs/settings/index.html?lang=zh#conn`);
    const row = page.locator('#connections .int-row', { hasText: 'Instagram' }), input = page.locator('#connections input[type=password]');
    await row.getByText('粘贴钥匙', { exact: true }).click();
    await input.fill('x'.repeat(30));
    // 别处来了连接变化：整块重画
    await page.evaluate(() => { document.querySelector('#connections .int-pick').dataset.old = '1'; });
    await fetch(`${base}/api/connections/changed`, { method: 'POST', headers: { 'X-Catbox': '1' } });
    await page.waitForFunction(() => { const p = document.querySelector('#connections .int-pick'); return p && !p.dataset.old; });
    assert.equal(await input.inputValue(), 'x'.repeat(30));
    assert.equal(await page.evaluate(() => document.activeElement?.type), 'password', '重画后焦点还在框里');
    if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}-open.png`, fullPage: true });
    await page.locator('#connections .int-pick').getByText('保存', { exact: true }).click();
    await page.waitForSelector('#connections .int-pick .int-err');
    assert.match(await page.textContent('#connections .int-pick .int-err'), /这把钥匙用不了/);
    assert.equal(await input.inputValue(), 'x'.repeat(30), '没成时不用重新粘贴');
    bad = false;
    await input.press('Enter');
    await row.getByText('@demo_user').waitFor();
    assert.equal(await input.count(), 0);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, '窄屏不横向溢出');
    if (process.env.SHOT) {
      await page.screenshot({ path: `${process.env.SHOT}-done.png`, fullPage: true });
      await fetch(`${base}/api/connections/remove`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' }, body: JSON.stringify({ id: 'instagram', force: true }) });
      await page.setViewportSize({ width: 760, height: 900 });
      await page.goto(`${base}/raw/catbox/tabs/settings/index.html?lang=en&x=1#conn`);
      await page.locator('#connections').getByText('Paste key', { exact: true }).click();
      await page.screenshot({ path: `${process.env.SHOT}-en.png`, fullPage: true });
    }
  } finally {
    await page.close();
    box.server.closeAllConnections?.(); box.server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('存储页英文：磁盘、按种类两个环形图的读屏文字和悬停提示是英文（对话名照原样）', { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-settings-'));
  const home = path.join(top, 'home');
  await mkdir(home, { recursive: true });
  await writeFile(path.join(home, 'roots.json'), '[]');
  const box = createCatbox({ home, selfDir: plat, catboxDir: path.join(top, 'nest'), templatesDir: path.join(top, 'templates'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const page = await browser.newPage({ viewport: { width: 700, height: 900 } });
  try {
    const G = 1073741824;
    const body = { disk: { total: 500 * G, free: 120 * G }, sections: [
      { owner: '猫窝', size: 6 * G, groups: [{ name: '模型', size: 4 * G, items: [] }, { name: '缓存', size: 2 * G, items: [] }] },
      { owner: '我的小项目', size: 1 * G, groups: [{ name: '缓存', size: G, items: [{ name: 'Homebrew 下载缓存', size: G / 2, path: '/x/a', cache: true }, { name: 'Playwright 浏览器', size: G / 4, path: '/x/b', cache: true }, { name: 'npm 缓存', size: G / 4, path: '/x/c', cache: true }] }] },
    ] };
    await page.route('**/api/inventory?id=catbox', r => r.fulfill({ contentType: 'application/json', body: JSON.stringify(body) }));
    await page.goto(`http://127.0.0.1:${box.server.address().port}/raw/catbox/tabs/inventory/storage.html?id=catbox&lang=en`);
    await page.waitForSelector('.pie svg');
    // 饼图画出来后再翻成英文：等「按对话」以外的都没中文（等不到下面照实报）
    await page.waitForFunction(() => { const l = [...document.querySelectorAll('.pie svg')].map(s => [s.getAttribute('aria-label') || '', ...[...s.querySelectorAll('title')].map(t => t.textContent)]); return l.length && l.filter(x => !/^By chat: /.test(x[0])).flat().every(t => !/[㐀-鿿]/.test(t)); }, null, { timeout: 5000 }).catch(() => {});
    const got = await page.$$eval('.pie svg', l => l.map(s => [s.getAttribute('aria-label'), ...[...s.querySelectorAll('title')].map(t => t.textContent)]));
    // 「按对话」那张全是对话名，照原样；别的两张不留中文
    const byChat = got.find(l => /^By chat: /.test(l[0]));
    assert.ok(byChat?.some(t => /我的小项目/.test(t)), `对话名照原样 ${JSON.stringify(got)}`);
    for (const t of got.filter(l => l !== byChat).flat()) assert.doesNotMatch(t, /[㐀-鿿]/, JSON.stringify(got));
    assert.match(got[0][0], /^Disk: /);
    // 分组「模型」是复数标题（Models），跟选模型那里的 Model 分开译
    assert.ok(got.some(l => /Models 4\.0 GB/.test(l[0])), JSON.stringify(got));
    assert.equal(await page.$eval('.gname', d => d.firstChild.textContent), 'Models');
    // 平台自己起的缓存名也换成英文
    assert.deepEqual(await page.$$eval('.row .what b', l => l.map(b => b.textContent)), ['Homebrew download cache', 'Playwright browsers', 'npm cache']);
  } finally {
    await page.close();
    box.server.closeAllConnections?.(); box.server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});


test('存储页：别处装的另起一段，总数和环形图只算 CatBox 的；中英文、手机桌面都不横向溢出', { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-settings-'));
  const home = path.join(top, 'home');
  await mkdir(home, { recursive: true });
  await writeFile(path.join(home, 'roots.json'), '[]');
  const box = createCatbox({ home, selfDir: plat, catboxDir: path.join(top, 'nest'), templatesDir: path.join(top, 'templates'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const page = await browser.newPage();
  try {
    const G = 1073741824, group = (name, item, size) => ({ name, size, items: [{ name: item, size, path: `/x/${item}` }] });
    const body = { disk: { total: 500 * G, free: 120 * G }, sections: [{ id: 'catbox', owner: '猫窝', size: G, groups: [group('平台', '平台的数据', G)] }], others: [group('Agent 命令行', 'Claude', 2 * G), group('命令行工具（Homebrew）', 'example-tool', G)] };
    await page.route('**/api/inventory?id=catbox', r => r.fulfill({ contentType: 'application/json', body: JSON.stringify(body) }));
    for (const [lang, sub, title] of [['zh', /CatBox 占 1\.0 GB$/, '其他软件和缓存'], ['en', /CatBox uses 1\.0 GB$/, 'Other software and caches']]) {
      for (const width of [1280, 390]) {
        await page.setViewportSize({ width, height: 900 });
        await page.goto(`http://127.0.0.1:${box.server.address().port}/raw/catbox/tabs/inventory/storage.html?id=catbox&lang=${lang}`);
        await page.waitForSelector('.part');
        await page.waitForFunction(t => document.querySelectorAll('.part span')[1]?.textContent === t, title);
        assert.match(await page.textContent('.sub'), sub);
        assert.deepEqual(await page.$$eval('.part small', l => l.map(e => e.textContent)), ['1.0 GB', '3.0 GB']);
        assert.equal(await page.locator('.row').count(), 3, '一条不少');
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      }
    }
  } finally {
    await page.close();
    box.server.closeAllConnections?.(); box.server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('设置页：点皮肤、语言时没连上：说一声，按钮不卡在转圈，连上了再点照样能换', { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-settings-'));
  const home = path.join(top, 'home');
  await mkdir(home, { recursive: true });
  await writeFile(path.join(home, 'roots.json'), '[]');
  await writeFile(path.join(home, 'theme.json'), JSON.stringify({ mode: 'light', lang: 'zh' }));
  const box = createCatbox({ home, selfDir: plat, catboxDir: path.join(top, 'nest'), templatesDir: path.join(top, 'templates'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const page = await browser.newPage({ viewport: { width: 700, height: 900 } });
  const said = [];
  page.on('dialog', d => { said.push(d.message()); void d.dismiss().catch(() => {}); });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  let down = 'abort';
  try {
    await page.route('**/api/theme', r => (r.request().method() === 'POST' && down === 'abort' ? r.abort() : r.request().method() === 'POST' && down === '502json' ? r.fulfill({ status: 502, contentType: 'application/json', body: JSON.stringify({ message: 'Bad Gateway' }) }) : r.fallback()));
    await page.goto(`http://127.0.0.1:${box.server.address().port}/raw/catbox/tabs/settings/index.html?lang=zh`);
    await page.waitForSelector('#langs .pill[aria-checked="true"]', { timeout: 10000 });
    await page.click('#langs .pill:has-text("English")');
    for (let i = 0; i < 30 && !said.length; i++) await page.waitForTimeout(100);
    assert.equal(said.length, 1, '没连上要说一声');
    assert.equal(await page.$eval('#langs .pill:has-text("English")', b => b.dataset.wait || ''), '', '按钮不卡在转圈');
    await page.click('#modes .pill:nth-child(2)');
    for (let i = 0; i < 30 && said.length < 2; i++) await page.waitForTimeout(100);
    assert.equal(said.length, 2, '皮肤没存上也说一声');
    down = '502json';
    await page.click('#modes .pill:nth-child(2)');
    for (let i = 0; i < 30 && said.length < 3; i++) await page.waitForTimeout(100);
    assert.equal(said.length, 3, '502 返回无 error 字段的 JSON 也不静默当成功');
    assert.equal(await page.$eval('#modes .pill:nth-child(2)', b => b.getAttribute('aria-checked')), 'false', '失败时不误切选中态');
    assert.deepEqual(errors, [], '没有没接住的出错');
    down = '';
    await page.click('#langs .pill:has-text("English")');
    await page.waitForFunction(() => document.documentElement.lang === 'en' || window.CATBOX_LANG === 'en', null, { timeout: 8000 });
  } finally {
    await page.close();
    box.server.closeAllConnections?.(); box.server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('点了要等服务的设置控件和「开发」的刷新：等的时候转圈，再点不重复发', { skip: !browser }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-settings-wait-'));
  const home = path.join(top, 'home');
  await mkdir(home, { recursive: true });
  await writeFile(path.join(home, 'roots.json'), '[]');
  const box = createCatbox({ home, selfDir: plat, catboxDir: path.join(top, 'nest'), templatesDir: path.join(top, 'templates'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${box.server.address().port}/raw/catbox/tabs`;
  const page = await browser.newPage({ viewport: { width: 700, height: 900 } });
  page.setDefaultTimeout(8000);
  const held = [];   // 先扣住不回，量完再放
  const hold = r => new Promise(done => held.push(() => r.fallback().then(done, done)));
  const release = () => held.splice(0).forEach(f => f());
  const busy = sel => page.$eval(sel, e => e.getAttribute('aria-busy'));
  const twice = async sel => { await page.click(sel); await page.$eval(sel, e => e.click()); await page.waitForFunction(s => document.querySelector(s)?.getAttribute('aria-busy') === 'true', sel); };
  const idle = sel => page.waitForFunction(s => !document.querySelector(s)?.getAttribute('aria-busy'), sel);
  try {
    await page.route(u => u.pathname === '/api/theme' || u.pathname === '/api/agents', r => (r.request().method() === 'POST' ? hold(r) : r.fallback()));
    await page.goto(`${base}/settings/index.html?lang=zh`);
    await page.waitForSelector('#modes .pill');
    await twice('#modes .pill:nth-child(2)');
    assert.equal(held.length, 1, '皮肤只发一次');
    // 等的时候别处来的重画（换了皮肤、系统深浅变了）不把转圈的按钮换掉
    const again = page.waitForResponse(r => new URL(r.url()).pathname === '/api/theme' && r.request().method() === 'GET');
    await page.evaluate(() => new BroadcastChannel('catbox-theme').postMessage('changed'));
    await again;
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.waitForFunction(() => matchMedia('(prefers-color-scheme: dark)').matches);
    await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
    assert.equal(await busy('#modes .pill:nth-child(2)'), 'true', '重画不打断转圈');
    release();
    await page.waitForSelector('#modes .pill:nth-child(2)[aria-checked="true"]');
    assert.equal(await page.isChecked('#issuecard'), true, '提示提交问题默认开');
    await page.click('#issuecard');
    assert.equal(await busy('#issuecard'), 'true');
    release();
    await idle('#issuecard');
    assert.equal(await page.isChecked('#issuecard'), false);
    assert.equal((await (await fetch(`http://127.0.0.1:${box.server.address().port}/api/theme`)).json()).issueCard, false);
    await page.click('[data-tab="agent"]');
    await page.waitForSelector('#limit-modes .pill');
    await twice('#limit-modes .pill:nth-child(1)');
    assert.equal(held.length, 1, '额度用完时只发一次');
    release();
    await page.waitForSelector('#limit-modes .pill:nth-child(1)[aria-checked="true"]');
    await page.click('#askact');
    assert.equal(await busy('#askact'), 'true');
    assert.equal(await page.$eval('#askact', e => e.disabled), true, '存着的时候勾选框点不动');
    release();
    await idle('#askact');
    await page.route(u => u.pathname === '/api/events', r => r.abort());   // 推送（仓库有新提交这类）也会让页面自己重取一次，这里只数点出来的
    await page.route(u => u.pathname === '/api/dev', hold);
    await page.goto(`${base}/dev/index.html?lang=zh`);
    await page.waitForSelector('#refresh');
    release();
    await page.waitForSelector('.group');
    await twice('#refresh');
    assert.equal(held.length, 1, '刷新只读一次');
    release();
    await idle('#refresh');
  } finally {
    await page.close();
    box.server.closeAllConnections?.(); box.server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('设置页英文界面：Agent 名、模型名、生图档位、备份说明里夹的中文都换成英文（名字本身不乱翻）', { skip: browser ? false : '这台机器没装 Playwright' }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-settings-en-'));
  const home = path.join(top, 'home');
  await mkdir(home, { recursive: true });
  await writeFile(path.join(home, 'roots.json'), '[]');
  const box = createCatbox({ home, selfDir: plat, catboxDir: path.join(top, 'nest'), templatesDir: path.join(top, 'templates'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const page = await browser.newPage({ viewport: { width: 700, height: 900 } });
  const json = body => r => r.fulfill({ contentType: 'application/json', body: JSON.stringify(body) });
  try {
    await page.route('**/api/agents/models', json({ hidden: [], models: [
      { agent: 'goose', group: 'Goose (本地)', model: 'qwen', name: 'qwen', efforts: [], enabled: true },
      { agent: 'codebuddy', group: 'CodeBuddy', model: 'hy', name: 'Hy4 flash', efforts: [], enabled: true },
    ] }));
    await page.route('**/api/agents', json({ agents: [{ id: 'codex', name: 'Codex' }], imageModels: { local: ['z-image-turbo'], codex: ['gpt-image-1.5'] }, imageTune: { codex: { model: 'gpt-image-1.5', effort: 'medium' } }, onLimit: { mode: 'wait', fallbacks: [] } }));
    await page.route('**/api/dev/integrations', json({ backup: { kind: 'drive', configured: true }, git: { configured: false } }));
    await page.goto(`http://127.0.0.1:${box.server.address().port}/raw/catbox/tabs/settings/index.html?lang=en`);
    await page.waitForSelector('.int-val', { state: 'attached' });
    await page.waitForSelector('#image-models .picksel', { state: 'attached' });
    const han = await page.evaluate(() => [...document.querySelectorAll('#chat-models .ag-head b, #chat-models .model-check, #image-models h3, #image-models option, .int-val')].map(e => e.textContent).join('\n').match(/[一-鿿]+/g));
    assert.equal(han, null, `没有中文：${han}`);
    const text = await page.evaluate(() => document.body.textContent);
    for (const want of ['Goose (local)', 'Hy4 flash', 'gpt-image-1.5 · High', 'gpt-image-1.5 · Medium', 'Local (Z-Image)', 'Hourly incremental snapshots', 'No remote repository set up']) assert.ok(text.includes(want), want);
  } finally {
    await page.close();
    box.server.closeAllConnections?.(); box.server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('设置 › 备份：没选时标红；选文件夹挂上猫窝的三条快照定时，路径不对当场说；改选整机备份就把定时关掉', { skip: browser ? false : '这台机器没装 Playwright' }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-settings-bk-'));
  const home = path.join(top, 'home'), nest = path.join(top, 'nest'), dest = path.join(top, 'disk');
  await mkdir(home, { recursive: true }); await mkdir(dest, { recursive: true }); await mkdir(path.join(nest, '.catbox'), { recursive: true });
  await writeFile(path.join(home, 'roots.json'), '[]');
  const box = createCatbox({ home, selfDir: plat, catboxDir: nest, templatesDir: path.join(top, 'templates'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const page = await browser.newPage({ viewport: { width: 700, height: 900 } });
  const tasks = async () => JSON.parse(await readFile(path.join(nest, '.catbox', 'schedules.json'), 'utf8').catch(() => '[]'));
  const row = () => page.locator('#integrations .int-row').first();
  try {
    await page.goto(`http://127.0.0.1:${box.server.address().port}/raw/catbox/tabs/settings/index.html?lang=zh`);
    await page.click('#subtabs > :nth-child(3)');
    await page.waitForSelector('#integrations .int-row');
    assert.match(await row().locator('.int-dot').getAttribute('class'), /\bbad\b/, '没备份标红');
    assert.equal(await row().locator('.int-status').textContent(), '未配置');
    await row().locator('.int-btn').click();
    await page.click('.int-chip:has-text("文件夹")');
    await page.fill('.int-folder input', 'relative/path');
    await page.click('.int-folder .int-btn');
    await page.waitForSelector('.int-pick .int-err');
    assert.equal(await page.textContent('.int-pick .int-err'), '要写完整的文件夹路径');
    assert.deepEqual(await tasks(), [], '没选好不挂定时');
    await page.fill('.int-folder input', dest);
    await page.click('.int-folder .int-btn');
    await page.waitForSelector('.int-pick', { state: 'detached' });
    assert.match(await row().locator('.int-val').textContent(), /catbox-snapshots/);
    assert.match(await row().locator('.int-dot').getAttribute('class'), /\bwarn\b/);
    assert.equal(await row().locator('.int-status').textContent(), '还没拍成过', '只选了位置不亮绿');
    assert.deepEqual(JSON.parse(await readFile(path.join(home, 'backup.json'), 'utf8')), { kind: 'folder', folder: dest });
    let list = await tasks();
    assert.deepEqual(list.map(t => [t.id, !!t.off]), [['hourly-snapshot', false], ['daily-snapshot-prune', false], ['monthly-restore-drill', false]]);
    assert.match(list[0].command, /^node ".*platform\/bin\/snapshot\.mjs" backup$/);
    await row().locator('.int-btn').click();
    await page.click('.int-chip:has-text("整机备份")');
    await page.waitForSelector('.int-pick', { state: 'detached' });
    assert.equal(await row().locator('.int-status').textContent(), '由整机备份负责');
    list = await tasks();
    assert.equal(list.length, 3);
    assert.ok(list.every(t => t.off), '整机备份不拍快照');
  } finally {
    await page.close();
    box.server.closeAllConnections?.(); box.server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('设置 › 通用：WebView 调试开关仅在安卓壳里显示，默认关、切换实时通知原生桥，英文界面无残留中文', { skip: browser ? false : '这台机器没装 Playwright' }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-settings-wd-'));
  const home = path.join(top, 'home');
  await mkdir(home, { recursive: true });
  await writeFile(path.join(home, 'roots.json'), '[]');
  const box = createCatbox({ home, selfDir: plat, catboxDir: path.join(top, 'nest'), templatesDir: path.join(top, 'templates'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${box.server.address().port}`;
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  try {
    // 桌面/浏览器环境：不显示 WebView 调试开关
    await page.goto(`${base}/raw/catbox/tabs/settings/index.html?lang=zh`);
    await page.waitForSelector('#modes .pill');
    assert.equal(await page.$eval('#sec-webdebug', e => e.hidden), true, '非安卓壳隐藏 WebView 调试');

    // 安卓壳环境（通用桥 web.debugGet / web.debugSet）：显示开关、默认关、切换写入原生桥
    await page.addInitScript(() => {
      let on = false;
      window.__wdCalls = [];
      window.__catboxKey = 'K';
      window.CatboxAndroid = {
        capabilities: () => JSON.stringify({ version: 2, keyed: true, methods: ['web.debugGet', 'web.debugSet'] }),
        callSync: (m, p) => {
          const j = JSON.parse(p || '{}');
          if (m === 'web.debugGet') return JSON.stringify({ ok: true, data: on });
          if (m === 'web.debugSet') { on = !!j.on; window.__wdCalls.push(on); return JSON.stringify({ ok: true, data: on }); }
          return JSON.stringify({ ok: false, error: 'unknown' });
        },
      };
    });
    await page.goto(`${base}/raw/catbox/tabs/settings/index.html?lang=zh`);
    await page.waitForSelector('#sec-webdebug:not([hidden])');
    assert.equal(await page.$eval('#webdebug', e => e.checked), false, '默认关闭');
    await page.click('#webdebug');
    assert.deepEqual(await page.evaluate(() => window.__wdCalls), [true], '勾选后开启调试');
    await page.click('#webdebug');
    assert.deepEqual(await page.evaluate(() => window.__wdCalls), [true, false], '取消后关闭调试');

    // 英文界面：无中文残留
    await page.goto(`${base}/raw/catbox/tabs/settings/index.html?lang=en`);
    await page.waitForSelector('#sec-webdebug:not([hidden])');
    const txt = await page.textContent('#sec-webdebug');
    assert.doesNotMatch(txt, /[\u4e00-\u9fa5]/, `英文界面有残留中文：${txt}`);
    assert.match(txt, /WebView debugging/);
  } finally {
    await page.close();
    box.server.closeAllConnections?.(); box.server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('设置 › 连接 › 设备：移除不弹系统确认框，第一下变「确认移除」，再点才移除', { skip: browser ? false : '这台机器没装 Playwright' }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-settings-dev-'));
  const home = path.join(top, 'home');
  await mkdir(home, { recursive: true });
  await writeFile(path.join(home, 'roots.json'), '[]');
  const box = createCatbox({ home, selfDir: plat, catboxDir: path.join(top, 'nest'), templatesDir: path.join(top, 'templates'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const page = await browser.newPage({ viewport: { width: 700, height: 900 } });
  const dialogs = [], removed = [];
  page.on('dialog', d => { dialogs.push(d.message()); void d.dismiss().catch(() => {}); });
  let list = [{ id: 'd1', name: '测试平板', seen: Date.now(), online: true }];
  try {
    await page.route('**/api/devices', r => r.fulfill({ json: { devices: list } }));
    await page.route('**/api/devices/remove', async r => { removed.push(JSON.parse(r.request().postData() || '{}').id); list = []; await r.fulfill({ json: { removed: true } }); });
    await page.goto(`http://127.0.0.1:${box.server.address().port}/raw/catbox/tabs/settings/index.html?lang=zh`);
    await page.getByText('连接', { exact: true }).first().click();
    const btn = page.locator('#devices button', { hasText: '移除' });
    await btn.waitFor({ timeout: 10000 });
    await btn.click();
    assert.equal(await page.locator('#devices button.sure').textContent(), '确认移除');
    assert.deepEqual(removed, [], '第一下不移除');
    await page.locator('#devices button.sure').click();
    for (let i = 0; i < 30 && !removed.length; i++) await page.waitForTimeout(100);
    assert.deepEqual(removed, ['d1'], '再点才移除');
    assert.deepEqual(dialogs, [], '没有系统弹框');
  } finally {
    await page.close();
    box.server.closeAllConnections?.(); box.server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('皮肤命名与默认黑夜 + 桌面三栏与分割线零空隙', { skip: browser ? false : '这台机器没装 Playwright' }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-flush-theme-'));
  const home = path.join(top, 'home');
  await mkdir(home, { recursive: true });
  await writeFile(path.join(home, 'roots.json'), '[]');
  const box = createCatbox({ home, selfDir: plat, catboxDir: path.join(top, 'nest'), templatesDir: path.join(top, 'templates'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  try {
    await page.goto(`http://127.0.0.1:${box.server.address().port}/`);
    await page.waitForSelector('#mid .bar');
    const gaps = await page.evaluate(() => {
      const r = el => el.getBoundingClientRect();
      const s1 = r(document.getElementById('split1')), s2 = r(document.getElementById('split2'));
      const left = r(document.getElementById('left')), bar = r(document.querySelector('#mid .bar')), tabs = r(document.getElementById('tabs'));
      return {
        s1w: Math.round(s1.width), s2w: Math.round(s2.width),
        g1: Math.abs(s1.left - left.right), g2: Math.abs(bar.left - s1.right),
        g3: Math.abs(s2.left - bar.right), g4: Math.abs(tabs.left - s2.right),
      };
    });
    assert.deepEqual([gaps.s1w, gaps.s2w], [1, 1], '分割线宽度为 1px');
    assert.ok(gaps.g1 < 0.5 && gaps.g2 < 0.5 && gaps.g3 < 0.5 && gaps.g4 < 0.5, `各栏顶条紧贴分割线零空隙：${JSON.stringify(gaps)}`);
    await page.goto(`http://127.0.0.1:${box.server.address().port}/raw/catbox/tabs/settings/index.html?lang=zh`);
    await page.waitForSelector('#modes .pill');
    const pills = await page.$$eval('#modes .pill', els => els.map(e => [e.textContent.trim(), e.getAttribute('aria-checked')]));
    assert.deepEqual(pills, [['跟随系统', 'true'], ['黑夜', 'false'], ['光明', 'false']]);
    await page.goto(`http://127.0.0.1:${box.server.address().port}/raw/catbox/tabs/settings/index.html?lang=en`);
    await page.waitForSelector('#modes .pill');
    const enPills = await page.$$eval('#modes .pill', els => els.map(e => e.textContent.trim()));
    assert.deepEqual(enPills, ['System', 'Dark', 'Light']);
  } finally {
    await page.close();
    box.server.closeAllConnections?.(); box.server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

// 一套带两家模型的设置页；reply 收每个 /api/agents* 请求，回 'pass' 就交给真服务
async function settingsPage(t, agents, reply) {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-settings-fail-')), home = path.join(top, 'home');
  await mkdir(home, { recursive: true });
  await writeFile(path.join(home, 'roots.json'), '[]');
  await writeFile(path.join(home, 'agents.json'), JSON.stringify(agents));
  const box = createCatbox({ home, selfDir: plat, catboxDir: path.join(top, 'nest'), templatesDir: path.join(top, 'templates'), agentOptions: { has: a => a.id === 'claude', models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const page = await browser.newPage({ viewport: { width: 700, height: 900 } }), said = [];
  t.after(async () => { await page.close(); box.server.closeAllConnections?.(); box.server.close(); await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
  page.on('dialog', d => { said.push(d.message()); void d.accept().catch(() => {}); });
  await page.route(u => /^\/api\/agents(\/models)?$/.test(u.pathname), async route => { if (await reply(route) === 'pass') await route.continue(); });
  const base = `http://127.0.0.1:${box.server.address().port}`;
  const saved = async () => JSON.parse(await readFile(path.join(home, 'agents.json'), 'utf8'));
  return { page, base, said, saved };
}
const noUi = browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）';

test('设置页和备用模型弹窗：没读到就说没连上、给重试，不摆能点的假控件；连上后原来选的都在', { skip: noUi }, async t => {
  const fallbacks = ['claude:opus|high', 'claude:sonnet|high'];
  let down = true;
  const { page, base, saved } = await settingsPage(t, { onLimit: { mode: 'wait', fallbacks }, askBeforeAct: true }, route => (down && route.request().method() === 'GET' ? route.fulfill({ status: 503, body: '{}' }) : 'pass'));
  await page.goto(`${base}/raw/catbox/tabs/settings/index.html?lang=zh#agent`);
  await page.waitForSelector('#pane-agent > .load-fail');
  assert.equal(await page.locator('#limit-modes .pill:visible, #askact:visible, #windows:visible').count(), 0);
  down = false;
  await page.click('#pane-agent > .load-fail button');
  await page.waitForSelector('#limit-modes .pill:visible');
  assert.equal(await page.isChecked('#askact'), true);
  const post = page.waitForResponse(r => r.url().endsWith('/api/agents') && r.request().method() === 'POST');
  await page.click('#limit-modes .pill:nth-child(3)');
  await post;
  assert.deepEqual((await saved()).onLimit, { mode: 'switch', fallbacks });

  down = true;
  await page.goto(`${base}/raw/catbox/tabs/settings/fallback.html?lang=zh`);
  await page.waitForSelector('#card .load-fail');
  assert.equal(await page.isDisabled('#ok'), true);
  down = false;
  await page.click('#card .load-fail button');
  await page.waitForFunction(() => !document.getElementById('ok').disabled && document.querySelector('#card .mp-opt'));
});

test('备用模型是一张有先后的列表：能挪、能删、能加；到头的钮按不动；没存上照原来的；手机宽、中英文都放得下', { skip: noUi }, async t => {
  const a = 'claude:opus|high', b = 'claude:sonnet|high';
  let broken = false;
  const { page, base, said, saved } = await settingsPage(t, { onLimit: { mode: 'switch', fallbacks: [a, b, 'gone:old'] } }, route => (broken && route.request().method() === 'POST' ? route.fulfill({ status: 500, body: '{}' }) : 'pass'));
  const list = async () => (await saved()).onLimit.fallbacks, is = async (want, what) => { await until(async () => JSON.stringify(await list()) === JSON.stringify(want), what); await page.waitForFunction(n => document.querySelectorAll('#limit-list li .bk-name').length === n && !document.querySelector('#limit-list li:first-child [data-act="删掉"]:disabled'), want.length); };
  const tap = (row, act) => page.click(`#limit-list li:nth-child(${row}) [data-act="${act}"]`);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${base}/raw/catbox/tabs/settings/index.html?lang=zh#agent`);
  await page.waitForSelector('#limit-list li:nth-child(3) .bk-name');
  assert.deepEqual(await page.$$eval('#limit-list button:disabled', l => l.map(x => x.dataset.act)), ['往前挪', '往后挪'], '头一个不能再往前，最后一个不能再往后');
  await tap(2, '往前挪'); await is([b, a, 'gone:old'], '往前挪');
  await tap(1, '往后挪'); await is([a, b, 'gone:old'], '往后挪');
  await tap(3, '删掉'); await is([a, b], '删掉认不出的那个');
  broken = true; await tap(1, '删掉'); await until(() => said.length === 1, '没存上说一声'); broken = false;
  await page.waitForFunction(() => document.querySelectorAll('#limit-list li .bk-name').length === 2);
  await tap(1, '删掉'); await is([b], '删掉');
  await page.click('#limit-list [data-act="删掉"]'); await page.waitForSelector('#limit-list .none'); assert.deepEqual(await list(), []);

  // 加：弹窗里选一个，接在最后；已经有的再选是改强度，不多出一个
  const [add] = await Promise.all([page.waitForEvent('popup'), page.evaluate(() => { window.open('about:blank'); })]);
  for (const [want, pick] of [[1, null], [1, 'again'], [2, 'other']]) {
    await add.goto(`${base}/raw/catbox/tabs/settings/fallback.html?lang=zh`);
    await add.waitForFunction(() => !document.getElementById('ok').disabled && document.querySelector('#card .mp-opt'));
    if (pick === 'again') await add.locator('#card .mp-opt:has(.mp-no)').click();
    const done = add.waitForResponse(r => r.url().endsWith('/api/agents') && r.request().method() === 'POST');
    await add.click('#ok'); await done;
    assert.equal((await list()).length, want, String(pick));
  }
  assert.equal(new Set((await list()).map(x => x.split('|')[0])).size, 2);
  await page.waitForFunction(() => document.querySelectorAll('#limit-list li .bk-name').length === 2);
  await page.goto(`${base}/raw/catbox/tabs/settings/index.html?lang=en#agent`);
  await page.waitForSelector('#limit-list li:nth-child(2) .bk-name');
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  assert.doesNotMatch(await page.$eval('#limit-backups', e => [e.innerText, ...[...e.querySelectorAll('button')].map(x => x.title + x.getAttribute('aria-label'))].join(' ')), /[\u4e00-\u9fff]/);
});

test('停用模型：连点几个都存上，存着的时候晚到的旧清单不盖；没存上就说一声、勾选退回', { skip: noUi }, async t => {
  let hold = null, broken = false;
  const posts = [];
  const { page, base, said, saved } = await settingsPage(t, {}, async route => {
    const r = route.request();
    if (r.method() === 'POST' && r.url().endsWith('/models')) { posts.push(1); if (broken) return route.fulfill({ status: 500, body: '{}' }); if (hold) await hold.promise; }
    return 'pass';
  });
  await page.goto(`${base}/raw/catbox/tabs/settings/index.html?lang=zh#agent`);
  await page.click('#chat-models .ag-head');
  const boxes = page.locator('#chat-models .model-check input');
  await boxes.first().waitFor();
  const n = await boxes.count();
  assert.ok(n >= 3, `要有三个以上的模型（${n}）`);
  hold = Promise.withResolvers();
  await boxes.nth(0).uncheck();
  // 第一次还没存完，别处的变动让页面重取清单
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await boxes.nth(1).uncheck();
  hold.resolve(); hold = null;
  for (const end = Date.now() + 5000; ((await saved()).hiddenModels || (await saved()).hidden || []).length !== 2;) {
    if (Date.now() > end) assert.fail('停用两个模型后未在 5 秒内都存上');
    await page.evaluate(() => new Promise(requestAnimationFrame));
  }
  assert.deepEqual([await boxes.nth(0).isChecked(), await boxes.nth(1).isChecked()], [false, false]);
  broken = true;
  await boxes.nth(2).click();
  await until(() => said.length === 1, '没存上说一声');
  await page.waitForFunction(() => document.querySelectorAll('#chat-models .model-check input')[2].checked);
  assert.equal(said.length, 1);
});

test('备份页没读到：说没连上、给重试，不说「还没选备份存到哪」', { skip: noUi }, async t => {
  const { page, base } = await settingsPage(t, {}, () => 'pass');
  let down = true;
  await page.route('**/api/dev/backup-stats', r => (down ? r.fulfill({ status: 503, body: '{}' }) : r.fulfill({ json: { target: { kind: 'timemachine', configured: true }, runs: {}, stats: null } })));
  await page.goto(`${base}/raw/catbox/tabs/settings/index.html?lang=zh#data`);
  await page.waitForSelector('#bk-head .load-fail');
  assert.doesNotMatch(await page.textContent('#bk-head'), /还没选/);
  down = false;
  await page.click('#bk-head .load-fail button');
  await page.waitForFunction(() => /整机备份/.test(document.getElementById('bk-head').textContent));
});

test('手机上备份页的四格：下面的小字放得下，长了折行不截断', { skip: noUi }, async t => {
  const { page, base } = await settingsPage(t, {}, () => 'pass');
  await page.setViewportSize({ width: 360, height: 780 });
  const at = new Date(2026, 5, 2, 9, 5).toISOString();
  await page.route('**/api/dev/backup-stats', r => r.fulfill({ json: { target: { kind: 'drive', configured: true }, made: true, runs: { backup: { ok: true, at } }, stats: { at, repo: { size: 123456789012, raw: 223456789012, count: 1 }, snapshots: [{ time: at, id: 'a', files: 10, bytes: 123456789, added: 5 }], history: [{ at, size: 5, local: 5 }] } } }));
  for (const lang of ['en', 'zh']) {
    await page.goto(`${base}/raw/catbox/tabs/settings/index.html?lang=${lang}#data`);
    await page.waitForFunction(() => document.querySelectorAll('.bk-stat-note').length >= 3);
    const notes = await page.$$eval('.bk-stat-note', l => l.map(e => ({ text: e.textContent, cut: e.scrollWidth > e.clientWidth || e.scrollHeight > e.clientHeight + 1 })));
    if (lang === 'en') assert.ok(notes.some(n => /a few more/.test(n.text)) && notes.some(n => /Before compression/.test(n.text)), JSON.stringify(notes));
    assert.deepEqual(notes.filter(n => n.cut), []);
  }
});

test('快照跑完（schedules 事件）：开着的「备份」页和「连接」那一行当场换成新结果；正在填备份地方的不打断', { skip: noUi }, async t => {
  const { page, base } = await settingsPage(t, {}, () => 'pass');
  let run = { ok: true, at: new Date(2026, 5, 2, 9, 5).toISOString() }, asked = 0;
  await page.addInitScript(() => { window.EventSource = class extends EventTarget { constructor() { super(); (window.streams ||= []).push(this); } close() {} }; window.fire = topic => window.streams.forEach(s => s.dispatchEvent(new MessageEvent(topic, { data: '{}' }))); });
  await page.route('**/api/dev/backup-stats', r => r.fulfill({ json: { target: { kind: 'folder', folder: '/盘', configured: true }, made: true, runs: { backup: run }, stats: null } }));
  await page.route('**/api/dev/integrations', r => { asked++; return r.fulfill({ json: { backup: { kind: 'folder', folder: '/盘', configured: true, made: true, last: run }, git: { configured: false } } }); });
  await page.goto(`${base}/raw/catbox/tabs/settings/index.html?lang=zh#data`);
  await page.waitForFunction(() => /6\/2 09:05/.test(document.getElementById('bk-head').textContent) && /上次 6\/2 09:05/.test(document.getElementById('integrations').textContent));
  run = { ok: false, at: new Date(2026, 5, 2, 10, 7).toISOString(), error: '放备份的地方没有权限' };
  await page.evaluate(() => window.fire('schedules'));
  await page.waitForFunction(() => /10:07.*没有权限/s.test(document.getElementById('bk-head').textContent) && /上次失败.*没有权限/s.test(document.getElementById('integrations').textContent));
  await page.click('#subtabs [data-tab="conn"]'); await page.click('#integrations .int-row .int-btn'); await page.click('#integrations .int-chip:nth-child(2)');
  await page.fill('#integrations .int-folder input', '/新盘');
  const was = asked, back = page.waitForResponse('**/api/dev/integrations'); await page.evaluate(() => window.fire('schedules')); await back;
  await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  assert.ok(asked > was); assert.equal(await page.evaluate(() => document.activeElement?.value), '/新盘', '字和光标都在');
});

test('备份页：快照拍成了但有几项没备好，列出是哪几项', { skip: noUi }, async t => {
  const { page, base } = await settingsPage(t, {}, () => 'pass');
  await page.route('**/api/dev/backup-stats', r => r.fulfill({ json: { target: { kind: 'drive', configured: true }, made: true, runs: { backup: { ok: true, at: new Date().toISOString(), warnings: ['甲/.local/bad.sqlite3：打不开'] } }, stats: null } }));
  await page.goto(`${base}/raw/catbox/tabs/settings/index.html?lang=zh#data`);
  await page.waitForSelector('#bk-head .bk-err');
  assert.match(await page.textContent('#bk-head'), /1 项没备好.*甲\/\.local\/bad\.sqlite3：打不开/);
  assert.equal(await page.locator('#bk-head .bk-dot.warn').count(), 1);
});

test('窄桌面（260px）英文模式：通用/Agent/备份无横向溢出、Theme/Language 胶囊同行、.bk-stat small 不越界、生图模型显示 High/Medium', { skip: noUi }, async t => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-settings-narrow-')), home = path.join(top, 'home');
  await mkdir(home, { recursive: true });
  await writeFile(path.join(home, 'roots.json'), '[]');
  const box = createCatbox({ home, selfDir: plat, catboxDir: path.join(top, 'nest'), templatesDir: path.join(top, 'templates'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const page = await browser.newPage({ viewport: { width: 260, height: 800 } });
  t.after(async () => { await page.close(); box.server.closeAllConnections?.(); box.server.close(); await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
  const json = body => r => r.fulfill({ contentType: 'application/json', body: JSON.stringify(body) });
  await page.route('**/api/agents/models', json({ hidden: [], models: [{ agent: 'codex', group: 'Codex', model: 'gpt-5', name: 'GPT-5', efforts: ['high', 'medium'], enabled: true }] }));
  await page.route('**/api/agents', json({ agents: [{ id: 'codex', name: 'Codex' }], imageModels: { codex: ['gpt-image-1.5', 'gpt-image-1'] }, imageTune: { codex: { model: 'gpt-image-1.5', effort: 'medium' } }, onLimit: { mode: 'wait', fallbacks: [] } }));
  await page.route('**/api/dev/backup-stats', json({ target: { kind: 'drive', configured: true }, runs: {}, stats: null }));
  await page.route('**/api/dev/backup-local', json({ platform: [{ name: '设置与对话列表', size: 204800 }], archive: [], chats: [] }));

  const noOverflow = async label => {
    const m = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }));
    assert.ok(m.scroll <= m.client, `${label} 横向溢出：scrollWidth=${m.scroll} > clientWidth=${m.client}`);
  };
  await page.goto(`http://127.0.0.1:${box.server.address().port}/raw/catbox/tabs/settings/index.html?lang=en`);
  await page.waitForSelector('#modes .pill');
  await page.waitForSelector('#langs .pill');
  await noOverflow('通用页');
  for (const id of ['modes', 'langs']) {
    const info = await page.evaluate(boxId => {
      const box = document.getElementById(boxId), boxR = box.getBoundingClientRect();
      const pills = [...box.querySelectorAll('.pill')].map(b => {
        const r = b.getBoundingClientRect();
        return { text: b.textContent.trim(), top: Math.round(r.top), right: r.right, boxRight: boxR.right };
      });
      return { pills, spread: Math.max(...pills.map(p => p.top)) - Math.min(...pills.map(p => p.top)) };
    }, id);
    assert.ok(info.spread <= 2, `#${id} 胶囊折行：${JSON.stringify(info)}`);
    for (const p of info.pills) assert.ok(p.right <= p.boxRight + 1, `#${id} 胶囊超出容器：${JSON.stringify(p)}`);
  }

  await page.click('#subtabs > :nth-child(2)');
  await page.waitForSelector('#image-models .picksel');
  await noOverflow('Agent 页');
  const imgTexts = await page.evaluate(() => ({
    subs: [...document.querySelectorAll('#image-models .picksel')].map(e => e.selectedOptions[0].textContent.trim()),
    chips: [...document.querySelectorAll('#image-models option')].map(e => e.textContent.trim()),
  }));
  assert.deepEqual(imgTexts.subs, ['gpt-image-1.5 · Medium']);
  assert.ok(imgTexts.chips.includes('gpt-image-1.5 · High') && imgTexts.chips.includes('gpt-image-1.5 · Medium'), JSON.stringify(imgTexts));
  assert.equal([...imgTexts.subs, ...imgTexts.chips].join('\n').match(/[一-鿿]/), null, `生图模型含中文：${JSON.stringify(imgTexts)}`);

  await page.click('#subtabs > :nth-child(4)');
  await page.waitForSelector('.bk-stat small');
  await noOverflow('备份页');
  const statOver = await page.evaluate(() => [...document.querySelectorAll('.bk-stat small')].map(s => {
    const sr = s.getBoundingClientRect(), pr = s.parentElement.getBoundingClientRect(), cs = getComputedStyle(s);
    return { text: s.textContent.trim(), right: sr.right, cardRight: pr.right, overflow: cs.overflow, ellipsis: cs.textOverflow };
  }).filter(x => x.right > x.cardRight + 0.5 || x.overflow !== 'hidden' || x.ellipsis !== 'ellipsis'));
  assert.deepEqual(statOver, [], `.bk-stat small 越界或未省略：${JSON.stringify(statOver)}`);
});

test('设置 › 连接 › 设备：刚配过一台马上点「连一台新的」，面板不会自己收掉；配上清单里没有的才收', { skip: browser ? false : '这台机器没装 Playwright' }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-settings-pair-'));
  const home = path.join(top, 'home');
  await mkdir(home, { recursive: true });
  await writeFile(path.join(home, 'roots.json'), '[]');
  const box = createCatbox({ home, selfDir: plat, catboxDir: path.join(top, 'nest'), templatesDir: path.join(top, 'templates'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const page = await browser.newPage({ viewport: { width: 700, height: 900 } });
  const list = [{ id: 'd1', name: '刚配的手机', at: Date.now(), seen: Date.now(), online: true }];
  try {
    await page.route('**/api/devices', r => r.fulfill({ json: { devices: list } }));
    await page.route('**/api/devices/pair', r => r.fulfill({ json: { links: ['https://pc.local:4502/p/0123456789abcdef01'], pin: '', digits: '123456' } }));
    await page.goto(`http://127.0.0.1:${box.server.address().port}/raw/catbox/tabs/settings/index.html?lang=zh`);
    await page.getByText('连接', { exact: true }).first().click();
    await page.locator('#devices .int-row').waitFor();
    await page.getByRole('button', { name: '连一台新的' }).click();
    await page.getByRole('button', { name: '收起', exact: true }).waitFor();
    assert.equal(await page.locator('#devices .pairpin').textContent(), '123456');
    list.push({ id: 'd2', name: '新平板', at: Date.now(), seen: Date.now(), online: true });
    await page.getByRole('button', { name: '怎么连？' }).click();   // 重画一遍
    await page.getByRole('button', { name: '连一台新的' }).waitFor();
    assert.equal(await page.locator('#devices .pairpin').count(), 0);
    // 移除拦不住知道网页版密码的人：说明里写清要重置密码
    assert.match(await page.locator('#devices .pairhelp').textContent(), /知道密码的还能再登；要彻底断开，再到「网页版」重置密码/);
  } finally {
    await page.close();
    box.server.closeAllConnections?.(); box.server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('接口还慢着时：重启按钮马上在；存储头一回还在数就接着转圈，不留空行', { skip: browser ? false : '这台机器没装 Playwright' }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-settings-'));
  const home = path.join(top, 'home');
  await mkdir(home, { recursive: true });
  await writeFile(path.join(home, 'roots.json'), '[]');
  const box = createCatbox({ home, selfDir: plat, catboxDir: path.join(top, 'nest'), templatesDir: path.join(top, 'templates'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${box.server.address().port}`;
  const page = await browser.newPage({ viewport: { width: 700, height: 900 } });
  let release; const gate = new Promise(r => { release = r; });
  try {
    await page.route('**/api/agents', async r => { await gate; await r.continue().catch(() => {}); });   // 收场时页面可能先关了
    await page.route('**/api/inventory?id=catbox', r => r.fulfill({ contentType: 'application/json', body: JSON.stringify({ sections: [], scanning: true }) }));
    await page.route('**/__wrap', r => r.fulfill({ contentType: 'text/html', body: '<script>window.catboxRelaunch = () => {};</script><iframe src="/raw/catbox/tabs/settings/index.html?lang=zh" style="width:680px;height:880px"></iframe>' }));
    const answered = page.waitForResponse('**/api/inventory?id=catbox');
    await page.goto(`${base}/__wrap`);
    await answered;
    const frame = page.frames().find(f => f.url().includes('tabs/settings'));
    await frame.waitForSelector('#relaunch', { state: 'visible', timeout: 10000 });
    assert.equal(await frame.$eval('#storage-size', e => e.dataset.wait), '1', '还在数：接着转圈');
  } finally {
    release();
    await page.close();
    box.server.closeAllConnections?.(); box.server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
