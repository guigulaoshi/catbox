// 临时进程：对话在后台起的都登记在对话名下，对话闲了、没了、目录没了就收；没登记又被甩到后台的按「没人认领」处理；
// Agent 看的技能说明里不许出现 nohup / & 甩后台的写法。
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRuns, etimeMs, findOrphans } from '../core/runs.mjs';
import { alive, killTree, shellArgv } from '../lib/os.mjs';
import { until } from './_until.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

test('没人认领：Windows 路径（C:\\…、大小写不一、带引号）照样认出工作树没了的和甩到后台的', () => {
  const root = 'C:\\Users\\u\\CatBox', gone = new Set(['C:\\Users\\u\\CatBox\\.worktrees\\old\\platform\\server.mjs']);
  const rows = [
    { pid: 10, ppid: 1, pgid: 10, mb: 50, etime: '10:00', cmd: '"C:\\nodejs\\node.exe" C:\\Users\\u\\CatBox\\.worktrees\\old\\platform\\server.mjs' },
    { pid: 20, ppid: 1, pgid: 20, mb: 5, etime: '10:00', cmd: 'node c:\\users\\u\\catbox\\chats\\x\\dev.mjs' },
    { pid: 30, ppid: 1, pgid: 30, mb: 80, etime: '10:00', cmd: 'node C:\\Users\\u\\Other\\platform\\server.mjs' }, // 不在 CatBox 里
    { pid: 50, ppid: 4242, pgid: 50, mb: 5, etime: '10:00', cmd: 'node C:\\Users\\u\\CatBox\\chats\\y\\watch.mjs' }, // Windows：父进程号不变成 1，父进程已经没了也是孤儿
    { pid: 60, ppid: 10, pgid: 60, mb: 5, etime: '10:00', cmd: 'node C:\\Users\\u\\CatBox\\chats\\y\\kid.mjs' }, // 父进程还在：不单列
  ];
  // Mac 上 node 也常用绝对路径起：看后面的脚本，不看 node 本身
  assert.deepEqual(findOrphans({ rows: [{ pid: 40, ppid: 1, pgid: 40, mb: 5, etime: '10:00', cmd: '/opt/homebrew/bin/node /cb/.worktrees/old/x.mjs' }], claimed: new Set(), cwd: new Map(), roots: ['/cb'], soft: ['/cb/.worktrees'], exists: () => false, uid: -1 }).map(o => [o.pid, o.kind]), [[40, 'gone']]);
  const exists = p => ![...gone].some(g => p.startsWith(g.replace(/platform\\server\.mjs$/, '')));
  const out = findOrphans({ rows, claimed: new Set(), cwd: new Map(), roots: [root], soft: [`${root}\\.worktrees`], exists, uid: -1, servers: false });
  assert.deepEqual(out.map(o => [o.pid, o.kind]), [[10, 'gone'], [20, 'stray'], [50, 'stray']]);
});

