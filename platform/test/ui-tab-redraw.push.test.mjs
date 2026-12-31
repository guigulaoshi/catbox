// 右栏各页重画时不弄丢手上的东西：慢的旧结果不盖新的、拼字时不换输入框、日志和柱子图停在翻到的地方；复制、交给对话的按钮说的是真结果
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chatPageServer, openBrowser } from './_browser.mjs';
import { until } from './_shell.mjs';

const browser = await openBrowser(), ui = { skip: browser ? false : '这台机器没装 Playwright' };
test.after(() => browser?.close());
const J = (res, o) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
async function open(url, handle, { framed = false, init = null, viewport } = {}) {
  const srv = await chatPageServer(handle), page = await browser.newPage(viewport ? { viewport } : {});
  page.on('pageerror', e => console.error(url, e.stack));
  // 页面里数着：每个接口回来了几次
  await page.addInitScript(() => { window.back = {}; const real = window.fetch; window.fetch = (...a) => real(...a).then(r => { const p = new URL(r.url).pathname; window.back[p] = (window.back[p] || 0) + 1; return r; }); });
  if (init) await page.addInitScript(init);
  if (framed) await page.route('**/outer', r => r.fulfill({ contentType: 'text/html', body: `<iframe style="width:900px;height:700px" src="${url}"></iframe>` }));
  await page.goto(srv.base + (framed ? '/outer' : url));
  return { page, f: framed ? page.frames().find(x => x.parentFrame()) : page, close: async () => { await page.close(); srv.close(); } };
}
const devStub = (p, res) => { if (p === '/api/cluster') J(res, { nodes: [] }); else if (p === '/api/schedules') J(res, { tasks: [] }); };
// 某个接口回来第 n 次、页面也处理完了
const came = async (f, p, n) => { await f.waitForFunction(([x, k]) => (window.back[x] || 0) >= k, [p, n]); await f.evaluate(() => fetch('/api/probe').then(r => r.text())); };
const say = (page, data) => page.evaluate(d => { const c = new BroadcastChannel('catbox-events'); c.postMessage(d); c.close(); }, data);

test('待办：先去取的慢结果后到，不盖掉新的', ui, async () => {
  const todo = status => ({ todos: [{ id: 't', text: '买票', at: 1, ...(status ? { status } : {}) }], chats: [] });
  let asked = 0, holdNext = false, go; const gate = new Promise(ok => { go = ok; });
  const { page, f, close } = await open('/raw/catbox/tabs/dev/index.html?id=x&view=todo', async (req, res, p) => {
    if (p === '/api/dev') return J(res, todo());
    if (p === '/api/dev/todos') {
      const n = ++asked;
      if (holdNext) { holdNext = false; await gate; return J(res, todo()); }
      return J(res, todo(n > 1 ? 'done' : ''));
    }
    devStub(p, res);
  }, { framed: true });
  try {
    await f.waitForSelector('.todo-row');
    await came(f, '/api/dev/todos', 1);   // 等首屏 load() 自带的那次待办拉取先完成
    const base = asked;
    holdNext = true;
    await say(page, { topic: 'todos', data: {} });
    await until(() => asked === base + 1, '第一次在路上');
    await say(page, { topic: 'todos', data: {} });
    await f.waitForSelector('.todo-row.done', { state: 'attached' });   // 已完成平时收着
    go(); await came(f, '/api/dev/todos', base + 2);
    assert.ok(await f.$('.todo-row.done'), '旧的没盖回来');
  } finally { go(); await close(); }
});

