// 等数据要有加载动画（平台自带的页：看文件、上下文、设置、缺工具、等服务；外壳的在 ui-loading-shell.test.mjs）：读的不是页面本地就有的，等的时候是 .cb-loading 转圈，数据来了换掉；
// 读失败不画成「没有 / 暂无」。接口用 page.route 拦住，放行前看转圈、放行后看换掉。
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

// 拦住一个接口：返回放行函数（不给 body 就照常转给服务器）
function hold(page, pattern) {
  let open;
  const gate = new Promise(r => { open = r; });
  const ready = page.route(pattern, async route => { const how = await gate; if (how?.abort) await route.abort(); else if (how?.body != null) await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(how.body) }); else await route.continue(); });
  return { ready, release: how => open(how) };
}
const spin = (page, sel) => page.$eval(sel, e => !!e.querySelector('.cb-loading') || e.matches('.cb-loading')).catch(() => false);

let top, box, base;
test.before(async () => {
  if (!browser) return;
  top = await mkdtemp(path.join(tmpdir(), 'catbox-loading-'));
  const home = path.join(top, 'home'), work = path.join(top, 'work');
  await mkdir(path.join(work, '.catbox'), { recursive: true });
  await writeFile(path.join(work, '.catbox', 'chat.json'), JSON.stringify({ id: 'work', name: '工作' }));
  await mkdir(home, { recursive: true });
  await writeFile(path.join(home, 'roots.json'), JSON.stringify([{ id: 'work', dir: work }]));
  box = createCatbox({ home, selfDir: plat, catboxDir: path.join(top, 'nest'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${box.server.address().port}`;
});
test.after(async () => {
  if (!box) return;
  box.server.closeAllConnections?.(); await new Promise(r => box.server.close(r));
  await box.close?.().catch?.(() => {});
  await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});

test('平台页：文件、上下文、设置、缺工具、等服务各页等数据转圈，读失败不说「没有」', { skip }, async () => {
  const page = await browser.newPage({ viewport: { width: 900, height: 700 } });
  try {
    // 看文件：换文件先转圈；连不上不说「找不到这个文件」
    let f = hold(page, '**/api/file/read*');
    await f.ready;
    await page.goto(`${base}/raw/catbox/tabs/file/index.html?path=${encodeURIComponent('/tmp/x.md')}`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.querySelector('#body .cb-loading'));
    f.release({ abort: true });
    await page.waitForFunction(() => !document.querySelector('#body .cb-loading'));
    assert.doesNotMatch(await page.textContent('#body'), /找不到/, '连不上不当成没有这个文件');
    await page.unroute('**/api/file/read*');

    // 上下文 › 文件：目录清单没回来转圈；读失败不说「暂无文件」
    const sc = hold(page, '**/api/files/scopes*');
    await sc.ready;
    await page.goto(`${base}/raw/catbox/tabs/context/index.html?id=work&view=files`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.querySelector('#file-list .cb-loading'));
    sc.release({ abort: true });
    await page.waitForFunction(() => !document.querySelector('#file-list .cb-loading'));
    assert.doesNotMatch(await page.textContent('#file-list'), /暂无/, '没读到目录清单不说暂无文件');

    // 设置：皮肤、语言等 /api/theme 时转圈；设备读失败不说「暂无」
    const th = hold(page, '**/api/theme');
    const dv = hold(page, '**/api/devices');
    await Promise.all([th.ready, dv.ready]);
    await page.goto(`${base}/raw/catbox/tabs/settings/index.html?id=catbox`, { waitUntil: 'domcontentloaded' });
    assert.equal(await spin(page, '#modes'), true, '皮肤那排转圈');
    assert.equal(await spin(page, '#langs'), true, '语言那排转圈');
    th.release();
    await page.waitForFunction(() => document.querySelector('#modes .pill'));
    assert.equal(await spin(page, '#modes'), false);
    const asked = page.waitForRequest('**/api/devices');
    await page.click('nav [data-tab="conn"]');
    await asked;   // 切到连接、去取设备了：这时设备那块该在转圈
    assert.equal(await spin(page, '#devices'), true, '设备列表等着时转圈');
    dv.release({ abort: true });
    await page.waitForFunction(() => !document.querySelector('#devices .cb-loading'));
    assert.doesNotMatch(await page.textContent('#devices'), /暂无/, '设备没读到不说暂无');
    assert.match(await page.textContent('#devices'), /没连上/);

    // 缺工具页：等清单转圈
    const nd = hold(page, '**/api/tools/missing*');
    await nd.ready;
    await page.goto(`${base}/raw/catbox/tabs/need/index.html?id=work&url=x`, { waitUntil: 'domcontentloaded' });
    assert.equal(await spin(page, '#list'), true, '缺工具清单转圈');
    nd.release({ body: { missing: [{ id: 't', name: 'T', state: 'missing', install: { kind: 'run' } }] } });
    await page.waitForFunction(() => !document.querySelector('#list .cb-loading'));

    // 等服务页：第一次探完之前只转圈，不先写「页面暂时打不开」
    const pr = hold(page, '**/api/procs*');
    await pr.ready;
    const probing = page.waitForRequest('**/api/procs*');
    await page.goto(`${base}/raw/catbox/tabs/wait/index.html?id=work&url=${encodeURIComponent('http://127.0.0.1:1/')}`, { waitUntil: 'load' });
    await probing;   // 页面载完、第一次探已经发出去（还压着没回）
    assert.equal(await page.isVisible('#wait'), true, '先转圈');
    assert.equal(await page.isVisible('h1'), false, '还没探完不写打不开');
    pr.release({ body: { services: [] } });
    await page.waitForSelector('h1', { state: 'visible' });
    assert.equal(await page.isVisible('#wait'), false);
  } finally { await page.close(); }
});
