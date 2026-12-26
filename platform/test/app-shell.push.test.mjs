// 桌面外壳真跑一遍（无头、连假的本机服务）：页面自己嵌的外站照常载入、不弹浏览器；服务停着时刷新，回来了自己恢复；菜单跟界面语言走
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { playwright } from './_browser.mjs';

const plat = path.dirname(import.meta.dirname), require = createRequire(import.meta.url);
const pw = playwright();
const electronDir = [path.join(plat, 'app'), path.join(plat, '../../../platform/app')].map(d => path.join(d, 'node_modules/electron')).find(d => existsSync(path.join(d, 'index.js')));
const skip = !pw ? '没装 Playwright' : !electronDir ? '没装 Electron（cd app && npm install）' : false;
const HTML = { 'Content-Type': 'text/html; charset=utf-8' };

test('桌面外壳：嵌外站不弹浏览器、点开才弹；服务停了再回来自己恢复；菜单是界面的语言', { skip, timeout: 120000 }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-app-'));
  let app = null, srv = null;
  const serve = port => new Promise((ok, no) => {
    const s = http.createServer((q, r) => {
      if (q.url === '/go') { r.writeHead(302, { Location: 'http://out.invalid/redirected' }); return r.end(); }
      if (q.url === '/page') { r.writeHead(200, HTML); return r.end('<iframe src="http://out.invalid/embed"></iframe><iframe src="/go"></iframe><iframe srcdoc="<iframe src=http://out.invalid/nested></iframe>"></iframe><a id="a" href="http://out.invalid/click">a</a><a id="b" href="/go">b</a><a id="c" href="tel:+10000000000" target="_top">c</a><a id="d" href="mailto:a@b.example">d</a>'); }
      if (q.url === '/') { r.writeHead(200, HTML); return r.end('<html lang="en"><iframe id="f" src="/page"></iframe><h1>shell</h1>'); }
      r.writeHead(200, { 'Content-Type': 'application/json' }); r.end('{"nodes":[]}');
    });
    s.once('error', no); s.listen(port, '127.0.0.1', () => ok(s));
  });
  const stop = s => { s.closeAllConnections(); return new Promise(ok => s.close(ok)); };
  try {
    srv = await serve(0);
    const port = srv.address().port, repo = path.join(top, 'platform');
    await cp(path.join(plat, 'app'), path.join(repo, 'app'), { recursive: true, filter: f => !f.includes('node_modules') });
    // 起停服务的脚本换成空的：外壳照叫，什么也不起
    await mkdir(path.join(repo, 'bin')); await writeFile(path.join(repo, 'bin/start.mjs'), '');
    // 不碰系统浏览器：交给系统的都记下来
    await writeFile(path.join(repo, 'app/os-shell.mjs'), (await readFile(path.join(repo, 'app/os-shell.mjs'), 'utf8')).replace('export function openExternal(url, shell) {', 'export function openExternal(url, shell) {\n  (globalThis.__opened ||= []).push(url); return;'));
    app = await pw._electron.launch({ executablePath: require(electronDir), args: ['--host-resolver-rules=MAP out.invalid ~NOTFOUND', path.join(repo, 'app')], env: { ...process.env, CATBOX_HEADLESS: '1', CATBOX_PORT: String(port), CATBOX_CHAT_PORT: '1', CATBOX_APP_DATA: path.join(top, 'data'), CATBOX_HOME: path.join(top, 'home') } });
    const until = async (what, fn) => { for (const end = Date.now() + 40000; ;) { const v = await fn().catch(() => null); if (v) return v; assert.ok(Date.now() < end, what); await new Promise(r => setTimeout(r, 50)); } };
    // 都从 Electron 那头看：top 是最外层，page 是右栏那一页；evaluate 里按地址找框
    const urls = () => app.evaluate(({ BaseWindow }) => { const wc = BaseWindow.getAllWindows()[0].contentView.children[0].webContents; return wc.mainFrame.framesInSubtree.map(f => f.url); });
    const run = (at, js) => app.evaluate(({ BaseWindow }, [u, code]) => { const f = BaseWindow.getAllWindows()[0].contentView.children[0].webContents.mainFrame.framesInSubtree.find(x => (u ? x.url.endsWith(u) : !x.parent)); return f ? f.executeJavaScript(code, true) : null; }, [at, js]);
    const opened = () => app.evaluate(() => globalThis.__opened || []);
    await until('右栏的页载入了', () => run('/page', "!!document.getElementById('d')"));
    // 三个嵌着的框都走到头（外站不存在，落在出错页）
    await until('嵌着的框都试过了', async () => (await urls()).filter(u => u.includes('chrome-error') || u.includes('out.invalid')).length >= 3);
    assert.deepEqual(await opened(), [], '没人点就不弹浏览器');
    const click = id => run('/page', `document.getElementById('${id}').click()`);
    await click('a');
    await until('点开的外链交给系统', async () => (await opened()).length === 1);
    await click('b');
    await until('转到外站的链接交给系统', async () => (await opened()).length === 2);
    for (const [i, id] of ['c', 'd'].entries()) { await click(id); await until('电话、邮件交给系统', async () => (await opened()).length >= 3 + i); }
    assert.deepEqual(await opened(), ['http://out.invalid/click', 'http://out.invalid/redirected', 'tel:+10000000000', 'mailto:a@b.example']);
    assert.ok((await urls()).some(u => u.endsWith('/page')), '框还在原页');
    const labels = () => app.evaluate(({ Menu }) => Menu.getApplicationMenu().items.flatMap(i => [i.label, ...(i.submenu?.items || []).map(x => x.label)]));
    await until('菜单换成界面的语言', async () => (await labels()).includes('Reload'));
    assert.doesNotMatch((await labels()).join(' '), /[\u4e00-\u9fff]/);
    // 服务停着时重载
    await stop(srv); srv = null;
    await app.evaluate(({ BaseWindow }) => { BaseWindow.getAllWindows()[0].contentView.children[0].webContents.reload(); });
    await until('停在「正在启动」', async () => (await run('', 'document.body.textContent')).includes('Starting'));
    srv = await serve(port);
    await until('服务回来自己恢复', async () => (await run('', "location.href + document.querySelector('h1')?.textContent")) === `http://127.0.0.1:${port}/shell`);
  } finally {
    await app?.evaluate(({ app: a }) => a.exit(0)).catch(() => {});
    await app?.close().catch(() => {});
    if (srv) await stop(srv);
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
