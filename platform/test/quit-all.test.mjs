// 退出 CatBox 整套都关：收工认得出脱离平台的服务、按端口收、退出前问在忙的事、模板启动脚本不许自己脱离。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createTree } from '../core/tree.mjs';
import { createProcs } from '../core/procs.mjs';
import { ownDirs, pruneBook, runsFrom, serviceTargets } from '../core/down-plan.mjs';
import { quitLines } from '../app/quit.mjs';
import { shellArgv } from '../lib/os.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const repo = path.dirname(plat);
const freePort = () => new Promise(r => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });

test('从图形 App 拉起（PATH 里没有 /usr/sbin）也查得到进程的工作目录：收工靠它认出 CatBox 的残留', { skip: process.platform === 'win32' && 'Windows 不走 lsof' }, async () => {
  const code = `import('${path.join(plat, 'lib/os.mjs')}').then(async m => console.log(JSON.stringify([...(await m.cwdMap([process.pid])).values()])))`;
  const out = await new Promise((resolve, reject) => execFile(process.execPath, ['-e', code], { cwd: tmpdir(), env: { HOME: process.env.HOME, PATH: '/usr/bin:/bin' } }, (e, so) => (e ? reject(e) : resolve(so))));
  const got = JSON.parse(out);
  assert.equal(got.length, 1, '查到了自己的工作目录');
});

test('收工收按需服务：procs.json 的进程号，加登记和模板声明的端口上在听的（平台自己的端口不碰）', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-down-'));
  try {
    const home = path.join(top, 'home'), tpls = path.join(top, 'templates');
    await mkdir(home, { recursive: true });
    await mkdir(path.join(tpls, 'media'), { recursive: true });
    const now = 10_000_000;
    // 111、222 是登记前起的；555 这个号登记以后才起（被系统复用给了别的程序）；666 早没了；777 是没有登记时间的旧登记
    await writeFile(path.join(home, 'procs.json'), JSON.stringify({ 'media/自媒体服务': { pid: 111, port: 4319, at: now - 600e3 }, 'life/生活': { pid: 222, at: now - 60e3 }, 'x/复用': { pid: 555, at: now - 3600e3 }, 'x/没了': { pid: 666, at: now - 60e3 }, 'x/旧': { pid: 777 } }));
    const rows = [{ pid: 111, etime: '10:05' }, { pid: 222, etime: '01:01' }, { pid: 555, etime: '05:00' }, { pid: 777, etime: '01:00' }];
    await writeFile(path.join(tpls, 'media', 'template.json'), JSON.stringify({ services: [{ name: '自媒体服务', port: 4319 }, { name: '终端服务', port: 4359 }, { name: '主服务撞号', port: 4500 }] }));
    const listening = { 4319: [333], 4359: [444], 4500: [999] };
    const got = await serviceTargets({ home, templatesDir: tpls, portPids: async p => listening[p] || [], rows, now, skipPorts: [4500, 4501] });
    assert.deepEqual(got.sort(), [111, 222, 333, 444], '对不上的进程号（复用的、没了的、没登记时间的）不收');
    // 同一台电脑另一套起的（444 不是从这一套目录跑的）：端口对得上也不收
    const mineOnly = await serviceTargets({ home, templatesDir: tpls, portPids: async p => listening[p] || [], rows, now, skipPorts: [4500, 4501], owns: async pid => pid !== 444 });
    assert.deepEqual(mineOnly.sort(), [111, 222, 333]);
    // 收完划掉登记里对不上的
    const gone = await pruneBook({ home, file: 'procs.json', rows: rows.filter(r => r.pid === 111), now });
    assert.deepEqual(gone.sort(), ['life/生活', 'x/复用', 'x/旧', 'x/没了']);
    assert.deepEqual(Object.keys(JSON.parse(await readFile(path.join(home, 'procs.json'), 'utf8'))), ['media/自媒体服务']);
  } finally { await rm(top, { recursive: true, force: true }); }
});

