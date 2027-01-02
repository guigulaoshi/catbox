// 「设置」里的备份：选好位置马上拍第一张、拍成过才亮绿；「立刻备份」点了马上有反应、正在拍不能重复点、刷新后还认得、没成写原因；「怎么恢复」收在点开才看的地方。
// 「每小时快照」的命令换成假脚本：等到放行的文件出现才写结果，不碰真的仓库。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createCatbox } from '../server.mjs';
import { openBrowser } from './_browser.mjs';
import { until } from './_until.mjs';

const plat = path.dirname(import.meta.dirname);
const browser = await openBrowser();
test.after(() => browser?.close());
const noUi = browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）';
const SHOTS = process.env.CATBOX_TEST_SHOTS || '';   // 给了目录就把每一步截下来，人看一眼

async function setup(t) {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-bknow-')), home = path.join(top, 'home'), nest = path.join(top, 'nest'), disk = path.join(top, 'disk');
  for (const d of [home, path.join(nest, '.catbox'), disk]) await mkdir(d, { recursive: true });
  await writeFile(path.join(home, 'roots.json'), '[]');
  const script = path.join(top, 'fake.mjs'), go = path.join(top, 'go');
  await writeFile(script, `import { existsSync, readFileSync, rmSync, watch, writeFileSync } from 'node:fs';
const go = ${JSON.stringify(go)};
if (!existsSync(go)) await new Promise(r => { const w = watch(${JSON.stringify(top)}, () => { if (existsSync(go)) { w.close(); r(); } }); if (existsSync(go)) { w.close(); r(); } });
const error = readFileSync(go, 'utf8'), file = ${JSON.stringify(path.join(home, 'snapshot-status.json'))}, repository = ${JSON.stringify(path.join(disk, 'catbox-snapshots'))}, at = new Date().toISOString();
rmSync(go);
const was = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
writeFileSync(file, JSON.stringify({ ...was, backup: { ok: !error, at, repository, ...(error ? { error } : {}) }, ...(error ? {} : { made: { [repository]: { at } } }) }));
process.exit(error ? 1 : 0);
`);
  await writeFile(path.join(nest, '.catbox', 'schedules.json'), JSON.stringify([{ id: 'hourly-snapshot', name: '每小时快照', when: '7 * * * *', command: `node "${script.split(path.sep).join('/')}"` }]));
  const box = createCatbox({ home, selfDir: plat, catboxDir: nest, templatesDir: path.join(top, 'templates'), agentOptions: { models: async () => ({}) }, toolsOptions: { registry: [] }, devOptions: { snapshots: true } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const page = await browser.newPage({ viewport: { width: 760, height: 900 } });
  t.after(async () => { await page.close(); await box.schedules.stop('catbox', 'hourly-snapshot').catch(() => {}); box.server.closeAllConnections?.(); box.server.close(); await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
  // 放行这一张（error 不空就是没成），等脚本跑完由定时那边收（正式跑着时每 20 秒一圈，这里直接叫），发 schedules 事件
  const finish = async (error = '') => { await writeFile(`${go}.tmp`, error); await rename(`${go}.tmp`, go); await until(async () => { await box.schedules.check(); return !existsSync(go) && !(await box.schedules.list('catbox')).find(x => x.id === 'hourly-snapshot').running; }, '这一张收了尾'); await box.schedules.check(); };   // 页面来取时顺手收掉的，下一圈才发事件
  const open = (hash, q = 'lang=zh') => page.goto(`http://127.0.0.1:${box.server.address().port}/raw/catbox/tabs/settings/index.html?${q}#${hash}`);
  const snap = async name => { if (SHOTS) { await mkdir(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, `${name}.png`) }); } };
  return { page, disk, finish, open, snap, box };
}
const row = page => page.$eval('#integrations .int-row', e => [e.querySelector('.int-dot').className.replace('int-dot', '').trim(), e.querySelector('.int-status').textContent]);
const waitRow = (page, want) => page.waitForFunction(w => document.querySelector('#integrations .int-row .int-status')?.textContent.startsWith(w), want);
const waitHead = (page, want) => page.waitForFunction(w => document.getElementById('bk-head').textContent.includes(w), want);
const dot = page => page.$eval('#bk-head .bk-dot', e => e.className.replace('bk-dot', '').trim());

test('选好文件夹马上拍第一张：正在拍、没拍成都不亮绿，拍成才绿；立刻备份当场转圈、刷新后还认得、没成写原因', { skip: noUi }, async t => {
  const { page, disk, finish, open, snap } = await setup(t);
  await open('conn');
  await page.click('#integrations .int-row .int-btn');
  await page.click('.int-chip:has-text("文件夹")');
  await page.fill('.int-folder input', disk);
  await page.click('.int-folder .int-btn');
  await waitRow(page, '正在拍第一张');
  assert.deepEqual(await row(page), ['warn', '正在拍第一张']);
  await snap('1-连接-正在拍第一张');
  await page.click('#subtabs [data-tab="data"]');
  await waitHead(page, '正在拍第一张');
  assert.deepEqual([await dot(page), await page.isDisabled('.bk-now'), await page.textContent('.bk-now')], ['wait', true, '正在备份…']);
  await snap('2-备份-正在拍第一张');

  await finish('放备份的地方没有权限');
  await waitHead(page, '还没拍成过');
  await waitHead(page, '放备份的地方没有权限'); await waitRow(page, '还没拍成过');
  assert.deepEqual([await dot(page), await page.isDisabled('.bk-now'), await row(page)], ['warn', false, ['warn', '还没拍成过']]);
  await snap('3-备份-还没拍成过');

  // 接口没回来之前就转圈，连点只发一次
  let posts = 0, letGo; const held = new Promise(r => { letGo = r; });
  await page.route('**/api/dev/backup-now', async r => { posts++; await held; await r.continue(); });
  await page.evaluate(() => { for (let i = 0; i < 3; i++) document.querySelector('.bk-now').click(); });
  assert.deepEqual([await page.isDisabled('.bk-now'), await page.getAttribute('.bk-now', 'aria-busy')], [true, 'true']);
  const sent = page.waitForResponse('**/api/dev/backup-now'); letGo(); assert.equal((await sent).status(), 200);
  await open('data'); await page.reload();
  await waitHead(page, '正在拍第一张');
  assert.deepEqual([posts, await page.isDisabled('.bk-now')], [1, true], '刷新后还认得正在拍');
  await finish();
  await page.waitForSelector('#bk-head .bk-dot.on'); await waitRow(page, '上次');
  assert.equal(await page.isDisabled('.bk-now'), false);
  assert.equal((await row(page))[0], 'on');
  assert.doesNotMatch(await page.textContent('#bk-head'), /还没拍成过|没有权限/);
  await snap('4-备份-拍成了');

  // 拍成过以后没成：写上次失败和原因
  await page.click('.bk-now');
  await finish('盘满了');
  await waitHead(page, '盘满了'); await waitRow(page, '上次失败');
  assert.deepEqual(await row(page), ['warn', '上次失败']);
  await page.unroute('**/api/dev/backup-now');
  await page.route('**/api/dev/backup-now', r => r.fulfill({ status: 400, json: { error: '备份文件夹不见了：把盘接上，或去「连接」重新选' } }));
  await page.click('.bk-now');
  await waitHead(page, '备份文件夹不见了');
  assert.equal(await page.isDisabled('.bk-now'), false, '没发起来能再点');
});

test('怎么恢复：平时收着，点开讲归档、取回文件、换电脑；按钮去归档、把话填进猫窝；重画不收起；中英文、手机宽、深浅色都放得下', { skip: noUi }, async t => {
  const { page, disk, open, snap, box } = await setup(t);
  let kind = 'folder';
  await page.route('**/api/dev/backup-stats', r => r.fulfill({ json: { target: { kind, configured: kind !== 'none', folder: disk }, made: true, running: false, runs: { backup: { ok: true, at: new Date().toISOString() } }, stats: null } }));
  await page.addInitScript(() => { window.got = []; addEventListener('message', e => { if (['popup', 'draft'].includes(e.data?.catbox)) window.got.push(e.data); }); });
  await open('data');
  const box_ = '#bk-restore details';
  await page.waitForSelector(box_);
  assert.equal(await page.isVisible('#bk-restore .bk-how'), false, '平时不占版面');
  await page.click(`${box_} > summary`);
  await page.click('#bk-restore button:has-text("打开归档")');
  await page.locator('#bk-restore button:has-text("交给猫窝")').nth(0).click();
  await page.locator('#bk-restore button:has-text("交给猫窝")').nth(1).click();
  await page.waitForFunction(() => window.got.length === 3);
  const got = await page.evaluate(() => window.got);
  assert.deepEqual(got.map(g => [g.catbox, g.url || g.id]), [['popup', '/raw/catbox/tabs/trash/index.html'], ['draft', 'catbox'], ['draft', 'catbox']]);
  assert.match(got[1].text, /取回一个文件/); assert.match(got[2].text, /从备份恢复/);
  const text = await page.textContent('#bk-restore');
  for (const w of ['无痕对话', '视频', '钥匙', '归档', '新电脑']) assert.ok(text.includes(w), w);
  const again = page.waitForResponse('**/api/dev/backup-local');
  await page.evaluate(() => { document.querySelector('#bk-restore details').dataset.old = '1'; });
  await box.schedules.toggle('catbox', 'hourly-snapshot', true); await again;
  await page.waitForFunction(() => { const d = document.querySelector('#bk-restore details'); return d && !d.dataset.old && d.open; });

  for (const [w, tone, lang] of [[360, 'dark', 'zh'], [360, 'light', 'en'], [760, 'light', 'zh'], [760, 'dark', 'en'], [260, 'light', 'en']]) {
    await page.setViewportSize({ width: w, height: 1100 }); await page.emulateMedia({ colorScheme: tone });
    await open('data', `lang=${lang}`); await page.reload();
    await page.waitForSelector(box_); await page.click(`${box_} > summary`);
    const bad = await page.evaluate(() => ({ wide: document.documentElement.scrollWidth > innerWidth, wrapped: [...document.querySelectorAll('.bk-now, .bk-refresh, #bk-restore button, #bk-restore a')].filter(b => b.getClientRects().length > 1 || b.scrollWidth > b.clientWidth + 1 || b.offsetHeight > 34).map(b => b.textContent) }));
    assert.deepEqual([bad.wide, bad.wrapped], [false, []], `${w} ${lang}`);
    if (lang === 'en') assert.doesNotMatch(await page.evaluate(() => document.getElementById('bk-head').innerText + document.getElementById('bk-restore').innerText), /[\u4e00-\u9fff]/);
    await snap(`5-怎么恢复-${w}-${tone}-${lang}`);
  }

  for (const k of ['timemachine', 'none']) {
    kind = k; await open('data', 'lang=zh'); await page.reload(); await page.waitForSelector(box_); await page.click(`${box_} > summary`);
    assert.equal(await page.locator('.bk-now').count(), 0, '不归平台拍的没有立刻备份');
    assert.equal(await page.locator('#bk-restore button:has-text("交给猫窝")').count(), k === 'none' ? 1 : 0, '新电脑还没选位置，恢复的入口要在');
    assert.equal(await dot(page), k === 'none' ? 'warn' : 'on');
    await snap(`6-${k}`);
  }
});
