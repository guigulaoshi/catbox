// 点选项当场有反应：电脑还没回音，快捷选项就先画出带转圈的那句，提问卡片点的那个就选中带转圈；没发出去的退回能再点
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chatPageServer, openBrowser } from './_browser.mjs';

const browser = await openBrowser();
test.after(() => browser?.close());
const SKIP = browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）';

async function open(items, phase) {
  const waiting = [];
  let push = null;
  const srv = await chatPageServer(async (req, res, p) => {
    if (p === '/term/api/open') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{"kind":"chat"}'); }
    if (p === '/term/api/agent/stream') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      push = m => res.write(`data: ${JSON.stringify(m)}\n\n`);
      return push({ op: 'reset', items, phase, now: Date.now() });
    }
    // 压着不回：网慢的时候
    if (p === '/term/api/agent/send' || p === '/term/api/agent/answer') await new Promise(done => waiting.push(code => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end('{}'); done(); }));
  });
  const page = await browser.newPage({ viewport: { width: 390, height: 800 } });
  page.on('dialog', d => void d.accept().catch(() => {}));
  await page.goto(`${srv.base}/term/chat?id=trip&phone=1&lang=zh`);
  await page.waitForFunction(() => document.getElementById('cover').hidden);
  const reply = async code => { for (let i = 0; i < 100 && !waiting.length; i++) await page.waitForTimeout(20); assert.equal(waiting.length, 1, '只发一次'); waiting.pop()(code); };
  return { page, reply, push: m => push(m), close: async () => { await page.close(); srv.close(); } };
}

test('快捷选项：点了马上出现那句话带转圈，推回来换掉；没发出去选项回来', { skip: SKIP }, async () => {
  const ai = { k: 'ai', text: '要坐火车还是开车？', at: 1 };
  const t = await open([{ k: 'me', text: '怎么去', at: 0 }, ai], 'idle');
  try {
    const chip = t.page.locator('.qreplies .qchip').first();
    const said = await chip.getAttribute('title');
    await chip.click();
    await t.page.waitForSelector('.pending .me.sending .spin');
    assert.ok((await t.page.locator('.pending').innerText()).includes(said));
    assert.equal(await t.page.locator('.qreplies').count(), 0);
    await t.reply(500);
    await t.page.waitForSelector('.qreplies .qchip');
    assert.equal(await t.page.locator('.pending').count(), 0);
    await t.page.locator('.qreplies .qchip').first().click();
    await t.reply(200);
    await t.page.waitForSelector('.pending .me:not(.sending)');
    t.push({ op: 'put', i: 2, item: { k: 'me', text: said, at: Date.now() } });
    await t.page.waitForFunction(() => !document.querySelector('.pending'));
    assert.equal(await t.page.locator('#log .me').count(), 2, '不重复');
  } finally { await t.close(); }
});

test('提问卡片：点的那个马上选中带转圈、不能再点，重画也在；没发出去放开，答完收起', { skip: SKIP }, async () => {
  const ask = { k: 'ask', id: 'q1', kind: 'question', questions: [{ q: '怎么去？', options: [{ label: '火车' }, { label: '开车' }] }] };
  const t = await open([{ k: 'me', text: '怎么去', at: 0 }, ask], 'ask');
  const hit = t.page.locator('[data-ask="q1"] .qchip.answering');
  try {
    await t.page.locator('[data-ask="q1"] .qchip', { hasText: '开车' }).click();
    await hit.locator('.spin').waitFor();
    assert.equal(await hit.innerText(), '开车');
    assert.equal(await t.page.locator('[data-ask="q1"] :is(button, input):not(:disabled)').count(), 0);
    await t.page.evaluate(() => drawAll());
    assert.equal(await hit.innerText(), '开车', '重画照样');
    await t.reply(500);
    await t.page.waitForFunction(() => !document.querySelector('[data-ask="q1"] :is(button, input):disabled, [data-ask="q1"] .spin'));
    await t.page.locator('[data-ask="q1"] .qchip', { hasText: '火车' }).click();
    await hit.waitFor();
    await t.reply(200);
    t.push({ op: 'put', i: 1, item: { ...ask, done: true } });
    await t.page.waitForSelector('.ask.closed');
  } finally { await t.close(); }
});