test('待议输入框正在拼字时来了新数据：等拼完再重画，字不丢', ui, async () => {
  let text = '选哪个？';
  const { page, f, close } = await open('/raw/catbox/tabs/dev/index.html?id=x&view=todo', (req, res, p) => {
    const todos = [{ id: 't1', kind: 'triage', text, at: 1, options: [{ key: 'A', label: 'x' }, { key: 'B', label: 'y' }] }];
    if (p === '/api/dev') return J(res, { todos, chats: [] });
    if (p === '/api/dev/todos') return J(res, { todos });
    devStub(p, res);
  }, { framed: true });
  try {
    await f.waitForSelector('.triage-input');
    await came(f, '/api/dev/todos', 1);   // 等首屏 load() 自带的那次先完成
    await f.click('.triage-input');
    const cdp = await page.context().newCDPSession(page);
    await f.evaluate(() => { window.first = document.querySelector('.triage-input'); });
    await cdp.send('Input.imeSetComposition', { text: 'xuan', selectionStart: 4, selectionEnd: 4 });
    text = '改问这个？';
    await say(page, { topic: 'todos', data: {} });
    await came(f, '/api/dev/todos', 2);
    assert.ok(await f.evaluate(() => window.first.isConnected), '拼字时输入框没换');
    await cdp.send('Input.insertText', { text: '选' });
    await f.waitForFunction(() => !window.first.isConnected && /改问这个/.test(document.body.textContent));
    assert.equal(await f.inputValue('.triage-input'), '选');
    assert.ok(await f.evaluate(() => document.activeElement === document.querySelector('.triage-input')));
  } finally { await close(); }
});

test('后台任务的实时日志：往上翻着看的重画后停在原处，在底部的接着跟到底', ui, async () => {
  let n = 0;
  const { page, close } = await open('/raw/catbox/tabs/dev/waiting.html?id=x', (req, res, p) => { if (p === '/api/chat/waiting/detail') { n++; J(res, { items: [{ kind: 'job', task: 'npm run x', logTail: Array.from({ length: 200 + n }, (_, i) => `line ${i}`).join('\n'), elapsedMs: 5000 }] }); } });
  try {
    const drawn = async k => { await page.waitForFunction(x => document.querySelector('.w-log')?.textContent.includes(`line ${x}`), 199 + k); await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))); };
    const gap = () => page.$eval('.w-log', p => p.scrollHeight - p.clientHeight - p.scrollTop);
    await drawn(1); assert.ok(await gap() < 4, '头一次在底部');
    await page.click('.w-top .w-btn'); await drawn(2); assert.ok(await gap() < 4, '接着跟到底');
    await page.evaluate(() => { document.querySelector('.w-log').scrollTop = 30; });
    await page.click('.w-top .w-btn'); await drawn(3);
    assert.equal(await page.$eval('.w-log', p => p.scrollTop), 30);
  } finally { await close(); }
});

test('Token 柱子图：翻到前面点一根，重画后还停在那里', ui, async () => {
  const day = i => { const d = new Date(Date.UTC(2026, 0, 200) - i * 864e5).toISOString().slice(0, 10); return { day: d, week: d, month: d.slice(0, 7), total: 1000 + i, net: 10, input: 5, output: 5, turns: 1, byAgent: { claude: { total: 1000 + i } }, byTalk: {} }; };
  const { page, close } = await open('/raw/catbox/tabs/tokens/index.html', (req, res, p) => { if (p === '/api/tokens') J(res, { daily: Array.from({ length: 90 }, (_, i) => day(i)), weekly: [], monthly: [], grandTotal: { total: 9, turns: 1 } }); if (p === '/api/tree') J(res, { nodes: [] }); }, { viewport: { width: 390, height: 800 } });
  try {
    await page.waitForFunction(() => document.querySelector('.chart')?.scrollLeft > 0);
    await page.evaluate(() => { const c = document.querySelector('.chart'); c.scrollLeft = 40; c.dataset.old = '1'; });
    await page.locator('.chart .col').nth(3).click();
    await page.waitForFunction(() => !document.querySelector('.chart').dataset.old);
    await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
    assert.equal(await page.$eval('.chart', c => c.scrollLeft), 40);
  } finally { await close(); }
});

