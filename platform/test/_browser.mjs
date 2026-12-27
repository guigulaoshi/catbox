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
  if (!pw) return null;
  if (process.env.CATBOX_PW_WS && !own && !args) { const b = await pw.chromium.connect(process.env.CATBOX_PW_WS).catch(() => null); if (b) return b; }
  return pw.chromium.launch({ executablePath: headlessShell(), headless: true, args }).catch(() => null);
}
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
const TYPES = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.webp': 'image/webp' };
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
    else if (['/loading.css', '/loading.svg', '/android-bridge.js'].includes(p)) file = path.join(plat, 'web', p.slice(1));
    else if (p === '/theme.css') { res.writeHead(200, { 'Content-Type': 'text/css' }); return res.end(''); }
    const body = file && await readFile(file).catch(() => null);
    if (!body) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    res.end(body);
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  return { server, base: `http://127.0.0.1:${server.address().port}`, close: () => { server.closeAllConnections?.(); server.close(); } };
}