test('没人认领：工作树没了的直接收、无头模拟器单列、平台的服务和共用工具不算', () => {
  const root = '/cb', gone = new Set(['/cb/.worktrees/old', '/cb/.worktrees/old/bases/x/server.mjs']);
  const rows = [
    { pid: 10, ppid: 1, pgid: 10, uid: 5, mb: 50, etime: '1-00:00:00', cmd: 'node /cb/.worktrees/old/bases/x/server.mjs' },
    { pid: 11, ppid: 10, pgid: 10, uid: 5, mb: 20, etime: '1-00:00:00', cmd: 'node child.js' },
    { pid: 21, ppid: 900, pgid: 21, uid: 5, mb: 1, etime: '10:00', cmd: '/bin/zsh -c node run.mjs -- emulator -avd t -no-window && adb devices' },   // 命令里提到模拟器的 shell 不是模拟器
    { pid: 20, ppid: 1, pgid: 20, uid: 5, mb: 4000, etime: '2-00:00:00', cmd: '/sdk/emulator/qemu/qemu-system-aarch64-headless -avd t -no-window' },
    { pid: 30, ppid: 1, pgid: 30, uid: 5, mb: 3, etime: '10:00', cmd: 'python3 -m http.server 8000' },
    { pid: 40, ppid: 1, pgid: 40, uid: 5, mb: 100, etime: '10:00', cmd: 'node /cb/bases/m/server.mjs' }, // 平台起的服务（登记过）
    { pid: 41, ppid: 1, pgid: 40, uid: 5, mb: 10, etime: '10:00', cmd: 'node /cb/bases/m/term.mjs' }, // 同一进程组
    { pid: 50, ppid: 1, pgid: 50, uid: 5, mb: 4, etime: '9-00:00:00', cmd: 'adb -L tcp:5037 fork-server server --reply-fd 4' },
    { pid: 60, ppid: 1, pgid: 60, uid: 5, mb: 9, etime: '10:00', cmd: '/Applications/Other.app/x' }, // 不在我们的目录里
    { pid: 70, ppid: 99, pgid: 70, uid: 5, mb: 9, etime: '10:00', cmd: 'node /cb/x.mjs' }, // 父进程还在，不算孤儿
    { pid: 99, ppid: 1, pgid: 99, uid: 5, mb: 9, etime: '10:00', cmd: '/Applications/Term.app/t' }, // 上面那个的父进程（不在我们的目录里）
    { pid: 80, ppid: 1, pgid: 80, uid: 6, mb: 9, etime: '10:00', cmd: 'node /cb/y.mjs' }, // 别的用户
    { pid: 90, ppid: 1, pgid: 90, uid: 5, mb: 9, etime: '10:00', cmd: 'node server.mjs' }, // 在项目里、目录没了，但不是工作树/临时目录：只列
    { pid: 95, ppid: 1, pgid: 95, uid: 5, mb: 12, etime: '1-00:00:00', cmd: '/System/Library/PrivateFrameworks/PrivateCloudCompute.framework/privatecloudcomputed.app/Contents/MacOS/privatecloudcomputed' }, // 系统自带的，工作目录碰巧在临时目录：不算
    { pid: 96, ppid: 1, pgid: 96, uid: 5, mb: 2, etime: '10:00', cmd: '/bin/zsh -c node dev.mjs' }, // 甩到后台的 shell：照算
    { pid: 97, ppid: 1, pgid: 97, uid: 5, mb: 80, etime: '10:00', cmd: 'node /cb/other/platform/chat-server.mjs' }, // 别的一套 CatBox 的对话服务：不算
    { pid: 98, ppid: 1, pgid: 98, uid: 5, mb: 8, etime: '10:00', cmd: 'node /cb/proj/server.mjs' }, // 自己项目里也叫 server.mjs 的：照算
  ];
  const cwd = new Map([[10, '/cb/.worktrees/old'], [30, '/tmp/check/site'], [60, '/'], [90, '/cb/projects/moved'], [95, '/private/tmp'], [96, '/tmp/dev']]);
  const exists = p => !gone.has(p) && p !== '/cb/projects/moved' && (!p.endsWith('/core/runs.mjs') || p === '/cb/other/platform/core/runs.mjs');
  const out = findOrphans({ rows, claimed: new Set([40]), cwd, roots: [root, '/tmp', '/private/tmp'], soft: ['/cb/.worktrees', '/tmp'], exists, uid: 5, servers: false });
  // 退出收工（down.mjs）不传 servers：别的那套的服务也收
  assert.ok(findOrphans({ rows, claimed: new Set([40]), cwd, roots: [root, '/tmp', '/private/tmp'], soft: ['/cb/.worktrees', '/tmp'], exists, uid: 5 }).some(o => o.pid === 97));
  assert.deepEqual(out.map(o => [o.pid, o.kind]), [[10, 'gone'], [20, 'emulator'], [30, 'stray'], [90, 'stray'], [96, 'stray'], [98, 'stray']]);
  assert.deepEqual(out[0].family, [11]);
  assert.equal(out[0].mb, 70);
  assert.equal(etimeMs('1-02:03:04'), ((24 + 2) * 3600 + 3 * 60 + 4) * 1000);
  assert.equal(etimeMs('05:06'), 306000);
});

