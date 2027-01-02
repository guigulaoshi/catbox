// 贴进来的文件：存盘名照旧是安全的写法，原名另外记着，跟着那条话进对话和档案，上传的那份清掉以后还认得
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createArchive } from '../lib/agent/archive.mjs';
import { createSession } from '../lib/agent/session.mjs';
import { cleanName, keepName, namesIn } from '../lib/agent/upload-names.mjs';
import { createTerm } from '../lib/term/service.mjs';

test('空格、括号、标签样的名字：存盘名安全，话里带原名，重开后从档案里还在', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-names-')), up = path.join(top, 'uploads'), home = path.join(top, 'chat');
  await mkdir(home, { recursive: true });
  const driver = (_o, emit) => ({ kind: 'claude', id: () => 'n1', history: async () => [], start: async () => emit({ t: 'id', id: 'n1' }), send() {}, interrupt() {}, close() {} });
  const svc = await createTerm({ port: 0, runtimeDir: path.join(top, 'run'), resolve: async () => ({ cwd: top, spec: { agent: 'claude', command: 'echo hi' } }), uploadDir: () => up, drivers: { claude: driver } });
  try {
    await fetch(`http://127.0.0.1:${svc.port}/api/open?id=a`, { method: 'POST', headers: { Authorization: `Bearer ${svc.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ page: 'chat' }) });
    const names = ['草稿 一.txt', '清单 甲（终稿）.txt', '<b>甲</b>.txt', '普通.txt'], files = [];
    for (const n of names) {
      const r = await fetch(`http://127.0.0.1:${svc.port}/api/file?id=a`, { method: 'POST', headers: { Authorization: `Bearer ${svc.token}`, 'Content-Type': 'text/plain', 'X-File-Name': encodeURIComponent(n) }, body: 'x' });
      const j = await r.json(); assert.equal(r.status, 200);
      assert.match(path.basename(j.file), /^\d{8}-\d{6}-[0-9a-f]{4}-[\p{L}\p{N}._-]+$/u);
      files.push(j.file);
    }
    const want = Object.fromEntries([[0, names[0]], [1, names[1]], [2, 'b>.txt']].map(([i, n]) => [path.basename(files[i]), n]));
    const text = files.map(f => `（贴了一个文件：${f}）`).join('\n');
    const s = createSession({ id: 'x', agent: 'claude', drivers: { claude: driver }, options: {}, log: () => {} });
    await s.start(); s.send(text);
    const me = s.snapshot().items.find(x => x.k === 'me');
    s.close({ persist: false });
    assert.deepEqual(me.names, want, '改过名的带原名，没改的不带');
    const dir = path.join(top, 'history');
    await createArchive({ dir, uploadsDir: up }).append('a', [me], { agent: 'claude', native: 'n1' });
    await rm(up, { recursive: true });
    assert.deepEqual((await createArchive({ dir }).recent('a'))[0].names, want);
  } finally { await svc.close?.(); await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});

test('原名当外来内容：不带目录、控制字符和改字序的字符，过长截断', async () => {
  assert.equal(cleanName('../../a b.txt'), 'a b.txt');
  assert.equal(cleanName('C:\\x\\a b.txt'), 'a b.txt');
  assert.equal(cleanName('a\u202e\n b.txt'), 'a b.txt');
  assert.equal([...cleanName('长'.repeat(400))].length, 255);
  const dir = await mkdtemp(path.join(tmpdir(), 'catbox-names-'));
  try {
    await keepName(path.join(dir, '1-普通.txt'), '普通.txt');
    assert.deepEqual(await readdir(dir), [], '名字没变的不多记一份');
    assert.equal(namesIn('（贴了一个文件：相对/路径.txt）'), null);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
