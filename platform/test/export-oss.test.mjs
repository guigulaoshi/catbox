// 开源导出：按 oss.json 清单拼仓库、排除清单自身与 oss/、跳过杂物、保留目标 .git、扫出密钥与本机路径
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { exportPack, findManifests } from '../bin/export-oss.mjs';

test('按清单导出并体检', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-oss-'));
  const src = path.join(top, 'src'), out = path.join(top, 'out');
  try {
    await mkdir(path.join(src, 'platform', 'oss', 'root'), { recursive: true });
    await mkdir(path.join(src, 'platform', 'node_modules', 'x'), { recursive: true });
    await mkdir(path.join(src, 'platform', '.catbox'), { recursive: true });
    await mkdir(path.join(src, 'templates', 'demo'), { recursive: true });
    await writeFile(path.join(src, 'platform', 'server.mjs'), 'export {}\n');
    await writeFile(path.join(src, 'platform', 'leak.txt'), `token sk-${'a'.repeat(30)}\npath ${homedir()}/secret\n`);
    await writeFile(path.join(src, 'platform', 'node_modules', 'x', 'i.js'), '');
    await writeFile(path.join(src, 'platform', '.catbox', 'context.md'), '私人');
    await writeFile(path.join(src, 'platform', 'oss', 'root', 'README.md'), '# hi\n');
    // 签名钥匙：放在要导出的目录里、清单还点名了 signing/，也不导出
    await mkdir(path.join(src, 'signing'), { recursive: true });
    await writeFile(path.join(src, 'signing', 'android.keystore'), 'KEY');
    await writeFile(path.join(src, 'platform', 'release.keystore'), 'KEY');
    await writeFile(path.join(src, 'platform', 'up.jks'), 'KEY');
    await writeFile(path.join(src, 'platform', 'android-keystore.pass'), 'pw');
    await writeFile(path.join(src, 'platform', 'oss.json'), JSON.stringify({ repo: 'core', include: [{ from: 'platform/oss/root', to: '.' }, { from: 'platform', to: 'platform' }, { from: 'signing', to: 'signing' }] }));
    await writeFile(path.join(src, 'templates', 'demo', 'oss.json'), JSON.stringify({ repo: 'demo', include: [{ from: 'templates/demo', to: '.' }] }));
    const ms = findManifests(src);
    assert.deepEqual(ms.map(m => m.repo).sort(), ['core', 'demo']);
    await mkdir(path.join(out, '.git'), { recursive: true });
    await writeFile(path.join(out, '.git', 'HEAD'), 'ref');
    await writeFile(path.join(out, 'stale.txt'), 'old');
    const r = exportPack(ms.find(m => m.repo === 'core'), out, src);
    assert.equal(await readFile(path.join(out, 'README.md'), 'utf8'), '# hi\n');
    assert.ok(existsSync(path.join(out, 'platform', 'server.mjs')));
    for (const gone of ['platform/oss.json', 'platform/oss', 'platform/node_modules', 'platform/.catbox', 'stale.txt']) assert.ok(!existsSync(path.join(out, gone)), gone);
    for (const key of ['signing', 'platform/release.keystore', 'platform/up.jks', 'platform/android-keystore.pass']) assert.ok(!existsSync(path.join(out, key)), `签名钥匙不导出：${key}`);
    assert.ok(existsSync(path.join(out, '.git', 'HEAD')), '保留目标 .git');
    assert.match(await readFile(path.join(out, '.gitattributes'), 'utf8'), /^\* text=auto eol=lf$/m, 'Windows 上克隆也保持 LF');
    assert.ok(r.findings.some(f => f.startsWith('platform/leak.txt:1 疑似令牌')));
    assert.ok(r.findings.some(f => f.startsWith('platform/leak.txt:2 本机用户目录')));
  } finally {
    await rm(top, { recursive: true, force: true });
  }
});

