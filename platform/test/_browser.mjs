// 界面测试共用：用 tools/ 里的 Playwright（工具清单的 playwright 装在 tools/playwright；共享浏览器 MCP 那份在 tools/browser-mcp）
// 起无头 chrome-headless-shell（不弹窗、不抢焦点）。这台机器没装 Playwright 时返回 null，调用方跳过界面测试（node platform/bin/tools.mjs install playwright 装上）。
// 另外给对话页（lib/agent/chat.html）一个假的服务（chatPageServer），各个界面测试只写自己要的接口。
import http from 'node:http';
import { createRequire } from 'node:module';
import { existsSync, readdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
// 工具目录：CATBOX_TOOLS；不给就找仓库旁边的 tools/（平台在 <根>/platform），在工作树里（<根>/.worktrees/<名>/platform）往上找到主目录那份
const PW_HOMES = ['playwright', 'browser-mcp'];
const toolsDir = [process.env.CATBOX_TOOLS, path.join(path.dirname(plat), 'tools'), path.join(path.dirname(plat), '..', '..', 'tools')]
  .filter(Boolean).find(d => PW_HOMES.some(h => existsSync(path.join(d, h, 'node_modules/playwright')))) || '';

// Playwright 装浏览器的地方：PLAYWRIGHT_BROWSERS_PATH，不给按系统（Mac、Linux、Windows）
function cacheDir() {
  if (process.env.PLAYWRIGHT_BROWSERS_PATH) return process.env.PLAYWRIGHT_BROWSERS_PATH;
  if (process.platform === 'darwin') return path.join(homedir(), 'Library/Caches/ms-playwright');
  if (process.platform === 'win32') return path.join(process.env.LOCALAPPDATA || path.join(homedir(), 'AppData/Local'), 'ms-playwright');
  return path.join(homedir(), '.cache/ms-playwright');
}
function headlessShell() {
  const cache = cacheDir();
  if (!existsSync(cache)) return undefined;
  for (const d of readdirSync(cache).filter(x => x.startsWith('chromium_headless_shell-')).sort().reverse()) {
    for (const [arch, exe] of [['chrome-headless-shell-mac-arm64', 'chrome-headless-shell'], ['chrome-headless-shell-mac-x64', 'chrome-headless-shell'], ['chrome-headless-shell-linux64', 'chrome-headless-shell'], ['chrome-headless-shell-win64', 'chrome-headless-shell.exe']]) {
      const bin = path.join(cache, d, arch, exe);
      if (existsSync(bin)) return bin;
    }
  }
  return undefined;
}

export const playwright = () => {
  const pw = toolsDir && PW_HOMES.map(h => path.join(toolsDir, h, 'node_modules/playwright')).find(p => existsSync(p));
  return pw && existsSync(pw) ? require(pw) : null;
};
// bin/test.mjs 整轮起一个共用的浏览器（CATBOX_PW_WS），各测试文件连上去各开各的页面，不各起一个；
// 连上的那个 close() 只断开、收掉自己开的页面，不关共用的浏览器。没有共用的就自己起一个
// own：自己单开一个，不连整轮共用的那个（要量整个浏览器 CPU 的测试用，别的测试的页面不掺进来）
// args：浏览器启动参数；给了就单独起一个，共用的那个加不了参数
export async function openBrowser({ own = false, args } = {}) {
  const pw = playwright();
  if (!pw) return missing('没装 Playwright（装：node platform/bin/tools.mjs install playwright）');
  if (process.env.CATBOX_PW_WS && !own && !args) { const b = await pw.chromium.connect(process.env.CATBOX_PW_WS).catch(() => null); if (b) return b; }
  return pw.chromium.launch({ executablePath: headlessShell(), headless: true, args }).catch(e => missing(`无头浏览器起不来：${e.message}`));
}
// 只在 WebKit（iPhone、iPad 的 Safari 用它）上坏的用这个测。它不在工具清单里：没装、起不来一律回 null 跳过，推送档也不算没过
export async function openWebkit() {
  const pw = playwright(), cache = cacheDir();
  if (!pw || !existsSync(cache)) return null;
  const num = d => Number(d.split('-')[1]) || 0;
  const bin = readdirSync(cache).filter(d => /^webkit-\d+$/.test(d)).sort((a, b) => num(b) - num(a))
    .flatMap(d => ['pw_run.sh', 'Playwright.exe'].map(x => path.join(cache, d, x))).find(f => existsSync(f));
  return bin ? pw.webkit.launch({ executablePath: bin, headless: true }).catch(() => null) : null;
}
// 平时缺浏览器就跳过界面测试；推送档（CATBOX_NEED_BROWSER）里算没过，不能整批没测还说全过
function missing(why) { if (process.env.CATBOX_NEED_BROWSER === '1') throw new Error(why); return null; }
export async function launchSharedBrowser() {
  const pw = playwright();
  if (!pw) return null;
  return pw.chromium.launchServer({ executablePath: headlessShell(), headless: true }).catch(() => null);
}

// 等页面里的异步条件成立：Playwright 的 waitForFunction 不等 Promise（拿到 Promise 就当成立），条件要 await 的用这个
export async function untilIn(page, fn, arg, { timeout = 30000 } = {}) {
  for (const end = Date.now() + timeout; !(await page.evaluate(fn, arg));) { if (Date.now() > end) throw new Error(`等不到：${fn}`); await new Promise(r => setTimeout(r, 30)); }
}

// 手机尺寸、能触摸的页面
export async function phonePage(browser) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  return ctx.newPage();
}

