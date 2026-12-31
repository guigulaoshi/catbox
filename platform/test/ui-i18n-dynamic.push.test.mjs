// 英文界面：动态统计与操作名会翻译，中栏顶上的对话名照原样显示。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCatbox } from '../server.mjs';
import { openBrowser } from './_browser.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const browser = await openBrowser();
test.after(() => browser?.close());
const skip = browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）';

test('英文界面：提交历史统计和推送按钮显示在同一行，数字只出现在统计里', { skip }, async () => {
  const types = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml' };
  const dev = { at: Date.now(), repo: '/tmp/x', branch: 'main', totalCommits: 5, worktrees: 0, uncommitted: { files: 0 }, unpushed: { commits: 3, list: [] }, recent: [], todos: [], tests: { configured: true, command: 'npm test', running: false, runs: [] } };
  const server = http.createServer(async (req, res) => {
    const p = new URL(req.url, 'http://x').pathname;
    if (p === '/api/dev') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify(dev)); }
    if (p.startsWith('/api/')) { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{}'); }
    let file = '';
    if (p.startsWith('/raw/catbox/')) file = path.join(plat, decodeURIComponent(p.slice(12)));
    else if (p === '/i18n.js') file = path.join(plat, 'web/i18n.js');
    else if (p === '/loading.svg') file = path.join(plat, 'web/loading.svg');
    else if (p === '/theme.css') { res.writeHead(200, { 'Content-Type': 'text/css' }); return res.end(''); }
    const body = file && await readFile(file).catch(() => null);
    if (!body) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    res.end(body);
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const page = await browser.newPage({ viewport: { width: 1100, height: 700 } });
  try {
    await page.goto(`http://127.0.0.1:${server.address().port}/raw/catbox/tabs/dev/index.html?id=catbox&lang=en`);
    const btn = page.getByRole('button', { name: 'Push to remote', exact: true });
    await btn.waitFor({ timeout: 5000 });
    const heading = await btn.evaluate(action => {
      const stats = action.closest('.gname').querySelector('.compact-summary');
      const left = stats.getBoundingClientRect(), right = action.getBoundingClientRect();
      return { text: stats.innerText.replace(/\s+/g, ' '), sameRow: left.bottom > right.top && right.bottom > left.top };
    });
    assert.deepEqual(heading, { text: '5 commits · 3 unpushed', sameRow: true });
  } finally { await page.close(); server.close(); }
});

test('英文界面：中栏顶上的对话名（连同上级名字）标了不翻', { skip }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-i18n-name-'));
  const home = path.join(top, 'home'), life = path.join(top, 'life');
  const chat = async (dir, j) => { await mkdir(path.join(dir, '.catbox'), { recursive: true }); await writeFile(path.join(dir, '.catbox', 'chat.json'), JSON.stringify(j)); };
  await chat(life, { id: 'life', name: '生活' });
  await chat(path.join(life, 'trip'), { id: 'trip', name: '旅行' });
  await mkdir(home, { recursive: true });
  await writeFile(path.join(home, 'roots.json'), JSON.stringify([{ id: 'life', dir: life }]));
  const box = createCatbox({ home, selfDir: plat, catboxDir: path.join(top, 'nest'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  try {
    await page.goto(`http://127.0.0.1:${box.server.address().port}/?lang=en`);
    await page.click('.node[data-id="life.trip"] .name');
    await page.waitForFunction(() => /旅行/.test(document.querySelector('#where .htitle')?.textContent || ''));
    assert.equal(await page.$eval('#where .htitle', e => e.closest('[translate="no"]') ? 'no' : ''), 'no');
    // 网页里（不是桌面外壳）新建对话点「目录」：弹的输入框标题也是英文
    const asked = new Promise(r => page.once('dialog', async d => { r(d.message()); await d.dismiss(); }));
    await page.click('button.addroot');
    await page.waitForSelector('#ask[open] #ask-dir');
    // 「放在哪」里的猫窝跟左栏一样叫 CatBox，用户起的名字原样
    const where = await page.$$eval('#ask-in option', os => os.map(o => o.textContent.trim()));
    assert.ok(where.includes('Under “CatBox”'), JSON.stringify(where));
    assert.ok(where.some(t => t.includes('生活')), JSON.stringify(where));
    await page.click('#ask-dir');
    assert.equal(await asked, 'Folder');
    // 重名：目录那行跟真建出来的一样往后编号
    await page.selectOption('#ask-in', 'life');
    await page.fill('#ask-name', 'trip2');
    assert.match(await page.getAttribute('#ask-dir', 'title'), /trip2$/);
    await page.fill('#ask-name', 'trip');
    assert.match(await page.getAttribute('#ask-dir', 'title'), /trip 2$/);
  } finally { await page.close(); box.server.close(); await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
});

test('外壳地址带 ?lang=（和服务器记的语言不一样）：对话页跟外壳同一种语言，不是一半中文一半英文', { skip }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-i18n-chat-'));
  const home = path.join(top, 'home'), life = path.join(top, 'life');
  await mkdir(path.join(life, '.catbox'), { recursive: true }); await writeFile(path.join(life, '.catbox', 'chat.json'), JSON.stringify({ id: 'life', name: '生活' }));
  await mkdir(home, { recursive: true });
  await writeFile(path.join(home, 'roots.json'), JSON.stringify([{ id: 'life', dir: life }]));
  await writeFile(path.join(home, 'theme.json'), JSON.stringify({ mode: 'light', lang: 'en' }));
  const box = createCatbox({ home, selfDir: plat, catboxDir: path.join(top, 'nest'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  try {
    await page.goto(`http://127.0.0.1:${box.server.address().port}/?lang=zh`);
    await page.click('.node[data-id="life"] .name');
    await page.waitForFunction(() => [...document.querySelectorAll('#talks iframe')].some(f => !f.hasAttribute('data-off') && /[?&]id=life/.test(f.src)));
    const src = await page.evaluate(() => [...document.querySelectorAll('#talks iframe')].find(f => !f.hasAttribute('data-off')).src);
    assert.match(src, /[?&]lang=zh/, '对话页地址带上外壳的语言');
  } finally { await page.close(); box.server.close(); await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
});

test('弹框里不露浏览器断网的原话（Failed to fetch / Load failed）：中文、英文界面都换成「没连上」', { skip }, async () => {
  const code = await readFile(path.join(plat, 'web/i18n.js'), 'utf8');
  for (const [lang, want] of [['zh', '没连上，稍后再试'], ['en', 'Couldn’t connect; try again later']]) {
    const page = await browser.newPage();
    try {
      await page.setContent('<body></body>');
      await page.evaluate(l => { window.CATBOX_LANG = l; }, lang);
      await page.addScriptTag({ content: code });
      const said = [];
      page.on('dialog', d => { said.push(d.message()); void d.dismiss().catch(() => {}); });
      for (const m of ['Failed to fetch', 'Load failed', 'TypeError: Failed to fetch', '别的错']) { await page.evaluate(x => alert(x), m); }
      assert.deepEqual(said, [want, want, want, '别的错']);
    } finally { await page.close(); }
  }
});

test('英文界面：拼了数字的悬停提示（Token 页柱子「总计 … · 净消耗 …」）照样翻', { skip }, async () => {
  const server = http.createServer(async (req, res) => {
    const p = new URL(req.url, 'http://x').pathname;
    if (p === '/i18n.js') { res.writeHead(200, { 'Content-Type': 'text/javascript' }); return res.end(await readFile(path.join(plat, 'web/i18n.js'))); }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><script src="/i18n.js"></script><div id="col" title="2026-12-18\n总计 65K · 净消耗 613\nClaude 65K">x</div>');
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const page = await browser.newPage();
  try {
    await page.goto(`http://127.0.0.1:${server.address().port}/?lang=en`);
    await page.waitForFunction(() => !/总计/.test(document.getElementById('col').title));
    assert.equal(await page.getAttribute('#col', 'title'), '2026-12-18\nTotal 65K · Net 613\nClaude 65K');
  } finally { await page.close(); server.close(); }
});

test('英文界面：存储页的缓存名（连删除按钮的提示）、备用模型的「某模型 每周」照样翻', { skip }, async () => {
  const server = http.createServer(async (req, res) => {
    const p = new URL(req.url, 'http://x').pathname;
    if (p === '/i18n.js') { res.writeHead(200, { 'Content-Type': 'text/javascript' }); return res.end(await readFile(path.join(plat, 'web/i18n.js'))); }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><script src="/i18n.js"></script><b id="n">uv 缓存</b><button id="d" aria-label="把「Homebrew 下载缓存」挪进废纸篓">删</button><span id="w">Fable 每周</span><div id="sw1">换成 Fable，强度低</div><div id="sw2">换成 Opus</div>');
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const page = await browser.newPage();
  try {
    await page.goto(`http://127.0.0.1:${server.address().port}/?lang=en`);
    await page.waitForFunction(() => !/缓存/.test(document.getElementById('n').textContent));
    assert.equal(await page.textContent('#n'), 'uv cache');
    assert.equal(await page.getAttribute('#d', 'aria-label'), 'Move “Homebrew download cache” to the Trash');
    assert.equal(await page.textContent('#w'), 'Fable weekly');
    assert.equal(await page.textContent('#sw1'), 'Switched to Fable, effort low');
    assert.equal(await page.textContent('#sw2'), 'Switched to Opus');
  } finally { await page.close(); server.close(); }
});

test('英文界面：权限确认卡片标题与已回答折叠条中的中文工具动作前缀（跑命令/改等）译成英文', { skip }, async () => {
  const { chatPageServer } = await import('./_browser.mjs');
  const items = [
    { k: 'ask', id: 'a1', kind: 'permission', title: '跑命令 touch perm_ok.txt', options: [{ id: 'allow', label: '允许' }] },
    { k: 'ask', id: 'a2', kind: 'permission', title: '改 app.js', done: true },
    { k: 'ask', id: 'a3', kind: 'permission', title: '改 app.js', done: true, verdict: 'allowed' },
    { k: 'ask', id: 'a4', kind: 'permission', title: '改 app.js', done: true, verdict: 'denied' },
  ];
  const srv = await chatPageServer(async (req, res, p) => {
    const json = body => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (p === '/term/api/open') return json({ kind: 'chat' });
    if (p === '/term/api/agent/stream') { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write(`data: ${JSON.stringify({ op: 'reset', items, phase: 'done', now: Date.now() })}\n\n`); return; }
  });
  const page = await browser.newPage();
  try {
    await page.goto(`${srv.base}/term/chat?id=k&lang=en`);
    await page.waitForSelector('.row.ask h4');
    assert.equal(await page.textContent('.row.ask h4'), 'Run touch perm_ok.txt');
    assert.deepEqual(await page.$$eval('.row.ask.closed', els => els.map(e => e.textContent)), ['Edit app.js · answered', 'Edit app.js · allowed', 'Edit app.js · denied']);
    const modelBtnWhiteSpace = await page.$eval('#model-btn', e => getComputedStyle(e).whiteSpace);
    assert.equal(modelBtnWhiteSpace, 'nowrap', '桌面端 #model-btn 须设置 white-space: nowrap');
  } finally { await page.close(); srv.server.close(); }
});

test('英文界面：右栏 Tasks 运行卡片的工具动词前缀译为英文，参数保留 translate="no"', { skip }, async () => {
  const types = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml' };
  const dev = { at: Date.now(), repo: '/tmp/x', branch: 'main', totalCommits: 1, worktrees: 0, uncommitted: { files: 0 }, unpushed: { commits: 0, list: [] }, recent: [], todos: [], tests: { configured: false, runs: [] } };
  const cluster = { nodes: [{ id: 'catbox', kind: 'talk', name: '猫窝', busy: 'run' }] };
  const detail = {
    items: [
      { id: 'fg', kind: 'fg', name: 'Codex', task: '跑命令 echo hi', elapsedMs: 6000, totalSteps: 2 },
    ],
  };
  const server = http.createServer(async (req, res) => {
    const p = new URL(req.url, 'http://x').pathname;
    const json = body => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (p === '/api/dev') return json(dev);
    if (p === '/api/cluster') return json(cluster);
    if (p === '/api/chat/waiting/detail') return json(detail);
    if (p === '/api/schedules') return json({ items: [] });
    if (p.startsWith('/api/')) return json({});
    let file = '';
    if (p.startsWith('/raw/catbox/')) file = path.join(plat, decodeURIComponent(p.slice(12)));
    else if (p === '/i18n.js' || p === '/loading.css' || p === '/loading.svg') file = path.join(plat, 'web', p.slice(1));
    else if (p === '/theme.css') { res.writeHead(200, { 'Content-Type': 'text/css' }); return res.end(''); }
    const body = file && await readFile(file).catch(() => null);
    if (!body) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    res.end(body);
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const page = await browser.newPage({ viewport: { width: 900, height: 700 } });
  try {
    await page.goto(`http://127.0.0.1:${server.address().port}/raw/catbox/tabs/dev/index.html?id=catbox&view=procs&lang=en`);
    await page.waitForSelector('.run-card .run-what', { timeout: 5000 });
    const info = await page.$eval('.run-card .run-now', e => ({
      step: e.querySelector('.run-step')?.textContent.trim() || '',
      what: e.querySelector('.run-what')?.textContent.trim() || '',
      argNo: e.querySelector('.run-what [translate="no"]')?.textContent || '',
    }));
    assert.equal(info.step, 'Step 2');
    assert.equal(info.what, 'Run echo hi');
    assert.doesNotMatch(`${info.step} ${info.what}`, /[\u4e00-\u9fff]/, '英文界面 Tasks 运行卡片工具动词不留中文');
    assert.equal(info.argNo, 'echo hi');
    const samples = await page.evaluate(() => [
      window.catboxT('跑命令 echo hi'),
      window.catboxT('读文件 app.js'),
      window.catboxT('改文件 index.js'),
      window.catboxT('写文件 out.txt'),
      window.catboxT('搜文件 *.mjs'),
      window.catboxT('搜内容 TODO'),
      window.catboxT('上网查 catbox'),
      window.catboxT('读网页 https://example.com'),
      window.catboxT('派子 Agent audit'),
      window.catboxT('派子任务 check'),
      window.catboxT('用技能 cleanup'),
    ]);
    assert.deepEqual(samples, [
      'Run echo hi',
      'Read app.js',
      'Edit index.js',
      'Write out.txt',
      'Find *.mjs',
      'Search TODO',
      'Search catbox',
      'Fetch https://example.com',
      'Subagent audit',
      'Subagent check',
      'Skill cleanup',
    ]);
  } finally { await page.close(); server.closeAllConnections?.(); server.close(); }
});

test('英文界面：正在回复时换厂商的确认、存储没数成、归档与移动的说明都有英文', { skip }, async () => {
  const read = f => readFile(path.join(plat, f), 'utf8');
  const [code, shell, inv] = await Promise.all([read('web/i18n.js'), read('web/shell.js'), read('tabs/inventory/inventory.js')]);
  // 说明从源码里取，改了文案没改词条会在这里拦下
  const said = [...shell.matchAll(/`((?:归档|彻底删除)「\$\{n\.name\}」[^`]+)`/g), ...shell.matchAll(/`(「[^`]*」里有正在录的音[^`]+)`/g)].map(m => m[1].replace(/\$\{[^}]+\}/g, 'Foo'));
  assert.ok(said.length >= 6, JSON.stringify(said));   // 取不出来了要知道，多写几句不算错
  said.push('当前回复结束后，这一段写好交接稿交给 Codex 接着做。', '这一段写好交接稿交给 Codex 接着做。', /'(没数成[^']+)'/.exec(inv)[1]);
  const page = await browser.newPage();
  try {
    await page.setContent('<body></body>');
    await page.evaluate(() => { window.CATBOX_LANG = 'en'; });
    await page.addScriptTag({ content: code });
    const got = await page.evaluate(list => list.map(s => window.catboxT(s)), said);
    assert.deepEqual(got.filter(s => /[\u4e00-\u9fff]/.test(s)), []);
  } finally { await page.close(); }
});

test('英文界面：开发页加载模块期间（DOMContentLoaded 之前）刷新按钮首帧即显示 Refresh，不闪中文', { skip }, async () => {
  const types = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml' };
  const held = [];
  const server = http.createServer(async (req, res) => {
    const p = new URL(req.url, 'http://x').pathname;
    // 挂住 dev.js 模块，模拟加载期间 DOMContentLoaded 尚未触发的首帧画面
    if (p === '/raw/catbox/tabs/dev/dev.js') { held.push(res); return; }
    if (p.startsWith('/api/')) { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{}'); }
    let file = '';
    if (p.startsWith('/raw/catbox/')) file = path.join(plat, decodeURIComponent(p.slice(12)));
    else if (p === '/i18n.js' || p === '/loading.css' || p === '/loading.svg') file = path.join(plat, 'web', p.slice(1));
    else if (p === '/theme.css') { res.writeHead(200, { 'Content-Type': 'text/css' }); return res.end(''); }
    const body = file && await readFile(file).catch(() => null);
    if (!body) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    res.end(body);
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const page = await browser.newPage({ viewport: { width: 900, height: 700 } });
  await page.addInitScript(() => {
    window.__dcl = false;
    document.addEventListener('DOMContentLoaded', () => { window.__dcl = true; });
  });
  try {
    await page.goto(`http://127.0.0.1:${server.address().port}/raw/catbox/tabs/dev/index.html?id=catbox&lang=en`, { waitUntil: 'commit' });
    await page.waitForSelector('#refresh', { timeout: 5000 });
    const state = await page.evaluate(() => ({ dcl: window.__dcl, text: document.getElementById('refresh').textContent.trim() }));
    assert.equal(state.dcl, false, 'DOMContentLoaded 尚未触发');
    assert.equal(state.text, 'Refresh');
  } finally {
    for (const r of held) r.destroy();
    await page.close();
    server.closeAllConnections?.(); server.close();
  }
});

test('英文界面：左栏折叠下级对话的 aria-label 为英文且不残留中文分组或括弧', { skip }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-i18n-fold-'));
  const home = path.join(top, 'home'), life = path.join(top, 'life');
  const chat = async (dir, j) => { await mkdir(path.join(dir, '.catbox'), { recursive: true }); await writeFile(path.join(dir, '.catbox', 'chat.json'), JSON.stringify(j)); };
  await chat(life, { id: 'life', name: '生活' });
  await chat(path.join(life, 'trip'), { id: 'trip', name: '旅行' });
  await mkdir(home, { recursive: true });
  await writeFile(path.join(home, 'roots.json'), JSON.stringify([{ id: 'life', dir: life }]));
  const box = createCatbox({ home, selfDir: plat, catboxDir: path.join(top, 'nest'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  try {
    await page.goto(`http://127.0.0.1:${box.server.address().port}/?lang=en`);
    await page.waitForSelector('.node[data-id="life"] .caret');
    await page.click('.node[data-id="life"] .caret');
    await page.waitForSelector('.node[data-id="life"] .name .count');
    const aria = await page.getAttribute('.node[data-id="life"] .name', 'aria-label');
    assert.equal(aria, '生活 (1 collapsed)');
    const grouped = await page.evaluate(() => window.catboxT('草稿：生活（折叠了 2 个）'));
    assert.equal(grouped, 'Draft: 生活 (2 collapsed)');
  } finally { await page.close(); box.server.close(); await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
});

test('英文界面：文档 › 简介与规范里的「猫窝」分组译为 CatBox，开发 › 日志 Jetsam 译为英文且窄宽顶栏与筛选条不折行', { skip }, async () => {
  const types = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml' };
  const dev = { at: Date.now(), repo: '/tmp/x', branch: 'main', totalCommits: 1, worktrees: 0, uncommitted: { files: 0 }, unpushed: { commits: 0, list: [] }, recent: [], todos: [], tests: { configured: true, command: 'npm test', running: false, runs: [] } };
  const logs = {
    counts: { crash: 0, error: 0, settings: 0, warn: 1, total: 1 },
    items: [
      { level: 'warn', at: Date.now(), source: 'macOS 内存压力', file: 'JetsamEvent-2026-12-25.ips', message: 'JetsamEvent-2026-12-25.ips · 系统内存压力事件（Jetsam）', detail: '时间: 2026-12-25' },
    ],
  };
  const ctx = {
    levels: [
      { index: 0, id: '', name: '全部对话', path: '~/CatBox/chats/AGENTS.md', exists: true, own: false, text: '# All', docs: [] },
      { index: 1, id: 'catbox', name: '猫窝', path: '~/CatBox/chats/猫窝/AGENTS.md', exists: true, own: true, text: '# Nest', docs: [] },
      { index: 2, id: 'demo', name: '自定义对话', path: '~/CatBox/chats/demo/AGENTS.md', exists: true, own: true, text: '# Demo', docs: [] },
    ],
  };
  const rules = {
    rules: [
      { level: '总目录', kind: 'agents', name: 'AGENTS.md', path: '~/CatBox/AGENTS.md', text: '# Root' },
      { level: '猫窝', kind: 'agents', name: 'AGENTS.md', path: '~/CatBox/chats/猫窝/AGENTS.md', text: '# Nest' },
      { level: '自定义对话', kind: 'agents', name: 'AGENTS.md', path: '~/CatBox/chats/demo/AGENTS.md', text: '# Demo' },
    ],
  };
  const server = http.createServer(async (req, res) => {
    const p = new URL(req.url, 'http://x').pathname;
    const json = body => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (p === '/api/dev') return json(dev);
    if (p === '/api/dev/logs') return json(logs);
    if (p === '/api/context') return json(ctx);
    if (p === '/api/context/rules') return json(rules);
    if (p === '/api/about') return json({ template: { id: 'catbox', name: '猫窝' }, tabs: [], subs: [], manage: true, readme: null });
    if (p === '/api/files/scopes') return json({ scopes: [], designDocs: [] });
    if (p.startsWith('/api/')) return json({});
    let file = '';
    if (p.startsWith('/raw/catbox/')) file = path.join(plat, decodeURIComponent(p.slice(12)));
    else if (p === '/i18n.js' || p === '/loading.css' || p === '/loading.svg') file = path.join(plat, 'web', p.slice(1));
    else if (p === '/theme.css') { res.writeHead(200, { 'Content-Type': 'text/css' }); return res.end(''); }
    const body = file && await readFile(file).catch(() => null);
    if (!body) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    res.end(body);
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const page = await browser.newPage({ viewport: { width: 390, height: 700 } });
  try {
    // 1. 文档 › 简介：猫窝级别卡片译为 CatBox，自定义对话名保持原样
    await page.goto(`${base}/raw/catbox/tabs/context/index.html?id=catbox&lang=en`);
    await page.waitForFunction(() => document.querySelectorAll('#levels .lv-name').length >= 3);
    const lvNames = await page.$$eval('#levels .lv-name', els => els.map(e => ({ text: e.textContent.trim(), no: e.translate === false })));
    assert.deepEqual(lvNames, [
      { text: 'All chats', no: false },
      { text: 'CatBox', no: false },
      { text: '自定义对话', no: true },
    ]);

    // 2. 文档 › 规范：猫窝分组标题译为 CatBox，自定义对话分组保持原样
    await page.click('#subtabs button[data-tab="rules"]');
    await page.waitForFunction(() => document.querySelectorAll('#rules-list h2.sec').length >= 3);
    const secNames = await page.$$eval('#rules-list h2.sec', els => els.map(e => ({ text: e.textContent.trim(), no: e.translate === false })));
    assert.deepEqual(secNames, [
      { text: 'Root', no: false },
      { text: 'CatBox', no: false },
      { text: '自定义对话', no: true },
    ]);

    // 3. 开发 › 日志：Jetsam 告警正文译为英文且文件名标 translate="no"，窄屏顶栏与筛选条单行不折行
    await page.goto(`${base}/raw/catbox/tabs/dev/index.html?id=catbox&lang=en#logs`);
    await page.waitForSelector('.log-row .log-msg');
    const logInfo = await page.evaluate(() => {
      const msg = document.querySelector('.log-row .log-msg');
      const spans = [...msg.querySelectorAll('span')];
      const top = document.querySelector('.top').getBoundingClientRect();
      const subBtns = [...document.querySelectorAll('#subtabs button')].filter(b => b.offsetParent).map(b => Math.round(b.getBoundingClientRect().top));
      const refresh = document.getElementById('refresh').getBoundingClientRect();
      const subRect = document.getElementById('subtabs').getBoundingClientRect();
      const pills = [...document.querySelectorAll('.log-pills .log-pill')].map(b => Math.round(b.getBoundingClientRect().top));
      return {
        text: msg.textContent.trim(),
        fileNo: spans[0]?.translate === false,
        topHeight: Math.round(top.height),
        subRows: new Set(subBtns).size,
        refreshSameRow: refresh.bottom > subRect.top && subRect.bottom > refresh.top,
        pillRows: new Set(pills).size,
        overflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth,
      };
    });
    assert.equal(logInfo.text, 'JetsamEvent-2026-12-25.ips · macOS memory pressure event (Jetsam)');
    assert.equal(logInfo.fileNo, true, '文件名保持 translate="no"');
    assert.equal(logInfo.subRows, 1, `子页签应单行可滚，不折行：${JSON.stringify(logInfo)}`);
    assert.equal(logInfo.refreshSameRow, true, `刷新按钮与子页签同一行：${JSON.stringify(logInfo)}`);
    assert.ok(logInfo.topHeight < 52, `顶栏高度应为单行：${JSON.stringify(logInfo)}`);
    assert.equal(logInfo.pillRows, 1, `日志筛选条应单行可滚，不折行：${JSON.stringify(logInfo)}`);
    assert.equal(logInfo.overflowX, false, `窄屏整页不横向溢出：${JSON.stringify(logInfo)}`);
  } finally { await page.close(); server.closeAllConnections?.(); server.close(); }
});

test('英文界面：存储统计页「By chat」图例猫窝译为 CatBox，扫描中按钮在字后面转圈、不叠在字上', { skip }, async () => {
  const types = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml' };
  const inv = {
    scanning: true,
    disk: { total: 500e9, free: 200e9 },
    sections: [
      { owner: '猫窝', size: 120e6, groups: [{ name: '平台', size: 120e6, items: [{ name: '日志', size: 120e6, path: '/tmp/a' }] }] },
      { owner: '示例项目', size: 80e6, groups: [{ name: '缓存', size: 80e6, items: [{ name: 'temp', size: 80e6, path: '/tmp/b', cache: true }] }] },
    ],
  };
  const server = http.createServer(async (req, res) => {
    const p = new URL(req.url, 'http://x').pathname;
    if (p === '/api/inventory') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify(inv)); }
    if (p === '/api/events') { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); return res.end(''); }
    let file = '';
    if (p.startsWith('/raw/catbox/')) file = path.join(plat, decodeURIComponent(p.slice(12)));
    else if (p === '/i18n.js' || p === '/loading.css' || p === '/loading.svg') file = path.join(plat, 'web', p.slice(1));
    else if (p === '/theme.css') { res.writeHead(200, { 'Content-Type': 'text/css' }); return res.end(''); }
    const body = file && await readFile(file).catch(() => null);
    if (!body) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    res.end(body);
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const page = await browser.newPage({ viewport: { width: 900, height: 700 } });
  try {
    await page.goto(`http://127.0.0.1:${server.address().port}/raw/catbox/tabs/inventory/storage.html?lang=en`);
    await page.waitForFunction(() => document.querySelectorAll('.pie').length >= 2);
    const res = await page.evaluate(() => {
      const byChatPie = [...document.querySelectorAll('.pie')][1];
      const names = [...byChatPie.querySelectorAll('.pleg .name')].map(e => ({ text: e.textContent.trim(), no: e.translate === false }));
      const again = document.getElementById('again');
      return {
        names,
        disabled: again.disabled,
        busy: again.getAttribute('aria-busy'),
        ring: getComputedStyle(again, '::after').width, text: again.textContent, over: again.scrollWidth > again.clientWidth,
      };
    });
    assert.deepEqual(res.names, [
      { text: 'CatBox', no: false },
      { text: '示例项目', no: true },
    ]);
    assert.equal(res.disabled, true);
    assert.deepEqual([res.busy, res.ring, res.over], ['true', '13px', false], '扫描中按钮在字后面转圈，不叠在字上、不撑出去');
    assert.ok(res.text && !/[\u4e00-\u9fff]/.test(res.text), res.text);
  } finally { await page.close(); server.closeAllConnections?.(); server.close(); }
});

test('英文界面：Token 页「By chat」环形图图例根对话在按天/按周/按月/全部均译为 CatBox，不残留中文猫窝', { skip }, async () => {
  const types = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml' };
  const byTalk = { catbox: { total: 6000 }, demo: { total: 4000 } };
  const byAgent = { claude: { total: 10000 } };
  const row = extra => ({ ...extra, input: 1000, cacheRead: 8000, cacheWrite: 500, output: 500, total: 10000, net: 1500, turns: 2, byAgent, byTalk });
  const tok = {
    grandTotal: row({}),
    daily: [row({ day: '2026-12-26' })],
    weekly: [row({ week: '2026-W52' })],
    monthly: [row({ month: '2026-12' })],
    byId: {
      catbox: { tree: { total: 6000 }, own: { total: 6000 } },
      demo: { tree: { total: 4000 }, own: { total: 4000 } },
    },
  };
  const tree = {
    nodes: [
      { id: 'catbox', name: '猫窝', depth: 0 },
      { id: 'demo', name: '示例对话', depth: 0 },
    ],
  };
  const server = http.createServer(async (req, res) => {
    const p = new URL(req.url, 'http://x').pathname;
    if (p === '/api/tokens') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify(tok)); }
    if (p === '/api/tree') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify(tree)); }
    let file = '';
    if (p.startsWith('/raw/catbox/')) file = path.join(plat, decodeURIComponent(p.slice(12)));
    else if (p === '/i18n.js' || p === '/loading.css' || p === '/loading.svg') file = path.join(plat, 'web', p.slice(1));
    else if (p === '/theme.css') { res.writeHead(200, { 'Content-Type': 'text/css' }); return res.end(''); }
    const body = file && await readFile(file).catch(() => null);
    if (!body) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    res.end(body);
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const page = await browser.newPage({ viewport: { width: 900, height: 700 } });
  try {
    await page.goto(`http://127.0.0.1:${server.address().port}/raw/catbox/tabs/tokens/index.html?id=catbox&lang=en`);
    await page.waitForFunction(() => document.querySelectorAll('.piecard').length >= 2);
    const readLegend = () => page.evaluate(() => {
      const chatPie = [...document.querySelectorAll('.piecard')][1];
      return [...chatPie.querySelectorAll('.legrow .ln')].map(e => ({ text: e.textContent.trim(), no: e.translate === false }));
    });
    const want = [
      { text: 'CatBox', no: false },
      { text: '示例对话', no: true },
    ];
    for (const label of ['Daily', 'Weekly', 'Monthly', 'All']) {
      await page.getByRole('button', { name: label, exact: true }).click();
      await page.waitForFunction(() => {
        const chatPie = [...document.querySelectorAll('.piecard')][1];
        return [...chatPie.querySelectorAll('.legrow .ln')].some(e => e.textContent.trim() === 'CatBox');
      });
      assert.deepEqual(await readLegend(), want, `时间范围 ${label} 下根对话图例应为 CatBox`);
    }
  } finally { await page.close(); server.closeAllConnections?.(); server.close(); }
});
