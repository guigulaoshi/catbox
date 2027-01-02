// Agent 与终端子进程环境隔离：剥离当前 CatBox 服务实例变量（CATBOX_HOME、CATBOX_PORT 等），避免子进程另起试装实例时覆盖正式版 term.json / agent-pids.json
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { agentEnv } from '../lib/agent/proc.mjs';
import { sessionEnv } from '../lib/term/service.mjs';
import { toolsEnv } from '../lib/places.mjs';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

test('agentEnv 与 sessionEnv 剥离 CATBOX_HOME 等实例变量，仅保留显式传入的对话变量', () => {
  const base = {
    PATH: '/usr/bin',
    CATBOX_HOME: '/Users/demo/CatBox/runtime',
    CATBOX_PORT: '4500',
    CATBOX_CHAT_PORT: '4501',
    CATBOX_SITE_PORT: '4502',
    CATBOX_STAGING: '1',
    CATBOX_DATA: '/Users/demo/CatBox/chats/.catbox',
    CATBOX_CHATS: '/Users/demo/CatBox/chats',
    CLAUDE_API_KEY: 'secret',
    USER_KEEP: 'ok',
  };
  for (const fn of [agentEnv, sessionEnv]) {
    const out = fn(base, { CATBOX_EDIT_ID: 'catbox.demo', CATBOX_AGENT: 'claude' });
    for (const k of ['CATBOX_HOME', 'CATBOX_PORT', 'CATBOX_CHAT_PORT', 'CATBOX_SITE_PORT', 'CATBOX_STAGING', 'CATBOX_DATA', 'CATBOX_CHATS', 'CLAUDE_API_KEY']) {
      assert.equal(out[k], undefined, `${k} 不应泄漏给子进程`);
    }
    assert.equal(out.CATBOX_EDIT_ID, 'catbox.demo');
    assert.equal(out.CATBOX_AGENT, 'claude');
    assert.equal(out.USER_KEEP, 'ok');
  }
});

test('工具目录经 CATBOX_TOOLS_DIR 传给 Agent 和终端；指定实例的 CATBOX_TOOLS 不漏下去；工作树里认主目录，没有 tools/ 的不给', () => {
  for (const fn of [agentEnv, sessionEnv]) {
    const out = fn({ PATH: '/usr/bin', CATBOX_TOOLS: '/x/tools' });
    assert.equal(out.CATBOX_TOOLS_DIR, '/x/tools');
    assert.equal(out.CATBOX_TOOLS, undefined);
  }
  const top = mkdtempSync(path.join(tmpdir(), 'tools-env-'));
  try {
    const tree = path.join(top, '.worktrees', 'a');
    for (const d of [top, tree]) { mkdirSync(path.join(d, 'platform'), { recursive: true }); writeFileSync(path.join(d, 'platform', 'tools.json'), '{}'); }
    assert.deepEqual(toolsEnv({}, path.join(tree, 'platform')), {});
    mkdirSync(path.join(top, 'tools'));
    assert.deepEqual(toolsEnv({}, path.join(tree, 'platform')), { CATBOX_TOOLS_DIR: path.join(top, 'tools') });
  } finally { rmSync(top, { recursive: true, force: true }); }
});
