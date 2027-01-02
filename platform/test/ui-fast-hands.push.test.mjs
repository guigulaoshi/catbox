// 手快、网又抖一下：没回音的话带原编号补交、只发一次；发完立刻切走照样发出；新建框模板没读完就回车也建；「正在建」不跟建好的重复；离线时右上角只写离线；待办的「几秒前」会走
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { chatPageServer, openBrowser } from './_browser.mjs';
import { shellBox, until } from './_shell.mjs';

const browser = await openBrowser(), ui = { skip: browser ? false : '这台机器没装 Playwright' };
test.after(() => browser?.close());
const J = (res, o, code = 200) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };

// 真外壳加假对话服务：两段对话 a、b；send(body) 定这次发送怎么回
async function setup(send) {
  const st = { sent: [], pushed: [], opens: [], dialogs: [], items: { a: [{ k: 'ai', text: '甲在', at: 1 }], b: [{ k: 'ai', text: '乙在', at: 1 }] }, openGate: null, pushDown: false };
  const term = await chatPageServer(async (req, res, p) => {
    const id = new URL(req.url, 'http://x').searchParams.get('id') || '';
    if (p === '/term/api/open') { st.opens.push(id); await st.openGate?.(id); return J(res, { kind: 'chat' }); }
    if (p === '/term/api/agent/stream') { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); return res.end(`data: ${JSON.stringify({ op: 'reset', items: st.items[id] || [], phase: 'idle', now: Date.now() })}\n\n`); }
  });
  const box = await shellBox([{ id: 'a', name: '甲' }, { id: 'b', name: '乙' }]);
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, serviceWorkers: 'block' }), page = await ctx.newPage();
  page.on('dialog', d => { st.dialogs.push(d.message()); void d.accept().catch(() => {}); });
  await page.route('**/term/**', async r => {
    const u = new URL(r.request().url());
    if (u.pathname === '/term/api/agent/send') { const body = r.request().postDataJSON(); st.sent.push(body); return send(r, body, st); }
    await r.fulfill({ response: await r.fetch({ url: `${term.base}${u.pathname}${u.search}`, timeout: 0 }) }).catch(() => {});
  });
  await page.route('**/api/sync/push', async r => {
    if (st.pushDown) return r.abort('connectionrefused');
    const { ops } = r.request().postDataJSON(); st.pushed.push(...ops);
    await r.fulfill({ json: { results: ops.map(o => ({ opId: o.opId, status: 'done' })) } });
  });
  await page.goto(`${box.base}/?lang=zh`);
  const frame = async id => { await page.click(`.node[data-id="${id}"] button.name`); const f = await (await page.waitForSelector(`#talks iframe:not([data-off])[src*="id=${id}&"]`)).contentFrame(); await f.waitForFunction(() => document.getElementById('cover')?.hidden && document.querySelector('.row.ai')); return f; };
  return { st, page, box, frame, close: async () => { await ctx.close(); term.close(); await box.close(); } };
}

test('发出去没回音：不弹框、不退回框里，带原编号补交；后说的排在它后面；补交也没通就留着，通了自己交', ui, async () => {
  const { st, frame, close } = await setup(r => r.abort('connectionrefused'));
  try {
    const f = await frame('a');
    st.pushDown = true;
    await f.fill('#text', '第一句'); await f.click('#go');
    await f.waitForSelector('#heldsay .heldrow:has-text("第一句")');
    await f.fill('#text', '第二句'); await f.click('#go');
    await f.waitForSelector('#heldsay .heldrow:has-text("第二句")');
    assert.equal(await f.inputValue('#text'), ''); assert.equal(st.sent.length, 1, '前面还有等着补交的，后说的不抢先直接发');
    st.pushDown = false;
    await f.waitForFunction(() => document.getElementById('heldsay').hidden);
    assert.deepEqual(st.pushed.map(o => o.text), ['第一句', '第二句']);
    assert.equal(st.pushed[0].opId, st.sent[0].mid, '补交带的是直接发时的那个编号');
    assert.deepEqual(st.dialogs, []);
    assert.equal(await f.evaluate(() => localStorage.getItem('catbox-draft:a')), null, '草稿也清了，刷新不会再冒出来');
  } finally { await close(); }
});

