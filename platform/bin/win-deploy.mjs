#!/usr/bin/env node
// 把 Windows 实机（runtime 下 release/windows.json 配的那台）上装着的猫窝换成这边的代码：推送前测过之后跑，
// 那台电脑上手动试用的就一直是这边最新的，不是 GitHub 上的线上版。
//   node platform/bin/win-deploy.mjs <导出的仓库目录...>      目录名是导出清单里的仓库名（catbox、cupcat、travelcat、catmoney）
// 只换那台已经装了的（没装的跳过，不替它新装）；有本地改动的先另存成补丁（catbox-wincheck/local-changes/）再换。
// 换完照 INSTALL 的升级步骤做（装依赖、迁移对话上下文、CupCat 重跑安装），再在那台的桌面会话里重启：
// 等它的对话都空下来再重启服务；外壳代码（platform/app/）变了就退出外壳、重新打包、再打开。
import path from 'node:path';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { REMOTE_DIR, readConfig, remote, snapshotBundle } from './win-check.mjs';
import { ps1File } from '../lib/os.mjs';
import { withLock } from '../lib/lock-client.mjs';

// 导出的仓库装在那台电脑的哪里（相对用户目录，照 INSTALL.md；以前换过目录名的用分号隔开，哪个在就换哪个）
export const PLACES = { catbox: 'CatBox', travelcat: 'CatBox\\templates\\trip-planner', catmoney: 'CatBox\\skills\\play-money;CatBox\\skills\\catmoney', cupcat: 'CupCat' };

// 换代码（写成文件时用 ps1File：UTF-8 带 BOM）。输出 UPDATED / NOT INSTALLED / SAVED LOCAL CHANGES / APP CHANGED
export const UPDATE = `param([string]$Name, [string]$Dir)
$ErrorActionPreference = 'Continue'
$base = Join-Path $HOME '${REMOTE_DIR}'
$bundle = Join-Path $base "$Name.bundle"
$places = @($Dir -split ';' | ForEach-Object { Join-Path $HOME $_ })
$Dir = @($places | Where-Object { Test-Path (Join-Path $_ '.git') }) + $places | Select-Object -First 1
if (-not (Test-Path (Join-Path $Dir '.git'))) { Write-Output "NOT INSTALLED $Dir"; Remove-Item -Force $bundle -ErrorAction SilentlyContinue; exit 0 }
# Local edits are kept as a patch before they are replaced
if (git -C $Dir status --porcelain --untracked-files=no) {
  $keep = Join-Path $base 'local-changes'
  New-Item -ItemType Directory -Force $keep | Out-Null
  $f = Join-Path $keep ($Name + '-' + (Get-Date -Format 'yyyyMMdd-HHmmss') + '.patch')
  git -C $Dir diff --binary HEAD --output=$f
  if ($LASTEXITCODE -ne 0) { Write-Output 'BACKUP FAILED'; exit 1 }
  Write-Output "SAVED LOCAL CHANGES $f"
}
git -C $Dir fetch -q $bundle refs/wincheck/snap
if ($LASTEXITCODE -ne 0) { Write-Output 'FETCH FAILED'; exit 1 }
# reset --hard silently overwrites untracked files that the new code adds under the same name: keep a copy first
$added = @(git -C $Dir -c core.quotePath=false diff --name-only --no-renames --diff-filter=A HEAD FETCH_HEAD)
$clash = @(git -C $Dir -c core.quotePath=false ls-files --others | Where-Object { $added -contains $_ })
if ($clash.Count) {
  $keep = Join-Path $base ('local-changes\\' + $Name + '-' + (Get-Date -Format 'yyyyMMdd-HHmmss') + '-files')
  foreach ($rel in $clash) {
    $to = Join-Path $keep $rel
    New-Item -ItemType Directory -Force (Split-Path $to) | Out-Null
    Copy-Item -LiteralPath (Join-Path $Dir $rel) -Destination $to -ErrorAction SilentlyContinue
    if (-not $?) { Write-Output 'BACKUP FAILED'; exit 1 }
  }
  Write-Output "SAVED LOCAL CHANGES $keep"
}
git -C $Dir reset -q --hard FETCH_HEAD
if ($LASTEXITCODE -ne 0) { Write-Output 'RESET FAILED'; exit 1 }
Remove-Item -Force $bundle -ErrorAction SilentlyContinue
Write-Output "UPDATED $Dir"
if ($Name -eq 'catbox') {
  # 外壳要不要重新打包：跟上次真正打包成功时的外壳代码比（不跟换代码前比：上次换了代码却没打包成的也要补上）
  $tree = (git -C $Dir rev-parse HEAD:platform/app).Trim()
  $built = (Get-Content (Join-Path $base 'app-built.txt') -ErrorAction SilentlyContinue | Select-Object -First 1)
  if ($tree -ne $built) { Write-Output 'APP CHANGED' }
  Push-Location (Join-Path $Dir 'platform')
  cmd /c "npm install --no-audit --no-fund >nul 2>&1"
  if ($LASTEXITCODE -ne 0) { Write-Output 'NPM INSTALL FAILED' }
  node bin/chat-agents-migrate.mjs --write | Out-Null
  if ($LASTEXITCODE -ne 0) { Write-Output 'MIGRATE FAILED' }
  Pop-Location
}
if ($Name -eq 'cupcat') { node (Join-Path $Dir 'install.mjs') | Out-Null; if ($LASTEXITCODE -ne 0) { Write-Output 'CUPCAT INSTALL FAILED' } }
exit 0
`;