test('临时进程：登记在对话名下，对话在忙不收，闲够了、对话没了、目录没了才收', async () => {
  const home = mkdtempSync(path.join(tmpdir(), 'catbox-runs-'));
  const work = mkdtempSync(path.join(tmpdir(), 'catbox-runs-work-'));
  let clock = 1_000_000, busy = new Set(['life']), nodes = [{ id: 'catbox', name: '猫窝', services: [] }, { id: 'life', name: '生活', services: [] }, { id: 'life.kid', name: '小孩', services: [] }];
  // Windows 上进程还用着的目录删不掉（「目录没了」在那边不会发生），那一步按「看不见这个目录」模拟
  const hidden = new Set();
  const runs = createRuns({ home, tree: { nodes: async () => nodes }, rootDir: home, busy: async () => busy, shell: shellArgv({ login: false }), now: () => clock, rows: async () => [], cwds: async () => new Map(), listeners: async () => new Map(), exists: p => !hidden.has(p) && existsSync(p) });
  const started = [];
  try {
    const a = await runs.start({ from: 'life', name: '小站', command: 'exec sleep 60', cwd: work, idle: 15 }); started.push(a.pid);
    const b = await runs.start({ from: 'life.kid', name: '外壳', command: 'exec sleep 60', idle: 0 }); started.push(b.pid);
    const c = await runs.start({ from: 'life', name: '模拟器', command: 'exec sleep 60', cwd: work, idle: 3 }); started.push(c.pid);
    assert.ok(alive(a.pid) && alive(b.pid) && alive(c.pid));
    assert.deepEqual((await runs.list('life')).map(r => [r.name, r.fromName]), [['小站', '生活'], ['外壳', '小孩'], ['模拟器', '生活']]);
    assert.deepEqual((await runs.list('life.kid')).map(r => r.name), ['外壳']);
    await assert.rejects(runs.start({ from: 'life', command: '' }), /缺命令/);

    // 对话在忙：再久也不收
    clock += 60 * 60e3; await runs.sweep();
    assert.equal((await runs.list()).length, 3);
    // 对话闲下来：从这时起算，3 分钟的先收，15 分钟的后收；idle 0 的不按闲收
    busy = new Set();
    await runs.sweep();
    clock += 4 * 60e3; await runs.sweep();
    assert.deepEqual((await runs.list()).map(r => r.name), ['小站', '外壳']);
    await until(() => !alive(c.pid), '进程收掉');
    clock += 12 * 60e3; await runs.sweep();
    assert.deepEqual((await runs.list()).map(r => r.name), ['外壳']);
    // 对话没了：不管 idle 都收
    nodes = nodes.filter(n => n.id !== 'life.kid');
    await runs.sweep();
    assert.deepEqual(await runs.list(), []);
    await until(() => !alive(b.pid), '进程收掉');

    // 目录没了：马上收；手动按名字收
    busy = new Set(['life']);
    const d = await runs.start({ from: 'life', name: '验收', command: 'exec sleep 60', cwd: work }); started.push(d.pid);
    if (process.platform === 'win32') hidden.add(work); else rmSync(work, { recursive: true, force: true });
    await runs.sweep();
    assert.deepEqual(await runs.list(), []);
    const e = await runs.start({ from: 'life', name: '再来', command: 'exec sleep 60' }); started.push(e.pid);
    const f = await runs.adopt({ from: 'life', name: '认领的', pid: e.pid });
    assert.equal(f.pid, e.pid, '同一个进程不重复登记');
    assert.deepEqual(await runs.stop({ from: 'life', name: '再来' }), [e.id]);
    assert.deepEqual(await runs.list(), []);
  } finally {
    // 整棵收（Windows 上 Git Bash 起的子进程不跟着外层 shell 走，留着会占住工作目录）
    for (const p of started) killTree(p, 'SIGKILL');
    rmSync(home, { recursive: true, force: true }); rmSync(work, { recursive: true, force: true });
  }
});

