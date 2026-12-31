// 「开发」「系统 › 待办 / 后台」和它们的弹窗：等接口时一律先放转圈（不留白、不留着上一个子页的内容、不写「加载中…」），
// 数据来了转圈换掉；读失败说「没连上」能重试，不画成「没有」。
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

const types = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml' };
const dev = { at: Date.now(), repo: '/tmp/x', branch: 'main', totalCommits: 1, worktrees: 0, uncommitted: { files: 0, list: [] }, unpushed: { commits: 0, list: [] }, recent: [], todos: [], tests: { configured: true, command: 'npm test', running: false, runs: [] } };
const data = {
  '/api/dev': dev,
  '/api/dev/logs': { counts: { crash: 0, error: 0, settings: 0, warn: 0, total: 0 }, items: [] },
  '/api/dev/dbs': { dbs: [] },
  '/api/tools': { tools: [] },
  '/api/skills/about': { skills: [] },
  '/api/procs': { services: [] },
  '/api/runs': { runs: [], orphans: [] },
  '/api/cluster': { nodes: [] },
  '/api/schedules': { tasks: [] },
  '/api/tree': { nodes: [] },
  '/api/dev/test-tier': { tier: { id: 'commit', name: '提交', command: 'npm test' }, sections: [] },
  '/api/chat/waiting/detail': { items: [] },
};

// mode[path]：'hold' 先不回（release 时回），'fail' 断掉连接；不写照常回
function fakeServer() {
  const mode = {}, held = {};
  const send = (res, p) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(data[p] ?? {})); };
  const server = http.createServer(async (req, res) => {
    const p = new URL(req.url, 'http://x').pathname;
    if (p.startsWith('/api/')) {
      if (p === '/api/events') return; // 事件流不回
      if (mode[p] === 'hold') { (held[p] ||= []).push(res); return; }
      if (mode[p] === 'fail') { res.destroy(); return; }
      return send(res, p);
    }
    let file = '';
    if (p.startsWith('/raw/catbox/')) file = path.join(plat, decodeURIComponent(p.slice(12)));
    else if (p === '/i18n.js' || p === '/loading.svg' || p === '/loading.css') file = path.join(plat, 'web', p.slice(1));
    else if (p === '/theme.css') { res.writeHead(200, { 'Content-Type': 'text/css' }); return res.end(''); }
    const body = file && await readFile(file).catch(() => null);
    if (!body) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    res.end(body);
  });
  const release = p => { delete mode[p]; for (const res of held[p] || []) send(res, p); held[p] = []; };
  return { server, mode, release };
}

