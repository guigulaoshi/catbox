#!/usr/bin/env node
// 安全重启 CatBox 托管的模板按需服务：走平台 POST /api/procs/restart（按 procs.json 进程树与监听端口精确启停，绝不误杀客户端进程；busy 时默认拒绝）
// 用法：
//   node platform/bin/svc-restart.mjs <端口|服务名> [--owner <对话编号>] [--force] [--wait <毫秒>]
import '../lib/help.mjs';
const args = process.argv.slice(2);
let target = '', owner = '', force = false, wait = 15000;
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '--force') force = true;
  else if (a === '--owner') owner = args[++i] || '';
  else if (a === '--wait') wait = Number(args[++i]) || 15000;
  else if (!a.startsWith('-') && !target) target = a;
}
if (!target) {
  console.error('用法：node platform/bin/svc-restart.mjs <端口|服务名> [--owner <对话编号>] [--force]');
  process.exit(2);
}
const api = (process.env.CATBOX_API || `http://127.0.0.1:${process.env.CATBOX_PORT || 4500}`).replace(/\/$/, '');
const payload = /^\d+$/.test(target) ? { port: Number(target), owner, wait, force } : { name: target, owner, wait, force };
const r = await fetch(`${api}/api/procs/restart`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' },
  body: JSON.stringify(payload),
  signal: AbortSignal.timeout(Math.max(wait + 15000, 30000)),
}).catch(() => { console.error('连不上 CatBox 主服务，没有重启'); process.exit(1); });
const j = await r.json().catch(() => ({}));
if (!r.ok) {
  console.error(j.error || `重启失败（HTTP ${r.status}）`);
  process.exit(1);
}
console.log(`已重启「${j.name}」（${j.owner}${j.port ? `，端口 ${j.port}` : ''}）${j.up ? '，已就绪' : '，尚未听上端口'}`);
if (j.port && !j.up) process.exit(1);
