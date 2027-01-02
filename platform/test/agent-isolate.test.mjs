// 试用版起的 Agent 断开账户级连接器与云端能力
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { blocked, isolate, isolateLine, isolationEnv } from '../lib/agent-isolate.mjs';
import { agentEnv } from '../lib/agent/proc.mjs';
import { sessionEnv } from '../lib/term/service.mjs';
import { spawnCommand } from '../lib/os.mjs';

test('试用版里不起的那几家认得出，正式版不受影响', () => {
  assert.equal(blocked('agy', { CATBOX_STAGING: '1' }), true);
  assert.equal(blocked('claude', { CATBOX_STAGING: '1' }), false);
  assert.equal(blocked('agy', {}), false);
});

test('试用版起 Agent 的环境带断开开关，再往下一层也带；平时不带', () => {
  for (const fn of [agentEnv, sessionEnv]) {
    for (const base of [{ PATH: '/usr/bin', CATBOX_STAGING: '1' }, { PATH: '/usr/bin', CATBOX_ISOLATED: '1' }]) {
      const out = fn(base);
      assert.equal(out.ENABLE_CLAUDEAI_MCP_SERVERS, 'false');
      assert.equal(out.CLAUDE_CODE_DISABLE_CRON, '1');
      assert.equal(out.CATBOX_ISOLATED, '1');
    }
    assert.equal(fn({ PATH: '/usr/bin' }).CATBOX_ISOLATED, undefined);
  }
  assert.deepEqual(isolationEnv({}), {});
});

test('Claude、Codex 改参数，关不掉的那几家不起', t => {
  const home = mkdtempSync(path.join(tmpdir(), 'catbox-iso-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  writeFileSync(path.join(home, 'config.toml'), '[mcp_servers.mailer]\ncommand = "x"\n[mcp_servers."web-x"]\n[mcp_servers.mailer.env]\n');
  const env = { CODEX_HOME: home };
  const c = isolate('/opt/bin/claude', ['-p'], env).args;
  assert.ok(c.includes('--strict-mcp-config') && c.includes('--no-chrome') && c.at(-1) === '-p');
  assert.ok(c.some(a => a.startsWith('--disallowedTools=') && a.includes('RemoteTrigger') && ['SendToProject', 'SendToProjectContext', 'SavePlugin'].every(n => a.split(/[=,]/).includes(n))));
  const x = isolate('codex', ['app-server', '-c', 'k=v'], env).args;
  assert.equal(x[0], 'app-server');
  assert.deepEqual(x.slice(1, 3), ['--disable', 'apps']);
  assert.ok(x.includes('mcp_servers.mailer.enabled=false') && x.includes('mcp_servers.web-x.enabled=false'));
  assert.equal(x.at(-1), 'k=v');
  assert.deepEqual(isolate('claude', ['--version'], env).args, ['--version']);
  assert.equal(isolate('agy', ['-p', 'hi'], env).bin, process.execPath);
  assert.equal(isolate('git', ['status'], env).bin, 'git');
  assert.match(isolateLine('claude --continue', env), /^claude --strict-mcp-config .* --continue$/);
  assert.match(isolateLine('cd /x && codex resume --last', env), /^cd \/x && codex --disable apps .* resume --last$/);
  assert.match(isolateLine('agy -c', env), /^echo /);
  assert.equal(isolateLine('echo claude', env), 'echo claude');
});

test('spawnCommand：试用版环境里起关不掉的 Agent 只打说明就退', async () => {
  const child = spawnCommand('agy', ['-p', 'x'], { env: { ...process.env, CATBOX_STAGING: '1' }, stdio: ['ignore', 'ignore', 'pipe'] });
  let err = '';
  child.stderr.on('data', d => { err += d; });
  const code = await new Promise(r => child.on('close', r));
  assert.equal(code, 1);
  assert.match(err, /试用版不起/);
});
