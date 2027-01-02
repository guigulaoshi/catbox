// 跟操作系统打交道的都在 platform/os.mjs：别处不许直接写 /bin/zsh、lsof、ps、osascript、process.kill(-pid)，不然 Windows 上又坏
import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import { cacheDirs, parseWinRows, secsToEtime, etimeMs, shellDataDir, commandOf, cwdTable, desktopAppDir, dirSize, diskSpace, findCommand, keepLast, killTree, linkDirSync, normPathCase, walkSize, pathKey, processRows, processTable, shellArgv, stopTree, treeAlive, withNode, withPath, fillCommand } from '../lib/os.mjs';

const plat = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// Mac 外壳（app/）、安卓、构建脚本本来就只在那个系统上跑
const SKIP = new Set(['node_modules', 'test', 'app', 'android', 'scripts', 'oss', 'vendor']);
function files(dir, out = []) {
  for (const n of readdirSync(dir)) {
    if (SKIP.has(n)) continue;
    const f = path.join(dir, n);
    if (statSync(f, { throwIfNoEntry: false })?.isDirectory()) files(f, out);
    else if (/\.mjs$/.test(n) && n !== 'os.mjs') out.push(f);
  }
  return out;
}

const rules = [[/['"]\/bin\/(zsh|bash|sh)['"]/, '/bin/zsh'], [/(execFile|spawn)(Sync)?\(\s*['"](zsh|bash|sh)['"]/, "裸写 'zsh'（用 shellArgv）"], [/\blsof\b['"]|['"]\/usr\/sbin\/lsof/, 'lsof'], [/osascript/, 'osascript'], [/process\.kill\(-/, 'process.kill(-pid)'], [/execFile(Sync)?\(['"]ps['"]/, 'ps'], [/split\(['"]:['"]\)\.filter\(Boolean\)/, "PATH.split(':')"], [/['"]du['"]\s*,/, 'du（Windows 没有，用 dirSize）'], [/Library\/(Caches|Application Support)/, 'Mac 才有的缓存、应用数据目录（用 cacheDirs、shellDataDir、playwrightCache）']];
test('系统相关的调用只在 os.mjs 里', () => {
  const bad = [];
  for (const f of files(plat)) {
    if (f === path.join(plat, 'lib', 'portable.mjs')) continue;   // 跟模板共用的那一份兼容层
    const lines = readFileSync(f, 'utf8').split('\n');
    // core/tools.mjs 的 playwrightCache 本身就是按系统分的；core/compat.mjs 里是写给人看的各家 App 装法说明
    const macDoc = ['tools.mjs', 'compat.mjs'].some(n => f.endsWith(path.join('core', n)));
    lines.forEach((line, i) => { for (const [re, what] of rules) if (re.test(line) && !/^\s*\/\//.test(line) && !(macDoc && what.startsWith('Mac 才有'))) bad.push(`${path.relative(plat, f)}:${i + 1} ${what}`); });
  }
  assert.deepEqual(bad, [], `改用 platform/os.mjs：\n${bad.join('\n')}`);
});

// 模板和技能要在 Mac 和 Windows 上都能跑：系统差别只在同步进各自目录的 portable.mjs 里。只支持 Mac 的写在 MAC_ONLY，注明原因
const MAC_ONLY = {
  'templates/media/media/live/': '直播只支持 Mac（OBS、抠像）',
  'templates/media/media/platform/agent/': '自媒体里的对话只支持 Mac',
  'templates/media/media/platform/term/': '自媒体里的终端只支持 Mac',
  'templates/media/media/server.mjs': '重开 OBS，直播用的，只支持 Mac',
  'templates/media/media/edit/edit-projects.mjs': '找 Claude 桌面应用的记录，Windows 上没有这个目录就当没有',
};
test('模板和技能不直接起只有 Unix 或 Mac 才有的命令；只支持 Mac 的写明豁免', () => {
  const root = path.join(plat, '..'), skip = new Set(['node_modules', 'test', 'tests', 'vendor', 'dist']);
  const walk = (dir, out = []) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.name.startsWith('.') || skip.has(e.name)) continue;
      const f = path.join(dir, e.name);
      if (e.isDirectory()) walk(f, out); else if (/\.(mjs|js)$/.test(e.name) && !['portable.mjs', 'test.mjs'].includes(e.name)) out.push(f);
    }
    return out;
  };
  const bad = [];
  for (const f of ['templates', 'skills'].map(d => path.join(root, d)).filter(d => statSync(d, { throwIfNoEntry: false })).flatMap(d => walk(d))) {
    const rel = path.relative(root, f).replace(/\\/g, '/');
    if (Object.keys(MAC_ONLY).some(d => rel.startsWith(d))) continue;
    readFileSync(f, 'utf8').split('\n').forEach((line, i) => { for (const [re, what] of rules) if (re.test(line) && !/^\s*\/\//.test(line)) bad.push(`${rel}:${i + 1} ${what}`); });
  }
  assert.deepEqual(bad, [], `换成两边都能跑的写法（Node 自带的，或 portable.mjs）：\n${bad.join('\n')}`);
  // 豁免的那几处还在（搬走、删掉了就从名单里去掉）
  if (statSync(path.join(root, 'templates', 'media'), { throwIfNoEntry: false })) for (const f of Object.keys(MAC_ONLY)) assert.ok(statSync(path.join(root, f), { throwIfNoEntry: false }), `${f} 没了，去掉豁免`);
});

// 测试里经平台起的 shell 进程要整棵收：Windows 上 Git Bash 外层只是启动器，只杀它（child.kill、process.kill、注入空进程表的 runs.stop）真跑命令的子进程会留下一直空转
test('测试里经 runs.start 起了真进程的，收尾用 killTree 整棵收', () => {
  const dir = path.join(plat, 'test');
  const bad = readdirSync(dir).filter(n => /\.mjs$/.test(n) && n !== 'os.test.mjs').filter(n => { const t = readFileSync(path.join(dir, n), 'utf8'); return /\bruns\.start\(/.test(t) && !/\bkillTree\(/.test(t); });
  assert.deepEqual(bad, []);
});

test('没装 Node 的电脑（自包含桌面版）：命令里的 node 转给自带的那份；装了的不插手', () => {
  const dir = mkdtempSync(path.join(tmpdir(), "catbox 带'引号-"));
  try {
    const env = { ...process.env };
    assert.equal(withNode(env, path.join(dir, 'bin'), { found: true }), env);
    const out = withNode(env, path.join(dir, 'bin'), { found: false });
    const [bin, ...args] = shellArgv();
    const r = spawnSync(bin, [...args, 'node -p "[process.argv.length, 6 * 7].join()"'], { env: out, encoding: 'utf8' });
    assert.equal(r.stdout.trim(), '1,42', r.stderr);
    assert.equal(findCommand('node', out).startsWith(path.join(dir, 'bin')), true);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('withPath 补常见目录、去重、不改原来的', () => {
  const env = { [pathKey()]: ['/a', '/a'].join(path.delimiter) };
  const out = withPath(env, { home: '/h' });
  const parts = out[pathKey()].split(path.delimiter);
  assert.equal(parts.filter(p => p === '/a').length, 1);
  assert.equal(env[pathKey()], ['/a', '/a'].join(path.delimiter));
  if (process.platform !== 'win32') { assert.ok(parts.includes('/opt/homebrew/bin')); assert.ok(parts.indexOf('/h/.local/bin') < parts.indexOf('/a')); assert.ok(parts.indexOf('/usr/bin') > parts.indexOf('/a')); }
});

test('findCommand 按 PATH 找、给完整路径', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'os-'));
  const name = process.platform === 'win32' ? 'fakeagent.cmd' : 'fakeagent';
  writeFileSync(path.join(dir, name), process.platform === 'win32' ? '@echo off\r\n' : '#!/bin/sh\n');
  chmodSync(path.join(dir, name), 0o755);
  const env = { [pathKey()]: dir, PATHEXT: '.EXE;.CMD' };
  assert.equal(findCommand('fakeagent', env), path.join(dir, name));
  assert.equal(findCommand('nope-not-here', env), '');
  assert.equal(findCommand(path.join(dir, name), env), path.join(dir, name));
});

test('shellArgv 给能跑一行命令的 shell', () => {
  const argv = shellArgv();
  assert.ok(argv.length >= 2);
  if (process.platform !== 'win32') assert.match(argv[1], /^-l?c$/);
});

test('主服务在跑时插电不睡：mac 用 caffeinate -s、Windows 用藏着窗口的 PowerShell，都跟着主服务进程；别的系统不管', async () => {
  const { keepAwake } = await import('../lib/os.mjs');
  const fake = calls => (cmd, args, o) => { calls.push([cmd, args, o]); return { on() {}, unref() {} }; };
  let calls = [];
  assert.ok(keepAwake(4242, fake(calls), 'darwin'));
  assert.deepEqual(calls.map(c => [c[0], ...c[1]]), [['/usr/bin/caffeinate', '-s', '-w', '4242']]);
  calls = [];
  assert.ok(keepAwake(4242, fake(calls), 'win32'));
  assert.equal(calls[0][0], 'powershell.exe');
  assert.equal(calls[0][2].windowsHide, true, '不弹窗口');
  // 脚本经 -EncodedCommand 传（UTF-16 base64）
  const script = Buffer.from(calls[0][1].at(-1), 'base64').toString('utf16le');
  assert.match(script, /Get-Process -Id 4242/, '主服务没了就退');
  assert.match(script, /SetThreadExecutionState\(0x80000001\)/, '插电时要求别睡（屏幕照常关）');
  assert.match(script, /PowerLineStatus/, '只在插电时');
  calls = [];
  assert.equal(keepAwake(4242, fake(calls), 'linux'), null);
  assert.equal(calls.length, 0);
});

// 两边都查得到进程什么时候起的（按进程号收进程前靠它核对是不是当初那个）
test('startedAt 查得到刚起的进程的起始时间', async () => {
  const { startedAt } = await import('../lib/os.mjs');
  const t0 = Date.now();
  const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 20000)'], { stdio: 'ignore', windowsHide: true });
  try {
    let born = 0;
    for (let i = 0; i < 100 && !born; i++) { born = startedAt(child.pid); if (!born) await new Promise(r => setImmediate(r)); }
    assert.ok(Math.abs(born - t0) < 5000, `起始时间对得上（差 ${born - t0} 毫秒）`);
    assert.equal(startedAt(999999999), 0, '没有这个进程给 0');
  } finally { child.kill(); }
});

// 真在 Windows 上：脚本 PowerShell 认得、进得了循环、宿主活着时不退，主服务（这里是个假进程）一退它跟着退
test('Windows 上不睡的脚本真跑得起来、跟着进程退', { skip: process.platform !== 'win32' && '只在 Windows 上跑' }, async () => {
  const { keepAwake } = await import('../lib/os.mjs');
  const { until } = await import('./_until.mjs');
  const host = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  let c;
  try {
    let bin, args;
    keepAwake(host.pid, (b, a) => { bin = b; args = a; return {}; }, 'win32');
    // 进了循环吱一声，测试拿它当「跑起来了」的信号
    const script = Buffer.from(args.at(-1), 'base64').toString('utf16le');
    const told = script.replace(/^(while .*\{)$/m, "$1\n  [Console]::Out.WriteLine('loop')");
    assert.notEqual(told, script, '找得到脚本里的循环');
    c = spawn(bin, [...args.slice(0, -1), Buffer.from(told, 'utf16le').toString('base64')], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    let said = '', code = null;
    c.stdout.setEncoding('utf8'); c.stdout.on('data', d => { said += d; });
    c.on('exit', x => { code = x; });
    await until(() => said.includes('loop'), '脚本进了循环', 60000);
    assert.equal(code, null, '主服务还在，它不退');
    host.kill();
    await until(() => code !== null, '主服务退了它也退', 60000);
    assert.equal(code, 0);
  } finally { for (const p of [host, c]) if (p && p.exitCode == null) killTree(p.pid, 'SIGKILL'); }
});

// 从 App 拉起的主服务没有 LANG：ps、lsof 照样要给出原样的中文目录和命令，不然中文名的对话认不出它的后台任务
test('没有 LANG 也认得出中文目录和中文命令', { skip: process.platform === 'win32' && 'Windows 不走 ps / lsof' }, async () => {
  const keep = {}, keys = Object.keys(process.env).filter(k => k === 'LANG' || k.startsWith('LC_'));
  for (const k of keys) { keep[k] = process.env[k]; delete process.env[k]; }
  const dir = mkdtempSync(path.join(tmpdir(), '猫窝-'));
  // 子进程起来先吱一声：收到了就是它已经换成 node、带着中文参数在中文目录里跑着了
  const child = spawn(process.execPath, ['-e', 'process.stdout.write("在"); setTimeout(() => {}, 20000)', '小小厨师'], { cwd: dir, stdio: ['ignore', 'pipe', 'ignore'] });
  try {
    await new Promise((r, j) => { child.stdout.once('data', r); child.once('exit', () => j(new Error('子进程没起来就退了'))); });
    const real = (await import('node:fs')).realpathSync(dir);
    assert.ok((await cwdTable([child.pid])).split('\n').includes(`n${real}`), 'lsof 给的工作目录是原样的中文');
    assert.match((await processTable()).split('\n').find(l => l.trim().startsWith(`${child.pid} `)) || '', /小小厨师$/, 'ps 的命令里中文原样');
    assert.match((await processRows()).find(r => r.pid === child.pid)?.cmd || '', /小小厨师$/);
    assert.match(commandOf(child.pid), /小小厨师$/);
  } finally {
    child.kill();
    Object.assign(process.env, keep);
  }
});

test('数目录多大：Windows 没有 du 也数得出来，软链默认不跟、跟的话绕圈也数得完', async t => {
  const at = mkdtempSync(path.join(tmpdir(), 'catbox-size-'));
  t.after(() => rmSync(at, { recursive: true, force: true }));
  mkdirSync(path.join(at, 'a', 'b'), { recursive: true });
  writeFileSync(path.join(at, 'a', 'one'), Buffer.alloc(300000));
  writeFileSync(path.join(at, 'a', 'b', 'two'), Buffer.alloc(200000));
  mkdirSync(path.join(at, 'far'));
  writeFileSync(path.join(at, 'far', 'big'), Buffer.alloc(1000000));
  symlinkSync(path.join(at, 'far'), path.join(at, 'a', 'link'), 'junction');
  symlinkSync(path.join(at, 'a'), path.join(at, 'a', 'b', 'loop'), 'junction');
  const own = await walkSize(path.join(at, 'a'));
  assert.ok(own >= 500000 && own < 510000, `不跟软链只数自己的：${own}`);
  const all = await walkSize(path.join(at, 'a'), { follow: true });
  assert.ok(all >= 1500000 && all < 1510000, `跟软链把指过去的也数上、绕圈的只数一次：${all}`);
  assert.equal(await walkSize(path.join(at, 'nope')), 0, '没有的当 0');
  const real = await dirSize(path.join(at, 'a'));
  assert.ok(real >= 500000 && real < 600000, `dirSize（这台系统的做法）也对得上：${real}`);
});

test('存储要算的各系统位置：桌面外壳装在哪、下载缓存在哪、盘多大', async () => {
  assert.equal(desktopAppDir({ home: '/Users/a', platform: 'darwin' }), '/Users/a/Applications/CatBox.app');
  assert.equal(desktopAppDir({ home: 'C:\\Users\\a', env: { LOCALAPPDATA: 'C:\\Users\\a\\AppData\\Local' }, platform: 'win32' }), 'C:\\Users\\a\\AppData\\Local\\Programs\\CatBox');
  assert.equal(desktopAppDir({ home: '/home/a', platform: 'linux' }), '', 'Linux 没有桌面外壳');
  for (const os of ['darwin', 'win32', 'linux']) assert.ok(cacheDirs(os).some(([n]) => n === 'npm 缓存'), `${os} 认得 npm 缓存`);
  assert.ok(cacheDirs('win32').every(([, p]) => p.startsWith('AppData/')), 'Windows 的缓存在 AppData 下，不用 Mac 的 Library');
  const d = await diskSpace(tmpdir());
  assert.ok(d.total > 0 && d.free > 0 && d.free <= d.total, '盘多大、剩多少不靠 df 也查得到');
  assert.deepEqual(await diskSpace(path.join(tmpdir(), 'no-such-dir-' + Date.now())), { total: 0, free: 0 });
});

test('外壳数据目录：Mac 在 Application Support、Windows 在 %APPDATA%、Linux 在 ~/.config', () => {
  assert.equal(shellDataDir({ home: '/Users/a', platform: 'darwin' }), '/Users/a/Library/Application Support/CatBox');
  assert.equal(shellDataDir({ home: 'C:\\Users\\a', env: { APPDATA: 'C:\\Users\\a\\AppData\\Roaming' }, platform: 'win32' }), 'C:\\Users\\a\\AppData\\Roaming\\CatBox');
  assert.equal(shellDataDir({ home: '/home/a', env: {}, platform: 'linux' }), '/home/a/.config/CatBox');
});

test('Windows 的进程表：PowerShell 的一行一个进程拆成跟 ps 一样的样子，已跑时长能换回去', async () => {
  const rows = parseWinRows('12\t4\t10485760\t3700\t"C:\\node.exe" a.js\r\n0\t0\t8192\t-1\tSystem Idle Process\r\n乱码\r\n');
  assert.deepEqual(rows.map(r => [r.pid, r.ppid, r.mb, r.etime, r.cmd]), [[12, 4, 10, '01:01:40', '"C:\\node.exe" a.js'], [0, 0, 0, '', 'System Idle Process']]);
  for (const s of [5, 3700, 90061]) assert.equal(etimeMs(secsToEtime(s)), s * 1000);
  const mine = (await processRows()).find(r => r.pid === process.pid);
  assert.ok(mine && mine.ppid > 0 && mine.cmd, '这台系统上进程表里找得到自己');
});

test('子进程的日志句柄：接在原来的内容后面写，不覆盖；这台系统的 shell 往里写得进去（Windows 上 Git bash 拿到追加句柄会直接退出）', async () => {
  const { openLog, spawnCommand } = await import('../lib/os.mjs');
  const { closeSync, readFileSync, writeFileSync } = await import('node:fs');
  const dir = mkdtempSync(path.join(tmpdir(), 'oslog-'));
  try {
    const f = path.join(dir, 'a.log');
    writeFileSync(f, '旧的\n');
    for (const line of ['echo 新的一行', 'echo 再一行']) {
      const fd = openLog(f), sh = shellArgv({ login: false });
      const code = await new Promise(r => spawnCommand(sh[0], [...sh.slice(1), line], { stdio: ['ignore', fd, fd] }).on('exit', r));
      closeSync(fd);
      assert.equal(code, 0, `${line} 跑成功`);
    }
    assert.equal(readFileSync(f, 'utf8'), '旧的\n新的一行\n再一行\n');
    const fresh = path.join(dir, 'new.log'), fd = openLog(fresh);
    closeSync(fd);
    assert.equal(readFileSync(fresh, 'utf8'), '', '没有的文件新建');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('打包用的 tar：Windows 上用系统自带的（Git 的 GNU tar 把 C:\\… 当主机名），别的系统照常', async () => {
  const { tarCommand } = await import('../lib/os.mjs');
  const sys = 'D:\\Win\\System32\\tar.exe';
  assert.equal(tarCommand({ platform: 'darwin' }), 'tar');
  assert.equal(tarCommand({ platform: 'win32', env: { SystemRoot: 'D:\\Win' }, exists: f => f === sys }), sys);
  assert.equal(tarCommand({ platform: 'win32', env: { SystemRoot: 'D:\\Win' }, exists: () => false }), 'tar', '系统里没有就退回 PATH 里的');
});

test('Windows 目录连接的目标：相对路径按链接所在目录的真实位置换算，对话目录经软链进来也指对', async () => {
  const { junctionTarget } = await import('../lib/os.mjs');
  const top = mkdtempSync(path.join(tmpdir(), 'catbox-junction-'));
  try {
    const real = path.join(top, 'deep', 'er', 'chat', '.claude', 'skills');
    mkdirSync(real, { recursive: true }); mkdirSync(path.join(top, 'tpl', 'cut'), { recursive: true });
    symlinkSync(path.join(top, 'deep', 'er'), path.join(top, 'linked'));
    const at = path.join(top, 'linked', 'chat', '.claude', 'skills', 'cut');
    const rel = path.relative(realpathSync(path.join(top, 'deep', 'er', 'chat', '.claude', 'skills')), realpathSync(path.join(top, 'tpl', 'cut')));
    assert.equal(junctionTarget(at, rel), realpathSync(path.join(top, 'tpl', 'cut')));
    assert.equal(junctionTarget(path.join(top, 'nope', 'x'), 'y'), path.join(top, 'nope', 'y'), '目录还不在就照原样换算');
  } finally { rmSync(top, { recursive: true, force: true }); }
});

test('进程表里往上找上级、往下找子孙：父进程号绕成环（Windows 进程号复用）也停得下来，不含自己', async () => {
  const { ancestors, descendants } = await import('../lib/os.mjs');
  const rows = [{ pid: 10, ppid: 20 }, { pid: 20, ppid: 30 }, { pid: 30, ppid: 10 }, { pid: 40, ppid: 10 }, { pid: 50, ppid: 1 }];
  assert.deepEqual(ancestors(rows, 10), [20, 30]);
  assert.deepEqual(descendants(rows, 10).sort(), [20, 30, 40]);
  assert.deepEqual(descendants([{ pid: 5, ppid: 1, etime: '01:00' }, { pid: 6, ppid: 5, etime: '01:00' }, { pid: 7, ppid: 5, etime: '02:00:00' }, { pid: 8, ppid: 7, etime: '10:00' }], 5), [6], '比上级还早起的是号被复用了，不是它的子进程');
  assert.deepEqual(ancestors(rows, 50), []);
  assert.deepEqual(ancestors(rows, 99), []);
});

test('挪旧日志：还被刚退的进程占着就等一下再挪；没有、空的不挪', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'catbox-keeplast-')), log = path.join(dir, 'main.log');
  try {
    assert.equal(keepLast(log), false);
    writeFileSync(log, '');
    assert.equal(keepLast(log), false);
    writeFileSync(log, '旧的');
    let busy = 2;
    assert.equal(keepLast(log, { rename: (a, b) => { if (busy-- > 0) throw Object.assign(new Error('占着'), { code: 'EBUSY' }); renameSync(a, b); } }), true);
    assert.equal(readFileSync(path.join(dir, 'main.1.log'), 'utf8'), '旧的');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('目录软链在 Windows 上走 junction（无管理员权限也能建），平台和模板源码不裸写 dir 软链', () => {
  const root = path.join(plat, '..'), bad = [];
  const checkFile = (abs, rel) => {
    readFileSync(abs, 'utf8').split('\n').forEach((line, i) => {
      if (/^\s*(\/\/|\*)/.test(line)) return;
      if (/\bsymlink(?:Sync)?\s*\(/.test(line) && /['"]dir['"]/.test(line) && !/['"]junction['"]/.test(line)) {
        bad.push(`${rel}:${i + 1} 目录软链在 Windows 上要用 junction（平台用 linkDir/linkDirSync）`);
      }
    });
  };
  for (const f of files(plat)) if (f !== path.join(plat, 'lib', 'portable.mjs')) checkFile(f, path.relative(root, f).replace(/\\/g, '/'));
  const skip = new Set(['node_modules', 'test', 'tests', 'vendor', 'dist']);
  const walk = dir => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.name.startsWith('.') || skip.has(e.name)) continue;
      const f = path.join(dir, e.name);
      if (e.isDirectory()) walk(f);
      else if (/\.(mjs|js)$/.test(e.name) && e.name !== 'portable.mjs') checkFile(f, path.relative(root, f).replace(/\\/g, '/'));
    }
  };
  if (statSync(path.join(root, 'templates'), { throwIfNoEntry: false })) walk(path.join(root, 'templates'));
  assert.deepEqual(bad, []);

  // linkDirSync 与 normPathCase 行为验收
  const top = mkdtempSync(path.join(tmpdir(), 'catbox-linkdir-'));
  try {
    const src = path.join(top, 'src'), dst = path.join(top, 'dst');
    mkdirSync(src); writeFileSync(path.join(src, 'ok.txt'), 'hi');
    linkDirSync(src, dst);
    assert.equal(readFileSync(path.join(dst, 'ok.txt'), 'utf8'), 'hi');
  } finally { rmSync(top, { recursive: true, force: true }); }
  assert.equal(normPathCase('/Users/AbC', 'darwin'), '/users/abc');
  assert.equal(normPathCase('C:\\Users\\AbC', 'win32'), 'c:\\users\\abc');
  assert.equal(normPathCase('/home/AbC', 'linux'), '/home/AbC');
});

test('命令里的 {template}：Windows 的反斜杠换成 /，目录带空格就套引号，经系统的 shell 真能跑起来', () => {
  assert.equal(fillCommand('node {template}/a.mjs', 'C:\\Users\\me\\t', { win: true }), 'node C:/Users/me/t/a.mjs');
  assert.equal(fillCommand('A=1 zsh {template}/s.sh server', '/x y/t', { win: false }), 'A=1 zsh "/x y/t/s.sh" server');
  assert.equal(fillCommand('node "{template}/a.mjs" --root={template}', '/x y/t', { win: false }), 'node "/x y/t/a.mjs" --root="/x y/t"');
  const top = mkdtempSync(path.join(tmpdir(), 'catbox-fill-'));
  try {
    const dir = path.join(top, 'my template');
    mkdirSync(dir);
    writeFileSync(path.join(dir, 'a.mjs'), 'console.log("filled ok")');
    const [sh, ...args] = shellArgv({ login: false });
    const r = spawnSync(sh, [...args, fillCommand('node {template}/a.mjs', dir)], { encoding: 'utf8', env: withPath(process.env), windowsVerbatimArguments: /cmd(\.exe)?$/i.test(sh), windowsHide: true });
    assert.equal(r.stdout.trim(), 'filled ok', r.stderr);
  } finally { rmSync(top, { recursive: true, force: true }); }
});

test('收一整棵：不理会退出信号的也收得掉，回来时已经真没了', async () => {
  const p = spawn(process.execPath, ['-e', "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000); console.log('好了')"], { stdio: ['ignore', 'pipe', 'ignore'], detached: process.platform !== 'win32', windowsHide: true });
  try {
    await new Promise(r => p.stdout.once('data', r));
    await stopTree(p.pid, { graceMs: 100 });
    assert.equal(treeAlive(p.pid), false);
  } finally { killTree(p.pid, 'SIGKILL'); }
});
