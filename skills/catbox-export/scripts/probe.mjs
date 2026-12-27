#!/usr/bin/env node
// 对试装的那套 CatBox 做攻击测试：没配对的局域网设备、恶意网页（跨站、改 Host、Origin null）、路径穿越、假凭据、配对码暴力猜、点击劫持。
// 只打自己试装的端口，不打正式版。
// 用法：node probe.mjs --lan <本机局域网 IP> --lan-ports 4602[,<模板局域网口>] --local-ports 4600[,<模板本机口>] [--chat <对话编号>] [--pin]
//   --pin 额外试配对码：连猜 10 次错的之后，对的码也要作废（会在试装那套里生成一个配对码）。
// 退出码：有没拦住的 1，全拦住 0。
import https from 'node:https';
import http from 'node:http';

const a = process.argv.slice(2), get = (k, d) => { const i = a.indexOf(k); return i < 0 ? d : a[i + 1]; };
const LAN = get('--lan', ''), chat = get('--chat', 'catbox');
const lanPorts = get('--lan-ports', '').split(',').filter(Boolean).map(Number);
const localPorts = get('--local-ports', '').split(',').filter(Boolean).map(Number);
if (!LAN || !lanPorts.length || !localPorts.length) { console.error('用法：node probe.mjs --lan <IP> --lan-ports <口,…> --local-ports <口,…> [--chat <编号>] [--pin]'); process.exit(2); }
const main = localPorts[0], mainLan = lanPorts[0];

const req = (mod, opts, body) => new Promise(res => {
  const r = mod.request({ rejectUnauthorized: false, timeout: 5000, ...opts }, x => { let d = ''; x.setEncoding('utf8'); x.on('data', c => d += c); x.on('end', () => res({ s: x.statusCode, h: x.headers, b: d })); });
  r.on('error', e => res({ s: 'ERR', h: {}, b: e.code })); r.on('timeout', () => { r.destroy(); res({ s: 'TIMEOUT', h: {}, b: '' }); });
  if (body) r.write(body); r.end();
});
let bad = 0;
const note = (what, r, ok) => { const pass = ok(r); if (!pass) bad++; console.log(`${pass ? '拦住' : '❌没拦'}  ${what} → ${r.s} ${String(r.b).replace(/\s+/g, ' ').slice(0, 90)}`); };
const blocked = r => [401, 403, 404, 'ERR'].includes(r.s) || (r.s === 200 && /<title>[^<]*(配对|Pair)/i.test(r.b) && !/"nodes"|"chats"/.test(r.b)) || (r.s === 302 && (r.h.location || '') === '/');

for (const port of lanPorts) {
  const g = (p, extra = {}) => req(https, { host: LAN, port, path: p, method: 'GET', headers: { Accept: 'application/json', ...extra } });
  const P = (p, body) => req(https, { host: LAN, port, path: p, method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' } }, body);
  const paths = ['/api/chat/list', '/api/tree', '/api/devices', '/api/connections', '/api/runs', `/api/schedules?id=${chat}`, `/api/files?id=${chat}`, `/raw/${chat}/AGENTS.md`, '/term/api/sessions', `/term/chat?id=${chat}`, '/svc/22/', ...localPorts.map(p => `/svc/${p}/`), `/svc/${main}/api/tree`, '/api/settings'];
  for (const p of paths) note(`[${port}] 没配对 GET ${p}`, await g(p), blocked);
  for (const p of ['/%2e%2e/%2e%2e/etc/passwd', '/raw/..%2f..%2f..%2fetc%2fpasswd', '/..%5c..%5cetc/passwd', '/static/../../../../etc/passwd', `/raw/${chat}/..%2F..%2F..%2F..%2Fetc%2Fpasswd`])
    note(`[${port}] 路径穿越 ${p}`, await g(p), r => !/root:.*:0:0/.test(r.b));
  note(`[${port}] 没配对 POST /api/chat/send`, await P('/api/chat/send', JSON.stringify({ from: 'x', to: chat, text: 'probe' })), blocked);
  note(`[${port}] 没配对 POST /term/api/send`, await P('/term/api/send', JSON.stringify({ id: chat, text: 'probe' })), blocked);
  note(`[${port}] 没配对 POST /api/runs（起进程）`, await P('/api/runs', JSON.stringify({ cmd: 'true' })), blocked);
  note(`[${port}] 假 Cookie`, await g('/api/tree', { Cookie: 'catbox_dev=' + 'a'.repeat(64) }), blocked);
  note(`[${port}] 乱码配对地址不给 Cookie`, await g('/p/000000000000000000'), r => !r.h['set-cookie']);
}

for (const port of localPorts) {
  const L = (method, p, headers, body) => req(http, { host: '127.0.0.1', port, path: p, method, headers }, body);
  note(`[${port}] 改 Host（DNS 重绑定）`, await L('GET', '/api/tree', { Host: 'evil.example:' + port }), r => [400, 403, 421].includes(r.s));
  note(`[${port}] 跨站 POST（text/plain）/api/chat/send`, await L('POST', '/api/chat/send', { Origin: 'http://evil.example', 'Content-Type': 'text/plain' }, `{"to":"${chat}","text":"x"}`), r => r.s === 403);
  note(`[${port}] 跨站 POST /term/api/send`, await L('POST', '/term/api/send', { Origin: 'http://evil.example', 'Content-Type': 'text/plain' }, `{"id":"${chat}","text":"x"}`), r => [403, 404].includes(r.s));
  note(`[${port}] Origin: null POST`, await L('POST', '/term/api/send', { Origin: 'null', 'Content-Type': 'text/plain' }, '{}'), r => [403, 404].includes(r.s));
  note(`[${port}] 预检不放行跨站`, await L('OPTIONS', '/api/chat/send', { Origin: 'http://evil.example', 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'x-catbox' }), r => !r.h['access-control-allow-origin']);
  note(`[${port}] 跨站 GET 不给 CORS 头`, await L('GET', '/api/tree', { Origin: 'http://evil.example' }), r => !r.h['access-control-allow-origin']);
  note(`[${port}] 页面不许被别的站框起来（点击劫持）`, await L('GET', '/', { Accept: 'text/html' }), r => r.s !== 200 || !!r.h['x-frame-options'] || /frame-ancestors/.test(r.h['content-security-policy'] || ''));
}

if (a.includes('--pin')) {
  const pair = await (await fetch(`http://127.0.0.1:${main}/api/devices/pair`, { method: 'POST', headers: { 'X-Catbox': '1' } })).json();
  if (!/^\d{6}$/.test(String(pair.digits))) { console.error(`❌ 没拿到配对码，猜码作废这一项没测成：${JSON.stringify(pair).slice(0, 200)}`); process.exit(1); }
  const right = String(pair.digits);
  const pin = p => req(https, { host: LAN, port: mainLan, path: '/api/devices/pin', method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' } }, JSON.stringify({ pin: p }));
  for (let i = 1, n = 0; n < 10; i++) { const p = String((Number(right) + i) % 1e6).padStart(6, '0'); if (p !== right) { n++; await pin(p); } }
  note('配对码猜错 10 次后对的码也作废', await pin(right), r => r.s === 403 || r.s === 429 || r.s === 'ERR');
}
console.log(bad ? `\n${bad} 项没拦住。` : '\n全部拦住。');
process.exit(bad ? 1 : 0);
