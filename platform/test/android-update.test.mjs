// 安卓 App 无线原地更新：本地按源码指纹产出正式 APK（源码未变不重复打）、认证流式下发、前端设置页只认现成正式包、原生与 SSE 守卫
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { canBuildAndroid, createAndroidUpdate } from '../core/android-update.mjs';
import { createCatbox } from '../server.mjs';
import { openBrowser } from './_browser.mjs';

const plat = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const browser = await openBrowser();
test.after(() => browser?.close());

test('android-update：ensureBuilt 仅在源码落后时本地打包一次，源码未变直接跳过且并发防重入', async () => {
  const home = await mkdtemp(path.join(tmpdir(), 'catbox-and-upd-'));
  let builds = 0, changes = 0, release;
  const gate = new Promise(r => { release = r; });
  const fakeApk = Buffer.from('PK\x03\x04fake-signed-apk-bytes');
  const fakeHash = createHash('sha256').update(fakeApk).digest('hex');
  try {
    const u = createAndroidUpdate({
      selfDir: plat,
      home,
      onChange: () => { changes++; },
      checkCanBuild: () => true,
      runBuild: async dest => {
        builds++;
        await gate;
        await writeFile(dest, fakeApk);
        await writeFile(`${dest}.json`, JSON.stringify({
          packageName: 'local.catbox.workbench',
          versionCode: 200000100,
          versionName: '2026.12.22',
          sha256: fakeHash,
          size: fakeApk.length,
          builtAt: Date.now(),
        }));
      },
    });
    const before = await u.status();
    assert.equal(before.ready, false);
    assert.equal(before.stale, true);

    // 并发两次 ensureBuilt：只起一次打包
    const p1 = u.ensureBuilt();
    const p2 = u.ensureBuilt();
    release();
    const [r1, r2] = await Promise.all([p1, p2]);
    assert.equal(r1.built, true);
    assert.equal(r2.built, false);
    assert.equal(builds, 1);

    const after = await u.status();
    assert.equal(after.ready, true);
    assert.equal(after.stale, false);
    assert.equal(after.versionCode, 200000100);
    assert.equal(after.sha256, fakeHash);
    assert.equal(changes, 1);

    // 源码未变再调 ensureBuilt：直接跳过，不再重打、不涨 versionCode
    const r3 = await u.ensureBuilt();
    assert.deepEqual(r3, { built: false, skipped: 'up-to-date' });
    assert.equal(builds, 1);
  } finally {
    await rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

test('服务端接口：/api/android/update 只读状态、/api/android/apk 流式下载与 SHA-256 头、不暴露客户端打包接口', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-and-api-'));
  const home = path.join(top, 'home');
  await mkdir(home, { recursive: true });
  await writeFile(path.join(home, 'roots.json'), '[]');
  const apkBytes = Buffer.from('PK\x03\x04catbox-release-apk');
  const sha = createHash('sha256').update(apkBytes).digest('hex');
  await writeFile(path.join(home, 'CatBox.apk'), apkBytes);
  await writeFile(path.join(home, 'CatBox.apk.json'), JSON.stringify({
    packageName: 'local.catbox.workbench', versionCode: 200000200, versionName: '2026.12.22', sha256: sha, size: apkBytes.length, builtAt: Date.now(),
  }));

  const box = createCatbox({ home, selfDir: plat, catboxDir: path.join(top, 'nest'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${box.server.address().port}`;
  try {
    const st = await fetch(`${base}/api/android/update`).then(r => r.json());
    assert.equal(st.ready, true);
    assert.equal(st.versionCode, 200000200);
    assert.equal(st.sha256, sha);

    const dl = await fetch(`${base}/api/android/apk`);
    assert.equal(dl.status, 200);
    assert.equal(dl.headers.get('content-type'), 'application/vnd.android.package-archive');
    assert.equal(dl.headers.get('x-catbox-sha256'), sha);
    assert.deepEqual(Buffer.from(await dl.arrayBuffer()), apkBytes);

    const noBuild = await fetch(`${base}/api/android/build`, { method: 'POST', headers: { 'X-Catbox': '1' } });
    assert.ok(noBuild.status === 404 || noBuild.status === 405, `不再通过客户端请求触发打包，实际 ${noBuild.status}`);
  } finally {
    box.server.closeAllConnections?.(); box.server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

test('设置页手机应用区块：只认本地现成正式包、有新版才出更新、无权限不常驻提示、旧版给下载入口', { skip: browser ? false : '这台机器没装 Playwright' }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-and-ui-'));
  const home = path.join(top, 'home');
  await mkdir(home, { recursive: true });
  await writeFile(path.join(home, 'roots.json'), '[]');
  const apkBytes = Buffer.from('PK\x03\x04ui-apk');
  const sha = createHash('sha256').update(apkBytes).digest('hex');
  await writeFile(path.join(home, 'CatBox.apk'), apkBytes);
  await writeFile(path.join(home, 'CatBox.apk.json'), JSON.stringify({
    packageName: 'local.catbox.workbench', versionCode: 300000000, versionName: '2026.12.22', sha256: sha, size: apkBytes.length, builtAt: Date.now(),
  }));

  const box = createCatbox({ home, selfDir: plat, catboxDir: path.join(top, 'nest'), agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${box.server.address().port}`;
  const page = await browser.newPage({ viewport: { width: 420, height: 800 } });
  try {
    // 1. 新版安卓壳：发现现成新版 -> 点更新直接走原生下载安装；无权限时不常驻提示
    await page.addInitScript(() => {
      window.__catboxKey = 'k-test';
      window.__calls = [];
      window.__state = { state: 'idle', progress: 0, error: '', canInstall: true };
      window.CatboxAndroid = {
        capabilities: () => JSON.stringify({ version: 2, keyed: true, methods: ['app.info', 'update.state', 'update.install', 'update.allowInstall'] }),
        callSync: (m, p, k) => {
          const j = JSON.parse(p || '{}');
          if (m === 'app.info') return JSON.stringify({ ok: true, data: { packageName: 'local.catbox.workbench', versionCode: 200000000, versionName: '2026.12.20', canInstall: true } });
          if (m === 'update.state') return JSON.stringify({ ok: true, data: window.__state });
          if (m === 'update.install') {
            window.__calls.push({ fn: 'installUpdate', url: j.url, hash: j.sha256, k });
            window.__state = { state: 'downloading', progress: 45, error: '', canInstall: true };
            window.dispatchEvent(new Event('catbox-update'));
            return JSON.stringify({ ok: true, data: true });
          }
          if (m === 'update.allowInstall') { window.__calls.push({ fn: 'allowInstall', k }); return JSON.stringify({ ok: true, data: true }); }
          return JSON.stringify({ ok: false, error: 'unknown' });
        },
      };
    });
    await page.goto(`${base}/raw/catbox/tabs/settings/index.html?id=catbox&lang=zh`);
    await page.waitForSelector('#sec-app-update:not([hidden]) button.ag-update');
    assert.match(await page.textContent('#app-update'), /有新版本/);
    await page.click('#app-update button.ag-update');
    await page.waitForFunction(() => /45%/.test(document.querySelector('#app-update')?.textContent || ''));
    const calls = await page.evaluate(() => window.__calls);
    assert.equal(calls[0].fn, 'installUpdate');
    assert.equal(calls[0].hash, sha);
    assert.equal(calls[0].k, 'k-test');

    // 切到 need_permission：仍保持干净的版本+有新版本+更新按钮，不常驻权限提示；点更新时才调 allowInstall
    await page.evaluate(() => {
      window.__state = { state: 'need_permission', progress: 100, error: '请先允许猫窝安装未知应用，再继续更新', canInstall: false };
      window.dispatchEvent(new Event('catbox-update'));
    });
    await page.waitForSelector('#app-update button.ag-update:has-text("更新")');
    assert.doesNotMatch(await page.textContent('#app-update'), /未知应用/);
    await page.click('#app-update button.ag-update:has-text("更新")');
    assert.equal((await page.evaluate(() => window.__calls)).at(-1).fn, 'allowInstall');

    // 等系统确认框时也给「重试」：确认框被系统收掉就没有结果回来
    await page.evaluate(() => {
      window.__state = { state: 'confirming', progress: 100, error: '', canInstall: true };
      window.dispatchEvent(new Event('catbox-update'));
    });
    await page.click('#app-update button:has-text("重试")', { timeout: 5000 });
    assert.equal((await page.evaluate(() => window.__calls)).at(-1).fn, 'installUpdate');

    // 2. 版本已与现成包一致（即使 stale 为 true）：仍显示「已是最新」，绝不误报
    const pageLatest = await browser.newPage({ viewport: { width: 420, height: 800 } });
    try {
      await pageLatest.addInitScript(() => {
        window.CatboxAndroid = {
          capabilities: () => JSON.stringify({ version: 2, keyed: true, methods: ['app.info', 'update.state'] }),
          callSync: m => {
            if (m === 'app.info') return JSON.stringify({ ok: true, data: { packageName: 'local.catbox.workbench', versionCode: 300000000, versionName: '2026.12.22', canInstall: true } });
            if (m === 'update.state') return JSON.stringify({ ok: true, data: { state: 'idle', progress: 0, error: '', canInstall: true } });
            return JSON.stringify({ ok: false, error: 'unknown' });
          },
        };
      });
      await pageLatest.goto(`${base}/raw/catbox/tabs/settings/index.html?id=catbox&lang=zh`);
      await pageLatest.waitForSelector('#app-update button.pickbtn:has-text("检查更新")');
      assert.match(await pageLatest.textContent('#app-update'), /已是最新/);
    } finally { await pageLatest.close(); }

    // 3. 旧版安卓壳（无 app.info 能力）：显示「下载安装包」
    const pageOld = await browser.newPage({ viewport: { width: 420, height: 800 } });
    try {
      await pageOld.addInitScript(() => {
        window.CatboxAndroid = {
          capabilities: () => JSON.stringify({ version: 2, keyed: true, methods: ['ui.toast'] }),
          callSync: () => JSON.stringify({ ok: false, error: 'unknown' }),
        };
      });
      await pageOld.goto(`${base}/raw/catbox/tabs/settings/index.html?id=catbox&lang=zh`);
      await pageOld.waitForSelector('#app-update button.ag-update:has-text("下载安装包")');
    } finally { await pageOld.close(); }
  } finally {
    await page.close();
    box.server.closeAllConnections?.(); box.server.close();
    await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

test('安卓原生、SSE 转发与打包脚本守卫', async () => {
  const manifest = await readFile(path.join(plat, 'android/AndroidManifest.xml'), 'utf8');
  for (const p of ['REQUEST_INSTALL_PACKAGES', 'CAMERA', 'ACCESS_FINE_LOCATION', 'ACCESS_COARSE_LOCATION', 'VIBRATE', 'WAKE_LOCK', 'READ_MEDIA_IMAGES', 'READ_MEDIA_VIDEO']) {
    assert.match(manifest, new RegExp(`android\\.permission\\.${p}`), `Manifest 预埋权限 ${p}`);
  }
  const mainSrc = await readFile(path.join(plat, 'android/src/local/catbox/workbench/MainActivity.java'), 'utf8');
  assert.match(mainSrc, /if \(!keyOk\(k\)\) return errRes\("unauthorized"\);[\s\S]*?case "update\.install":[\s\S]{0,200}!ours\(url\)/, 'update.install 必须验桥钥匙且只允许同源下载');
  const updSrc = await readFile(path.join(plat, 'android/src/local/catbox/workbench/Updater.java'), 'utf8');
  assert.match(updSrc, /wantHash\.equals\(gotHash\)/, '必须校验 SHA-256');
  assert.match(updSrc, /ctx\.getPackageName\(\)\.equals\(info\.packageName\)/, '必须校验包名匹配');
  assert.match(updSrc, /getPackageInstaller\(\)/, '必须走系统 PackageInstaller');
  // 安装结果只从系统手里收：导出的主界面谁都能发 Intent 进来，收了就能借猫窝的身份打开 .Pair 配上假电脑
  assert.match(updSrc, /new Intent\(ctx, InstallResult\.class\)/, 'FLAG_MUTABLE PendingIntent 必须使用显式 Intent');
  assert.match(updSrc, /PendingIntent\.getBroadcast\(/);
  assert.match(manifest, /<receiver android:name="\.InstallResult" android:exported="false" \/>/);
  assert.doesNotMatch(mainSrc, /onInstallResult|INSTALL_RESULT/, '主界面不收安装结果');
  assert.match(updSrc, /void onInstallResult\(Intent intent\) \{\s*if \([^\n]*EXTRA_SESSION_ID[^\n]*!= session\) return;/, '只认自己这次的安装会话');
  assert.match(updSrc, /getSessionInfo\(session\) == null/, '回到前台时会话没了要复位');
  assert.match(updSrc, /if \(busy && !"confirming"\.equals\(state\)\) return;/, '等确认时能重试');

  const srvSrc = await readFile(path.join(plat, 'server.mjs'), 'utf8');
  const shellSrc = await readFile(path.join(plat, 'web/shell.js'), 'utf8');
  const m = /const TOPICS = \[([^\]]+)\]/.exec(shellSrc);
  assert.ok(m, 'web/shell.js 应声明 TOPICS');
  const topics = new Set([...m[1].matchAll(/'([^']+)'/g)].map(x => x[1]));
  const emitted = new Set([...srvSrc.matchAll(/events\.emit\(\s*'([^']+)'/g)].map(x => x[1]));
  const missing = [...emitted].filter(t => !topics.has(t));
  assert.deepEqual(missing, [], `shell.js 的 TOPICS 漏了事件转发：${missing.join(', ')}`);

  const shSrc = await readFile(path.join(plat, 'scripts/build-android.sh'), 'utf8');
  assert.match(shSrc, /androidSrcStamp\(/, 'build-android.sh 应写入并比对 srcStamp');
  assert.match(shSrc, /reuse_ok/, '源码未变时复用现成 APK，不重复打包');
});

test('没有签名钥匙的电脑不自动打包：每次临时钥匙签出来的手机装不上', { skip: process.platform === 'win32' ? 'Windows 不打安卓包' : false }, async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-and-key-'));
  try {
    const selfDir = path.join(top, 'platform'), home = path.join(top, 'home'), sdk = path.join(top, 'sdk'), env = { ANDROID_HOME: sdk };
    for (const d of [path.join(selfDir, 'scripts'), home, path.join(sdk, 'build-tools'), path.join(sdk, 'platforms')]) await mkdir(d, { recursive: true });
    await writeFile(path.join(selfDir, 'scripts/build-android.sh'), '');
    assert.equal(canBuildAndroid({ selfDir, home, env }), false);
    await writeFile(path.join(home, 'android.keystore'), 'k');
    assert.equal(canBuildAndroid({ selfDir, home, env }), false, '有钥匙没口令');
    await writeFile(path.join(home, 'android-keystore.pass'), 'x');
    assert.equal(canBuildAndroid({ selfDir, home, env }), true);
  } finally { await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
});
