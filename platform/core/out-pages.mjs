// 对话目录里的网页（不是各页声明的生成页面）只在系统外部浏览器里打开，而且跟猫窝隔开：来路不明的脚本读不到猫窝的数据、调不了接口。
// 发的时候带 CSP sandbox（不给 allow-same-origin，页面的来源是「空」）；这样的页面取自己的脚本、样式也算跨站，不带设备 Cookie，
// 系统浏览器里又多半没配过对，所以换成一次性地址 /page/<票>/<文件>：只给这个网页和它同文件夹里网页用得上的几类文件，过 12 小时作废，设备被移除当场作废。
//   POST /api/page/open { path | url } → { url }          path 是电脑上的绝对路径，url 是 /raw/ 地址
//   GET  /api/page/go?path= | url=     → 转到那个地址      浏览器里点开的直接开新标签页用，不必先等一次回话（会被当成弹窗拦下）
//   GET  /page/<票>/<相对路径>          在认设备之前（lib/server.mjs）
import { randomBytes } from 'node:crypto';
import { realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { outPageCsp } from '../lib/csp.mjs';

const TTL = 12 * 3600e3, MAX = 500;
export const HTML = /\.html?$/i;
// 网页自己用得上的：别的（文字、JSON、表格、数据库）不经这个地址给，免得放在对话目录最上层的网页把整段对话的资料一起带出去
const ASSET = /\.(html?|m?js|css|map|wasm|svg|png|jpe?g|gif|webp|avif|ico|woff2?|ttf|otf|mp4|m4v|mov|webm|mp3|m4a|wav|ogg|pdf)$/i;
// 模块脚本、带 crossorigin 的样式和字体按跨域规则取，空来源也要放行；图片、视频不放行（页面能显示，读不出内容）
const SHARED = /\.(m?js|css|wasm|woff2?|ttf|otf)$/i;
const enc = rel => rel.split('/').map(encodeURIComponent).join('/');
const esc = t => String(t).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const STYLE = 'body{margin:0;min-height:100vh;display:grid;place-items:center;font:15px/1.6 -apple-system,"PingFang SC",sans-serif;color:var(--ink,#14151a);background:var(--paper,#fff)}main{padding:24px;text-align:center}h1{font-size:17px;margin:0 0 8px}p{margin:6px 0;color:var(--mute,#7b7f8c);word-break:break-all}button{margin:12px 4px 0;padding:6px 16px;border-radius:8px;border:1px solid var(--line,#d9dbe2);background:transparent;color:inherit;font:inherit;white-space:nowrap;cursor:pointer}button:active{opacity:.55}';
// 框里请求的（浏览器自己带的头）
export const inFrame = req => /^(i?frame|embed|object)$/i.test(req.headers['sec-fetch-dest'] || '');
// 框里点到了这样的网页（生成页面里的链接）：框里不开，给一个在浏览器里打开的钮
export function framedPage(name) {
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><script src="/i18n.js"></script><title>CatBox</title><style>${STYLE}</style><link rel="stylesheet" href="/theme.css"></head>
<body><main><h1>这个网页要在浏览器里打开</h1><p translate="no">${esc(name)}</p><button id="back" type="button">返回</button><button id="go" type="button">用浏览器打开</button></main>
<script>document.getElementById('back').onclick=()=>history.back();document.getElementById('go').onclick=()=>window.parent.postMessage({catbox:'popup',out:true,url:location.pathname+location.search},'*');</script></body></html>`;
}
// 地址作废了：这一页在系统浏览器里、多半没配过对，拿不到平台的词典和皮肤，中英文自己带
function gonePage(req) {
  const en = !/^\s*zh/i.test(req.headers['accept-language'] || 'zh');
  const [title, tip] = en ? ['This page link has expired', 'Open it again from CatBox.'] : ['这个网页的地址过期了', '回猫窝里再点开一次。'];
  return `<!doctype html><html lang="${en ? 'en' : 'zh-CN'}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>CatBox</title><style>:root{color-scheme:light dark}@media (prefers-color-scheme:dark){:root{--ink:#eceef3;--paper:#16171c;--mute:#9a9cab}}${STYLE}</style></head><body><main><h1>${title}</h1><p>${tip}</p></main></body></html>`;
}

// find({ path, url })：→ { real, own, strict } 或 null（files.mjs：在不在能看的地方、是不是平台自己或声明的页面、是不是脚本一律不许跑的）
// sendRaw(req, res, real, info, headers)：发文件；deviceAlive(id)：这台设备还在不在
export function createOutPages({ find, sendRaw, deviceAlive = async () => true, now = Date.now }) {
  const tickets = new Map();   // 票 → { dir, real, remote, device, at }
  function issue(real, { remote = false, deviceId = '' } = {}) {
    for (const [k, t] of tickets) if (now() - t.at > TTL) tickets.delete(k);
    // 同一个网页再点一次：还早就用原来的地址
    for (const [k, t] of tickets) if (t.real === real && t.remote === remote && t.device === deviceId && now() - t.at < TTL / 2) return `/page/${k}/${enc(path.basename(real))}`;
    while (tickets.size >= MAX) tickets.delete(tickets.keys().next().value);
    const key = randomBytes(20).toString('hex');
    tickets.set(key, { dir: path.dirname(real), real, remote, device: deviceId, at: now() });
    return `/page/${key}/${enc(path.basename(real))}`;
  }
  async function urlFor(q, ctx) {
    // 框里的提示页开在一次性地址上时点的：票还认就用原来的
    const again = /^\/page\/([0-9a-f]{40})\/[^?#]+/.exec(q.url), t = again && tickets.get(again[1]);
    if (t && t.remote === !!ctx.remote && t.device === (ctx.deviceId || '') && now() - t.at <= TTL) return q.url;
    const hit = await find(q);
    if (!hit) throw Object.assign(new Error('找不到这个网页'), { status: 404 });
    // 平台自己的、声明的生成页面：本机的浏览器照旧直接开原地址
    if (hit.own && !ctx.remote && q.url) return q.url;
    return issue(hit.real, ctx);
  }
  async function serve({ req, res, url, remote = false }) {
    const gone = () => { res.writeHead(410, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'X-Catbox-Missing': '1' }); res.end(gonePage(req)); };
    const none = () => { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }); res.end('404'); };
    const m = /^\/page\/([0-9a-f]{40})\/(.+)$/.exec(url.pathname), t = m && tickets.get(m[1]);
    if (!t || t.remote !== remote || now() - t.at > TTL || (t.device && !await deviceAlive(t.device))) { if (t && t.remote === remote) tickets.delete(m[1]); return gone(); }
    let rel; try { rel = decodeURIComponent(m[2]); } catch { return none(); }
    // 点开头的（.catbox、.local、.git）一律不给；软链绕出这个文件夹的也不给
    const bad = p => p.split(/[\\/]/).some(x => !x || x.startsWith('.')) || !ASSET.test(p) || /[\x00-\x1f]/.test(p);
    if (bad(rel)) return none();
    const real = await realpath(path.join(t.dir, rel)).catch(() => '');
    if (!real || !real.startsWith(t.dir + path.sep) || bad(path.relative(t.dir, real))) return none();
    const info = await stat(real).catch(() => null);
    if (!info?.isFile()) return none();
    // 离线缓存（web/sw.js）代发 /raw/ 的请求时带不上「框里的」，会一路转到这里：一样只给提示页，不留一张浏览器的报错页
    if (HTML.test(real) && inFrame(req)) { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'X-Catbox-Missing': '1' }); res.end(framedPage(path.basename(real))); return; }
    const strict = HTML.test(real) && (await find({ path: real }))?.strict;
    sendRaw(req, res, real, info, {
      'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Catbox-Missing': '1',   // 不许离线缓存存下（web/sw.js）
      ...(HTML.test(real) && !strict ? { 'Content-Security-Policy': outPageCsp } : {}),
      ...(SHARED.test(real) ? { 'Access-Control-Allow-Origin': '*' } : {}),
    }, { strict });
  }
  async function handle(ctx) {
    const { req, res, url, send, body } = ctx;
    const pick = o => ({ path: String(o.path || ''), url: String(o.url || '') });
    if (req.method === 'POST' && url.pathname === '/api/page/open') {
      try { send(200, { url: await urlFor(pick(await body()), ctx) }); } catch (e) { send(e.status || 400, { error: String(e.message || e) }); }
      return true;
    }
    if (req.method === 'GET' && url.pathname === '/api/page/go') {
      const q = pick(Object.fromEntries(url.searchParams));
      let to = '';
      try { to = await urlFor(q, ctx); } catch { /* 下面给说明页 */ }
      if (!to) { res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'X-Catbox-Missing': '1' }); res.end(gonePage(req)); return true; }
      res.writeHead(302, { Location: to, 'Cache-Control': 'no-store' }); res.end();
      return true;
    }
    return false;
  }
  return { issue, serve, handle };
}
