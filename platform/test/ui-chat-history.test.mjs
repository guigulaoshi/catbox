// 输入框 ↑↓ 翻发过的话：来回翻、到头循环、没发的那句不丢；多行时先挪光标；平台代发的不算；输入法选字和「/」菜单不受影响
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chatPageServer, openBrowser } from './_browser.mjs';

const browser = await openBrowser();
test.after(() => browser?.close());

test('输入框 ↑↓ 翻发过的话', { skip: browser ? false : '这台机器没装 Playwright' }, async () => {
  const me = text => ({ k: 'me', at: 1, text });
  let items = [me('第一句'), me('重复的'), me('【执行待办（共 1 项）】平台发的'), me('看图\n（贴了一张图：/tmp/a.png）'), me('⚠️ 平台报错'), me('[Run to-dos (1)] The user checked these items'), me('[CatBox · Merge drafts] "a" (a.md) was edited'), me('【定时任务「示例任务」1月2日 05:00】用户手动点了运行，照下面做。\n示例内容'), me('【跨对话回复 #ab12 来自「乙」（id: b）】\n做好了'), me('试一下额度恢复了没有：恢复了就接着刚才没做完的事继续做。'), me('CatBox 刚才重启了，你挂在后台的这些跟着停了'), me('Opus 5.6额度用完了，换成 Sonnet 接着做刚才没做完的事。'), { ...me('带标记的平台话'), by: 'platform' }, { k: 'ai', at: 1, text: '好' }, me('重复的')];
  const srv = await chatPageServer(async (req, res, p) => {
    const json = b => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(b)); };
    if (p === '/api/chat/list') return json({ chats: [{ id: 'x', name: 'x' }] });
    if (p === '/term/api/open') return json({ kind: 'chat' });
    if (p === '/term/api/agent/send') { let b = ''; for await (const c of req) b += c; sent.push(JSON.parse(b).text); return json({ ok: true }); }
    if (p === '/term/api/agent/stream') { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write(`data: ${JSON.stringify({ op: 'reset', items, phase: 'idle', now: Date.now() })}\n\n`); }
  });
  const sent = [];
  const page = await browser.newPage({ viewport: { width: 900, height: 700 } });
  page.setDefaultTimeout(8000);
  const val = () => page.inputValue('#text'), press = async (k, n = 1) => { const out = []; for (let i = 0; i < n; i++) { await page.keyboard.press(k); out.push(await val()); } return out; };
  try {
    await page.goto(`${srv.base}/term/chat?id=x`);
    await page.waitForSelector('.row.me');
    await page.focus('#text');
    assert.deepEqual(await press('ArrowDown'), [''], '还没翻起来，↓ 不管');
    await page.keyboard.type('没发的');
    assert.deepEqual(await press('ArrowUp', 5), ['重复的', '看图', '第一句', '没发的', '重复的'], '往前翻，到头回到没发的那句再接着转');
    assert.deepEqual(await press('ArrowDown', 2), ['没发的', '第一句'], '↓ 往回翻，一样循环');
    // 改过的当成新的没发的话
    await page.keyboard.type('改');
    assert.deepEqual(await press('ArrowUp', 5), ['没发的', '重复的', '看图', '第一句', '第一句改'], '翻出旧话改了字，原来没发的那句也还在');
    // 好几行：光标先在里面走，到了最头上再按才翻
    await page.fill('#text', '甲\n乙\n丙');
    assert.deepEqual(await press('ArrowUp', 2), ['甲\n乙\n丙', '甲\n乙\n丙'], '多行里先挪光标');
    for (let i = 0; i < 2 && await val() === '甲\n乙\n丙'; i++) { await page.keyboard.press('ArrowUp'); await page.evaluate(() => new Promise(r => setTimeout(r))); }
    assert.equal(await val(), '第一句改', '先是更早没发的那句');
    assert.deepEqual(await press('ArrowDown'), ['甲\n乙\n丙'], '多行的没发的话也还在');
    // 输入法选字时的箭头不翻
    await page.fill('#text', '');
    await page.evaluate(() => { const t = document.getElementById('text'); t.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true })); t.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', keyCode: 229, isComposing: true, bubbles: true, cancelable: true })); });
    assert.equal(await val(), '');
    await page.evaluate(() => document.getElementById('text').dispatchEvent(new FocusEvent('blur')));
    // 「/」菜单开着时箭头选菜单
    await page.keyboard.type('/');
    await page.waitForSelector('.slashmenu:not([hidden])');
    assert.deepEqual(await press('ArrowUp'), ['/']);
    await page.keyboard.press('Escape');
    // 用户自己写的【开头照样翻得到（这台设备发过的不按开头认）；技能标签跟着翻，发出去只有一个技能名
    await page.fill('#text', '【重要】先改标题'); await page.keyboard.press('Enter');
    await page.waitForFunction(() => !document.getElementById('text').value);
    assert.deepEqual(await press('ArrowUp'), ['【重要】先改标题']);
    await page.fill('#text', '/foo 做甲'); await page.keyboard.press('Enter');
    await page.waitForFunction(() => !document.getElementById('text').value);
    assert.deepEqual(await press('ArrowUp'), ['做甲']);
    assert.equal(await page.textContent('.skillchip .skilltag span'), 'foo');
    await page.keyboard.press('Enter');
    for (const end = Date.now() + 5000; sent.length < 3 && Date.now() < end;) await page.evaluate(() => new Promise(r => requestAnimationFrame(r)));
    assert.equal(sent.at(-1), '/foo 做甲');
    await page.waitForFunction(() => !document.querySelector('.sending'));
    // 翻着的时候重新载入：放回来的是没发的那句
    await page.fill('#text', '还没发'); await press('ArrowUp', 2);
    await page.reload(); await page.waitForSelector('.row.me');
    assert.equal(await val(), '还没发');
    // 长话不记，不挤掉别段对话的离线记录
    await page.evaluate(() => { for (let i = 0; i < 4; i++) localStorage.setItem(`catbox-items:o${i}`, 'x'.repeat(200000)); });
    for (let i = 0; i < 3; i++) { await page.fill('#text', `${i}${'长'.repeat(30000)}`); await page.keyboard.press('Enter'); await page.waitForFunction(() => !document.getElementById('text').value); }
    await page.waitForFunction(() => !document.querySelector('.sending'));
    assert.deepEqual(await page.evaluate(() => [Object.keys(localStorage).filter(k => /^catbox-items:o/.test(k)).length, localStorage.getItem('catbox-said:x').length < 60000]), [4, true]);
    // 发出去一句，对话清空、页面重开后还翻得到
    await page.fill('#text', '刚发的');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => !document.getElementById('text').value && !document.querySelector('.sending'));
    items = [];
    await page.evaluate(() => { for (const k of Object.keys(localStorage)) if (!k.startsWith('catbox-said:')) localStorage.removeItem(k); });
    await page.reload();
    await page.waitForFunction(() => !document.querySelector('.row.me'));
    await page.focus('#text');
    assert.deepEqual(await press('ArrowUp'), ['刚发的']);
  } finally { await page.close(); srv.close(); }
});

