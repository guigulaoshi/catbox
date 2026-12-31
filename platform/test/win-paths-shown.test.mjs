// Windows 的路径是反斜杠：只显示文件名的地方按两种斜杠切，不把整条路径显示出来
// （Codex 改文件那一步「改 a.js」、「进行中」页没人认领的进程标题）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { codexItem } from '../lib/agent/drivers/codex.mjs';
import { openBrowser } from './_browser.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const browser = await openBrowser();
test.after(() => browser?.close());

test('Codex 改文件那一步：Windows 路径也只写文件名', () => {
  assert.equal(codexItem({ type: 'fileChange', changes: [{ path: 'C:\\Users\\u\\proj\\app.js' }, { path: '/w/b.css' }] }).label, '改 app.js、b.css');
});

test('Codex 跑命令那一步：Windows 上包的那层 PowerShell / cmd 去掉，只写真正跑的命令', () => {
  const ps = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
  assert.equal(codexItem({ type: 'commandExecution', command: `"${ps}" -Command "Get-ChildItem -Force"` }).label, '跑命令 Get-ChildItem -Force');
  assert.equal(codexItem({ type: 'commandExecution', command: `"${ps}" -NoProfile -ExecutionPolicy Bypass -Command 'git status'` }).label, '跑命令 git status');
  assert.equal(codexItem({ type: 'commandExecution', command: 'pwsh.exe -c "npm test"' }).label, '跑命令 npm test');
  assert.equal(codexItem({ type: 'commandExecution', command: 'C:\\Windows\\system32\\cmd.exe /c "dir /b"' }).label, '跑命令 dir /b');
  assert.equal(codexItem({ type: 'commandExecution', command: "/bin/zsh -lc 'ls -la'" }).label, '跑命令 ls -la');
});

test('「进行中」页没人认领的进程：Windows 上的命令路径只显示程序名', { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' }, async () => {
  const types = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml' };
  const runs = { runs: [], orphans: [{ pid: 4242, cmd: 'C:\\Program Files\\nodejs\\node.exe server.js', cwd: 'C:\\Users\\u\\proj', mb: 40, since: Date.now() - 60000, family: [] }] };
  const server = http.createServer(async (req, res) => {
    const p = new URL(req.url, 'http://x').pathname;
    if (p === '/api/runs') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify(runs)); }
    if (p.startsWith('/api/')) { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{}'); }
    let file = '';
    if (p.startsWith('/raw/catbox/')) file = path.join(plat, decodeURIComponent(p.slice(12)));
    else if (p === '/i18n.js') file = path.join(plat, 'web/i18n.js');
    else if (p === '/loading.svg') file = path.join(plat, 'web/loading.svg');
    else if (p === '/theme.css') { res.writeHead(200, { 'Content-Type': 'text/css' }); return res.end(''); }
    const body = file && await readFile(file).catch(() => null);
    if (!body) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    res.end(body);
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
  try {
    await page.goto(`http://127.0.0.1:${server.address().port}/raw/catbox/tabs/dev/index.html?id=catbox&view=procs`);
    await page.waitForFunction(() => /没人认领/.test(document.body.innerText));
    const text = await page.evaluate(() => document.body.innerText);
    assert.match(text, /node\.exe server\.js/);
    assert.doesNotMatch(text, /Program Files\\nodejs/, '不显示整条程序路径');
  } finally { await page.close(); server.close(); }
});
