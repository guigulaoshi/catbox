// 把 Windows 实机装着的猫窝换成这边的代码（bin/win-deploy.mjs）：没配就跳过；只换装了的；本地改动先存补丁；
// 等那台的对话空下来再重启；外壳跟上次真正打包成功的比，变了才重新打包；推送档测过之后接着做
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { PLACES, RESTART, UPDATE, winDeploy } from '../bin/win-deploy.mjs';

test('没配 Windows 实机：跳过，不连', async () => {
  assert.ok((await winDeploy(['/x/catbox'], { config: null })).skipped);
});

test('导出的四个仓库各装在那台的哪里', () => {
  assert.deepEqual(Object.keys(PLACES).sort(), ['catbox', 'catmoney', 'cupcat', 'travelcat']);
  assert.equal(PLACES.catbox, 'CatBox');
  // 照安装说明装的机器换得到：说明里 git clone 到哪，这里就有哪（导出后的公开仓库在仓库根目录 INSTALL.md）
  const guideUrl = existsSync(new URL('../oss/root/INSTALL.md', import.meta.url))
    ? new URL('../oss/root/INSTALL.md', import.meta.url)
    : new URL('../../INSTALL.md', import.meta.url);
  const guide = readFileSync(guideUrl, 'utf8');
  for (const [, repo, dir] of guide.matchAll(/git clone https:\/\/github\.com\/[\w-]+\/([\w-]+)\.git \$HOME\/([\w/-]+)/g)) assert.equal(PLACES[repo].split(';')[0].replaceAll('\\', '/'), dir, repo);
});

test('换代码：没装的跳过，有本地改动先存补丁再换，外壳跟上次打包成功的比', () => {
  assert.match(UPDATE, /NOT INSTALLED/);
  assert.match(UPDATE, /status --porcelain --untracked-files=no[\s\S]*diff --binary HEAD --output=[\s\S]*reset -q --hard FETCH_HEAD/, '先存补丁再换');
  assert.match(UPDATE, /diff --binary HEAD --output=\$f\s+if \(\$LASTEXITCODE -ne 0\) \{ Write-Output 'BACKUP FAILED'; exit 1 \}/, '补丁没存成就不换');
  assert.match(UPDATE, /--diff-filter=A HEAD FETCH_HEAD[\s\S]*ls-files --others[\s\S]*Copy-Item[\s\S]*reset -q --hard FETCH_HEAD/, '会被新代码盖掉的未跟踪文件先留一份');
  assert.match(UPDATE, /app-built\.txt[\s\S]*APP CHANGED/);
  assert.match(UPDATE, /chat-agents-migrate\.mjs --write/, '照 INSTALL 的升级步骤迁移');
  assert.match(UPDATE, /install\.mjs/, 'CupCat 重跑安装');
});

test('重启：等对话空下来，外壳变了退出、打包、原来开着的再打开，打包成了才记下', () => {
  assert.match(RESTART, /start\.mjs all --wait/);
  assert.match(RESTART, /\$_\.SessionId -eq \$session -and \$_\.Path -eq \$exe/);
  assert.match(RESTART, /\$packed\.quitForUpdate[\s\S]*'--quit-for-update'[\s\S]*Wait-Process[\s\S]*'APP STILL OPEN'[\s\S]*\$rc = 4/);
  assert.match(RESTART, /if \(\$rc -eq 0\) \{\s*node .*build-app\.mjs[\s\S]*if \(\$rc -eq 0\)[^\n]*app-built\.txt[\s\S]*if \(\$wasOpen/);
  assert.doesNotMatch(RESTART, /Stop-Process/);
  assert.match(RESTART, /Out-File -FilePath \$log -Encoding utf8/, '日志按 UTF-8 写（*> 写出来是 UTF-16）');
  assert.doesNotMatch(RESTART, /\*>\s*\$log/);
});

test('部署的退出指令经已运行的外壳处理，由正常退出流程通知看门狗', () => {
  const app = readFileSync(path.resolve(import.meta.dirname, '..', 'app', 'main.mjs'), 'utf8');
  const build = readFileSync(path.resolve(import.meta.dirname, '..', 'scripts', 'build-app.mjs'), 'utf8');
  assert.match(build, /'repo\.json'[^\n]*quitForUpdate: true/);
  assert.match(app, /process\.argv\.includes\('--quit-for-update'\)[\s\S]*requestSingleInstanceLock\(\{ quitForUpdate \}\) \|\| quitForUpdate/);
  assert.match(app, /'second-instance'[\s\S]*data\?\.quitForUpdate !== true[\s\S]*quitOk = true;\s*stopLocalOnQuit = false;\s*app\.quit\(\)/);
  assert.match(app, /'before-quit'[\s\S]*stopWatchdog\(\)/);
});

test('推送档测过之后接着换那台装着的', () => {
  const src = readFileSync(path.resolve(import.meta.dirname, '..', 'bin', 'push-test.mjs'), 'utf8');
  assert.match(src, /winCheck\(dirs\)[\s\S]*if \(!c\.ok\) return \{ ok: false[\s\S]*winDeploy\(dirs\)/, '测过了才换，没过直接拦');
});