test('平台起服务时记下端口；退出前查：在干活的对话、busy 地址说在忙的对话', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-quit-')), home = path.join(top, 'home'), self = path.join(top, 'self'), live = path.join(top, 'live');
  await mkdir(home, { recursive: true }); await mkdir(self, { recursive: true }); await mkdir(live, { recursive: true });
  const busySrv = http.createServer((req, res) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{"live":true}'); });
  await new Promise(r => busySrv.listen(0, '127.0.0.1', r));
  const port = await freePort();
  await writeFile(path.join(live, 'catbox.json'), JSON.stringify({ name: '直播', busy: `http://127.0.0.1:${busySrv.address().port}/api/live`, services: [{ name: '小站', command: `exec node -e "require('http').createServer().listen(${port}, '127.0.0.1')"`, port }] }));
  await writeFile(path.join(home, 'roots.json'), JSON.stringify([{ id: 'live', dir: live }]));
  const tree = createTree({ home, self: { id: 'catbox', dir: self, name: '猫窝' }, trash: path.join(top, 'trash') });
  const procs = createProcs({ home, tree, shell: shellArgv({ login: false }), busy: async () => new Set(['catbox']) });
  try {
    await procs.start('live', '小站');
    const book = JSON.parse(await readFile(path.join(home, 'procs.json'), 'utf8'));
    assert.equal(book['live/小站'].port, port, '端口记进 procs.json');
    const q = await procs.quitCheck();
    assert.deepEqual(q.work.map(x => x.name), ['直播']);
    assert.deepEqual(q.chats.map(x => x.name), ['猫窝']);
    assert.deepEqual(quitLines(q), ['「直播」正在进行中（直播、导出……）', '「猫窝」的 Agent 正在干活']);
    assert.deepEqual(quitLines({ chats: [], work: [] }), [], '没事在进行就不拦');
  } finally {
    await procs.stop('live', '小站').catch(() => {});
    busySrv.close();
    await rm(top, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('模板服务的启动脚本不许自己脱离平台（nohup、&!、disown、setsid）：要前台跑，退出 CatBox 才收得掉', async t => {
  const tpls = path.join(repo, 'templates');
  if (!existsSync(tpls)) { t.skip('独立导出的 platform 仓库不含 templates/'); return; }
  const bad = [];
  for (const name of await readdir(tpls)) {
    const file = path.join(tpls, name, 'template.json');
    if (!existsSync(file)) continue;
    const cfg = JSON.parse(await readFile(file, 'utf8'));
    for (const s of cfg.services || []) {
      const cmd = String(s.command || '');
      if (/\bnohup\b|&!|\bdisown\b|\bsetsid\b/.test(cmd)) bad.push(`${name}/${s.name}：命令里 ${cmd}`);
      for (const m of cmd.matchAll(/\{template\}(\/[^\s"']+\.sh)/g)) {
        const script = path.join(tpls, name, m[1]);
        const text = existsSync(script) ? await readFile(script, 'utf8') : '';
        const code = text.split('\n').filter(l => !/^\s*#/.test(l)).join('\n');
        if (/\bnohup\b|&!|\bdisown\b|\bsetsid\b/.test(code)) bad.push(`${name}/${s.name}：${m[1]} 自己脱离了`);
      }
    }
  }
  assert.deepEqual(bad, []);
});

test('对话的 busy 地址：live/busy 是 true 或问超时算忙，连不上、不是本机地址的不算（退出确认和按需服务一个判法）', async () => {
  const { busyAtUrl } = await import('../core/procs.mjs');
  const reply = j => async () => ({ ok: true, json: async () => j });
  assert.equal(await busyAtUrl('http://127.0.0.1:9/busy', reply({ busy: true })), true);
  assert.equal(await busyAtUrl('http://127.0.0.1:9/busy', reply({ live: true })), true);
  assert.equal(await busyAtUrl('http://127.0.0.1:9/busy', reply({ busy: false })), false);
  assert.equal(await busyAtUrl('http://127.0.0.1:9/busy', async () => { throw Object.assign(new Error('t'), { name: 'TimeoutError' }); }), true);
  assert.equal(await busyAtUrl('http://127.0.0.1:9/busy', async () => { throw new Error('ECONNREFUSED'); }), false);
  assert.equal(await busyAtUrl('http://example.com/busy', reply({ busy: true })), false);
});

test('这一套自己的目录：根目录加模板的真实位置（软链进来的认到它真正在的地方）；进程从哪跑起来的按命令行和工作目录认', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-own-'));
  try {
    const root = path.join(top, 'CatBox'), outside = path.join(top, 'CupCat');
    await mkdir(path.join(root, 'templates'), { recursive: true });
    await mkdir(path.join(outside, 'templates', 'media'), { recursive: true });
    await symlink(path.join(outside, 'templates', 'media'), path.join(root, 'templates', 'media'));
    const dirs = await ownDirs({ root, templatesDir: path.join(root, 'templates') });
    const real = await realpath(path.join(outside, 'templates', 'media'));
    assert.ok(dirs.includes(real), JSON.stringify(dirs));
    assert.equal(runsFrom(dirs, { cmd: `node ${real}/srv.mjs` }), true, '从软链指向的真实位置起的');
    assert.equal(runsFrom(dirs, { cmd: 'node /elsewhere/CupCat/templates/media/srv.mjs' }), false, '另一套装在别处的');
    assert.equal(runsFrom(dirs, { cmd: 'node srv.mjs', cwd: path.join(root, 'templates', 'media') }), true, '工作目录在里面');
    assert.equal(runsFrom(dirs, { cmd: `node ${root}x/srv.mjs` }), false, '名字前缀一样的别的目录不算');
  } finally { await rm(top, { recursive: true, force: true }); }
});

test('进程表没拿到（空表）时不当「都没了」：登记过、还活着的照样认得、照样收，登记不划掉', async () => {
  const home = await mkdtemp(path.join(tmpdir(), 'quit-empty-'));
  try {
    const at = Date.now();
    await writeFile(path.join(home, 'runs.json'), JSON.stringify({ me: { pid: process.pid, at } }));
    const { bookedPids } = await import('../core/down-plan.mjs');
    assert.deepEqual(await bookedPids({ home, file: 'runs.json', rows: [] }), [process.pid]);
    assert.deepEqual(await pruneBook({ home, file: 'runs.json', rows: [] }), []);
    assert.ok(JSON.parse(await readFile(path.join(home, 'runs.json'), 'utf8')).me);
  } finally { await rm(home, { recursive: true, force: true }); }
});

test('进程表拿空了（电脑忙、超时）再拿一次、多等一会儿；收工一轮共用一份，收过进程才重拿', async () => {
  const { processRows } = await import('../lib/os.mjs');
  const waits = [];
  const got = await processRows({ once: async t => { waits.push(t); return waits.length < 2 ? [] : [{ pid: 1 }]; } });
  assert.deepEqual(got, [{ pid: 1 }]);
  assert.equal(waits.length, 2);
  assert.ok(waits[1] > waits[0], '第二次多等一会儿');

  const { createReaper } = await import('../core/down-plan.mjs');
  let reads = 0, up = new Set([31, 32]);
  const reaper = createReaper({ read: async () => { reads++; return [{ pid: 32, ppid: 31 }]; }, alive: p => up.has(p), kill: p => up.delete(p), sleep: async () => {} });
  await reaper.rows(); await reaper.rows();
  assert.equal(await reaper.reap([9999]), 0, '没有要收的');
  await reaper.rows();
  assert.equal(reads, 1, '一轮共用一份');
  assert.equal(await reaper.reap([31]), 2, '连下面的子进程');
  await reaper.rows();
  assert.equal(reads, 2, '收过进程后重拿');
});

test('对话最上层那一段：上级找不到、上下级绕成环都停得下来', async () => {
  const { topOf } = await import('../core/inventory.mjs');
  const nodes = [{ id: 'a' }, { id: 'b', parent: 'a' }, { id: 'c', parent: 'b' }, { id: 'x', parent: 'gone' }, { id: 'p', parent: 'q' }, { id: 'q', parent: 'p' }];
  assert.equal(topOf(nodes, nodes[2]).id, 'a');
  assert.equal(topOf(nodes, nodes[3]).id, 'x');
  assert.ok(['p', 'q'].includes(topOf(nodes, nodes[4]).id));
});

test('POST /api/procs/restart：按端口安全重启托管服务；busy 时默认拒绝，force 才强行重启', async () => {
  const { createProcs } = await import('../core/procs.mjs');
  const { createServer } = await import('node:http');
  const home = await mkdtemp(path.join(tmpdir(), 'procs-restart-'));
  const srv = createServer((_, res) => { res.end('ok'); });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port;
  await new Promise(r => srv.close(r));
  const script = path.join(home, 'svc.mjs');
  await writeFile(script, `import http from 'node:http'; http.createServer((_, r) => r.end(String(process.pid))).listen(${port}, '127.0.0.1');`);
  let isBusy = true;
  // 每次新开连接：重启换了进程，不能接着用连旧进程的那条
  const pidNow = () => fetch(`http://127.0.0.1:${port}/`, { headers: { Connection: 'close' } }).then(r => r.text());
  const node = { id: 'demo', name: '演示', busy: 'http://127.0.0.1:9/busy', services: [{ name: '演示服务', port, command: `${JSON.stringify(process.execPath)} ${JSON.stringify(script)}`, cwd: home }] };
  const procs = createProcs({
    home,
    tree: { nodes: async () => [node], find: async id => (id === 'demo' ? node : null), trail: async () => [node] },
    fetchImpl: async () => ({ ok: true, json: async () => ({ live: isBusy }) }),
  });
  try {
    const w = await procs.wake({ port, wait: 10000 });
    assert.equal(w.up, true);
    const pid1 = await pidNow();
    await assert.rejects(() => procs.restart({ port }), /正在忙.*拒绝重启/);
    const pidStill = await pidNow();
    assert.equal(pidStill, pid1, 'busy 被拒时原进程不被打断');

    isBusy = false;
    const res = await procs.restart({ port });
    assert.equal(res.ok, true);
    assert.equal(res.up, true);
    const pid2 = await pidNow();
    assert.notEqual(pid2, pid1, '重启后换成新进程');

    isBusy = true;
    const forced = await procs.restart({ port, force: true });
    assert.equal(forced.ok, true);
    const pid3 = await pidNow();
    assert.notEqual(pid3, pid2, 'force=true 时照常重启');
  } finally {
    await procs.stop('demo', '演示服务', { hold: false }).catch(() => {});
    await rm(home, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});
