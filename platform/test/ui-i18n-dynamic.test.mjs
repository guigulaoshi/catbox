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
  } finally { await page.close(); box.server.close(); await rm(top, { recursive: true, force: true }); }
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
  } finally { await page.close(); box.server.close(); await rm(top, { recursive: true, force: true }); }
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
    assert.equal(await page.textContent('.row.ask.closed'), 'Edit app.js · answered');
  } finally { await page.close(); srv.server.close(); }
});

test('英文界面：正在回复时换厂商的确认、存储没数成、归档与移动的说明都有英文', { skip }, async () => {
  const read = f => readFile(path.join(plat, f), 'utf8');
  const [code, shell, inv] = await Promise.all([read('web/i18n.js'), read('web/shell.js'), read('tabs/inventory/inventory.js')]);
  // 说明从源码里取，改了文案没改词条会在这里拦下
  const said = [...shell.matchAll(/`((?:归档|彻底删除)「\$\{n\.name\}」[^`]+)`/g), ...shell.matchAll(/`(「[^`]*」里有正在录的音[^`]+)`/g)].map(m => m[1].replace(/\$\{[^}]+\}/g, 'Foo'));
  assert.equal(said.length, 5, JSON.stringify(said));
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
