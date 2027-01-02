// 安卓 App 无线原地更新：
// 电脑本地在源码变动后（合回 main、主服务启动、或手动 build-android.sh）产出正式签名的 runtime/CatBox.apk 与 CatBox.apk.json；
// 客户端只读 GET /api/android/update 检查现成 APK 是否比手机更新，有新版直接经 GET /api/android/apk 下载校验并原地安装，不在客户端请求时临时打包。
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createReadStream, existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { IS_WIN, stopTree, shellArgv, withPath } from '../lib/os.mjs';
import { sendFile } from '../lib/send-file.mjs';

const PKG = 'local.catbox.workbench';

// 计算安卓客户端源码指纹（android/、logo.svg、build-android.sh）：源码没变时不重复打包、不平白涨 versionCode
export function androidSrcStamp(selfDir) {
  const h = createHash('sha256');
  const addFile = abs => {
    try {
      const rel = path.relative(selfDir, abs).replace(/\\/g, '/');
      h.update(rel); h.update('\0'); h.update(readFileSync(abs)); h.update('\0');
    } catch { /* 文件不存在就跳过 */ }
  };
  const walk = dir => {
    let list; try { list = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of list.sort((a, b) => a.name.localeCompare(b.name))) {
      if (e.name.startsWith('.') || e.name === 'build') continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p); else if (e.isFile()) addFile(p);
    }
  };
  walk(path.join(selfDir, 'android'));
  addFile(path.join(selfDir, 'web', 'logo.svg'));
  addFile(path.join(selfDir, 'scripts', 'build-android.sh'));
  return h.digest('hex').slice(0, 16);
}

// 检查本机是否具备打包正式 APK 的条件（非 Windows、有 Android SDK 和构建脚本、有固定的签名钥匙和口令；没有钥匙时每次临时签的，手机装不上）
export function canBuildAndroid({ selfDir, home, env = process.env }) {
  if (IS_WIN) return false;
  if (!existsSync(path.join(selfDir, 'scripts', 'build-android.sh'))) return false;
  const sdk = env.ANDROID_HOME || '/opt/homebrew/share/android-commandlinetools';
  if (!existsSync(path.join(sdk, 'build-tools')) || !existsSync(path.join(sdk, 'platforms'))) return false;
  const repoKs = path.basename(selfDir) === 'platform' && existsSync(path.join(path.dirname(selfDir), 'signing', 'android.keystore'));
  const homeKs = existsSync(path.join(home, 'android.keystore'));
  return (repoKs || homeKs) && !!(env.CATBOX_ANDROID_KEYSTORE_PASS || existsSync(path.join(home, 'android-keystore.pass')));
}

const fileSha256 = file => new Promise((resolve, reject) => {
  const h = createHash('sha256'), s = createReadStream(file);
  s.on('data', d => h.update(d));
  s.on('end', () => resolve(h.digest('hex')));
  s.on('error', reject);
});

