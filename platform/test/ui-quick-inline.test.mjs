// 快捷回复就地点选：选项直接在正文那一行点；几道题各选各的、可以改，发送条贴在底边写着还差哪几题；
// 点链接、选着字不算选；在跑时不能点；答过的留着当时选了哪个；对不上正文的照旧用底部按钮
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chatPageServer, openBrowser } from './_browser.mjs';

const browser = await openBrowser();
test.after(() => browser?.close());
const SKIP = browser ? false : '这台机器没装 Playwright';

const TWO = `先说现状：
${Array.from({ length: 30 }, (_, i) => `- 说明第 ${i + 1} 条`).join('\n')}

要你定的：
1. **放在哪？**
   - A.（推荐）放进[设置页](https://example.com/a)
     这样改动最小
   - B. 单独一页
2. **先做哪些？**
   - A. 全做
   - B.（推荐）先做一半
   - C. 先不做

定了我就开工。`;

async function open({ items, phase = 'done', width = 1000, lang = 'zh', phone = false }) {
  const sent = []; let stream = null;
  const push = o => stream.write(`data: ${JSON.stringify(o)}\n\n`);
  const srv = await chatPageServer(async (req, res, p) => {
    const json = b => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(b)); };
    if (p === '/term/api/open') return json({ kind: 'chat' });
    if (p === '/term/api/agent/send') { let b = ''; for await (const c of req) b += c; sent.push(JSON.parse(b).text); return json({}); }
    if (p === '/term/api/agent/stream') { stream = res; res.writeHead(200, { 'Content-Type': 'text/event-stream' }); push({ op: 'reset', items, phase, now: Date.now() }); }
  });
  const ctx = await browser.newContext({ viewport: { width, height: 720 }, hasTouch: phone }), page = await ctx.newPage();
  page.setDefaultTimeout(8000);
  await ctx.route(/example\.com/, r => r.fulfill({ body: 'ok' }));
  await page.goto(`${srv.base}/term/chat?id=x&lang=${lang}${phone ? '&phone=1' : ''}`);
  await page.waitForFunction(() => document.getElementById('cover').hidden);
  return { page, ctx, sent, push, async close() { await ctx.close(); srv.closeAllConnections?.(); srv.close(); } };
}
const row = (page, text) => page.locator('.qopt', { hasText: text });

