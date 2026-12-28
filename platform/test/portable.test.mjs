// 跨系统：系统差别只写在兼容层（lib/portable.mjs 和它同步出去的拷贝、lib/os.mjs、桌面外壳的 app/os-shell.mjs）。
// package.json 里的脚本在 Windows 上由 cmd 跑（node --test 的都设单条超时）：$(…)、管道接 grep/ls、rm -rf、cp、行首 FOO=1 这类 shell 写法起不来，要挑文件、设变量就写成 Node 脚本
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { manifest, stale } from '../bin/portable-sync.mjs';

const root = path.resolve(import.meta.dirname, '..', '..');
const SHELL_ONLY = [
  [/\$\(|`/, '命令替换'],
  [/\|\s*(grep|sed|awk|xargs|head|tail|sort)\b/, '管道接 Unix 命令'],
  [/(^|[;&|]\s*)(ls|cat|rm|cp|mv|mkdir -p|export|grep|sed|test|\[)\s/, 'Unix 命令'],
  [/(^|[;&|]\s*)[A-Z_][A-Z0-9_]*=\S*\s/, '行首设环境变量'],
];

// node --test 要带超时，也不只给一个目录（Node 22 不认）
const testCommand = (where, v) => (!/\bnode\b[^&|;]*\s--test(\s|$)/.test(v) ? [] : [
  ...(/--test-timeout=/.test(v) ? [] : [`${where}（没设 --test-timeout）：${v}`]),
  ...(/\s[\w./-]+\/(\s|$)/.test(v) ? [`${where}（只给了目录）：${v}`] : []),
]);

test('package.json 的脚本不用只有 Unix shell 才认的写法', { skip: !existsSync(path.join(root, '.git')) && '不是 Git 仓库' }, () => {
  const files = execFileSync('git', ['ls-files', '-z', '*package.json'], { cwd: root, encoding: 'utf8' }).split('\0').filter(f => f && !f.includes('node_modules/') && existsSync(path.join(root, f)));
  const bad = [];
  for (const f of files) {
    let pkg; try { pkg = JSON.parse(readFileSync(path.join(root, f), 'utf8')); } catch { continue; }
    for (const [k, v] of Object.entries(pkg.scripts || {})) {
      for (const [re, why] of SHELL_ONLY) if (re.test(v)) bad.push(`${f} scripts.${k}（${why}）：${v}`);
      // 卡住的测试要报出名字来，不能让整套一直挂着（Windows 上没有浏览器、子进程等不到时最容易）
      bad.push(...testCommand(`${f} scripts.${k}`, v));
    }
  }
  // 模板清单里配的测试命令一样管
  for (const f of execFileSync('git', ['ls-files', '-z', '*template.json'], { cwd: root, encoding: 'utf8' }).split('\0').filter(f => f && !f.includes('node_modules/') && existsSync(path.join(root, f)))) {
    let cfg; try { cfg = JSON.parse(readFileSync(path.join(root, f), 'utf8')); } catch { continue; }
    for (const k of ['command', 'push']) if (typeof cfg.test?.[k] === 'string') bad.push(...testCommand(`${f} test.${k}`, cfg.test[k]));
  }
  assert.deepEqual(bad, [], '改成 node 脚本（参考 templates/media/media/test/_run.mjs 的挑文件写法）');
});

// 兼容层本身：拷贝都跟源头一样
test('兼容层的拷贝都跟源头 lib/portable.mjs 一样', () => {
  assert.deepEqual(stale(), [], '改了源头要同步：node platform/bin/portable-sync.mjs');
});

test('兼容层的每份拷贝都有人用：同一个包里有文件 import 它（没人用的拷贝从 portable.json 里去掉）', { skip: !existsSync(path.join(root, '.git')) && '不是 Git 仓库' }, () => {
  const files = execFileSync('git', ['ls-files', '-z', '*.mjs', '*.js'], { cwd: root, encoding: 'utf8' }).split('\0').filter(f => f && !f.includes('node_modules/') && existsSync(path.join(root, f)));
  const imported = new Set();
  for (const f of files) {
    for (const m of readFileSync(path.join(root, f), 'utf8').matchAll(/(?:\bfrom\s*|\bimport\(\s*)['"](\.{1,2}\/[^'"]*portable\.mjs)['"]/g)) imported.add(path.posix.normalize(path.posix.join(path.posix.dirname(f), m[1])));
  }
  assert.deepEqual(manifest().copies.filter(c => existsSync(path.join(root, c)) && !imported.has(c)), []);
});

// 只支持某些系统、不支持 Windows 的包（package.json 的 os 写明），里面的代码不查
function macOnlyDirs() {
  return execFileSync('git', ['ls-files', '-z', '*package.json'], { cwd: root, encoding: 'utf8' }).split('\0').filter(f => f && !f.includes('node_modules/') && existsSync(path.join(root, f)))
    .filter(f => { try { const os = JSON.parse(readFileSync(path.join(root, f), 'utf8')).os; return Array.isArray(os) && (os.includes('!win32') || (os.some(o => !o.startsWith('!')) && !os.includes('win32'))); } catch { return false; } })
    .map(f => path.dirname(f) + '/');
}
const LAYER = new Set(['platform/lib/portable.mjs', 'platform/lib/os.mjs', 'platform/app/os-shell.mjs', ...manifest().copies]);
const RULES = [
  [/process\.platform\s*[!=]==?\s*['"]win32['"]/, "直接判断 win32：用兼容层的 IS_WIN"],
  [/\b(?:spawn|spawnSync|execFile|execFileSync|exec|execSync)\(\s*['"`](?:npm|npx|pnpm|yarn)(?:\.cmd)?(?:['"`]|\s)/, '直接起 npm：Windows 上它是 .cmd，用兼容层的 command()'],
  [/['"]python3?['"]/, "写死 python / python3：Windows 上没有 python3，用兼容层的 python()"],
  [/Scripts[\\/]+python(?:\.exe)?/, '写死虚拟环境里 python 的位置：用兼容层的 venvPython()'],
  [/venv['"]?\s*,?\s*['"/]?\s*bin['"]?\s*[,/]\s*['"]?python/, '写死 venv/bin/python：Windows 上在 Scripts\\python.exe，用兼容层的 venvPython()'],
  [/['"`]-Command['"`]|powershell[^\n]*\s-Command\b/i, '直接拼 PowerShell 的 -Command：外面再套一层 shell 会先展开 $变量、输出走系统代码页，用兼容层的 psArgs()'],
];
test('系统差别只写在兼容层：别处不直接判断 win32、不直接起 npm 和 Python', { skip: !existsSync(path.join(root, '.git')) && '不是 Git 仓库' }, () => {
  const macOnly = macOnlyDirs();
  const files = execFileSync('git', ['ls-files', '-z', '*.mjs', '*.js', '*.cjs'], { cwd: root, encoding: 'utf8' }).split('\0')
    .filter(f => f && !f.includes('node_modules/') && !/(^|\/)test\//.test(f) && !/\.min\.js$|(^|\/)(dist|vendor)\//.test(f) && !LAYER.has(f) && !macOnly.some(d => f.startsWith(d)) && existsSync(path.join(root, f)));
  const bad = [];
  for (const f of files) {
    readFileSync(path.join(root, f), 'utf8').split('\n').forEach((line, i) => {
      if (/^\s*(\/\/|\*)/.test(line)) return;
      for (const [re, why] of RULES) {
        // 只在 Mac / Linux 走的分支（同一行判断了 !IS_WIN）可以写 python3
        if (re.test(line) && !(why.startsWith('写死 python') && /!IS_WIN\b/.test(line))) bad.push(`${f}:${i + 1} ${why}`);
      }
    });
  }
  assert.deepEqual(bad, []);
});

// 兼容层的行为：两边都真起一次（Windows 实机自测会在 Windows 上跑这几条）
test('兼容层：找得到 node、npm 真能起来、Python 命令能跑、虚拟环境路径照系统', async () => {
  const { IS_WIN, which, command, python, venvPython } = await import('../lib/portable.mjs');
  const { spawnSync } = await import('node:child_process');
  assert.ok(which('node'), 'PATH 里找得到 node');
  assert.equal(which('没有这个命令-xyz'), '');
  const [file, args] = command('npm', ['--version']);
  if (IS_WIN) assert.match(path.basename(file).toLowerCase(), /^cmd(\.exe)?$/);
  const r = spawnSync(file, args, { encoding: 'utf8' });
  assert.equal(r.status, 0, `npm 起不来：${r.error?.message || r.stderr}`);
  assert.match(r.stdout.trim(), /^\d+\.\d+\.\d+/);
  const [py, ...pre] = python();
  assert.ok(py && !(IS_WIN && py === 'python3'), 'Windows 上不给 python3');
  if (which(py)) assert.equal(spawnSync(py, [...pre, '-c', 'print(1)'], { encoding: 'utf8' }).stdout.trim(), '1');
  assert.deepEqual(python({ override: 'uv run python' }), ['uv', 'run', 'python']);
  assert.equal(venvPython('v'), IS_WIN ? path.join('v', 'Scripts', 'python.exe') : path.join('v', 'bin', 'python'));
  if (IS_WIN) assert.throws(() => command('npm', ['a&b']), /不能带/);
});

// PowerShell 统一 UTF-8：命令经 -EncodedCommand、输出 UTF-8，脚本文件带 BOM、CRLF
test('路径写法：Windows 上正反斜杠混着、盘符大小写都换成一种；别的系统原样', async () => {
  const { foldPath, nativePath } = await import('../lib/portable.mjs');
  assert.equal(nativePath('c:\\a\\b/project/剪辑.otio', true), 'C:\\a\\b\\project\\剪辑.otio');
  assert.equal(nativePath('//nas/share/a', true), '\\\\nas\\share\\a');
  assert.equal(foldPath('C:/A/b.MP4', true), foldPath('c:\\a\\B.mp4', true));
  assert.equal(nativePath('/a\\b/c', false), '/a\\b/c');
  assert.equal(nativePath(null, true), '');
});

test('工程里的素材地址换成本机路径：认不出的回空，不抛（别的系统写的地址、写坏的、网上的）', async () => {
  const { fileOf } = await import('../lib/portable.mjs'), win = process.platform === 'win32';
  const here = path.join(import.meta.dirname, '片 1.mp4');
  assert.equal(fileOf(pathToFileURL(here).href), here);
  assert.equal(fileOf(here), here);
  assert.equal(fileOf(win ? 'file:///Users/x/a.mp4' : 'file://nas/share/a.mp4'), null);
  for (const bad of ['https://example.com/a.mp4', 'file://%%%', 'a.mp4', '', null]) assert.equal(fileOf(bad), null, String(bad));
});

test('改名盖过去被占着：隔一会儿再试；别的错、一直占着的照样抛', async () => {
  const { renameRetry } = await import('../lib/portable.mjs'), waits = [];
  const busy = (n, code) => { let k = 0; return async () => { if (k++ < n) throw Object.assign(new Error(code), { code }); return k; }; }, wait = async ms => { waits.push(ms); };
  assert.equal(await renameRetry('a', 'b', { tries: 10, doRename: busy(3, 'EPERM'), wait }), 4);
  assert.deepEqual(waits, [30, 60, 120]);
  await assert.rejects(renameRetry('a', 'b', { tries: 3, doRename: busy(9, 'EBUSY'), wait }), { code: 'EBUSY' });
  waits.length = 0;
  await assert.rejects(renameRetry('a', 'b', { tries: 10, doRename: busy(9, 'ENOENT'), wait }), { code: 'ENOENT' });
  assert.deepEqual(waits, []);
});

test('模板与平台存文件（写临时文件再改名盖过去）都用会重试的 renameRetry：Windows 上文件正被读着时不会悄悄存不上', { skip: !existsSync(path.join(root, '.git')) && '不是 Git 仓库' }, () => {
  const files = execFileSync('git', ['-C', root, 'ls-files', '-co', '--exclude-standard', '--', 'templates/*.mjs', 'platform/*.mjs'], { encoding: 'utf8' })
    .split('\n').filter(f => f && !/\/(test|dist)\//.test(f) && !LAYER.has(f) && existsSync(path.join(root, f)));
  const ATOMIC = /(?<![\w.])(?:fs\.)?rename(?:Sync)?\(\s*(?:tmp\w*|temp\w*|part\w*|half\w*|to|`[^`]*\.(?:tmp|part)[^`]*`)\s*,/;
  const bad = files.filter(f => {
    const src = readFileSync(path.join(root, f), 'utf8');
    if (/renameRetry(?:Sync)?\s+as\s+rename/.test(src)) return false;
    return src.split('\n').some(l => !/^\s*(\/\/|\*)/.test(l) && ATOMIC.test(l) && !/catch\s*\{[^}]*copyFile/.test(l));
  });
  assert.deepEqual(bad, []);

  // platform/{core,lib,bin}/**/*.mjs 一律不直接从 node:fs(/promises) 引入或调用裸 rename/renameSync（豁免兼容层与 jsonfile.mjs）
  const platFiles = execFileSync('git', ['-C', root, 'ls-files', '-co', '--exclude-standard', '--', 'platform/core/*.mjs', 'platform/lib/*.mjs', 'platform/bin/*.mjs'], { encoding: 'utf8' })
    .split('\n').filter(f => f && !LAYER.has(f) && f !== 'platform/lib/agent/jsonfile.mjs' && existsSync(path.join(root, f)));
  const platBad = platFiles.filter(f => {
    const src = readFileSync(path.join(root, f), 'utf8');
    return /import\s*\{[^}]*\brename(?:Sync)?\b[^}]*\}\s*from\s*['"]node:fs(?:\/promises)?['"]/.test(src)
      || /\bfs\.rename(?:Sync)?\s*\(/.test(src);
  });
  assert.deepEqual(platBad, [], '平台 core/lib/bin 改名一律走 renameRetry / renameRetrySync');
});

test('跨系统路径解析用 realpathSync.native：Windows 上普通 realpathSync 会退回 8.3 短名（process.argv[1] 入口判断除外）', { skip: !existsSync(path.join(root, '.git')) && '不是 Git 仓库' }, () => {
  const files = execFileSync('git', ['-C', root, 'ls-files', '-co', '--exclude-standard', '--', '*.mjs', '*.js', '*.cjs'], { encoding: 'utf8' })
    .split('\n').filter(f => f && !f.includes('node_modules/') && !/(^|\/)(test|tests|dist|vendor)\//.test(f) && !/\.min\.js$/.test(f) && !LAYER.has(f) && existsSync(path.join(root, f)));
  const bad = [];
  for (const f of files) {
    readFileSync(path.join(root, f), 'utf8').split('\n').forEach((line, i) => {
      if (/^\s*(\/\/|\*)/.test(line)) return;
      if (/\brealpathSync\s*\(/.test(line) && !/process\.argv\[1\]/.test(line)) bad.push(`${f}:${i + 1}`);
    });
  }
  assert.deepEqual(bad, [], '改用 realpathSync.native()');
});

test('兼容层：PowerShell 的命令和脚本文件都按 UTF-8 走', async () => {
  const { IS_WIN, psArgs, ps1File } = await import('../lib/portable.mjs');
  const args = psArgs('Write-Output "猫窝 $env:X"');
  const enc = args[args.indexOf('-EncodedCommand') + 1];
  const script = Buffer.from(enc, 'base64').toString('utf16le');
  assert.match(script, /OutputEncoding = \[Text\.Encoding\]::UTF8/);
  assert.match(script, /Write-Output "猫窝 \$env:X"$/, '脚本原样带过去，$ 不被展开');
  const file = ps1File('Write-Output "猫窝"\nexit 0');
  assert.equal(file.charCodeAt(0), 0xfeff, '带 BOM');
  assert.doesNotMatch(file.replace(/\r\n/g, ''), /\n/, '换行都是 CRLF');
  const withParam = ps1File('param([string]$Name, [switch]$App)\nWrite-Output $Name');
  assert.match(withParam, /^\uFEFFparam\(\[string\]\$Name, \[switch\]\$App\)\r\n\[Console\]::OutputEncoding/, 'param 留在第一句，设 UTF-8 那句跟在后面');
  if (IS_WIN) {
    // 真起一次：中文原样读回来
    const out = execFileSync('powershell.exe', psArgs('Write-Output "猫窝 $env:CB_X"'), { encoding: 'utf8', env: { ...process.env, CB_X: '小猫' }, windowsHide: true }).trim();
    assert.equal(out, '猫窝 小猫');
    // 脚本文件带参数：参数收得到、中文原样
    const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs');
    const dir = mkdtempSync(path.join((await import('node:os')).tmpdir(), 'ps1-'));
    try {
      writeFileSync(path.join(dir, 'a.ps1'), ps1File('param([string]$Name)\nWrite-Output "猫窝 $Name"'));
      const out2 = execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(dir, 'a.ps1'), 'abc'], { encoding: 'utf8', windowsHide: true }).trim();
      assert.equal(out2, '猫窝 abc');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
});

test('桌面外壳的系统差别只在 app/os-shell.mjs：别的文件不自己判断是哪个系统', () => {
  const dir = path.join(root, 'platform/app');
  const bad = readdirSync(dir).filter(f => /\.(mjs|cjs)$/.test(f) && f !== 'os-shell.mjs')
    .filter(f => /process\.platform|\bIS_MAC\b|\bisMac\b|\bIS_WIN\b|\bisWin\b/.test(readFileSync(path.join(dir, f), 'utf8')));
  assert.deepEqual(bad, []);
});
