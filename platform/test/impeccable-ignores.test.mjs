// 页面上的豁免匹配：`**/文件名` 保住目录边界，不连带名字以它结尾的别的页面
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const file = path.join(import.meta.dirname, '../../skills/impeccable/scripts/live-browser-ignores.js');

test('**/index.html 不匹配 myindex.html', { skip: !existsSync(file) && '独立导出的 platform 仓库不含该技能' }, () => {
  const window = {};
  vm.runInNewContext(readFileSync(file, 'utf8'), { window });
  const skipped = pathname => window.__IMPECCABLE_LIVE_IGNORES__.resolveDetectIgnores({ ignores: { ignoreFiles: ['**/index.html'] }, pathname }).skipScan;
  assert.equal(skipped('/index.html'), true);
  assert.equal(skipped('/a/b/index.html'), true);
  assert.equal(skipped('/myindex.html'), false);
});
