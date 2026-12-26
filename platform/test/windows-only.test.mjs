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
import { rootPlaced } from '../core/chat-agents.mjs';
import { createSkills } from '../core/skills.mjs';
import { findCommand, psArgs, shellArgv, spawnAway, withPath } from '../lib/os.mjs';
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
});

test('Windows Path 键在 withPath 置顶目录后不被 PATH 覆盖丢掉', only, () => {
  const env = withPath({ Path: 'C:\\Windows\\System32' }, { first: ['C:\\Tools\\rclone'] });
  const keys = Object.keys(env).filter(k => k.toUpperCase() === 'PATH');
  assert.deepEqual(keys, ['Path']);
  const parts = env.Path.split(path.delimiter);
  assert.equal(parts[0], 'C:\\Tools\\rclone');
  assert.ok(parts.includes('C:\\Windows\\System32'));
});