test('开发页：等接口时放转圈，切子页不留着上一页，读失败说没连上能重试', { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const { server, mode, release } = fakeServer();
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}/raw/catbox/tabs/dev`;
  const page = await browser.newPage({ viewport: { width: 900, height: 700 } });
  const spinning = sel => page.$eval(sel, e => { const r = e.getBoundingClientRect(); return r.height > 0 && getComputedStyle(e, '::before').animationName === 'cb-spin'; }).catch(() => false);
  try {
    // 开发数据读不到：说没连上、带重试，点了重试读到就画出来
    mode['/api/dev'] = 'fail';
    await page.goto(`${base}/index.html?id=demo#tests`);
    await page.waitForSelector('#body .offline button', { timeout: 3000 });
    assert.match(await page.textContent('#body'), /没连上/);
    delete mode['/api/dev'];
    await page.click('#body .offline button');
    await page.waitForSelector('.tiers, #body .group', { timeout: 3000 });
    assert.equal(await page.$('#body .cb-loading'), null);

    // 切到「日志」：读的时候是转圈，不留着「代码」的内容；读到了转圈摘掉
    mode['/api/dev/logs'] = 'hold';
    await page.click('#subtabs [data-tab="logs"]');
    await page.waitForSelector('#body > .cb-loading', { timeout: 2000 });
    assert.ok(await spinning('#body > .cb-loading'), '转圈用 /loading.css 画出来');
    assert.equal(await page.$$eval('#body > *', es => es.length), 1, '只剩转圈，上一个子页的内容清掉了');
    release('/api/dev/logs');
    await page.waitForSelector('.log-bar', { timeout: 2000 });
    assert.equal(await page.$('#body .cb-loading'), null);

    // 「数据库」读失败：不画成「暂无数据库」
    mode['/api/dev/dbs'] = 'fail';
    await page.click('#subtabs [data-tab="dbs"]');
    await page.waitForSelector('#body .offline', { timeout: 2000 });
    assert.doesNotMatch(await page.textContent('#body'), /暂无数据库/);

    // 数据库查询：结果区放转圈，按钮不写「正在查…」
    delete mode['/api/dev/dbs'];
    data['/api/dev/dbs'] = { dbs: [{ path: '/tmp/a.sqlite3', name: 'a.sqlite3', size: 1, tables: [{ name: 't', type: 'table', rows: 1, columns: [{ name: 'x', type: 'TEXT' }] }] }] };
    mode['/api/dev/db/query'] = 'hold';
    await page.click('#body .offline button');
    await page.waitForSelector('.dbmain .cb-loading', { timeout: 2000 });
    assert.equal((await page.textContent('.dbbar .btn')).trim(), '运行');
    release('/api/dev/db/query');
    await page.waitForFunction(() => !document.querySelector('.dbmain .cb-loading'), null, { timeout: 2000 });

    // 「依赖」：读的时候转圈
    mode['/api/tools'] = 'hold'; mode['/api/skills/about'] = 'hold';
    await page.click('#subtabs [data-tab="deps"]');
    await page.waitForSelector('#body > .cb-loading', { timeout: 2000 });
    release('/api/tools'); release('/api/skills/about');
    await page.waitForSelector('#body .dep-sec', { timeout: 2000 });
    assert.equal(await page.$('#body .cb-loading'), null);

    // 「开发 › 进行中」：服务读到了、Agent 一节还在读时那一节先放转圈
    mode['/api/procs'] = 'hold'; mode['/api/runs'] = 'hold'; mode['/api/cluster'] = 'hold';
    await page.goto(`${base}/index.html?id=demo&view=procs`);
    assert.ok(await spinning('#body > .cb-loading'), '服务没回来前是转圈');
    release('/api/procs'); release('/api/runs');
    await page.waitForSelector('.cluster .crewjobs > .cb-loading', { timeout: 2000 });
    release('/api/cluster');
    await page.waitForFunction(() => !document.querySelector('.cluster .cb-loading'), null, { timeout: 4000 });

    // 「系统 › 任务」：定时一节先放转圈
    mode['/api/schedules'] = 'hold';
    await page.goto(`${base}/index.html?id=demo&view=run`);
    await page.waitForSelector('.sched-sec > .cb-loading', { timeout: 3000 });
    release('/api/schedules');
    await page.waitForFunction(() => !document.querySelector('.sched-sec .cb-loading'), null, { timeout: 2000 });

    // 定时列出来以后，对话树变了（归档、改名）又正好读不到开发数据：列表照样在，不换成「没连上」
    await page.goto(`${base}/tier.html?tier=commit`);
    const inner = await (await page.evaluateHandle(src => { const f = document.createElement('iframe'); f.src = src; document.body.append(f); return f; }, `${base}/index.html?id=demo&view=run`)).asElement().contentFrame();
    await inner.waitForSelector('.sched-sec'); await inner.waitForFunction(() => !document.querySelector('.cb-loading'));
    mode['/api/dev'] = 'fail'; let asked = 0; page.on('request', r => { if (new URL(r.url()).pathname === '/api/schedules') asked++; });
    await page.evaluate(() => new BroadcastChannel('catbox-events').postMessage({ topic: 'chats', data: {} }));
    for (let i = 0; i < 200 && !asked; i++) await page.waitForTimeout(10);
    assert.ok(asked, '定时跟着重取'); await inner.waitForFunction(() => !document.querySelector('.cb-loading'));
    assert.equal(await inner.$('.offline'), null); assert.ok(await inner.$('.sched-sec'));
    delete mode['/api/dev'];

    // 弹窗：没回来前转圈不写字；读失败说没连上，不说「没有这一档」
    mode['/api/dev/test-tier'] = 'hold';
    await page.goto(`${base}/tier.html?tier=commit`);
    assert.ok(await spinning('#plan > .cb-loading'));
    assert.doesNotMatch(await page.textContent('#plan'), /加载中/);
    mode['/api/dev/test-tier'] = 'fail';
    await page.goto(`${base}/tier.html?tier=commit`);
    await page.waitForFunction(() => /没连上/.test(document.querySelector('#plan').textContent), null, { timeout: 2000 });
    for (const [file, box] of [['run.html?tier=commit&at=1', '#run'], ['commit.html?hash=abc', '#commit']]) {
      mode['/api/dev/test-run'] = 'hold'; mode['/api/dev/commit'] = 'hold';
      await page.goto(`${base}/${file}`, { waitUntil: 'domcontentloaded' });
      assert.ok(await spinning(`${box} > .cb-loading`), `${file} 先转圈`);
    }
    mode['/api/chat/waiting/detail'] = 'fail';
    await page.goto(`${base}/waiting.html?id=demo`);
    await page.waitForFunction(() => /没连上/.test(document.querySelector('#root').textContent), null, { timeout: 2000 });
    assert.doesNotMatch(await page.textContent('#root'), /没有运行中的任务/);
  } finally {
    await page.close();
    server.closeAllConnections?.(); server.close();
  }
});

test('「进行中」的 Agent 列表英文界面不留中文：平台起的名字、步骤都换，用户的命令照原样', { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const { server } = fakeServer(); await new Promise(r => server.listen(0, '127.0.0.1', r));
  const page = await browser.newPage();
  try {
    await page.goto(`http://127.0.0.1:${server.address().port}/raw/catbox/tabs/dev/index.html?id=demo&lang=en`);
    await page.evaluate(() => { const d = document.createElement('div'); d.id = 'jobs'; d.translate = false; document.body.append(d); });
    const rows = await page.evaluate(() => {
      const job = (id, name, more) => ({ id, name, kind: 'job', parent: 'a', phase: 'run', ...more });
      window.catboxCrew.draw(null, document.getElementById('jobs'), { nodes: [{ id: 'a', kind: 'talk', name: '甲', busy: 'run' }, job('1', '定时回来', { task: '09:30 回来接着干' }), job('2', '盯着', { task: 'tail 日志' }), job('3', '工作流', { task: 'x' }), job('4', '子 Agent', { task: '查资料', step: '读文件 x.md' })] });
      return [...document.querySelectorAll('#jobs .job')].map(r => [...r.children].map(c => c.textContent).filter(Boolean).join(' '));
    });
    assert.deepEqual(rows.slice(1).map(r => r.replace(/^└ ?/, '')), ['Scheduled return Back at 09:30', 'Monitor tail 日志', 'Workflow x', rows[4].replace(/^└ ?/, '')]);
    assert.match(rows[4], /查资料 · \w+ x\.md$/);
  } finally { await page.close(); server.closeAllConnections?.(); await new Promise(r => server.close(r)); }
});
