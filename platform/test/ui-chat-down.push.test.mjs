// Agent 起不来：不盖整页，顶上一条写明原因和「重新打开」；记录看得到、字能打、能当场换一家；换好或重开好了自己收起
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chatPageServer, openBrowser } from './_browser.mjs';

const browser = await openBrowser();
test.after(() => browser?.close());
const skip = browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）';
const json = (res, body, code = 200) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
const HISTORY = [{ k: 'me', text: '示例问题', at: 1000 }, { k: 'ai', text: '示例回答', at: 2000 }];

// ok()：这会儿 Agent 起不起得来；how：怎么起不来（后台起完才报 gone / 打开当场回 502 / 连着失败回 503）
async function setup({ how = 'gone', older = [], width = 390, lang = 'zh', why = 'Claude 还没登录，需要先登录' } = {}) {
  const st = { up: false, opens: 0, sent: [] };
  const srv = await chatPageServer(async (req, res, p) => {
    if (p === '/term/api/open') {
      st.opens++;
      // 连着失败过的，不带 retry 一律不开（lib/term/service.mjs）
      if (st.needRetry) { let b = ''; for await (const c of req) b += c; if (!JSON.parse(b).retry) return json(res, { stuck: true, why }, 503); }
      if (!st.up && how === '502') return json(res, { error: 'raw error', why }, 502);
      if (!st.up && how === '503') return json(res, { stuck: true, why }, 503);
      return json(res, { kind: 'chat', warming: !st.up });
    }
    if (p === '/term/api/agent/stream') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const say = m => res.write(`data: ${JSON.stringify(m)}\n\n`);
      if (st.up) return say({ op: 'reset', items: HISTORY, phase: 'idle', now: Date.now() });
      say({ op: 'reset', items: [], phase: 'idle', warming: true, hasResume: true, now: Date.now() });
      say({ op: 'phase', phase: 'gone', error: why });
      return res.end();
    }
    if (p === '/term/api/agent/send') { let b = ''; for await (const c of req) b += c; st.sent.push(JSON.parse(b).text); return json(res, {}); }
    if (p === '/api/chat/older') return json(res, { items: older, more: false });
  });
  const page = await browser.newPage({ viewport: { width, height: 760 } });
  await page.goto(`${srv.base}/term/chat?id=demo&lang=${lang}`);
  return { st, page, end: async () => { await page.close(); srv.close(); } };
}
const seen = page => page.evaluate(() => ({ cover: !document.getElementById('cover').hidden, bar: !document.getElementById('downbar').hidden, text: document.getElementById('downbar').innerText }));
const barUp = page => page.waitForFunction(() => { const b = document.getElementById('downbar'); return b && !b.hidden && !b.querySelector('.downacts > button:last-child').disabled; });
const barGone = page => page.waitForFunction(() => document.getElementById('downbar').hidden);

for (const how of ['gone', '502', '503']) {
  test(`起不来（${how}）：顶上一条写原因，没存过的记录从档案取来，点「重新打开」起好了收起`, { skip }, async () => {
    const { st, page, end } = await setup({ how, older: HISTORY });
    try {
      await barUp(page);
      const s = await seen(page);
      assert.equal(s.cover, false);
      assert.match(s.text, /Claude 还没登录，需要先登录/);
      assert.match(s.text, /去登录/);
      await page.waitForFunction(() => document.getElementById('log').innerText.includes('示例回答'));
      // 停在这儿等人点，不自己反复开
      assert.deepEqual(await page.evaluate(() => ({ retryTimer, joining, stream })), { retryTimer: 0, joining: false, stream: null });
      st.up = true;
      await page.click('#downbar .downacts > button:last-child');
      await barGone(page);
      assert.equal(await page.evaluate(() => document.querySelectorAll('#log .row.ai').length), 1, '记录不重复');
    } finally { await end(); }
  });
}

test('起不来时发一句：先重开再送；还是起不来的，字留在框里', { skip }, async () => {
  const { st, page, end } = await setup({ how: '502', older: HISTORY });
  try {
    await barUp(page);
    page.on('dialog', d => d.accept());
    await page.fill('#text', '示例的下一句');
    const n = st.opens;
    await page.click('#go');
    await page.waitForFunction(() => document.getElementById('text').value === '示例的下一句' && !document.querySelector('.row.sending'));
    assert.equal(st.opens, n + 1); assert.deepEqual(st.sent, []);
    st.up = true;
    await page.click('#go');
    await barGone(page);
    await page.waitForFunction(() => document.getElementById('text').value === '');
    for (let i = 0; i < 100 && !st.sent.length; i++) await page.waitForTimeout(20);
    assert.deepEqual(st.sent, ['示例的下一句']);
  } finally { await end(); }
});

test('起不来时能换一家：没换成的自己再开一次', { skip }, async () => {
  const { st, page, end } = await setup({ how: '502', older: HISTORY });
  try {
    await barUp(page);
    const tune = { catbox: 'tune', tunes: {}, agent: 'claude', model: 'a', effort: '', models: [{ agent: 'claude', group: 'Claude', model: 'a', name: '甲', efforts: [] }, { agent: 'codex', group: 'Codex', model: 'b', name: '乙', efforts: [] }] };
    await page.evaluate(t => { window.picked = []; addEventListener('message', e => { if (e.data?.catbox === 'pick') window.picked.push(e.data.agent); }); postMessage(t, '*'); }, tune);
    await page.waitForFunction(() => !document.querySelector('.under').hidden);
    // 换模型的按钮没被盖住，点得开
    await page.click('#model-btn, #mmodel >> visible=true');
    await page.waitForFunction(() => !document.querySelector('.menu').hidden);
    await page.keyboard.press('Escape');
    st.up = true;
    await page.evaluate(() => choose({ agent: 'codex', model: 'b', effort: '' }));
    await page.waitForFunction(() => window.picked.includes('codex'));
    await page.evaluate(t => postMessage(t, '*'), tune);
    await barGone(page);
  } finally { await end(); }
});

test('连着失败停下后换成了一家：外壳先叫接上、再报新配置，照样重开，不停在上一家的原因上', { skip }, async () => {
  const { st, page, end } = await setup({ how: '503', older: HISTORY });
  try {
    await barUp(page);
    st.needRetry = true; st.up = true;
    await page.evaluate(() => {
      choose({ agent: 'codex', model: 'b', effort: '' });
      postMessage({ catbox: 'active', on: true }, '*');
      postMessage({ catbox: 'tune', tunes: {}, agent: 'codex', model: 'b', effort: '', models: [{ agent: 'codex', group: 'Codex', model: 'b', name: '乙', efforts: [] }] }, '*');
    });
    await page.waitForFunction(() => !joining && !downSwitch);
    await barGone(page);
  } finally { await end(); }
});

test('英文界面：提示条没有残留中文，窄屏不横向溢出', { skip }, async () => {
  const { page, end } = await setup({ lang: 'en', width: 320, older: [] });
  try {
    await barUp(page);
    await page.waitForFunction(() => !/[\u4e00-\u9fff]/.test(document.getElementById('downbar').innerText));
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  } finally { await end(); }
});
