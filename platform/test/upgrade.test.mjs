// 更新猫窝里不碰 Git 的几样：给 Agent 的说明和话、页面上看到的进度
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { guideOf, handCommand, setState, taskText, upgradeView } from '../core/upgrade.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const text = (...p) => readFile(path.join(...p), 'utf8');

test('给 Agent 的说明只留跟升级有关的几节；现在这份安装说明分得出来', async () => {
  const got = guideOf(await text(plat, 'oss', 'root', 'INSTALL.md').catch(() => text(plat, '..', 'INSTALL.md')));   // 导出的仓库里在根目录
  for (const k of ['## 升级', '### 1. 查现状', '### 4. 重启和核对', '### 各版要多做的', '## 出了问题', '## 速查']) assert.ok(got.includes(k), k);
  for (const k of ['## 卸载', '## 1. 拿代码', '## English', '## 桌面发行版']) assert.ok(!got.includes(k), k); assert.equal(guideOf('没有分节'), '没有分节');
});

test('交给 Agent 的话：路径、规矩、语言都写着；命令不停下来问权限、不带账户级连接器', () => {
  const zh = taskText('upgrade', { home: '/h', lang: 'zh' }), en = taskText('after', { home: '/h', lang: 'en', after: ['x'] });
  for (const k of ['survey.json', 'guide.md', 'plan.md', 'result.json', 'progress.txt', 'backup']) assert.ok(zh.includes(path.join('/h', 'upgrade', k)), k); assert.match(zh, /写好再动手[\s\S]*不要自己重启服务/); assert.match(en, /用英文写给用户看/);
  assert.match(handCommand({ id: 'claude', tune: { model: 'opus', effort: 'high' } }), /^claude .*--strict-mcp-config.* -p .*--dangerously-skip-permissions.*--effort high/); assert.match(handCommand({ id: 'codex' }), /^codex .*exec/); assert.match(handCommand({ id: 'antigravity' }), /\{prompt\}/);
});

test('重新点「更新」：上一次留下的进度和方案不当成这次的；接着上次做的照看', async t => {
  const home = await mkdtemp(path.join(tmpdir(), 'catbox-upview-')); t.after(() => rm(home, { recursive: true, force: true }));
  await setState(home, { phase: 'look', since: 0, hand: { id: 'codex' }, pid: 0 });
  for (const f of ['plan.md', 'progress.txt']) await writeFile(path.join(home, 'upgrade', f), '写入最终升级结果\n');
  let v = await upgradeView(home);
  assert.deepEqual([v.step, v.hasPlan], ['写入最终升级结果', true], '接着做的');
  await setState(home, { since: Date.now() + 60e3 });   // 点在这些文件之后
  v = await upgradeView(home);
  assert.deepEqual([v.step, v.hasPlan], ['', false]);
});

test('更新成了以后给用户看的那几句：要求写成已经更新好的样子', () => {
  for (const kind of ['upgrade', 'after']) assert.match(taskText(kind, { home: '/h', lang: 'zh', after: ['x'] }), /summary 在重启完、更新成了以后才给用户看.*不写还在等重启/);
});
