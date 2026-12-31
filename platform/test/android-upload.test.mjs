// 安卓原生上传：传输、清理、重试的那一层（UploadEngine）和 accept 分类（FileAccept）用本机 JDK 编出来对着假电脑跑；
// 服务、清单、通用桥和选文件界面要真机或模拟器，这里只守住源码里的关键约束
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { exe, jdkBin, noJdk } from './_jdk.mjs';

const plat = path.dirname(import.meta.dirname);
const java = f => path.join(plat, 'android/src/local/catbox/workbench', f);
const skip = noJdk;

let dir = '', srv, base = '', small = '', big = '';
const log = [];                 // 假电脑收到的：{ path, q, headers, size, data }
const plan = new Map();         // 路径 → 依次怎么回

before(async () => {
  if (skip) return;
  dir = await mkdtemp(path.join(tmpdir(), 'catbox-upload-'));
  const c = spawnSync(path.join(jdkBin, exe('javac')), ['-encoding', 'UTF-8', '-nowarn', '-d', path.join(dir, 'out'), java('UploadEngine.java'), java('FileAccept.java'), path.join(import.meta.dirname, 'fixtures/android-upload/Run.java')], { encoding: 'utf8' });
  assert.equal(c.status, 0, c.stderr);
  small = path.join(dir, 'small.bin'); big = path.join(dir, 'big.bin');
  await writeFile(small, randomBytes(300 * 1024));
  await writeFile(big, Buffer.alloc(40 * 1024 * 1024, 7));
  srv = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x'), step = plan.get(u.pathname)?.shift() || 'ok';
    const got = { path: u.pathname, q: u.searchParams, headers: req.headers, size: 0, chunks: [] };
    log.push(got);
    if (step === 'hang') return;                                   // 一个字节也不读
    if (step === 'cut') return void req.once('data', () => req.socket.destroy());
    req.on('data', d => { got.size += d.length; got.chunks.push(d); });
    req.on('error', () => {});
    req.on('end', () => {
      if (typeof step === 'number') { res.writeHead(step, step === 302 ? { Location: '/elsewhere' } : {}); return res.end(JSON.stringify({ error: `code ${step}` })); }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ name: u.searchParams.get('name') || '' }));
    });
  });
  await new Promise(ok => srv.listen(0, '127.0.0.1', ok));
  base = `http://127.0.0.1:${srv.address().port}`;
});
after(async () => { srv?.closeAllConnections(); srv?.close(); if (dir) await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); });

async function run(args) {
  const p = spawn(path.join(jdkBin, exe('java')), ['-Dsun.net.http.allowRestrictedHeaders=true', '-cp', path.join(dir, 'out'), 'local.catbox.workbench.Run', ...args.map(String)], { stdio: ['ignore', 'pipe', 'inherit'] });
  let out = ''; p.stdout.setEncoding('utf8').on('data', d => { out += d; });
  try { await new Promise((ok, no) => { p.on('close', ok); p.on('error', no); }); } finally { p.kill(); }
  return out.trim().split(/\r?\n/);
}
async function upload(steps, { file = small, giveUp = 60000, cancelAt = -1, max = 5, origins = '', url, drop = true, more = [] } = {}) {
  log.length = 0; plan.clear(); plan.set('/up', [...steps]);
  const out = await run(['file', file, url || `${base}/up?name=a.mp4&up={nonce}`, drop ? `${base}/drop?drop={nonce}` : '', origins, giveUp, cancelAt, max, ...more]);
  return { out, end: out.at(-1), ups: log.filter(x => x.path === '/up'), drops: log.filter(x => x.path === '/drop').map(x => x.q.get('drop')) };
}

test('传成：原始字节、请求头和一次性编号照给，回的内容带回来，不多发清理', { skip }, async () => {
  const { end, ups, drops } = await upload([]);
  assert.equal(end, 'end done error= drops=0 body={"name":"a.mp4"}');
  assert.deepEqual(Buffer.concat(ups[0].chunks), readFileSync(small));
  assert.match(ups[0].q.get('up'), /^[0-9a-f]{32}$/);
  assert.equal(ups[0].headers['x-nonce'], ups[0].q.get('up'));
  assert.equal(ups[0].headers['x-test'], '1');
  assert.equal(ups[0].headers.origin, base);
  assert.equal(ups[0].headers['content-length'], String(300 * 1024));
  assert.deepEqual(drops, []);
});

