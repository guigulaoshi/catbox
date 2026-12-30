// 本机项目服务的反向代理（/svc/<端口>/…）：手机和外网配对设备走主服务的 4502 就能打开各项目只听 127.0.0.1 的页面和接口（如剪辑、录像、直播、数据）。
// 只放行项目树里登记过的端口，平台自己的端口（主服务、对外口、对话服务）永远不转：转过去的请求来自 127.0.0.1，会被当成本机，借道拿到只给本机的接口；不把 CatBox 的凭据（Cookie）传给上游服务；非 GET 请求校验同源。
// HTML 页面重写根绝对路径并注入极简脚本给 fetch/XHR/EventSource 补上 /svc/<端口> 前缀；JS/CSS 动态加载的根路径靠同源 Referer 兜底。
import http from 'node:http';
import { selfFramed } from './csp.mjs';
import { onCut, relayBody, relayRequest } from './proxy-relay.mjs';
import { etagOf, sameTag } from './slim.mjs';

const SVC_RE = /^\/svc\/(\d+)(\/.*)?$/;

function parsePort(n) {
  const p = Number(n);
  return Number.isInteger(p) && p >= 1024 && p <= 65535 ? p : 0;
}

// 剪辑里的 HTML 动画关在隔离的框里，来源是空的、不带设备的 Cookie：读它自己包里的文件靠地址里 64 位的口令认（由那个服务验，猜不到、只读、只管一个包）。
// 只放行这一种地址，别的照样要配过对
export const ticketed = (req, url) => req.method === 'GET' && /^\/svc\/\d+\/vibecut\/graphic\/[0-9a-f]{64}\/[^?]*$/.test(url.pathname) && !/(?:^|\/|%2f|%5c|\\)(?:\.|%2e){2}(?:$|\/|%2f|%5c|\\)/i.test(url.pathname);

export function refererPort(req) {
  const ref = req.headers.referer;
  if (!ref) return 0;
  try {
    const u = new URL(ref);
    if (req.headers.host && u.host !== req.headers.host) return 0;
    const m = SVC_RE.exec(u.pathname);
    return m ? parsePort(m[1]) : 0;
  } catch { return 0; }
}