export function createAndroidUpdate({ selfDir, home, onChange = null, runBuild = null, checkCanBuild = null }) {
  const apkFile = path.join(home, 'CatBox.apk');
  const metaFile = `${apkFile}.json`;
  let building = false;
  let cachedHash = { mtimeMs: 0, size: 0, sha256: '' };

  async function readMeta() {
    let st;
    try { st = statSync(apkFile); } catch { return null; }
    if (!st.isFile() || st.size <= 0) return null;
    let j = null;
    try { j = JSON.parse(await readFile(metaFile, 'utf8')); } catch { /* 没元数据文件时现场算 */ }
    let sha256 = typeof j?.sha256 === 'string' && /^[0-9a-f]{64}$/i.test(j.sha256) && j.size === st.size ? j.sha256.toLowerCase() : '';
    if (!sha256) {
      if (cachedHash.mtimeMs === st.mtimeMs && cachedHash.size === st.size && cachedHash.sha256) sha256 = cachedHash.sha256;
      else {
        sha256 = await fileSha256(apkFile);
        cachedHash = { mtimeMs: st.mtimeMs, size: st.size, sha256 };
      }
    }
    return {
      packageName: String(j?.packageName || PKG),
      versionCode: Number(j?.versionCode) || Math.floor(st.mtimeMs / 10000),
      versionName: String(j?.versionName || new Date(st.mtimeMs).toISOString().slice(0, 10).replace(/-/g, '.')),
      sha256,
      size: st.size,
      builtAt: Number(j?.builtAt) || Math.floor(st.mtimeMs),
      srcStamp: typeof j?.srcStamp === 'string' ? j.srcStamp : '',
    };
  }

  async function status() {
    const srcStamp = androidSrcStamp(selfDir);
    const meta = await readMeta();
    const ready = !!(meta && meta.packageName === PKG);
    return {
      ready,
      packageName: meta?.packageName || PKG,
      versionCode: ready ? meta.versionCode : 0,
      versionName: ready ? meta.versionName : '',
      sha256: ready ? meta.sha256 : '',
      size: ready ? meta.size : 0,
      builtAt: ready ? meta.builtAt : 0,
      srcStamp: ready ? meta.srcStamp : '',
      stale: !ready || !meta.srcStamp || meta.srcStamp !== srcStamp,
    };
  }

  function defaultRunBuild() {
    return new Promise((resolve, reject) => {
      const script = path.join(selfDir, 'scripts', 'build-android.sh');
      const [sh, ...shFlags] = shellArgv();
      const p = spawn(sh, [...shFlags, '"$1" --apk-only "$2"', '_', script, apkFile], {
        cwd: path.dirname(selfDir),
        env: { ...withPath(process.env), CATBOX_HOME: home },
        stdio: ['ignore', 'pipe', 'pipe'],
        detached: !IS_WIN,
      });
      const out = [];
      const push = d => out.push(d);
      p.stdout.on('data', push);
      p.stderr.on('data', push);
      let late = false;
      const timer = setTimeout(() => { late = true; void stopTree(p.pid).then(() => reject(new Error('打包超时，请稍后再试'))); }, 120000);
      timer.unref?.();
      p.on('error', e => { clearTimeout(timer); reject(e); });
      p.on('close', code => {
        clearTimeout(timer);
        if (late) return;   // 是超时收掉的：等整组收完由上面报
        if (code === 0) resolve();
        else {
          const text = Buffer.concat(out).toString('utf8').trim();
          const line = text.split('\n').filter(Boolean).slice(-1)[0] || '';
          reject(new Error(/口令/.test(line) ? '缺少安卓签名钥匙口令' : '安卓安装包打包失败'));
        }
      });
    });
  }

  // 本地按需同步最新正式 APK：只在源码指纹变化且本机具备打包环境时打包；没改动直接跳过
  async function ensureBuilt() {
    if (building) return { built: false, skipped: 'building' };
    building = true;
    try {
      const st = await status();
      if (!st.stale) return { built: false, skipped: 'up-to-date' };
      const canBuild = checkCanBuild ? !!checkCanBuild() : canBuildAndroid({ selfDir, home });
      if (!canBuild) return { built: false, skipped: 'no-env' };
      const stamp = androidSrcStamp(selfDir);
      await (runBuild ? runBuild(apkFile) : defaultRunBuild());
      const meta = await readMeta();
      if (meta && meta.srcStamp !== stamp) await writeFile(metaFile, `${JSON.stringify({ ...meta, srcStamp: stamp }, null, 2)}\n`).catch(() => {});
      onChange?.();
      return { built: true, versionCode: meta?.versionCode || 0 };
    } finally {
      building = false;
    }
  }

  async function streamApk(req, res, send) {
    const meta = await readMeta();
    if (!meta || meta.packageName !== PKG) { send(404, { error: '还没有可下载的安卓安装包' }); return; }
    const headers = {
      'Content-Type': 'application/vnd.android.package-archive',
      'Content-Length': String(meta.size),
      'Content-Disposition': 'attachment; filename="CatBox.apk"',
      'X-Catbox-Sha256': meta.sha256,
      'Cache-Control': 'no-store',
    };
    if (req.method === 'HEAD' || req.isHead) { res.writeHead(200, headers); res.end(); return; }
    // 只发到说好的长度：下载途中换了新包也不多发
    sendFile(res, apkFile, { headers, end: meta.size - 1, onMissing: () => send(500, { error: '服务出错了' }) });
  }

  return { status, ensureBuilt, streamApk, apkFile, metaFile };
}
