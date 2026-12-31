// Agent 起不来说人话；没装 Agent 时「再查一次」点了看得见在查；设置在别处改了，这边开着的页面跟着换
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CRASHED, exitWhy, explainError, OLD_CLI } from '../lib/agent/plain.mjs';
import { createCatbox } from '../server.mjs';
import { chatPageServer, openBrowser } from './_browser.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const browser = await openBrowser();
const ui = { skip: browser ? false : '这台机器没装 Playwright（装：node platform/bin/tools.mjs install playwright）' };
test.after(() => browser?.close());

test('Agent 自己退出：堆栈、不认得的参数不露原文；认得出的（没登录、额度）照旧说清；普通一句话照给', () => {
  assert.equal(exitWhy({ code: 1, stderr: 'TypeError: boom\n    at run (/opt/x/cli.js:1:1)\n\nNode.js v26.1.0\n' }), CRASHED);
  assert.equal(exitWhy({ code: 1, stderr: "error: unknown option '--include-partial-messages'\n" }), OLD_CLI);
  assert.match(explainError(exitWhy({ code: 1, stderr: 'Error: not logged in\n    at a (/x.js:1:1)\nNode.js v26\n' }), { agent: 'Claude' }), /还没登录/);
  assert.equal(exitWhy({ code: 2, stderr: '\nneeds macOS 14\n' }), 'needs macOS 14');
  assert.equal(exitWhy({ code: 3 }), '退出码 3');
  assert.equal(exitWhy({ error: '找不到命令 x' }), '找不到命令 x');
  for (const s of [CRASHED, OLD_CLI]) assert.equal(explainError(s), s, '再过一遍不变样');
});

test('没装 Agent：点「装好了，再查一次」当场转圈；还是没有就写明；装好了接上', ui, async () => {
  let has = false, asked = 0;
  const srv = await chatPageServer(async (req, res, p) => {
    if (p === '/term/api/open') { asked++; res.writeHead(has ? 200 : 503, { 'Content-Type': 'application/json' }); return res.end(has ? '{"kind":"chat"}' : '{"noAgent":true}'); }
    if (p === '/term/api/agent/stream') { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write(`data: ${JSON.stringify({ op: 'reset', items: [], phase: 'idle', now: Date.now() })}\n\n`); return; }
  });
  const page = await browser.newPage({ viewport: { width: 390, height: 800 } });
  try {
    await page.goto(`${srv.base}/term/chat?id=a`);
    await page.waitForSelector('#cover .covercmd');
    const n = asked;
    await page.evaluate(() => document.querySelector('#cover button:not(.covercopy)').click());
    assert.equal(await page.$eval('#cover > button', b => b.getAttribute('aria-busy')), 'true', '点了当场转圈');
    await page.waitForFunction(() => document.querySelector('#cover > button').textContent === '还是没找到，再查一次' && !document.querySelector('#cover > button').disabled);
    assert.ok(asked > n, '真去查了');
    has = true;
    await page.click('#cover > button');
    await page.waitForFunction(() => document.getElementById('cover').hidden);
  } finally { await page.close(); srv.close(); }
});

test('设置 › Agent：在另一处改了，这边开着的跟着换', ui, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-agsync-')), home = path.join(top, 'home');
  await mkdir(home, { recursive: true });
  await writeFile(path.join(home, 'roots.json'), '[]');
  const box = createCatbox({ home, selfDir: plat, catboxDir: path.join(top, 'nest'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${box.server.address().port}`, page = await browser.newPage({ viewport: { width: 900, height: 900 } });
  try {
    await page.goto(`${base}/raw/catbox/tabs/settings/index.html?lang=zh`);
    await page.click('#subtabs > :nth-child(2)');
    await page.waitForSelector('#limit-modes .pill');
    assert.equal(await page.$eval('#askact', c => c.checked), false);
    const r = await fetch(`${base}/api/agents`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' }, body: JSON.stringify({ askBeforeAct: true }) });
    assert.equal(r.status, 200);
    await page.waitForFunction(() => document.getElementById('askact').checked);
  } finally { await page.close(); box.server.closeAllConnections?.(); await new Promise(r => box.server.close(r)); await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
});
