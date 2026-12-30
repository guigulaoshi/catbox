// 同一台电脑装第二套猫窝：模板服务端口整体平移；端口上是别套的服务不连
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createSvcOwner, shiftTemplate, svcMap } from '../core/svc-ports.mjs';
import { createProcs } from '../core/procs.mjs';
import { createSvcProxy, ticketed } from '../lib/svc-proxy.mjs';
import { agentEnv } from '../lib/agent/proc.mjs';
import { svcOffset, svcPort, tagResponse } from '../lib/portable.mjs';

const listen = s => new Promise(r => s.listen(0, '127.0.0.1', () => r(s.address().port)));
const shut = s => new Promise(r => { s.closeAllConnections(); s.close(r); });
const template = name => JSON.parse(readFileSync(new URL(`../../templates/${name}/template.json`, import.meta.url), 'utf8'));

test('偏移：默认 0，跟着 CATBOX_PORT，CATBOX_SVC_OFFSET 盖过；超范围、写错了报清楚', () => {
  assert.equal(svcOffset({}), 0);
  assert.equal(svcOffset({ CATBOX_PORT: '4500' }), 0);
  assert.equal(svcPort(4319, { CATBOX_PORT: '4600' }), 4419);
  assert.equal(svcPort(4319, { CATBOX_PORT: '4400' }), 4219);
  assert.equal(svcPort(4319, { CATBOX_PORT: '4600', CATBOX_SVC_OFFSET: '7' }), 4326);
  assert.equal(svcPort(4319, { CATBOX_PORT: '4600', CATBOX_SVC_OFFSET: '0' }), 4319);
  assert.throws(() => svcPort(64979, { CATBOX_PORT: '5500' }), /超出范围.*CATBOX_SVC_OFFSET/);
  assert.throws(() => svcOffset({ CATBOX_SVC_OFFSET: 'x' }), /整数/);
  assert.equal(svcMap(64979, { CATBOX_PORT: '5500' }).why, 'range');
  assert.equal(svcMap(4319, { CATBOX_SVC_OFFSET: '181' }).why, 'clash');
  assert.equal(svcMap(4319, { CATBOX_SVC_OFFSET: 'x' }).why, 'offset');
});

test('模板清单：默认那套一字不变；换了端口页面地址、busy、服务端口和 --port 一起平移', { skip: !existsSync(new URL('../../templates/media/template.json', import.meta.url)) && '独立导出的 platform 仓库不含 templates/' }, () => {
  for (const name of ['media', 'live', 'vibecut', 'life', 'kidstudy', 'wechat']) assert.deepEqual(shiftTemplate(template(name), {}).config, template(name), name);
  const env = { CATBOX_PORT: '4600' };
  const life = shiftTemplate(template('life'), env).config;
  assert.equal(life.tabs[0].url, 'http://127.0.0.1:4440/?dir={dir}');
  assert.equal(life.services[0].port, 4440);
  assert.match(life.services[0].command, /--port 4440 /);
  const media = shiftTemplate(template('media'), env).config;
  assert.deepEqual(media.services.map(s => s.port), [4419, 4459, 65079]);
  assert.equal(media.busy, 'http://127.0.0.1:4419/api/live');
  assert.match(shiftTemplate(template('vibecut'), env).config.tabs[0].url, /^http:\/\/127\.0\.0\.1:4419\/vibecut\//);
});

test('平移后超范围：用那个端口的页换成说明页，服务不起', () => {
  const { config, bad } = shiftTemplate({ tabs: [{ name: 'a', url: 'http://127.0.0.1:64979/x' }, { name: 'b', url: 'http://127.0.0.1:4319/y' }], busy: 'http://127.0.0.1:64979/busy', services: [{ name: 's', port: 64979, command: 'run --port 64979' }] }, { CATBOX_PORT: '5500' });
  assert.equal(config.tabs[0].url, '/raw/catbox/tabs/wait/index.html?why=range&port=65979');
  assert.equal(config.tabs[1].url, 'http://127.0.0.1:5319/y');
  assert.equal(config.busy, '');
  assert.deepEqual(config.services[0], { name: 's', port: 0, command: '' });
  assert.deepEqual(bad, [{ port: 65979, why: 'range' }]);
});

test('认是哪一套的：看回应里的标识；没标识的看进程目录是不是另一套的对话', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'catbox-owner-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const mine = path.join(root, 'mine'), theirs = path.join(root, 'theirs'), other = path.join(root, 'other');
  for (const d of [mine, theirs]) { await mkdir(path.join(d, '.catbox'), { recursive: true }); await writeFile(path.join(d, '.catbox', 'chat.json'), '{}'); }
  await mkdir(other);
  const tagged = http.createServer((_q, res) => { tagResponse(res, { CATBOX_SET: 'aaa' }); res.end(); });
  const bare = http.createServer((_q, res) => res.end());
  const a = await listen(tagged), b = await listen(bare);
  t.after(() => Promise.all([shut(tagged), shut(bare)]));
  const make = (tag, where, extra = {}) => createSvcOwner({ tag, dirs: async () => [mine], pidsOf: async () => [99999], cwds: async () => new Map([[99999, where]]), ttl: 0, ...extra });
  assert.equal(await make('aaa', theirs).foreign(a), false);
  assert.equal(await make('bbb', mine).foreign(a), true);
  assert.equal(await make('bbb', theirs).foreign(b), true);
  assert.equal(await make('bbb', mine).foreign(b), false);
  assert.equal(await make('bbb', other).foreign(b), false, '别的程序不算别套');
  assert.equal(await make('bbb', theirs, { booked: async () => [99999], rows: async () => [] }).foreign(b), false, '自己起的进程');
  assert.equal(await make('bbb', theirs, { pidsOf: async () => [] }).foreign(b), false, '查不到进程不算别套');
});

