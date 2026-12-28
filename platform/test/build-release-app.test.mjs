// 桌面发行包：外壳程序、图标脚本和内嵌的平台都取自 --source（锁定的那份导出），本机这份只借打包工具
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

test('发行包里的外壳来自 --source，不是跑脚本的这份', { skip: process.platform === 'win32' ? '桩是 shell 脚本' : false }, async () => {
  const top = mkdtempSync(path.join(tmpdir(), 'release-app-'));
  try {
    const put = (f, s) => { mkdirSync(path.dirname(path.join(top, f)), { recursive: true }); writeFileSync(path.join(top, f), s); };
    for (const f of ['scripts/build-release-app.mjs', 'lib']) cpSync(path.join(plat, f), path.join(top, 'local/platform', f), { recursive: true });
    put('local/platform/app/main.mjs', '本机的');
    const dist = path.join(top, 'local/platform/app/node_modules/electron/dist');
    const electron = process.platform === 'darwin' ? path.join(dist, 'Electron.app/Contents/MacOS/Electron') : path.join(dist, 'electron');
    mkdirSync(path.dirname(electron), { recursive: true });
    writeFileSync(electron, '#!/bin/sh\nexit 0\n'); chmodSync(electron, 0o755);
    // 打包器桩：把 dir 整个拷成成品，记下参数
    put('local/platform/app/node_modules/@electron/packager/package.json', '{"type":"module"}');
    put('local/platform/app/node_modules/@electron/packager/dist/index.js', `import { cpSync, writeFileSync } from 'node:fs'; import path from 'node:path';
export async function packager(o) { const out = path.join(o.out, 'CatBox-win32-x64'); cpSync(o.dir, out, { recursive: true }); for (const r of o.extraResource || []) if (r.endsWith("catbox")) cpSync(r, path.join(out, "resources", path.basename(r)), { recursive: true }); writeFileSync(${JSON.stringify(path.join(top, 'opts.json'))}, JSON.stringify(o)); return [out]; }`);
    put('src/platform/bin/start.mjs', '');
    // 公开仓库带占位文件，自测还会留下被忽略的对话：照样打得出来，对话不进包
    put('src/chats/.gitkeep', ''); put('src/chats/left/AGENTS.md', '自测留下的');
    put('src/.gitignore', '.env\n/chats/*\n!/chats/.gitkeep\n'); put('src/platform/.env', 'TOKEN=1');
    execFileSync('git', ['-C', path.join(top, 'src'), 'init', '-q']);
    put('src/platform/web/logo.svg', '<svg/>');
    put('src/platform/app/main.mjs', '锁定的');
    put('src/platform/app/icon-render.mjs', '');
    put('src/platform/app/package.json', JSON.stringify({ main: 'main.mjs', devDependencies: { electron: '45.6.1' } }));
    const out = path.join(top, 'out');
    const pack = () => new Promise(resolve => execFile(process.execPath, [path.join(top, 'local/platform/scripts/build-release-app.mjs'), '--source', path.join(top, 'src'), '--out', out, '--platform', 'win32'], { timeout: 60e3 }, (err, o, e) => resolve({ err, text: o + e })));
    // 指到个人那套上（会带进包里的对话、签名钥匙含 signing/.gitkeep）就停
    for (const f of ['signing/key.txt', 'signing/.gitkeep', 'chats/.mine']) {
      put(`src/${f}`, f.endsWith('.gitkeep') ? '' : 'x'); execFileSync('git', ['-C', path.join(top, 'src'), 'add', '-f', f]);
      const no = await pack();
      assert.ok(no.err, f); assert.match(no.text, /这不是导出的公开目录/);
      execFileSync('git', ['-C', path.join(top, 'src'), 'rm', '-qf', f]);
    }
    // Git 目录下 chats/.gitkeep 非空或软链也要拦
    put('src/chats/.gitkeep', 'not-empty');
    assert.match((await pack()).text, /这不是导出的公开目录/);
    rmSync(path.join(top, 'src/chats/.gitkeep'));
    symlinkSync(path.join(top, 'src/platform/web/logo.svg'), path.join(top, 'src/chats/.gitkeep'));
    assert.match((await pack()).text, /这不是导出的公开目录/);
    rmSync(path.join(top, 'src/chats/.gitkeep'));
    put('src/chats/.gitkeep', '');
    const r = await pack();
    assert.equal(r.err, null, r.text);
    assert.ok(existsSync(path.join(out, 'CatBox-Windows-x64.zip')));
    const list = await new Promise(resolve => execFile('unzip', ['-p', path.join(out, 'CatBox-Windows-x64.zip'), 'CatBox/main.mjs'], (_, o) => resolve(o)));
    assert.equal(list, '锁定的');
    const inZip = await new Promise(resolve => execFile('unzip', ['-Z1', path.join(out, 'CatBox-Windows-x64.zip')], (_, o) => resolve(String(o))));
    assert.match(inZip, /resources\/catbox\/platform\/bin\/start\.mjs/);
    assert.doesNotMatch(inZip, /\.env|chats\/left/, '忽略掉的文件不进发行包');
    assert.equal(JSON.parse(readFileSync(path.join(top, 'opts.json'), 'utf8')).electronVersion, '45.6.1', 'Electron 版本也照锁定的那份');

    // 非 Git 目录：signing/.gitkeep、chats/.gitkeep/ 同名目录、chats/.gitkeep 软链与非空文件均须拦截；普通空文件 chats/.gitkeep 放行
    rmSync(path.join(top, 'src/.git'), { recursive: true, force: true });
    rmSync(path.join(top, 'src/chats/left'), { recursive: true, force: true });
    put('src/signing/.gitkeep', '');
    assert.match((await pack()).text, /这不是导出的公开目录/, '非 Git 目录拦截 signing/.gitkeep');
    rmSync(path.join(top, 'src/signing'), { recursive: true, force: true });

    rmSync(path.join(top, 'src/chats/.gitkeep'));
    mkdirSync(path.join(top, 'src/chats/.gitkeep'), { recursive: true });
    put('src/chats/.gitkeep/secret.txt', 'x');
    assert.match((await pack()).text, /这不是导出的公开目录/, '非 Git 目录拦截 chats/.gitkeep/ 同名目录');
    rmSync(path.join(top, 'src/chats/.gitkeep'), { recursive: true, force: true });

    symlinkSync(path.join(top, 'src/platform/web/logo.svg'), path.join(top, 'src/chats/.gitkeep'));
    assert.match((await pack()).text, /这不是导出的公开目录/, '非 Git 目录拦截 chats/.gitkeep 软链');
    rmSync(path.join(top, 'src/chats/.gitkeep'));

    put('src/chats/.gitkeep', 'x');
    assert.match((await pack()).text, /这不是导出的公开目录/, '非 Git 目录拦截非空 chats/.gitkeep');
    put('src/chats/.gitkeep', '');

    const rNoGit = await pack();
    assert.equal(rNoGit.err, null, rNoGit.text);
  } finally { rmSync(top, { recursive: true, force: true }); }
});
