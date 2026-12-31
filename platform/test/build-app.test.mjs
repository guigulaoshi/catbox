// 打桌面外壳时装 Electron 和打包器不留 package-lock.json：用户的仓库里不该多出一个没人管的文件（升级 pull 时 git status 不干净）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

test('打外壳装依赖不写 package-lock.json，万一写了 git 也不管', () => {
  const src = readFileSync(path.join(plat, 'scripts/build-app.mjs'), 'utf8');
  const installs = [...src.matchAll(/npm\(\[\s*'install'[^\]]*\]/g)].map(m => m[0]);
  assert.ok(installs.length > 0, '找得到装依赖那一步');
  for (const c of installs) assert.match(c, /'--no-package-lock'/, `装依赖要带 --no-package-lock：${c}`);
  assert.match(readFileSync(path.join(plat, 'app/.gitignore'), 'utf8'), /^package-lock\.json$/m, 'app/.gitignore 写了 package-lock.json');
  // 在 Git 仓库里再让 git 自己认一遍（导出到临时目录、还没 git init 的不查）：check-ignore 认了退出码 0，不认会抛错
  let inGit = true;
  try { execFileSync('git', ['rev-parse', '--git-dir'], { cwd: plat, stdio: 'ignore' }); } catch { inGit = false; }
  if (inGit) assert.doesNotThrow(() => execFileSync('git', ['check-ignore', '-q', 'app/package-lock.json'], { cwd: plat, stdio: 'ignore' }), 'app/package-lock.json 被 git 忽略');
});

test('os-shell：node 是不带目录的命令名时，不把当前目录放进 PATH', async () => {
  const { nodeEnv } = await import('../app/os-shell.mjs');
  const env = nodeEnv({ node: 'node', base: { PATH: '/usr/bin' }, hasElectron: false });
  assert.ok(!env.PATH.split(path.delimiter).includes('.'), env.PATH);
});

test('交叉打包桌面外壳不带 repo.json（里面是构建机目录），.gitignore 这些不打进包', async () => {
  const { PACK_IGNORE, packResources } = await import('../lib/pack-opts.mjs');
  const names = cross => packResources('/tmp/x', cross).map(f => path.basename(f));
  assert.deepEqual([names(false), names(true)], [['repo.json', 'icon.png', 'icon.ico'], ['icon.png', 'icon.ico']]);
  const skipped = f => PACK_IGNORE.some(re => re.test(f));
  for (const f of ['/.gitignore', '/node_modules/.package-lock.json', '/node_modules/.cache/x', '/icon-render.mjs']) assert.ok(skipped(f), f);
  for (const f of ['/main.mjs', '/package.json', '/node_modules/x/index.js']) assert.ok(!skipped(f), f);
});

// 外壳只把 app/ 这一个文件夹打进 app.asar（devDependencies 也被 --prune 剪掉）：app/ 里的程序引到 app/ 外面的文件、
// 或引了没写进 dependencies 的包，开发时 electron . 照样能跑，打包后的 App 一启动就崩（ERR_MODULE_NOT_FOUND）
test('外壳自包含：app/ 里的程序只引 app/ 里有的文件、node 自带模块、electron 和 dependencies 里的包', async () => {
  const { readdirSync, existsSync } = await import('node:fs');
  const { builtinModules } = await import('node:module');
  const appDir = path.join(plat, 'app');
  const pkg = JSON.parse(readFileSync(path.join(appDir, 'package.json'), 'utf8'));
  const deps = new Set(['electron', ...Object.keys(pkg.dependencies || {})]);
  const builtins = new Set(builtinModules);
  const files = [];
  const walk = dir => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(mjs|cjs|js)$/.test(e.name)) files.push(p);
    }
  };
  walk(appDir);
  assert.ok(files.length > 0, '找得到外壳程序');
  const bad = [];
  for (const f of files) {
    const src = readFileSync(f, 'utf8');
    const specs = [
      ...src.matchAll(/^\s*(?:import|export)\b[^'"`;]*?\bfrom\s*['"]([^'"]+)['"]/gm),
      ...src.matchAll(/^\s*import\s*['"]([^'"]+)['"]/gm),
      ...src.matchAll(/\bimport\(\s*['"]([^'"]+)['"]\s*\)/g),
      ...src.matchAll(/\brequire\(\s*['"]([^'"]+)['"]\s*\)/g),
    ].map(m => m[1]);
    const rel = path.relative(plat, f);
    for (const s of specs) {
      if (s.startsWith('.') || s.startsWith('/')) {
        const to = path.resolve(path.dirname(f), s);
        if (path.relative(appDir, to).startsWith('..') || path.isAbsolute(path.relative(appDir, to))) bad.push(`${rel} 引了 app/ 外面的 ${s}`);
        else if (!existsSync(to)) bad.push(`${rel} 引的 ${s} 不存在`);
      } else {
        const name = s.startsWith('@') ? s.split('/').slice(0, 2).join('/') : s.split('/')[0];
        if (!s.startsWith('node:') && !builtins.has(name) && !deps.has(name)) bad.push(`${rel} 引的包 ${s} 不在 app/package.json 的 dependencies 里`);
      }
    }
  }
  assert.deepEqual(bad, [], `打包后的 App 会找不到这些：\n${bad.join('\n')}`);
});

