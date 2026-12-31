// 由 platform/lib/portable.mjs 同步来的拷贝，别在这里改：改源头后跑 node platform/bin/portable-sync.mjs
// 跨系统兼容层（macOS / Linux / Windows）：各系统真不一样、平台和模板都会碰到的几件事只写在这里，别处不直接判断 win32。
// 不 import 任何本仓库的文件：模板和技能拷一份进自己目录（node platform/bin/portable-sync.mjs，清单在同目录 portable.json），
// 导成独立仓库也能用；拷贝跟这份不一样，平台测试（test/portable.test.mjs）会拦下。平台自己经 lib/os.mjs 用它。
// 收的几件事：几个进程写同一个文件时排队（withFileLock）、是不是 Windows、PATH 叫什么、补 PATH（withPath）、找命令、拆一行命令（splitCommand）、起命令（npm 装的 .cmd 直接起它背后的程序，认不出的经 cmd.exe）、起 Python 用哪个命令、虚拟环境里的 python 在哪、收一整棵进程（killTree）、改名盖过去被占着时重试（renameRetrySync）、外面来的网络路径先拦下（strayNetPath）。
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, readFileSync, renameSync, statSync } from 'node:fs';
import { mkdir, rename, rm, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const IS_WIN = process.platform === 'win32';
export const IS_MAC = process.platform === 'darwin';

// Windows 的网络路径（\\主机\共享、//主机/共享、\\?\UNC\…）：光是 stat、realpath 一下就会去连那台主机，还可能把当前用户的 NTLM 凭据交出去。
// 请求、消息里带来的路径，碰文件系统之前先过这一关；roots 是用户自己登记过的目录，在里面的照常放行（只按字面比，不碰文件系统）
export function strayNetPath(p, roots = [], win = IS_WIN) {
  if (!win || !/^[\\/](?:[\\/]|\?\?[\\/])/.test(String(p || ''))) return false;
  const norm = v => path.win32.resolve(String(v)).replace(/\\+$/, '').toLowerCase(), at = norm(p);
  return !roots.some(r => r && (at === norm(r) || at.startsWith(`${norm(r)}\\`)));
}

// 网址、清单里来的路径换成这个系统的写法：Windows 上 C:/a、C:\\a/b、c:\\a 都是同一个地方，正反斜杠混着写就和自己拼的对不上。别的系统原样
export const nativePath = (p, win = IS_WIN) => (win ? String(p || '').replace(/\//g, '\\').replace(/^[a-z](?=:)/, d => d.toUpperCase()) : String(p || ''));
// 比两个路径是不是同一个写法：Windows 上不分大小写
export const foldPath = (p, win = IS_WIN) => (win ? nativePath(p, true).toLowerCase() : String(p || ''));

// 工程、清单里的地址（file:// 或本机绝对路径）在这台电脑上的路径；网上的、别的系统写的（没有盘符的 file:///Users/… 拿到 Windows 上）认不出回 null，不抛
export function fileOf(url) {
  const u = String(url || '');
  try { return u.startsWith('file:') ? nativePath(fileURLToPath(u)) : path.isAbsolute(u) ? nativePath(u) : null; } catch { return null; }
}

// 环境变量里 PATH 那一项的名字（Windows 上常是 Path，且不分大小写）
export const pathKey = (env = process.env) => (IS_WIN ? Object.keys(env).find(k => k.toUpperCase() === 'PATH') || 'Path' : 'PATH');

export const pathOf = (env = process.env) => String(env[pathKey(env)] || '');

// 常见的命令安装位置：从图形程序或计划任务里起来时 PATH 往往不全
export function binDirs({ home = homedir(), env = process.env } = {}) {
  if (!IS_WIN) return { front: [path.join(home, '.local/bin'), '/opt/homebrew/bin', '/opt/homebrew/sbin', '/usr/local/bin'], back: ['/usr/bin', '/bin', '/usr/sbin', '/sbin'] };
  const pf = env.ProgramFiles || 'C:\\Program Files', local = env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), roaming = env.APPDATA || path.join(home, 'AppData', 'Roaming');
  return {
    front: [path.join(home, '.local', 'bin'), path.join(roaming, 'npm'), path.join(pf, 'nodejs'), path.join(pf, 'Git', 'cmd')],
    back: [path.join(pf, 'Git', 'usr', 'bin'), path.join(local, 'Microsoft', 'WindowsApps'), path.join(local, 'Microsoft', 'WinGet', 'Links')],
  };
}

// 补好 PATH 的环境（不改传进来的那份）：常见位置在前、系统目录在后，去重
export function withPath(env = process.env, { home = homedir(), first = [] } = {}) {
  const key = pathKey(env), { front, back } = binDirs({ home, env });
  const out = { ...env };
  if (IS_WIN) for (const k of Object.keys(out)) if (k !== key && k.toUpperCase() === 'PATH') delete out[k];
  out[key] = [...new Set([...first, ...front, ...pathOf(env).split(path.delimiter), ...back].filter(Boolean))].join(path.delimiter);
  return out;
}

// 按 PATH 找命令，找到给完整路径，没有给 ''。Windows 上照 PATHEXT 补 .exe / .cmd 等；
// winget 装的命令是「应用执行别名」（重解析点），stat 读不了、lstat 看得见
export function which(bin, env = process.env) {
  if (!bin) return '';
  const isFile = f => { try { return statSync(f).isFile(); } catch { try { return IS_WIN && !lstatSync(f).isDirectory(); } catch { return false; } } };
  const exts = IS_WIN && !path.extname(bin) ? String(env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean).map(e => e.toLowerCase()) : [''];
  if (bin.includes('/') || (IS_WIN && bin.includes('\\'))) return exts.map(e => bin + e).find(isFile) || '';
  for (const dir of String(env[pathKey(env)] || '').split(path.delimiter).filter(Boolean)) {
    const hit = exts.map(e => path.join(dir, bin + e)).find(isFile);
    if (hit) return hit;
  }
  return '';
}

// 把一行命令拆成一个个参数：按空格拆，认单双引号；反斜杠转义后面那个字。
// Windows 的路径里全是反斜杠：只有后面跟着引号、空白时才算转义，别的照原样留着
export function splitCommand(text, win = IS_WIN) {
  const out = []; let cur = '', quote = '', had = false;
  const escapes = i => i + 1 < text.length && (!win || (quote ? text[i + 1] === quote : /["'\s]/.test(text[i + 1])));
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) { if (c === quote) quote = ''; else if (c === '\\' && quote === '"' && escapes(i)) cur += text[++i]; else cur += c; continue; }
    if (c === '"' || c === "'") { quote = c; had = true; continue; }
    if (c === '\\' && escapes(i)) { cur += text[++i]; had = true; continue; }
    if (/\s/.test(c)) { if (cur || had) out.push(cur); cur = ''; had = false; continue; }
    cur += c; had = true;
  }
  if (quote) throw new Error('命令里的引号没配对');
  if (cur || had) out.push(cur);
  return out;
}

// npm 装的命令是个 .cmd，只转一道手：从里面认出真正的程序（自带的 exe，或 node 加一个 js），直接起它。认不出回 null
// 兼容老版 cmd-shim 的 IF EXIST "%~dp0\node.exe" (...) ELSE (node ... %*) 双分支：按行遍历所有非注释匹配，取首个真正存在的目标
export const shimTarget = (file, env) => {
  const raw = existsSync(file) ? readFileSync(file, 'utf8') : '';
  const dir = path.dirname(file) + path.sep, own = path.join(dir, 'node.exe'), node = existsSync(own) ? own : 'node';
  for (const line of raw.split(/\r?\n/)) {
    if (/^\s*(?:@?REM\b|::)/i.test(line)) continue;
    const m = /(?:^|[\s@(])(?:"([^"\r\n]+)"|node)(?:[ \t]+"([^"\r\n]+)")?[ \t]+%\*[ \t)]*$/i.exec(line);
    if (!m) continue;
    const [prog, ...pre] = [m[1] || node, m[2]].filter(Boolean).map(s => s.replace(/(?:%~dp0|%dp0%)\\?/gi, () => dir).replace(/%_prog%/gi, () => node));
    const exe = which(prog, env);
    if (/\.exe$/i.test(exe) && pre.every(f => existsSync(f))) return [exe, ...pre];
  }
  return null;
};

// 起一个命令用的 [程序, 参数]，交给 spawn / execFile（不要再加 shell: true）。
// Windows 上 npm 装的命令、npm、npx 自己都是 .cmd 批处理，Node 直接起报 EINVAL / ENOENT：认得出背后真正程序的直接起那个（参数原样，不怕特殊字符），
// 认不出的（npm、npx、手写的批处理）换成 cmd.exe /d /c <命令> <参数>。经 cmd.exe 时参数里的 & | < > ^ % " 会被它解释，带这些字的参数直接报错，别指望转义。
const BATCH = /^(npm|npx|pnpm|yarn|corepack)$/i;
export function command(bin, args = [], env = process.env) {
  if (!IS_WIN) return [bin, args];
  const found = which(bin, env);
  const batch = /\.(cmd|bat)$/i.test(found || bin) || (!found && BATCH.test(bin));
  if (!batch) return [found || bin, args];
  const real = found && shimTarget(found, env);
  if (real) return [real[0], [...real.slice(1), ...args]];
  const bad = args.find(a => /[&|<>^%"\r\n]/.test(String(a)));
  if (bad != null) throw new Error(`经 cmd.exe 起 ${bin} 时参数不能带 & | < > ^ % "：${bad}`);
  return [env.ComSpec || 'cmd.exe', ['/d', '/c', bin, ...args]];
}

// 起 Python 用的 [程序, 前置参数]（后面接脚本和参数）。override 是使用者指定的命令（如某个环境变量的值，按空格拆）。
// Windows 上没有 python3：有 py 启动器用 py -3，再找 python（WindowsApps 里那个是去应用商店的空壳，不算）；别的系统用 python3
export function python({ override = '', env = process.env } = {}) {
  if (override) return override.split(' ').filter(Boolean);
  if (!IS_WIN) return ['python3'];
  if (which('py', env)) return ['py', '-3'];
  const p = which('python', env);
  return [p && !/[\\/]WindowsApps[\\/]/i.test(p) ? p : 'python'];
}

// 某个 Python 虚拟环境（venv 目录）里的 python：Windows 上在 Scripts\python.exe，别的系统在 bin/python
export const venvPython = venvDir => (IS_WIN ? path.join(venvDir, 'Scripts', 'python.exe') : path.join(venvDir, 'bin', 'python'));

// PowerShell（Windows 自带的 5.1）统一用 UTF-8：
// - 起命令一律经 -EncodedCommand（脚本转 UTF-16 再 base64）：不经任何一层引号（外面再套一层 PowerShell 也不会把 $变量 先展开掉），中文不过代码页
// - 输出设成 UTF-8：不设的话按系统代码页往外写，读回来的中文是乱码
// - 落成文件的脚本写成 UTF-8 带 BOM、CRLF：5.1 读没 BOM 的脚本按系统代码页，中文会乱
// 进度条也关掉：经 -EncodedCommand 起时它会把进度当成一堆 XML 打到错误输出里
const PS_UTF8 = "[Console]::OutputEncoding = [Text.Encoding]::UTF8; $OutputEncoding = [Text.Encoding]::UTF8; $ProgressPreference = 'SilentlyContinue'";
export const psArgs = (script, extra = []) => ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', ...extra, '-EncodedCommand', Buffer.from(`${PS_UTF8}\n${script}`, 'utf16le').toString('base64')];
// param(...) 必须是脚本第一句：有的话设 UTF-8 那句放在它后面
export const ps1File = script => {
  const head = /^\s*param\((?:[^()]|\([^()]*\))*\)[^\n]*\n/.exec(script)?.[0] || '';
  return `\uFEFF${head}${PS_UTF8}\n${script.slice(head.length)}`.replace(/\r?\n/g, '\r\n');
};

// 几个进程（主服务、模板的服务）写同一个文件时排队：旁边建一个 <文件>.lock 目录当锁，做完删掉；
// 拿着锁的进程没了（目录超过 10 秒没动）就当没人拿，等 5 秒还拿不到就报错。锁里只做读一遍、写一遍这样的短活
export async function withFileLock(file, fn, { waitMs = 5000, staleMs = 10000 } = {}) {
  const lock = `${file}.lock`, until = Date.now() + waitMs;
  await mkdir(path.dirname(file), { recursive: true });
  for (;;) {
    try { await mkdir(lock); break; } catch (e) {
      // Windows 上刚删掉的目录还在收尾时报 EPERM，跟有人拿着一样等
      if (e.code !== 'EEXIST' && !(IS_WIN && e.code === 'EPERM')) throw e;
      const at = (await stat(lock).catch(() => null))?.mtimeMs;
      if (at && Date.now() - at > staleMs && await breakLock(lock, staleMs)) continue;
      if (Date.now() > until) throw Object.assign(new Error('文件正被占着，稍后再试'), { code: 'ELOCKED' });
      await new Promise(r => setTimeout(r, 30));
    }
  }
  const owner = path.join(lock, `${process.pid}-${Math.random().toString(36).slice(2)}`);
  await mkdir(owner).catch(() => {});
  // 自己占得太久、锁已经被别人接手的，不删别人的
  try { return await fn(); } finally { if (await stat(owner).catch(() => null)) await rm(lock, { recursive: true, force: true }); }
}
// 清过期锁一次只许一个来：几个同时看到过期就各删各的话，后删的会删掉先删那个刚建的新锁
async function breakLock(lock, staleMs) {
  const guard = `${lock}.break`;
  try { await mkdir(guard); } catch {
    const at = (await stat(guard).catch(() => null))?.mtimeMs;
    if (at && Date.now() - at > staleMs) await rm(guard, { recursive: true, force: true });
    return false;
  }
  try {
    const at = (await stat(lock).catch(() => null))?.mtimeMs;
    if (at && Date.now() - at > staleMs) await rm(lock, { recursive: true, force: true });
    return true;
  } finally { await rm(guard, { recursive: true, force: true }); }
}

// 连同它开的子进程一起收：mac / Linux 收整个进程组（起的时候要 detached: true），Windows 用 taskkill /T（命令行程序收不到「请关闭」，只能 /F）
export function killTree(pid, signal = 'SIGTERM') {
  pid = Number(pid);
  if (!(pid > 1)) return false;
  if (IS_WIN) {
    try { execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }); return true; } catch { /* 已经没了，或收不动：再直接收它自己 */ }
  } else {
    try { process.kill(-pid, signal); return true; } catch { /* 不是一组的头 */ }
  }
  try { process.kill(pid, signal); return true; } catch { return false; }
}

// 改名盖过去：Windows 上目标文件正被别的程序（杀毒、索引、另一个进程在读）短暂占着时会报 EPERM / EACCES / EBUSY，隔一会儿再试，最多等两秒左右；
// 别的错和试完还不行的照样抛出去。别的系统上这几个错是真没权限，不等
export function renameRetrySync(from, to, { tries = IS_WIN ? 10 : 1, doRename = renameSync, wait = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms) } = {}) {
  for (let i = 0; ; i++) {
    try { return doRename(from, to); }
    catch (e) { if (!['EPERM', 'EACCES', 'EBUSY'].includes(e?.code) || i >= tries - 1) throw e; wait(Math.min(300, 30 * 2 ** i)); }
  }
}
// 同上，不挡住别的事的写法：服务里存文件用这个
export async function renameRetry(from, to, { tries = IS_WIN ? 10 : 1, doRename = rename, wait = ms => new Promise(r => setTimeout(r, ms)) } = {}) {
  for (let i = 0; ; i++) {
    try { return await doRename(from, to); }
    catch (e) { if (!['EPERM', 'EACCES', 'EBUSY'].includes(e?.code) || i >= tries - 1) throw e; await wait(Math.min(300, 30 * 2 ** i)); }
  }
}

// 同一台电脑装了第二套猫窝（CATBOX_PORT 不是 4500）时，模板服务的端口整体平移：偏移 = CATBOX_PORT − 4500，
// CATBOX_SVC_OFFSET 盖过。单独独立运行时两个都没设，偏移 0。
export function svcOffset(env = process.env) {
  const own = String(env.CATBOX_SVC_OFFSET ?? '').trim();
  if (!own) return (Number(env.CATBOX_PORT) || 4500) - 4500;
  const n = Number(own);
  if (!Number.isInteger(n)) throw new Error(`CATBOX_SVC_OFFSET 要是一个整数，现在是「${own}」`);
  return n;
}
// 默认端口 base 在这一套里实际用哪个
export function svcPort(base, env = process.env) {
  const port = base + svcOffset(env);
  if (port < 1024 || port > 65535) throw new Error(`端口 ${base} 平移后是 ${port}，超出范围（1024–65535）：设环境变量 CATBOX_SVC_OFFSET 换一个偏移`);
  return port;
}
// 猫窝起的服务在回应里带上自己是哪一套的（CATBOX_SET），别的套看到就不连
export function tagResponse(res, env = process.env) {
  if (env.CATBOX_SET) res.setHeader('X-Catbox-Set', env.CATBOX_SET);
}
