// 定时任务发进对话的内部指令：气泡只写「定时任务：名字」，点开看全文；推送来的、刷新、往上翻出来的都一样
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chatPageServer, openBrowser, phonePage } from './_browser.mjs';

const browser = await openBrowser();
test.after(() => browser?.close());
const skip = browser ? false : '这台机器没装 Playwright';
const said = (name, how, at, more = {}) => ({ k: 'me', at, text: `【定时任务「${name}」1月2日 05:00】${how}\n做完时最后一条回答的第一行写一句话的结论。\n\n示例正文 https://example.com`, ...more });

for (const [where, lang, label] of [['桌面', 'zh', '定时任务：'], ['手机', 'en', 'Scheduled task:']]) {
  test(`定时任务气泡（${where}、${lang}）：收着只有名字，点开看全文；接上的、更早的、刷新后都一样`, { skip }, async () => {
    const items = [{ k: 'ai', at: 900, text: Array.from({ length: 60 }, (_, i) => `第 ${i} 行`).join('\n\n') }, said('示例「甲」任务', '用户手动点了运行，照下面做。', 1000), { k: 'me', at: 1100, text: '说说【定时任务】是什么' }];
    const srv = await chatPageServer(async (req, res, p) => {
      const json = b => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(b)); };
      if (p === '/term/api/open') return json({ kind: 'chat' });
      if (p === '/api/chat/older') return json({ items: [said('更早的', '平台按时发来的，没有人在旁边等着：照下面做完。', 500, { by: 'platform' })], more: false });
      if (p === '/term/api/agent/stream') { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write(`data: ${JSON.stringify({ op: 'reset', items, phase: 'idle', now: Date.now() })}\n\n`); }
    });
    const page = where === '手机' ? await phonePage(browser) : await browser.newPage({ viewport: { width: 900, height: 700 } });
    try {
      for (let round = 0; round < 2; round++) {   // 第二轮是刷新：先画设备上存着的
        await page.goto(`${srv.base}/term/chat?id=x&lang=${lang}`);
        await page.waitForFunction(l => document.querySelector('.sched summary')?.innerText.includes(l), label);
        const s = await page.evaluate(() => ({ n: document.querySelectorAll('.sched').length, name: document.querySelector('.schedname').textContent, body: document.querySelector('.sched').checkVisibility() && document.querySelector('.schedfull').checkVisibility({ contentVisibilityAuto: true }), mine: document.querySelectorAll('.row.me .bubble:not(.sched)').length }));
        assert.deepEqual(s, { n: 1, name: '示例「甲」任务', body: false, mine: 1 });
        await page.click('.sched summary');
        assert.match(await page.locator('.schedfull').innerText(), /^【定时任务「示例「甲」任务」1月2日 05:00】用户手动点了运行[^]*示例正文 https:\/\/example\.com/);
        await page.waitForFunction(() => { const l = document.getElementById('log'); l.scrollTop = 0; l.dispatchEvent(new Event('scroll')); return document.querySelectorAll('.sched').length === 2; });
        assert.equal(await page.locator('.older .schedname').textContent(), '更早的');
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      }
    } finally { await page.close(); srv.close(); }
  });
}

test('在设置里点了、平台替用户发进来的那条：收着只写点的是什么，点开看全文', { skip }, async () => {
  const srv = await chatPageServer(async (req, res, p) => {
    if (p === '/term/api/open') { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ kind: 'chat' })); }
    if (p === '/term/api/agent/stream') { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write(`data: ${JSON.stringify({ op: 'reset', phase: 'idle', now: Date.now(), items: [
      { k: 'me', at: 1, text: '【更改设置】用户点了「设置 › 代码仓库 › 更改」，要换或配代码仓库。给 Agent 的说明' }, { k: 'me', at: 2, text: '【导入登录】用户在「设置 › 连接」点了「示例平台」的登录。给 Agent 的说明' }] })}\n\n`); }
  });
  const page = await browser.newPage({ viewport: { width: 900, height: 700 } });
  try {
    await page.goto(`${srv.base}/term/chat?id=x&lang=zh`);
    await page.waitForFunction(() => document.querySelectorAll('.sched').length === 2);
    assert.deepEqual(await page.$$eval('.sched summary', xs => xs.map(x => x.textContent)), ['更改设置：代码仓库', '导入登录：示例平台']);
    assert.equal(await page.locator('.schedfull').first().isVisible(), false);
  } finally { await page.close(); srv.close(); }
});