test('Windows 托盘与通知弹窗图标：打包携带多分辨率 icon.ico，托盘优先用 icon.ico，displayBalloon 传 128×128 高清图', async () => {
  const { mkdtempSync, rmSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { makeTray } = await import('../app/os-shell.mjs');

  const dir = mkdtempSync(path.join(tmpdir(), 'tray-icon-'));
  try {
    const png = path.join(dir, 'icon.png'), ico = path.join(dir, 'icon.ico');
    writeFileSync(png, 'fake-png');
    writeFileSync(ico, 'fake-ico');
    const seen = { trayArg: null, balloon: null, resizes: [] };
    class FakeTray {
      constructor(arg) { seen.trayArg = arg; }
      setToolTip() {}
      setContextMenu() {}
      on() {}
      displayBalloon(opts) { seen.balloon = opts; }
    }
    const nativeImage = {
      createEmpty: () => ({ empty: true }),
      createFromPath: p => ({
        src: p,
        resize: o => { seen.resizes.push(o); return { src: p, ...o }; },
      }),
    };
    const t = makeTray({ Tray: FakeTray, Menu: { buildFromTemplate: x => x }, nativeImage, icon: png, open() {}, quit() {}, isMac: false, isWin: true });
    assert.equal(seen.trayArg, ico, 'Windows 托盘优先使用多分辨率 icon.ico，不硬缩成 16×16');
    t.hidden();
    assert.equal(seen.balloon.iconType, 'custom');
    assert.equal(seen.balloon.largeIcon, true);
    assert.equal(seen.balloon.icon.width, 128);
    assert.equal(seen.balloon.icon.height, 128);
    assert.equal(seen.balloon.icon.quality, 'best');
    assert.ok(!seen.resizes.some(r => r.width === 16), '不再硬缩成 16×16');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('自包含桌面发行版：相对 Resources 路径定位内置 platform、复用 Electron 内置 Node 并隔离可写数据目录，且不向子 Agent 泄漏 ELECTRON_RUN_AS_NODE', async () => {
  const { mkdirSync, mkdtempSync, rmSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { nodeBin, nodeEnv, resolveRepoDir } = await import('../app/os-shell.mjs');
  const { agentEnv } = await import('../lib/agent/proc.mjs');
  const { sessionEnv } = await import('../lib/term/service.mjs');

  const resDir = mkdtempSync(path.join(tmpdir(), 'catbox-res-'));
  try {
    const startFile = path.join(resDir, 'catbox', 'platform', 'bin', 'start.mjs');
    mkdirSync(path.dirname(startFile), { recursive: true });
    writeFileSync(startFile, '');
    const resolved = resolveRepoDir(resDir, { bundled: true, dir: ['catbox/platform'] }, '/fallback');
    assert.equal(resolved, path.join(resDir, 'catbox', 'platform'));

    const fakeElectron = '/Applications/CatBox.app/Contents/MacOS/CatBox';
    assert.equal(nodeBin('electron', { execPath: fakeElectron, hasElectron: true }), fakeElectron);
    const env = nodeEnv({ node: fakeElectron, bundled: true, base: { PATH: '/usr/bin' }, execPath: fakeElectron, hasElectron: true, home: '/tmp/user-home' });
    assert.equal(env.ELECTRON_RUN_AS_NODE, '1');
    assert.equal(env.CATBOX_HOME, path.join('/tmp/user-home', '.catbox'));
    assert.equal(env.CATBOX_CHATS, path.join('/tmp/user-home', 'CatBox', 'chats'));
    assert.deepEqual([env.CATBOX_TEMPLATES, env.CATBOX_SKILLS, env.CATBOX_BUNDLED], [path.join('/tmp/user-home', 'CatBox', 'templates'), path.join('/tmp/user-home', 'CatBox', 'skills'), '1']);
    // 用户目录里本来就有一套源码安装的：不去动它的模板和技能
    const src = path.join(resDir, 'home');
    mkdirSync(path.join(src, 'CatBox', 'platform'), { recursive: true }); writeFileSync(path.join(src, 'CatBox', 'platform', 'server.mjs'), '');
    assert.equal(nodeEnv({ node: fakeElectron, bundled: true, base: {}, execPath: fakeElectron, hasElectron: true, home: src }).CATBOX_TEMPLATES, undefined);

    const childAgentEnv = agentEnv({ ...env, ELECTRON_RUN_AS_NODE: '1' });
    const childTermEnv = sessionEnv({ ...env, ELECTRON_RUN_AS_NODE: '1' });
    assert.equal(childAgentEnv.ELECTRON_RUN_AS_NODE, undefined);
    assert.equal(childTermEnv.ELECTRON_RUN_AS_NODE, undefined);
  } finally {
    rmSync(resDir, { recursive: true, force: true });
  }
});
