// 平台的入口：本机一个口（http，只听 127.0.0.1，不要钥匙），外面一个口（https，Tailscale 或局域网）。
// 认人：本机来的；配过对的设备（devices.mjs，和本机一样）。
// 认完：对话服务在 /term/ 下面（term-proxy.mjs）；设备配对在本机管；改东西的请求要带本机请求标记 X-Catbox: 1；
// 再按顺序交给各路由（handlers：ctx => 接了回真），都不接的 GET 问 files，最后是静态页（pages）。
import http from 'node:http';
import http2 from 'node:http2';
import { createHash, X509Certificate } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { cutRequest, cutResponse } from './proxy-relay.mjs';
import { deviceName, isPad, reachHosts } from './devices.mjs';
import { computerName } from './os.mjs';
import { frameCsp } from './csp.mjs';
import { ticketed } from './svc-proxy.mjs';
import { etagOf, gzipResponse, sameTag } from './slim.mjs';

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.json': 'application/manifest+json', '.webmanifest': 'application/manifest+json', '.png': 'image/png' };
// 系统、运行时的原始报错：errno 开头的、JS 自己的英文报错
export const RAW = /^(?:\w*Error: )?(?:E[A-Z]{3,}\b|SQLITE_|ERR_|Cannot (?:read|set|find|destructure)|Unexpected (?:token|end|non-)|fetch failed|The operation was aborted|[\w.$]+ is not (?:a function|defined|iterable)|Command failed)/;
// 写不进去的那几种（磁盘满、只读、没权限）单说一句，用户自己能处理
const DISK = /^(?:\w*Error: )?(?:ENOSPC|EDQUOT|EROFS|EACCES|EPERM)\b/;
const sysSay = text => (DISK.test(text) ? '文件读写失败，看看磁盘是不是满了、文件夹有没有权限' : '服务出错了');
// 没配对的请求：内容只收这么多、这么久（登录、输配对码只有几十个字）
const GUEST_MAX = 4096, GUEST_MS = 15e3;
const LOCAL = /^(127\.0\.0\.1|localhost)(:\d+)?$/;
// HTTP/2 规范禁止的逐跳响应头（上游 HTTP/1.1 服务或 SSE 可能会带，经 4502 HTTP/2 返回时统一剔除）
const H2_FORBIDDEN = new Set(['connection', 'keep-alive', 'proxy-connection', 'transfer-encoding', 'upgrade', 'http2-settings']);
function cleanH2Headers(headers) {
  if (!headers) return headers;
  if (Array.isArray(headers)) {
    const out = [];
    for (let i = 0; i < headers.length; i += 2) {
      if (!H2_FORBIDDEN.has(String(headers[i]).toLowerCase())) out.push(headers[i], headers[i + 1]);
    }
    return out;
  }
  const out = {};
  for (const [k, v] of Object.entries(headers)) {
    if (!H2_FORBIDDEN.has(k.toLowerCase()) && v !== undefined) out[k] = v;
  }
  return out;
}
function h2Compat(req, res) {
  if (req.httpVersionMajor < 2) return;
  if (!req.headers.host && req.headers[':authority']) req.headers.host = req.headers[':authority'];
  // HTTP/2 的 res 没有 destroyed：各处靠它认「对方走了」，这里补上
  let gone = false;
  res.stream?.once('close', () => { gone = true; });
  Object.defineProperty(res, 'destroyed', { configurable: true, get: () => gone || !!res.stream?.destroyed });
  const rawSet = res.setHeader.bind(res), rawHead = res.writeHead.bind(res);
  res.setHeader = (name, value) => (H2_FORBIDDEN.has(String(name).toLowerCase()) ? res : rawSet(name, value));
  res.writeHead = (status, ...rest) => {
    const headers = rest.find(x => x && typeof x === 'object');
    return headers ? rawHead(status, cleanH2Headers(headers)) : rawHead(status);
  };
}

