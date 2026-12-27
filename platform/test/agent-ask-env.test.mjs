// 一次性的活（待议思考这类）：以前存过的全局模型强度不带进命令，只跟那段对话的；起命令用跟对话一样的环境。
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import test from 'node:test';
import { createAgents, runAgentCommand } from '../lib/agent/agents.mjs';
import { useProbe } from '../lib/login-env.mjs';

const MEDIA = new URL('../../templates/media/media/platform/agent/', import.meta.url), hasMedia = existsSync(MEDIA);
const media = hasMedia ? await import(new URL('agents.mjs', MEDIA).href) : null;
const useMediaProbe = hasMedia ? (await import(new URL('login-env.mjs', MEDIA).href)).useProbe : () => {};

test('以前存过的全局模型强度只留在文件里：没选过模型的对话用命令原样，选过的只带自己的', async () => {
  let cfg = { current: 'claude', perChat: true, tune: { claude: { model: 'opus', effort: 'high' } } };
  const ran = [];
  const agents = createAgents({ store: { read: async () => cfg, write: async v => { cfg = v; } }, has: () => true, models: async () => ({}), runner: async command => { ran.push(command); return ''; } });
  await agents.ask('x', { agent: 'claude' });
  await agents.ask('x', { agent: 'claude', tune: { model: 'sonnet' } });
  assert.doesNotMatch(ran[0], /opus|--effort/);
  assert.doesNotMatch(ran[1], /opus|--effort/);
  assert.match(ran[1], /sonnet/);
});

test('一次性的活起命令：会话变量不带，有订阅登录时不带按量计费的钥匙（平台和剪辑模板一样）', async t => {
  const fake = { ANTHROPIC_API_KEY: 'sk-ant-fake', CLAUDE_CODE_SESSION_ID: 'fake-session' };
  const before = Object.fromEntries(Object.keys(fake).map(k => [k, process.env[k]]));
  Object.assign(process.env, fake);
  t.after(() => { for (const [k, v] of Object.entries(before)) if (v === undefined) delete process.env[k]; else process.env[k] = v; useProbe(); useMediaProbe(); });
  const print = `"${process.execPath.replaceAll('\\', '/')}" -e "console.log(JSON.stringify([process.env.ANTHROPIC_API_KEY||'', process.env.CLAUDE_CODE_SESSION_ID||'']))"`;
  for (const run of [runAgentCommand, media?.runAgentCommand].filter(Boolean)) {
    for (const [subscribed, key] of [[true, ''], [false, fake.ANTHROPIC_API_KEY]]) {
      useProbe(() => subscribed); useMediaProbe(() => subscribed);
      assert.deepEqual(JSON.parse(await run(print, '')), [key, '']);
    }
  }
});

test('剪辑模板单独用时，设置里记的那家没装就用装了的', { skip: !hasMedia && '独立导出的 platform 仓库不含外部模板' }, async () => {
  const agents = media.createAgents({ store: { read: async () => null }, has: a => a.id === 'codex', models: async () => ({}) });
  assert.equal((await agents.current()).id, 'codex');
});
