// 新手引导的界面：猫窝里的清单（空对话在欢迎词下、聊起来收成一条）、左栏底下的一句用法、换 Agent 时说会接着、待办各组的说明
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCatbox } from '../server.mjs';
import { chatPageServer, openBrowser, phonePage } from './_browser.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const browser = await openBrowser();
test.after(() => browser?.close());
const skip = browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）';
const json = (res, data, status = 200) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(data)); };

test('猫窝的清单：点哪步去哪，做完打勾；聊起来收成一条、点开还在；「不用了」没存上能再点；别的对话没有', { skip }, async () => {
  const done = new Set(['agent']); let push, off = false, offFails = true;
  const view = () => ({ show: !off, steps: ['agent', 'chat', 'phone', 'backup'].map(id => ({ id, done: done.has(id) })) });
  const srv = await chatPageServer((req, res, p) => {
    if (p === '/api/start') { if (req.method === 'POST') { if (offFails) { offFails = false; return json(res, {}, 500); } off = true; } return json(res, view()); }
    if (p === '/api/tree') return json(res, { nodes: [{ id: 'm', template: 'media' }] });
    if (p === '/term/api/open') return json(res, { kind: 'chat' });
    if (p === '/term/api/agent/stream') { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); push = items => res.write(`data: ${JSON.stringify({ op: 'reset', items, phase: 'idle', now: Date.now() })}\n\n`); push([]); }
  });
  const page = await browser.newPage({ viewport: { width: 360, height: 720 } }); page.setDefaultTimeout(8000);
  try {
    await page.goto(`${srv.base}/term/chat?id=catbox&lang=zh`); const card = page.locator('.welcome .start');
    await card.locator('li').nth(3).waitFor(); assert.equal(await card.locator('li.done').count(), 1); assert.deepEqual(await card.locator('li button').allTextContents(), ['建第一段对话', '连上手机', '选备份放哪']);
    assert.equal(await page.getAttribute('#text', 'placeholder') || '', '', '连着时输入框里不写提示');
    await page.evaluate(() => { window.told = []; addEventListener('message', e => { if (e.data?.catbox) window.told.push(e.data); }); });
    for (const name of ['建第一段对话', '连上手机', '选备份放哪']) await card.getByRole('button', { name }).click();
    await page.waitForFunction(() => window.told.some(x => x.at === 'sec-backup'));
    assert.deepEqual(await page.evaluate(() => window.told.filter(x => /new-chat|open-settings/.test(x.catbox))), [{ catbox: 'new-chat', template: '' }, { catbox: 'open-settings', tab: 'conn', at: 'sec-devices' }, { catbox: 'open-settings', tab: 'conn', at: 'sec-backup' }]);
    done.add('chat'); await page.evaluate(() => dispatchEvent(new Event('focus'))); await page.waitForFunction(() => document.querySelectorAll('.welcome .start li.done').length === 2);
    push([{ k: 'me', text: '你好', at: Date.now() }]); const bar = page.locator('#startbar');
    await bar.getByRole('button', { name: /开始用猫窝/ }).waitFor(); assert.equal(await bar.locator('.start-more small').innerText(), '还差 2 步'); assert.equal(await bar.locator('li').count(), 0);
    await bar.locator('.start-more').click(); assert.equal(await bar.locator('li').count(), 4);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await bar.locator('.start-off').click(); await bar.getByText('没连上，再点一次').click(); await bar.waitFor({ state: 'hidden' });
    off = false; await page.goto(`${srv.base}/term/chat?id=m&lang=zh`); await page.locator('.welcome').waitFor(); assert.equal(await page.locator('.start').count(), 0);
  } finally { await page.close(); srv.close(); }
});

