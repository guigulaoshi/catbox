// 对话页往上滑到顶接着取更早的：档案按 before 往前一页页取（跨月份），清空之前的不给；页面把取到的画在最上面，停在原来看的那条上
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createArchive } from '../lib/agent/archive.mjs';
import { createCatbox } from '../server.mjs';
import { chatPageServer, openBrowser } from './_browser.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const browser = await openBrowser();
test.after(() => browser?.close());
// 跨两个月：11 月底开始，每条隔 10 分钟
const T0 = new Date(2026, 10, 30, 20, 0).getTime();
const said = (n, from = 0) => Array.from({ length: n }, (_, i) => ({ k: (from + i) % 2 ? 'ai' : 'me', text: `第 ${from + i} 句`, at: T0 + (from + i) * 10 * 60e3 }));

test('档案往前取：before 之前的最近几条，跨月份接得上', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-older-a-'));
  try {
    const a = createArchive({ dir: top });
    await a.append('x', said(120), { agent: 'claude', native: 'n1' });
    const page1 = await a.recent('x', { before: said(1, 100)[0].at, limit: 30 });
    assert.deepEqual([page1[0].text, page1.at(-1).text], ['第 70 句', '第 99 句']);
    const page2 = await a.recent('x', { before: page1[0].at, limit: 50 });
    assert.deepEqual([page2[0].text, page2.at(-1).text], ['第 20 句', '第 69 句'], '11 月和 12 月的接起来');
    const page3 = await a.recent('x', { before: page2[0].at, limit: 50 });
    assert.equal(page3.length, 20);
  } finally { await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
});

test('/api/chat/older：从对话目录的档案取 before 之前的一页，说还有没有更早的；清空之前的不给', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-older-b-'));
  const home = path.join(top, 'home'), dir = path.join(top, 'life');
  try {
    await mkdir(path.join(dir, '.catbox'), { recursive: true });
    await writeFile(path.join(dir, '.catbox', 'chat.json'), JSON.stringify({ id: 'life', name: '生活' }));
    await mkdir(home, { recursive: true });
    await writeFile(path.join(home, 'roots.json'), JSON.stringify([{ id: 'life', dir }]));
    await createArchive({ dir: path.join(top, 'unused') }).append('life', [...said(120), { k: 'ask', id: 'q', kind: 'question', at: T0 + 5 * 60e3 + 1, questions: [] }], { agent: 'claude', native: 'n1', home: dir });
    const box = createCatbox({ home, selfDir: plat, catboxDir: path.join(top, 'nest'), agentOptions: { models: async () => ({}) } });
    await new Promise(r => box.server.listen(0, '127.0.0.1', r));
    const get = q => fetch(`http://127.0.0.1:${box.server.address().port}/api/chat/older?${q}`).then(r => r.json());
    try {
      let j = await get(`id=life&before=${said(1, 70)[0].at}&limit=50`);
      assert.equal(j.items.length, 50); assert.equal(j.more, true); assert.equal(j.items.at(-1).text, '第 69 句');
      j = await get(`id=life&before=${j.items[0].at}&limit=50`);
      assert.equal(j.more, false); assert.equal(j.items[0].text, '第 0 句');
      assert.equal(j.items.find(x => x.k === 'ask')?.done, true, '以前没答的提问显示成答过了');
      await writeFile(path.join(home, 'chats.json'), JSON.stringify({ life: { clearedAt: said(1, 50)[0].at } }));
      j = await get(`id=life&before=${said(1, 70)[0].at}&limit=50`);
      assert.deepEqual([j.items.length, j.more], [19, false], '清空之前的不给');
      assert.deepEqual(await get('id=nope&before=1'), { items: [], more: false });
    } finally { box.server.closeAllConnections?.(); box.server.close(); }
  } finally { await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
});

