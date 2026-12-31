#!/usr/bin/env node
// 起一套干净的试用版：对话、数据、端口全是临时的，放好示例对话，不碰正式版的数据（碰到就起不来，lib/isolate.mjs）。每个工作树各一套，几段对话同时测不撞。
//   node platform/bin/staging.mjs [start]        重新起一套（上一次的示例数据清掉重放）；打出网址
//   node platform/bin/staging.mjs stop           停掉、删掉这份工作树的那套
//   node platform/bin/staging.mjs info           在哪、什么端口（JSON）
//   --copy <对话编号>   把正式版那一段对话复制进来查（只读原件；.local、依赖、大文件和下级对话不带）
//   --real-agent        用真的 Agent 命令行（花额度）；默认是假的（bin/fake-agent），话里写「慢 / 问 / 错」演忙、等回答、出错
//   --keep              不清上一次的数据，只换代码重启
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AGENTS, settingFile, THEME } from '../core/personal.mjs';
import { catboxRoot, defaultHome } from '../lib/home.mjs';
import { portPids } from '../lib/os.mjs';
import { NO_PRINTER } from '../lib/isolate.mjs';

const plat = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), tree = path.dirname(plat);
const name = path.basename(path.dirname(tree)) === '.worktrees' ? path.basename(tree) : 'main';
const base = path.join(process.env.CATBOX_STAGING_DIR || path.join(homedir(), '.catbox-staging', 'instances'), name);
const home = path.join(base, 'home'), chats = path.join(base, 'chats'), card = path.join(base, 'instance.json');
const argv = process.argv.slice(2), has = f => argv.includes(f), after = f => (argv.includes(f) ? argv[argv.indexOf(f) + 1] || '' : '');
const FLAGS = ['--copy', '--real-agent', '--keep'];
// 不认识的开关（--help 这类）只打用法，不当成要起一套
const cmd = argv.some(f => f.startsWith('-') && !FLAGS.includes(f)) ? 'help' : argv[0] && !argv[0].startsWith('--') ? argv[0] : 'start';
const info = () => { try { return JSON.parse(readFileSync(card, 'utf8')); } catch { return null; } };
const free = port => new Promise(r => { const s = net.createServer(); s.once('error', () => r(false)); s.listen(port, '127.0.0.1', () => s.close(() => r(true))); });
const API = process.env.CATBOX_PROD_API || 'http://127.0.0.1:4500';

function env(ports, { real = false } = {}) {
  const e = { ...process.env };
  for (const k of Object.keys(e)) if (/^CATBOX_/.test(k) && !['CATBOX_PROCS', 'CATBOX_SITE'].includes(k)) delete e[k];   // CATBOX_PROCS=1：按需服务也跑；CATBOX_SITE=1：外面的口也开（测网页版、配对）
  return { ...e, ...NO_PRINTER, CATBOX_STAGING: '1', CATBOX_HOME: home, CATBOX_DATA: home, CATBOX_CHATS: chats, CATBOX_PORT: String(ports.port), CATBOX_CHAT_PORT: String(ports.chatPort), CATBOX_SITE_PORT: String(ports.sitePort), ...(real ? {} : { CATBOX_FAKE_BIN: path.join(plat, 'bin', 'fake-agent') }) };
}
const service = (what, e) => spawnSync(process.execPath, [path.join(plat, 'bin', 'start.mjs'), ...what], { env: e, encoding: 'utf8', windowsHide: true });
function stop({ wipe }) {
  const was = info();
  if (was) service(['stop'], env(was));
  if (wipe && was) rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });   // 有 instance.json 的才是自己建的
  return !!was;
}
// again：刚看中的那组被别的试用版抢先占了，从随机一组找起，免得几份又看中同一组
async function ports(again = false) {
  const all = Array.from({ length: 18 }, (_, i) => 4510 + i * 5), from = again ? Math.floor(Math.random() * all.length) : 0;
  for (const p of [...all.slice(from), ...all.slice(0, from)]) if (await free(p) && await free(p + 1) && await free(p + 2)) return { port: p, chatPort: p + 1, sitePort: p + 2 };
  throw new Error('4510–4600 没有空端口');
}
function chat(dir, id, name, extra = {}) {
  mkdirSync(path.join(dir, '.catbox'), { recursive: true });
  writeFileSync(path.join(dir, '.catbox', 'chat.json'), JSON.stringify({ id, name, ...extra }));
}
// 示例：一段一种情形，下级收起能看见替下级亮的点，后面二十段把列表撑到要滚
const SAMPLES = [['busy', '示例：在忙', '慢慢做一件事'], ['done', '示例：干完没看', '说一句'], ['ask', '示例：等回答', '问我一个问题'], ['error', '示例：出错', '来个错'], ['group', '示例：有下级', '']];
function seed() {
  const roots = SAMPLES.map(([id, title]) => ({ id, dir: path.join(chats, id), title }));
  for (const r of roots) chat(r.dir, r.id, r.title);
  chat(path.join(chats, 'group', 'kid'), 'kid', '示例：下级');
  for (let i = 1; i <= 20; i++) { const id = `more${i}`; chat(path.join(chats, id), id, `示例 ${i}`); roots.push({ id, dir: path.join(chats, id) }); }
  return roots.map(({ id, dir }) => ({ id, dir }));
}
const MAX = 20 << 20;
async function copyIn(id) {
  const nodes = (await fetch(`${API}/api/tree`, { signal: AbortSignal.timeout(10000) }).then(r => r.json())).nodes, node = nodes.find(n => n.id === id || n.name === id);
  if (!node) throw new Error(`正式版里没有这段对话：${id}`);
  const to = path.join(chats, `copy-${path.basename(node.dir)}`), src = path.resolve(node.dir);
  cpSync(src, to, { recursive: true, filter: f => {
    if (f === src) return true;
    if (['.local', 'node_modules', '.git', '.venv'].includes(path.basename(f))) return false;
    const st = lstatSync(f);
    if (st.isSymbolicLink()) return false;   // 软链会指回原件
    return st.isDirectory() ? !existsSync(path.join(f, '.catbox', 'chat.json')) : st.size <= MAX;
  } });
  const cfg = JSON.parse(readFileSync(path.join(to, '.catbox', 'chat.json'), 'utf8'));
  const last = node.id.split('.').pop();
  writeFileSync(path.join(to, '.catbox', 'chat.json'), JSON.stringify({ ...cfg, id: `copy-${last}`, name: `副本：${node.name}` }));
  return { id: `copy-${last}`, dir: to };
}

