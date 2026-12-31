// 测完不留残留：提交档的每个测试文件单独跑（不加 --test-force-exit），全部测试跑完以后进程要在几秒内自己退出。
// 退不了就是有东西没收（服务、子进程、定时器、连接、后台扫描），提交档靠强制退出看不出来，这里按文件报出来
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readdirSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { mkdtempSync } from 'node:fs';
import { tmpdir, availableParallelism } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { testHome } from '../core/dev.mjs';
import { orderByDuration, readDurations } from '../core/test-plan.mjs';

const here = path.dirname(fileURLToPath(import.meta.url)), plat = path.dirname(here);
const LINGER_MS = 5000, FILE_MAX_MS = 5 * 60000;

test('提交档每个测试文件测完几秒内自己退出，不留服务、子进程、定时器', { timeout: 60 * 60000 }, async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'catbox-leaks-')), out = path.join(dir, 'after.jsonl');
  const rawFiles = readdirSync(here).filter(f => f.endsWith('.test.mjs') && !f.endsWith('.push.test.mjs')).sort();
  const files = orderByDuration(rawFiles, readDurations(testHome(plat)));
  const exits = new Map();
  const one = f => new Promise(resolve => {
    const child = spawn(process.execPath, ['--import', pathToFileURL(path.join(here, '_leak-hook.mjs')).href, path.join(here, f)], { cwd: plat, env: { ...process.env, CATBOX_TEST: '1', CATBOX_LEAK_OUT: out }, stdio: 'ignore', windowsHide: true });
    const cap = setTimeout(() => child.kill('SIGKILL'), FILE_MAX_MS);
    child.on('exit', () => { clearTimeout(cap); exits.set(path.join(here, f), Date.now()); resolve(); });
  });
  const queue = [...files], n = Math.max(4, Math.min(8, availableParallelism() - 2));
  try {
    await Promise.all(Array.from({ length: n }, async () => { while (queue.length) await one(queue.shift()); }));
    const ends = new Map();
    if (existsSync(out)) for (const l of readFileSync(out, 'utf8').split('\n').filter(Boolean)) { const j = JSON.parse(l); ends.set(j.file, j); }
    // 记录没写出来的话下面一个也查不到：自己挂了的归提交档管，但不能大半没记录
    assert.ok(ends.size >= files.length * 0.9, `只有 ${ends.size} / ${files.length} 个测试文件留下了收尾记录，查残留的钩子没起作用`);
    const bad = [];
    for (const [file, at] of exits) {
      const e = ends.get(file);
      if (!e) continue;   // 没跑到最后（自己挂了）归提交档管
      if (at - e.at > LINGER_MS) bad.push(`${path.basename(file)}：测完又挂了 ${Math.round((at - e.at) / 1000)} 秒，当时还开着 ${[...new Set(e.res)].join('、')}`);
    }
    assert.deepEqual(bad, [], `测完没收干净（在 finally 或 after 里关掉自己开的服务、子进程、定时器、连接；被测代码在关服务时要停下后台的活）：\n${bad.join('\n')}`);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
