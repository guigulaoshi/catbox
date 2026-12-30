// 反馈问题：回复里的 catbox-issue 块画成卡片（没写完整的照代码块显示）；预览页改得动，按钮指向预填好的公开 issue
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { themeCss } from '../core/theme.mjs';
import { chatPageServer, openBrowser, untilIn } from './_browser.mjs';

const browser = await openBrowser();
test.after(() => browser?.close());
const skip = browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）';
const block = (inner, close = '\n```') => `修好了。\n\n\`\`\`catbox-issue\n${inner}${close}`;

test('对话页：卡片、点开带上内容；格式不对照代码块显示', { skip }, async () => {
  const items = [
    { k: 'ai', at: Date.now(), text: block('这几个键都没写') },
    { k: 'ai', at: Date.now(), text: block('title: 只有标题') },
    { k: 'ai', at: Date.now(), text: block('title: 没收尾\nproblem: 还在写', '') },
    { k: 'ai', at: Date.now(), text: block('title: 导出 <b>按钮</b> 没反应\nproblem: 第一行\n第二行\nfixed: 重启后好了\nlog:\nError: boom') },
  ];
  const srv = await chatPageServer(async (req, res, p) => {
    if (p === '/term/api/open') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{"kind":"chat"}'); }
    if (p === '/term/api/agent/stream') { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write(`data: ${JSON.stringify({ op: 'reset', items, phase: 'idle', now: Date.now() })}\n\n`); }
  });
  const page = await browser.newPage({ viewport: { width: 390, height: 800 } });
  try {
    await page.goto(`${srv.base}/term/chat?id=k&lang=zh`);
    await page.waitForSelector('.issuecard');
    assert.equal(await page.locator('.issuecard').count(), 1);
    assert.equal(await page.locator('.ai .codebox').count(), 3);
    assert.equal(await page.locator('.issuetitle').textContent(), '导出 <b>按钮</b> 没反应');
    await page.evaluate(() => { window.open = url => { window.opened = url; }; });
    await page.click('.issuego');
    await untilIn(page, () => window.opened);
    const url = new URL(await page.evaluate(() => window.opened), srv.base);
    assert.equal(url.pathname, '/raw/catbox/tabs/feedback/index.html');
    assert.deepEqual(JSON.parse(decodeURIComponent(url.hash.slice(1))), { title: '导出 <b>按钮</b> 没反应', problem: '第一行\n第二行', fixed: '重启后好了', log: 'Error: boom', chat: 'k' });
  } finally { await page.close(); srv.close(); }
});

test('设置里关了「提示提交问题」：以前的卡片、没写完整的代码块都不露出来，别的代码块照旧', { skip }, async () => {
  const items = [{ k: 'ai', at: Date.now(), text: block('title: 没反应\nproblem: 点了没动静') }, { k: 'ai', at: Date.now(), text: block('这几个键都没写') }, { k: 'ai', at: Date.now(), text: '```\n普通代码\n```' }];
  const srv = await chatPageServer(async (req, res, p) => {
    if (p === '/theme.css') { res.writeHead(200, { 'Content-Type': 'text/css' }); return res.end(themeCss({ lang: 'zh', issueCard: false })); }
    if (p === '/term/api/open') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{"kind":"chat"}'); }
    if (p === '/term/api/agent/stream') { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write(`data: ${JSON.stringify({ op: 'reset', items, phase: 'idle', now: Date.now() })}\n\n`); }
  });
  const page = await browser.newPage({ viewport: { width: 390, height: 800 } });
  try {
    await page.goto(`${srv.base}/term/chat?id=k&lang=zh`);
    await page.getByText('普通代码').waitFor();
    assert.deepEqual([await page.locator('.issuecard').isVisible(), await page.locator('.issueraw').isVisible(), await page.locator('.codebox:visible').count()], [false, false, 1]);
  } finally { await page.close(); srv.close(); }
});

test('预览页：内容可改，没标题点不了，安卓壳里让最外层开', { skip }, async () => {
  let asked;
  const srv = await chatPageServer(async (req, res, p) => {
    if (p !== '/api/feedback/draft') return;
    let raw = ''; for await (const c of req) raw += c;
    asked = JSON.parse(raw);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ title: asked.title || '', body: '## 问题\n草稿' }));
  });
  const page = await browser.newPage();
  try {
    await page.goto(`${srv.base}/raw/catbox/tabs/feedback/index.html?lang=zh#${encodeURIComponent(JSON.stringify({ problem: '打不开', chat: 'k' }))}`);
    await page.waitForSelector('#form:not([hidden])');
    assert.deepEqual(asked, { problem: '打不开', chat: 'k', lang: 'zh' });
    assert.equal(await page.getAttribute('#go', 'href'), null);
    assert.equal(await page.getAttribute('#go', 'target'), '_blank');
    await page.fill('#title', '标题 & 一');
    await page.fill('#body', '改过的内容');
    const url = new URL(await page.getAttribute('#go', 'href'));
    assert.equal(url.origin + url.pathname, 'https://github.com/guigulaoshi/catbox/issues/new');
    assert.deepEqual([url.searchParams.get('title'), url.searchParams.get('body')], ['标题 & 一', '改过的内容']);
    await page.addInitScript(() => { window.CatboxAndroid = {}; });
    await page.reload();
    await page.waitForSelector('#form:not([hidden])');
    assert.equal(await page.getAttribute('#go', 'target'), '_top');
  } finally { await page.close(); srv.close(); }
});