test('传到一半断了、电脑回 5xx：先告诉电脑别留那一份，换个编号从头传', { skip }, async () => {
  for (const [step, why] of [['cut', 'network 0'], [503, 'http 503']]) {
    const { out, end, ups, drops } = await upload([step], { file: step === 'cut' ? big : small });
    assert.equal(out[0], `attempt 1 waiting ${why}`);
    assert.match(end, /^end done .*drops=0/);
    assert.notEqual(ups[0].q.get('up'), ups[1].q.get('up'));
    assert.deepEqual(drops, [ups[0].q.get('up')]);
  }
});

test('电脑明说不收（4xx、跳转）：不重试、不跟着跳；没配对算 auth', { skip }, async () => {
  for (const [code, why] of [[400, 'http'], [403, 'auth'], [302, 'http']]) {
    const { end, ups } = await upload([code]);
    assert.match(end, new RegExp(`^end failed error=${why} drops=0`), String(code));
    assert.equal(ups.length, 1);
    assert.equal(log.some(x => x.path === '/elsewhere'), false);
  }
});

test('取消传到一半的：停下并清理那一份', { skip }, async () => {
  const { end, ups, drops } = await upload([], { file: big, cancelAt: 1024 * 1024 });
  assert.match(end, /^end cancelled /);
  assert.equal(ups.length, 1);
  assert.ok(ups[0].size < 40 * 1024 * 1024);
  assert.deepEqual(drops, [ups[0].q.get('up')]);
});

test('传到一半取消又马上重试：旧那次的结局不算，照新的一次从头传，半截的清掉', { skip }, async () => {
  const { out, end, ups, drops } = await upload([], { file: big, cancelAt: 1024 * 1024, more: ['retry'] });
  assert.equal(out[0], 'attempt 1 queued  0');
  assert.match(end, /^end done .*drops=0/);
  assert.equal(ups.length, 2);
  assert.deepEqual(drops, [ups[0].q.get('up')]);
});

test('整个发完电脑还一直回 5xx：传够 8 遍就算失败，不无限重发', { skip }, async () => {
  const { end, ups } = await upload(Array(20).fill(500), { max: 20 });
  assert.match(end, /^end failed error=http /);
  assert.equal(ups.length, 8);
});

test('这台电脑的一个地址连不上：换下一个地址接着传', { skip }, async () => {
  const { out, end } = await upload([], { origins: `http://127.0.0.1:1,${base}`, drop: false });
  assert.equal(out[0], 'attempt 1 waiting network 0');
  assert.match(end, /^end done /);
});

test('电脑不读了（网络悄悄断了）：自己发现、断开；超过放弃时间算失败', { skip }, async () => {
  const { end } = await upload(['hang'], { file: big, giveUp: 0 });
  assert.match(end, /^end failed error=stalled /);
});

test('一直连不上：超过放弃时间算 network，清理请求欠着；文件没了算 file', { skip }, async () => {
  const dead = await upload([], { url: 'http://127.0.0.1:1/up?up={nonce}', origins: 'http://127.0.0.1:1', giveUp: 0 });
  assert.equal(dead.end, 'end failed error=network drops=1 body=');
  const grew = await upload([], { more: ['grew'] });
  assert.match(grew.end, /^end failed error=file /, '传着传着文件变大了：直接算文件问题');
  const gone = await upload([], { file: path.join(dir, 'nothing') });
  assert.equal(gone.end, 'end failed error=file drops=0 body=');
  assert.equal(gone.ups.length, 0);
});

test('页面带不了凭据、来源这些请求头，也塞不进换行', { skip }, async () => {
  assert.deepEqual(await run(['header', 'X-Cupcat', '1', 'Content-Type', 'application/octet-stream', 'Cookie', 'a=b', 'Host', 'x', 'origin', 'x', 'Content-Length', '1', 'X-A', 'a\\nB: c', 'X A', '1']),
    ['X-Cupcat=true', 'Content-Type=true', 'Cookie=false', 'Host=false', 'origin=false', 'Content-Length=false', 'X-A=false', 'X A=false']);
});

