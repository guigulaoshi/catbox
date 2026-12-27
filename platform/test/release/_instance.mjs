// 上线长程测试用的一整套猫窝：临时数据目录、临时对话目录、没人用的端口，用这台电脑上真的 Agent 命令行（抄正式版的 Agent 设置）。
// 跟正式版、试用版互不相碰：不开外面的口、不跑定时和清扫；stop() 把主服务、对话服务连同它们底下的 Agent 一起收掉，临时目录删掉。
import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AGENTS, settingFile, THEME } from '../../core/personal.mjs';
import { killTree, withPath } from '../../lib/os.mjs';

const plat = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const prodHome = () => process.env.CATBOX_PROD_HOME || (existsSync(path.join(path.dirname(plat), 'runtime')) ? path.join(path.dirname(plat), 'runtime') : path.join(homedir(), '.catbox'));
const sleep = ms => new Promise(r => setTimeout(r, ms));
export const freePort = () => new Promise((resolve, reject) => { const s = net.createServer(); s.unref(); s.on('error', reject); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); });
const up = async (base, ms = 30000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fetch(`${base}/api/ping`).then(r => r.ok, () => false)) return true; await sleep(300); } return false; };

// chats：[{ id, name }]，每段在临时对话目录下建一个目录挂到最上面一层
// site：也开外面的口（https，局域网能连，攻击测试用）
export async function startInstance({ chats = [], site = false } = {}) {
  const top = mkdtempSync(path.join(tmpdir(), 'catbox-release-'));
  const home = path.join(top, 'home'), chatsDir = path.join(top, 'chats');
  mkdirSync(home, { recursive: true });
  for (const f of [AGENTS, THEME]) { const from = settingFile(prodHome(), process.env.CATBOX_PROD_HOME ? '' : path.join(path.dirname(plat), 'chats', '.catbox'), f); if (existsSync(from)) copyFileSync(from, path.join(home, f)); }
  const roots = [];
  for (const c of chats) {
    const dir = path.join(chatsDir, c.id);
    mkdirSync(path.join(dir, '.catbox'), { recursive: true });
    writeFileSync(path.join(dir, '.catbox', 'chat.json'), JSON.stringify({ id: c.id, name: c.name || c.id }));
    roots.push({ id: c.id, dir });
  }
  writeFileSync(path.join(home, 'roots.json'), JSON.stringify(roots));
  const port = await freePort(), chatPort = await freePort(), sitePort = await freePort();
  const env = withPath({ ...process.env, CATBOX_HOME: home, CATBOX_DATA: home, CATBOX_CHATS: chatsDir, CATBOX_PORT: String(port), CATBOX_CHAT_PORT: String(chatPort), CATBOX_SITE_PORT: String(sitePort), CATBOX_STAGING: '1', CATBOX_TEST: '', ...(site ? { CATBOX_SITE: '1' } : {}) });
  const kids = [];
  const log = name => { mkdirSync(path.join(home, 'logs'), { recursive: true }); return path.join(home, 'logs', `${name}.log`); };
  for (const [script, name] of [['chat-server.mjs', 'chat'], ['server.mjs', 'main']]) {
    const child = spawn(process.execPath, [path.join(plat, script)], { cwd: plat, env, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32', windowsHide: true });
    const out = [];
    child.stdout.on('data', d => out.push(d)); child.stderr.on('data', d => out.push(d));
    child.on('exit', () => { try { writeFileSync(log(name), Buffer.concat(out)); } catch { /* 目录已删 */ } });
    kids.push(child);
  }
  const base = `http://127.0.0.1:${port}`;
  const stop = async () => {
    for (const k of kids) if (k.exitCode === null) killTree(k.pid, 'SIGTERM');
    for (let i = 0; i < 30 && kids.some(k => k.exitCode === null); i++) await sleep(200);
    for (const k of kids) if (k.exitCode === null) killTree(k.pid, 'SIGKILL');
    rmSync(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  };
  if (!(await up(base))) { await stop(); throw new Error('这一套猫窝 30 秒内没起来'); }
  const api = async (p, body, { timeout = 600000 } = {}) => {
    const r = await fetch(`${base}${p}`, { method: body ? 'POST' : 'GET', headers: body ? { 'X-Catbox': '1', 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(timeout) });
    const j = await r.json().catch(() => ({}));
    return { status: r.status, ...j };
  };
  return { base, port, sitePort, home, chatsDir, api, stop };
}