test('许可：三个开源仓库根目录都是 MIT，不另加条款', async (t) => {
  const { readFile: rf } = await import('node:fs/promises');
  const { fileURLToPath: f2p } = await import('node:url');
  const pathMod = (await import('node:path')).default;
  const root = pathMod.resolve(pathMod.dirname(f2p(import.meta.url)), '..', '..');
  if (!existsSync(pathMod.join(root, 'platform/oss/root/LICENSE'))) { t.skip('独立导出的仓库不含 oss/root'); return; }
  for (const dir of ['platform/oss/root', 'templates/trip-planner', 'templates/media/oss/root', 'templates/vibecut']) {
    const lic = await rf(pathMod.join(root, dir, 'LICENSE'), 'utf8');
    assert.match(lic, /^MIT License\n\nCopyright \(c\) \d{4} CatBox contributors\n/, `${dir}/LICENSE 应为 MIT`);
    await assert.rejects(rf(pathMod.join(root, dir, 'NOTICE'), 'utf8'), `${dir}/NOTICE 是 Apache 才要的，MIT 不放`);
  }
  assert.match(await rf(pathMod.join(root, 'platform/oss/root/README.md'), 'utf8'), /License: MIT|\[MIT License\]\(LICENSE\)/);
  await assert.rejects(rf(pathMod.join(root, 'platform/oss/root/TRADEMARK.md'), 'utf8'), '只用 MIT，不另放商标条款');
  assert.equal(JSON.parse(await rf(pathMod.join(root, 'templates/vibecut/package.json'), 'utf8')).license, 'MIT');
});

test('三个仓库首页：README、INSTALL 里引用的图和文件都在', async (t) => {
  const { readFile: rf, readdir: rd } = await import('node:fs/promises');
  const { fileURLToPath: f2p } = await import('node:url');
  const pathMod = (await import('node:path')).default;
  const root = pathMod.resolve(pathMod.dirname(f2p(import.meta.url)), '..', '..');
  if (!existsSync(pathMod.join(root, 'platform/oss/root/LICENSE'))) { t.skip('独立导出的仓库不含 oss/root'); return; }
  // 仓库根目录 = 导出源；README 里的相对路径按导出后的仓库算（oss/root 落在根上，模板目录照原样）
  const repos = [['platform/oss/root', ['platform/oss/root', '.']], ['templates/media/oss/root', ['templates/media/oss/root', '.']], ['templates/trip-planner', ['templates/trip-planner']]];
  for (const [dir, bases] of repos) {
    for (const f of (await rd(pathMod.join(root, dir))).filter(x => /^(README|INSTALL)(\.zh)?\.md$/.test(x))) {
      const md = await rf(pathMod.join(root, dir, f), 'utf8');
      for (const m of md.matchAll(/(?:src|srcset)="([^"]+)"|\]\(([^)\s]+)\)/g)) {
        const ref = (m[1] || m[2]).split('#')[0];
        if (!ref || /^(https?:|mailto:)/.test(ref)) continue;
        const hit = bases.some(b => existsSync(pathMod.join(root, b, ref)));
        assert.ok(hit, `${dir}/${f} 引用的 ${ref} 不存在`);
      }
    }
  }
});

test('公开导出与本地版共用公开项目的欢迎词和标志', async t => {
  const manifest = findManifests().find(m => m.repo === 'catbox');
  if (!manifest) { t.skip('独立导出的仓库不含平台导出清单'); return; }
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-oss-welcome-'));
  const src = path.join(top, 'src');
  const welcome = 'platform/web/chat-welcome.json';
  try {
    for (const dir of manifest.include) await mkdir(path.join(src, dir.from), { recursive: true });
    const localConfig = await readFile(new URL(`../../${welcome}`, import.meta.url), 'utf8');
    const config = JSON.parse(localConfig);
    assert.deepEqual(Object.keys(config), ['catbox', 'media', 'vibecut', 'series', 'live', 'trip-planner', 'play-money']);
    for (const entry of Object.values(config)) assert.ok(entry.intro && entry.actions.length > 0);
    const files = [welcome, ...Object.values(config).flatMap(entry => entry.logo ? [entry.logo.startsWith('/raw/catbox/') ? entry.logo.replace('/raw/catbox/', 'platform/') : `platform/web${entry.logo}`] : [])];
    for (const file of files) {
      await mkdir(path.dirname(path.join(src, file)), { recursive: true });
      await writeFile(path.join(src, file), await readFile(new URL(`../../${file}`, import.meta.url)));
    }
    const out = path.join(top, 'out');
    exportPack({ ...manifest, dir: path.join(src, 'platform') }, out, src);
    for (const file of files) assert.deepEqual(await readFile(path.join(out, file)), await readFile(path.join(src, file)));
  } finally { await rm(top, { recursive: true, force: true }); }
});