test('accept 分类：只要图片视频的走照片选择器（只要一类时带类型），别的把类型清单带给文件管理器', { skip }, async () => {
  assert.deepEqual(await run(['accept', 'image/*', 'video/* image/*', '.mp4', 'video/*,audio/*', 'audio/* .pdf', '.xyz video/*', '']), [
    'media=true other=false any=false image=true picker=image/* mimes=[image/*]',
    'media=true other=false any=false image=true picker=null mimes=[video/*, image/*]',
    'media=true other=false any=false image=false picker=video/mp4 mimes=[video/mp4]',
    'media=true other=true any=false image=false picker=video/* mimes=[video/*, audio/*]',
    'media=false other=true any=false image=false picker=null mimes=[audio/*, application/pdf]',
    'media=true other=true any=true image=true picker=video/* mimes=[]',
    'media=false other=true any=true image=true picker=null mimes=[]',
  ]);
});

test('通用桥和清单：上传要钥匙、只认选文件交出来的那些、只往当前这台电脑的地址传；前台服务按数据传输声明', () => {
  const main = readFileSync(java('MainActivity.java'), 'utf8'), manifest = readFileSync(path.join(plat, 'android/AndroidManifest.xml'), 'utf8');
  assert.match(main, /!ours\(url\) \|\| activeUrl == null \|\| !sameSite\(u, Uri\.parse\(activeUrl\)\)/);
  assert.match(main, /source = picked\.get\(it\.optString\("ref"\)\)/);
  assert.match(main, /if \(!host\.equals\(pickedBy\.get\(it\.optString\("ref"\)\)\)\) source = null/, '换了电脑的页面拿不到之前选的文件');
  assert.doesNotMatch(readFileSync(java('Uploads.java'), 'utf8'), /put\("cookie"/i, '凭据不落盘');
  assert.match(manifest, /FOREGROUND_SERVICE_DATA_SYNC/);
  assert.match(manifest, /\.UploadService"[^>]*android:exported="false"[^>]*foregroundServiceType="dataSync"/);
  assert.match(main, /ACTION_PICK_IMAGES/);
  assert.match(main, /if \(!accept\.other && \(cam == null \|\| many\)\) \{ openPhotos\(accept, many\); return true; \}/, '只要图片视频、能多选的直接开照片选择器，给了相机权限也不先问');
  assert.match(main, /EXTRA_MIME_TYPES, accept\.mimes/);
  // 收尾通知：回到猫窝就收掉「传完了」「存好了」；没传上、没存上的是另一条，留着
  assert.match(main, /void onResume\(\) \{[^}]*UploadService\.seen\(this\); SaveService\.seen\(this\);/);
  for (const f of ['UploadService.java', 'SaveService.java']) {
    const src = readFileSync(java(f), 'utf8');
    assert.match(src, /static void seen\(Context c\) \{[^}]*\.cancel\(ID_END\); \}/, f); assert.match(src, /\? ID_END : ID_BAD/, f);
  }
});

test('上传清单：重开后接着传、按电脑分、取消与清理、到期、凭据不落盘', { skip: skip || (process.platform === 'win32' ? 'Windows 上 Java 的 renameTo 不盖已有文件，跟安卓不一样' : false) }, async () => {
  const stubs = path.join(import.meta.dirname, 'fixtures/android-upload/stubs'), out = path.join(dir, 'list-out'), files = path.join(dir, 'list');
  await mkdir(files, { recursive: true });
  const sources = (await readdir(stubs, { recursive: true })).filter(f => f.endsWith('.java')).map(f => path.join(stubs, f));
  const c = spawnSync(path.join(jdkBin, exe('javac')), ['-encoding', 'UTF-8', '-nowarn', '-d', out, java('UploadEngine.java'), java('Uploads.java'), ...sources, path.join(import.meta.dirname, 'fixtures/android-upload/RunUploads.java')], { encoding: 'utf8' });
  assert.equal(c.status, 0, c.stderr);
  const r = spawnSync(path.join(jdkBin, exe('java')), ['-cp', out, 'local.catbox.workbench.RunUploads', files], { encoding: 'utf8' });
  assert.equal(r.stdout.trim(), 'ok', r.stderr);
});