function rewriteHtml(html, port) {
  const prefix = `/svc/${port}`;
  const shim = `<script>(function(){var P=${JSON.stringify(prefix)};function rw(u){if(typeof u==='string'&&u.startsWith('/')&&!u.startsWith('//')&&!u.startsWith('/svc/'))return P+u;return u;}var f=window.fetch;if(f)window.fetch=function(i,o){if(typeof i==='string')i=rw(i);else if(i&&typeof Request!=='undefined'&&i instanceof Request){var u=new URL(i.url);if(u.origin===location.origin){var p=u.pathname+u.search,nu=rw(p);if(nu!==p)i=new Request(nu,i);}}return f.call(this,i,o);};var ES=window.EventSource;if(ES)window.EventSource=function(u,o){return new ES(rw(u),o);};var xo=XMLHttpRequest.prototype.open;XMLHttpRequest.prototype.open=function(m,u){var a=[].slice.call(arguments);a[1]=rw(u);return xo.apply(this,a);};})();</script>`;
  let out = html.replace(/(\b(?:src|href|action|poster)\s*=\s*)(["'])\/(?!\/|svc\/)/gi, `$1$2${prefix}/`);
  if (/<head(?:\s[^>]*)?>/i.test(out)) out = out.replace(/<head(?:\s[^>]*)?>/i, m => m + shim);
  else out = shim + out;
  return out;
}

// onUse(端口)：有请求经过就记一下（服务按需起停，算在用）；wake(端口, 等多久)：服务睡着时叫醒它，等它听上
export function createSvcProxy({ allowedPorts, ownPorts = async () => [], onUse = () => {}, wake = null, foreign = async () => false }) {
  // guest：没配对的（只凭地址里的口令，见 ticketed）：不叫醒服务、不算在用
  async function handle(req, res, url, { guest = false } = {}) {
    const page = !guest && req.method === 'GET' && /text\/html/.test(req.headers.accept || '');
    const origin = req.headers.origin;
    if (req.method !== 'GET' && req.method !== 'HEAD' && origin) {
      let ok = false;
      try {
        const o = new URL(origin);
        const wantProto = req.socket?.encrypted ? 'https:' : 'http:';
        ok = o.protocol === wantProto && o.host.toLowerCase() === String(req.headers.host || '').toLowerCase();
      } catch { ok = false; }
      if (!ok) {
        res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ error: '禁止跨站请求' }));
      }
    }
    let port = 0, upPath = '';
    const m = SVC_RE.exec(url.pathname);
    if (m) {
      port = parsePort(m[1]);
      upPath = (m[2] || '/') + url.search;
    } else {
      port = refererPort(req);
      upPath = url.pathname + url.search;
    }
    if (!port) { res.writeHead(404); return res.end(); }
    if ((await ownPorts()).map(Number).includes(port)) {
      res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: '不转发到平台自己的端口' }));
    }
    const allowed = await allowedPorts();
    if (!allowed || !allowed.has(port)) {
      res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: '端口没在任何对话里登记' }));
    }
    // 端口上是别套猫窝的服务：不转
    if (await foreign(port)) {
      if (page) { res.writeHead(302, { Location: `/raw/catbox/tabs/wait/index.html?why=foreign&port=${port}` }); return res.end(); }
      res.writeHead(409, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: '端口上是另一套猫窝的服务，没有连它' }));
    }
    if (res.destroyed) return;   // 等的时候对方走了
    if (!guest) onUse(port);
    const headers = { ...req.headers, host: `127.0.0.1:${port}` };
    if (origin) headers.origin = `http://127.0.0.1:${port}`;
    delete headers.cookie;
    // 浏览器那头看到的地址（服务写 CSP 里的绝对地址要用）
    headers['x-catbox-base'] = `${req.socket?.encrypted ? 'https' : 'http'}://${req.headers.host}/svc/${port}`;
    delete headers.referer;
    delete headers['accept-encoding'];
    let told = false;
    const failed = () => {
      if (told || res.destroyed) return;
      told = true;
      if (!res.headersSent) {
        // 浏览器直接打开的页面：服务睡着就叫醒、等它听上再让浏览器重来一次；叫不起来换成平台等待页（服务起来自己换回）；接口请求照旧给 502
        if (page) {
          const safeSelf = /^\/(?![/\\])/.test(req.url) && !/[\x00-\x1f]/.test(req.url) ? req.url : '';
          const wait = `/raw/catbox/tabs/wait/index.html?url=${encodeURIComponent(safeSelf)}`;
          if (!wake) { res.writeHead(302, { Location: wait }); res.end(); return; }
          void wake(port, 15000).catch(() => null).then(r => {
            if (res.destroyed || res.headersSent) return;
            res.writeHead(302, { Location: r?.up && safeSelf ? safeSelf : wait });
            res.end();
          });
          return;
        }
        res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('服务没开或连不上');
      } else res.end();
    };
    const up = http.request({ host: '127.0.0.1', port, path: upPath, method: req.method, headers }, r => {
      const out = { ...r.headers };
      delete out['x-frame-options'];
      delete out['set-cookie'];
      out['referrer-policy'] = 'same-origin';
      if (out['content-security-policy']) {
        out['content-security-policy'] = selfFramed(out['content-security-policy']);
      }
      if (out.location) {
        const loc = String(out.location);
        if (loc.startsWith('//')) delete out.location;
        else if (loc.startsWith('/') && !loc.startsWith('/svc/')) out.location = `/svc/${port}${loc}`;
        else if (loc.startsWith(`http://127.0.0.1:${port}/`)) out.location = `/svc/${port}${loc.slice(`http://127.0.0.1:${port}`.length)}`;
      }
      const ctype = String(out['content-type'] || '');
      const status = r.statusCode || 502;
      if (ctype.includes('text/html') && status >= 200 && status < 300 && req.method !== 'HEAD') {
        const chunks = [];
        r.on('data', c => chunks.push(c));
        onCut(r, failed);
        r.on('end', () => {
          const buf = Buffer.from(rewriteHtml(Buffer.concat(chunks).toString('utf8'), port), 'utf8');
          delete out['content-encoding'];
          delete out['transfer-encoding'];
          out['content-length'] = String(buf.length);
          res.writeHead(status, out);
          res.end(buf);
        });
        return;
      }
      // 脚本、样式、图片，服务自己没给版本号的：补一个，没变就不重发
      if (status === 200 && req.method === 'GET' && !req.headers.range && !out.etag && !/no-store/.test(String(out['cache-control'] || '')) && /^(?:text\/(?:css|javascript)|application\/javascript|image\/)/.test(ctype) && Number(out['content-length'] || 0) < 4 << 20) {
        const chunks = [];
        r.on('data', c => chunks.push(c));
        onCut(r, failed);
        r.on('end', () => {
          const buf = Buffer.concat(chunks);
          delete out['transfer-encoding'];
          out.etag = etagOf(buf);
          out['cache-control'] ||= 'no-cache';
          if (sameTag(req, out.etag)) { delete out['content-length']; res.writeHead(304, out); return res.end(); }
          out['content-length'] = String(buf.length);
          res.writeHead(200, out);
          res.end(buf);
        });
        return;
      }
      res.writeHead(status, out);
      relayBody(r, res);
    });
    up.on('error', failed);
    relayRequest(req, res, up);
  }
  handle.match = (req, url) => SVC_RE.test(url.pathname) || !!refererPort(req);
  return handle;
}