test('复制按钮：连点两下也会变回来；写稿页复制的是框里现在的字，并说一声', ui, async () => {
  const clip = () => { Object.defineProperty(navigator, 'clipboard', { value: { writeText: async t => { window.copied = t; } } }); };
  const file = await open('/raw/catbox/tabs/file/index.html?path=/a/b.txt', (req, res, p) => { if (p === '/api/file/read') J(res, { exists: true, kind: 'text', text: 'x', path: '/a/b.txt', ext: '.txt' }); }, { init: clip });
  try {
    await file.page.waitForSelector('.codeview');
    const was = await file.page.textContent('#copy');
    await file.page.click('#copy'); await file.page.waitForFunction(w => document.getElementById('copy').textContent !== w, was);
    await file.page.click('#copy');
    await file.page.waitForFunction(w => document.getElementById('copy').textContent === w, was);
  } finally { await file.close(); }
  const write = await open('/raw/catbox/tabs/write/index.html?id=x', (req, res, p) => { if (p === '/api/sync') J(res, { conflicts: [] }); }, { init: `(${clip})(); (${() => { const d = { key: 'doc:u|a', uid: 'u', id: 'x', path: 'a', name: '稿', text: '旧稿', base: { text: '原稿' }, state: 'lost', at: 1 }; window.catboxOutbox = { ready: Promise.resolve(), docs: () => [{ ...d }], uidOf: () => 'u', edit: async (_, t) => { d.text = t; } }; }})()` });
  try {
    await write.page.fill('textarea', '旧稿，又补了一段');
    await write.page.click('.bar .btn:has-text("复制全文")');
    await write.page.waitForSelector('.bar .btn:has-text("已复制")');
    assert.equal(await write.page.evaluate(() => window.copied), '旧稿，又补了一段');
  } finally { await write.close(); }
});

test('设置 › 连接：交给对话的按钮先写正在交给对话，交到了写已交给对话、连接有变化才变回来；登录窗开着时登录钮不自己亮回来', ui, async () => {
  let go; const gate = new Promise(ok => { go = ok; });
  const web = id => ({ id, kind: 'web', name: id, connected: false, users: [] });
  const { page, f, close } = await open('/raw/catbox/tabs/settings/index.html?lang=zh#conn', async (req, res, p) => {
    if (p === '/api/dev/integrations') return J(res, { backup: { kind: 'folder' }, git: {} });
    if (p === '/api/dev/integrations/change') { await gate; return J(res, { ok: true }); }
    if (p === '/api/connections') return J(res, { list: [web('甲站'), web('乙站')] });
    if (p === '/api/connections/login') { let b = ''; for await (const c of req) b += c; return J(res, JSON.parse(b).id === '甲站' ? { handed: true } : { opened: true }); }
    if (p === '/api/devices/web') return J(res, { enabled: true, urls: ['https://box.example/'], password: 'abc' });
  }, { framed: true, init: () => { Object.defineProperty(navigator, 'clipboard', { value: { writeText: async () => {} } }); } });
  try {
    const row = t => f.locator('.int-row', { hasText: t });
    const btn = (t, now) => row(t).locator('.int-btn').first().evaluate((b, w) => (w ? [b.disabled, b.textContent] : b.textContent), now ?? true);
    await row('代码仓库').waitFor(); await row('乙站').waitFor();
    // 复制连点两下也变回来
    const copy = f.locator('#web-acts .int-btn', { hasText: '复制链接和密码' });
    await copy.waitFor();
    const el = await copy.elementHandle();
    await el.click(); await f.waitForFunction(b => b.textContent === '已复制', el); await el.click();
    await f.waitForFunction(b => b.textContent === '复制链接和密码', el);
    // 几秒的定时器一律当场放掉：变回来只能靠真的事
    await f.evaluate(() => { const real = window.setTimeout; window.setTimeout = (fn, ms, ...a) => (ms >= 1500 ? (queueMicrotask(fn), 0) : real(fn, ms, ...a)); });
    await row('代码仓库').locator('.int-btn').click();
    assert.deepEqual(await btn('代码仓库'), [true, '正在交给对话…']);
    go();
    await row('代码仓库').locator('.int-btn', { hasText: '已交给对话' }).waitFor();
    await row('甲站').locator('.int-btn').click();
    await row('甲站').locator('.int-btn', { hasText: '已交给对话' }).waitFor();
    await row('乙站').locator('.int-btn').click();
    await came(f, '/api/connections/login', 2);
    assert.deepEqual([await btn('代码仓库'), await btn('甲站'), await btn('乙站')], [[true, '已交给对话'], [true, '已交给对话'], [true, '登录']]);
    await say(page, { topic: 'connections', data: {} });
    await row('代码仓库').locator('.int-btn', { hasText: '更改' }).waitFor();
    await until(async () => JSON.stringify([await btn('甲站'), await btn('乙站')]) === JSON.stringify([[false, '登录'], [false, '登录']]), '都变回来');
  } finally { go(); await close(); }
});
