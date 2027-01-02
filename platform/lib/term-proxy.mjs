// 对话服务（term/term-server.mjs，单独一个进程、只听本机）的转发：客户端只认CatBox主服务这一个入口，/term/ 下面的请求去掉 /term 原样转过去、带上它的口令（口令不出服务端）。
// 改东西的请求只认同一个来源发的；对话服务“只许本机页面嵌”放宽成同一个来源（页面和对话都在这个入口下面）。
import http from 'node:http';
import { selfFramed } from './csp.mjs';
import { proxyReqHeaders, relayBody, relayRequest } from './proxy-relay.mjs';

// 整页打开对话页（浏览器要 HTML）时对话服务不在：给一张自己重试的等待页，通了换回真页面；接口请求照旧回 JSON（对话页靠 proxy: true 认出是暂时的）
const WAIT_PAGE = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<style>:root{color-scheme:light dark}body{margin:0;background:var(--paper,transparent)}</style><link rel="stylesheet" href="/loading.css"><link rel="stylesheet" href="/theme.css" id="theme"></head>
<body><div id="t" class="cb-loading cb-page" role="status" aria-label="对话服务正在启动"></div>
<script>
const applyLang=v=>{document.getElementById('t').ariaLabel=v==='en'?'Starting the chat service':'对话服务正在启动'};
const q=new URLSearchParams(location.search),ql=q.get('lang');
const sl=(()=>{try{return localStorage.getItem('catbox.lang')}catch{return null}})();
const bl=/^zh\\b/i.test(navigator.language||'')?'zh':'en';
applyLang(ql==='zh'||ql==='en'?ql:(sl==='zh'||sl==='en'?sl:bl));
addEventListener('message',e=>{if(e.data?.catbox==='lang'&&(e.data.lang==='zh'||e.data.lang==='en'))applyLang(e.data.lang)});
if('BroadcastChannel'in window)new BroadcastChannel('catbox-theme').onmessage=()=>{const l=document.getElementById('theme');if(l)l.href='/theme.css?t='+Date.now()};
const tick=async()=>{try{const r=await fetch(location.href,{cache:'no-store',headers:{Accept:'application/json'}});if(r.ok){location.reload();return}}catch{}setTimeout(tick,2000)};setTimeout(tick,2000);
</script></body></html>`;
const wantsPage = req => req.method === 'GET' && /text\/html/.test(req.headers.accept || '');

// settled(对话)：说好要换 Agent、还没真换过去的，等换好再答（最多等 SWITCH_MS）
export const SWITCH_MS = 10000;
const SWITCH_FIRST = new Set(['/api/open', '/api/agent/send']);
export function createTermProxy({ termInfo, settled = null }) {
  const proxyErr = (res, status, msg, req) => {
    if (res.headersSent) return;   // 已经在转上游的回话：断没断由 relayBody 收尾，这里补一个正常结尾会把半截当成发完了
    if (req && wantsPage(req)) {
      const page = Buffer.from(WAIT_PAGE);
      res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': page.length, 'Cache-Control': 'no-store' });
      return res.end(page);
    }
    const body = Buffer.from(JSON.stringify({ error: msg, proxy: true }));
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': body.length, 'Cache-Control': 'no-store' });
    res.end(body);
  };
  return async function term(req, res, url) {
    const origin = req.headers.origin;
    if (req.method !== 'GET' && origin) {
      let ok = false;
      try {
        const o = new URL(origin);
        const wantProto = req.socket?.encrypted ? 'https:' : 'http:';
        ok = o.protocol === wantProto && o.host.toLowerCase() === String(req.headers.host || req.headers[':authority'] || '').toLowerCase();
      } catch { ok = false; }
      if (!ok) { res.writeHead(403); return res.end(); }
    }
    const sub = url.pathname.slice('/term'.length);
    // 双斜杠开头的会被对话服务当成「主机名 + 路径」，下面按路径拦的全拦不住
    if (sub.startsWith('//')) return proxyErr(res, 404, '没有这个地址');
    // 对话服务的关停接口只允许本机收工脚本直接拿 term.json 口令调，绝不经 /term/ 代理暴露给前端或配对设备
    if (sub === '/api/quit' || sub.startsWith('/api/quit/')) {
      const body = Buffer.from(JSON.stringify({ error: '禁止经代理关闭对话服务' }));
      res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': body.length, 'Cache-Control': 'no-store' });
      return res.end(body);
    }
    if (sub === '/api/forget' || sub.startsWith('/api/forget/')) return proxyErr(res, 403, '只允许平台清记录');
    if (sub === '/api/agent/note' || sub.startsWith('/api/agent/note/')) return proxyErr(res, 403, '只允许平台写入运行记录');
    // 刚换了 Agent：发的话、重新打开都等旧的收掉、新的接上，不落到旧的那家
    if (settled && SWITCH_FIRST.has(sub)) {
      let timer;
      await Promise.race([settled(url.searchParams.get('id') || ''), new Promise(r => { timer = setTimeout(r, SWITCH_MS); })]);
      clearTimeout(timer);
    }
    const t = await termInfo();
    if (res.destroyed) return;   // 等的时候对方走了
    if (!t) return proxyErr(res, 503, '对话服务正在重启', req);
    const headers = { ...proxyReqHeaders(req.headers), host: `127.0.0.1:${t.port}`, authorization: `Bearer ${t.token}` };
    delete headers.cookie; delete headers.origin; delete headers.referer;
    const up = http.request({ host: '127.0.0.1', port: t.port, path: sub + url.search, method: req.method, headers }, r => {
      // 口令不认（运行目录记着的端口上已经不是这一套的对话服务）：当成对话服务暂时不在，不把它的报错原样交给页面
      if (r.statusCode === 403 && r.headers['x-catbox-auth'] === 'bad') { r.resume(); return proxyErr(res, 503, '对话服务正在重启', req); }
      const out = { ...r.headers };
      if (out['content-security-policy']) out['content-security-policy'] = selfFramed(out['content-security-policy']);
      delete out['set-cookie'];
      res.writeHead(r.statusCode || 502, out);
      relayBody(r, res);
    });
    up.on('error', () => proxyErr(res, 502, '对话服务正在重启', req));
    relayRequest(req, res, up);
  };
}