for (const [lang, width, phone] of [['zh', 1000, false], ['en', 390, true]]) test(`两道题在正文里就地点选（${lang}，${width}px）`, { skip: SKIP }, async () => {
  const t = await open({ items: [{ k: 'ai', text: TWO, at: 1 }], lang, width, phone }), { page, sent } = t;
  try {
    await page.waitForSelector('.qopt');
    assert.equal(await page.locator('.qopt').count(), 5);
    assert.equal(await page.locator('.qreplies .qchip:not(.qsend)').count(), 0, '底下不再重复列选项');
    assert.equal(await page.locator('.qreplies .qsend').isDisabled(), true);
    assert.equal(await page.textContent('.qlack'), lang === 'zh' ? '还差第 1、2 题' : 'Still to answer: 1, 2');
    // 翻到最上面，发送条还在屏上
    await page.evaluate(() => { document.getElementById('log').scrollTop = 0; });
    assert.equal(await page.locator('.qreplies .qsend').evaluate(b => { const r = b.getBoundingClientRect(), l = document.getElementById('log').getBoundingClientRect(); return r.bottom <= l.bottom + 1 && r.top >= l.top; }), true, '回复再长发送也够得着');
    // 点链接不算选
    await row(page, '设置页').scrollIntoViewIfNeeded();
    const [pop] = await Promise.all([t.ctx.waitForEvent('page'), row(page, '设置页').locator('a').first().click()]);
    await pop.close();
    assert.equal(await page.locator('.qopt.on').count(), 0);
    // 正选着字时点一下不算选
    await row(page, '单独一页').evaluate(li => { const r = document.createRange(); r.selectNodeContents(li); getSelection().removeAllRanges(); getSelection().addRange(r); li.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    assert.equal(await page.locator('.qopt.on').count(), 0);
    await page.evaluate(() => getSelection().removeAllRanges());
    // 点一行里的空处也算；可以改
    await row(page, '设置页').click({ position: { x: 40, y: 34 } });
    await row(page, '单独一页').click();
    assert.deepEqual(await page.$$eval('.qopt.on', a => a.map(x => x.textContent.includes('单独一页'))), [true], '一题只有一个选中');
    assert.equal(await page.textContent('.qlack'), lang === 'zh' ? '还差第 2 题' : 'Still to answer: 2');
    // 键盘：圆点能聚焦、回车选
    await row(page, '先做一半').locator('.qradio').focus(); await page.keyboard.press('Enter');
    assert.equal(await row(page, '先做一半').locator('.qradio').getAttribute('aria-checked'), 'true');
    if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}-${lang}.png` });
    // 来了别的消息引起重画：选的还在
    await page.evaluate(() => syncQuickReplies());
    assert.equal(await page.locator('.qopt.on').count(), 2);
    assert.equal(await page.locator('.qopt').count(), 5); assert.equal(await page.locator('.qradio').count(), 5, '重画不叠双份');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth && document.getElementById('log').scrollWidth <= document.getElementById('log').clientWidth), true);
    assert.equal(sent.length, 0, '点选项不会直接发');
    await page.click('.qreplies .qsend');
    for (let i = 0; i < 100 && !sent.length; i++) await page.waitForTimeout(30);
    assert.deepEqual(sent, ['1. 放在哪：B：单独一页\n2. 先做哪些：B：先做一半']);
    // 推回来以后：不能再点，留着当时选的
    t.push({ op: 'put', i: 1, item: { k: 'me', text: sent[0], at: 2 } });
    await page.waitForFunction(() => document.querySelectorAll('.qopt.was').length === 2);
    assert.equal(await page.locator('.qradio, .qreplies, .qown').count(), 0);
    await row(page, '先做一半').click(); assert.equal(await page.locator('.qopt.on').count(), 0);
  } finally { await t.close(); }
});

test('只有一题：先选中再发；自己写的也行；在跑时不能点；旧消息重开后还看得出选了哪个', { skip: SKIP }, async () => {
  const one = '有三个方案：\n1. 全部重写\n2. 只改接口\n3. 先不动\n\n你选哪个？';
  const t = await open({ items: [{ k: 'ai', text: one, at: 1 }, { k: 'me', text: '选 2：只改接口', at: 2 }, { k: 'ai', text: one, at: 3 }], phase: 'run' }), { page, sent } = t;
  try {
    await page.waitForSelector('.qopt.was');
    assert.match(await page.locator('.qopt.was').innerText(), /只改接口/); assert.equal(await page.locator('.qopt.was').getAttribute('data-n'), '2', '编号还在');
    // 选完的那行不是列表项也占一个号：后面那项还是 3；没选的几项照普通列表缩进，数字不顶出屏幕
    const nums = await (await t.ctx.newCDPSession(page)).send('Accessibility.getFullAXTree').then(r => r.nodes.filter(n => n.role?.value === 'ListMarker').map(n => n.name?.value.trim()));
    assert.deepEqual(nums.slice(0, 2), ['1.', '3.']);
    const at = await page.locator('.qopt.was').evaluate(was => { const ol = was.parentElement, x = e => Math.round(e.getBoundingClientRect().left); return { item: x(ol.firstElementChild) - x(ol), was: x(was) - x(ol) }; });
    assert.ok(at.item >= 15, `没选的缩进 ${at.item}`); assert.equal(at.was, 0);
    assert.equal(await page.locator('.qradio').count(), 0, '还在跑，不能点');
    t.push({ op: 'phase', phase: 'done', now: Date.now() });
    await page.waitForSelector('.qradio');
    await page.locator('.qopt:not(.was)', { hasText: '全部重写' }).click();
    assert.equal(sent.length, 0); assert.equal(await page.locator('.qsend').isEnabled(), true);
    await page.fill('.qownli .qown', '先写测试');
    assert.equal(await page.locator('.qopt.on').count(), 0, '自己写了就不算选那个');
    await page.press('.qownli .qown', 'Enter');
    for (let i = 0; i < 100 && !sent.length; i++) await page.waitForTimeout(30);
    assert.deepEqual(sent, ['先写测试']);
  } finally { await t.close(); }
});

test('对不上正文的照旧：一句话二选一一点就发；几道题里只有一题对不上，那题在发送条上方出按钮', { skip: SKIP }, async () => {
  let t = await open({ items: [{ k: 'ai', text: '要坐火车还是开车？', at: 1 }] });
  try {
    await t.page.locator('.qreplies .qchip').first().click();
    for (let i = 0; i < 100 && !t.sent.length; i++) await t.page.waitForTimeout(30);
    assert.equal(t.sent.length, 1);
  } finally { await t.close(); }
  t = await open({ items: [{ k: 'ai', text: '需要你拍板：\n1. 放在哪？\n   - A：左边\n   - B：右边\n2. 现在重启吗？', at: 1 }] });
  try {
    await t.page.waitForSelector('.qopt');
    assert.equal(await t.page.locator('.qopt').count(), 2);
    assert.deepEqual(await t.page.$$eval('.qreplies .qgroup .qchip', b => b.map(x => x.textContent)), ['可以', '先不要']);
    await t.page.locator('.qopt', { hasText: '右边' }).click(); await t.page.locator('.qgroup .qchip', { hasText: '先不要' }).click();
    await t.page.click('.qsend');
    for (let i = 0; i < 100 && !t.sent.length; i++) await t.page.waitForTimeout(30);
    assert.deepEqual(t.sent, ['1. 放在哪：B：右边\n2. 现在重启吗：先不要']);
  } finally { await t.close(); }
});

// 对话页同时载入 chat.css 和选模型弹窗的 model-picker.css：两边单独一个类名的规则重了，样式会串到对方那里
test('对话页和选模型弹窗的样式不重名', async () => {
  const { readFile } = await import('node:fs/promises');
  const names = async f => new Set([...(await readFile(new URL(`../lib/agent/${f}`, import.meta.url), 'utf8')).matchAll(/^\s*\.([\w-]+)(?:::?[\w-]+|\[[^\]]+\])*\s*[,{]/gm)].map(m => m[1]));
  const mine = await names('chat.css'), picker = await names('model-picker.css');
  assert.ok(mine.size > 20 && picker.has('qdot'));
  assert.deepEqual([...picker].filter(n => mine.has(n)), []);
});

for (const [lang, width, phone] of [['zh', 1000, false], ['en', 390, true]]) test(`没有问号的邀约：底下只有一个「没问题，继续」，点了就发（${lang}，${width}px）`, { skip: SKIP }, async () => {
  const t = await open({ items: [{ k: 'ai', text: '第二版做好了。\n\n没问题的话跟我说一声，我接着做封面。', at: 1 }], lang, width, phone }), { page, sent } = t;
  try {
    const chips = page.locator('.qreplies .qchip'); await chips.first().waitFor();
    assert.deepEqual(await chips.evaluateAll(l => l.map(b => b.textContent.trim())), ['没问题，继续']);
    assert.equal(await chips.first().evaluate(b => { const r = b.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && b.scrollWidth <= b.clientWidth + 1; }), true);
    if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/one-${lang}.png` });
    await chips.first().click();
    await page.waitForFunction(() => !document.querySelector('.qreplies'));
    for (const end = Date.now() + 8000; !sent.length && Date.now() < end;) await page.evaluate(() => new Promise(requestAnimationFrame));
    assert.deepEqual(sent, ['没问题，继续']);
  } finally { await t.close(); }
});
