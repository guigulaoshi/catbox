// 端口上在听的是不是别人的（另一套猫窝，或碰巧用了这个端口的程序）：停、重启之前先问，别人的不收。
// 主服务看 /api/ping 的标识，对话服务看认不认这一套的口令（运行目录 term.json）；问不出话的（自己的卡死了、或别的程序）看它跑的是不是猫窝的服务脚本。
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { homeTag } from './home-tag.mjs';
import { real } from './isolate.mjs';
import { commandOf, portPids } from './os.mjs';
import { defaultHome } from './home.mjs';

const SCRIPT = { main: /(?:^|[\\/"\s])server\.mjs\b/, chat: /(?:^|[\\/"\s])chat-server\.mjs\b/ };
// 命令行里跑的脚本在另一份还在的代码里：是另一套。这一份的、目录已经没了的、相对路径认不出的都不算。
// 路径可能带空格又没引号，所以从每个像绝对路径开头的地方各试一次
function otherCopy(command, plat, kind) {
  const end = SCRIPT[kind].exec(command);
  if (!plat || !end) return false;
  const head = command.slice(0, end.index + end[0].replace(/[\s"]+$/, '').length);
  const own = real(path.join(plat, kind === 'main' ? 'server.mjs' : 'chat-server.mjs')).toLowerCase();
  for (const m of head.matchAll(/(?<=^|[\s"])(?:\/|[A-Za-z]:[\\/])/g)) {
    const file = head.slice(m.index);
    if (existsSync(file)) return real(file).toLowerCase() !== own;
  }
  return false;
}

export async function foreign(port, { home, kind, plat, pids = portPids, command = commandOf, fetchImpl = fetch }) {
  const held = await pids(port).catch(() => []);
  if (!held.length) return false;
  if (kind === 'main') {
    const who = await fetchImpl(`http://127.0.0.1:${port}/api/ping`, { signal: AbortSignal.timeout(3000) }).then(r => r.json()).catch(() => null);
    if (who?.ok && who.tag) return who.tag !== homeTag(home);
  } else {
    let info = null;
    try { info = JSON.parse(readFileSync(path.join(home, 'run', 'term.json'), 'utf8')); } catch { /* 没起过，或记录没了 */ }
    const r = await fetchImpl(`http://127.0.0.1:${port}/api/sessions`, { headers: { Authorization: `Bearer ${info?.token || ''}` }, signal: AbortSignal.timeout(3000) }).catch(() => null);
    if (r?.ok) return false;
    // 回了话但不认口令：是另一套的；默认那一套自己的记录丢了时不算，照旧能收
    if (r && (info?.token || path.resolve(home) !== path.resolve(defaultHome(plat)))) return true;
  }
  for (const pid of held) {
    const line = String(await command(pid) || '');
    if (SCRIPT[kind].test(line)) return otherCopy(line, plat, kind);
  }
  return true;
}

// 停之前要收的进程号：认和收用同一份。没人在听回空；是别人的回 null。
// 不能认完再查一遍端口：两次之间别人刚占上这个端口的会被当成自己的收掉
export async function ownPids(port, { pids = portPids, ...opts }) {
  const held = await pids(port).catch(() => []);
  return await foreign(port, { ...opts, pids: async () => held }) ? null : held;
}
