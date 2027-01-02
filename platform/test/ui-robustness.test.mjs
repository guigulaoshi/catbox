import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openBrowser } from './_browser.mjs';

const plat = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };

function serveStatic(routes) {
  return http.createServer(async (req, res) => {
    try {
      const u = new URL(req.url, 'http://127.0.0.1');
      if (u.pathname === '/api/events') { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write(': ok\n\n'); return; }
      if (routes[u.pathname]) return await routes[u.pathname](req, res, u);
      if (u.pathname === '/theme.css') { res.writeHead(200, { 'Content-Type': 'text/css' }); res.end(''); return; }
      if (u.pathname === '/loading.svg') { res.writeHead(200, { 'Content-Type': 'image/svg+xml' }); res.end('<svg xmlns="http://www.w3.org/2000/svg"></svg>'); return; }
      let file = '';
      if (u.pathname.startsWith('/tabs/') || u.pathname.startsWith('/web/')) file = path.join(plat, u.pathname.slice(1));
      else if (u.pathname.startsWith('/raw/catbox/')) file = path.join(plat, u.pathname.slice('/raw/catbox/'.length));
      if (!file) { res.writeHead(404); res.end(); return; }
      const body = await readFile(file, 'utf8');
      res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'text/plain; charset=utf-8' });
      res.end(body);
    } catch (e) {
      if (!res.headersSent) res.writeHead(500);
      res.end(String(e?.message || e));
    }
  });
}

