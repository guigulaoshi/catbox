// mac-computer-use 技能契约测试：mac-ax 调用 ScreenCaptureKit 前初始化 CGS 防 exit 134 崩溃，以及文件选择框说明不误导贴完整文件路径直接回车
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const skillDir = path.join(root, 'skills', 'mac-computer-use');
const hasSkill = existsSync(path.join(skillDir, 'SKILL.md'));

test('mac-ax.swift：ScreenCaptureKit 调用前先初始化 CGS（防 CGS_REQUIRE_INIT / exit 134）并优先正常窗口层', { skip: !hasSkill && '独立导出的 platform 仓库不含 mac-computer-use 技能' }, async () => {
  const src = await readFile(path.join(skillDir, 'scripts', 'mac-ax.swift'), 'utf8');
  assert.match(src, /func ensureCGSInit\(\)[\s\S]{0,200}NSApplication\.shared[\s\S]{0,120}CGMainDisplayID\(\)/);
  assert.match(src, /await ensureCGSInit\(\)\s+let content = try await SCShareableContent/);
  assert.match(src, /windowLayer == 0/);
});

test('mac-computer-use SKILL.md：文件选择框 ⌘⇧G 写明先全选、只贴目录、双击首项进目录，不按回车（回车会关掉整个选择框）', { skip: !hasSkill && '独立导出的 platform 仓库不含 mac-computer-use 技能' }, async () => {
  const doc = await readFile(path.join(skillDir, 'SKILL.md'), 'utf8');
  const part = doc.split('### 系统文件选择框填路径')[1].split('\n## ')[0], steps = part.match(/```bash\n([\s\S]*?)```/)[1];
  assert.match(part, /只贴目录/);
  assert.match(steps, /key a --cmd[\s\S]*paste [\s\S]*click .*--double/);
  assert.doesNotMatch(steps, /key enter/);
  assert.doesNotMatch(doc, /paste '\/Users\/me\/Movies\/a\.mp4'/);
});

test('mac-ax：macOS 下可正常编译运行 --help', { skip: (process.platform !== 'darwin' && '只在 macOS 上跑') || (!hasSkill && '独立导出的 platform 仓库不含该技能') }, async () => {
  const bin = path.join(skillDir, 'scripts', 'mac-ax');
  const out = await new Promise((resolve, reject) => {
    execFile(bin, ['--help'], { timeout: 60000 }, (err, stdout, stderr) => {
      if (err) reject(new Error(`${err.message}\n${stderr}`));
      else resolve(stdout);
    });
  });
  assert.match(out, /mac-ax/);
});

// 只跑 pause：它不发任何鼠标键盘事件；鼠标位置从文件给，不碰真鼠标
test('human pause：不改记下的鼠标位置；停之前或停的工夫鼠标被动过就退出 3', { skip: (process.platform !== 'darwin' && '只在 macOS 上跑') || (!hasSkill && '独立导出的 platform 仓库不含该技能') }, async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'catbox-human-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const run = (cmd, args, env = {}) => new Promise(resolve => execFile(cmd, args, { timeout: 60000, env: { ...process.env, ...env } }, (err, out, stderr) => resolve({ code: err ? err.code : 0, stderr })));
  const bin = path.join(dir, 'human'), mouse = path.join(dir, 'mouse'), last = path.join(dir, 'human-last.json');
  const built = await run('swiftc', ['-Onone', '-framework', 'AppKit', '-framework', 'CoreGraphics', path.join(skillDir, 'scripts', 'human.swift'), '-o', bin]);
  assert.equal(built.code, 0, built.stderr);
  const env = { CATBOX_MAC_AX_CACHE: dir, CATBOX_HUMAN_MOUSE_FILE: mouse };
  const record = JSON.stringify({ x: 100, y: 200, at: Date.now() / 1000 });
  await writeFile(last, record);
  await writeFile(mouse, '100,200');
  assert.equal((await run(bin, ['pause', '1', '2'], env)).code, 0);
  assert.equal(await readFile(last, 'utf8'), record);
  await writeFile(mouse, '100,200\n100,200\n300,200'); // 起来时、停之前、停完各看一次
  assert.equal((await run(bin, ['pause', '1', '2'], env)).code, 3, '停的工夫动了');
  await writeFile(mouse, '300,200');
  assert.equal((await run(bin, ['pause', '1', '2'], env)).code, 3, '停之前就动了');
  assert.equal(await readFile(last, 'utf8'), record);
});