test('对话页只画最近一段：一打开只画最后 20 条，滑到顶先补手上的、画完了再取更早的，停在原来那条，取完不再取；条目整个换了就扔掉', { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const recent = said(50, 70), asked = [];
  let sse = null;
  const srv = await chatPageServer(async (req, res, p, url) => {
    if (p === '/api/chat/list') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ chats: [{ id: 'k', name: 'k' }] })); }
    if (p === '/term/api/open') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{"kind":"chat"}'); }
    if (p === '/term/api/agent/stream') { sse = res; res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write(`data: ${JSON.stringify({ op: 'reset', items: recent, phase: 'idle', now: Date.now() })}\n\n`); return; }
    if (p === '/api/chat/older') {
      const u = new URL(req.url, 'http://x'), before = Number(u.searchParams.get('before'));
      asked.push(before);
      const all = said(70).filter(x => x.at < before), items = all.slice(-50);
      res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ items, more: all.length > 50 }));
    }
  });
  const page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
  const texts = () => page.$$eval('#log .row', l => l.map(e => e.textContent));
  // 画完一轮：等页面再过两帧（同一帧里排着的绘制都落了地），不靠睡一会
  const frames = () => page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  // 滑到顶并等页面的滚动处理跑完（我们的监听排在页面自己的后面），回报这时有没有在取更早的
  const toTop = () => page.$eval('#log', log => new Promise(r => {
    const go = () => { log.addEventListener('scroll', () => r(!!log.querySelector('.olderspin')), { once: true }); log.scrollTop = 0; };
    if (log.scrollTop > 0) go(); else { log.addEventListener('scroll', go, { once: true }); log.scrollTop = 5; }
  }));
  try {
    await page.goto(`${srv.base}/term/chat?id=k`);
    await page.waitForFunction(() => document.querySelectorAll('#log .row').length >= 20);
    await frames();
    let t0 = await texts();
    assert.equal(t0.length, 20, '一打开只画最后 20 条（手上有 50 条）');
    assert.ok(/第 100 句/.test(t0[0]) && /第 119 句/.test(t0.at(-1)));
    // 还没画出来的那几条有更新：不多画一行、不打乱
    sse.write(`data: ${JSON.stringify({ op: 'put', i: 3, item: { k: 'me', text: '第 73 句（改过）', at: recent[3].at } })}\n\n`);
    // 紧跟着改最后一条（画出来的）当记号：推送按顺序处理，记号画出来了，前面那条一定处理过了
    sse.write(`data: ${JSON.stringify({ op: 'put', i: 49, item: { ...recent[49], text: `${recent[49].text}（记号）` } })}\n\n`);
    await page.waitForFunction(() => /（记号）/.test([...document.querySelectorAll('#log .row')].at(-1)?.textContent));
    const t1 = await texts();
    assert.deepEqual(t1.slice(0, -1), t0.slice(0, -1), '上面没画的条目更新了不影响画出来的');
    assert.equal(t1.length, t0.length, '不多画一行');
    t0 = t1;
    // 滑到顶：先补手上的 30 条，不去取档案
    const a0 = await page.$eval('#log', log => { const r = [...log.querySelectorAll('.row')].find(e => /第 100 句/.test(e.textContent)); log.scrollTop = 0; return r.getBoundingClientRect().top; });
    await page.waitForFunction(() => document.querySelectorAll('#log .row').length === 50);
    const m0 = await page.$eval('#log', () => [...document.querySelectorAll('#log .row')].find(e => /第 100 句/.test(e.textContent)).getBoundingClientRect().top);
    assert.ok(Math.abs(m0 - a0) < 4, `补手上的也停在原来那条上（${a0} → ${m0}）`);
    assert.ok((await texts()).some(x => /第 73 句（改过）/.test(x)), '补出来的是更新过的');
    assert.equal(asked.length, 0, '手上的还没画完不取档案');
    const anchor = await page.$eval('#log', log => { const r = [...log.querySelectorAll('.row')].find(e => /第 70 句/.test(e.textContent)); log.scrollTop = 0; return r.getBoundingClientRect().top; });
    await page.waitForFunction(() => [...document.querySelectorAll('#log .row')].some(e => /第 20 句/.test(e.textContent)));
    const moved = await page.$eval('#log', () => [...document.querySelectorAll('#log .row')].find(e => /第 70 句/.test(e.textContent)).getBoundingClientRect().top);
    assert.ok(Math.abs(moved - anchor) < 4, `停在原来那条上（${anchor} → ${moved}）`);
    await page.$eval('#log', log => { log.scrollTop = 0; });
    await page.waitForFunction(() => [...document.querySelectorAll('#log .row')].some(e => /第 0 句/.test(e.textContent)));
    const t = await texts();
    assert.ok(/第 0 句/.test(t[0]) && /第 119 句/.test(t.at(-1)), '最早的在最上面、最新的在最下面');
    assert.equal(t.length, 120);
    assert.equal(await toTop(), false, '到头了不再取（滑到顶没转起来）');
    assert.equal(asked.length, 2, '到头了不再取');

    // 新来一条：画在最下面，序号不乱
    sse.write(`data: ${JSON.stringify({ op: 'put', i: 50, item: { k: 'me', text: '新的一句', at: Date.now() } })}\n\n`);
    await page.waitForFunction(() => /新的一句/.test([...document.querySelectorAll('#log .row')].at(-1)?.textContent));
    assert.equal((await texts()).length, 121);
    // 清空：条目整个换了，取过的更早的也扔掉
    sse.write(`data: ${JSON.stringify({ op: 'reset', items: [{ k: 'me', text: '重新开始', at: Date.now() }], phase: 'idle', now: Date.now() })}\n\n`);
    await page.waitForFunction(() => document.querySelectorAll('#log .row').length === 1);
  } finally { await page.close(); srv.close(); }
});