test('叫醒和反代：端口上是别套的服务就不连', async t => {
  const home = await mkdtemp(path.join(tmpdir(), 'catbox-owner-'));
  let theirs;
  // 先等子进程退了再删它的工作目录（Windows 上占着删不掉）
  t.after(async () => {
    if (theirs && theirs.exitCode === null && theirs.signalCode === null) { const gone = new Promise(r => theirs.once('exit', r)); theirs.kill(); await gone; }
    await rm(home, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  });
  let hits = 0;
  const svc = http.createServer((_q, res) => { hits++; res.end('旧那套的数据'); });
  const port = await listen(svc);
  const node = { id: 'a', name: 'A', parent: '', tabs: [], services: [{ name: 's', command: 'exit 1', port, cwd: home }] };
  const tree = { nodes: async () => [node], find: async () => node, trail: async () => [node] };
  const procs = createProcs({ home, tree, foreign: async () => true });
  assert.deepEqual(await procs.wake({ port }), { managed: true, up: false, foreign: true });
  const listed = await procs.list('a');
  assert.equal(listed[0].up, false);
  assert.equal(listed[0].foreign, true);
  // 停和重启也不动别套的（这个端口上听着的是本测试进程）
  const { spawn } = await import('node:child_process');
  theirs = spawn(process.execPath, ['-e', "require('http').createServer((q,r)=>r.end()).listen(0,'127.0.0.1',function(){console.log(this.address().port)})"], { cwd: home, stdio: ['ignore', 'pipe', 'ignore'] });
  node.services.push({ name: 't', command: 'exit 0', port: await new Promise(r => theirs.stdout.once('data', d => r(Number(d)))), cwd: home });
  await assert.rejects(procs.stop('a', 't'), /另一套猫窝/);
  assert.equal(theirs.exitCode ?? theirs.signalCode, null);
  const proxy = createSvcProxy({ allowedPorts: async () => new Set([port]), foreign: async () => true });
  const front = http.createServer((req, res) => proxy(req, res, new URL(req.url, 'http://x')));
  const at = await listen(front);
  t.after(() => Promise.all([shut(svc), shut(front)]));
  const api = await fetch(`http://127.0.0.1:${at}/svc/${port}/api`);
  assert.equal(api.status, 409);
  const page = await fetch(`http://127.0.0.1:${at}/svc/${port}/`, { headers: { Accept: 'text/html' }, redirect: 'manual' });
  assert.equal(page.headers.get('location'), `/raw/catbox/tabs/wait/index.html?why=foreign&port=${port}`);
  assert.equal(hits, 0);
});

test('对话里的 Agent 拿到这一套的偏移，别套继承来的不带', () => {
  assert.equal(agentEnv({ CATBOX_PORT: '4600', PATH: '' }).CATBOX_SVC_OFFSET, '100');
  assert.equal(agentEnv({ CATBOX_PORT: '4500', CATBOX_SET: 'aaa', PATH: '' }).CATBOX_SVC_OFFSET, undefined);
  assert.equal(agentEnv({ CATBOX_SET: 'aaa', PATH: '' }).CATBOX_SET, undefined);
});

test('剪辑动画的带口令地址：没配对也能读，只放行这一种写法；转过去带上浏览器看到的地址', async t => {
  const seen = [], up = http.createServer((q, r) => { seen.push([q.url, q.headers['x-catbox-base'], q.headers.cookie]); r.writeHead(200, { 'content-type': 'text/javascript' }); r.end('ok'); }), port = await listen(up);
  const key = 'a'.repeat(64), ok = u => ticketed({ method: 'GET' }, new URL(u, 'http://x'));
  assert.deepEqual([`/svc/1/vibecut/graphic/${key}/`, `/svc/1/vibecut/graphic/${key}/lib/a.mjs`].map(ok), [true, true]);
  for (const u of [`/svc/1/vibecut/graphic?doc=x`, `/svc/1/vibecut/graphic/${key.slice(1)}/a`, `/svc/1/vibecut/graphic/${key}/%2e%2e/%2e%2e/doc`, `/svc/1/vibecut/graphic/${key}/..%2f..%2fdoc`, `/svc/1/vibecut/doc?path=/svc/1/vibecut/graphic/${key}/`, `/x/svc/1/vibecut/graphic/${key}/a`]) assert.equal(ok(u), false, u);
  assert.equal(ticketed({ method: 'POST' }, new URL(`/svc/1/vibecut/graphic/${key}/a`, 'http://x')), false);
  const proxy = createSvcProxy({ allowedPorts: async () => new Set([port]) }), front = http.createServer((q, r) => proxy(q, r, new URL(q.url, 'http://x'))), at = await listen(front);
  t.after(async () => { await shut(front); await shut(up); });
  await fetch(`http://127.0.0.1:${at}/svc/${port}/vibecut/graphic/${key}/a.mjs`, { headers: { cookie: 'catbox_dev=secret', 'x-catbox-base': 'http://evil' } });
  assert.deepEqual(seen, [[`/vibecut/graphic/${key}/a.mjs`, `http://127.0.0.1:${at}/svc/${port}`, undefined]]);
});
