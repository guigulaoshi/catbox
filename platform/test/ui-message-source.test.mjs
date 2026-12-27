// 外壳只认自己的框直接发来的「开弹窗 / 切对话 / 填草稿」：右栏页里再嵌的外站框借 window.top 发来的不理
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCatbox } from '../server.mjs';
import { openBrowser } from './_browser.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const browser = await openBrowser();
test.after(() => browser?.close());

test('外壳收消息看来源：直接嵌的框能开弹窗，框里再嵌的框不能', { skip: browser ? false : '这台机器没装 Playwright' }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-msgsrc-'));
  const home = path.join(top, 'home');
  await mkdir(home, { recursive: true });
  await writeFile(path.join(home, 'roots.json'), '[]');
  const box = createCatbox({ home, selfDir: plat, catboxDir: path.join(top, 'nest'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${box.server.address().port}`;
  const page = await browser.newPage();
  await page.route('**/inner.html', r => r.fulfill({ contentType: 'text/html', body: '<script>window.top.postMessage({ catbox: "popup", title: "x", url: "/loading.css" }, "*")</script>' }));
  await page.route('**/outer.html', r => r.fulfill({ contentType: 'text/html', body: '<iframe src="/inner.html"></iframe>' }));
  await page.route('**/direct.html', r => r.fulfill({ contentType: 'text/html', body: '<script>window.parent.postMessage({ catbox: "popup", title: "y", url: "/loading.css" }, "*")</script>' }));
  try {
    await page.goto(base);
    await page.waitForSelector('#home');
    const add = src => page.evaluate(s => new Promise(r => { const f = document.createElement('iframe'); f.src = s; f.onload = r; document.body.append(f); }), src);
    // 探针：外壳自己发一条消息，等它到了，说明框里早先发来的消息都已经交给外壳处理过（同一队列、按先后送）
    const probe = () => page.evaluate(() => new Promise(r => { addEventListener('message', function h(e) { if (e.data?.probe) { removeEventListener('message', h); r(); } }); postMessage({ probe: 1 }, '*'); }));
    await add('/outer.html');
    await probe();
    assert.equal(await page.$('#popup[open]'), null, '框里再嵌的框发来的不开弹窗');
    await add('/direct.html');
    await page.waitForSelector('#popup[open]');
  } finally {
    await page.close();
    await new Promise(r => box.server.close(r));
    await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});
