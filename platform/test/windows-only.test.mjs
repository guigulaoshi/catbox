// 只有在真的 Windows 上才暴露的问题，每条都照原样造出那个场景。别的系统上跳过；推送前 bin/win-check.mjs 在 Windows 实机上跑
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import http from 'node:http';
import { mkdir, mkdtemp, readdir, readFile, readlink, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { UPDATE } from '../bin/win-deploy.mjs';
import { REMOTE_DIR, snapshotBundle } from '../bin/win-check.mjs';
import { rootPlaced } from '../core/chat-agents.mjs';
import { createSkills } from '../core/skills.mjs';
import { selfTls } from '../lib/tls.mjs';
import { findCommand, ps1File, psArgs, shellArgv, spawnAway, withPath } from '../lib/os.mjs';
import { createCatbox } from '../server.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const only = { skip: process.platform !== 'win32' && '只在 Windows 上跑', timeout: 90000 };
const until = async (fn, what) => { for (let i = 0; i < 300; i++) { if (await fn()) return; await new Promise(r => setTimeout(r, 100)); } assert.fail(`等不到：${what}`); };
const temp = async (t, name) => { const d = await mkdtemp(path.join(tmpdir(), `catbox-win-${name}-`)); t.after(() => rm(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })); return d; };

test('重启服务：上一份日志留成 .1.log，不被盖掉', only, async t => {
  const dir = await temp(t, 'log'), log = path.join(dir, 'main.log'), script = path.join(dir, 's.mjs');
  await writeFile(script, 'console.log(process.argv[2]);');
  spawnAway([script, 'first'], { cwd: dir, log });
  await until(async () => /first/.test(await readFile(log, 'utf8').catch(() => '')), '第一份日志');
  await until(() => { try { spawnAway([script, 'second'], { cwd: dir, log }); return true; } catch { return false; } }, '再起');
  await until(async () => /second/.test(await readFile(log, 'utf8').catch(() => '')), '第二份日志');
  assert.match(await readFile(path.join(dir, 'main.1.log'), 'utf8'), /first/);
});

// Agent 的命令行多半把自己起的命令放进一个「关掉就一起收」的作业：在对话里重启服务，Agent 闲置被收时新起的服务不能跟着没了
test('在关掉就一起收的作业里起服务：作业关了服务还在，环境变量、工作目录、日志都带过去', only, async t => {
  const dir = await temp(t, 'job'), log = path.join(dir, 'main.log'), beat = path.join(dir, 'beat.txt'), stop = path.join(dir, 'stop'), said = path.join(dir, 'said');
  const q = v => `'${v.replace(/'/g, "''")}'`;
  await writeFile(path.join(dir, 'svc.mjs'), `import fs from 'node:fs'; console.log(process.env.CB_WORD, process.cwd()); let n = 0; const t = setInterval(() => { fs.writeFileSync(${JSON.stringify(beat)}, String(++n)); if (fs.existsSync(${JSON.stringify(stop)})) { clearInterval(t); process.exit(0); } }, 100);`);
  await writeFile(path.join(dir, 'caller.mjs'), `import { spawnAway } from ${JSON.stringify(new URL('../lib/os.mjs', import.meta.url).href)}; spawnAway([${JSON.stringify(path.join(dir, 'svc.mjs'))}], { cwd: ${JSON.stringify(dir)}, log: ${JSON.stringify(log)}, env: { ...process.env, CB_WORD: '中文 "引号" 100%' } }); setInterval(() => {}, 1000);`);
  const probe = `Add-Type 'using System; using System.Runtime.InteropServices; public static class J { [DllImport("kernel32.dll", CharSet=CharSet.Unicode)] static extern IntPtr CreateJobObject(IntPtr a, string n); [DllImport("kernel32.dll")] static extern bool SetInformationJobObject(IntPtr j, int c, IntPtr p, uint l); [DllImport("kernel32.dll")] public static extern bool AssignProcessToJobObject(IntPtr j, IntPtr p); [DllImport("kernel32.dll")] public static extern bool CloseHandle(IntPtr h); [StructLayout(LayoutKind.Sequential)] struct E { public long a, b; public uint Flags; public UIntPtr c, d; public uint e; public UIntPtr f; public uint g, h; public ulong i, j, k, l, m, n; public UIntPtr o, p, q, r; } public static IntPtr Make() { IntPtr j = CreateJobObject(IntPtr.Zero, null); E e = new E(); e.Flags = 0x2000; int n = Marshal.SizeOf(e); IntPtr p = Marshal.AllocHGlobal(n); Marshal.StructureToPtr(e, p, false); if (!SetInformationJobObject(j, 9, p, (uint)n)) throw new Exception("job"); return j; } }'
$job = [J]::Make(); if (-not [J]::AssignProcessToJobObject($job, (Get-Process -Id $PID).Handle)) { exit 1 }; Set-Content -LiteralPath ${q(said)} 'in'; & ${q(process.execPath)} ${q(path.join(dir, 'caller.mjs'))}`;
  const holder = spawn('powershell.exe', psArgs(probe), { stdio: 'ignore', windowsHide: true });
  try {
    await until(async () => Number(await readFile(beat, 'utf8').catch(() => 0)) > 2, '服务起来');
    assert.equal((await readFile(said, 'utf8')).trim(), 'in', '真放进作业里了');
    // 作业是调用方自己拿着的：它一没，作业关上，里面的全收
    const gone = new Promise(r => holder.once('exit', r)); holder.kill(); await gone;
    const was = Number(await readFile(beat, 'utf8')); await until(async () => Number(await readFile(beat, 'utf8').catch(() => 0)) > was + 3, '作业关了服务还在跑');
    assert.match(await readFile(log, 'utf8'), /中文 "引号" 100% .*catbox-win-job-/);
  } finally {
    // 先让服务自己退、不再写心跳，再删它的工作目录
    await writeFile(stop, ''); spawnSync('taskkill', ['/PID', String(holder.pid), '/T', '/F'], { stdio: 'ignore' });
    let last = ''; await until(async () => { const now = await readFile(beat, 'utf8').catch(() => ''); const same = now === last; last = now; return same; }, '服务退了');
  }
});