test('临时进程：进程号被系统复用给了别的程序就不收它，只划掉登记；起、停、清扫同时来不互相覆盖', async () => {
  const home = mkdtempSync(path.join(tmpdir(), 'catbox-runs-'));
  const killed = [];
  try {
    // 登记是一小时前，这个号上的进程（本测试进程）是后来才起的：是别的程序
    writeFileSync(path.join(home, 'runs.json'), JSON.stringify({ rold: { id: 'rold', from: '', name: '旧的', command: 'x', cwd: home, port: 0, pid: process.pid, idle: 0, at: 1, reg: Date.now() - 3600e3 } }));
    const runs = createRuns({ home, tree: { nodes: async () => [] }, rootDir: home, shell: shellArgv({ login: false }), rows: async () => [{ pid: process.pid, ppid: 1, pgid: process.pid, cmd: 'node' }], cwds: async () => new Map(), listeners: async () => new Map(), kill: async p => { killed.push(...p); }, born: pid => (pid === process.pid ? Date.now() - 5e3 : 0) });
    assert.equal((await runs.list())[0].up, false, '不算它在跑');
    assert.deepEqual(await runs.stop({ id: 'rold' }), ['rold']);
    assert.deepEqual(killed, [], '没去收那个号');
    // 同时起两个、再清扫：登记一个不丢
    const [a, b] = await Promise.all([runs.start({ name: '甲', command: 'exec sleep 30', idle: 0 }), runs.start({ name: '乙', command: 'exec sleep 30', idle: 0 }), runs.sweep()]);
    try { assert.deepEqual((await runs.list()).map(r => r.name).sort(), ['乙', '甲']); }
    finally { for (const p of [a.pid, b.pid]) killTree(p, 'SIGKILL'); }
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('写给 Agent 的技能说明和平台脚本里没有 nohup / & 甩后台（一律用 catbox-run）', () => {
  const root = path.resolve(here, '..', '..'), bad = [];
  const files = [];
  const walk = (dir, pick) => { if (!existsSync(dir)) return; for (const n of readdirSync(dir)) { if (n === 'node_modules' || n.startsWith('.')) continue; const f = path.join(dir, n); if (statSync(f).isDirectory()) walk(f, pick); else if (pick(f)) files.push(f); } };
  for (const d of ['skills', 'templates']) walk(path.join(root, d), f => path.basename(f) === 'SKILL.md' || (d === 'skills' && /\/scripts\/[^/]+\.(sh|mjs|py)$/.test(f)));
  walk(path.join(here, '..', 'scripts'), f => /\.sh$/.test(f));
  for (const f of files) readFileSync(f, 'utf8').split('\n').forEach((line, i) => { if (/\bnohup\b|\bdisown\b|&\)\s*(;|$)|&!\s*$/.test(line) && !/不(要|许)?用|Never|never/.test(line)) bad.push(`${path.relative(root, f)}:${i + 1}`); });
  assert.deepEqual(bad, [], `改用 platform/bin/catbox-run.mjs：\n${bad.join('\n')}`);
});

test('退出猫窝就收工、打开先收再起：外壳调 start.mjs down / boot（Mac 命令行的 start.sh restart 等于 boot），down.mjs 收对话、主服务、项目服务、临时进程、试用版和残留', async () => {
  const { readFile } = await import('node:fs/promises');
  const at = p => new URL(`../${p}`, import.meta.url);
  const main = await readFile(at('app/main.mjs'), 'utf8'), start = await readFile(at('bin/start.mjs'), 'utf8'), sh = await readFile(at('scripts/start.sh'), 'utf8'), down = await readFile(at('bin/down.mjs'), 'utf8');
  assert.match(main, /before-quit[\s\S]*?mayQuit\(\{[^}]*quitAsk[\s\S]*?stopServices\(\)/, '退出时先问在忙的事，再收工');
  assert.match(main, /'boot'/, '打开时先收再起');
  assert.match(main, /services\('down'\)/, '退出时收工');
  assert.match(start, /cmd === 'down' \|\| cmd === 'boot'/, 'down 和 boot 都先全部收掉');
  assert.match(sh, /restart \]\] && \{ shift; set -- boot/, 'start.sh 只是转给 start.mjs，restart 等于 boot');
  for (const k of ['serviceTargets', 'runs.json', 'findOrphans', '4510']) assert.ok(down.includes(k), `down.mjs 要收 ${k}`);
});

test('catbox-run 找的是起它的那一套：试用版、另起的一套里的对话（带 CATBOX_PORT）不把进程记到正式版上', async () => {
  const { createServer } = await import('node:http');
  const { execFile } = await import('node:child_process');
  const hits = [];
  const srv = createServer((req, res) => { hits.push(req.url); res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ runs: [] })); });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  try {
    const env = { ...process.env, CATBOX_PORT: String(srv.address().port), CATBOX_EDIT_ID: 'x' };
    delete env.CATBOX_API;
    await new Promise(r => execFile(process.execPath, [path.join(here, '..', 'bin', 'catbox-run.mjs'), '--list'], { env, timeout: 10000 }, () => r()));
    assert.ok(hits.some(u => u.startsWith('/api/runs')), `问的是 CATBOX_PORT 那一套（实际：${hits.join(' ') || '没问到'}）`);
  } finally { srv.close(); }
});

