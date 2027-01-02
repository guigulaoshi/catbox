// 工具清单（platform/tools.json + core/tools.mjs）：判断装没装、谁在用、闲置、对话缺哪些必须的、怎么装
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createTools, loadRegistry, normRequires } from '../core/tools.mjs';
import { fakeCommand } from './_fake.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

test('工具清单：每样都有名字、中英文用途、大小、怎么判断装好了、Mac / Windows / Linux 各怎么装', () => {
  const list = loadRegistry();
  assert.ok(list.length >= 4);
  assert.equal(new Set(list.map(t => t.id)).size, list.length, '编号不重复');
  for (const t of list) {
    assert.ok(t.name && t.use && t.en?.use, `${t.id} 缺名字或用途`);
    assert.ok(Number(t.size) > 0, `${t.id} 缺大小`);
    assert.ok(Array.isArray(t.check) && t.check.length, `${t.id} 缺判断方法`);
    for (const os of ['mac', 'win', 'linux']) assert.ok(t.install?.[os] || t.install?.all, `${t.id} 缺 ${os} 的装法`);
  }
});

test('装着的模板写的 requiresTools 都在工具清单里', async () => {
  const ids = new Set(loadRegistry().map(t => t.id));
  const dir = path.join(here, '..', '..', 'templates');
  for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    if (!e.isDirectory() || e.name.startsWith('.')) continue;
    const j = JSON.parse(await readFile(path.join(dir, e.name, 'template.json'), 'utf8').catch(() => 'null'));
    for (const r of normRequires(j?.requiresTools)) assert.ok(ids.has(r.id), `${e.name} 要的工具 ${r.id} 不在 platform/tools.json 里`);
  }
});

async function setup() {
  const top = await mkdtemp(path.join(tmpdir(), 'cbx-tools-'));
  const bin = path.join(top, 'bin'), toolsDir = path.join(top, 'tools'), home = path.join(top, 'home'), tpl = path.join(top, 'templates');
  for (const d of [bin, toolsDir, home, path.join(tpl, 'cut'), path.join(tpl, 'trip')]) await mkdir(d, { recursive: true });
  await fakeCommand(bin, 'cbx-fake-ff');
  const registry = [
    { id: 'ff', name: 'FF', use: '剪', size: 10, check: [{ bins: ['cbx-fake-ff'] }], install: { all: { run: 'true' } } },
    { id: 'pw', name: 'PW', use: '测', size: 500, managed: true, usedBy: [{ name: '界面测试' }], check: [{ paths: { all: ['{tools}/pw/ok'] } }], install: { all: { run: 'mkdir -p "{tools}/pw/ok"' } } },
    { id: 'glob', name: 'G', use: '看', size: 5, check: [{ paths: { all: [`${top}/cache/shell-*`] } }], install: { all: { user: 'sudo 装' } } },
    { id: 'brewish', name: 'B', use: '要 brew', size: 5, check: [{ bins: ['cbx-nope'] }], install: { all: { run: 'cbx-pkg install b', needs: 'cbx-no-such-manager' } } },
    { id: 'shared', name: 'SH', use: '别处装的', size: 5, managed: true, check: [{ bins: ['cbx-fake-ff'] }], install: { all: { run: 'true' } } },
    { id: 'spare', name: 'S', use: '没人用', size: 5, managed: true, check: [{ bins: ['cbx-nope'] }], install: { all: { run: 'false' } } },
  ];
  const manifests = { cut: { name: '剪辑', requiresTools: ['ff', { id: 'glob', optional: true }, 'brewish'] }, trip: { name: '旅游', requiresTools: [] } };
  const nodes = [{ id: 'a', template: 'cut' }, { id: 'b', template: 'trip' }];
  let changed = 0;
  const tools = createTools({ registry, toolsDir, home, templatesDir: tpl, templateManifest: async id => ({ config: manifests[id] }), nodes: async () => nodes, env: { PATH: bin }, onChange: () => changed++ });
  return { top, toolsDir, home, tools, changed: () => changed };
}

