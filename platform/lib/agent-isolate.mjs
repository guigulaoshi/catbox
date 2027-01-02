// 试用版（CATBOX_STAGING，以及从它里面起的进程）起的 Agent 一律断开账户级连接器和云端能力：
// 隔离的数据目录挡不住 Agent 拿用户账户发邮件、建云端任务。关不掉的那几家在试用版里不起（假 Agent 照常）。
// 进程在 spawnCommand 里改参数，终端里敲的命令行用 isolateLine 改写；环境变量随子进程往下传。
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

export const ISOLATION_ENV = { CATBOX_ISOLATED: '1', ENABLE_CLAUDEAI_MCP_SERVERS: 'false', CLAUDE_CODE_DISABLE_CRON: '1', CLAUDE_CODE_DISABLE_ARTIFACT: '1' };
export const isolated = (...envs) => envs.some(e => e && (e.CATBOX_STAGING || e.CATBOX_ISOLATED));
export const isolationEnv = base => (isolated(base) ? ISOLATION_ENV : {});

const CLAUDE_ARGS = ['--strict-mcp-config', '--no-chrome', '--disallowedTools=RemoteTrigger,CronCreate,CronDelete,PushNotification,Artifact,SendFeedback,ShareOnboardingGuide,SendToProject,SendToProjectContext,SavePlugin'];
const CODEX_OFF = ['apps', 'plugins', 'remote_plugin', 'computer_use', 'browser_use', 'browser_use_external', 'in_app_browser', 'in_app_local_automation'];
// 确认不了能关掉账户级能力的命令行（bin）：试用版里不起
const BLOCKED = new Set(['agy', 'antigravity', 'gemini', 'goose', 'codebuddy', 'opencode']);
export const BLOCKED_NOTE = '试用版不起这个 Agent：它的账户级连接器和云端能力关不掉，这里只能用 Claude、Codex 或假 Agent';

// Codex 自己配置里的 MCP 服务逐个关掉（插件带的随 plugins 一起关）
function codexServers(env) {
  try {
    const text = readFileSync(path.join(env.CODEX_HOME || path.join(env.HOME || homedir(), '.codex'), 'config.toml'), 'utf8');
    return [...new Set([...text.matchAll(/^\s*\[mcp_servers\.(?:"([^"]+)"|([\w-]+))/gm)].map(m => m[1] || m[2]))].filter(n => /^[\w-]+$/.test(n));
  } catch { return []; }
}
const codexArgs = env => [...CODEX_OFF.flatMap(f => ['--disable', f]), ...codexServers(env).flatMap(n => ['-c', `mcp_servers.${n}.enabled=false`])];
const nameOf = bin => path.basename(String(bin)).replace(/\.(cmd|bat|exe|ps1)$/i, '').toLowerCase();
const PLAIN = /^(--version|-v|--help|-h|auth|login|logout|update|install|doctor)$/;

export const blocked = (bin, env = process.env) => isolated(env) && BLOCKED.has(nameOf(bin));

// 回改好的 { bin, args }；不该改的原样
export function isolate(bin, args = [], env = process.env) {
  const name = nameOf(bin);
  if (PLAIN.test(args[0] || '')) return { bin, args };
  if (name === 'claude') return { bin, args: [...CLAUDE_ARGS, ...args] };
  // exec、app-server 这些子命令：开关跟在子命令后面
  if (name === 'codex') {
    const at = /^(exec|app-server|resume|fork|review|mcp)$/.test(args[0] || '') ? 1 : 0;
    return { bin, args: [...args.slice(0, at), ...codexArgs(env), ...args.slice(at)] };
  }
  if (BLOCKED.has(name)) return { bin: process.execPath, args: ['-e', `console.error(${JSON.stringify(BLOCKED_NOTE)});process.exit(1)`] };
  return { bin, args };
}
const q = a => (/^[\w.:=,/-]+$/.test(a) ? a : `'${a}'`);
// 终端里的一行命令：出现在命令位置上的 Agent 名字后面插开关，关不掉的整行换成说明
export function isolateLine(command, env = process.env) {
  const names = ['claude', 'codex', ...BLOCKED].join('|');
  const at = new RegExp(`(^|[;&|(]\\s*)(${names})(?=\\s|$|[;&|)])`, 'g');
  if ([...String(command).matchAll(at)].some(m => BLOCKED.has(m[2]))) return `echo '${BLOCKED_NOTE}'`;
  return String(command).replace(at, (_, lead, name) => `${lead}${name} ${(name === 'claude' ? CLAUDE_ARGS : codexArgs(env)).map(q).join(' ')}`);
}
