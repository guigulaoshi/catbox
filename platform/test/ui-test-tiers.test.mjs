// 猫窝「开发 › 代码」的测试：标题「测试」，提交、推送、审核、模拟一框四排，点档名弹窗看这一档测些什么，写着测的是不是现在这份代码和最近一次；一根柱子一次，点了在外壳弹窗里看那一次的详情（没过的、找到的问题）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openBrowser } from './_browser.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const browser = await openBrowser();
test.after(() => browser?.close());

test('测试页：四类一框四排，一根柱子一次，点了弹窗看详情', { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const types = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml' };
  const at = new Date(2026, 11, 17, 3, 5).getTime();
  const run = (i, more) => ({ at: at - i * 86400e3, ok: true, pass: 291, fail: 0, durationMs: 200000 + i * 1000, ...more });
  let detail = null;
  const overview = { testRuns: 27, untestedPushes: 2, commitsSinceTest: 3 };
  const dev = { totalCommits: 88, tests: { configured: true, command: 'npm test', runs: [], e2e: {}, pushPending: 1, pushOverview: overview, tiers: [
    { id: 'commit', name: '提交', command: 'npm test', current: true, last: run(0), runs: Array.from({ length: 8 }, (_, i) => run(i)) },
    { id: 'push', name: '推送', command: 'npm run test:push', current: false, live: { at, doing: ['推送档自动测试'] }, last: run(0, { ok: false, pass: 2, fail: 1, skipped: 1, durationMs: 600000, failed: ['推送档自动测试'] }),
      runs: [run(0, { ok: false, pass: 2, fail: 1, skipped: 1, durationMs: 600000, failed: ['推送档自动测试'] }), run(1, { durationMs: 3725000, partial: true })] },
    { id: 'review', name: '优化', command: 'catbox-test-optimize', commitsSinceTest: 3, current: false, last: run(2, { bugs: 8 }), runs: [run(2, { bugs: 8 })] },
    { id: 'tester', name: '模拟', command: 'catbox-test-user', commitsSinceTest: 1, current: false, live: { at, stopWhen: '额度剩一成', doing: ['设备两两互测'] },
      last: run(1, { pass: 3, fail: 1, bugs: 0, durationMs: 3600e3 }),
      runs: [run(0, { pass: 1, fail: 1, automated: true, durationMs: 3600e3 }), run(1, { pass: 3, fail: 1, bugs: 0, durationMs: 3600e3 }), run(2, { pass: 4, fail: 0, bugs: 8, durationMs: 3600e3 })] },
  ] }, uncommitted: { files: 0, list: [] }, unpushed: { commits: 1, list: [] }, recent: [{ hash: 'a1b2c3d', at, message: '修复提交历史弹窗', unpushed: true }] };
  let commitInfo = null;
  const history = Array.from({ length: 27 }, (_, i) => run(i, { partial: i === 0 }));
  const historyRequests = [];
  const server = http.createServer(async (req, res) => {
    const { pathname: p, searchParams } = new URL(req.url, 'http://x');
    if (p === '/api/dev') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (searchParams.get('id') === 'catbox.pub') return res.end(JSON.stringify({ tests: { configured: false, runs: [], e2e: {}, tiers: [{ id: 'export', name: '导出', command: 'node platform/bin/export-review.mjs', commitsSincePush: 4, current: true, last: run(0), runs: [run(0)] }] } }));
      return res.end(JSON.stringify(dev));
    }
    if (p === '/api/dev/test-tier') {
      const tier = searchParams.get('tier');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (tier === 'export') return res.end(JSON.stringify({ tier: { id: 'export', name: '导出', command: 'node platform/bin/export-review.mjs' }, commitsSincePush: 4, sections: [{ title: '各项检查', items: [{ name: '密钥扫描' }] }] }));
      return res.end(JSON.stringify({ tier: { id: 'tester', name: '模拟', command: 'catbox-test-user' }, commitsSinceTest: 1, sections: [{ title: '规定动作', note: '先做完', items: [{ name: '推送档', note: '跑 npm run test:push' }] }, { title: '核心那批', items: [{ name: 'test/a.test.mjs', ms: 4200 }] }] }));
    }
    if (p === '/api/dev/test-run') { res.writeHead(detail ? 200 : 404, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify(detail || {})); }
    if (p === '/api/dev/push-history') {
      const before = Number(searchParams.get('before')) || Infinity;
      historyRequests.push(before);
      const runs = history.filter(r => r.at < before).slice(0, 20);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ runs, next: runs.length === 20 ? runs.at(-1).at : null, ...(before === Infinity ? { overview } : {}) }));
    }
    if (p === '/api/dev/commit') { res.writeHead(commitInfo ? 200 : 404, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify(commitInfo || { error: '找不到这条提交' })); }
    if (p.startsWith('/api/')) { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{}'); }
    let file = '';
    if (p.startsWith('/raw/catbox/')) {
      const cand = path.resolve(plat, decodeURIComponent(p.slice(12)));
      if (cand.startsWith(plat + path.sep)) file = cand;
    }
    else if (p === '/i18n.js') file = path.join(plat, 'web/i18n.js');
    else if (p === '/loading.svg') file = path.join(plat, 'web/loading.svg');
    else if (p === '/theme.css') { res.writeHead(200, { 'Content-Type': 'text/css' }); return res.end(''); }
    const body = file && await readFile(file).catch(() => null);
    if (!body) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    res.end(body);
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const page = await browser.newPage({ viewport: { width: 900, height: 900 } });
  try {
    await page.goto(`http://127.0.0.1:${server.address().port}/raw/catbox/tabs/dev/index.html?id=catbox#tests`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.tier[data-tier="tester"]', { timeout: 5000 });
    const tiers = await page.$$eval('.tier', gs => gs.map(g => ({ id: g.dataset.tier, name: g.querySelector('.tier-name').textContent, head: g.querySelector('.tier-head').textContent,
      bars: g.querySelectorAll('.bar').length, empty: g.querySelector('.empty')?.textContent || '' })));
    assert.equal(await page.$$eval('.tiers', g => g.length), 1, '四类在一个框里');
    assert.equal(await page.locator('.tiers > .gname .gname-left > span').first().innerText(), '测试');
    const stats = await page.locator('.tiers > .gname small').innerText();
    assert.match(stats, /27 次推送档测试.*2 次推送未测.*上次测试后新增 3 条提交/s);
    const commitHeader = page.locator('#body .group:not(.tiers) > .gname');
    assert.match(await commitHeader.locator('small').innerText(), /88 条提交.*1 条未推送/s);
    const headerLines = await page.locator('.gname-left').evaluateAll(lines => lines.map(line =>
      new Set([...line.querySelectorAll('.compact-summary span')].map(item => Math.round(item.getBoundingClientRect().top))).size));
    assert.deepEqual(headerLines, [1, 1], '宽屏统计各占一行');
    assert.deepEqual(tiers.map(t => t.id), ['commit', 'push', 'review', 'tester']);
    assert.deepEqual(tiers.map(t => t.name), ['提交', '推送', '优化', '模拟']);
    const pushTier = tiers[1];
    assert.match(pushTier.head, /^推送›1 条待测提交/);
    assert.match(tiers[2].head, /^优化›上次测试后新增 3 条提交/);
    assert.match(tiers[3].head, /^模拟›上次测试后新增 1 条提交/);
    assert.match(tiers[2].head, /挑出 8 个问题/);
    assert.match(tiers[3].head, /挑出 0 个问题/);
    assert.doesNotMatch(tiers[2].head + tiers[3].head, /\d+ (通过|失败)/);
    const manualHint = await page.locator('.tier[data-tier="review"] .bar').getAttribute('title');
    assert.match(manualHint, /挑出 8 个问题$/);
    assert.doesNotMatch(manualHint, /[✓✗]/);
    const testerHints = await page.locator('.tier[data-tier="tester"] .bar:not(.running)').evaluateAll(bars => bars.map(bar => bar.title));
    assert.match(testerHints.at(-1), /自动验收/);
    assert.match(testerHints.at(-2), /挑出 0 个问题/);
    assert.doesNotMatch(await page.locator('.tiers').innerText(), /改过了，要重测/);
    assert.deepEqual(await page.$$eval('#body .group:not(.tiers) > .gname', gs => gs.map(g => g.querySelector('.gname-left > span')?.textContent.trim())), ['提交历史'], '测试只有这四排：没有覆盖矩阵、耗时趋势，下面接提交历史');
    assert.equal(await page.$eval('#cards', c => c.hidden || !c.children.length), true, '上面没有卡片');
    assert.equal(await page.$('#runtest'), null, '不放「跑测试」按钮');
    assert.equal(tiers[0].bars, 8, '每跑一次一根');
    assert.match(tiers[0].head, /测的就是它.*12-17 03:05 · 3m 20s.*291 通过/, '写着最近一次哪天几点、跑了多久、结果');
    assert.match(pushTier.head, /正在跑.*推送档自动测试.*10m 0s.*1 步失败/, '正在跑的一档写着正在测什么');
    assert.match(await page.$eval('.tier[data-tier="tester"] .tier-now', e => e.textContent), /停止条件：额度剩一成/, '模拟的停止条件写在正在跑那一行');
    const liveH = await page.$eval('.tier[data-tier="push"] .tier-now', e => e.getBoundingClientRect().height);
    assert.ok(liveH > 0 && liveH < 28, `正在测信息单行显示不撑高（实际 ${liveH}px）`);
    assert.equal(pushTier.bars, 3, '正在跑的这次还没记进历次：最右边先放一根闪着的');
    assert.equal(await page.$$eval('.tier[data-tier="push"] .bar.running', b => b.length), 1);
    assert.equal(await page.$$eval('.tier[data-tier="commit"] .tier-now', b => b.length), 0, '没在跑的不写');
    // 柱子颜色都按通过率：全过绿、没过就黄到红（按没过的比例）；提交、推送没过一成全红，优化、模拟没过一半才全红，找到多少问题不影响
    const hues = async id => page.$$eval(`.tier[data-tier="${id}"] .bar:not(.running)`, bs => bs.map(b => Number(/oklch\([^ ]+ [^ ]+ (\d+)/.exec(b.style.getPropertyValue('--c'))?.[1])));
    assert.ok((await hues('commit')).every(h => h === 145), '全过的是绿');
    assert.deepEqual(await hues('push'), [145, 25], '没过三分之一：红；全过：绿（老的在左）');
    assert.deepEqual(await hues('tester'), [145, 58, 25], '全过（找到八个问题也算）绿、没过四分之一橙、没过一半红');
    // 点柱子：历史柱子和正在跑的柱子、正在跑标签都能打开详情弹窗
    await page.evaluate(() => { window.__pop = []; Object.defineProperty(window, 'parent', { value: { postMessage: m => window.__pop.push(m) } }); });
    await page.click('.tier[data-tier="push"] button.bar.running');
    const livePop = await page.evaluate(() => window.__pop[0]);
    assert.equal(livePop?.catbox, 'popup');
    assert.match(livePop.url, /^\/raw\/catbox\/tabs\/dev\/run\.html\?tier=push&at=\d+$/);
    await page.click('.tier[data-tier="push"] button.tag.run');
    assert.equal((await page.evaluate(() => window.__pop[1]))?.url, livePop.url, '点「正在跑」标签也能点开弹窗');
    await page.click('.tier[data-tier="push"] .tier-now');
    assert.equal((await page.evaluate(() => window.__pop[2]))?.url, livePop.url, '点正在测的内容也能点开弹窗');
    await page.locator('.tier[data-tier="push"] button.bar:not(.running)').last().click();
    const pop = await page.evaluate(() => window.__pop[3]);
    assert.equal(pop?.catbox, 'popup');
    assert.match(pop.url, /^\/raw\/catbox\/tabs\/dev\/run\.html\?tier=push&at=\d+$/);
    assert.match(pop.title, /推送 · 12-17 03:05/);
    // 点档名：弹窗看这一档测些什么
    await page.click('.tier[data-tier="tester"] .tier-title');
    const plan = await page.evaluate(() => window.__pop[4]);
    assert.equal(plan?.catbox, 'popup');
    assert.equal(plan.url, '/raw/catbox/tabs/dev/tier.html?tier=tester');
    assert.match(plan.title, /模拟 · 测些什么/);
    // 点提交历史里的提交：外壳弹窗打开提交详情
    await page.click('.commit-row[data-hash="a1b2c3d"]');
    const cpop = await page.evaluate(() => window.__pop[5]);
    assert.equal(cpop?.catbox, 'popup');
    assert.equal(cpop.url, '/raw/catbox/tabs/dev/commit.html?hash=a1b2c3d');
    assert.equal(cpop.title, '提交详情 · a1b2c3d');
    await page.click('.tier[data-tier="push"] .tier-title');
    const pushPop = await page.evaluate(() => window.__pop[6]);
    assert.equal(pushPop.catbox, 'popup');
    assert.equal(pushPop.title, '推送历史');
    commitInfo = {
      hash: 'a1b2c3d',
      fullHash: 'a1b2c3d4e5f67890a1b2c3d4e5f67890a1b2c3d4',
      at,
      author: 'Dev',
      subject: '修复提交历史弹窗',
      body: '补充改动文件与代码差异',
      unpushed: true,
      stats: { files: 2, added: 3, deleted: 1 },
      files: [
        { path: 'platform/tabs/dev/dev.js', status: 'M', added: 3, deleted: 1, binary: false, diff: '@@ -1,2 +1,4 @@\n-old\n+new\n+more' },
        { path: 'platform/web/icon.png', status: 'A', added: 0, deleted: 0, binary: true, diff: '' },
      ],
    };
    await page.goto(`http://127.0.0.1:${server.address().port}${cpop.url}`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.cm-diff');
    const cmText = await page.textContent('#commit');
    for (const w of ['修复提交历史弹窗', '补充改动文件与代码差异', 'a1b2c3d', '未推送', 'platform/tabs/dev/dev.js', '+new', '-old', '二进制文件变更']) assert.ok(cmText.includes(w), `提交弹窗里有「${w}」`);
    assert.equal(await page.$$eval('.cm-diff[open]', l => l.length), 2, '小提交默认展开差异');
    await page.click('.cm-sec-acts button');
    assert.equal(await page.$$eval('.cm-diff[open]', l => l.length), 0, '点折叠全部收起');
    await page.click('.cm-file:first-child');
    assert.equal(await page.$$eval('.cm-diff[open]', l => l.length), 1, '点文件列表自动展开对应差异');
    // 英文模式下提交弹窗界面文案不留中文（提交说明等用户数据照原样）
    await page.goto(`http://127.0.0.1:${server.address().port}${cpop.url}&lang=en`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.cm-diff');
    const cmHan = await page.evaluate(() => [...document.querySelectorAll('#commit *')].filter(e => !e.closest('[translate="no"]') && [...e.childNodes].some(n => n.nodeType === 3 && /[\u4e00-\u9fff]/.test(n.nodeValue))).map(e => e.textContent));
    assert.deepEqual(cmHan, [], '英文界面提交弹窗不剩中文');
    await page.goto(`http://127.0.0.1:${server.address().port}${plan.url}`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.plan-list');
    const planText = await page.textContent('#plan');
    for (const w of ['catbox-test-user', '上次测试后新增 1 条提交', '规定动作', '先做完', '推送档', 'npm run test:push', '核心那批', 'test/a.test.mjs', '4s']) assert.ok(planText.includes(w), `测些什么里有「${w}」`);
    // 详情页：各步、没过的、找到的问题
    detail = { tier: { id: 'push', name: '推送' }, at, ok: false, pass: 2, fail: 1, durationMs: 600000, steps: [{ name: '推送档自动测试', ok: false, note: '两条没过', durationMs: 1000, rerun: 'node platform/bin/push-test.mjs pushunit', failures: [{ name: '丙按钮点得动', at: 'test/c.push.test.mjs:12', why: 'AssertionError: 没反应' }] }, { name: '提交档（npm test）', ok: true, durationMs: 2000 }],
      bugs: [{ title: '甲页面报错', status: 'fixed', commit: 'abc123' }, { title: '要不要改乙', status: 'triage' }] };
    await page.goto(`http://127.0.0.1:${server.address().port}${pop.url}`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.run-list');
    const text = await page.textContent('#run');
    assert.match(text, /600000|10m 0s/);
    for (const w of ['推送档自动测试', '两条没过', '提交档（npm test）', '甲页面报错', '已修', 'abc123', '要不要改乙', '待议', '丙按钮点得动', 'test/c.push.test.mjs:12', '没反应', 'push-test.mjs pushunit']) assert.ok(text.includes(w), `详情里有「${w}」`);
    detail = { tier: { id: 'review', name: '优化' }, at, ok: true, pass: 8, fail: 0, durationMs: 600000, commitsSinceRun: 3, bugs: [{ title: '甲页面报错', status: 'fixed' }] };
    await page.goto(`http://127.0.0.1:${server.address().port}/raw/catbox/tabs/dev/run.html?tier=review&at=${at}`, { waitUntil: 'domcontentloaded' });
    const reviewDetails = await page.locator('.run-sum').innerText();
    assert.match(reviewDetails, /挑出 1 个问题.*本次测试后新增 3 条提交/s);
    assert.doesNotMatch(reviewDetails, /8 通过/);
    detail = { tier: { id: 'tester', name: '模拟' }, at, ok: true, pass: 8, fail: 0, durationMs: 600000, groups: ['agents'] };
    await page.goto(`http://127.0.0.1:${server.address().port}/raw/catbox/tabs/dev/run.html?tier=tester&at=${at}`, { waitUntil: 'domcontentloaded' });
    assert.match(await page.locator('.run-sum').innerText(), /自动验收.*8 通过/s);
    await page.setViewportSize({ width: 390, height: 480 });
    await page.goto(`http://127.0.0.1:${server.address().port}${pushPop.url}?lang=en`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.querySelectorAll('.push-history-row').length === 20);
    assert.match(await page.locator('#push-overview').innerText(), /27 push test runs.*2 untested pushes.*3 new commits since last test/s);
    assert.deepEqual(historyRequests, [Infinity], '先只读第一页');
    assert.match(await page.locator('.push-history-row').first().innerText(), /Partial|Partially|Partial run/i);
    await page.locator('#push-more').scrollIntoViewIfNeeded();
    await page.waitForFunction(() => document.querySelectorAll('.push-history-row').length === 27);
    assert.deepEqual(historyRequests, [Infinity, history[19].at], '滚到底自动请求下一页');
    assert.deepEqual(await page.locator('.push-history-row').evaluateAll(rows => rows.map(r => Number(new URL(r.href).searchParams.get('at')))), history.map(r => r.at));
    assert.equal(await page.locator('#push-plan').getAttribute('href'), 'tier.html?tier=push');
    await page.goto(`http://127.0.0.1:${server.address().port}/raw/catbox/tabs/dev/index.html?id=catbox&lang=en#tests`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.tier[data-tier="tester"]', { timeout: 5000 });
    await page.waitForFunction(() => document.querySelector('.tier .tier-name')?.textContent === 'Commit');
    assert.deepEqual(await page.$$eval('.tier .tier-name', ns => ns.map(n => n.textContent.trim())), ['Commit', 'Push', 'Optimize', 'Simulate'], '英文界面顺序一样');
    const han = await page.$$eval('.tier', gs => gs.flatMap(g => [...g.querySelectorAll('*')].filter(e => !e.closest('[translate="no"]') && [...e.childNodes].some(n => n.nodeType === 3 && /[\u4e00-\u9fff]/.test(n.textContent))).map(e => e.textContent)));
    assert.deepEqual(han, [], '英文界面四排里不剩中文');
    // 导出档显示距上次推送新增的提交数（中英文 + 测些什么弹窗）
    await page.goto(`http://127.0.0.1:${server.address().port}/raw/catbox/tabs/dev/index.html?id=catbox.pub#tests`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.tier[data-tier="export"]', { timeout: 5000 });
    assert.match(await page.locator('.tier[data-tier="export"] .tier-head').textContent(), /^导出›上次推送后新增 4 条提交/);
    await page.goto(`http://127.0.0.1:${server.address().port}/raw/catbox/tabs/dev/index.html?id=catbox.pub&lang=en#tests`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.tier[data-tier="export"]', { timeout: 5000 });
    assert.match(await page.locator('.tier[data-tier="export"] .tier-head').textContent(), /4 new commits since last push/);
    await page.goto(`http://127.0.0.1:${server.address().port}/raw/catbox/tabs/dev/tier.html?tier=export&id=catbox.pub`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.plan-list');
    assert.match(await page.textContent('#plan'), /上次推送后新增 4 条提交/);
    if (process.env.CATBOX_SHOT_DIR) await page.screenshot({ path: path.join(process.env.CATBOX_SHOT_DIR, 'tiers-en.png') });
  } finally {
    await page.close();
    server.closeAllConnections?.(); server.close();
  }
});
