// 安卓本地素材桥（local.*）：Range 解析、相册登记/权限上限/按电脑隔离、后台断点续传、计费网控制、缓存 LRU 淘汰（不动相册）及安全边界
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { exe, jdkBin, noJdk } from './_jdk.mjs';

const plat = path.dirname(import.meta.dirname);
const java = f => path.join(plat, 'android/src/local/catbox/workbench', f);
const skip = noJdk;

let dir = '', outDir = '', srv, base = '';
const payloads = new Map();
const reqLog = [];
let cutOnce = true, swapped = false;

before(async () => {
  if (skip) return;
  dir = await mkdtemp(path.join(tmpdir(), 'catbox-local-media-'));
  outDir = path.join(dir, 'out');
  await mkdir(outDir, { recursive: true });
  const c = spawnSync(path.join(jdkBin, exe('javac')), [
    '-encoding', 'UTF-8', '-nowarn', '-d', outDir,
    java('LocalMediaEngine.java'),
    path.join(import.meta.dirname, 'fixtures/android-local-media/RunLocal.java'),
  ], { encoding: 'utf8' });
  assert.equal(c.status, 0, c.stderr);

  for (const name of ['/clip1', '/cut', '/clip3', '/swap']) payloads.set(name, randomBytes(300 * 1024));
  srv = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    reqLog.push({ path: u.pathname, range: req.headers.range || '', ifRange: req.headers['if-range'] || '' });
    if (u.pathname === '/auth') { res.writeHead(403); return res.end('forbidden'); }
    if (u.pathname === '/redir') { res.writeHead(302, { Location: '/elsewhere' }); return res.end(); }
    if (u.pathname === '/elsewhere') { res.writeHead(200); return res.end('leaked'); }
    const buf = payloads.get(u.pathname);
    if (!buf) { res.writeHead(404); return res.end(); }
    // 下到一半电脑上的文件换成一样大的另一个；这台假电脑不认 If-Range，照样回 206
    if (u.pathname === '/swap' && !req.headers.range && !swapped) {
      swapped = true;
      res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': String(buf.length), ETag: '"swap-v1"', 'Accept-Ranges': 'bytes' });
      res.write(buf.subarray(0, 128 * 1024));
      payloads.set('/swap', randomBytes(buf.length));
      return void setImmediate(() => res.socket.destroy());
    }
    const etag = `"${u.pathname.slice(1)}-${u.pathname === '/swap' ? 'v2' : 'v1'}"`;
    if (u.pathname === '/cut' && cutOnce) {
      cutOnce = false;
      res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': String(buf.length), ETag: etag, 'Accept-Ranges': 'bytes' });
      res.write(buf.subarray(0, 128 * 1024));
      return void setImmediate(() => res.socket.destroy());
    }
    const m = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || '');
    if (m) {
      const start = Number(m[1]);
      const end = m[2] ? Math.min(Number(m[2]), buf.length - 1) : buf.length - 1;
      if (start >= buf.length || end < start) { res.writeHead(416, { 'Content-Range': `bytes */${buf.length}` }); return res.end(); }
      const slice = buf.subarray(start, end + 1);
      res.writeHead(206, {
        'Content-Type': 'video/mp4',
        'Content-Range': `bytes ${start}-${end}/${buf.length}`,
        'Content-Length': String(slice.length),
        ETag: etag,
        'Accept-Ranges': 'bytes',
      });
      return res.end(slice);
    }
    res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': String(buf.length), ETag: etag, 'Accept-Ranges': 'bytes' });
    res.end(buf);
  });
  await new Promise(ok => srv.listen(0, '127.0.0.1', ok));
  base = `http://127.0.0.1:${srv.address().port}`;
});

after(async () => {
  srv?.closeAllConnections();
  srv?.close();
  if (dir) await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});

async function runJava(...args) {
  const p = spawn(path.join(jdkBin, exe('java')), ['-cp', outDir, 'local.catbox.workbench.RunLocal', ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '', err = '';
  p.stdout.setEncoding('utf8').on('data', d => { out += d; });
  p.stderr.setEncoding('utf8').on('data', d => { err += d; });
  const timer = setTimeout(() => p.kill('SIGKILL'), 20000);
  try {
    const code = await new Promise((ok, no) => { p.on('close', ok); p.on('error', no); });
    assert.equal(code, 0, err || out);
    assert.equal(out.trim(), 'ok');
  } finally {
    clearTimeout(timer);
    if (p.exitCode === null) p.kill('SIGKILL');
  }
}

test('HTTP Range 解析与定长流（含越界 416、后缀 Range、多段回退 200 与底层句柄关闭）', { skip }, async () => {
  await runJava('range');
});

test('相册原片登记：按电脑隔离、共享 URI 退还时机、系统权限上限按最久未用淘汰', { skip }, async () => {
  const cacheDir = path.join(dir, 'gal');
  await mkdir(cacheDir, { recursive: true });
  await runJava('gallery', cacheDir);
});

test('电脑小版本后台下载：计费网暂停、断点续传 206、不跟随跳转、LRU 淘汰绝不动相册', { skip }, async () => {
  reqLog.length = 0;
  cutOnce = true;
  const cacheDir = path.join(dir, 'dl');
  await mkdir(cacheDir, { recursive: true });
  await runJava('fetch', cacheDir, base);
  const cutReqs = reqLog.filter(r => r.path === '/cut');
  assert.equal(cutReqs.length, 2, '断线后应发第二次续传请求');
  assert.equal(cutReqs[0].range, '');
  assert.match(cutReqs[1].range, /^bytes=\d+-$/, '第二次请求应带 Range 续传');
  assert.equal(cutReqs[1].ifRange, '"cut-v1"', '续传应带 If-Range 校验');
  assert.equal(reqLog.some(r => r.path === '/elsewhere'), false, '302 不得跟随跳转');
});

test('通用桥、拦截器、上传权限守护与 Service Worker 安全约束', () => {
  const main = readFileSync(java('MainActivity.java'), 'utf8');
  const uploads = readFileSync(java('Uploads.java'), 'utf8');
  const local = readFileSync(java('LocalMedia.java'), 'utf8');
  const sw = readFileSync(path.join(plat, 'web/sw.js'), 'utf8');

  for (const m of ['local.keep', 'local.open', 'local.drop', 'local.fetch', 'local.cancel', 'local.list', 'local.net']) {
    assert.ok(main.includes(`"${m}"`), `BRIDGE_METHODS 应声明 ${m}`);
  }
  assert.match(main, /local\.fetch[\s\S]*?!ours\(url\) \|\| activeUrl == null \|\| !sameSite\(u, Uri\.parse\(activeUrl\)\)/, 'local.fetch 只认当前这台电脑的同源地址');
  assert.match(main, /shouldInterceptRequest[\s\S]*?interceptLocalMedia/);
  assert.match(main, /ServiceWorkerController\.getInstance\(\)\.setServiceWorkerClient/);
  assert.match(main, /ServiceWorkerController\.getInstance\(\)\.setServiceWorkerClient\(null\)/, 'onDestroy 必须解绑 ServiceWorkerClient 防 Activity 泄漏');
  assert.match(main, /LocalMedia\.get\(this\)\.dropHost\(id\)/, '移除电脑时同步清理本地素材');
  assert.match(uploads, /UriGuard g = uriGuard;\s*if \(g != null && g\.inUse\(uri\)\) return;/, '上传清单过期清理不撤掉本地素材还在用的长期权限');
  assert.doesNotMatch(local, /put\("cookie"/i, '凭据不落盘');
  assert.match(sw, /_catbox_local/, 'Service Worker 跳过本地素材拦截路径');
});