test('界面健壮性：代码页推送不误切待办页，英文模式周/行/设置与新 i18n 规则无残留中文，备用模型弹窗失败不关闭', async t => {
  const browser = await openBrowser();
  if (!browser) return t.skip('未装 Playwright');
  let lang = 'zh';
  let devCalls = 0;
  const server = serveStatic({
    '/i18n.js': async (_req, res) => {
      const code = await readFile(path.join(plat, 'web/i18n.js'), 'utf8');
      res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' });
      res.end(`window.CATBOX_LANG = ${JSON.stringify(lang)};\nwindow.CATBOX_WORDS = {};\n${code}`);
    },
    '/api/dev': (_req, res) => {
      devCalls++;
      // 第二次拉取故意返回 500，测试按钮不卡死且仍留在代码页
      if (devCalls === 2) { res.writeHead(500); res.end('{}'); return; }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        id: 'catbox', isPlatform: true, branch: 'main', repo: '~/CatBox', worktrees: 1, totalCommits: 10,
        uncommitted: { files: 0, added: 0, deleted: 0, list: [] },
        unpushed: { commits: 2, added: 5, deleted: 1, upstream: 'origin/main', list: [] },
        recent: [{ hash: 'abc1234', at: Date.now(), message: '测试提交' }],
        todos: [{ id: 't1', text: '不应该在代码页冒出来', status: 'todo' }],
        tests: { configured: true, runs: [], tiers: [{ id: 'commit', name: '提交', runs: [], live: null }] },
      }));
    },
    '/api/dev/logs/report': (_req, res) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{}'); },
    '/api/dev/push': (_req, res) => {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: '远端拒绝' }));
    },
    '/api/dev/dbs': (_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ dbs: [{ name: 'catbox.sqlite3', path: '/tmp/a.db', size: 4096, tables: [{ name: 'events', rows: 12, columns: [{ name: 'id', type: 'INTEGER', pk: 1 }] }] }] }));
    },
    '/api/dev/db/query': (_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ columns: ['id'], rows: [[1]], ms: 1 }));
    },
    '/api/dev/logs': (_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ counts: { crash: 0, error: 0, settings: 1, warn: 0, total: 1 }, items: [{ level: 'settings', source: 'app', message: 'changed', at: Date.now() }] }));
    },
    '/api/tree': (_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ nodes: [{ id: 'catbox', name: 'CatBox' }] }));
    },
    '/api/tokens': (_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        grandTotal: { total: 1000, net: 1000, input: 600, output: 400, cacheRead: 0, cacheWrite: 0, turns: 1, byAgent: { claude: { total: 1000 } }, byId: {} },
        daily: [{ day: '2026-12-18', total: 1000, net: 1000, input: 600, output: 400, turns: 1, byAgent: { claude: { total: 1000 } } }],
        weekly: [{ week: '2026-W51', total: 1000, net: 1000, input: 600, output: 400, turns: 1, byAgent: { claude: { total: 1000 } } }],
        monthly: [{ month: '2026-12', total: 1000, net: 1000, input: 600, output: 400, turns: 1, byAgent: { claude: { total: 1000 } } }],
      }));
    },
    '/api/agents/models': (_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ models: [{ agent: 'claude', group: 'Claude', model: 'sonnet', name: 'Sonnet', efforts: ['low', 'high'], enabled: true }] }));
    },
    '/api/agents': (req, res) => {
      if (req.method === 'POST') {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: '保存失败测试' }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ onLimit: { mode: 'switch', fallbacks: ['claude:sonnet|high'] } }));
    },
    '/api/chat/usage': (_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ windows: [], byModel: {}, authNeeded: false }));
    },
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const ctx = await browser.newContext({ viewport: { width: 1000, height: 700 } });
  const page = await ctx.newPage();
  page.setDefaultTimeout(6000);
  try {
    // 1. 代码页点推送：留在代码页、失败后显示报错且按钮恢复可点
    await page.goto(`${base}/tabs/dev/index.html?id=catbox#tests`, { waitUntil: 'domcontentloaded' });
    const pushBtn = page.locator('button', { hasText: '推送远端' });
    await pushBtn.waitFor();
    await pushBtn.click();
    await page.locator('.push-err', { hasText: '远端拒绝' }).waitFor();
    assert.equal(await page.$eval('.push-err', e => getComputedStyle(e).borderTopLeftRadius), '0px', '卡片里的报错平铺，不套圆角框');
    assert.equal(await page.locator('text=不应该在代码页冒出来').count(), 0, '点击推送不能把代码页重画成待办页');
    assert.equal(await pushBtn.isDisabled(), false, '即使 /api/dev 失败，推送按钮也不能卡死在禁用状态');

    // 2. 英文模式：数据表 rows、日志 SETTINGS、tokens 周无中文，以及 i18n 新规则
    lang = 'en';
    await page.goto(`${base}/tabs/dev/index.html?id=catbox&lang=en#dbs`, { waitUntil: 'domcontentloaded' });
    await page.locator('select.db-sel').waitFor();
    const tblText = await page.locator('select.db-sel').textContent();
    assert.match(tblText, /12 rows/);
    assert.doesNotMatch(tblText, /[\u4e00-\u9fa5]/);

    await page.locator('button[data-tab="logs"]').click();
    await page.locator('.log-badge.settings').waitFor();
    const badgeText = await page.locator('.log-badge.settings').textContent();
    assert.equal(badgeText, 'SETTINGS');

    const i18nCheck = await page.evaluate(() => ({
      a: window.catboxT('Claude 未登录'),
      b: window.catboxT('已完成 3'),
      c: window.catboxT('10 通过 / 1 失败'),
      d: window.catboxT('今天 09:30'),
      e: window.catboxT('80% · 覆盖 75%'),
    }));
    assert.equal(i18nCheck.a, 'Claude not signed in');
    assert.equal(i18nCheck.b, 'Done 3');
    assert.equal(i18nCheck.c, '10 passed / 1 failed');
    assert.equal(i18nCheck.d, 'today 09:30');
    assert.equal(i18nCheck.e, '80% · coverage 75%');

    await page.goto(`${base}/tabs/tokens/index.html?id=catbox&lang=en`, { waitUntil: 'domcontentloaded' });
    const weekBtn = page.locator('button', { hasText: /week/i });
    await weekBtn.waitFor();
    await weekBtn.click();
    const tokText = await page.locator('#head').textContent();
    assert.match(tokText, /2026-W51/);
    assert.doesNotMatch(tokText, /[\u4e00-\u9fa5]/);

    // 3. 备用模型弹窗：英文下无中文强度、保存失败弹错且恢复按钮不关闭
    let alertMsg = '';
    page.on('dialog', async d => { alertMsg = d.message(); await d.accept().catch(() => {}); });
    await page.goto(`${base}/tabs/settings/fallback.html?lang=en`, { waitUntil: 'domcontentloaded' });
    await page.locator('#card .mp-opt').first().waitFor();
    const cardText = await page.locator('#card').innerText();
    assert.match(cardText, /high/i);
    assert.doesNotMatch(cardText, /[\u4e00-\u9fa5]/);
    await page.locator('#ok').click();
    await page.waitForFunction(() => !document.getElementById('ok').disabled);
    assert.match(alertMsg, /保存失败测试/);
  } finally {
    await ctx.close();
    await browser.close();
    server.closeAllConnections?.();
    server.close();
  }
});
