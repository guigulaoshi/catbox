// 同源多标签页共享 1 条 /api/events SSE 长连接：Web Locks 选主 + BroadcastChannel 广播，主标签页关闭后由其他标签页自动接管
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openBrowser } from './_browser.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const browser = await openBrowser();
after(() => browser?.close());

const until = async (ok, what, timeout = 10000) => { for (const end = Date.now() + timeout; !(await ok());) { if (Date.now() > end) assert.fail(`等不到：${what}`); await new Promise(r => setTimeout(r, 20)); } };

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json' };

async function shellServer() {
  const sseClients = new Set();
  let treeHits = 0;
  let treeVersion = 1;
  const server = http.createServer(async (req, res) => {
    const p = new URL(req.url, 'http://127.0.0.1').pathname;
    if (p === '/api/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
      res.write(': ok\n\n');
      sseClients.add(res);
      req.on('close', () => sseClients.delete(res));
      return;
    }
    if (p === '/api/tree') {
      treeHits++;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ nodes: [{ id: 'catbox', name: `猫窝v${treeVersion}`, template: 'platform', tabs: [], children: [] }], archived: [], hidden: [] }));
    }
    if (p === '/api/theme') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ tone: 'light', lang: 'zh', hideHidden: false })); }
    if (p === '/api/ping') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ ok: true })); }
    if (p === '/api/sync/status') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ ok: true, pending: 0 })); }
    if (p === '/api/dev/triage') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ count: 0, items: [] })); }
    if (p === '/theme.css') { res.writeHead(200, { 'Content-Type': 'text/css' }); return res.end(''); }
    if (p.startsWith('/api/') || p.startsWith('/term/')) { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{}'); }
    const file = path.join(plat, 'web', p === '/' ? 'shell.html' : p.slice(1));
    const data = await readFile(file).catch(() => null);
    if (!data) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
    res.end(data);
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  return {
    base: `http://127.0.0.1:${port}`,
    sseCount: () => sseClients.size,
    treeHits: () => treeHits,
    pushTree: v => { treeVersion = v; for (const c of sseClients) c.write(`event: tree\ndata: {}\n\n`); },
    close: () => { for (const c of sseClients) c.end(); server.close(); },
  };
}

test('同源打开 3 个外壳标签页只占 1 条 /api/events 连接，事件广播到全部标签页，主标签页关闭后自动接管', { skip: browser ? false : '这台机器没装 Playwright' }, async () => {
  const srv = await shellServer();
  const ctx = await browser.newContext({ viewport: { width: 1200, height: 800 } });
  const pages = [];
  try {
    for (let i = 0; i < 3; i++) {
      const p = await ctx.newPage();
      pages.push(p);
      await p.goto(`${srv.base}/?lang=zh`);
      await p.waitForFunction(() => document.body.textContent.includes('猫窝v1'));
    }
    await until(() => srv.sseCount() === 1, '唯一 /api/events 连接');
    assert.equal(srv.sseCount(), 1, '3 个同源标签页应共享 1 条 /api/events');

    // 推送 tree 事件：全部 3 个标签页都应收到并刷新到 v2
    srv.pushTree(2);
    for (const p of pages) await p.waitForFunction(() => document.body.textContent.includes('猫窝v2'));
    assert.equal(srv.sseCount(), 1, '广播期间仍只保持 1 条 /api/events');

    // 关闭第 1 个（主）标签页：剩余标签页应自动接管并继续收到 v3
    await pages[0].close();
    await until(() => srv.sseCount() === 1, '主标签页关闭后接管 /api/events');
    srv.pushTree(3);
    for (const p of pages.slice(1)) await p.waitForFunction(() => document.body.textContent.includes('猫窝v3'));
    assert.equal(srv.sseCount(), 1, '接管后仍只保持 1 条 /api/events');
  } finally {
    await ctx.close();
    srv.close();
  }
});

test('经 /svc/<port>/ 转发的模板 iframe 隐藏（data-off）时自动断开 SSE，切回可见后自动重连', { skip: browser ? false : '这台机器没装 Playwright' }, async () => {
  const { createSvcProxy } = await import('../lib/svc-proxy.mjs');
  const svcClients = new Set();
  const svc = http.createServer((req, res) => {
    if (req.url === '/api/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
      res.write('event: tick\ndata: 1\n\n');
      svcClients.add(res);
      req.on('close', () => svcClients.delete(res));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><html><head></head><body><div id="n">0</div><script>const es=new EventSource("/api/events");es.addEventListener("tick",e=>{document.getElementById("n").textContent=e.data;});</script></body></html>');
  });
  await new Promise(r => svc.listen(0, '127.0.0.1', r));
  const svcPort = svc.address().port;
  const proxy = createSvcProxy({ allowedPorts: async () => new Set([svcPort]) });
  const front = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    if (u.pathname === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(`<!doctype html><html><body><div id="views"><iframe id="f" src="/svc/${svcPort}/"></iframe></div></body></html>`);
    }
    void proxy(req, res, u);
  });
  await new Promise(r => front.listen(0, '127.0.0.1', r));
  const ctx = await browser.newContext();
  try {
    const page = await ctx.newPage();
    await page.goto(`http://127.0.0.1:${front.address().port}/`);
    await until(() => svcClients.size === 1, '可见模板 iframe 建立 1 条 SSE');
    await page.frameLocator('#f').locator('#n').waitFor();
    await until(async () => (await page.frameLocator('#f').locator('#n').textContent()) === '1', '收到首条 SSE 事件');

    // 模拟外壳切走页签加上 data-off：隐藏后 SSE 必须断开释放同源连接池
    await page.evaluate(() => document.getElementById('f').setAttribute('data-off', ''));
    await until(() => svcClients.size === 0, '隐藏 iframe 后应断开 /svc SSE 连接');

    // 切回可见去掉 data-off：自动重建 SSE 并继续收到后续推送
    await page.evaluate(() => document.getElementById('f').removeAttribute('data-off'));
    await until(() => svcClients.size === 1, '恢复可见后应自动重连 /svc SSE');
    for (const c of svcClients) c.write('event: tick\ndata: 2\n\n');
    await until(async () => (await page.frameLocator('#f').locator('#n').textContent()) === '2', '重连后继续收到事件');
  } finally {
    await ctx.close();
    for (const c of svcClients) c.end();
    front.close();
    svc.close();
  }
});
