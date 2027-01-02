// 跨对话协作消息与回复：前端柔和卡片展示来源徽章与核心正文，隐藏协议头与给 Agent 看的固定提示语；中英文与手机桌面均正常
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chatPageServer, openBrowser, phonePage } from './_browser.mjs';

const browser = await openBrowser();
test.after(() => browser?.close());
const skip = browser ? false : '这台机器没装 Playwright';

const reqMsg = (from, id, body, at, hop = 1) => ({
  k: 'me',
  at,
  text: [
    `【跨对话消息 #0cdf 来自「${from}」${id ? `（id: ${id}）` : ''}】${hop ? `（第 ${hop} 跳）` : ''}`,
    '对方通过 CatBox 跨对话接口发来协作请求：请直接按要求处理并给出清晰答复，不要反复追问确认；完成后第一行写一句话结论。',
    '',
    body,
  ].join('\n'),
});

const repMsg = (from, id, body, at) => ({
  k: 'me',
  at,
  text: [
    `【跨对话回复 #0cdf 来自「${from}」（id: ${id}）】`,
    '（这是此前跨对话派发任务的回传结果；除非用户另行要求，无需再反向回复对方）',
    '',
    body,
  ].join('\n'),
});

for (const [where, lang, reqBadge, repBadge, fromWord] of [
  ['桌面', 'zh', '跨对话协作', '跨对话回复', '来自'],
  ['手机', 'en', 'Cross-chat request', 'Cross-chat reply', 'From'],
]) {
  test(`跨对话卡片（${where}、${lang}）：展示来源徽章与正文，隐藏系统提示语`, { skip }, async () => {
    const items = [
      reqMsg('项目总控', 'proj.root', '请核对 21 乘以 2 的结果 https://example.com', 1000, 1),
      repMsg('后端模块', 'proj.backend', '21 乘以 2 等于 42。', 2000),
      { k: 'me', at: 3000, text: '普通用户提到的跨对话消息' },
    ];
    const srv = await chatPageServer(async (req, res, p) => {
      const json = b => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(b)); };
      if (p === '/term/api/open') return json({ kind: 'chat' });
      if (p === '/api/chat/older') return json({ items: [], more: false });
      if (p === '/term/api/agent/stream') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write(`data: ${JSON.stringify({ op: 'reset', items, phase: 'idle', now: Date.now() })}\n\n`);
      }
    });
    const page = where === '手机' ? await phonePage(browser) : await browser.newPage({ viewport: { width: 900, height: 700 } });
    try {
      await page.goto(`${srv.base}/term/chat?id=x&lang=${lang}`);
      await page.waitForFunction(b => document.querySelector('.relay-request .relay-badge')?.textContent === b, reqBadge);
      const info = await page.evaluate(() => {
        const req = document.querySelector('.row.me.relay.relay-request');
        const rep = document.querySelector('.row.me.relay.relay-reply');
        const reqBadgeEl = req?.querySelector('.relay-badge');
        const repBadgeEl = rep?.querySelector('.relay-badge');
        const reqBody = req?.querySelector('.relay-body')?.textContent || '';
        const repBody = rep?.querySelector('.relay-body')?.textContent || '';
        return {
          reqBadge: reqBadgeEl?.textContent,
          repBadge: repBadgeEl?.textContent,
          reqFromWord: req?.querySelector('.relay-src > span')?.textContent,
          repFromWord: rep?.querySelector('.relay-src > span')?.textContent,
          reqName: req?.querySelector('.relay-name')?.textContent,
          repName: rep?.querySelector('.relay-name')?.textContent,
          reqBody,
          repBody,
          reqFullText: req?.textContent || '',
          repFullText: rep?.textContent || '',
          reqBadgeWrapped: reqBadgeEl ? reqBadgeEl.getClientRects().length > 1 : true,
          repBadgeWrapped: repBadgeEl ? repBadgeEl.getClientRects().length > 1 : true,
          normalBubbles: document.querySelectorAll('.row.me:not(.relay) .bubble').length,
          overflow: document.documentElement.scrollWidth > innerWidth,
        };
      });
      assert.equal(info.reqBadge, reqBadge);
      assert.equal(info.repBadge, repBadge);
      assert.equal(info.reqFromWord, fromWord);
      assert.equal(info.repFromWord, fromWord);
      assert.equal(info.reqName, '项目总控');
      assert.equal(info.repName, '后端模块');
      assert.match(info.reqBody, /请核对 21 乘以 2 的结果/);
      assert.equal(info.repBody, '21 乘以 2 等于 42。');
      assert.doesNotMatch(info.reqFullText, /【跨对话消息|CatBox 跨对话接口|第 1 跳/);
      assert.doesNotMatch(info.repFullText, /【跨对话回复|此前跨对话派发任务的回传结果/);
      assert.equal(info.reqBadgeWrapped, false, '请求徽章不折行');
      assert.equal(info.repBadgeWrapped, false, '回复徽章不折行');
      assert.equal(info.normalBubbles, 1, '普通用户消息保持普通气泡');
      assert.equal(info.overflow, false, '无横向溢出');
    } finally {
      await page.close();
      srv.close();
    }
  });
}

for (const [where, lang, from, more] of [['桌面', 'zh', '来自 剪辑', '给 Agent 的说明'], ['手机', 'en', 'From Edit', 'Details for the Agent']]) {
  test(`用户在剪辑页提交的批注（${where}、${lang}）：像自己说的话，细节收着，点开才看`, { skip }, async () => {
    const items = [{ k: 'me', at: 1000, text: '【用户在「剪辑」页提交】\n1. [00:01.0] 标题底色改成深绿色\n2. [00:05.0] 这里慢一点\n\n【给 Agent 的说明】\n请按这 2 条批注修改剪辑工程 project/剪辑.otio' }];
    const srv = await chatPageServer(async (req, res, p) => {
      const json = b => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(b)); };
      if (p === '/term/api/open') return json({ kind: 'chat' });
      if (p === '/term/api/agent/stream') { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write(`data: ${JSON.stringify({ op: 'reset', items, phase: 'idle', now: Date.now() })}\n\n`); }
    });
    const page = where === '手机' ? await phonePage(browser) : await browser.newPage({ viewport: { width: 900, height: 700 } });
    try {
      await page.goto(`${srv.base}/term/chat?id=x&lang=${lang}`);
      await page.waitForFunction(t => document.querySelector('.frompage .page-src')?.textContent === t, from);
      assert.equal(await page.textContent('.page-said'), '1. [00:01.0] 标题底色改成深绿色\n2. [00:05.0] 这里慢一点');
      assert.equal(await page.locator('.relay, .relay-badge').count(), 0);
      assert.equal(await page.isVisible('.page-note .schedfull'), false);
      if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}-${lang}.png` });
      await page.getByText(more).click();
      assert.match(await page.locator('.page-note .schedfull').innerText(), /project\/剪辑\.otio/);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth || /【/.test(document.querySelector('.row.me').textContent)), false);
    } finally { await page.close(); srv.close(); }
  });
}
