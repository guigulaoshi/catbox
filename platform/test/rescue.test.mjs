// 猫窝自己坏了的时候：报错说真话（主服务没答上来不说成「对话不在了」），给一段能发给命令行 Agent 的求助话
import assert from 'node:assert/strict';
import { test } from 'node:test';
import http from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createChat } from '../chat-server.mjs';
import { rescueText } from '../lib/rescue.mjs';
import { chatPageServer, openBrowser } from './_browser.mjs';
import { until } from './_until.mjs';

const browser = await openBrowser();
test.after(() => browser?.close());

test('对话服务问主服务：真没有才回 404；主服务报错、没起来回 503 带原因', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'catbox-rescue-')); let answer = [404, { error: '没有这个对话' }];
  const main = http.createServer((q, r) => { r.writeHead(answer[0], { 'Content-Type': 'application/json' }); r.end(JSON.stringify(answer[1])); });
  await new Promise(r => main.listen(0, '127.0.0.1', r));
  const chat = await createChat({ mainPort: main.address().port, port: 0, runtimeDir: dir });
  const open = async () => { const r = await fetch(`http://127.0.0.1:${chat.port}/api/open?id=a`, { method: 'POST', headers: { Authorization: `Bearer ${JSON.parse(await readFile(path.join(dir, 'term.json'), 'utf8')).token}`, 'Content-Type': 'application/json' }, body: '{"page":"chat"}' }); return [r.status, await r.json()]; };
  try {
    assert.deepEqual(await open(), [404, { error: '清单里没有这一条' }]);
    answer = [500, { error: '打开对话时出错：EACCES' }]; assert.deepEqual(await open(), [503, { main: true, error: '打开对话时出错：EACCES' }]);
    answer = [503, { noAgent: true, win: true, error: '没有可用的 Agent' }]; assert.deepEqual(await open(), [503, { main: true, error: '没有可用的 Agent', noAgent: true, win: true }]);
    main.closeAllConnections(); await new Promise(r => main.close(r)); assert.deepEqual(await open(), [503, { main: true, error: '主服务没连上' }]);
  } finally { main.close(); await chat.close?.(); await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});

test('求助的话：写着哪里坏了、程序和日志在哪、照哪份查、什么不许动；报错太长只留最后一段', () => {
  const zh = rescueText({ problem: '更新没做完', detail: `${'旧'.repeat(3000)}最后一句`, root: '/x/CatBox', home: '/x/CatBox/runtime', version: 'v1' });
  for (const s of ['更新没做完', '/x/CatBox（v1）', path.join('/x/CatBox/runtime', 'logs'), '「出了问题」', '别删', '最后一句']) assert.ok(zh.includes(s), s); assert.ok(zh.length < 2200);
  const en = rescueText({ problem: 'x', root: '/x' }, 'en'); assert.doesNotMatch(en, /[一-鿿]/); assert.match(en, /Do not delete/);
});

test('安装说明里真有那一节，中英文都有', async t => {
  const text = await readFile(new URL('../oss/root/INSTALL.md', import.meta.url), 'utf8').catch(() => readFile(new URL('../../INSTALL.md', import.meta.url), 'utf8').catch(() => ''));
  if (!text) return t.skip('没有 INSTALL.md'); assert.match(text, /^## 出了问题$/m); assert.match(text, /^### If something breaks$/m);
});

test('对话页：主服务一时答不上来自己接着试；一直不行说「对话还在」、给「让 AI 来修」；好了自己回来', { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）', timeout: 60000 }, async () => {
  let opens = 0;
  const server = await chatPageServer((req, res, p) => {
    if (p === '/term/api/open') { opens++; res.writeHead(503, { 'Content-Type': 'application/json' }); res.end('{"main":true,"error":"主服务没连上"}'); return true; }
    if (p === '/api/rescue') { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{"text":"求助的话"}'); return true; }
  });
  const ctx = await browser.newContext({ permissions: ['clipboard-read', 'clipboard-write'] }), page = await ctx.newPage();
  try {
    // 重试的间隔由测试拨：拨一段、看一眼，不真等
    await page.clock.install();
    await page.goto(`${server.base}/term/chat?id=a`);
    await until(async () => { await page.clock.runFor(1000); return page.evaluate(() => !document.getElementById('cover').hidden && document.querySelector('#cover p')?.textContent.includes('对话还在')); }, '试过几次以后说对话还在');
    assert.ok(opens >= 6, '先自己试了几次'); assert.match(await page.textContent('#cover p'), /主服务没连上/); assert.doesNotMatch(await page.textContent('body'), /已经不在了/);
    await page.click('#cover button'); await until(() => page.evaluate(() => /已复制/.test(document.querySelector('#cover button').textContent)), '复制好了'); assert.equal(await page.evaluate(() => navigator.clipboard.readText()), '求助的话');
    const was = opens; await until(async () => { await page.clock.runFor(1000); return opens > was; }, '后面接着试'); assert.match(await page.textContent('#cover button'), /已复制/, '重试不把按钮闪回去');
  } finally { await ctx.close(); await server.close?.(); }
});

test('对话页：电脑上一个 Agent 都没装，教人装、给能直接用的命令，不说成打不开；装好了自己接上', { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）', timeout: 60000 }, async () => {
  let has = false;
  const server = await chatPageServer((req, res, p) => {
    if (p === '/term/api/open') { res.writeHead(has ? 200 : 503, { 'Content-Type': 'application/json' }); res.end(has ? '{"kind":"chat"}' : '{"main":true,"noAgent":true,"win":false,"error":"没有可用的 Agent"}'); return true; }
    if (p === '/term/api/agent/stream') { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write(`data: ${JSON.stringify({ op: 'reset', items: [], phase: 'idle', now: Date.now() })}\n\n`); return true; }
  });
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  try {
    await page.goto(`${server.base}/term/chat?id=a`);
    await page.waitForFunction(() => !document.getElementById('cover').hidden && document.querySelector('#cover p').textContent.includes('电脑上还没有 Agent'));
    assert.match(await page.textContent('#cover .covercmd'), /claude\.ai\/install\.sh/);
    assert.doesNotMatch(await page.textContent('#cover'), /打不开|让 AI 来修/);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), '手机宽不横向溢出');
    has = true;
    await page.click('#cover > button');
    await page.waitForFunction(() => document.getElementById('cover').hidden);
  } finally { await page.close(); server.close(); }
});
