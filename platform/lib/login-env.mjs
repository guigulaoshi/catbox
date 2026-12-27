// 起 Agent 时环境变量怎么带（Claude 的登录配置）：没有订阅登录的人靠这些变量登录（API key、网关、Bedrock、Vertex……），照样带给它；
// 有订阅登录时一律去掉，免得悄悄改走按量计费。别的 CLAUDE_* / ANTHROPIC_* 是起服务的那段会话的变量，始终去掉。
// 独立运行的模板带一份一字不差的拷贝（templates/media/media/platform/agent/login-env.mjs），两边要一起改。
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { command } from './portable.mjs';

// 只决定程序去哪找的用户配置，跟登录无关，始终带上
const ALWAYS = new Set(['CLAUDE_CONFIG_DIR', 'CLAUDE_CODE_GIT_BASH_PATH']);
const LOGIN = /^(ANTHROPIC_\w+|CLAUDE_CODE_(USE_(BEDROCK|VERTEX|FOUNDRY|MANTLE|ANTHROPIC_AWS|ANTHROPIC_GOOGLE_CLOUD)|SKIP_\w+_AUTH|OAUTH_TOKEN|OAUTH_REFRESH_TOKEN|OAUTH_SCOPES|CLIENT_CERT|CLIENT_KEY|CLIENT_KEY_PASSPHRASE|API_KEY_HELPER_TTL_MS))$/;
export const loginVar = k => LOGIN.test(k);
export const sessionVar = k => !ALWAYS.has(k) && !loginVar(k) && /^(CLAUDE|ANTHROPIC)_/.test(k);

// 命令行里存着订阅登录没有：去掉所有登录变量再问它。没装 claude 算没有；问不出来按有算（宁可显示未登录，不能多花钱）
export function probeSubscription(env) {
  const clean = Object.fromEntries(Object.entries(env).filter(([k]) => !loginVar(k) && !sessionVar(k) && k !== 'CLAUDECODE'));
  try {
    const [file, args] = command('claude', ['auth', 'status'], clean);
    const r = spawnSync(file, args, { cwd: tmpdir(), env: clean, encoding: 'utf8', timeout: 8000, windowsHide: true });
    if (r.error?.code === 'ENOENT') return false;
    const s = JSON.parse(r.stdout);
    return s.authMethod === 'claude.ai' || s.storedClaudeAiLogin === true;
  } catch { return true; }
}

// 问一次几十毫秒，只有带着登录变量的人才问；记几秒，用户登录、退出后很快认到
const TTL = 5000;
const cache = new Map();
let probe = probeSubscription;
export const resetLogin = () => cache.clear();
export function useProbe(fn = probeSubscription) { probe = fn; cache.clear(); }
function subscribed(env) {
  const key = [env.HOME, env.USERPROFILE, env.CLAUDE_CONFIG_DIR].join('\0');
  const had = cache.get(key);
  if (had && Date.now() - had.at < TTL) return had.value;
  const value = !!probe(env);
  cache.set(key, { at: Date.now(), value });
  return value;
}

// 交给 Agent 之前过一遍：回该带的那一份。CLAUDE_CODE_OAUTH_TOKEN 本身就是订阅登录，有它就只带它，不带按量计费的那些
export function loginEnv(env) {
  if (!Object.keys(env).some(k => loginVar(k) && env[k])) return env;
  const keep = subscribed(env) ? () => false : env.CLAUDE_CODE_OAUTH_TOKEN ? k => k === 'CLAUDE_CODE_OAUTH_TOKEN' : () => true;
  return Object.fromEntries(Object.entries(env).filter(([k]) => !loginVar(k) || keep(k)));
}
