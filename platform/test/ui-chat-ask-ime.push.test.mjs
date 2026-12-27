// 提问卡片与快捷回复的「其他」框：输入法组合态按回车不提交，平常回车才提交；批计划正文按 Markdown 排版，它与 .ask.closed 题干标 translate="no"
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chatPageServer, openBrowser } from './_browser.mjs';

const browser = await openBrowser();
test.after(() => browser?.close());
const SKIP = browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）';

test('提问卡片「其他」框：compositionstart 与 keyCode 229 回车均不误提交，结束后回车提交', { skip: SKIP }, async () => {
  const answers = [];
  const ask = { k: 'ask', kind: 'question', id: 'q1', at: Date.now(), questions: [{ q: '去哪？', options: [{ label: '海边' }, { label: '山里' }] }] };
  const srv = await chatPageServer(async (req, res, p) => {
    const json = b => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(b)); };
    if (p === '/api/chat/list') return json({ chats: [{ id: 'x', name: 'x' }] });
    if (p === '/term/api/open') return json({ kind: 'chat' });
    if (p === '/term/api/agent/answer') { let b = ''; for await (const c of req) b += c; answers.push(JSON.parse(b).reply); return json({}); }
    if (p === '/term/api/agent/stream') { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write(`data: ${JSON.stringify({ op: 'reset', items: [ask], phase: 'ask', now: Date.now() })}\n\n`); return; }
  });
  const page = await browser.newPage();
  try {
    await page.goto(`${srv.base}/term/chat?id=x`);
    await page.waitForSelector('.qask input');
    await page.fill('.qask input', 'gu');
    await page.evaluate(() => {
      const inp = document.querySelector('.qask input');
      inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 229, isComposing: false, bubbles: true, cancelable: true }));
      inp.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
      inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, isComposing: false, bubbles: true, cancelable: true }));
      inp.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
    });
    // 组合态的回车要是提交了，会先于下面这次真回车发出去：等到真回车那次的回答，看前面没有别的
    await page.fill('.qask input', '古镇');
    await page.press('.qask input', 'Enter');
    for (let i = 0; i < 100 && !answers.length; i++) await page.waitForTimeout(50);
    assert.deepEqual(answers, [{ answers: [['古镇']] }], '组合态与确认选字的回车不提交，真回车提交一次');
  } finally { await page.close(); srv.close(); }
});

test('快捷回复「其他」框：compositionstart 后回车不误提交，blur 或 compositionend 后回车正常提交', { skip: SKIP }, async () => {
  const sent = [];
  const replyItem = { k: 'ai', at: Date.now(), text: '要坐火车还是开车？' };
  const srv = await chatPageServer(async (req, res, p) => {
    const json = b => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(b)); };
    if (p === '/api/chat/list') return json({ chats: [{ id: 'x', name: 'x' }] });
    if (p === '/term/api/open') return json({ kind: 'chat' });
    if (p === '/term/api/agent/send') { let b = ''; for await (const c of req) b += c; sent.push(JSON.parse(b).text); return json({}); }
    if (p === '/term/api/agent/stream') { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write(`data: ${JSON.stringify({ op: 'reset', items: [replyItem], phase: 'idle', now: Date.now() })}\n\n`); return; }
  });
  const page = await browser.newPage();
  try {
    await page.goto(`${srv.base}/term/chat?id=x`);
    await page.waitForSelector('.qreplies input.qown');
    await page.fill('.qreplies input.qown', 'fang');
    await page.evaluate(() => {
      const inp = document.querySelector('.qreplies input.qown');
      inp.focus();
      inp.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    });
    await page.press('.qreplies input.qown', 'Enter');
    assert.equal(sent.length, 0, 'compositionstart 期间回车不提交');
    // 失焦后组合态清零，再聚焦回车能提交
    await page.evaluate(() => {
      const inp = document.querySelector('.qreplies input.qown');
      inp.dispatchEvent(new Event('blur'));
      inp.focus();
    });
    await page.fill('.qreplies input.qown', '方案丙');
    await page.press('.qreplies input.qown', 'Enter');
    for (let i = 0; i < 100 && !sent.length; i++) await page.waitForTimeout(50);
    assert.deepEqual(sent, ['方案丙']);
  } finally { await page.close(); srv.close(); }
});

test('批计划正文按 Markdown 排版，它与 .ask.closed 题干具备 translate="no"，英文下后半段翻为 answered', { skip: SKIP }, async () => {
  const items = [
    { k: 'ask', kind: 'plan', id: 'p1', at: Date.now() - 2000, title: '批计划', text: '1. 重构核心模块\n2. 补测试', options: [{ id: 'ok', label: '批准' }] },
    { k: 'ask', kind: 'question', id: 'q2', done: true, at: Date.now() - 1000, questions: [{ q: '先修哪个页面？' }] },
  ];
  const srv = await chatPageServer(async (req, res, p) => {
    const json = b => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(b)); };
    if (p === '/api/chat/list') return json({ chats: [{ id: 'x', name: 'x' }] });
    if (p === '/term/api/open') return json({ kind: 'chat' });
    if (p === '/term/api/agent/stream') { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write(`data: ${JSON.stringify({ op: 'reset', items, phase: 'ask', now: Date.now() })}\n\n`); return; }
  });
  const page = await browser.newPage();
  try {
    await page.goto(`${srv.base}/term/chat?id=x&lang=en`);
    await page.waitForSelector('.row.ask .asktext ol li');
    await page.waitForSelector('.row.ask.closed');
    await page.waitForFunction(() => document.querySelector('.row.ask.closed')?.textContent?.includes('answered'));
    const info = await page.evaluate(() => {
      const pre = document.querySelector('.row.ask .asktext');
      const closed = document.querySelector('.row.ask.closed');
      const spans = [...closed.querySelectorAll('span')];
      return {
        preTranslate: pre.translate,
        preAttr: pre.getAttribute('translate'),
        qTranslate: spans[0]?.translate,
        qAttr: spans[0]?.getAttribute('translate'),
        qText: spans[0]?.textContent,
        statusText: spans[1]?.textContent,
      };
    });
    assert.equal(info.preTranslate, false);
    assert.equal(info.preAttr, 'no');
    assert.equal(info.qTranslate, false);
    assert.equal(info.qAttr, 'no');
    assert.equal(info.qText, '先修哪个页面？');
    assert.equal(info.statusText, 'answered');
  } finally { await page.close(); srv.close(); }
});