test('无痕对话的文件正被别的程序占着：彻底删除说清原因、清单里留着、还是无痕；放开后删得掉', only, async t => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-win-busy-'));
  let box;
  t.after(async () => {
    if (box) { box.server.closeAllConnections?.(); box.server.close(); }
    await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  const home = path.join(top, 'home'), chats = path.join(top, 'chats');
  await mkdir(home); await mkdir(chats); await writeFile(path.join(home, 'roots.json'), '[]');
  box = createCatbox({ home, selfDir: plat, chatsDir: chats, catboxDir: path.join(chats, '猫窝'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const post = async (p, b) => { const r = await fetch(`http://127.0.0.1:${box.server.address().port}${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' }, body: JSON.stringify(b) }); return { code: r.status, ...await r.json() }; };
  const h = (await post('/api/tree/add', { name: '悄悄', hidden: true })).id, file = path.join((await box.tree.find(h)).dir, 'secret.txt'), flag = path.join(top, 'held');
  await writeFile(file, 'x');
  const holder = spawn('powershell.exe', psArgs(`$f=[IO.File]::Open('${file.replace(/'/g, "''")}','Open','Read','None'); Set-Content -LiteralPath '${flag.replace(/'/g, "''")}' 1; [Console]::In.ReadLine() | Out-Null; $f.Close()`), { stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true });
  try {
    await until(() => existsSync(flag), '占住文件');
    const r = await post('/api/tree/remove', { id: h });
    assert.ok(r.code >= 400); assert.match(r.error, /没删完/);
    assert.equal((await box.tree.find(h))?.hidden, true);
  } finally { holder.stdin.end('\n'); await new Promise(r => (holder.exitCode === null ? holder.once('exit', r) : r())); }
  assert.equal((await post('/api/tree/remove', { id: h })).purged, true);
  assert.equal(existsSync(file), false);
});

test('解析不了的技能链接（报的不是「不存在」，比如这个进程跟不过去的）：不当成断的，不换成自己的', async t => {
  const top = await temp(t, 'link'), skillsDir = path.join(top, 'mine'), user = path.join(top, 'user'), root = path.join(user, '.claude', 'skills'), other = path.join(top, 'other');
  for (const d of [path.join(skillsDir, 'todo'), root]) await mkdir(d, { recursive: true });
  await writeFile(path.join(skillsDir, 'todo', 'SKILL.md'), '---\nname: todo\ndescription: x\n---\n');
  // 两个链接互相指着：系统解析不出来
  await symlink(other, path.join(root, 'todo'), 'junction'); await symlink(path.join(root, 'todo'), other, 'junction');
  await assert.rejects(realpath(path.join(root, 'todo')), e => e.code !== 'ENOENT');
  const was = await readlink(path.join(root, 'todo'));
  await createSkills({ skillsDir, home: user, trash: path.join(top, 'Trash') }).sync({ quiet: true });
  assert.equal(await readlink(path.join(root, 'todo')), was);
});

test('对话里的 Agent 用 curl 从标准输入发中文：收到的一字不差', only, async t => {
  let got = '';
  const srv = http.createServer(async (req, res) => { const b = []; for await (const c of req) b.push(c); got = Buffer.concat(b).toString('utf8'); res.end('ok'); });
  await new Promise(r => srv.listen(0, '127.0.0.1', r)); t.after(() => srv.close());
  const [sh, ...pre] = shellArgv({});
  const kid = spawn(sh, [...pre, `curl -s -X POST http://127.0.0.1:${srv.address().port}/ --data-binary @- <<'EOF'\n{"text":"喵喵，记一条待办"}\nEOF`], { windowsHide: true, stdio: 'ignore' });
  await new Promise(r => kid.once('exit', r));
  assert.equal(JSON.parse(got).text, '喵喵，记一条待办');
});

test('快照按路径恢复、恢复演练：C:\\ 开头的路径也找得到、恢复得出文件', { ...only, skip: only.skip || (!findCommand('restic', withPath(process.env)) && '没装 restic') }, async t => {
  const top = await temp(t, 'snap'), root = path.join(top, 'CatBox'), user = path.join(top, 'user'), dir = path.join(root, 'chats', '甲[1]');
  await mkdir(dir, { recursive: true }); await mkdir(user); await writeFile(path.join(dir, '内容.md'), '在');
  await mkdir(path.join(root, 'chats', '猫窝', '.catbox'), { recursive: true }); await writeFile(path.join(root, 'chats', '猫窝', '.catbox', 'todos.json'), '{}');
  const run = (...a) => spawnSync(process.execPath, [path.join(plat, 'bin', 'snapshot.mjs'), ...a], { encoding: 'utf8', windowsHide: true, env: { ...process.env, CATBOX_ROOT: root, CATBOX_HOME: path.join(root, 'runtime'), CATBOX_USER_HOME: user, CATBOX_SNAPSHOT_REPO: path.join(top, 'repo') } });
  const good = (...a) => { const p = run(...a); assert.equal(p.status, 0, `${a[0]}：${p.stderr || p.stdout}`); };
  good('backup'); good('restore', path.join(top, 'only'), dir); good('drill');
  const back = await readdir(path.join(top, 'only'), { recursive: true });
  assert.ok(back.some(f => f.endsWith('内容.md')), back.join('\n'));
});

test('同一个目录写成 8.3 短名和长名：认得出是一处（临时目录、用户名超过 8 个字的电脑上常见）', only, async t => {
  const top = await realpath(await temp(t, 'a long folder name')), dir = path.join(top, 'some chat folder');
  await mkdir(dir);
  const short = spawnSync('powershell.exe', psArgs(`(New-Object -ComObject Scripting.FileSystemObject).GetFolder('${dir.replace(/'/g, "''")}').ShortPath`), { encoding: 'utf8', windowsHide: true }).stdout.trim();
  if (!/~\d/.test(path.basename(short))) return t.skip('这块盘关掉了 8.3 短名');
  assert.equal(rootPlaced(short, top), true);
  assert.equal(rootPlaced(dir, path.dirname(short)), true);
  assert.equal(rootPlaced(short, path.join(path.dirname(top), '别处')), false, '不在里面的认得出');
});

test('Windows Path 键在 withPath 置顶目录后不被 PATH 覆盖丢掉', only, () => {
  const env = withPath({ Path: 'C:\\Windows\\System32' }, { first: ['C:\\Tools\\rclone'] });
  const keys = Object.keys(env).filter(k => k.toUpperCase() === 'PATH');
  assert.deepEqual(keys, ['Path']);
  const parts = env.Path.split(path.delimiter);
  assert.equal(parts[0], 'C:\\Tools\\rclone');
  assert.ok(parts.includes('C:\\Windows\\System32'));
});

test('工作树收工：目录还被刚要退的进程占着，等它放开再删，不报删不掉', only, async t => {
  const top = await realpath(await temp(t, 'wt')), wt = path.join(top, '.worktrees', 'busy'), bin = path.join(top, 'platform', 'bin');
  const git = (cwd, ...a) => { const p = spawnSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { encoding: 'utf8', windowsHide: true }); assert.equal(p.status, 0, p.stderr); return p.stdout.trim(); };
  await mkdir(bin, { recursive: true });
  await writeFile(path.join(bin, 'worktree-done.mjs'), await readFile(path.join(plat, 'bin', 'worktree-done.mjs')));
  for (const d of ['core', 'lib']) await symlink(path.join(plat, d), path.join(top, 'platform', d), 'junction');
  await writeFile(path.join(top, '.gitignore'), 'platform/\n.worktrees/\n');
  git(top, 'init', '-q', '-b', 'main'); git(top, 'add', '.gitignore'); git(top, 'commit', '-qm', 'init'); git(top, 'worktree', 'add', '-q', wt, '-b', 'busy');
  // 只占着当前目录、命令行里看不出来（收进程那步认不到它）；看到 git 已经在删了才退，保证 git 自己那次一定删不掉
  const holder = spawn(process.execPath, ['-e', "const fs=require('fs');process.stdout.write('1');const i=setInterval(()=>{if(!fs.existsSync('.git')){clearInterval(i);setTimeout(()=>{},500)}},10)"], { cwd: wt, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
  try {
    await new Promise(r => holder.stdout.once('data', r));
    const p = spawnSync(process.execPath, [path.join(bin, 'worktree-done.mjs'), 'busy', '--no-test'], { encoding: 'utf8', windowsHide: true });
    assert.equal(p.status, 0, p.stderr);
    assert.equal(existsSync(wt), false);
    assert.equal(git(top, 'branch', '--list', 'busy'), '');
  } finally { holder.kill(); }
});

test('用户名带中文：自签证书照样生成（openssl 按代码页收参数，只能给它文件名）', only, async t => {
  const dir = path.join(await temp(t, 'tls'), '新 用户', 'tls');
  const tls = await selfTls(dir);
  assert.match(String(tls.cert), /BEGIN CERTIFICATE/);
  assert.ok(existsSync(path.join(dir, 'tls.key')));
});

// 换装脚本真跑一遍：脚本里的用户目录整个换成临时目录，碰不到这台电脑上装着的那份
test('换装脚本：有本地改动先存成补丁、挡路的同名文件留底，换成新代码；没装的跳过', only, async t => {
  const top = await realpath(await temp(t, 'deploy')), home = path.join(top, 'home'), base = path.join(home, REMOTE_DIR), src = path.join(top, 'src'), dest = path.join(home, 'CatBox');
  const git = (cwd, ...a) => { const p = spawnSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'core.autocrlf=false', ...a], { encoding: 'utf8', windowsHide: true }); assert.equal(p.status, 0, p.stderr); return p.stdout.trim(); };
  const put = async (dir, f, text) => { await mkdir(path.dirname(path.join(dir, f)), { recursive: true }); await writeFile(path.join(dir, f), text); };
  await mkdir(src, { recursive: true }); await mkdir(base, { recursive: true });
  git(src, 'init', '-q', '-b', 'main');
  await put(src, 'a.txt', 'one\n'); await put(src, 'platform/package.json', '{"name":"demo","version":"1.0.0"}'); await put(src, 'platform/app/main.mjs', '//\n');
  git(src, 'add', '-A'); git(src, 'commit', '-qm', 'one');
  git(top, 'clone', '-q', '-c', 'core.autocrlf=false', src, dest);
  await put(src, 'a.txt', 'two\n'); await put(src, 'new.txt', 'theirs\n'); git(src, 'add', '-A'); git(src, 'commit', '-qm', 'two');
  await put(dest, 'a.txt', 'mine\n'); await put(dest, 'new.txt', 'mine, untracked\n');

  const [first, ...rest] = UPDATE.split('\n'), body = rest.join('\n').replaceAll('$HOME', () => '$FakeHome');
  const script = [first, `$FakeHome = '${home.replace(/'/g, "''")}'`, body].join('\n');
  assert.doesNotMatch(script, /\$HOME\b|\$env:/i, '脚本里还有指着真用户目录的写法，不跑');
  const file = path.join(top, 'update.ps1');
  await writeFile(file, ps1File(script));
  const run = (name, dir) => { const p = spawnSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', file, name, dir], { encoding: 'utf8', windowsHide: true, env: { ...process.env, USERPROFILE: home, HOME: home } }); assert.equal(p.status, 0, p.stdout + p.stderr); return p.stdout; };

  assert.match(run('travelcat', 'CatBox\\templates\\none'), /NOT INSTALLED/);
  snapshotBundle(src, path.join(base, 'catbox.bundle'));
  const out = run('catbox', 'CatBox');
  assert.match(out, /UPDATED /, out);
  assert.match(out, /APP CHANGED/, '没打过包：外壳要重打');
  assert.doesNotMatch(out, /FAILED/, out);
  assert.equal(await readFile(path.join(dest, 'a.txt'), 'utf8'), 'two\n');
  assert.equal(await readFile(path.join(dest, 'new.txt'), 'utf8'), 'theirs\n');
  const kept = path.join(base, 'local-changes'), saved = await readdir(kept, { recursive: true });
  assert.match(await readFile(path.join(kept, saved.find(f => f.endsWith('.patch'))), 'utf8'), /^\+mine$/m);
  assert.equal(await readFile(path.join(kept, saved.find(f => f.endsWith('new.txt'))), 'utf8'), 'mine, untracked\n');
  assert.equal(existsSync(path.join(base, 'catbox.bundle')), false);
});