async function start() {
  if (has('--copy') && !after('--copy')) throw new Error('--copy 后面写对话编号');
  const was = info(), keep = has('--keep') && was;
  stop({ wipe: !keep });
  // 接着用上次的端口；这会儿被别人占了就换一组
  let p = keep && await free(was.port) && await free(was.chatPort) && await free(was.sitePort) ? was : await ports();
  const real = has('--real-agent') || (keep && was.real);
  mkdirSync(home, { recursive: true }); mkdirSync(chats, { recursive: true });
  const note = () => writeFileSync(card, JSON.stringify({ name, tree, home, chats, port: p.port, chatPort: p.chatPort, sitePort: p.sitePort, real: !!real }));
  note();
  try {
    if (!keep) {
      const prod = name => settingFile(defaultHome(plat), catboxRoot(plat) && path.join(catboxRoot(plat), 'chats', '.catbox'), name);
      for (const name of real ? [THEME, AGENTS] : [THEME]) if (existsSync(prod(name))) cpSync(prod(name), path.join(home, name));
      writeFileSync(path.join(home, 'roots.json'), JSON.stringify(seed()));
    }
    if (after('--copy')) { const r = JSON.parse(readFileSync(path.join(home, 'roots.json'), 'utf8')), c = await copyIn(after('--copy')); writeFileSync(path.join(home, 'roots.json'), JSON.stringify([c, ...r.filter(x => x.id !== c.id)])); }
    const LOGS = ['main.log', 'main.err.log', 'chat.log', 'chat.err.log'];
    const portClash = res => {
      // 端口没抢到有三种说法：起之前查出被占着、对话服务发现那儿已经有一个、真去听时报 EADDRINUSE；日志里也会写
      const lost = /占着|is taken by|已经有对话服务在跑|EADDRINUSE/;
      if (lost.test(`${res.stderr}${res.stdout}`)) return true;
      for (const f of LOGS) try { if (lost.test(readFileSync(path.join(home, 'logs', f), 'utf8'))) return true; } catch { /* 还没写日志 */ }
      return false;
    };
    let r = service([], env(p, { real }));
    for (let i = 0; i < 4 && r.status !== 0 && portClash(r); i++) {
      service(['stop'], env(p));   // 起了一半的收掉（别人的不会动）
      for (const f of LOGS) rmSync(path.join(home, 'logs', f), { force: true });
      p = await ports(true); note();
      r = service([], env(p, { real }));
    }
    if (r.status !== 0) { console.error((r.stderr || r.stdout).trim()); stop({ wipe: !keep }); process.exit(1); }
  } catch (e) {
    if (!keep) stop({ wipe: true });
    throw e;
  }
  const url = `http://127.0.0.1:${p.port}`;
  const post = (u, b) => fetch(url + u, { method: 'POST', headers: { 'X-Catbox': '1', 'Content-Type': 'application/json' }, body: JSON.stringify(b), signal: AbortSignal.timeout(60000) });
  if (!keep && !real) for (const [id, , text] of [...SAMPLES, ['group.kid', '', '说一句']]) if (text) {
    await post('/api/chat/send', { to: id, text, callback: false }).catch(e => console.error(`示例「${id}」没放好：${e.message}`));
  }
  // 记在起它的对话名下：对话闲了、没了，平台自动收
  if (process.env.CATBOX_EDIT_ID) for (const port of [p.port, p.chatPort]) for (const pid of await portPids(port)) try { execFileSync(process.execPath, [path.join(plat, 'bin', 'catbox-run.mjs'), '--adopt', String(pid), '--name', `试用版 ${name}`], { stdio: 'ignore', windowsHide: true }); } catch { /* 正式版没开 */ }
  console.log(`试用版：${url}/（数据在 ${base}，${real ? '真 Agent，花额度' : '假 Agent'}）`);
}

try {
  if (cmd === 'start') await start();
  else if (cmd === 'stop') console.log(stop({ wipe: true }) ? '试用版停了' : '没有在跑的试用版');
  else if (cmd === 'info') { const i = info(); if (!i) process.exit(1); console.log(JSON.stringify(i)); }
  else { console.error('用法：staging.mjs [start|stop|info] [--copy <对话编号>] [--real-agent] [--keep]'); process.exit(2); }
} catch (e) { console.error(e.message); process.exit(1); }
