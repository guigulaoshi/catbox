// 文件预览的边角：带行号的路径、文件夹、没权限、没后缀的二进制、音视频，各说各的；对话回复里的相对路径能点开
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCatbox } from '../server.mjs';
import { chatPageServer, openBrowser } from './_browser.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const browser = await openBrowser();
test.after(() => browser?.close());

test('读文件：「文件:行:列」认得、真有这个名字的照原样；文件夹、没权限、二进制、音视频各说各的', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-kinds-')), home = path.join(top, 'home'), dir = path.join(top, 'a');
  await mkdir(path.join(dir, '.catbox'), { recursive: true }); await mkdir(path.join(dir, 'sub')); await mkdir(home);
  await writeFile(path.join(dir, '.catbox', 'chat.json'), JSON.stringify({ id: 'a', name: '甲' }));
  await writeFile(path.join(home, 'roots.json'), JSON.stringify([{ id: 'a', dir }]));
  await writeFile(path.join(dir, 'r.md'), '一\n二\n三\n'); await writeFile(path.join(dir, 'bin'), Buffer.from([1, 0, 2, 0, 3])); await writeFile(path.join(dir, 'NOTES'), '普通文字');
  await writeFile(path.join(dir, 'u16'), Buffer.from('\ufeff中文', 'utf16le')); await writeFile(path.join(dir, 's.mp3'), 'x'); await writeFile(path.join(dir, 'v.mp4'), 'x'); await writeFile(path.join(dir, 'no.txt'), 'x');
  const box = createCatbox({ home, selfDir: plat, catboxDir: path.join(top, 'nest'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const read = async f => { const r = await fetch(`http://127.0.0.1:${box.server.address().port}/api/file/read?path=${encodeURIComponent(path.join(dir, f))}`); return { status: r.status, ...await r.json() }; };
  try {
    for (const [f, lines] of [['r.md:2', [2, 2]], ['r.md:2:5', [2, 2]], ['r.md:1-3', [1, 3]], ['r.md#L3', [3, 3]], ['r.md', null]]) { const j = await read(f); assert.deepEqual([j.status, j.name, j.lines], [200, 'r.md', lines], f); }
    if (process.platform !== 'win32') { await writeFile(path.join(dir, 'x:3'), '真叫这个名'); const j = await read('x:3'); assert.deepEqual([j.name, j.lines], ['x:3', null]); }
    assert.equal((await read('nope.md:3')).status, 404);
    assert.equal((await read('sub')).kind, 'dir');
    assert.deepEqual(await Promise.all(['bin', 'NOTES', 'u16', 's.mp3', 'v.mp4'].map(async f => (await read(f)).kind)), ['binary', 'code', 'code', 'audio', 'video']);
    if (process.platform !== 'win32' && process.getuid?.() !== 0) { await chmod(path.join(dir, 'no.txt'), 0); assert.equal((await read('no.txt')).status, 403); }
  } finally { box.server.closeAllConnections?.(); await new Promise(r => box.server.close(r)); await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
});

test('回复里的相对路径变成能点的，接到对话目录上；网址、锚点、普通词不动；弹窗标题只写文件名', { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const text = '[甲](./report.md) [乙](../素材/代码.py:12:3) [丙](a/b.txt#L4) [站](example.com/x.html) [词](某物) [锚](#top) [网](https://a.example/x.md) [绝对](/tmp/深/z.md:7)';
  const srv = await chatPageServer(async (req, res, p) => {
    if (p === '/term/api/open') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{"kind":"chat"}'); }
    if (p === '/term/api/agent/stream') { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write(`data: ${JSON.stringify({ op: 'reset', items: [{ k: 'ai', text, at: Date.now() }], phase: 'idle', now: Date.now() })}\n\n`); return; }
  });
  const page = await browser.newPage({ viewport: { width: 390, height: 800 } });
  try {
    // 装在框里，像外壳那样给出对话目录、收弹窗
    await page.route('**/outer', r => r.fulfill({ contentType: 'text/html', body: '<script>got = []; catboxDirOf = id => (id === "k" ? "/home/me/chats/k" : ""); addEventListener("message", e => { if (e.data?.catbox === "popup") got.push([e.data.title, new URL(e.data.url, location.origin).searchParams.get("path")]); });</script><iframe src="/term/chat?id=k" style="width:390px;height:780px"></iframe>' }));
    await page.goto(`${srv.base}/outer`);
    const f = page.frames().find(x => x.parentFrame());
    await f.waitForSelector('#log a.filelink');
    assert.deepEqual(await f.$$eval('#log a.filelink', as => as.map(a => a.textContent)), ['甲', '乙', '丙', '绝对']);
    for (const t of ['甲', '乙', '丙', '绝对']) await f.click(`#log a.filelink:has-text("${t}")`);
    await page.waitForFunction(() => got.length === 4);
    assert.deepEqual(await page.evaluate(() => got), [['report.md', '/home/me/chats/k/report.md'], ['代码.py', '/home/me/chats/素材/代码.py:12:3'], ['b.txt', '/home/me/chats/k/a/b.txt#L4'], ['z.md', '/tmp/深/z.md:7']]);
  } finally { await page.close(); srv.close(); }
});

test('Windows 路径：反斜杠后面的点、下划线不被当转义吃掉；带空格的（绝对、相对、带行号）也成链接；Mac 上的 \\_ 照当转义', { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const text = ['[甲](C:\\Users\\me\\.notes\\_b.md)', '[乙](sub\\_b.md)', '[丙](C:\\a dir\\b.md:12)', '[丁](C:/a dir/b.md:7)', '[戊](a dir\\b.md)', '[己](素材 一/稿.md:3)', '[站](https://a.example/x "标 题.md")'].join('\n\n');
  const srv = await chatPageServer(async (req, res, p) => {
    if (p === '/term/api/open') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{"kind":"chat"}'); }
    if (p === '/term/api/agent/stream') { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write(`data: ${JSON.stringify({ op: 'reset', items: [{ k: 'ai', text, at: Date.now() }], phase: 'idle', now: Date.now() })}\n\n`); return; }
  });
  const page = await browser.newPage({ viewport: { width: 390, height: 900 } });
  try {
    let dir = 'D:/chats/k';
    await page.route('**/outer', r => r.fulfill({ contentType: 'text/html', body: `<script>got = []; dir = ${JSON.stringify(dir)}; catboxDirOf = () => dir; addEventListener("message", e => { if (e.data?.catbox === "popup") got.push(new URL(e.data.url, location.origin).searchParams.get("path")); });</script><iframe src="/term/chat?id=k" style="width:390px;height:880px"></iframe>` }));
    await page.goto(`${srv.base}/outer`);
    const f = page.frames().find(x => x.parentFrame());
    await f.waitForSelector('#log a.filelink');
    assert.deepEqual(await f.$$eval('#log a.filelink', as => as.map(a => a.textContent)), ['甲', '乙', '丙', '丁', '戊', '己']);
    for (const t of ['甲', '乙', '丙', '丁', '戊', '己']) await f.click(`#log a.filelink:has-text("${t}")`);
    await page.waitForFunction(() => got.length === 6);
    assert.deepEqual(await page.evaluate(() => got.splice(0)), ['C:\\Users\\me\\.notes\\_b.md', 'D:/chats/k/sub/_b.md', 'C:\\a dir\\b.md:12', 'C:/a dir/b.md:7', 'D:/chats/k/a dir/b.md', 'D:/chats/k/素材 一/稿.md:3']);
    await page.evaluate(() => { dir = '/home/me/k'; });
    await f.click('#log a.filelink:has-text("乙")'); await page.waitForFunction(() => got.length === 1);
    assert.deepEqual(await page.evaluate(() => got), ['/home/me/k/sub_b.md']);
  } finally { await page.close(); srv.close(); }
});
