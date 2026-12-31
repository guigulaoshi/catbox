// 浏览器里把文件拖到没接着的地方（左栏、顶栏、对话页头上）：默认会打开这个文件、把整个 CatBox 换掉，要拦下；对话页的记录区、输入框照样收文件
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCatbox } from '../server.mjs';
import { chatPageServer, openBrowser } from './_browser.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const browser = await openBrowser();
test.after(() => browser?.close());
const skip = browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）';

// 在某个元素上模拟拖进一个文件：回 [dragover 拦没拦, drop 拦没拦]
const dropOn = (page, sel) => page.evaluate(s => {
  const el = document.querySelector(s), dt = new DataTransfer();
  dt.items.add(new File(['x'], 'a.txt', { type: 'text/plain' }));
  const fire = type => { const e = new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt }); el.dispatchEvent(e); return e.defaultPrevented; };
  return [fire('dragover'), fire('drop')];
}, sel);

test('拖文件到外壳没接着的地方（左栏、顶栏）：拦下，不把整个 App 换成这个文件', { skip }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-drop-'));
  const home = path.join(top, 'home');
  await mkdir(home, { recursive: true }); await writeFile(path.join(home, 'roots.json'), '[]');
  const box = createCatbox({ home, selfDir: plat, catboxDir: path.join(top, 'nest'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  try {
    await page.goto(`http://127.0.0.1:${box.server.address().port}/`);
    await page.waitForSelector('.addroot');
    for (const sel of ['#left', '.addroot', 'body']) assert.deepEqual(await dropOn(page, sel), [true, true], sel);
  } finally {
    await page.close();
    box.server.closeAllConnections?.(); box.server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('对话页：文件拖到头上、空白处拦下；拖到记录区照样当附件收', { skip }, async () => {
  let uploads = 0;
  const srv = await chatPageServer(async (req, res, p) => {
    if (p === '/term/api/open') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{"kind":"chat"}'); }
    if (p === '/term/api/agent/stream') { res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' }); res.write(`data: ${JSON.stringify({ op: 'reset', items: [], phase: 'idle', now: Date.now() })}\n\n`); return; }
    if (p === '/term/api/file') { uploads++; req.resume(); res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ path: '/tmp/a.txt', name: 'a.txt', kind: 'file' })); }
  });
  const page = await browser.newPage({ viewport: { width: 900, height: 700 } });
  try {
    await page.goto(`http://127.0.0.1:${srv.server.address().port}/term/chat?id=demo`);
    await page.waitForSelector('#log');
    assert.deepEqual(await dropOn(page, 'body'), [true, true], '空白处');
    // 要传的话这时已经发出来了：问一个别的接口、等它回来，前面的一定先到
    await page.evaluate(async () => { await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))); await fetch('/api/after').catch(() => {}); });
    assert.equal(uploads, 0, '空白处的不传');
    assert.deepEqual(await dropOn(page, '#log'), [true, true], '记录区');
    for (let i = 0; i < 40 && !uploads; i++) await page.waitForTimeout(50);
    assert.equal(uploads, 1, '拖到记录区的当附件传上去');
  } finally {
    await page.close();
    srv.server.closeAllConnections?.(); srv.server.close();
  }
});