test('判断装没装（命令、路径、带 * 的前缀）、谁在用、闲置，这段对话缺哪些必须的', async () => {
  const { top, tools } = await setup();
  try {
    let list = await tools.list();
    const by = id => list.find(t => t.id === id);
    assert.equal(by('ff').installed, true, 'PATH 里有命令算装了');
    assert.equal(by('pw').installed, false);
    assert.equal(by('glob').installed, false);
    await mkdir(path.join(top, 'cache', 'shell-1208'), { recursive: true });
    list = await tools.list({ fresh: true });
    assert.equal(by('glob').installed, true, '带 * 的按前缀认');
    assert.deepEqual(by('ff').usedBy.map(u => u.name), ['剪辑']);
    assert.equal(by('glob').usedBy[0].optional, true);
    assert.equal(by('pw').idle, false, '平台功能在用的不闲置');
    assert.equal(by('spare').idle, true, '没人用的算闲置');
    assert.deepEqual((await tools.missingFor('a')).map(t => t.id), ['brewish'], '只报必须的、没装的');
    assert.deepEqual(await tools.missingFor('b'), [], '模板没要工具的不缺');
    assert.deepEqual(by('glob').install, { how: 'user', text: 'sudo 装' }, '要密码的交给用户');
    assert.equal(by('brewish').install.how, 'user', '缺包管理器的交给用户');
    assert.equal(by('ff').install.how, 'auto');
  } finally { await rm(top, { recursive: true, force: true }); }
});

test('装：后台跑清单里的命令，装好写 tool.json、发事件；删只删 CatBox 自己管的；只读接口不发事件', async () => {
  const { top, toolsDir, home, tools, changed } = await setup();
  try {
    const before = changed();
    await tools.list({ fresh: true }); await tools.missingFor('a');
    assert.equal(changed(), before, '只读不发事件');
    const [r, twice] = await Promise.all([tools.install('pw'), tools.install('pw')]);
    assert.equal(r.started, true);
    assert.equal(twice.running, true, '连点两次只起一个安装');
    assert.ok(twice.done instanceof Promise, '后来的也等得到装完');
    assert.equal(await r.done, true);
    assert.ok(existsSync(path.join(toolsDir, 'pw', 'ok')));
    assert.equal(JSON.parse(await readFile(path.join(toolsDir, 'pw', 'tool.json'), 'utf8')).name, 'PW');
    assert.ok(changed() > before, '装好发事件');
    assert.equal((await tools.list({ fresh: true })).find(t => t.id === 'pw').installed, true);
    assert.equal((await tools.list()).find(t => t.id === 'pw').removable, true, '装进 tools/ 的能删');
    const shared = (await tools.list()).find(t => t.id === 'shared');
    assert.equal(shared.installed && !shared.removable, true, '别处装的同名工具不给删');
    await assert.rejects(tools.remove('shared'), e => e.status === 409, '不在 tools/ 里的不删');
    const bad = await tools.install('spare');
    assert.equal(await bad.done, false);
    const spare = (await tools.list({ fresh: true })).find(t => t.id === 'spare');
    assert.equal(spare.state, 'failed'); assert.match(spare.error, /退出码/);
    assert.ok(existsSync(path.join(home, spare.log)), '日志写下来了');
    const record = JSON.parse(await readFile(path.join(home, 'tools-installed.json'), 'utf8'));
    assert.deepEqual(Object.keys(record), ['pw'], '平台装成了的记下来，没装上的不记');
    await assert.rejects(tools.install('glob'), e => e.status === 409 && e.install?.how === 'user');
    await assert.rejects(tools.remove('ff'), e => e.status === 409, '系统装的不删');
    await tools.remove('pw');
    assert.equal(existsSync(path.join(toolsDir, 'pw')), false);
    // 接口：配对的设备跟本机一样能装
    const call = async (method, p, remote, data = {}) => { let out; await tools.handle({ req: { method, socket: { remoteAddress: remote ? '100.64.0.9' : '127.0.0.1' } }, url: new URL(`http://x${p}`), send: (code, body) => { out = { code, body }; }, body: async () => data }); return out; };
    assert.equal((await call('GET', '/api/tools', true)).code, 200, '看可以');
    assert.equal((await call('POST', '/api/tools/install', true, { id: 'nope' })).code, 404);
  } finally { await rm(top, { recursive: true, force: true }); }
});

