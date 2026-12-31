// 左栏搜聊过的话：各段对话的记录里找得到、无痕和清空之前的不列；点了打开那段对话、翻到那一句
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createArchive } from '../lib/agent/archive.mjs';
import { chatPageServer, openBrowser } from './_browser.mjs';
import { shellBox } from './_shell.mjs';

const browser = await openBrowser();
const ui = { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' };
test.after(() => browser?.close());

test('档案里搜：同一句只算最后一版，新的在前，大小写和全角都认，前后各带一截；清空之前的不给', async t => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-find-')); t.after(() => rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
  const a = createArchive({ dir: path.join(top, 'x') }), old = new Date(2025, 2, 3, 9).getTime(), now = new Date(2026, 2, 3, 9).getTime();
  await a.append('c', [{ k: 'me', text: '帐篷放在车库', at: old }, { k: 'tools', list: ['跑命令 帐篷'], at: old + 1 }], { home: top });
  await a.append('c', [{ k: 'ai', text: '帐篷草稿', at: now }], { home: top });
  await a.append('c', [{ k: 'ai', text: `${'前'.repeat(30)}买了 Tent 和帐篷，带"引号"的`, at: now }], { home: top });
  const got = await a.search('c', '帐篷', { home: top });
  assert.deepEqual(got.map(x => [x.k, x.at]), [['ai', now], ['me', old]]);
  assert.equal(got[0].hit, '帐篷'); assert.match(got[0].pre, /^…前+买了 Tent 和$/); assert.equal(got[0].post, '，带"引号"的');
  assert.equal((await a.search('c', 'ｔｅｎｔ', { home: top })).length, 1, '全角、大小写');
  assert.equal((await a.search('c', '带"引', { home: top })).length, 1, '带引号的');
  await a.append('c', [{ k: 'me', text: '第一行 tail\n下一行  隔两格\t完', at: now + 9 }], { home: top });
  for (const q of ['tail 下一行', '下一行 隔两格', '下一行   隔两格 完']) assert.equal((await a.search('c', q, { home: top })).length, 1, `跨行、连着的空格：${q}`);
  assert.deepEqual((await a.search('c', '帐篷', { home: top, since: old + 5 })).map(x => x.at), [now]);
  assert.equal((await a.search('c', '帐篷', { home: top, limit: 1 })).length, 1);
});

