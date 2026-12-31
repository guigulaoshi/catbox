// 几处共用底层的边界：keep 里嵌套 .local 的恢复、兼容清单写坏、过期文件锁接手、快照超时连子进程收、测试记录并发写
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { mkdir, readFile, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { keepCopies, restoreKeeps } from '../core/snapshot-plan.mjs';
import { createCompat } from '../core/compat.mjs';
import { runSnapshot } from '../core/snapshot-run.mjs';
import { withFileLock } from '../lib/portable.mjs';
import { alive } from '../lib/os.mjs';
import { until } from './_until.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const tmp = () => mkdtempSync(path.join(tmpdir(), 'night-fixes-'));
const put = (f, s = 'x') => { mkdirSync(path.dirname(f), { recursive: true }); writeFileSync(f, s); };

test('backup.keep：嵌在里层的 .local 恢复回原处，本来就叫 local 的不改名', async () => {
  const root = tmp(), chats = path.join(root, 'chats'), chat = path.join(chats, 'a');
  try {
    put(path.join(chat, '.catbox/chat.json'), JSON.stringify({ id: 'a', backup: { keep: ['sub/.local/w.txt', 'data', 'local/own.txt'] } }));
    put(path.join(chat, 'sub/.local/w.txt'), 'w');
    put(path.join(chat, 'data/.local/deep.txt'), 'deep');
    put(path.join(chat, 'data/local/plain.txt'), 'plain');
    put(path.join(chat, 'local/own.txt'), 'own');
    await keepCopies({ chatsDir: chats, templatesDir: path.join(root, 'templates'), root });
    for (const d of ['sub', 'data', 'local']) rmSync(path.join(chat, d), { recursive: true, force: true });
    restoreKeeps(root);
    for (const [f, s] of [['sub/.local/w.txt', 'w'], ['local/own.txt', 'own'], ['data/local/plain.txt', 'plain']]) assert.equal(readFileSync(path.join(chat, f), 'utf8'), s, f);
    assert.equal(existsSync(path.join(chat, 'sub/local')), false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('兼容清单：compat.json 写坏了要报出来，不能当没有', async () => {
  const dir = tmp();
  try {
    put(path.join(dir, 'demo/compat/compat.json'), '{ 坏了');
    const compat = createCompat({ templatesDir: dir, agentsFile: path.join(dir, 'none.json') });
    assert.equal((await compat.view()).templates[0].broken, true);
    await assert.rejects(compat.syncReadmes({ write: false }), /demo/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('withFileLock：几个同时撞上过期锁，锁里仍然一次只有一个', async () => {
  const dir = tmp();
  try {
    for (let round = 0; round < 10; round++) {
      const file = path.join(dir, `f${round}`), lock = `${file}.lock`;
      await mkdir(lock);
      await utimes(lock, new Date(1000), new Date(1000));
      let inside = 0, most = 0;
      await Promise.all(Array.from({ length: 8 }, () => withFileLock(file, async () => {
        most = Math.max(most, ++inside);
        await new Promise(r => setImmediate(r));
        inside--;
      })));
      assert.equal(most, 1);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('快照超时：脚本起的子进程一起收掉', async () => {
  const dir = tmp(), script = path.join(dir, 'fake.mjs'), pidFile = path.join(dir, 'pid');
  put(script, `import { spawnSync } from 'node:child_process';
spawnSync(process.execPath, ['-e', 'require("fs").writeFileSync(process.argv[1], String(process.pid)); setTimeout(() => {}, 120000)', ${JSON.stringify(pidFile)}]);`);
  let pid = 0;
  try {
    // 超时的钟由测试拨：里层进程起来了再让它到点，机器慢也不会还没起来就超时
    const real = globalThis.setTimeout;
    let expire, job;
    globalThis.setTimeout = (fn, ms) => { expire = fn; assert.equal(ms, 12345); return real(() => {}, 0); };
    try { job = runSnapshot(['stats', dir], { file: script, timeoutMs: 12345 }); } finally { globalThis.setTimeout = real; }
    pid = await until(() => (existsSync(pidFile) ? Number(readFileSync(pidFile, 'utf8')) : 0), '里层进程起来');
    expire();
    assert.equal((await job).ok, false);
    await until(() => !alive(pid), '里层进程收掉');
  } finally { if (pid && alive(pid)) process.kill(pid); rmSync(dir, { recursive: true, force: true }); }
});

test('test-log：几项同时记，一条都不丢', async () => {
  const home = tmp();
  const run = (...a) => new Promise((resolve, reject) => execFile(process.execPath, [path.join(plat, 'bin', 'test-log.mjs'), '--tier', 'review', ...a], { env: { ...process.env, CATBOX_HOME: home }, windowsHide: true }, (e, out, err) => (e ? reject(new Error(err || e.message)) : resolve(out))));
  try {
    await run('start');
    await Promise.all(Array.from({ length: 8 }, (_, i) => run('item', '--name', `第${i}项`, '--ok')));
    assert.equal(JSON.parse(await run('show')).items.length, 8);
    await assert.rejects(run('item', '--name', '缺状态'), /--ok/);
    await run('finish');   // 上一条报错退出没把锁留下
    assert.ok(await readFile(path.join(home, 'review-tests.json'), 'utf8'));
  } finally { rmSync(home, { recursive: true, force: true }); }
});