test('手快连发两条消息：第一句回推 at 晚于第二句本地 at 时，↑ 翻历史仍先出第二句再出第一句', { skip: browser ? false : '这台机器没装 Playwright' }, async () => {
  let push = null;
  const srv = await chatPageServer(async (req, res, p) => {
    const json = b => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(b)); };
    if (p === '/api/chat/list') return json({ chats: [{ id: 'x', name: 'x' }] });
    if (p === '/term/api/open') return json({ kind: 'chat' });
    if (p === '/term/api/agent/send') { for await (const _ of req) {} return json({ ok: true }); }
    if (p === '/term/api/agent/stream') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(`data: ${JSON.stringify({ op: 'reset', items: [], phase: 'idle', now: Date.now() })}\n\n`);
      push = ev => res.write(`data: ${JSON.stringify(ev)}\n\n`);
    }
  });
  const page = await browser.newPage({ viewport: { width: 900, height: 700 } });
  page.setDefaultTimeout(8000);
  const val = () => page.inputValue('#text');
  const press = async (k, n = 1) => { const out = []; for (let i = 0; i < n; i++) { await page.keyboard.press(k); out.push(await val()); } return out; };
  try {
    await page.goto(`${srv.base}/term/chat?id=x`);
    await page.waitForSelector('#text');
    await page.focus('#text');
    await page.fill('#text', '连发第一句');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => !document.getElementById('text').value);
    await page.fill('#text', '连发第二句');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => !document.getElementById('text').value);
    // 模拟服务端把第一句以晚于第二句本地发送时间的 at 推回（第二句尚未回推）
    push({ op: 'append', item: { k: 'me', at: Date.now() + 3000, text: '连发第一句' }, phase: 'idle' });
    await page.waitForSelector('.row.me');
    await page.focus('#text');
    assert.deepEqual(await press('ArrowUp', 2), ['连发第二句', '连发第一句']);
  } finally { await page.close(); srv.close(); }
});