test('左栏底下一句用法：有了对话才说；手机说长按、电脑说右键；开过菜单、点过「知道了」不再说；待办各组有说明', { skip }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-guide-')), home = path.join(top, 'runtime'), nest = path.join(top, 'chats', '猫窝');
  await mkdir(home, { recursive: true }); await mkdir(path.join(nest, '.catbox'), { recursive: true });
  const now = Date.now(), base0 = { status: 'todo', done: false, images: [], at: now };
  await writeFile(path.join(nest, '.catbox', 'todos.json'), JSON.stringify({ items: [{ id: 'a', text: '浇花', ...base0 }, { id: 'b', text: '买什么', kind: 'triage', ...base0 }, { id: 'c', text: '到货了', kind: 'fyi', ...base0 }, { id: 'd', text: '等回信', ...base0, status: 'waiting', waitUntil: now + 3 * 864e5 }] }));
  const box = createCatbox({ home, selfDir: plat, catboxDir: nest, chatsDir: path.join(top, 'chats'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r)); const base = `http://127.0.0.1:${box.server.address().port}`;
  const desk = await browser.newPage({ viewport: { width: 1200, height: 800 } }), phone = await phonePage(browser); for (const p of [desk, phone]) p.setDefaultTimeout(8000);
  try {
    await desk.goto(`${base}/?lang=zh#catbox`); await desk.locator('.addroot').waitFor(); assert.equal(await desk.locator('#lefttip').isVisible(), false, '还没有对话，不说');
    await fetch(`${base}/api/tree/add`, { method: 'POST', headers: { 'X-Catbox': '1', 'Content-Type': 'application/json' }, body: JSON.stringify({ name: '甲' }) });
    await desk.locator('#lefttip', { hasText: '右键点对话名' }).waitFor();
    await desk.locator('.node', { hasText: '甲' }).click({ button: 'right' }); await desk.locator('#menu').waitFor(); assert.equal(await desk.locator('#lefttip').isVisible(), false, '自己开过菜单就不用说了');
    // 有对话在后台干活：说光和闪是什么
    await desk.route('**/api/tree', async r => { const res = await r.fetch(), j = await res.json(); for (const n of j.nodes) if (n.id !== 'catbox') n.bg = true; await r.fulfill({ response: res, json: j }); }); await desk.reload(); await desk.locator('#lefttip', { hasText: '一闪一闪' }).waitFor();
    await desk.getByRole('button', { name: '知道了' }).click(); assert.equal(await desk.locator('#lefttip').isVisible(), false);
    await desk.reload(); await desk.locator('.node', { hasText: '甲' }).waitFor(); assert.equal(await desk.locator('#lefttip').isVisible(), false, '刷新也不再说');
    await phone.goto(`${base}/?lang=en#catbox`); await phone.waitForFunction(() => /Long-press a chat/.test(document.getElementById('lefttip')?.textContent));
    await desk.goto(`${base}/raw/catbox/tabs/dev/index.html?id=catbox&view=todo&lang=zh`); await desk.locator('.need-sec .gwhy').waitFor();
    assert.deepEqual(await desk.locator('.gwhy').allTextContents(), ['等你拍板或回答，定了才接着做', '看一眼就行，不用做什么', '还没开始做的，勾上点「执行」就交给 Agent', '你处理过了，在等对方回；到期没了结会转成待议']);
  } finally { await desk.close(); await phone.context().close(); box.tokens.close(); box.server.closeAllConnections?.(); box.server.close(); await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
});

test('换 Agent：聊过以后第一次点开说会接着刚才的进度，再点开不说；没聊过的不说', { skip }, async () => {
  let push; const srv = await chatPageServer((req, res, p) => {
    if (p === '/term/api/open') return json(res, { kind: 'chat' });
    if (p === '/term/api/agent/stream') { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); push = items => res.write(`data: ${JSON.stringify({ op: 'reset', items, phase: 'idle', now: Date.now() })}\n\n`); push([]); }
  });
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }), page = await ctx.newPage(); page.setDefaultTimeout(8000);
  try {
    await page.goto(`${srv.base}/term/chat?id=x&phone=1&lang=zh`); await page.waitForSelector('#text');
    await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', { source: window.parent, data: { catbox: 'tune', agent: 'claude', model: 'c1', effort: 'medium', tunes: {}, models: [['claude', 'Claude', 'c1'], ['codex', 'Codex', 'x1']].map(([agent, group, model]) => ({ agent, group, model, name: model, efforts: ['medium'] })) } })));
    const look = async () => { await page.click('#mmodel'); await page.locator('.mpicker .mp-foot').waitFor(); const said = await page.locator('.mp-tip').count(); await page.locator('.mp-foot .mp-btn').first().click(); await page.locator('.mpicker .mp-foot').waitFor({ state: 'hidden' }); return said; };
    await page.waitForSelector('#mmodel:not([hidden])'); assert.equal(await look(), 0, '还没聊过');
    push([{ k: 'me', text: '你好', at: Date.now() }]); await page.locator('.row.me').waitFor(); assert.equal(await look(), 1); assert.equal(await look(), 0);
  } finally { await ctx.close(); srv.close(); }
});
