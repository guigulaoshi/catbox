// 本机项目服务的反向代理（/svc/<端口>/…）：手机和外网配对设备走主服务的 4502 就能打开各项目只听 127.0.0.1 的页面和接口（如剪辑、录像、直播、数据）。
// 只放行项目树里登记过的端口，平台自己的端口（主服务、对外口、对话服务）永远不转：转过去的请求来自 127.0.0.1，会被当成本机，借道拿到只给本机的接口；不把 CatBox 的凭据（Cookie）传给上游服务；非 GET 请求校验同源。
// HTML 页面重写根绝对路径并注入极简脚本（页面不许内嵌脚本的改引同源文件，见 shimWay）：fetch、XHR、EventSource 和脚本里设的图片、视频、内嵌页地址（src、poster、srcset）补上 /svc/<端口> 前缀；
// 别的（拼出来的 HTML、样式里的图、模块）靠同源 Referer 兜底。没带前缀的整页（内嵌页、location.href 跳走的）转到带前缀的地址，不然它自己再取的东西认不出是哪个端口的。
import { createHash } from 'node:crypto';
import http from 'node:http';
import { selfFramed } from './csp.mjs';
import { onCut, proxyReqHeaders, relayBody, relayRequest } from './proxy-relay.mjs';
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
    const reqHost = req.headers.host || req.headers[':authority'];
    if (reqHost && u.host !== reqHost) return 0;
    const m = SVC_RE.exec(u.pathname);
    return m ? parsePort(m[1]) : 0;
  } catch { return 0; }
}

// 在页面里跑（转成文字注入）：脚本设的地址补前缀。页面读回来（getAttribute）还是它自己写的那个，拿来比对、判断换没换的照旧
function patchSrc(rw) {
  const KEYS = new Set(['src', 'poster', 'srcset']), given = new WeakMap(), E = Element.prototype, set = E.setAttribute, get = E.getAttribute;
  const fix = (el, k, v) => {
    if (v instanceof URL) v = v.href;
    if (typeof v !== 'string') return v;
    // 写成本站绝对地址的也算
    const own = u => { const o = location.origin; return rw(u.startsWith(o + '/') ? u.slice(o.length) : u); };
    const to = k === 'srcset' ? v.replace(/(^\s*|,\s*)([^\s,]+)/g, (_, a, u) => a + own(u)) : own(v), had = given.get(el) || {};
    if (to === v) delete had[k]; else had[k] = [v, to];
    given.set(el, had);
    return to;
  };
  for (const [C, ...keys] of [['HTMLImageElement', 'src', 'srcset'], ['HTMLSourceElement', 'src', 'srcset'], ['HTMLMediaElement', 'src'], ['HTMLVideoElement', 'poster'], ['HTMLIFrameElement', 'src'], ['HTMLEmbedElement', 'src'], ['HTMLTrackElement', 'src'], ['HTMLScriptElement', 'src']]) {
    const P = window[C]?.prototype;
    for (const k of keys) {
      const d = P && Object.getOwnPropertyDescriptor(P, k);
      if (d?.set) Object.defineProperty(P, k, { ...d, set(v) { d.set.call(this, fix(this, k, v)); } });
    }
  }
  E.setAttribute = function (k, v) { const n = String(k).toLowerCase(); return set.call(this, k, KEYS.has(n) ? fix(this, n, v) : v); };
  E.getAttribute = function (k) { const v = get.call(this, k), had = given.get(this)?.[String(k).toLowerCase()]; return had && had[1] === v ? had[0] : v; };
  const A = window.Audio;
  if (A) { window.Audio = function (u) { return u === undefined ? new A() : new A(rw(u)); }; window.Audio.prototype = A.prototype; }
}