test('catbox-run 当场说清：起来就退出的报错带日志、退出码不是 0；停不存在的退出码不是 0；对话不存在不起', async () => {
  const { mkdir, mkdtemp, rm, writeFile } = await import('node:fs/promises');
  const { execFile } = await import('node:child_process');
  const { createCatbox } = await import('../server.mjs');
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-runcli-'));
  const home = path.join(top, 'home'), life = path.join(top, 'life');
  await mkdir(path.join(life, '.catbox'), { recursive: true });
  await writeFile(path.join(life, '.catbox', 'chat.json'), JSON.stringify({ id: 'life', name: '生活' }));
  await mkdir(home, { recursive: true });
  await writeFile(path.join(home, 'roots.json'), JSON.stringify([{ id: 'life', dir: life }]));
  const box = createCatbox({ home, selfDir: path.join(here, '..'), catboxDir: path.join(top, 'nest'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const run = (args, from = 'life') => new Promise(r => execFile(process.execPath, [path.join(here, '..', 'bin', 'catbox-run.mjs'), ...args], { cwd: top, env: { ...process.env, CATBOX_API: '', CATBOX_PORT: String(box.server.address().port), CATBOX_EDIT_ID: from }, timeout: 20000 }, (e, out, err) => r({ code: e ? e.code : 0, out, err })));
  try {
    const bad = await run(['--name', '坏命令', '--', 'echo 缺了个依赖 >&2; exit 3']);
    assert.notEqual(bad.code, 0, '起来就退出的退出码不是 0');
    assert.match(bad.err, /起来就退出了/); assert.match(bad.err, /缺了个依赖/, '带上日志最后几行');
    const t0 = Date.now();
    const badPort = await run(['--name', '坏服务', '--port', '1', '--', 'exit 4']);
    assert.notEqual(badPort.code, 0); assert.match(badPort.err, /起来就退出了/);
    assert.ok(Date.now() - t0 < 15000, '等端口的不干等 60 秒');
    const gone = await run(['--stop', '没有这个']);
    assert.notEqual(gone.code, 0, '停不存在的退出码不是 0');
    const nobody = await run(['--', 'sleep 30'], '没有的对话');
    assert.notEqual(nobody.code, 0); assert.match(nobody.err, /没有这段对话/);
    const ok = await run(['--name', '好的', '--', 'sleep 30']);
    assert.equal(ok.code, 0, ok.err); assert.match(ok.out, /起了/);
    assert.equal((await run(['--stop', '好的'])).code, 0);
  } finally {
    await new Promise(r => box.server.close(r)); await box.stop?.();
    await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

test('没人认领：命令里指着的临时目录没了、起它的 Agent 没了（包在外面那层 shell 成了孤儿，连同一进程组）直接收；Agent 还在的、目录还在的不收', () => {
  const T = '/private/var/folders/aa/bb/T';
  const have = new Set([`${T}/live-dir`, '/cb/platform/x.mjs', '/cb/chats/a']);
  const exists = p => have.has(p) || [...have].some(h => h.startsWith(`${p}/`));
  const wrap = 'source /Users/u/.claude/shell-snapshots/snapshot-zsh-1-ab.sh 2>/dev/null || true && eval';
  const rows = [
    { pid: 10, ppid: 1, pgid: 10, mb: 5, etime: '4:00:00', cmd: `/usr/bin/node /cb/platform/x.mjs --serve ${T}/gone-dir/tabs --port 5` },
    { pid: 11, ppid: 1, pgid: 11, mb: 5, etime: '4:00:00', cmd: `/usr/bin/node /cb/platform/x.mjs --serve ${T}/live-dir/tabs` },
    { pid: 20, ppid: 1, pgid: 19, mb: 1, etime: '20:00', cmd: `/bin/zsh -c ${wrap} 'until false; do sleep 10; done'` },
    { pid: 21, ppid: 1, pgid: 19, mb: 1, etime: '20:00', cmd: 'tail -n +1 -F /cb/runtime/logs/a.log' },
    { pid: 30, ppid: 29, pgid: 30, mb: 1, etime: '1:00', cmd: `/bin/zsh -c ${wrap} 'npm test'` },
    { pid: 29, ppid: 1, pgid: 29, mb: 1, etime: '1:00', cmd: 'claude -p --verbose' },
  ];
  const cwd = new Map([[10, '/cb/platform'], [11, '/cb/platform'], [20, '/cb/chats/a'], [21, '/cb/chats/a'], [30, '/cb/chats/a'], [29, '/cb/chats/a']]);
  const out = findOrphans({ rows, claimed: new Set(), cwd, roots: ['/cb', T], soft: ['/cb/.worktrees', '/private/var/folders', T], exists, uid: -1 });
  const kind = Object.fromEntries(out.map(o => [o.pid, o.kind]));
  assert.equal(kind[10], 'gone', '服务的临时目录没了');
  assert.equal(kind[11], 'stray', '临时目录还在的不自动收');
  assert.equal(kind[20], 'gone', 'Agent 没了，它包的那层 shell');
  assert.equal(kind[21], 'gone', '同一进程组里它起的 tail');
  assert.equal(kind[30], undefined, 'Agent 还活着，它的后台命令不算孤儿');
});

test('临时进程：系统自带的程序不认领（认了会跟着对话一起被收掉）', async () => {
  const home = mkdtempSync(path.join(tmpdir(), 'catbox-runs-'));
  try {
    const runs = createRuns({ home, tree: { nodes: async () => [] }, rootDir: home, rows: async () => [{ pid: process.pid, ppid: 1, pgid: process.pid, cmd: '/System/Library/CoreServices/示例.app/Contents/MacOS/示例' }], cwds: async () => new Map() });
    await assert.rejects(runs.adopt({ pid: process.pid }), /系统自带/);
    assert.deepEqual(await runs.list(), []);
  } finally { rmSync(home, { recursive: true, force: true }); }
});

test('清扫模拟器：没人认领满三分钟就收；另起的实例不收，那可能是别的那套登记过的', async () => {
  const home = mkdtempSync(path.join(tmpdir(), 'catbox-runs-emu-'));
  try {
    for (const sweepEmulators of [true, false]) {
      let clock = 1_000_000;
      const killed = [];
      const runs = createRuns({ home, tree: { nodes: async () => [] }, rootDir: home, now: () => clock, sweepEmulators,
        rows: async () => [{ pid: 77, ppid: 1, pgid: 77, mb: 1, etime: '10:00', cmd: '/Users/some one/sdk/emulator/emulator -avd t -no-window' }],
        cwds: async () => new Map(), listeners: async () => new Map(), kill: async pids => { killed.push(...pids); } });
      await runs.sweep(); clock += 4 * 60e3; await runs.sweep();
      assert.deepEqual(killed, sweepEmulators ? [77] : []);
    }
  } finally { rmSync(home, { recursive: true, force: true }); }
});