// devices：createDevices 造的；term：对话服务的转发；
// landing(ua)：设备配对完跳到哪一页；pages：地址 → 静态文件（相对 root）；pageHeaders(地址)：静态页另加的响应头（内容安全策略这些）；
// tls：外面那个口的证书（没有就不开外面的口）；sitePort：外面那个口的端口（配对地址里用）；hosts()：配对地址优先用的名字（如 Tailscale 的 *.ts.net，有正规证书）
// outPages：对话目录里的网页在系统浏览器里打开用的一次性地址（core/out-pages.mjs），系统浏览器没配过对，认票不认设备
// pairPage / open：没配对的设备打开页面时给配对页（输 6 位码），open 里的文件（图标、manifest、配对页脚本）不配对也能拿
// 打开了不存在的地址：说一句、给个回首页的链接，跟着界面语言和皮肤
const LOST = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><script src="/i18n.js"></script><title>CatBox</title>
<style>:root{color-scheme:light dark;--ink:#14151a;--mute:#7b7f8c}@media (prefers-color-scheme:dark){:root{--ink:#eceef3;--mute:#9a9cab}}
body{margin:0;min-height:100vh;display:grid;place-items:center;font:15px/1.6 -apple-system,"PingFang SC",sans-serif;color:var(--ink)}
main{padding:24px;text-align:center}h1{font-size:18px;margin:0 0 10px;white-space:nowrap}a{color:var(--mute);white-space:nowrap}</style><link rel="stylesheet" href="/theme.css"></head>
<body><main><h1>页面不存在</h1><a href="/">回到首页</a></main></body></html>`;
const devToken = req => /(?:^|;\s*)catbox_dev=([0-9a-f]+)/.exec(req.headers.cookie || '')?.[1] || '';
const whoOf = (ua, touch = false) => (ua ? { fp: `${deviceName(ua, touch)}|${ua.slice(0, 300)}`, pad: isPad(ua, touch) } : {});
export function createPlatform({ devices, term, svc = null, handlers = [], files = [], pages = {}, root, pageHeaders = () => ({}), landing = () => '/', tls = null, sitePort = 4322, hosts = () => [], pairPage = '', open = {}, outPages = null, guestMs = GUEST_MS, h2TickMs = 30000, cutMs = 2000, onError = () => {} }) {
  // 各台设备现在开着的响应（长连接也在里面）：移除一台时当场断掉，不等它自己断
  const openBy = new Map();
  // 当前活跃请求清单与最近外网请求环形记录（只读诊断用：查长连接/SSE 占用、协议版本与最近请求状态）
  const live = new Set(), recent = [];
  const cut = (id, except) => { for (const r of openBy.get(id) || []) if (r !== except) cutResponse(r); };
  const looseFile = async at => {
    const name = /^\/([\w-]+(?:\.[\w-]+)*\.(?:js|css|svg|png))$/.exec(at)?.[1];
    return name && await stat(path.join(root, 'web', name)).then(s => s.isFile(), () => false) ? `web/${name}` : '';
  };
  const originOk = (req, remote) => {
    if (!req.headers.origin) return true;
    try {
      const o = new URL(req.headers.origin);
      const wantProto = remote ? 'https:' : 'http:';
      return o.protocol === wantProto && (o.host.toLowerCase() === String(req.headers.host || '').toLowerCase() || (!remote && LOCAL.test(o.host)));
    } catch { return false; }
  };
  const handler = remote => async (req, res) => {
    h2Compat(req, res);
    // HEAD 照 GET 走：保留 req.isHead 供大文件下载接口跳过正文读取
    if (req.method === 'HEAD') { req.isHead = true; req.method = 'GET'; }
    if (remote) gzipResponse(req, res);
    // 认出是配过对的才放开；没认出来的，回了话还没发完的就断开，不让它挂着占连接
    let known = !remote;
    // HTTP/2 的 res 要等流关了才报 finish，那时已经没什么可断的：看流自己的
    if (remote) (req.httpVersionMajor >= 2 ? res.stream : res).once('finish', () => { if (known || req.complete) return; req.resume(); setTimeout(() => { if (!req.complete) cutRequest(req); }, cutMs).unref(); });
    const from = String(req.socket?.remoteAddress || '').replace(/^::ffff:/, '');
    // 不管哪条路由发的（/raw、说明页、转发的服务页）默认都不许别的网站嵌；自己写了 CSP 的以它为准
    res.setHeader('Content-Security-Policy', frameCsp(remote));
    let url;
    try { url = new URL(req.url || '/', 'http://127.0.0.1'); }
    catch { res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }); res.end(JSON.stringify({ error: '请求格式不正确' })); return; }
    const conn = { remote, ver: req.httpVersion || '1.1', method: req.isHead ? 'HEAD' : req.method, path: url.pathname + url.search, device: '', at: Date.now() };
    live.add(conn);
    res.once('close', () => {
      live.delete(conn);
      if (remote) {
        recent.push({ at: conn.at, ver: conn.ver, method: conn.method, path: url.pathname + (url.searchParams.has('id') ? `?id=${url.searchParams.get('id')}` : ''), status: res.statusCode || 0, ms: Date.now() - conn.at, device: conn.device });
        if (recent.length > 300) recent.shift();
      }
    });
    const serve = async (file, at, more = {}) => {
      const data = await readFile(path.join(root, file));   // 先读：读不到时还没回头，下面能回 500 而不是一个空的 200
      // 页面（html）每次都整份发；脚本、样式、图标带版本号，每次来问一句，没变就回 304 不重发
      const tag = /\.html$/.test(file) ? '' : etagOf(data), png = /\.png$/.test(file);
      const head = { 'Cache-Control': png ? 'max-age=86400' : tag ? 'no-cache' : 'no-store', ...(tag ? { ETag: tag } : {}), 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', ...pageHeaders(at), ...more };
      if (tag && sameTag(req, tag)) { res.writeHead(304, head); return res.end(); }
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', ...head });
      res.end(data);
    };
    const send = (status, value) => {
      if (status >= 400 && (known || status >= 500) && status !== 403 && status !== 404 && status !== 429) {
        try { onError(new Error(String(value?.error || `HTTP ${status}`)), { method: req.method, path: url.pathname, status, remote }); } catch { /* logging must not break the response */ }
      }
      // 系统的原始报错（带本机路径、英文堆栈）只进日志，不发给页面
      if (status >= 400 && RAW.test(String(value?.error || ''))) value = { ...value, error: sysSay(String(value.error)) };
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }); res.end(JSON.stringify(value));
    };
    // 请求体一律是对象：null、数组、数字这类当空对象，各接口不用自己防「读 null 的属性」；读不懂、太大的带上 400 / 413
    const bad = (msg, status) => Object.assign(new Error(msg), { status });
    const body = () => new Promise((resolve, reject) => {
      const chunks = [], max = known ? 12000000 : GUEST_MAX; let size = 0, failed = false;
      if (!known) { const late = setTimeout(() => { if (!failed) { failed = true; chunks.length = 0; reject(bad('请求太久没发完', 408)); } }, guestMs); late.unref(); res.once('close', () => clearTimeout(late)); req.once('end', () => clearTimeout(late)); }
      req.on('data', c => {
        if (failed) return;
        size += c.length;
        if (size > max) { failed = true; reject(bad('请求太大', 413)); req.resume(); return; }
        chunks.push(c);
      });
      req.on('end', () => {
        if (failed) return;
        const data = Buffer.concat(chunks).toString('utf8');
        let j; try { j = data ? JSON.parse(data) : {}; } catch { reject(bad('请求格式不正确', 400)); return; }
        resolve(j && typeof j === 'object' && !Array.isArray(j) ? j : {});
      });
      req.on('error', e => { if (!failed) { failed = true; reject(e); } });
    });
    try {
      // 所有非 GET 请求一律先验 Origin，防止跨站伪造命中 /api/devices/* 等前置接口
      if (req.method !== 'GET' && !originOk(req, remote)) return send(403, { error: '来源不对' });
      // 设备配对：配对地址换凭据（Cookie catbox_dev，一年）
      const pairing = remote && req.method === 'GET' ? /^\/p\/([0-9a-f]{18})$/.exec(url.pathname) : null;
      if (pairing) {
        const ua = req.headers['user-agent'] || '', oldToken = devToken(req);
        const token = await devices.pair(pairing[1], deviceName(ua), { ...whoOf(ua), oldToken, from });
        // 码用过了或过期了：已经配对过的（App 重开又拿同一个地址进来）照常进去；没配对的去配对页，不露 JSON 报错
        if (!token) { res.writeHead(302, { Location: (await devices.check(oldToken)) ? landing(ua) : '/', 'Cache-Control': 'no-store' }); return res.end(); }
        res.writeHead(302, { Location: landing(ua), 'Set-Cookie': `catbox_dev=${token}; Path=/; Max-Age=31536000; HttpOnly; Secure; SameSite=Strict`, 'Cache-Control': 'no-store' });
        return res.end();
      }
      // 浏览器登录页查询当前是否开启了网页版密码登录（不暴露密码本身）
      if (remote && req.method === 'GET' && url.pathname === '/api/devices/auth-mode') {
        const info = devices.webInfo ? await devices.webInfo() : { enabled: false };
        const wait = info.enabled ? devices.webWait?.(from) || 0 : 0;   // 正锁着：刷新过的登录页接着倒数
        const why = await devices.whyOut?.(devToken(req));   // 拿着被退出的旧凭据回来的：说得出为什么要重新登录
        return send(200, { password: !!info.enabled, ...(why ? { why } : {}), ...(wait ? { retryAfter: wait } : {}) });
      }
      // 网页版固定密码登录：校验通过后与配对一致，发设备 Cookie 并记入设备列表
      if (remote && req.method === 'POST' && url.pathname === '/api/devices/login') {
        if (req.headers['x-catbox'] !== '1') return send(403, { error: '缺少本机请求标记' });
        if (!devices.pairPassword) return send(403, { error: '网页版密码登录未开启' });
        const ua = req.headers['user-agent'] || '', oldToken = devToken(req);
        const j = await body(), r = await devices.pairPassword(String(j.password || ''), deviceName(ua, j.touch), { ...whoOf(ua, j.touch), oldToken, from });
        if (r.locked) return send(429, { error: '密码错太多次，请稍后再试', retryAfter: r.retryAfter || 60 });
        if (!r.ok || !r.token) return send(403, { error: '密码不对' });
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Set-Cookie': `catbox_dev=${r.token}; Path=/; Max-Age=31536000; HttpOnly; Secure; SameSite=Strict`, 'Cache-Control': 'no-store' });
        return res.end(JSON.stringify({ ok: true, to: landing(ua) }));
      }
      // 输 6 位数字配对（iPhone 主屏幕 App）：对上了和配对地址一样发凭据
      if (remote && req.method === 'POST' && url.pathname === '/api/devices/pin') {
        if (req.headers['x-catbox'] !== '1') return send(403, { error: '缺少本机请求标记' });
        const ua = req.headers['user-agent'] || '', oldToken = devToken(req);
        const j = await body(), token = await devices.pairPin(String(j.pin || ''), deviceName(ua, j.touch), { ...whoOf(ua, j.touch), oldToken, from });
        if (!token) return send(403, { error: '配对码不对或过期了' });
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Set-Cookie': `catbox_dev=${token}; Path=/; Max-Age=31536000; HttpOnly; Secure; SameSite=Strict`, 'Cache-Control': 'no-store' });
        return res.end(JSON.stringify({ ok: true, to: landing(ua) }));
      }
      if (outPages && req.method === 'GET' && url.pathname.startsWith('/page/')) {
        if (!remote && !LOCAL.test(req.headers.host || '')) return send(403, { error: '只接受本机访问' });
        return await outPages.serve({ req, res, url, remote });
      }
      const device = remote ? await devices.check(devToken(req), from) : null;
      const outside = remote && !device;
      known = !outside;
      if (device?.id) {
        conn.device = device.name || device.id;
        const set = openBy.get(device.id) || openBy.set(device.id, new Set()).get(device.id);
        set.add(res);
        res.once('close', () => { set.delete(res); if (!set.size && openBy.get(device.id) === set) openBy.delete(device.id); });
      }
      if (outside && svc && ticketed(req, url)) return await svc(req, res, url, { guest: true });
      if (outside) {
        // 没配对：图标、manifest 这些照给（添加到主屏幕要用）；打开页面给配对页，不露 JSON 报错
        if (req.method === 'GET' && open[url.pathname]) return await serve(open[url.pathname], url.pathname);
        if (req.method === 'GET' && pairPage && /text\/html/.test(req.headers.accept || '')) return await serve(pairPage, '/pair', { 'X-Catbox-Missing': '1' });   // 不许离线缓存把它当首页存下
        return send(403, { error: '这台设备还没配对' });
      }
      // 本机那个口只认本机地址，挡住别的网站借域名解析绕进来
      else if (!remote && !LOCAL.test(req.headers.host || '')) return send(403, { error: '只接受本机访问' });
      // 对话服务（单独一个进程）在 /term/ 下面：客户端只认这一个入口；POST 同样要求 X-Catbox: 1 防跨站伪造
      if (!outside && url.pathname.startsWith('/term/')) {
        if (req.method !== 'GET' && req.headers['x-catbox'] !== '1') return send(403, { error: '缺少本机请求标记' });
        return await term(req, res, url);
      }
      // 本机项目服务反向代理（/svc/<端口>/… 及来自它的同源子资源）：让手机和外网配对设备直接打开各项目界面
      if (!outside && svc?.match(req, url)) return await svc(req, res, url);
      // 设备配对与网页版访问密码：拿一次性地址、查看/开关/重置网页密码、看配过的、移除（配过对的设备跟本机一样能管）
      const webUrls = () => (tls ? [...new Set([...hosts(), ...reachHosts()])].map(h => `https://${h}:${sitePort}/`) : []);
      if (url.pathname === '/api/devices/web' && req.method === 'GET') {
        if (req.headers['x-catbox'] !== '1') return send(403, { error: '缺少本机请求标记' });
        const info = devices.webInfo ? await devices.webInfo() : { enabled: false, password: '', at: 0 };
        return send(200, { ...info, urls: webUrls(), name: computerName() });
      }
      if (url.pathname === '/api/devices/web' && req.method === 'POST' && req.headers['x-catbox'] === '1') {
        if (!devices.setWeb) return send(400, { error: '不支持网页版密码' });
        const j = await body();
        const { out = null, unsure = 0, ...info } = await devices.setWeb({ keep: device?.id || '', ...(typeof j.enabled === 'boolean' ? { enabled: j.enabled } : {}), reset: !!j.reset, ...(typeof j.password === 'string' ? { password: j.password } : {}) });
        send(200, { ...info, ...(out ? { out: out.length, unsure } : {}), urls: webUrls(), name: computerName() });
        for (const id of out || []) cut(id, res);   // 退出的那几台正开着的连接当场断掉
        return;
      }
      if (url.pathname === '/api/devices' && req.method === 'GET') return send(200, { devices: (await devices.list()).map(d => (d.id === device?.id ? { ...d, me: true } : d)) });
      if (url.pathname === '/api/devices/pair' && req.method === 'POST' && req.headers['x-catbox'] === '1') {
        const code = devices.newCode();
        const pin = tls?.cert ? createHash('sha256').update(new X509Certificate(tls.cert).raw).digest('hex') : '';
        return send(200, { links: tls ? [...new Set([...hosts(), ...reachHosts()])].map(h => `https://${h}:${sitePort}/p/${code}`) : [], pin, digits: devices.pinOf(code), name: computerName() });
      }
      if (url.pathname === '/api/devices/remove' && req.method === 'POST' && req.headers['x-catbox'] === '1') {
        const id = String((await body()).id || ''), removed = await devices.remove(id);
        send(200, { removed });
        if (removed) cut(id, res);
        return;
      }
      if (req.method !== 'GET' && req.headers['x-catbox'] !== '1') return send(403, { error: '缺少本机请求标记' });
      // remote：从外网口（4502）来的，到这里已经是配对过的设备；权限跟本机一样，不再按它挡
      const ctx = { req, res, url, send, body, remote, device: device?.name || device?.id || '', deviceId: device?.id || '' };
      for (const h of handlers) if (await h(ctx)) return;
      if (req.method !== 'GET') return send(405, { error: '不支持的方法' });
      for (const f of files) if (await f(ctx)) return;
      // 清单里没写的脚本、样式、图标：web/ 里有就照发。程序更新了、主服务还没重启时，新网页引用新文件不能回 404（脚本引用失败，整个外壳就起不来）
      const file = pages[url.pathname] || open[url.pathname] || await looseFile(url.pathname);
      if (!file) {
        // 浏览器直接打开的地址（打错了、旧书签）：给一张能点回首页的说明页，不露一行 JSON；接口和资源照旧回 JSON 404
        if (/text\/html/.test(req.headers.accept || '') && !url.pathname.startsWith('/api/')) {
          res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
          return res.end(LOST);
        }
        return send(404, { error: '页面不存在' });
      }
      return await serve(file, url.pathname);   // 要 await：直接 return 一个 Promise，读文件出错时下面的 catch 接不住
    } catch (error) {
      // 客户端主动断连：不算服务出错，不刷日志也不写 500
      // （请求体读完后 req 会自己标成 destroyed，那不是断开）
      if (res.destroyed || (req.destroyed && !req.complete) || error.code === 'ECONNRESET' || error.code === 'EPIPE') return;
      // 系统层的报错（找不到文件、没权限……）带着本机路径：不原样回给客户端，记日志、回一句通用的
      const sys = !error.status && typeof error.code === 'string' && /^E[A-Z]+$/.test(error.code);
      // 写给人看的话（带 status，或者是中文的）才原样回；程序自己的英文报错只进日志
      const plain = !!error.status || /[\u3400-\u9fff]/.test(error.message || '');
      if (sys || !plain) console.error('[服务出错]', url?.pathname || '', error);
      if (!res.headersSent) {
        const status = sys ? 500 : (error.status || (plain || error instanceof SyntaxError ? 400 : 500));
        if (status === 413) {
          // 不带 Connection: close 也不立刻掐断 socket，让 req.resume() 排空剩余请求体，避免客户端还在写时触发 TCP RST 冲掉 413 响应；2 秒后仍未结束再强关防慢速占连接
          send(413, { error: error.message });
          const killer = setTimeout(() => cutRequest(req), cutMs);
          killer.unref();
          req.once('end', () => clearTimeout(killer));
        } else send(status, { error: sys ? sysSay(String(error.code)) : plain ? error.message : error instanceof SyntaxError ? '请求内容读不懂' : '服务出错了' });
      } else if (!res.writableEnded) cutResponse(res);   // 发到一半出错：不补正常结尾，对方才知道没发完
    }
  };
  const server = http.createServer(handler(false));
  // 外网口（4502）启用 HTTP/2（兼容 HTTP/1.1）：手机 WebView 与浏览器对同源 HTTP/1.1 仅有 6 条并发连接上限，多路 SSE/媒体/页面并发容易占满卡死；HTTP/2 复用单条连接彻底解除上限
  const site = tls ? http2.createSecureServer({ ...tls, allowHTTP1: true }, handler(true)) : null;
  // 手机传大文件要好几分钟：不按 Node 默认的五分钟掐断（只收请求头仍有时限）；
  // keepAliveTimeout 拉长到 65 秒（Node 默认只有 5 秒，手机/Tailscale 稍歇几秒就会被服务端主动关连接，频繁重做 TLS 握手并触发误判离线）
  server.requestTimeout = 0;
  server.keepAliveTimeout = 65000;
  server.headersTimeout = 70000;
  if (site) {
    site.requestTimeout = 0;
    site.keepAliveTimeout = 65000;
    site.headersTimeout = 70000;
    // 连进来的全部记着：带 HTTP/2 的服务没有 closeAllConnections，要全断时自己断（HTTP/1.1 的也在里面）
    const sockets = new Set(), h2Sessions = new Set();
    site.on('connection', s => { sockets.add(s); s.once('close', () => sockets.delete(s)); });
    site.on('session', s => {
      h2Sessions.add(s); s.once('close', () => h2Sessions.delete(s));
      // 上面的空闲时限管不到 HTTP/2：每半分钟问一声，连着三次对方一个字节都没来（换了网、半断的）就断开；连着三次没有请求在跑的正常收掉
      let open = 0, read = -1, quiet = 0, idle = 0;
      s.on('stream', x => { open++; x.once('close', () => { open--; }); });
      const tick = setInterval(() => {
        if (s.destroyed || s.closed) { if (s.destroyed) clearInterval(tick); else if (++quiet > 3) s.destroy(); return; }
        const now = s.socket?.bytesRead ?? 0;
        quiet = now === read ? quiet + 1 : 0; read = now; idle = open ? 0 : idle + 1;
        if (quiet >= 3) s.destroy();
        else if (idle >= 3) s.close();
        else try { s.ping(() => {}); } catch { /* 正在收 */ }
      }, h2TickMs);
      tick.unref(); s.once('close', () => clearInterval(tick));
    });
    const rawCloseIdle = site.closeIdleConnections?.bind(site);
    site.closeIdleConnections = () => {
      rawCloseIdle?.();
      for (const s of h2Sessions) { try { s.close(); } catch { /* ignore */ } }
    };
    site.closeAllConnections = () => {
      for (const s of [...h2Sessions]) { try { s.destroy(); } catch { /* ignore */ } }
      for (const s of [...sockets]) s.destroy();
    };
  }
  return { server, site, activeConns: () => [...live], recentConns: () => [...recent] };
}
