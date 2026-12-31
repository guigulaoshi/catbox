#!/usr/bin/env node
// Windows 实机自测：把导出的仓库（连同还没提交的改动）原样搬到一台配好 SSH 的 Windows 电脑上，
// 照 GitHub 上新用户拿到的样子签出（换行照那台电脑的 Git 设置），跑仓库自带的全部测试（test-export.mjs）。
// 推送之前就能看到 Windows 上过不过，不用推上去等 CI。
//   node platform/bin/win-check.mjs <仓库目录...>
// 连哪台：runtime 下 release/windows.json（照这台机器，不进 Git）：{ "ssh": "用户@地址", "key": "私钥路径（可省）" }。
// 没配就跳过（退出码 0，打印「没配」）；连不上、测试挂了退出码 1。
import '../lib/help.mjs';
import { spawn, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { releaseHome } from '../test/release/_remote.mjs';
import { ps1File, psArgs } from '../lib/os.mjs';
import { withLock } from '../lib/lock-client.mjs';

const plat = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const configFile = (home = releaseHome()) => path.join(home, 'release', 'windows.json');
export const REMOTE_DIR = 'catbox-wincheck';

export function readConfig(file = configFile()) {
  try {
    const c = JSON.parse(readFileSync(file, 'utf8'));
    if (!c.ssh || typeof c.ssh !== 'string') return null;
    const key = String(c.key || '');
    return { ssh: c.ssh, key: /^~($|[\\/])/.test(key) ? path.join(homedir(), key.slice(1)) : key };
  } catch { return null; }
}

// 远端跑的 PowerShell 脚本：写成文件时用 ps1File（UTF-8 带 BOM，输出也是 UTF-8）
export const RUNNER = `param([string]$Name, [switch]$Prep, [switch]$E2eEdit)
$ErrorActionPreference = 'Continue'
$base = Join-Path $HOME '${REMOTE_DIR}'
# WinGet puts command links under WinGet\\Links; SSH service sessions refuse to follow them, so add the real folders to PATH
$links = Join-Path $env:LOCALAPPDATA 'Microsoft\\WinGet\\Links'
if (Test-Path $links) {
  Get-ChildItem $links -File | ForEach-Object { if ($_.Target) { Split-Path ([string]$_.Target) } } | Select-Object -Unique | ForEach-Object { $env:PATH = $_ + ';' + $env:PATH }
}
# Browser tools for UI tests live outside the test folder so they are installed once and reused
$tools = Join-Path $HOME '${REMOTE_DIR}-tools'
$pw = Join-Path $tools 'playwright'
if (-not (Test-Path (Join-Path $pw 'node_modules\\playwright'))) {
  Write-Output 'Installing Playwright for UI tests (first run only)'
  cmd /c "npm install --prefix \`"$pw\`" --no-audit --no-fund playwright >nul 2>&1 && npm --prefix \`"$pw\`" exec -- playwright install chromium-headless-shell >nul 2>&1"
}
if (Test-Path (Join-Path $pw 'node_modules\\playwright')) { $env:CATBOX_TOOLS = $tools }
if ($Prep) { exit 0 }
# What the tests started and never stopped: command line points at the test folders (written with / or \\), or an orphan (its parent is gone) in this SSH logon's session, started after the tests began
function Find-Left($marks, $start) {
  $all = @(Get-CimInstance Win32_Process); $ids = @{}; foreach ($p in $all) { $ids[[int]$p.ProcessId] = $p.CreationDate }
  $session = (Get-Process -Id $PID).SessionId; $ours = @(); $orphans = @()
  foreach ($p in $all) {
    if ($p.ProcessId -eq $PID -or $p.CreationDate -lt $start -or -not $p.CommandLine) { continue }
    $cmd = $p.CommandLine.ToLower().Replace('/', '\\'); $born = $ids[[int]$p.ParentProcessId]
    if (@($marks | Where-Object { $cmd.Contains($_) }).Count) { $ours += $p }
    elseif ($p.SessionId -eq $session -and $p.Name -match '^(node|cmd|bash|sh|ffmpeg|chrome|chrome-headless-shell|python|py)\\.exe$' -and (-not $born -or $born -gt $p.CreationDate)) { $orphans += $p }
  }
  # An orphan may be a one-shot command that is just finishing: only the ones still there after 10 seconds count
  for ($i = 0; $i -lt 20 -and $orphans.Count; $i++) { Start-Sleep -Milliseconds 500; $orphans = @($orphans | Where-Object { $now = Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue; $now -and [Math]::Abs(($now.StartTime - $_.CreationDate).TotalSeconds) -lt 2 }) }
  $ours + $orphans
}
$env:CI = 'true'
if (!(Get-Command node -ErrorAction SilentlyContinue)) { Write-Output 'NODE NOT FOUND'; exit 1 }
if ($E2eEdit) {
  $catboxRepo = Join-Path $base 'e2e-catbox'
  $cupcatRepo = Join-Path $base 'e2e-cupcat'
  $tmp = Join-Path $base 'e2e-edit-tmp'
  foreach ($d in @($catboxRepo, $cupcatRepo, $tmp)) { Remove-Item -Recurse -Force $d -ErrorAction SilentlyContinue }
  foreach ($pair in @(@($catboxRepo, 'catbox.bundle'), @($cupcatRepo, 'cupcat.bundle'))) {
    git init -q $pair[0]
    git -C $pair[0] fetch -q (Join-Path $base $pair[1]) refs/wincheck/snap
    git -C $pair[0] checkout -q FETCH_HEAD
    if ($LASTEXITCODE -ne 0) { Write-Output 'CHECKOUT FAILED'; exit 1 }
  }
  New-Item -ItemType Directory -Force $tmp | Out-Null
  $env:CATBOX_TEST_TMP = $tmp; $env:TMPDIR = $tmp
  $start = Get-Date
  node (Join-Path $base 'win-e2e-edit.mjs') $catboxRepo $cupcatRepo
  $rc = if ($?) { $LASTEXITCODE } else { 1 }
  Set-Location $base
  $marks = @($catboxRepo.ToLower(), $cupcatRepo.ToLower(), $tmp.ToLower())
  $left = @(Find-Left $marks $start)
  foreach ($p in $left) {
    Write-Output ('LEFTOVER PROCESS (a test started it and never stopped it; killed now): ' + $p.CommandLine)
    taskkill /PID $p.ProcessId /T /F 2>&1 | Out-Null
  }
  if ($left.Count -gt 0) { $rc = 1 }
  foreach ($d in @($catboxRepo, $cupcatRepo, $tmp)) { Remove-Item -Recurse -Force $d -ErrorAction SilentlyContinue }
  exit $rc
}
$repo = Join-Path $base $Name
Remove-Item -Recurse -Force $repo -ErrorAction SilentlyContinue
git init -q $repo
git -C $repo fetch -q (Join-Path $base "$Name.bundle") refs/wincheck/snap
git -C $repo checkout -q FETCH_HEAD
if ($LASTEXITCODE -ne 0) { Write-Output 'CHECKOUT FAILED'; exit 1 }
# Temp files of this repo's tests go to a folder of its own, so leftovers can be told apart from other repos running at the same time
$tmp = Join-Path $base "$Name-tmp"
Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Force $tmp | Out-Null
$env:CATBOX_TEST_TMP = $tmp; $env:TMPDIR = $tmp
$start = Get-Date
node (Join-Path $base 'test-export.mjs') --strict-skips $repo
$rc = if ($?) { $LASTEXITCODE } else { 1 }
Set-Location $base
# Processes the tests started and never stopped: they would keep this SSH session open forever (paths may be written with / or \\). Report, kill the whole tree, count as failed
$marks = @($repo.ToLower(), $tmp.ToLower())
$left = @(Find-Left $marks $start)
foreach ($p in $left) {
  Write-Output ('LEFTOVER PROCESS (a test started it and never stopped it; killed now): ' + $p.CommandLine)
  taskkill /PID $p.ProcessId /T /F 2>&1 | Out-Null
}
if ($left.Count -gt 0) { $rc = 1 }
Remove-Item -Recurse -Force $repo -ErrorAction SilentlyContinue
Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue
exit $rc
`;

// 把工作区现在的样子（含没提交、没跟踪的，不含 .gitignore 掉的）打成一个只有一个提交的 bundle：不动仓库自己的暂存区和分支
export function snapshotBundle(dir, out) {
  const tmp = mkdtempSync(path.join(tmpdir(), 'catbox-wincheck-idx-'));
  const env = { ...process.env, GIT_INDEX_FILE: path.join(tmp, 'index'), GIT_AUTHOR_NAME: 'wincheck', GIT_AUTHOR_EMAIL: 'wincheck@example.invalid', GIT_COMMITTER_NAME: 'wincheck', GIT_COMMITTER_EMAIL: 'wincheck@example.invalid' };
  const g = (...a) => execFileSync('git', ['-C', dir, '-c', 'core.autocrlf=false', ...a], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  try {
    const origIdx = path.resolve(dir, execFileSync('git', ['-C', dir, 'rev-parse', '--git-path', 'index'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim());
    if (existsSync(origIdx)) copyFileSync(origIdx, env.GIT_INDEX_FILE);
    g('add', '-A');
    const tree = g('write-tree');
    const commit = g('commit-tree', tree, '-m', 'wincheck');
    g('update-ref', 'refs/wincheck/snap', commit);
    try { g('bundle', 'create', out, 'refs/wincheck/snap'); } finally { g('update-ref', '-d', 'refs/wincheck/snap'); }
    return commit;
  } finally { rmSync(tmp, { recursive: true, force: true }); }
}

// ms：最多跑多久，到点收掉、算没过（连着却一直没回音的，不占着那台的锁）
export const run = (cmd, args, { quiet, ms = 0 } = {}) => new Promise(resolve => {
  const p = spawn(cmd, args, { stdio: ['ignore', quiet ? 'pipe' : 'inherit', quiet ? 'pipe' : 'inherit'], windowsHide: true });
  let text = '', late = false;
  const timer = ms ? setTimeout(() => { late = true; p.kill('SIGKILL'); }, ms) : null;
  p.stdout?.setEncoding('utf8'); p.stderr?.setEncoding('utf8');
  p.stdout?.on('data', d => { text += d; }); p.stderr?.on('data', d => { text += d; });
  p.on('close', code => { clearTimeout(timer); resolve({ code: code ?? 1, text: late ? `${text}\n超过 ${Math.round(ms / 60000)} 分钟没跑完，收掉了` : text, ...(late ? { late } : {}) }); });
  p.on('error', e => resolve({ code: 1, text: e.message }));
});

// 连那台 Windows：ssh 跑命令、scp 传文件、跑一段 PowerShell；hello() 顺带建好远端目录，连不上回 null
export function remote(config) {
  const opts = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=15', '-o', 'ServerAliveInterval=30', ...(config.key ? ['-i', config.key] : [])];
  const ssh = (cmd, o) => run('ssh', [...opts, config.ssh, cmd], o);
  // 远端默认命令行可能是 cmd 也可能是 PowerShell：一律显式起 powershell，脚本经 -EncodedCommand 传（不经远端那层 shell 的引号和变量展开）
  const ps = (c, o) => ssh(`powershell ${psArgs(c).join(' ')}`, o);
  const scp = files => run('scp', ['-q', ...opts, ...files, `${config.ssh}:${REMOTE_DIR}/`], { quiet: true });
  const hello = async () => {
    const r = await ps(`New-Item -Force -ItemType Directory (Join-Path $HOME '${REMOTE_DIR}') | Out-Null; 'ready'`, { quiet: true });
    return r.code === 0 && r.text.includes('ready') ? '' : (r.text.trim().split('\n').pop() || `退出码 ${r.code}`);
  };
  return { ssh, ps, scp, hello };
}

export function windowsTestResult({ code, text, late = false }) {
  if (code === 0) return { ok: true, note: '全过' };
  if (late) return { ok: false, note: '太久没跑完，收掉了' };
  const leftover = (text.match(/^LEFTOVER PROCESS/gm) || []).length;
  if (leftover) return { ok: false, note: `测试漏下 ${leftover} 个进程没收（已收掉，算没过）` };
  const badSkip = text.match(/^    ✖ 不允许的跳过：(.+)$/m)?.[1];
  if (badSkip) return { ok: false, note: `不允许的跳过：${badSkip}` };
  const failed = [...text.matchAll(/^    挂了：(.+)$/gm)].map(m => m[1]);
  return { ok: false, note: failed.length ? `测试失败：${failed.slice(0, 3).join('；')}${failed.length > 3 ? `等 ${failed.length} 条` : ''}` : `退出码 ${code}` };
}
// 一个导出的仓库现在的内容指纹（含没提交的）；测它的那几个脚本变了也算变了
export function repoStamp(dir) {
  const tmp = mkdtempSync(path.join(tmpdir(), 'catbox-wincheck-idx-')), env = { ...process.env, GIT_INDEX_FILE: path.join(tmp, 'index') };
  const g = (...a) => execFileSync('git', ['-C', dir, '-c', 'core.autocrlf=false', ...a], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 << 20 }).trim();
  try {
    g('add', '-A');
    const how = [fileURLToPath(import.meta.url), ...['test-export.mjs', 'portable.mjs', 'win-e2e-edit.mjs'].map(f => path.join(path.dirname(plat), 'skills', 'catbox-export', 'scripts', f))];
    return createHash('sha256').update([g('write-tree'), ...how.map(f => readFileSync(f, 'utf8'))].join('\0')).digest('hex').slice(0, 12);
  } catch { return ''; } finally { rmSync(tmp, { recursive: true, force: true }); }
}

// 逐个仓库搬过去测；返回 { skipped } 或 { ok, results: [{ name, ok, note, stamp, text }] }。
// stamps：各仓库现在的指纹；passed：以前过了的（{ 仓库: 指纹 }），一样的不再测；全都一样就不连那台
// 那台电脑同时只给一段对话用（测试目录、装着的猫窝都只有一份）：先拿平台的「windows」锁，有人占着就排队（core/locks.mjs）
const E2E = '真实剪辑端到端', REPO_MS = 30 * 60e3;
export async function winCheck(dirs, { config = readConfig(), log = console.log, lock = withLock, stamps = {}, passed = {} } = {}) {
  if (!config) return { skipped: `没配 Windows 实机（${configFile()}）` };
  if (stamps.catbox && stamps.cupcat) stamps = { ...stamps, [E2E]: `${stamps.catbox}+${stamps.cupcat}` };
  const known = name => !!stamps[name] && stamps[name] === passed[name];
  const all = dirs.map(d => path.basename(d)), had = name => ({ name, ok: true, note: '这份已经测过、全过', stamp: stamps[name] });
  if (all.every(known) && (!stamps[E2E] || known(E2E))) return { ok: true, results: [...all, ...(stamps[E2E] ? [E2E] : [])].map(had) };
  return lock('windows', '跑 Windows 实机测试', () => checkNow(dirs, { config, log, stamps, known, had }));
}
async function checkNow(dirs, { config, log, stamps, known, had }) {
  const { ssh, scp, hello } = remote(config);
  const down = await hello();
  if (down) return { ok: false, results: [{ name: config.ssh, ok: false, note: `连不上：${down}` }] };
  const tmp = mkdtempSync(path.join(tmpdir(), 'catbox-wincheck-'));
  const results = [];
  try {
    writeFileSync(path.join(tmp, 'run.ps1'), ps1File(RUNNER));
    // 导出自测脚本与真实剪辑端到端脚本连同兼容层一起传过去
    const scripts = path.join(path.dirname(plat), 'skills', 'catbox-export', 'scripts');
    const files = [
      path.join(tmp, 'run.ps1'),
      path.join(scripts, 'test-export.mjs'),
      path.join(scripts, 'portable.mjs'),
      path.join(scripts, 'win-e2e-edit.mjs'),
    ];
    const bundled = new Set();
    const addBundle = d => {
      const name = path.basename(d);
      if (bundled.has(name)) return;
      bundled.add(name);
      snapshotBundle(d, path.join(tmp, `${name}.bundle`));
      files.push(path.join(tmp, `${name}.bundle`));
    };
    for (const d of dirs) if (!known(path.basename(d))) addBundle(d);
    // 测到 catbox 或 cupcat 且同级同时存在两份导出仓库时，自动加跑真实剪辑端到端流程
    const names = dirs.map(d => path.basename(d));
    const parent = dirs[0] ? path.dirname(dirs[0]) : '';
    const sibling = n => dirs.find(d => path.basename(d) === n) || (parent && existsSync(path.join(parent, n, '.git')) ? path.join(parent, n) : '');
    const runE2e = !known(E2E) && names.some(n => n === 'catbox' || n === 'cupcat') && Boolean(sibling('catbox') && sibling('cupcat'));
    if (runE2e) { addBundle(sibling('catbox')); addBundle(sibling('cupcat')); }
    const up = await scp(files);
    if (up.code !== 0) return { ok: false, results: [{ name: config.ssh, ok: false, note: `传不过去：${up.text.trim()}` }] };
    // 先备好界面测试要的浏览器（只第一次真装），再几个仓库同时跑：各自的输出攒着，跑完一个打一个
    const run1 = args => ssh(`powershell -NoProfile -ExecutionPolicy Bypass -File ${REMOTE_DIR}\\run.ps1 ${args}`, { quiet: true, ms: REPO_MS });
    log('Windows 实机：准备测试环境');
    await run1('-Prep');
    // 逐个仓库顺序在实机上跑：每个仓库里会各自起多个无头浏览器，一起并发会把实机 CPU 打满导致界面渲染超时
    log(`Windows 实机：依次跑 ${dirs.map(d => path.basename(d)).filter(n => !known(n)).join('、')}`);
    for (const d of dirs) {
      const name = path.basename(d), t0 = Date.now();
      if (known(name)) { results.push(had(name)); continue; }
      const r = await run1(`"${name.replace(/"/g, '\\"')}"`);
      log(`── Windows 实机：${name}（${Math.round((Date.now() - t0) / 1000)} 秒）\n${r.text.trim()}`);
      results.push({ name, stamp: stamps[name], text: r.text, ...windowsTestResult(r) });
    }
    if (runE2e) {
      log('Windows 实机：跑真实剪辑端到端');
      const t0 = Date.now();
      const r = await run1('-E2eEdit');
      log(`── Windows 实机：真实剪辑端到端（${Math.round((Date.now() - t0) / 1000)} 秒）\n${r.text.trim()}`);
      results.push({ name: E2E, stamp: stamps[E2E], text: r.text, ...windowsTestResult(r) });
    } else if (stamps[E2E] && known(E2E)) results.push(had(E2E));
    await remote(config).ps(`Remove-Item -Force (Join-Path $HOME '${REMOTE_DIR}\\*.bundle') -ErrorAction SilentlyContinue`, { quiet: true });
  } finally { rmSync(tmp, { recursive: true, force: true }); }
  return { ok: results.every(r => r.ok), results };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dirs = process.argv.slice(2).map(d => path.resolve(d));
  if (!dirs.length || dirs.some(d => !existsSync(path.join(d, '.git')))) { console.error('用法：node platform/bin/win-check.mjs <Git 仓库目录...>'); process.exit(2); }
  const r = await winCheck(dirs).catch(e => { console.error(e.message); process.exit(1); });
  if (r.skipped) { console.log(r.skipped); process.exit(0); }
  for (const x of r.results) console.log(`${x.ok ? '✔' : '✖'} Windows 实机 ${x.name}：${x.note}`);
  process.exit(r.ok ? 0 : 1);
}