// 对话页的假服务：handle(req, res, 路径) 写了回应就算它接了；没接的 /term/api/、/api/ 回 {}，其余照平台的路给对话页的静态文件
const TYPES = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.png': 'image/png' };
export async function chatPageServer(handle = () => false) {
  const server = http.createServer(async (req, res) => {
    const p = new URL(req.url, 'http://x').pathname;
    await handle(req, res, p);
    if (res.headersSent || res.writableEnded) return;
    if (p.startsWith('/term/api/') || p.startsWith('/api/')) { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end('{}'); }
    let file = '';
    if (p === '/term/chat') file = path.join(plat, 'lib/agent/chat.html');
    else if (p.startsWith('/term/') && !p.slice(6).includes('/')) file = path.join(plat, 'lib/agent', p.slice(6));
    else if (p.startsWith('/raw/catbox/')) {
      let rel = '';
      try { rel = decodeURIComponent(p.slice(12)); } catch { /* 非法编码 */ }
      const candidate = rel ? path.resolve(plat, rel) : '';
      if (candidate && candidate.startsWith(plat + path.sep)) file = candidate;
    }
    else if (p === '/i18n.js') file = path.join(plat, 'web/i18n.js');
    else if (['/loading.css', '/loading.svg', '/android-bridge.js', '/logo-small.png'].includes(p)) file = path.join(plat, 'web', p.slice(1));
    else if (p === '/theme.css') { res.writeHead(200, { 'Content-Type': 'text/css' }); return res.end(''); }
    const body = file && await readFile(file).catch(() => null);
    if (!body) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    res.end(body);
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  return { server, base: `http://127.0.0.1:${server.address().port}`, close: () => { server.closeAllConnections?.(); server.close(); } };
}

// 对话页假服务常用的几个接口：打开成功、事件流先给 items 这些条目（空闲）。handle 先接，它没写回应的才走这里
export const chatStubs = (items = [], handle) => async (req, res, p) => {
  await handle?.(req, res, p);
  if (res.headersSent || res.writableEnded) return;
  const json = v => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(v)); };
  if (p === '/api/chat/list') return json({ chats: [{ id: 'x', name: 'x' }] });
  if (p === '/term/api/open') return json({ kind: 'chat' });
  if (p === '/term/api/agent/stream') { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write(`data: ${JSON.stringify({ op: 'reset', items, phase: 'idle', now: Date.now() })}\n\n`); }
};

// 拦住一个接口，返回放行函数（不给 body 就照常转给服务器）；spinning 看这一块是不是在转圈
export function holdRoute(page, pattern) {
  let open;
  const gate = new Promise(r => { open = r; });
  const ready = page.route(pattern, async route => { const how = await gate; if (how?.abort) await route.abort(); else if (how?.body != null) await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(how.body) }); else await route.continue(); });
  return { ready, release: how => open(how) };
}
export const spinning = (page, sel) => page.$eval(sel, e => !!e.querySelector('.cb-loading') || e.matches('.cb-loading')).catch(() => false);
