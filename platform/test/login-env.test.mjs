// 靠环境变量登录 Claude 的人（API key、Bedrock……）照样带上这些变量；有订阅登录时一律去掉，免得改走按量计费。钥匙全是编的。
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { agentEnv } from '../lib/agent/proc.mjs';
import { sessionEnv } from '../lib/term/service.mjs';
import { loginEnv, loginVar, probeSubscription, sessionVar, useProbe } from '../lib/login-env.mjs';
import { pathKey } from '../lib/portable.mjs';
import { fakeCommand } from './_fake.mjs';

// 剪辑模板带的那份；独立导出的 platform 仓库没有模板，只测平台自己的
const MEDIA = new URL('../../templates/media/media/platform/', import.meta.url), hasMedia = existsSync(MEDIA);
const fromMedia = f => hasMedia ? import(new URL(f, MEDIA).href) : {};
const { agentEnv: mediaEnv } = await fromMedia('agent/proc.mjs');
const { sessionEnv: mediaSessionEnv } = await fromMedia('term/service.mjs');
const { useProbe: useMediaProbe = () => {} } = await fromMedia('agent/login-env.mjs');

const LOGIN = {
  ANTHROPIC_API_KEY: 'sk-ant-fake', ANTHROPIC_AUTH_TOKEN: 'fake', ANTHROPIC_BASE_URL: 'http://127.0.0.1:1', ANTHROPIC_MODEL: 'fake-model',
  CLAUDE_CODE_USE_BEDROCK: '1', CLAUDE_CODE_USE_VERTEX: '1', CLAUDE_CODE_USE_FOUNDRY: '1', CLAUDE_CODE_SKIP_BEDROCK_AUTH: '1', CLAUDE_CODE_CLIENT_CERT: '/x/cert',
};
const SESSION = { CLAUDE_CODE_SESSION_ID: 's', CLAUDE_CODE_ENTRYPOINT: 'cli', CLAUDE_CODE_CHILD_SESSION: '1', CLAUDE_CODE_MESSAGING_TOKEN: 't', CLAUDE_PID: '1', CLAUDE_EFFORT: 'high', CLAUDECODE: '1' };

test('登录变量和会话变量分得开', () => {
  for (const k of [...Object.keys(LOGIN), 'CLAUDE_CODE_OAUTH_TOKEN']) assert.deepEqual([loginVar(k), sessionVar(k)], [true, false], k);
  for (const k of Object.keys(SESSION).filter(k => k !== 'CLAUDECODE')) assert.deepEqual([loginVar(k), sessionVar(k)], [false, true], k);
});

test('没有订阅登录才带上登录变量，会话变量始终去掉；对话、终端、剪辑模板三处一样', t => {
  t.after(() => { useProbe(); useMediaProbe(); });
  const base = { PATH: '/usr/bin', ...LOGIN, ...SESSION };
  for (const subscribed of [false, true]) {
    useProbe(() => subscribed); useMediaProbe(() => subscribed);
    for (const env of [agentEnv, sessionEnv, mediaEnv, mediaSessionEnv].filter(Boolean).map(f => f(base))) {
      for (const [k, v] of Object.entries(LOGIN)) assert.equal(env[k], subscribed ? undefined : v, `${subscribed} ${k}`);
      for (const k of Object.keys(SESSION)) assert.equal(env[k], undefined, k);
    }
  }
});

test('订阅的长期令牌算订阅登录：只带它，不带按量计费的那些', t => {
  t.after(() => useProbe());
  useProbe(() => false);
  const env = loginEnv({ CLAUDE_CODE_OAUTH_TOKEN: 'fake-oauth', ...LOGIN });
  assert.deepEqual(env, { CLAUDE_CODE_OAUTH_TOKEN: 'fake-oauth' });
  useProbe(() => true);
  assert.deepEqual(loginEnv({ CLAUDE_CODE_OAUTH_TOKEN: 'fake-oauth', OTHER: 'x' }), { OTHER: 'x' });
});

test('没带登录变量的人不去问命令行', t => {
  t.after(() => useProbe());
  useProbe(() => assert.fail('不该问'));
  agentEnv({ PATH: '/usr/bin', ANTHROPIC_API_KEY: '', ...SESSION });
});

test('问订阅登录：问的时候不带登录变量；认订阅登录，问不出来按有算，没装 claude 算没有', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'catbox-login-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const ask = async body => {
    await fakeCommand(dir, 'claude', body);
    return probeSubscription({ ...process.env, [pathKey()]: [dir, path.dirname(process.execPath)].join(path.delimiter), ...LOGIN });
  };
  const say = o => `console.log(JSON.stringify(process.env.ANTHROPIC_API_KEY || process.env.CLAUDE_CODE_USE_BEDROCK ? { authMethod: 'leaked' } : ${JSON.stringify(o)}));`;
  assert.equal(await ask(say({ loggedIn: true, authMethod: 'claude.ai' })), true);
  assert.equal(await ask(say({ loggedIn: true, authMethod: 'api_key_helper', storedClaudeAiLogin: true })), true);
  assert.equal(await ask(say({ loggedIn: false, authMethod: 'none' })), false);
  assert.equal(await ask('console.log("看不懂");'), true);
  assert.equal(probeSubscription({ [pathKey()]: path.join(dir, 'nothing') }), false);
});

test('剪辑模板带的那份和平台的一字不差', { skip: !hasMedia && '独立导出的 platform 仓库不含外部模板' }, () => {
  const read = f => readFileSync(new URL(f, import.meta.url), 'utf8').replace(/^\/\/ 由 .* 同步来的拷贝[^\n]*\n/, '');
  assert.equal(read('../../templates/media/media/platform/agent/login-env.mjs'), read('../lib/login-env.mjs'));
});
