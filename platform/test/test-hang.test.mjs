// 平台测试入口的兜底：一条卡住到点报名字、整批照样结束；测试里 git 检出不受本机换行设置影响
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const plat = path.resolve(import.meta.dirname, '..');

test('一条测试卡住：到点报出它的名字算没过，留着的定时器也不拖住整批', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'catbox-hang-'));
  try {
    const file = path.join(dir, 'hang.test.mjs');
    writeFileSync(file, `import test from 'node:test';
setInterval(() => {}, 1000);
test('卡住的那条', () => new Promise(() => {}));
test('旁边正常的', () => {});
`);
    // 去掉 NODE_TEST_CONTEXT：不然里面那次 node --test 当自己是被套着跑的，不跑文件
    const { NODE_TEST_CONTEXT, ...env } = process.env;
    const t0 = Date.now();
    const r = spawnSync(process.execPath, ['bin/test.mjs', file], { cwd: plat, encoding: 'utf8', timeout: 60000, env: { ...env, CATBOX_TEST_NO_RECORD: '1', CATBOX_TEST_TIMEOUT_MS: '1500' } });
    const out = r.stdout + r.stderr;
    assert.notEqual(r.status, 0, out);
    // Node 22 上单条超时也套在整个文件上，到点报的是文件名；新版本报得出是哪一条。两样至少有一样
    assert.match(out, /卡住的那条|hang\.test\.mjs[^\n]*\n[\s\S]*timed out/);
    assert.ok(Date.now() - t0 < 30000, `应很快结束，用了 ${Date.now() - t0} 毫秒`);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('死循环的测试：自己的时限轮不到执行，整批照样停得下来，报出是哪个文件', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'catbox-spin-'));
  try {
    const file = path.join(dir, 'spin.test.mjs');
    writeFileSync(file, "import test from 'node:test';\ntest('转不停', async () => { for (;;) await null; });\n");
    const { NODE_TEST_CONTEXT, ...env } = process.env;
    const r = spawnSync(process.execPath, ['bin/test.mjs', file], { cwd: plat, encoding: 'utf8', timeout: 60000, env: { ...env, CATBOX_TEST_NO_RECORD: '1', CATBOX_TEST_TIMEOUT_MS: '500' } });
    assert.equal(r.signal, null, '自己停的，不是被外面收掉的'); assert.notEqual(r.status, 0); // Node 22 / Windows 上外层 runner 自己按整份超时杀掉子文件（timed out），Node 26 由看门狗收掉（卡死了）
    assert.match(r.stdout, /spin\.test\.mjs/); assert.match(r.stdout, /卡死了|timed out/);
  } finally { rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
});

test('测试里 git 检出不改换行：就算全局开着 core.autocrlf，检出的文件也照原样是 LF', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'catbox-crlf-'));
  try {
    const file = path.join(dir, 'crlf.test.mjs');
    writeFileSync(file, `import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
test('看检出时的换行设置', () => {
  const v = execFileSync('git', ['config', 'core.autocrlf'], { encoding: 'utf8' }).trim();
  assert.equal(v, 'false');
});
`);
    // 模拟 Windows 上的全局设置：外面先用环境变量把 core.autocrlf 开成 true
    const { NODE_TEST_CONTEXT, ...env } = process.env;
    const r = spawnSync(process.execPath, ['bin/test.mjs', file], { cwd: plat, encoding: 'utf8', timeout: 60000, env: { ...env, CATBOX_TEST_NO_RECORD: '1', GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.autocrlf', GIT_CONFIG_VALUE_0: 'true' } });
    assert.equal(r.status, 0, r.stdout + r.stderr);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
