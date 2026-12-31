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
import { measureMute } from './_contrast.mjs';
import { until as waitUntil } from './_until.mjs';

const plat = path.dirname(import.meta.dirname), require = createRequire(import.meta.url);
const pw = playwright();
const electronDir = [path.join(plat, 'app'), path.join(plat, '../../../platform/app')].map(d => path.join(d, 'node_modules/electron')).find(d => existsSync(path.join(d, 'index.js')));
const skip = !pw ? '没装 Playwright' : !electronDir ? '没装 Electron（cd app && npm install）' : false;
const HTML = { 'Content-Type': 'text/html; charset=utf-8' };
// 改试验用的那份外壳程序；要换的那段找不到就失败
const patch = async (file, from, to) => { const src = await readFile(file, 'utf8'); assert.ok(src.includes(from), `${path.basename(file)} 里找不到要换的：${from}`); await writeFile(file, src.replace(from, to)); };
// 外壳每起一次服务就记下那个进程
const noteSpawns = repo => patch(path.join(repo, 'app/os-shell.mjs'), '    child.unref();\n', '    child.unref();\n    (globalThis.__spawned ||= []).push(child);\n');

test('桌面外壳：嵌外站不弹浏览器、点开才弹；跨端口子框外链与主题同步；服务停了再回来自己恢复；菜单是界面的语言', { skip, timeout: 120000 }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-app-'));
  let app = null, srv = null, tplSrv = null;
  const serveTpl = () => new Promise((ok, no) => {
    const s = http.createServer((q, r) => {
      r.writeHead(200, HTML);
      r.end('<script>window.__initTone = window.__catboxTone; window.__tones = []; window.catboxTone = m => window.__tones.push(m);</script><a id="xm" href="mailto:oo@pif.example">xm</a><a id="xt" href="tel:+12223334444">xt</a><a id="xp" href="mailto:skip@pif.example" onclick="event.preventDefault()">xp</a>');
    });
    s.once('error', no); s.listen(0, '127.0.0.1', () => ok(s));
  });
  const serve = (port, tplPort) => new Promise((ok, no) => {
    const s = http.createServer((q, r) => {
      if (q.url === '/go') { r.writeHead(302, { Location: 'http://out.invalid/redirected' }); return r.end(); }
      if (q.url === '/page') { r.writeHead(200, HTML); return r.end('<iframe src="http://out.invalid/embed"></iframe><iframe src="/go"></iframe><iframe srcdoc="<iframe src=http://out.invalid/nested></iframe>"></iframe><a id="a" href="http://out.invalid/click">a</a><a id="b" href="/go">b</a><a id="c" href="tel:+10000000000" target="_top">c</a><a id="d" href="mailto:a@b.example">d</a>'); }
      if (q.url === '/') { r.writeHead(200, HTML); return r.end(`<html lang="en"><iframe id="f" src="/page"></iframe><iframe id="x" src="http://127.0.0.1:${tplPort}/tpl"></iframe><h1>shell</h1>`); }
      r.writeHead(200, { 'Content-Type': 'application/json' }); r.end('{"nodes":[]}');
    });
    s.once('error', no); s.listen(port, '127.0.0.1', () => ok(s));
  });
  const stop = s => { s.closeAllConnections(); return new Promise(ok => s.close(ok)); };
  try {
    tplSrv = await serveTpl();
    const tplPort = tplSrv.address().port;
    srv = await serve(0, tplPort);
    const port = srv.address().port, repo = path.join(top, 'platform');
    await cp(path.join(plat, 'app'), path.join(repo, 'app'), { recursive: true, filter: f => !f.includes('node_modules') });
    // 起停服务的脚本换成空的：外壳照叫，什么也不起
    await mkdir(path.join(repo, 'bin')); await writeFile(path.join(repo, 'bin/start.mjs'), '');
    // 不碰系统浏览器：交给系统的都记下来
    // 换没换上要核对：没换上的话下面点链接会真弹系统浏览器
    await patch(path.join(repo, 'app/os-shell.mjs'), 'export function openExternal(url, shell) {', 'export function openExternal(url, shell) {\n  (globalThis.__opened ||= []).push(url); return;');
    app = await pw._electron.launch({ executablePath: require(electronDir), args: ['--host-resolver-rules=MAP out.invalid ~NOTFOUND', path.join(repo, 'app')], env: { ...process.env, CATBOX_HEADLESS: '1', CATBOX_PORT: String(port), CATBOX_CHAT_PORT: '1', CATBOX_APP_DATA: path.join(top, 'data'), CATBOX_HOME: path.join(top, 'home') } });
    const until = (what, fn) => waitUntil(() => fn().catch(() => null), what, 40000);
    // 都从 Electron 那头看：top 是最外层，page 是右栏那一页；evaluate 里按地址找框
    const urls = () => app.evaluate(({ BaseWindow }) => { const wc = BaseWindow.getAllWindows()[0].contentView.children[0].webContents; return wc.mainFrame.framesInSubtree.map(f => f.url); });
    const run = (at, js) => app.evaluate(({ BaseWindow }, [u, code]) => { const f = BaseWindow.getAllWindows()[0].contentView.children[0].webContents.mainFrame.framesInSubtree.find(x => (u ? x.url.endsWith(u) : !x.parent)); return f ? f.executeJavaScript(code, true) : null; }, [at, js]);
    const opened = () => app.evaluate(() => globalThis.__opened || []);
    await until('右栏的页载入了', () => run('/page', "!!document.getElementById('d')"));
    await until('跨端口本地子框载入了', () => run('/tpl', "!!document.getElementById('xm')"));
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
    // 跨端口本机 iframe（OOPIF）点 mailto:/tel: 经 IPC 转交系统，不冲掉子框；页面自己 preventDefault 的不误触发
    await run('/tpl', "document.getElementById('xp').click()");
    await run('/tpl', "document.getElementById('xm').click()");
    await until('跨端口子框 mailto 交给系统', async () => (await opened()).includes('mailto:oo@pif.example'));
    await run('/tpl', "document.getElementById('xt').click()");
    await until('跨端口子框 tel 交给系统', async () => (await opened()).includes('tel:+12223334444'));
    assert.deepEqual(await opened(), ['http://out.invalid/click', 'http://out.invalid/redirected', 'tel:+10000000000', 'mailto:a@b.example', 'mailto:oo@pif.example', 'tel:+12223334444']);
    assert.ok((await urls()).some(u => u === `http://127.0.0.1:${tplPort}/tpl`), '跨端口子框未被冲掉');
    assert.equal(await run('/tpl', "!!document.getElementById('xm')"), true);
    // 切换深浅色：跨端口本机子框首屏同步读到 __catboxTone，切换后同步更新
    const [initTone, curTone] = await run('/tpl', '[window.__initTone, window.__catboxTone]');
    assert.ok(initTone === 'light' || initTone === 'dark', `首屏同步 __initTone=${initTone}`);
    assert.ok(curTone === 'light' || curTone === 'dark', `初始 __catboxTone=${curTone}`);
    await app.evaluate(({ nativeTheme }) => { nativeTheme.themeSource = 'dark'; });
    await until('切深色后子框 __catboxTone 同步为 dark', async () => await run('/tpl', "window.__catboxTone === 'dark' && document.documentElement.dataset.mode === 'dark' && window.__tones.includes('dark')"));
    await app.evaluate(({ nativeTheme }) => { nativeTheme.themeSource = 'light'; });
    await until('切浅色后子框 __catboxTone 同步为 light', async () => await run('/tpl', "window.__catboxTone === 'light' && !('mode' in document.documentElement.dataset) && window.__tones.includes('light')"));
    const labels = () => app.evaluate(({ Menu }) => Menu.getApplicationMenu().items.flatMap(i => [i.label, ...(i.submenu?.items || []).map(x => x.label)]));
    await until('菜单换成界面的语言', async () => (await labels()).includes('Reload'));
    assert.doesNotMatch((await labels()).join(' '), /[\u4e00-\u9fff]/);
    // 服务停着时重载
    await stop(srv); srv = null;
    await app.evaluate(({ BaseWindow }) => { BaseWindow.getAllWindows()[0].contentView.children[0].webContents.reload(); });
    await until('停在「正在启动」', async () => (await run('', 'document.body.textContent')).includes('Starting'));
    srv = await serve(port, tplPort);
    await until('服务回来自己恢复', async () => (await run('', "location.href + document.querySelector('h1')?.textContent")) === `http://127.0.0.1:${port}/shell`);
  } finally {
    await app?.evaluate(({ app: a }) => a.exit(0)).catch(() => {});
    await app?.close().catch(() => {});
    if (srv) await stop(srv);
    if (tplSrv) await stop(tplSrv);
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('桌面外壳：服务起不来，试几次就停手，窗口里写明报错和日志，点重试才再来', { skip, timeout: 60000 }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-fail-')), repo = path.join(top, 'platform'), hits = path.join(top, 'hits');
  let app = null;
  try {
    await cp(path.join(plat, 'app'), path.join(repo, 'app'), { recursive: true, filter: f => !f.includes('node_modules') });
    await mkdir(path.join(repo, 'bin')); await writeFile(hits, '');
    await writeFile(path.join(repo, 'bin/start.mjs'), `import { appendFileSync } from 'node:fs'; appendFileSync(${JSON.stringify(hits)}, 'x'); console.error('Error: 端口被占了'); process.exit(1);`);
    // 每次叫的间隔 10 秒、一共等 30 秒：缩到一共等 1 秒、随叫随起
    const main = path.join(repo, 'app/main.mjs');
    await patch(main, 'i < 150 && win', 'i < 5 && win');
    await patch(main, 'Date.now() - startedAt < 10000', 'Date.now() - startedAt < 300');
    await noteSpawns(repo);
    await patch(main, '} finally { healing = false; }', '} finally { healing = false; globalThis.__healDone = true; }');
    const free = await new Promise(ok => { const s = http.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => ok(port)); }); });
    app = await pw._electron.launch({ executablePath: require(electronDir), args: [path.join(repo, 'app')], env: { ...process.env, CATBOX_HEADLESS: '1', CATBOX_PORT: String(free), CATBOX_APP_DATA: path.join(top, 'data'), CATBOX_HOME: path.join(top, 'home') } });
    const run = js => app.evaluate(({ BaseWindow }, code) => BaseWindow.getAllWindows()[0].contentView.children[0].webContents.executeJavaScript(code, true), js).catch(() => null);
    const until = (what, fn) => waitUntil(fn, what);
    const count = async () => (await readFile(hits, 'utf8')).length, failed = () => run("location.pathname.endsWith('start-fail.html') && !document.getElementById('retry').disabled");
    await until('停在说明页', failed);
    assert.match(await run("document.getElementById('err').textContent"), /端口被占了/);
    assert.match(await run("document.getElementById('log').textContent"), /restart\.log$/);
    // 日志路径标 translate="no"（前缀正常译），浅色次要文字对比度达标，.btn:active 带 :not(:disabled)
    assert.match(await run("document.querySelector('#log span[translate=\"no\"]')?.textContent || ''"), /restart\.log$/);
    await app.evaluate(({ nativeTheme }) => { nativeTheme.themeSource = 'light'; });
    await until('浅色次要文字对比度达标', async () => (await run(`(${measureMute})()`)) >= 4.5);
    assert.match(await readFile(path.join(plat, 'app/start-fail.html'), 'utf8'), /\.btn:active:not\(:disabled\)/);
    // 复制报错按钮：权限放行，点后写入剪贴板
    await app.evaluate(({ clipboard }) => clipboard.writeText(''));
    await run("document.getElementById('copy').click()");
    await until('复制报错写入剪贴板', async () => (await app.evaluate(({ clipboard }) => clipboard.readText())).includes('端口被占了'));
    const copyLabel = await run("document.getElementById('copy').textContent");
    assert.match(copyLabel, /已复制|Copied/);
    // 说明页是叫完最后一次、停了手才出来的：等叫起的进程都退完再数
    const spawned = () => app.evaluate(() => (globalThis.__spawned || []).map(c => c.exitCode));
    await until('叫起的都退完了', async () => (await spawned()).every(code => code !== null));
    const n = await count();
    assert.ok(n >= 1 && n <= 5, `叫了 ${n} 次`);
    assert.equal((await spawned()).length, n);
    // 停手后不自己再来：页面又载本机页面没载成（服务还没起来）这种动静，走完补救那一步也不再叫
    await run(`location.href = 'http://127.0.0.1:${free}/'`);
    await until('补救那一步走完', () => app.evaluate(() => globalThis.__healDone === true));
    assert.equal((await spawned()).length, n);
    await app.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows()[0].contentView.children[0].webContents.navigationHistory.goBack());
    await until('回到说明页', failed);
    await run("document.getElementById('retry').click()");
    await until('点了重试才再起', async () => (await count()) > n);
    await until('还是起不来，又停在说明页', failed);
    // 重试失败时：进行中同组按钮禁用，失败后恢复可点与原文本
    const origRetryLabel = await run("document.getElementById('retry').textContent");
    await app.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('catbox:hosts-retry');
      ipcMain.handle('catbox:hosts-retry', () => new Promise((_, rej) => { globalThis.__failRetry = () => rej(new Error('retry-boom')); }));
    });
    await run("document.getElementById('retry').click()");
    await until('重试进行中同组按钮禁用且显示进行中文本', async () => await run("document.getElementById('retry').disabled && document.getElementById('open').disabled && document.getElementById('copy').disabled && /正在重试|Retrying/.test(document.getElementById('retry').textContent)"));
    await app.evaluate(() => globalThis.__failRetry?.());
    await until('重试失败后按钮恢复可点与原文本', async () => (await run("JSON.stringify([document.getElementById('retry').disabled, document.getElementById('open').disabled, document.getElementById('copy').disabled, document.getElementById('retry').textContent])")) === JSON.stringify([false, false, false, origRetryLabel]));
  } finally {
    await app?.evaluate(({ app: a }) => a.exit(0)).catch(() => {});
    await app?.close().catch(() => {});
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('桌面外壳：远端电脑连不上，页面写人话不露错误码，那台回来了自己接上', { skip, timeout: 60000 }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-away-')), repo = path.join(top, 'platform'), data = path.join(top, 'data');
  let app = null, srv = null;
  const serve = port => new Promise((ok, no) => {
    const s = http.createServer((q, r) => { r.writeHead(200, HTML); r.end('<title>far</title><h1 id="far">far</h1>'); });
    s.once('error', no); s.listen(port, '127.0.0.1', () => ok(s));
  });
  const stop = s => { s.closeAllConnections(); return new Promise(ok => s.close(ok)); };
  try {
    await cp(path.join(plat, 'app'), path.join(repo, 'app'), { recursive: true, filter: f => !f.includes('node_modules') });
    await mkdir(path.join(repo, 'bin')); await writeFile(path.join(repo, 'bin/start.mjs'), '');
    // 无头时外壳只认本机：试验的这份放开，清单里先写好一台「远端」（回环地址准走 http）
    await patch(path.join(repo, 'app/main.mjs'), '(STAGING || HEADLESS) ? hostStore.list().list[0] : hostStore.active()', 'hostStore.active()');
    await noteSpawns(repo);
    srv = await serve(0);
    const { port } = srv.address();
    await stop(srv); srv = null;
    await mkdir(data, { recursive: true });
    await writeFile(path.join(data, 'hosts.json'), JSON.stringify({ current: 'far', hosts: [{ id: 'far', name: '书房', origin: `http://127.0.0.1:${port}` }] }));
    app = await pw._electron.launch({ executablePath: require(electronDir), args: [path.join(repo, 'app')], env: { ...process.env, CATBOX_HEADLESS: '1', CATBOX_PORT: '1', CATBOX_APP_DATA: data, CATBOX_HOME: path.join(top, 'home') } });
    const run = js => app.evaluate(({ BaseWindow }, code) => BaseWindow.getAllWindows()[0].contentView.children[0].webContents.executeJavaScript(code, true), js).catch(() => null);
    const until = (what, fn) => waitUntil(fn, what);
    const failed = () => run("location.pathname.endsWith('remote-fail.html') && !!document.getElementById('why').textContent"), far = () => run("!!document.getElementById('far')");
    await until('停在连不上页', failed);
    const text = await run('document.body.innerText');
    assert.match(text, /那台电脑开着，但 CatBox 没在运行，或者|That computer is on, but CatBox isn't running on it, or/);
    assert.doesNotMatch(text, /ERR_/);
    srv = await serve(port);
    await until('那台回来了自己接上', far);
    // 又关了：点重试还在这一页；再回来照样自己接上
    await stop(srv); srv = null;
    await run('location.reload()');
    await until('又停在连不上页', failed);
    await run("document.getElementById('retry').click()");
    await until('重试没成，按钮放开', async () => (await failed()) && (await run("!document.getElementById('retry').disabled")));
    srv = await serve(port);
    await until('再次自己接上', far);
    // 连着远端：不起本机服务；远端页面要选本机目录，系统对话框不弹、什么也拿不到（地址同样是回环地址，只靠远端这一条拦）
    assert.equal(await app.evaluate(() => (globalThis.__spawned || []).length), 0, '停在远端时不起本机服务');
    await app.evaluate(({ dialog }) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: ['/picked'] }); });
    assert.equal(await run("window.catbox.pickDir('')"), '');
  } finally {
    await app?.close();
    if (srv) await stop(srv);
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