// 重启：在那台的桌面会话里跑（经计划任务），SSH 断开不会把服务一起带走。结果写进 restart.log，最后一行 EXIT <码>
export const RESTART = `param([switch]$App)
$base = Join-Path $HOME '${REMOTE_DIR}'
$log = Join-Path $base 'restart.log'
& {
  Set-Location (Join-Path $HOME 'CatBox')
  # Wait until no chat is busy, then restart both services on the new code
  node platform\\bin\\start.mjs all --wait
  $rc = $LASTEXITCODE
  if ($rc -eq 0 -and $App) {
    $exe = Join-Path $env:LOCALAPPDATA 'Programs\\CatBox\\CatBox.exe'
    $session = (Get-Process -Id $PID).SessionId
    $findShells = { Get-Process CatBox -ErrorAction SilentlyContinue | Where-Object { $_.SessionId -eq $session -and $_.Path -eq $exe } }
    $shells = @(& $findShells)
    $wasOpen = $shells.Count -gt 0
    if ($wasOpen) {
      $packed = Get-Content -Raw (Join-Path (Split-Path $exe) 'resources\\repo.json') -ErrorAction SilentlyContinue | ConvertFrom-Json
      if ($packed.quitForUpdate) {
        Start-Process -FilePath $exe -ArgumentList '--quit-for-update' -Wait
        $shells | Wait-Process -Timeout 30
      }
      if (@(& $findShells).Count) {
        Write-Output 'APP STILL OPEN'
        $rc = 4
      }
    }
    if ($rc -eq 0) {
      node platform\\scripts\\build-app.mjs --no-shortcut
      $rc = $LASTEXITCODE
      # 打包成了记下这份外壳代码，下次一样就不再打
      if ($rc -eq 0) { (git rev-parse HEAD:platform/app).Trim() | Out-File -FilePath (Join-Path $base 'app-built.txt') -Encoding ascii }
      if ($wasOpen -and (Test-Path $exe)) { Start-Process $exe }
    }
  }
  "EXIT $rc"
} *>&1 | Out-File -FilePath $log -Encoding utf8
`;

// 在桌面会话里跑一次 RESTART：登记成计划任务（当前用户、交互登录），跑完删掉
const runInDesktop = app => [
  // 登记计划任务出的是非终止错误：不停下的话照样打出 started，白等到超时
  `$ErrorActionPreference = 'Stop'`,
  `$base = Join-Path $HOME '${REMOTE_DIR}'`,
  `Remove-Item -Force (Join-Path $base 'restart.log') -ErrorAction SilentlyContinue`,
  // conhost --headless：连一闪的黑窗口都不出
  `$arg = '--headless powershell.exe -NoProfile -ExecutionPolicy Bypass -File "' + (Join-Path $base 'restart.ps1') + '"'${app ? " + ' -App'" : ''}`,
  `$a = New-ScheduledTaskAction -Execute 'conhost.exe' -Argument $arg`,
  `$p = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType Interactive`,
  `Register-ScheduledTask -TaskName CatBoxDeploy -Action $a -Principal $p -Force | Out-Null`,
  `Start-ScheduledTask -TaskName CatBoxDeploy`,
  `'started'`,
].join('; ');

const sleep = ms => new Promise(r => setTimeout(r, ms));