test('点名查缺哪几样：正在装的带进度；没装上写脚本给的原因', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'cbx-toolnamed-')), home = path.join(top, 'home');
  const { EventEmitter } = await import('node:events'), { writeSync } = await import('node:fs');
  let child, log;
  const run = (_cmd, opts) => { log = opts.stdio[1]; child = new EventEmitter(); return child; };
  const registry = ['a', 'b'].map(id => ({ id, name: id, use: 'x', size: 1, check: [{ paths: { all: [`${top}/${id}`] } }], install: { all: { run: 'x' } } }));
  const tools = createTools({ registry, toolsDir: path.join(top, 'tools'), home, run });
  const ask = async () => { let out; await tools.handle({ req: { method: 'GET' }, url: new URL('http://x/api/tools/missing?tools=a'), send: (_c, b) => { out = b.missing; } }); return out; };
  try {
    assert.deepEqual((await ask()).map(t => t.id), ['a'], '只看点名的');
    const { done } = await tools.install('a');
    writeSync(log, 'progress 3\nprogress 41\n');
    assert.deepEqual((await ask()).map(t => [t.state, t.progress]), [['running', 41]]);
    writeSync(log, 'why 没下成\n');
    child.emit('exit', 1);
    assert.equal(await done, false);
    assert.deepEqual((await ask()).map(t => [t.state, t.error, t.progress]), [['failed', '没下成', undefined]]);
  } finally { await rm(top, { recursive: true, force: true }); }
});

test('试用版、测试另起的一套不删共用的工具和全局技能（跟正在用的那份是同一份）', async () => {
  const { createSkills } = await import('../core/skills.mjs');
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-stagingsafe-'));
  const toolsDir = path.join(top, 'tools'), skillsDir = path.join(top, 'skills');
  await mkdir(path.join(toolsDir, 'x'), { recursive: true }); await writeFile(path.join(toolsDir, 'x', 'tool.json'), '{}');
  await mkdir(path.join(skillsDir, 'y'), { recursive: true }); await writeFile(path.join(skillsDir, 'y', 'SKILL.md'), '---\nname: y\n---\n');
  const call = async (handle, p) => { let got = null; await handle({ req: { method: 'POST', socket: { remoteAddress: '127.0.0.1' }, headers: {} }, url: new URL(`http://x${p}`), send: (status, j) => { got = { status, ...j }; }, body: async () => ({ id: p.includes('tools') ? 'x' : 'y' }) }); return got; };
  const was = process.env.CATBOX_STAGING; process.env.CATBOX_STAGING = '1';
  try {
    const tools = createTools({ registry: [{ id: 'x', name: 'x', managed: true }], toolsDir, home: top, env: { ...process.env } });
    assert.equal((await call(tools.handle, '/api/tools/remove'))?.status, 403);
    assert.ok(existsSync(path.join(toolsDir, 'x')), '工具还在');
    const skills = createSkills({ skillsDir, templatesDir: path.join(top, 'tpl'), tree: { nodes: async () => [] }, home: path.join(top, 'home'), trash: path.join(top, 'trash') });
    assert.equal((await call(skills.handle, '/api/skills/remove'))?.status, 403);
    assert.ok(existsSync(path.join(skillsDir, 'y')), '技能还在');
  } finally { if (was == null) delete process.env.CATBOX_STAGING; else process.env.CATBOX_STAGING = was; await rm(top, { recursive: true, force: true }); }
});