test('导出单个技能：只带 Git 跟踪的文件；目标里有不是上次导出的东西就停下、一个都不删；再导一次清掉已经没有的', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-oss-skill-'));
  const skills = path.join(top, 'skills'), out = path.join(top, 'out');
  const put = async (f, s) => { await mkdir(path.dirname(f), { recursive: true }); await writeFile(f, s); };
  const git = (...a) => execFileSync('git', ['-C', skills, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { stdio: 'ignore' });
  const script = fileURLToPath(new URL('../bin/export-oss.mjs', import.meta.url)), sh = fileURLToPath(new URL('../scripts/export-oss.sh', import.meta.url));
  const env = { ...process.env, CATBOX_SKILLS: skills, CATBOX_HOME: path.join(top, 'home'), LC_ALL: 'en_US.UTF-8' };
  const run = (cmd, ...a) => { const r = spawnSync(cmd, [...a, '--skill', 'demo', out], { env, encoding: 'utf8' }); return { code: r.status, text: r.stdout + r.stderr }; };
  try {
    await put(path.join(skills, '.gitignore'), '.env\n');
    await put(path.join(skills, 'demo/SKILL.md'), `# demo\nsk-${'a'.repeat(30)}\n`);
    await put(path.join(skills, 'demo/old.md'), 'x');
    await put(path.join(skills, 'demo/.catbox/a.md'), '私人');
    git('init', '-q'); git('add', '-A', '-f'); git('commit', '-qm', 'x');
    await put(path.join(skills, 'demo/.env'), 'TOKEN=1');
    await put(path.join(skills, 'demo/草稿.txt'), '没跟踪');
    await put(path.join(out, '我的.txt'), '用户自己的');
    let r = run(process.execPath, script);
    assert.equal(r.code, 1, r.text);
    assert.match(r.text, /不是上次导出的/);
    assert.equal(await readFile(path.join(out, '我的.txt'), 'utf8'), '用户自己的');
    assert.ok(!existsSync(path.join(out, 'SKILL.md')), '停下时什么都没写');
    await rm(out, { recursive: true });
    r = run(process.execPath, script);
    assert.equal(r.code, 0, r.text);
    assert.match(r.text, /SKILL\.md:2 疑似令牌/, '导完一样体检');
    assert.deepEqual((await readdir(out)).sort(), ['SKILL.md', 'old.md']);
    git('rm', '-q', 'demo/old.md');
    if (process.platform !== 'win32') { r = run('/bin/bash', sh); assert.equal(r.code, 0, r.text); } else r = run(process.execPath, script);
    assert.deepEqual(await readdir(out), ['SKILL.md'], '上次导出的可以换成新的');
    await put(path.join(out, 'LICENSE'), '后来加的');
    assert.equal(run(process.execPath, script).code, 1);
    assert.ok(existsSync(path.join(out, 'LICENSE')) && existsSync(path.join(out, 'SKILL.md')));
  } finally { await rm(top, { recursive: true, force: true }); }
});

test('导出不毁源文件、不带出私人文件：目标套着源目录就停下，清单点名 signing 也不带，忽略掉的目录不照抄，绝对软链报出来', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-oss-guard-'));
  const src = path.join(top, 'src');
  const put = async (f, s) => { await mkdir(path.dirname(path.join(src, f)), { recursive: true }); await writeFile(path.join(src, f), s); };
  try {
    await put('platform/a.mjs', 'export {}\n');
    await put('signing/note.md', '口令放哪');
    await put('.gitignore', 'platform/local/\n');
    await put('platform/local/secret.env', 'TOKEN=1');
    execFileSync('git', ['-C', src, 'init', '-q']);
    const m = include => ({ repo: 'core', dir: path.join(src, 'platform'), include });
    for (const bad of [src, top, path.join(src, 'platform'), ...(process.platform === 'linux' ? [] : [src.toUpperCase()])]) {
      assert.throws(() => exportPack(m([{ from: 'platform', to: '.' }]), bad, src), /套在一起/, bad);
    }
    assert.ok(existsSync(path.join(src, 'platform', 'a.mjs')), '源文件一个没动');
    const mine = path.join(top, 'mine');
    await mkdir(mine);
    await writeFile(path.join(mine, '我的.txt'), '别删');
    assert.throws(() => exportPack(m([{ from: 'platform', to: '.' }]), mine, src), /有别的东西/);
    assert.ok(existsSync(path.join(mine, '我的.txt')));
    const out = path.join(src, 'runtime', 'oss', 'core');
    if (process.platform !== 'win32') await symlink(path.join(homedir(), 'x'), path.join(src, 'platform', 'link'));
    const r = exportPack(m([{ from: 'platform', to: 'platform' }, { from: 'signing', to: 'signing' }, { from: 'platform/local', to: 'local' }]), out, src);
    assert.ok(existsSync(path.join(out, 'platform', 'a.mjs')));
    for (const gone of ['signing', 'platform/local', 'local']) assert.ok(!existsSync(path.join(out, gone)), gone);
    if (process.platform !== 'win32') assert.ok(r.findings.some(f => f.startsWith('platform/link 软链')), r.findings.join());
  } finally { await rm(top, { recursive: true, force: true }); }
});