function shimCode(prefix) {
  // 转发到同源 /svc/<端口>/ 的页面共享浏览器 HTTP/1.1 6 条同源连接上限：
  // 被 CatBox 外壳 data-off 藏到后台的模板 iframe 自动挂起 EventSource，切回可见时无缝重连，避免多开几个模板页就把全站连接池占满；
  // 同时在 <head> 最前面按 ?tone= 或同源父窗口 colorScheme 同步写好 data-mode 与 color-scheme，防止模板页刷新首帧闪白
  return `(function(){(function(){var r=document.documentElement;if(!r)return;var t='';try{t=new URLSearchParams(location.search).get('tone')||'';}catch(e){}if(t!=='dark'&&t!=='light'){try{if(window.parent&&window.parent!==window){var c=window.parent.getComputedStyle(window.parent.document.documentElement).colorScheme||'';if(c==='dark'||c==='light')t=c;}}catch(e){}}if(t!=='dark'&&t!=='light'){try{t=matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light';}catch(e){}}if(t==='dark'||t==='light'){r.dataset.mode=t;r.style.colorScheme=t;}})();var P=${JSON.stringify(prefix)};function rw(u){if(typeof u==='string'&&u.startsWith('/')&&!u.startsWith('//')&&!u.startsWith('/svc/'))return P+u;return u;}var f=window.fetch;if(f)window.fetch=function(i,o){if(typeof i==='string')i=rw(i);else if(i&&typeof Request!=='undefined'&&i instanceof Request){var u=new URL(i.url);if(u.origin===location.origin){var p=u.pathname+u.search,nu=rw(p);if(nu!==p)i=new Request(nu,i);}}return f.call(this,i,o);};var ES=window.EventSource;if(ES){var pool=[],mo=null;function off(){try{var fe=window.frameElement;if(!fe)return false;return fe.hasAttribute('data-off')||!!(fe.closest&&fe.closest('[data-off]'));}catch(e){return false;}}function sync(){var h=off();for(var i=0;i<pool.length;i++)pool[i]._sync(h);}function watchFrame(){try{var fe=window.frameElement;if(fe&&typeof MutationObserver!=='undefined'){if(mo)mo.disconnect();mo=new MutationObserver(sync);for(var el=fe;el&&el.nodeType===1;el=el.parentElement){mo.observe(el,{attributes:true,attributeFilter:['data-off']});if(el.id==='views'||el.id==='talks')break;}}}catch(e){}}watchFrame();window.addEventListener('pagehide',function(){if(mo){mo.disconnect();mo=null;}for(var i=0;i<pool.length;i++)pool[i]._drop();});window.addEventListener('pageshow',function(e){if(e&&e.persisted){watchFrame();sync();}});function capOf(opt){return typeof opt==='boolean'?opt:!!(opt&&opt.capture);}function ManagedES(u,o){var self=this,url=rw(u),real=null,closed=false,ls=[],ons={open:null,message:null,error:null};function bind(es){for(var k in ons)if(ons[k])es['on'+k]=ons[k];for(var i=0;i<ls.length;i++)es.addEventListener(ls[i][0],ls[i][3],ls[i][2]);}function open(){if(closed||real)return;real=new ES(url,o);bind(real);}function drop(){if(!real)return;try{real.close();}catch(e){}real=null;}self._sync=function(h){if(closed)return;if(h)drop();else open();};self._drop=drop;self.addEventListener=function(t,fn,opt){if(!fn)return;var cap=capOf(opt);if(ls.some(function(x){return x[0]===t&&x[1]===fn&&x[4]===cap;}))return;var wrap=(opt&&typeof opt==='object'&&opt.once)?function(ev){self.removeEventListener(t,fn,opt);return typeof fn==='function'?fn.call(this,ev):fn.handleEvent&&fn.handleEvent(ev);}:fn;ls.push([t,fn,opt,wrap,cap]);if(real)real.addEventListener(t,wrap,opt);};self.removeEventListener=function(t,fn,opt){var cap=capOf(opt);for(var i=ls.length-1;i>=0;i--){if(ls[i][0]===t&&ls[i][1]===fn&&ls[i][4]===cap){if(real)real.removeEventListener(t,ls[i][3],ls[i][2]);ls.splice(i,1);}}};self.dispatchEvent=function(ev){return real?real.dispatchEvent(ev):false;};self.close=function(){closed=true;drop();var idx=pool.indexOf(self);if(idx>=0)pool.splice(idx,1);};['open','message','error'].forEach(function(k){Object.defineProperty(self,'on'+k,{get:function(){return ons[k];},set:function(v){ons[k]=v;if(real)real['on'+k]=v;}});});Object.defineProperty(self,'readyState',{get:function(){return closed?2:(real?real.readyState:0);}});Object.defineProperty(self,'url',{get:function(){return real?real.url:url;}});Object.defineProperty(self,'withCredentials',{get:function(){return real?real.withCredentials:!!(o&&o.withCredentials);}});pool.push(self);if(!off())open();}ManagedES.CONNECTING=ManagedES.prototype.CONNECTING=0;ManagedES.OPEN=ManagedES.prototype.OPEN=1;ManagedES.CLOSED=ManagedES.prototype.CLOSED=2;window.EventSource=ManagedES;}var xo=XMLHttpRequest.prototype.open;XMLHttpRequest.prototype.open=function(m,u){var a=[].slice.call(arguments);a[1]=rw(u);return xo.apply(this,a);};(${patchSrc})(rw);})();`;
}
// 页面的内容安全策略许不许内嵌脚本：许的直接写进页面（inline）；只许同源文件的（script-src 'self'，内嵌的会整段被浏览器拦下）引一个文件（file）；都不许的不注入，靠来源页兜底
export function shimWay(csp) {
  const rules = new Map(String(csp || '').split(';').map(x => x.trim().split(/\s+/)).filter(x => x[0]).map(([k, ...v]) => [k.toLowerCase(), v.map(t => t.toLowerCase())]));
  const src = rules.get('script-src-elem') || rules.get('script-src') || rules.get('default-src');
  if (!src || (src.includes("'unsafe-inline'") && !src.some(t => /^'(?:nonce-|sha\d+-|strict-dynamic)/.test(t)))) return 'inline';
  return src.includes("'self'") || src.includes('*') ? 'file' : '';
}
const SHIM_PATH = /^\/__catbox\/shim-[0-9a-f]+\.js$/, shimFiles = new Map();
const shimFile = port => { if (!shimFiles.has(port)) { const code = shimCode(`/svc/${port}`); shimFiles.set(port, { code, path: `/svc/${port}/__catbox/shim-${createHash('sha256').update(code).digest('hex').slice(0, 12)}.js` }); } return shimFiles.get(port); };

function rewriteHtml(html, port, csp) {
  const prefix = `/svc/${port}`, way = shimWay(csp);
  const shim = way === 'inline' ? `<script>${shimCode(prefix)}</script>` : way === 'file' ? `<script src="${shimFile(port).path}"></script>` : '';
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
        ok = o.protocol === wantProto && o.host.toLowerCase() === String(req.headers.host || req.headers[':authority'] || '').toLowerCase();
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
    // 注入的脚本自己那份文件：名字带内容指纹，换了代码就是新地址
    if (m && req.method === 'GET' && SHIM_PATH.test(m[2] || '')) {
      const { code, path } = shimFile(port);
      res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': url.pathname === path ? 'private, max-age=31536000, immutable' : 'no-store', 'X-Content-Type-Options': 'nosniff' });
      return res.end(code);
    }
    // 端口上是别套猫窝的服务：不转
    if (await foreign(port)) {
      if (page) { res.writeHead(302, { Location: `/raw/catbox/tabs/wait/index.html?why=foreign&port=${port}` }); return res.end(); }
      res.writeHead(409, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(JSON.stringify({ error: '端口上是另一套猫窝的服务，没有连它' }));
    }
    if (res.destroyed) return;   // 等的时候对方走了
    // 没带前缀的整页：转到带前缀的地址（取东西的不转，直接给）
    if (!m && page && [undefined, 'document', 'iframe', 'frame'].includes(req.headers['sec-fetch-dest'])) { res.writeHead(302, { Location: `/svc/${port}${upPath}`, 'Cache-Control': 'no-store' }); return res.end(); }
    if (!guest) onUse(port);
    const headers = { ...proxyReqHeaders(req.headers), host: `127.0.0.1:${port}` };
    if (origin) headers.origin = `http://127.0.0.1:${port}`;
    delete headers.cookie;
    // 浏览器那头看到的地址（服务写 CSP 里的绝对地址要用）
    headers['x-catbox-base'] = `${req.socket?.encrypted ? 'https' : 'http'}://${req.headers.host || req.headers[':authority'] || ''}/svc/${port}`;
    delete headers.referer;
    delete headers['accept-encoding'];
    let told = false;
    const failed = () => {
      if (told || res.destroyed || res.headersSent) return;   // 已经在转的：断没断由 relayBody 收尾，不补正常结尾
      told = true;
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
          if (told || res.destroyed || res.headersSent) return;
          const buf = Buffer.from(rewriteHtml(Buffer.concat(chunks).toString('utf8'), port, out['content-security-policy']), 'utf8');
          delete out['content-encoding'];
          delete out['transfer-encoding'];
          out['content-length'] = String(buf.length);
          res.writeHead(status, out);
          res.end(buf);
        });
        return;
      }
      // 脚本、样式、图片，服务自己没给版本号的：补一个，没变就不重发（流式累计超 4 MiB 放弃缓冲直接透传防内存暴涨）
      const MAX_ETAG_BYTES = 4 << 20;
      if (status === 200 && req.method === 'GET' && !req.headers.range && !out.etag && !/no-store/.test(String(out['cache-control'] || '')) && /^(?:text\/(?:css|javascript)|application\/javascript|image\/)/.test(ctype) && Number(out['content-length'] || 0) < MAX_ETAG_BYTES) {
        const chunks = [];
        let total = 0, overflow = false;
        r.on('data', c => {
          if (overflow) return;
          total += c.length;
          if (total > MAX_ETAG_BYTES) {
            overflow = true;
            if (!told && !res.destroyed && !res.headersSent) {
              res.writeHead(200, out);
              for (const b of chunks) res.write(b);
              chunks.length = 0;
              res.write(c);
              relayBody(r, res);
            }
            return;
          }
          chunks.push(c);
        });
        onCut(r, failed);
        r.on('end', () => {
          if (overflow || told || res.destroyed || res.headersSent) return;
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
  // 平台自己的等待页除外：它是从那一页里转过来的，来源页也带着端口，再转回去就没完没了
  handle.match = (req, url) => SVC_RE.test(url.pathname) || (!url.pathname.startsWith('/raw/catbox/tabs/wait/') && !!refererPort(req));
  return handle;
}