// 由平台替用户发进来的每一种，中英文两种开头都收着；自己打的像的不收
const SENT = {
  zh: [['【执行待办（共 2 项）】用户从「待办」页面勾选了以下事项：\n\n1. [t_1] 浇花', '执行待办：2 项'], ['【平台 · 合并文稿】「示例稿」（a.md）离线时改过', '合并文稿：示例稿'], ['⚠️【示例任务出错了】退出码 1\n\n查日志弄清原因', '出错排查：示例任务出错了'], ['（「乙」那段对话打不开，发到这里）\n⚠️【示例任务出错了】退出码 1', '出错排查：示例任务出错了']],
  en: [['[Run to-dos (1)] The user checked these items on the Todo page.\n\n1. [t_1] water', 'Run to-dos: 1 item'], ['[Change settings] The user clicked "Settings › Code repository › Change" and wants', 'Change settings: Code repository'], ['[Import sign-in] The user clicked "Sample" sign-in', 'Import sign-in: Sample'], ['[Scheduled task "drink" 1/2 05:00] The user clicked Run now.', 'Scheduled task: drink'], ['[CatBox · Merge drafts] "draft" (a.md) was edited', 'Merge drafts: draft'], ['⚠️ [Sample failed] exit 1', 'Looking into: Sample failed']],
};
for (const [lang, rows] of Object.entries(SENT)) test(`平台替用户发的每一种都收成一行（${lang}）：给 Agent 的说明点开才看到`, { skip }, async () => {
  const items = [...rows.map(([text], i) => ({ k: 'me', at: i + 1, text })), { k: 'me', at: 99, text: lang === 'zh' ? '执行待办（共 2 项）是什么' : 'Run to-dos (1) means what' }];
  const srv = await chatPageServer(async (req, res, p) => {
    if (p === '/term/api/open') { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ kind: 'chat' })); }
    if (p === '/term/api/agent/stream') { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write(`data: ${JSON.stringify({ op: 'reset', phase: 'idle', now: Date.now(), items })}\n\n`); }
  });
  const page = await browser.newPage({ viewport: { width: 900, height: 700 } });
  try {
    await page.goto(`${srv.base}/term/chat?id=x&lang=${lang}`);
    const want = rows.map(x => x[1]);
    await page.waitForFunction(w => JSON.stringify([...document.querySelectorAll('.sched summary')].map(x => x.textContent)) === JSON.stringify(w), want, { timeout: 8000 }).catch(() => {});
    assert.deepEqual(await page.$$eval('.sched summary', xs => xs.map(x => x.textContent)), want);
    assert.equal(await page.locator('.schedfull').first().isVisible(), false);
    assert.equal(await page.locator('.row.me .bubble:not(.sched)').count(), 1);
  } finally { await page.close(); srv.close(); }
});

test('两位数编号的清单：数字不伸到正文左边去', { skip }, async () => {
  const srv = await chatPageServer(async (req, res, p) => {
    if (p === '/term/api/open') { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ kind: 'chat' })); }
    if (p === '/term/api/agent/stream') { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write(`data: ${JSON.stringify({ op: 'reset', phase: 'idle', now: Date.now(), items: [{ k: 'ai', at: 1, text: Array.from({ length: 12 }, (_, i) => `${i + 1}. 第 ${i + 1} 条`).join('\n') }, { k: 'ai', at: 2, text: '1. 一\n2. 二' }] })}\n\n`); }
  });
  const page = await browser.newPage({ viewport: { width: 900, height: 700 } });
  try {
    await page.goto(`${srv.base}/term/chat?id=x&lang=zh`);
    await page.waitForFunction(() => document.querySelectorAll('.ai ol').length === 2);
    // 「12. 」画出来多宽，留的空就得有多宽
    const got = await page.$$eval('.ai ol', l => l.map(ol => { const c = document.createElement('canvas').getContext('2d'), s = getComputedStyle(ol); c.font = `${s.fontSize} ${s.fontFamily}`; return parseFloat(s.paddingLeft) - c.measureText(`${ol.children.length}. `).width; }));
    assert.ok(got.every(x => x >= 0), JSON.stringify(got));
  } finally { await page.close(); srv.close(); }
});
