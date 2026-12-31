// Agent 这一轮给右栏加了一页：做完时对话里留一行「新页面：名字」，点了切到右栏那一页（不自动切）；点回复里那份网页文件的链接也去那一页
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAgentHost } from '../lib/agent/host.mjs';
import { createCatbox } from '../server.mjs';
import { chatPageServer, openBrowser } from './_browser.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const browser = await openBrowser();
test.after(() => browser?.close());
const skip = browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）';
const gone = dir => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });

test('一轮里多出一页才留一行；文件没生成的、原来就有的不提；重开还在', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-new-page-')), meta = path.join(top, '.catbox', 'chat.json');
  try {
    await mkdir(path.dirname(meta), { recursive: true });
    const tabs = async list => { await writeFile(meta, JSON.stringify({ id: 'one', tabs: list })); };
    const old = { id: 'old', name: '老页', url: 'http://127.0.0.1:1/' }, card = { id: 'card', name: '食谱', file: 'card.html' };
    await tabs([old]);
    let out;
    const mk = (opts, emit) => { out = emit; return { kind: 'acp', id: () => opts.resume || 'nat-p1', async start() {}, async history() { return []; }, send() { emit({ t: 'turn', phase: 'run' }); }, answer() { return false; }, interrupt() {}, close() {} }; };
    const host = createAgentHost({ runtimeDir: top, archiveDir: path.join(top, 'history'), drivers: { antigravity: mk }, version: async () => '' });
    const spec = { cwd: top, spec: { agent: 'antigravity', resume: 'nat-p1' } }, pages = s => s.snapshot().items.filter(x => x.page).map(x => x.page);
    const s = await host.open('one', spec);
    s.send('做个食谱页');
    await tabs([old, card]);
    out({ t: 'turn', phase: 'done' });
    assert.deepEqual(pages(s), [], '文件还没生成');
    await tabs([old]);
    s.send('接着做');
    await writeFile(path.join(top, 'card.html'), '<p>食谱</p>'); await tabs([old, card]);
    out({ t: 'ai', text: '做好了' });
    out({ t: 'turn', phase: 'done' });
    assert.deepEqual(s.snapshot().items.at(-1).text, '新页面：食谱');
    s.send('改一下颜色'); out({ t: 'turn', phase: 'done' });
    assert.deepEqual(pages(s), ['食谱'], '只提一次');
    host.close('one'); await host.flush();
    assert.deepEqual(pages(await host.open('one', spec)), ['食谱']);
    host.closeAll();
  } finally { await gone(top); }
});

test('对话页：那一行点了报给外壳去那一页；垫在回复后面不挡快捷回复；英文界面有英文', { skip }, async () => {
  const srv = await chatPageServer(async (req, res, p) => {
    if (p === '/term/api/open') { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ kind: 'chat' })); }
    if (p === '/term/api/agent/stream') { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write(`data: ${JSON.stringify({ op: 'reset', phase: 'idle', now: Date.now(), items: [{ k: 'ai', at: 1, text: '选哪个？\n\n1. 红（推荐）\n2. 蓝' }, { k: 'note', at: 2, text: '新页面：食谱', page: '食谱' }] })}\n\n`); }
  });
  const page = await browser.newPage();
  try {
    await page.goto(`${srv.base}/term/chat?id=x&lang=en`);
    await page.waitForSelector('.pagelink');
    assert.match(await page.locator('.note', { has: page.locator('.pagelink') }).innerText(), /^New page:\s*食谱$/);
    assert.ok(await page.locator('.aibody .qopt').count() >= 2, '新页面行垫在回复后面，不挡正文里的内联快捷回复');
    assert.ok(await page.locator('.qreplies .qsend').count() === 1);
    await page.evaluate(() => addEventListener('message', e => { if (e.data?.catbox === 'go') window.__go = e.data; }));
    await page.click('.pagelink');
    await page.waitForFunction(() => window.__go);
    assert.deepEqual(await page.evaluate(() => window.__go), { catbox: 'go', id: 'x', tab: '食谱' });
  } finally { await page.close(); srv.close(); }
});

test('外壳：点那一行、点回复里的文件链接，右栏都切到那一页；别的文件照旧弹预览', { skip }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-page-go-')), home = path.join(top, 'home'), proj = path.join(top, 'demo');
  await mkdir(home, { recursive: true }); await mkdir(path.join(proj, '.catbox'), { recursive: true });
  await writeFile(path.join(proj, 'card.html'), '<!doctype html><p>食谱卡</p>'); await writeFile(path.join(proj, 'a.md'), '# 笔记');
  await writeFile(path.join(home, 'roots.json'), JSON.stringify([{ id: 'demo', dir: proj }]));
  await writeFile(path.join(proj, '.catbox', 'chat.json'), JSON.stringify({ id: 'demo', name: '演示', tabs: [{ id: 'card', name: '食谱', file: 'card.html' }] }));
  const box = createCatbox({ home, selfDir: plat, catboxDir: path.join(top, 'nest'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  try {
    await page.route('**/term/chat?*', r => r.fulfill({ contentType: 'text/html', body: '<p>对话</p>' }));
    await page.goto(`http://127.0.0.1:${box.server.address().port}/`);
    await page.click('.node[data-id="demo"] button.name');
    await page.waitForSelector('#talks iframe[data-ready="1"]:not([data-off])[src*="id=demo"]');
    const send = m => page.evaluate(x => { const f = document.querySelector('#talks iframe:not([data-off])'), s = f.contentDocument.createElement('script'); s.textContent = `parent.postMessage(${JSON.stringify(x)}, '*')`; f.contentDocument.body.append(s); }, m);
    const on = () => page.locator('#tabs [aria-selected="true"]').innerText();
    const away = async () => { await page.locator('#tabs button', { hasText: '系统' }).click(); assert.equal((await on()).trim(), '系统'); };
    const arrive = () => page.waitForFunction(() => document.querySelector('#tabs [aria-selected="true"]')?.textContent.includes('食谱'));
    const file = p => `/raw/catbox/tabs/file/index.html?path=${encodeURIComponent(p)}`;
    for (const m of [{ catbox: 'go', id: 'demo', tab: '食谱' }, { catbox: 'popup', title: 'card', url: file(path.join(proj, 'card.html')) }, { catbox: 'popup', out: true, title: 'card', url: '/raw/demo/card.html' }]) {
      await away(); await send(m); await arrive();
      assert.equal(await page.evaluate(() => document.getElementById('popup').open), false);
    }
    await send({ catbox: 'popup', title: '笔记', url: file(path.join(proj, 'a.md')) });
    await page.waitForFunction(() => document.getElementById('popup').open);
  } finally { await page.close(); box.server.closeAllConnections?.(); box.server.close(); await gone(top); }
});
