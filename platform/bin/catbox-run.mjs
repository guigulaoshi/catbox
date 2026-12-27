#!/usr/bin/env node
// 在后台起要一直跑的东西（开发服务、试用版外壳、模拟器、验收用的整套）：经平台起，记着是哪段对话起的，
// 对话闲了（默认 15 分钟）、对话没了、工作目录没了平台自动收。不要用 nohup / & 自己甩到后台。
//
//   catbox-run [--name 名字] [--port 端口] [--idle 分钟] [--cwd 目录] -- <命令…>   起；给了 --port 就等到端口在听再返回
//   catbox-run --adopt <进程号> [--name 名字] [--idle 分钟]                          认领已经在跑的
//   catbox-run --stop <编号或名字>                                                   收
//   catbox-run --list                                                                看这段对话起的
//
// 哪段对话：环境变量 CATBOX_EDIT_ID（CatBox 里的对话自带），也可以 --from 指定；平台地址 CATBOX_API（默认本机 CATBOX_PORT 端口，没设是 4500；试用版、另起的一套里的对话自带）。
// --idle 0 = 不按闲收（只在对话没了、目录没了或手动 --stop 时收）。
import net from 'node:net';

const api = (process.env.CATBOX_API || `http://127.0.0.1:${process.env.CATBOX_PORT || 4500}`).replace(/\/$/, '');
const argv = process.argv.slice(2);
const cut = argv.indexOf('--');
const flags = cut < 0 ? argv : argv.slice(0, cut), rest = cut < 0 ? [] : argv.slice(cut + 1);
const opt = {};
for (let i = 0; i < flags.length; i++) {
  const k = flags[i];
  if (!k.startsWith('--')) { console.error(`看不懂的参数：${k}（命令写在 -- 后面）`); process.exit(2); }
  const key = k.slice(2), next = flags[i + 1];
  if (key === 'list' || key === 'help') opt[key] = true;
  else { opt[key] = next ?? ''; i++; }
}
const from = opt.from || process.env.CATBOX_EDIT_ID || '';
const quote = a => (/^[\w@%+=:,./-]+$/.test(a) ? a : `'${a.replace(/'/g, `'\\''`)}'`);

async function call(p, body) {
  const r = await fetch(`${api}${p}`, body ? { method: 'POST', headers: { 'X-Catbox': '1', 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}).catch(() => null);
  if (!r) { console.error(`连不上 CatBox（${api}）`); process.exit(1); }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { console.error(j.error || `出错了（${r.status}）`); process.exit(1); }
  return j;
}
const listening = port => new Promise(resolve => { const s = net.connect({ host: '127.0.0.1', port }); const done = ok => { s.destroy(); resolve(ok); }; s.setTimeout(800, () => done(false)); s.once('connect', () => done(true)); s.once('error', () => done(false)); });

if (opt.help || (!rest.length && !opt.adopt && !opt.stop && !opt.list)) {
  console.log('用法：catbox-run [--name 名字] [--port 端口] [--idle 分钟] [--cwd 目录] -- <命令…>\n      catbox-run --adopt <进程号> | --stop <编号或名字> | --list');
  process.exit(opt.help ? 0 : 2);
}
if (opt.list) {
  const { runs } = await call(`/api/runs?id=${encodeURIComponent(from)}`);
  for (const r of runs) console.log(`${r.id}  ${r.up ? '在跑' : '已退'}  ${r.name}${r.port ? `  端口 ${r.port}` : ''}  进程 ${r.pid}  ${r.fromName}`);
  if (!runs.length) console.log('这段对话没有在跑的临时进程');
} else if (opt.stop) {
  const key = String(opt.stop);
  const { stopped } = await call('/api/runs/stop', /^r[0-9a-z]{11,}$/.test(key) ? { id: key } : { name: key, from });
  if (!stopped.length) { console.error('没找到这个临时进程'); process.exit(1); }
  console.log(`收了 ${stopped.join('、')}`);
} else if (opt.adopt) {
  const r = await call('/api/runs/adopt', { from, pid: Number(opt.adopt), name: opt.name || '', idle: opt.idle === undefined ? undefined : Number(opt.idle) });
  console.log(`认领了 ${r.id}：进程 ${r.pid}（${r.name}）`);
} else {
  const command = rest.length === 1 ? rest[0] : rest.map(quote).join(' ');
  const port = Number(opt.port) || 0;
  const r = await call('/api/runs', { from, name: opt.name || '', command, cwd: opt.cwd || process.cwd(), port, idle: opt.idle === undefined ? undefined : Number(opt.idle) });
  // 起来就退出的（命令写错、缺依赖、端口被别的占了）：当场说，带上日志最后几行，退出码不是 0
  const up = async () => ((await call(`/api/runs?id=${encodeURIComponent(from)}`)).runs || []).find(x => x.id === r.id)?.up !== false;
  const died = async () => {
    const { text = '' } = await call(`/api/runs/log?id=${encodeURIComponent(r.id)}`).catch(() => ({}));
    console.error(`${r.id}（进程 ${r.pid}）起来就退出了；日志 ${r.log}${text.trim() ? `，最后几行：\n${text.trim().split('\n').slice(-8).join('\n')}` : ''}`);
    process.exit(1);
  };
  if (port) {
    let ok = false;
    for (let i = 0; i < 120 && !ok; i++) { ok = await listening(port); if (!ok) { if (!(await up())) await died(); await new Promise(res => setTimeout(res, 500)); } }
    if (!ok) { console.error(`起了 ${r.id}（进程 ${r.pid}），但 60 秒内端口 ${port} 没在听；日志：${r.log}`); process.exit(1); }
  } else {
    await new Promise(res => setTimeout(res, 1500));
    if (!(await up())) await died();
  }
  console.log(`起了 ${r.id}：进程 ${r.pid}${port ? `，端口 ${port} 在听` : ''}；日志 ${r.log}；收：catbox-run --stop ${r.id}`);
}