test('左栏：对上名字的和聊过的话都列；点了打开那段对话、把那一句告诉对话页；无痕的不列；清掉词就没了', ui, async () => {
  const s = await shellBox([{ id: 'a', name: '露营' }, { id: 'b', name: '买菜' }, { id: 'p', name: '私下' }]), at = Date.now() - 864e5;
  const arch = createArchive({ dir: path.join(s.top, 'x') });
  await arch.append('b', [{ k: 'me', text: '顺便看看露营用的炉子', at }], { home: path.join(s.top, 'b') });
  await arch.append('p', [{ k: 'me', text: '露营的事别说', at }], { home: path.join(s.top, 'p') });
  await mkdir(path.join(s.top, 'p', '.catbox'), { recursive: true }); await writeFile(path.join(s.top, 'p', '.catbox', 'chat.json'), JSON.stringify({ id: 'p', name: '私下', hidden: true }));
  try {
    for (const [width, lang] of [[1280, 'zh'], [390, 'en']]) {
      const page = await browser.newPage({ viewport: { width, height: 800 } });
      // 对话页的框里：收到要跳的那一句就记到外壳上
      await page.addInitScript(() => { if (window !== window.top) addEventListener('message', e => { if (e.data?.catbox === 'jump') window.top.__jump = e.data.at; }); });
      await page.goto(`${s.base}/?lang=${lang}`); await page.waitForSelector('.node[data-id="a"]', { state: 'attached' });
      await page.evaluate(() => { document.querySelector('#treeq').focus(); }); await page.fill('#treeq', '露营');
      await page.waitForSelector('.talkhit', { state: 'attached' });
      assert.deepEqual(await page.$$eval('.talkhit', x => x.map(b => [b.querySelector('b').textContent, b.querySelector('mark').textContent])), [['买菜', '露营']]);
      assert.ok(await page.$('.node[data-id="a"]'), '名字对上的也在');
      assert.equal(await page.textContent('.talkhits h3'), lang === 'zh' ? '聊过的话' : 'Messages');
      assert.ok(await page.$eval('#tree', e => e.scrollWidth <= e.clientWidth + 1), '不横着撑破');
      if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}-${lang}.png` });
      await page.evaluate(() => { document.querySelector('.talkhit').click(); });
      await page.waitForFunction(() => localStorage.getItem('catbox.pick') === '"b"');
      await page.waitForFunction(x => window.__jump === x, at);   // 框点了才载：载好以后也收得到
      await page.fill('#treeq', ''); assert.equal(await page.$('.talkhit'), null);
      await page.close();
    }
  } finally { await s.close(); }
});

test('对话页：要跳的那一句在手上、在更早的里、比手上的还早几页，都翻得到、亮一下；找不到不乱动', ui, async () => {
  const base = Date.now() - 1e8, say = i => ({ k: i % 2 ? 'ai' : 'me', text: `第 ${i} 句`, at: base + i * 1000 }), asked = []; let full = null;
  const srv = await chatPageServer(async (req, res, p) => {
    if (p === '/term/api/open') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{"kind":"chat"}'); }
    if (p === '/term/api/agent/stream') { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); full = () => res.write(`data: ${JSON.stringify({ op: 'reset', items: Array.from({ length: 100 }, (_, i) => say(900 + i)), phase: 'idle', now: Date.now() })}\n\n`); res.write(`data: ${JSON.stringify({ op: 'reset', items: [], phase: 'idle', warming: true, now: Date.now() })}\n\n`); return; }
    if (p === '/api/chat/older') { const u = new URL(req.url, 'http://x').searchParams, end = Math.round((Number(u.get('before')) - base) / 1000), n = Number(u.get('limit')), from = Math.max(0, end - n); asked.push(n); res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ items: Array.from({ length: end - from }, (_, i) => say(from + i)), more: from > 0 })); }
  });
  const page = await browser.newPage({ viewport: { width: 390, height: 700 } });
  try {
    await page.goto(`${srv.base}/term/chat?id=x`);
    // 刚打开先来一份空的：等记录到了再跳，不当没有
    await page.waitForFunction(() => joined > 0);
    await page.evaluate(([at, k]) => postMessage({ catbox: 'jump', at, k }, '*'), [base + 920 * 1000, 'me']);
    await page.waitForFunction(() => jumpAt);
    full();
    await page.waitForFunction(() => document.querySelector('.row.found')?.textContent.includes('第 920 句'));
    for (const i of [990, 905, 850, 301]) {
      await page.evaluate(([at, k]) => postMessage({ catbox: 'jump', at, k }, '*'), [base + i * 1000, i % 2 ? 'ai' : 'me']);
      await page.waitForFunction(t => document.querySelector('.row.found')?.textContent.includes(t), `第 ${i} 句`);
      assert.ok(await page.evaluate(() => { const r = document.querySelector('.row.found').getBoundingClientRect(), l = document.getElementById('log').getBoundingClientRect(); return r.top >= l.top && r.bottom <= l.bottom; }), `第 ${i} 句在屏幕里`);
    }
    await page.evaluate(() => postMessage({ catbox: 'jump', at: 5, k: 'me' }, '*'));
    await page.waitForFunction(() => jumpAt === null);
    assert.ok(asked.length < 12);
  } finally { await page.close(); srv.close(); }
});

test('对话页：手上是以前存的旧记录，要跳的那句更新：等最新的到了再跳，不当找不到；整页重画了照样亮着', ui, async () => {
  const base = Date.now() - 1e8, say = i => ({ k: i % 2 ? 'ai' : 'me', text: `第 ${i} 句`, at: base + i * 1000 }), some = (a, b) => Array.from({ length: b - a }, (_, i) => say(a + i));
  let go = null, first = true;
  const srv = await chatPageServer(async (req, res, p) => {
    if (p === '/term/api/open') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{"kind":"chat"}'); }
    if (p === '/term/api/agent/stream') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const put = items => res.write(`data: ${JSON.stringify({ op: 'reset', items, phase: 'idle', now: Date.now() })}\n\n`);
      if (first) { first = false; return put(some(0, 60)); }
      go = () => put(some(0, 120)); return;
    }
    if (p === '/api/chat/older') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{"items":[]}'); }
  });
  const page = await browser.newPage({ viewport: { width: 390, height: 700 } });
  try {
    await page.goto(`${srv.base}/term/chat?id=x`);
    await page.waitForFunction(() => items.length === 60);
    await page.evaluate(at => postMessage({ catbox: 'jump', at, k: 'me' }, '*'), base + 90 * 1000);
    for (const end = Date.now() + 10000; !go;) { assert.ok(Date.now() < end, '没去要最新的'); await new Promise(r => setTimeout(r, 20)); }
    assert.ok(await page.evaluate(() => !!jumpAt), '还等着');
    go();
    await page.waitForFunction(() => document.querySelector('.row.found')?.textContent.includes('第 90 句'));
    assert.equal(await page.evaluate(() => jumpAt), null);
  } finally { await page.close(); srv.close(); }
});