test('Agent 被收掉的那段，发完还没打开好就切走：照样发出去，编号不变，不弹框', ui, async () => {
  let go; const gate = new Promise(ok => { go = ok; }); let gone = true;
  const { st, page, frame, close } = await setup((r, body) => r.fulfill({ status: gone ? 404 : 200, json: gone ? { error: '这一条还没有对话' } : {} }));
  try {
    await frame('b'); const f = await frame('a'), before = st.opens.filter(x => x === 'a').length;
    st.openGate = id => (id === 'a' ? gate : null);
    await f.fill('#text', '发完就走'); await f.click('#go');
    await until(() => st.opens.filter(x => x === 'a').length > before, '正在重新打开');
    await page.click('.node[data-id="b"] button.name');
    await page.waitForSelector('#talks iframe[data-off][src*="id=a&"]', { state: 'attached' });
    gone = false; go();
    await until(() => st.sent.length > 1, '切走以后照样发了');
    await f.waitForFunction(() => !localStorage.getItem('catbox-draft:a'));
    assert.deepEqual([...new Set(st.sent.map(x => x.mid))].length, 1, '重发的是同一个编号');
    assert.equal(await f.evaluate(() => document.getElementById('text').value), '');
    assert.deepEqual(st.dialogs, []);
  } finally { go(); await close(); }
});

test('新建框：模板还没读完就打好名字回车，读完自己建；回车后又改了名字就等再按；建好的已在左栏时不再写「正在建」', ui, async () => {
  const { page, close } = await setup(r => r.fulfill({ json: {} }));
  try {
    let give; const hold = () => new Promise(ok => { give = ok; });
    let wait = hold();
    await page.route('**/api/templates', async r => { await wait; await r.continue(); });
    await page.click('#addroot'); await page.fill('#ask-name', '手快'); await page.press('#ask-name', 'Enter');
    assert.equal(await page.$eval('#ask', d => d.open), true);
    give();
    await page.waitForFunction(() => !document.getElementById('ask').open);
    await page.waitForSelector('.node:has-text("手快")');
    wait = hold();
    await page.click('#addroot'); await page.fill('#ask-name', '改'); await page.press('#ask-name', 'Enter'); await page.fill('#ask-name', '改过的');
    give();
    await page.waitForFunction(() => !document.getElementById('ask-yes').disabled);
    assert.equal(await page.$eval('#ask', d => d.open), true, '改过名字的等用户再按');
    // 接口的回音晚到，左栏先有了
    let back; const late = new Promise(ok => { back = ok; });
    await page.route('**/api/tree/add', async r => { const response = await r.fetch(); await late; await r.fulfill({ response }); });
    await page.click('#ask-yes');
    await page.waitForSelector('.node:has-text("改过的")');
    assert.equal(await page.locator('.making').count(), 0);
    back();
    await page.waitForFunction(() => document.getElementById('where').innerText.includes('改过的'));
  } finally { await close(); }
});

test('又有更新又离线：右上角只写「离线」；离线刚建的空对话不说「还没有记录」', ui, async () => {
  const { page, close } = await setup(r => r.fulfill({ json: {} }));
  try {
    const shown = () => page.$eval('#desk-refresh', b => { b.className = 'drefresh dirty'; const a = b.innerText.trim(); b.className = 'drefresh dirty offline'; const c = b.innerText.trim(); return [a, c]; });
    assert.deepEqual(await shown(), ['有更新', '离线']);
  } finally { await close(); }
  const srv = await chatPageServer(), page2 = await browser.newPage();
  try {
    const say = async id => { await page2.goto(`${srv.base}/term/chat?id=${id}`); await page2.waitForFunction(() => window.catboxHolding); return page2.evaluate(() => { document.documentElement.toggleAttribute('data-offline', true); document.getElementById('log').replaceChildren(); return getComputedStyle(document.getElementById('log'), '::before').content; }); };
    assert.match(await say('local-1'), /新对话/); assert.match(await say('x'), /还没有这段的记录/);
  } finally { await page2.close(); srv.close(); }
});

test('待办页开着不动：「几秒前」跟着时间走', ui, async () => {
  const box = await shellBox([]), page = await browser.newPage();
  try {
    const dir = path.join(box.top, 'nest', '.catbox'), at = Date.now();
    await mkdir(dir, { recursive: true }); await writeFile(path.join(dir, 'todos.json'), JSON.stringify({ items: [{ id: 't1', text: '买牛奶', status: 'todo', at }] }));
    await page.clock.install({ time: at + 2000 });
    await page.goto(`${box.base}/raw/catbox/tabs/dev/index.html?id=catbox&view=todo&lang=zh`);
    await page.waitForSelector('text=秒前');
    await page.evaluate(() => { window.row = document.querySelector('[data-ago]'); });
    await page.clock.runFor(65000);
    assert.match(await page.evaluate(() => window.row.textContent), /1 分钟前/);
  } finally { await page.close(); await box.close(); }
});
