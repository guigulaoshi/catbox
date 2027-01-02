// 兼容清单（两个方向）：往外 platform/agent/drivers/compat.json、往里各应用 compat/。
// 每个应用都迁进 compat/（README 表由 compat.json 生成、不许手改走样）；open-ui.mjs 一条命令起好界面、再跑复用。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCompat, HOSTS, STATUS } from '../core/compat.mjs';

const plat = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const templatesDir = path.join(plat, '..', 'templates');
const compat = createCompat({ templatesDir, agentsFile: path.join(plat, 'lib', 'agent', 'drivers', 'compat.json') });

test('兼容清单：每个模板都有 compat/，状态合法，README 的表和 compat.json 同步', async () => {
  const view = await compat.view();
  const hostIds = new Set(HOSTS.map(h => h.id));
  for (const name of await readdir(templatesDir).catch(() => [])) {
    if (!existsSync(path.join(templatesDir, name, 'SKILL.md'))) continue;
    for (const f of ['compat.json', 'README.md', 'open-ui.mjs']) assert.ok(existsSync(path.join(templatesDir, name, 'compat', f)), `templates/${name}/compat/${f} 缺了`);
    const raw = JSON.parse(await readFile(path.join(templatesDir, name, 'compat', 'compat.json'), 'utf8'));
    assert.ok(raw.page, `templates/${name}/compat/compat.json 要写 page（界面页签名）`);
    for (const [k, v] of Object.entries(raw.hosts || {})) {
      assert.ok(hostIds.has(k), `templates/${name} 的 compat.json 里 ${k} 不是认得的 App`);
      assert.ok(STATUS[v.status], `templates/${name} 的 ${k} 状态 ${v.status} 不合法`);
      assert.equal(Object.hasOwn(v, 'tested'), false, `templates/${name} 的 ${k} 不记录测试日期`);
    }
    assert.ok(view.templates.some(a => a.id === name));
  }
  assert.deepEqual(await compat.syncReadmes({ write: false }), [], '有模板的 compat/README.md 没跟 compat.json 同步，跑 node platform/bin/compat-sync.mjs');
  // 往外：各家命令行
  const caps = Object.keys(view.caps);
  assert.ok(view.agents.length >= 5);
  for (const a of view.agents) {
    assert.ok(STATUS[a.status], `${a.id} 状态不合法`);
    for (const [k, v] of Object.entries(a.caps || {})) { assert.ok(caps.includes(k), `${a.id} 的能力 ${k} 没在 caps 里`); assert.ok(v === true || v === false || v === 'partial'); }
  }
});

const freePort = () => new Promise(r => { const s = createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const OUTSIDE = { encoding: 'utf8', timeout: 30000, env: { ...process.env, CATBOX_API: '' } };   // 当成在别家 App 里跑：从 CatBox 的对话里起测试也一样
const run = (tpl, ...a) => JSON.parse(execFileSync(process.execPath, [path.join(templatesDir, tpl, 'compat', 'open-ui.mjs'), ...a, '--json'], OUTSIDE));

test('open-ui：自带服务的和生成网页的模板，一条命令起好、再跑复用、打印各家打开方法', async (t) => {
  const targets = ['life', 'trip-planner'].filter(a => existsSync(path.join(templatesDir, a, 'compat', 'open-ui.mjs')));
  if (!targets.length) { t.skip('独立导出的 platform 仓库不含外部模板'); return; }
  const dirs = [], pids = [];
  try {
    for (const app of targets) {
      const dir = await mkdtemp(path.join(os.tmpdir(), `compat-${app}-`)); dirs.push(dir);
      if (app === 'trip-planner') {
        assert.throws(() => run(app, dir, '--port', '1'), /还没有/, '行程页没生成时说先生成');
        await mkdir(path.join(dir, '.catbox', 'tabs', 'itinerary'), { recursive: true });
        await writeFile(path.join(dir, '.catbox', 'tabs', 'itinerary', 'index.html'), '<h1>trip</h1>');
      }
      const port = String(await freePort());
      const a = run(app, dir, '--port', port); pids.push(a.pid);
      assert.equal(a.started, true, `${app} 起好服务`);
      assert.equal((await fetch(`${a.url}/api/health`).then(r => r.json())).ok, true);
      assert.equal(run(app, dir, '--port', port).started, false, `${app} 再跑复用`);
      const text = execFileSync(process.execPath, [path.join(templatesDir, app, 'compat', 'open-ui.mjs'), dir, '--port', port], OUTSIDE);
      for (const w of ['preview_start', '⇧⌘B', 'present_files']) assert.match(text, new RegExp(w), `${app} 打印了 ${w}`);
    }
  } finally {
    for (const pid of pids) try { process.kill(pid); } catch {}
    for (const d of dirs) await rm(d, { recursive: true, force: true });
  }
});
