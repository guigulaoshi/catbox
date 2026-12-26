// 沿当前安装渠道升级已安装的命令行，不创建新的同名安装。
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { findCommand, killTree, spawnCommand, withPath } from '../lib/os.mjs';
import { command } from '../lib/portable.mjs';

export const UPDATE_AGENTS = Object.freeze({ claude: 'Claude', codex: 'Codex', antigravity: 'Antigravity' });
export const UPDATE_BINS = { claude: 'claude', codex: 'codex', antigravity: 'agy' };
const CASKS = { claude: ['claude-code', 'claude-code@latest'], codex: ['codex'], antigravity: ['antigravity-cli'] };

export function installChannel(agent, bin, real) {
  if (!Object.hasOwn(UPDATE_AGENTS, agent) || !bin) return null;
  const path = real.replaceAll('\\', '/');
  const brew = /\/(Caskroom|Cellar)\/([^/]+)\//.exec(path);
  if (brew && CASKS[agent].includes(brew[2])) return { kind: 'brew', name: brew[2], type: brew[1] === 'Caskroom' ? 'cask' : 'formula' };
  const npm = { claude: '@anthropic-ai/claude-code', codex: '@openai/codex' }[agent];
  if (npm && (path.toLowerCase().includes(`/node_modules/${npm}/`) || path.toLowerCase().endsWith(`/npm/${UPDATE_BINS[agent]}.cmd`))) return { kind: 'npm', name: npm };
  if (agent === 'claude' && /\/Microsoft\/WinGet\/(Packages\/Anthropic\.ClaudeCode_|Links\/claude\.exe$)/i.test(path)) return { kind: 'winget' };
  if (agent === 'claude' || agent === 'antigravity') return { kind: 'native' };
  return null;
}

export function agentInstallation(agent, env = withPath(process.env)) {
  const bin = findCommand(UPDATE_BINS[agent], env);
  if (!bin) return null;
  let real = bin;
  try { real = realpathSync(bin); } catch { /* 保留包管理器的入口 */ }
  return { bin, real, channel: installChannel(agent, bin, real) };
}

export function updatePlan(agent, bin, real, go = command) {
  const channel = installChannel(agent, bin, real);
  if (!channel) return null;
  if (channel.kind === 'brew') return ['brew', ['upgrade', channel.name]];
  if (channel.kind === 'npm' && agent === 'codex') return go('npm', ['install', '--global', `${channel.name}@latest`]);
  if (channel.kind === 'winget') return ['winget', ['upgrade', '--id', 'Anthropic.ClaudeCode', '--exact', '--disable-interactivity']];
  return [bin, ['update']];
}

async function run(bin, args, { capture = false, timeout = 10 * 60e3 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawnCommand(bin, args, { env: withPath(process.env), group: true, stdio: ['ignore', capture ? 'pipe' : 'inherit', 'inherit'] });
    const timer = setTimeout(() => { killTree(child.pid, 'SIGKILL'); reject(new Error('Agent 更新命令超时')); }, timeout);
    let out = '';
    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', chunk => { out += chunk; });
    child.once('error', e => { clearTimeout(timer); reject(e); });
    child.once('close', code => { clearTimeout(timer); if (code === 0) resolve(out.trim()); else reject(new Error(`更新命令退出码 ${code}`)); });
  });
}

async function update(agent) {
  const env = withPath(process.env), install = agentInstallation(agent, env);
  if (!install) throw new Error('找不到已安装的 Agent');
  const { bin, real } = install;
  const plan = updatePlan(agent, bin, real, (name, args) => command(name, args, env));
  if (!plan) throw new Error('无法识别这个 Agent 的安装渠道');
  const version = async () => (await run(bin, ['--version'], { capture: true, timeout: 15000 })).split('\n')[0];
  console.log(`【进度】当前版本 ${await version()}`);
  console.log('【进度】正在检查和安装更新');
  await run(...plan);
  console.log(`【进度】更新后版本 ${await version()}`);
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  update(process.argv[2]).catch(e => { console.error(e.message); process.exitCode = 1; });
}
