// 停掉的子 Agent 不再算在跑：Claude 不给它写 finished，只在记录末尾留「被打断」
import test from 'node:test';
import assert from 'node:assert/strict';
import { interrupted } from '../core/cluster.mjs';

const line = (type, content) => JSON.stringify({ type, message: { role: type, content } });
const said = line('assistant', [{ type: 'tool_use', name: 'Bash', input: {} }]);
const stop = line('user', [{ type: 'text', text: '[Request interrupted by user]' }]);

test('末尾是「被打断」才算停了；接着又干活、只是提到这句话的照算在跑', () => {
  assert.equal(interrupted(`${said}\n${stop}\n`), true);
  assert.equal(interrupted(`${said}\n${line('user', [{ type: 'text', text: '[Request interrupted by user for tool use]' }])}\n{"type":"attribution"}\n`), true);
  assert.equal(interrupted(`${stop}\n${line('user', '接着做')}\n${said}\n`), false);
  assert.equal(interrupted(`${said}\n${line('user', [{ type: 'tool_result', content: '[Request interrupted by user]' }])}\n`), false);
  assert.equal(interrupted('半行 {"type":'), false);
});
