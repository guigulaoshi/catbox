// 剪辑预览实测脚本的命令行：脚本按相对路径启动时不能把脚本当视频、把视频当结果文件覆盖掉
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const file = path.join(import.meta.dirname, '../../templates/vibecut/engine/tools/preview-bench/args.cjs');

test('preview-bench：相对路径启动不覆盖输入视频', { skip: !existsSync(file) && '独立导出的 platform 仓库不含外部模板' }, () => {
  const args = createRequire(import.meta.url)(file);
  const cwd = path.resolve('bench'), script = path.join(cwd, 'main.cjs'), v = path.join(cwd, 'a.mp4');
  for (const main of ['main.cjs', script, '.']) assert.deepEqual(args(['electron', main, 'a.mp4'], script, cwd), { video: v, out: undefined });
  assert.deepEqual(args(['electron', '--flag', 'main.cjs', 'a.mp4', 'r.json'], script, cwd), { video: v, out: 'r.json' });
  assert.throws(() => args(['electron', 'main.cjs'], script, cwd), /用法/);
  assert.throws(() => args(['electron', 'main.cjs', 'a.mp4', './a.mp4'], script, cwd), /输入视频/);
});