// 返回 { skipped } 或 { ok, notes: [...] }
// 换装和测试抢同一台电脑：先拿平台的「windows」锁，有人占着就排队（core/locks.mjs）
export async function winDeploy(dirs, { config = readConfig(), log = console.log, waitMs = 15 * 60e3, lock = withLock } = {}) {
  if (!config) return { skipped: '没配 Windows 实机' };
  return lock('windows', '换装猫窝', () => deployNow(dirs, { config, log, waitMs }));
}
async function deployNow(dirs, { config, log, waitMs }) {
  const { ps, scp, ssh, hello } = remote(config);
  const down = await hello();
  if (down) return { ok: false, notes: [`连不上：${down}`] };
  const repos = dirs.filter(d => PLACES[path.basename(d)]);
  const tmp = mkdtempSync(path.join(tmpdir(), 'catbox-windeploy-'));
  const notes = [];
  let app = false, ok = true;
  try {
    writeFileSync(path.join(tmp, 'update.ps1'), ps1File(UPDATE));
    writeFileSync(path.join(tmp, 'restart.ps1'), ps1File(RESTART));
    const files = [path.join(tmp, 'update.ps1'), path.join(tmp, 'restart.ps1')];
    for (const d of repos) { snapshotBundle(d, path.join(tmp, `${path.basename(d)}.bundle`)); files.push(path.join(tmp, `${path.basename(d)}.bundle`)); }
    const up = await scp(files);
    if (up.code !== 0) return { ok: false, notes: [`传不过去：${up.text.trim()}`] };
    // 先换猫窝本身（模板和技能装在它下面）
    for (const d of [...repos].sort((a, b) => (path.basename(a) === 'catbox' ? -1 : path.basename(b) === 'catbox' ? 1 : 0))) {
      const name = path.basename(d);
      const r = await ssh(`powershell -NoProfile -ExecutionPolicy Bypass -File ${REMOTE_DIR}\\update.ps1 ${name} "${PLACES[name]}"`, { quiet: true });
      const t = r.text;
      if (/NOT INSTALLED/.test(t)) { notes.push(`${name}：那台没装，跳过`); continue; }
      if (r.code !== 0 || !/UPDATED/.test(t)) { ok = false; notes.push(`${name}：没换成（${t.trim().split('\n').pop()}）`); continue; }
      const saved = /SAVED LOCAL CHANGES (.+)/.exec(t)?.[1]?.trim();
      const warn = [...t.matchAll(/^(NPM INSTALL FAILED|MIGRATE FAILED|CUPCAT INSTALL FAILED)/gm)].map(m => m[1]);
      if (warn.length) ok = false;
      if (/APP CHANGED/.test(t)) app = true;
      notes.push(`${name}：换好了${saved ? `（原来的本地改动存在 ${saved}）` : ''}${warn.length ? `，但 ${warn.join('、')}` : ''}`);
    }
    if (!repos.some(d => path.basename(d) === 'catbox') || notes.some(n => n.startsWith('catbox：那台没装'))) return { ok, notes };
    // 重启：在桌面会话里做，等对话空下来；外壳变了重新打包再打开
    const st = await ps(runInDesktop(app), { quiet: true });
    if (!st.text.includes('started')) { notes.push(`没能在那台的桌面会话里重启（${st.text.trim().split('\n').pop()}）：要有人登录着桌面`); return { ok: false, notes }; }
    log(`Windows 实机：代码换好了，等那台的对话空下来重启${app ? '，外壳也重新打包' : ''}`);
    let last = '';
    for (const end = Date.now() + waitMs; Date.now() < end;) {
      await sleep(5000);
      const r = await ps(`Get-Content -Raw (Join-Path $HOME '${REMOTE_DIR}\\restart.log') -ErrorAction SilentlyContinue`, { quiet: true });
      last = r.text;
      if (/EXIT -?\d+/.test(last)) break;
    }
    await ps(`Unregister-ScheduledTask -TaskName CatBoxDeploy -Confirm:$false -ErrorAction SilentlyContinue`, { quiet: true });
    const code = Number(/EXIT (-?\d+)/.exec(last)?.[1] ?? NaN);
    if (code === 0) notes.push(app ? '服务重启了，外壳重新打包好了' : '服务重启了');
    else {
      ok = false;
      const why = /暂不重启对话服务/.test(last) ? '那台有对话一直在跑，等了也没空下来，服务没重启（代码已经换了，下次重启生效）'
        : /^APP STILL OPEN/m.test(last) ? 'Windows 外壳仍在运行，请从托盘退出猫窝后再重试换装'
          : Number.isNaN(code) ? '等了太久还没重启完' : `重启没成（退出码 ${code}）`;
      notes.push(why);
    }
  } finally { rmSync(tmp, { recursive: true, force: true }); }
  return { ok, notes };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dirs = process.argv.slice(2).map(d => path.resolve(d));
  if (!dirs.length || dirs.some(d => !existsSync(path.join(d, '.git')))) { console.error('用法：node platform/bin/win-deploy.mjs <导出的仓库目录...>'); process.exit(2); }
  const r = await winDeploy(dirs).catch(e => { console.error(e.message); process.exit(1); });
  if (r.skipped) { console.log(r.skipped); process.exit(0); }
  for (const n of r.notes) console.log(`${r.ok ? '✔' : '·'} Windows 实机 ${n}`);
  process.exit(r.ok ? 0 : 1);
}
