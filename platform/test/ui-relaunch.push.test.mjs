// 设置里的两个重启入口只在悬停时显示说明。点了都先问，确认了才动手。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCatbox } from '../server.mjs';
import { openBrowser } from './_browser.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const browser = await openBrowser();
test.after(() => browser?.close());

test('设置里只显示两个重启按钮，说明放在悬停提示里，确认后按所选方式重启', { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-relaunch-'));
  const home = path.join(top, 'home');
  await mkdir(home, { recursive: true });
  let restarts = 0;
  const box = createCatbox({ restartServices: () => { restarts++; }, home, selfDir: plat, catboxDir: path.join(top, 'nest'), templatesDir: path.join(top, 't'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${box.server.address().port}/`;
  const settings = async page => {
    await page.goto(base);
    await page.click('#home');
    await page.locator('.setnav [data-skey="general"]:visible').click();
    // 设置页的框载完、重启那一节在了（同源框，外壳这层直接看得到）
    await page.waitForFunction(() => [...document.querySelectorAll('iframe')].some(f => { try { return f.src.includes('/tabs/settings/') && f.contentDocument?.readyState === 'complete' && !!f.contentDocument.getElementById('sec-relaunch'); } catch { return false; } }), null, { timeout: 5000 }).catch(() => { throw new Error('设置页没出来'); });
    return page.frames().find(x => x.url().includes('/tabs/settings/') && x.url() !== 'about:blank');
  };
  const checkButtons = async (frame, labels, titles) => {
    const section = frame.locator('#sec-relaunch');
    await section.waitFor({ state: 'visible' });
    assert.equal((await section.innerText()).replace(/\s+/g, ' '), labels.join(' '));
    const buttons = await section.getByRole('button').all();
    assert.equal(buttons.length, 2);
    for (const [i, button] of buttons.entries()) {
      assert.equal(await button.innerText(), labels[i]);
      assert.equal(await button.getAttribute('title'), titles[i]);
    }
  };
  const labels = ['重启猫窝', '重启服务'];
  const titles = ['让电脑上的猫窝 App 退出再自动打开，服务全部重起', '电脑上的猫窝服务全部停掉再起来，App 不动'];
  try {
    // 确认以后按钮一直转，服务换了启动编号才停：这里的假重启不真停服务，编号跟着重启次数和外壳重启次数变
    let shellRestarts = 0;
    const pinged = page => page.route('**/api/ping?probe=1', r => r.fulfill({ json: { ok: true, boot: `b${restarts}-${shellRestarts}` } }));
    const ask = async (page, frame, sel, yes) => {
      await frame.waitForSelector(`${sel}:not([aria-busy])`);
      await frame.click(sel);
      await page.waitForFunction(() => document.getElementById('notice')?.open);
      const msg = await page.textContent('#notice-msg');
      await page.click(yes ? '#notice-yes' : '#notice-no');
      return msg;
    };
    // 点了确认框上的按钮，确认框当场了结、接着要不要发请求也在同一拍里定了：等框关上，再从页面发个探针，探针发出时前面要发的早该看到了
    const restartAsked = [];
    const settled = async page => {
      await page.waitForFunction(() => !document.getElementById('notice')?.open);
      await page.evaluate(() => fetch('/api/ping').then(r => r.text()));
    };
    const until = async (page, fn) => { for (let i = 0; i < 60 && !fn(); i++) await page.waitForTimeout(50); };
    const plain = await browser.newPage();
    plain.on('request', r => { if (r.url().includes('/api/system/restart')) restartAsked.push(r.url()); });
    await pinged(plain);
    const f = await settings(plain);
    await checkButtons(f, labels, titles);
    assert.match(await ask(plain, f, '#relaunch-svc', false), /重启服务/);
    await settled(plain);
    assert.deepEqual(restartAsked, [], '取消了不重启');
    assert.equal(restarts, 0, '取消了不重启');
    await ask(plain, f, '#relaunch-svc', true);
    await until(plain, () => restarts === 1);
    assert.equal(restarts, 1, '确认了让电脑重起服务');
    // 电脑上的 App 没开着：「重启猫窝」退回只重启服务
    assert.match(await ask(plain, f, '#relaunch', true), /重启电脑上的猫窝/);
    await until(plain, () => restarts === 2);
    assert.equal(restarts, 2, '电脑上没开 App 就只重启服务');

    const appCtx = await browser.newContext({ userAgent: `${await plain.evaluate(() => navigator.userAgent)} CatboxApp` });
    try {
      const app = await appCtx.newPage();
      await app.addInitScript(() => { if (window.top === window) { window.__relaunch = 0; window.catbox = { relaunch: async () => { window.__relaunch++; return { ok: true }; } }; } });
      await pinged(app);
      const g = await settings(app);
      await checkButtons(g, labels, titles);
      assert.match(await ask(app, g, '#relaunch-svc', true), /重启服务/);
      await until(app, () => restarts === 3);
      assert.equal(restarts, 3, '桌面外壳里也可以只重启服务');
      assert.equal(await app.evaluate(() => window.__relaunch), 0, '只重启服务时外壳留着');
      assert.match(await ask(app, g, '#relaunch', false), /重启猫窝/);
      await settled(app);
      assert.equal(await app.evaluate(() => window.__relaunch), 0, '取消了不重启');
      await ask(app, g, '#relaunch', true);
      await app.waitForFunction(() => window.__relaunch === 1);
      await g.waitForSelector('#relaunch[aria-busy="true"]');
      assert.equal(await g.innerText('#relaunch'), '正在重启…', '还没重启好：一直转着');
      shellRestarts++;
      await g.waitForSelector('#relaunch:not([aria-busy])');
      assert.equal(await g.innerText('#relaunch'), '重启猫窝', '起来了恢复原样');
      assert.equal(restarts, 3, '桌面外壳里是退出再打开，不走重启服务');
      // 电脑上的 App 开着：手机、浏览器里点「重启猫窝」，那边不再问、直接退出再打开，服务不另外重启
      await ask(plain, f, '#relaunch', true);
      await app.waitForFunction(() => window.__relaunch === 2, null, { timeout: 5000 });
      assert.equal(await app.evaluate(() => document.getElementById('notice')?.open || false), false, '电脑那边不再弹窗问');
      assert.equal(restarts, 3, '交给电脑上的 App 重启，不另外重启服务');
      // 等满两分钟启动编号都没换：说一声，不悄悄变回去
      await app.waitForFunction(() => window.__relaunch === 2);
      await f.waitForFunction(() => document.getElementById('relaunch').textContent === '正在重启…');   // 开始计时了才拨钟
      const said = plain.waitForEvent('dialog');
      await f.evaluate(() => { const real = Date.now; Date.now = () => real() + 130000; });
      const dialog = await said; assert.match(dialog.message(), /还没重启好/); await dialog.accept();
      const english = new URL(f.url());
      english.searchParams.set('lang', 'en');
      await f.goto(english.href);
      await checkButtons(f, ['Restart CatBox', 'Restart services'], [
        'Quit CatBox on the computer and reopen it, restarting all services',
        'Stop all CatBox services on the computer and start them again; the app stays open',
      ]);
    } finally { await appCtx.close(); await plain.close(); }
  } finally {
    box.server.closeAllConnections?.(); box.server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('确认框还开着又来一个：前一个当「否」了结，新的照常等点；前一个迟到的关闭不会把新的当「否」关掉', { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-notice2-'));
  const home = path.join(top, 'home');
  await mkdir(home, { recursive: true });
  let restarts = 0;
  const box = createCatbox({ restartServices: () => { restarts++; }, home, selfDir: plat, catboxDir: path.join(top, 'nest'), templatesDir: path.join(top, 't'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const page = await browser.newPage();
  try {
    await page.goto(`http://127.0.0.1:${box.server.address().port}/`);
    await page.waitForFunction(() => typeof window.catboxRelaunch === 'function');
    await page.evaluate(() => { window.first = window.catboxRelaunch('svc'); });
    await page.waitForFunction(() => document.getElementById('notice')?.open);
    // 前一个关掉时的 close 事件是事后才到的：记下它到了没有
    await page.evaluate(() => { window.__closed = 0; document.getElementById('notice').addEventListener('close', () => { window.__closed++; }); window.second = window.catboxRelaunch('svc'); });
    assert.equal(await page.evaluate(() => Promise.race([window.first, new Promise(r => setTimeout(() => r('还在等'), 2000))])), false, '前一个当「否」了结');
    await page.waitForFunction(() => window.__closed > 0);   // 前一个迟到的关闭到了、处理完了
    assert.equal(await page.evaluate(() => document.getElementById('notice').open), true, '新的还开着');
    await page.click('#notice-yes');
    assert.equal(await page.evaluate(() => Promise.race([window.second, new Promise(r => setTimeout(() => r('还在等'), 2000))])), true);
    for (let i = 0; i < 60 && restarts < 1; i++) await page.waitForTimeout(50);
    assert.equal(restarts, 1);
  } finally {
    await page.close();
    box.server.closeAllConnections?.(); box.server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
