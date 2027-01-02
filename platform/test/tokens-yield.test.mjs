// 扫用量日志：读一小块就让一下别的请求，不一口气算完；结果、断点续扫、特别长的一行、没写完的最后一行都不变
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createTokens } from '../core/tokens.mjs';

const line = (i, pad) => JSON.stringify({ timestamp: '2026-12-10T20:00:00Z', message: { id: `m${i}`, content: pad, usage: { input_tokens: 1, cache_read_input_tokens: 2, cache_creation_input_tokens: 3, output_tokens: 4 } } });
test('大日志分小块扫，块之间让出来；接着扫只读新的', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-tokens-yield-')), home = path.join(top, 'home'), logs = path.join(top, 'claude', 'p'), none = path.join(top, 'none');
  await mkdir(home, { recursive: true }); await mkdir(logs, { recursive: true });
  const file = path.join(logs, 'sess-123456.jsonl'), tail = line('tail', '末尾'), cut = Buffer.byteLength(tail) - 20, N = 12000, pad = '字'.repeat(100);
  const head = `${Array.from({ length: N }, (_, i) => line(i, pad)).join('\n')}\n${line('long', '长'.repeat(400000))}\n`;
  await writeFile(file, Buffer.concat([Buffer.from(head), Buffer.from(tail).subarray(0, cut)]));
  const tokens = createTokens({ home, tree: { nodes: async () => [{ id: 'a', name: 'a', dir: top }] }, talks: { all: async () => ({}) }, claudeRoot: path.join(top, 'claude'), codexRoot: none, agyRoot: none, codebuddyRoot: none, gooseDb: none, refreshMs: 0 });
  const row = () => { const d = new DatabaseSync(path.join(home, 'catbox.sqlite3'), { readOnly: true }); try { return { ...d.prepare('SELECT byte_offset, input_tokens, output_tokens, turns FROM token_sources').get() }; } finally { d.close(); } };
  // 数一个来回里最多解析多少行：一直占着不让的话，几千行都在同一个来回里（只在解析发生时排一次 setImmediate，不空转占满 CPU）
  const parse = JSON.parse; let run = 0, most = 0, pending = false;
  try {
    JSON.parse = (...a) => {
      if (!pending) { pending = true; setImmediate(() => { run = 0; pending = false; }); }
      most = Math.max(most, ++run);
      return parse(...a);
    };
    await tokens.scan(true);
    assert.ok(most < 1500, `一个来回最多解析了 ${most} 行`);
    assert.deepEqual(row(), { byte_offset: Buffer.byteLength(head), input_tokens: N + 1, output_tokens: (N + 1) * 4, turns: N + 1 }, '没写完的最后一行先不算，位置停在它前面');
    await appendFile(file, Buffer.concat([Buffer.from(tail).subarray(cut), Buffer.from('\n')]));
    run = most = 0;
    await tokens.scan(true);
    assert.equal(row().turns, N + 2); assert.equal(row().byte_offset, Buffer.byteLength(`${head}${tail}\n`));
    assert.ok(most < 20, '接着扫只读新写的');
  } finally { JSON.parse = parse; tokens.close(); await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
});
