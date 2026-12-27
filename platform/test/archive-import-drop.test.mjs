// 旧记录转档案带 --drop-raw：只删转成功的原始记录，读不了、没解析出内容的和清单里对应那几段留着
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

test('archive-import --drop-raw：没转成功的不删', () => {
  const home = mkdtempSync(path.join(tmpdir(), 'archive-import-'));
  try {
    const p = path.join(home, 'archive', 'p');
    for (const a of ['claude', 'antigravity']) mkdirSync(path.join(p, a), { recursive: true });
    writeFileSync(path.join(p, 'claude', 'ok.jsonl'), JSON.stringify({ type: 'user', message: { role: 'user', content: '你好' }, timestamp: '2026-01-02T03:04:05Z', uuid: 'u1' }) + '\n');
    writeFileSync(path.join(p, 'claude', 'bad.jsonl'), '坏掉的内容\n');
    writeFileSync(path.join(p, 'antigravity', 'x.bin'), 'x');
    writeFileSync(path.join(p, 'index.json'), JSON.stringify([{ agent: 'claude', native: 'ok' }, { agent: 'claude', native: 'bad' }, { agent: 'antigravity', native: 'x' }]));
    execFileSync(process.execPath, [path.join(import.meta.dirname, '..', 'bin', 'archive-import.mjs'), home, '--drop-raw']);
    assert.equal(existsSync(path.join(p, 'claude', 'ok.jsonl')), false);
    assert.equal(existsSync(path.join(p, 'claude', 'bad.jsonl')), true);
    assert.equal(existsSync(path.join(p, 'antigravity', 'x.bin')), true);
    assert.deepEqual(JSON.parse(readFileSync(path.join(p, 'index.json'), 'utf8')).map(s => s.native), ['bad', 'x']);
  } finally { rmSync(home, { recursive: true, force: true }); }
});
