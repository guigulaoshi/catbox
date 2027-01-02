// 安卓「存到手机」（Saver.java）：同名不同内容都留着、真重复才跳过、断线不丢旧的、同一来源重新导出的成片才换掉上一版。
// 用 JDK 配一份假的媒体库真跑 save()；名字从 /term/api/agent/image、/api/file/read?raw=1 的响应头认。
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createAgentHost } from '../lib/agent/host.mjs';
import { createCatbox } from '../server.mjs';
import { exe, jdkBin, noJdk } from './_jdk.mjs';

const plat = path.dirname(import.meta.dirname);
const skip = noJdk;
const png = s => `data:image/png;base64,${Buffer.from(s).toString('base64')}`;
let dir = '', srv, base = '';
const film = { body: 'v1', cut: false };
// 进度那两条用 ?gate 取：Java 每报一次进度才发下一块，机器忙也不会几块并成一次
let nextChunk = () => {};
const gated = (r, chunk, count) => { let i = 0; nextChunk = () => { if (r.writableEnded) return; if (i++ < count) r.write(chunk); else r.end(); }; r.flushHeaders(); };

before(async () => {
  if (skip) return;
  dir = await mkdtemp(path.join(tmpdir(), 'catbox-saver-'));
  const stubs = await readFile(path.join(import.meta.dirname, 'fixtures/android-saver/stubs.txt'), 'utf8');
  const files = [];
  for (const part of stubs.split(/^\/\/ file: /m).slice(1)) {
    const nl = part.indexOf('\n'), f = path.join(dir, 'src', part.slice(0, nl).trim());
    await mkdir(path.dirname(f), { recursive: true }); await writeFile(f, part.slice(nl + 1)); files.push(f);
  }
  for (const name of ['Saver.java', 'Look.java']) { const f = path.join(dir, 'src/local/catbox/workbench', name); await cp(path.join(plat, 'android/src/local/catbox/workbench', name), f); files.push(f); }
  const c = spawnSync(path.join(jdkBin, exe('javac')), ['-encoding', 'UTF-8', '-nowarn', '-d', path.join(dir, 'out'), ...files], { encoding: 'utf8' });
  assert.equal(c.status, 0, c.stderr);
  srv = http.createServer((q, r) => {
    const u = new URL(q.url, 'http://x');
    if (u.pathname === '/edit/film.mp4') {
      r.writeHead(200, { 'Content-Type': 'video/mp4', ...(film.cut ? {} : { 'Content-Length': Buffer.byteLength(film.body) }) });
      r.write(film.body);
      if (film.cut) return setImmediate(() => r.destroy());
      const next = u.searchParams.get('next'); if (next) film.body = next;
      return r.end();
    }
    if (u.pathname === '/image') { r.writeHead(200, { 'Content-Type': 'image/png', ...(u.searchParams.has('name') ? { 'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(u.searchParams.get('name'))}` } : {}) }); return r.end(u.searchParams.get('body')); }
    if (u.pathname === '/read') { r.writeHead(200, { 'Content-Type': 'video/mp4' }); return r.end(u.searchParams.get('path')); }
    if (u.pathname === '/octet/clip.mp4') { r.writeHead(200, { 'Content-Type': 'application/octet-stream' }); return r.end('mp4-bytes'); }
    if (u.pathname === '/octet/photo.webp') { r.writeHead(200, { 'Content-Type': 'application/octet-stream' }); return r.end('webp-bytes'); }
    if (u.pathname === '/typed/clip') { r.writeHead(200, { 'Content-Type': 'video/mp4; charset=binary' }); return r.end('mp4-typed'); }
    if (u.pathname === '/progress/known.mp4') {
      const chunk = Buffer.alloc(128 * 1024, 0x41);
      const count = 8;
      r.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': chunk.length * count });
      if (u.searchParams.has('gate')) return gated(r, chunk, count);
      let i = 0;
      const send = () => {
        if (i++ < count) { r.write(chunk); setTimeout(send, 15); }
        else r.end();
      };
      return send();
    }
    if (u.pathname === '/hang.mp4') return;   // 连上了一直不回话
    if (u.pathname === '/progress/unknown.mp4') {
      const chunk = Buffer.alloc(64 * 1024, 0x42);
      const count = 3;
      r.writeHead(200, { 'Content-Type': 'video/mp4' });
      if (u.searchParams.has('gate')) return gated(r, chunk, count);
      let i = 0;
      const send = () => {
        if (i++ < count) { r.write(chunk); setTimeout(send, 230); }
        else r.end();
      };
      return send();
    }
    if (u.pathname === '/redirect') {
      const to = u.searchParams.get('to');
      r.writeHead(302, { Location: to === 'other' ? `http://localhost:${srv.address().port}/cookie` : to === 'loop' ? q.url : '/cookie' });
      return r.end();
    }
    if (u.pathname === '/cookie') { r.writeHead(200, { 'Content-Type': 'image/png' }); return r.end(q.headers.cookie || 'none'); }
    if (u.pathname === '/cut') film.cut = true;
    r.writeHead(404); r.end();
  });
  await new Promise(ok => srv.listen(0, '127.0.0.1', ok));
  base = `http://127.0.0.1:${srv.address().port}`;
});
after(async () => { srv?.closeAllConnections(); srv?.close(); if (dir) await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); });

const save = async (...urls) => {
  const p = spawn(path.join(jdkBin, exe('java')), ['-cp', path.join(dir, 'out'), 'local.catbox.workbench.Run', ...urls], { stdio: ['ignore', 'pipe', 'inherit'] });
  let out = '', seen = 0;
  p.stdout.setEncoding('utf8').on('data', d => {
    out += d;
    // 「@」开头的是进度，一行放一块；每行隔多久（进度按时间节流的那条要隔过节流时间）照地址里的 gate
    for (const n = out.split('\n').slice(0, -1).filter(l => l.startsWith('@')).length; seen < n; seen++) { const wait = Number(/[?&]gate=(\d+)/.exec(urls.at(-1))?.[1] || 0), go = nextChunk; setTimeout(go, wait); }
  });
  try { await new Promise((ok, no) => { p.on('close', ok); p.on('error', no); }); } finally { p.kill(); }
  return out.trim().split(/\r?\n/).filter(l => !l.startsWith('@'));
};

test('同名不同内容两份都在；同名同大小不同内容也两份都在；内容一样的才说已有', { skip }, async () => {
  const got = await save(png('one'), png('three!'), png('two'), png('two'), png('one'));
  assert.deepEqual(got, [
    '存了 downloadfile.png → downloadfile.png=one',
    '存了 downloadfile (1).png → downloadfile.png=one | downloadfile (1).png=three!',
    '存了 downloadfile (2).png → downloadfile.png=one | downloadfile (1).png=three! | downloadfile (2).png=two',
    '已有 downloadfile (2).png → downloadfile.png=one | downloadfile (1).png=three! | downloadfile (2).png=two',
    '已有 downloadfile.png → downloadfile.png=one | downloadfile (1).png=three! | downloadfile (2).png=two',
  ]);
});

test('响应头里的名字（inline; filename*=）认得，带空格和中文；没给名字的照地址起', { skip }, async () => {
  const got = await save(`${base}/image?body=a&name=${encodeURIComponent('小猫 图.png')}`, `${base}/image?body=b`);
  assert.deepEqual(got, ['存了 小猫 图.png → 小猫 图.png=a', '存了 image.png → 小猫 图.png=a | image.png=b']);
});

test('同一个地址重新导出的成片换掉上一版，新的存完才删旧的；没变的说已有', { skip }, async () => {
  Object.assign(film, { body: 'v1', cut: false });
  const got = await save(`${base}/edit/film.mp4?download=1`, `${base}/edit/film.mp4?download=1&t=2&next=v2-new`, `${base}/edit/film.mp4?download=1&t=3`);
  // 多了不认识的参数（next）就不当同一个来源：另存一份；这里它跟 v1 内容一样，所以说已有
  assert.equal(got[1], '已有 film.mp4 → film.mp4=v1');
  assert.equal(got[2], '存了 film.mp4 → film.mp4=v2-new ；删 film.mp4');
});

test('同名成片来自别的地址（路径写在参数里的）：两份都留着', { skip }, async () => {
  assert.equal((await save(`${base}/read?path=/a/film.mp4`, `${base}/read?path=/b/film.mp4`))[1], '存了 read (1).mp4 → read.mp4=/a/film.mp4 | read (1).mp4=/b/film.mp4');
});

test('新版下到一半断线：旧的还在，没下完的不留', { skip }, async () => {
  Object.assign(film, { body: 'v1', cut: false });
  const got = await save(`${base}/edit/film.mp4`, `${base}/cut`, `${base}/edit/film.mp4`);
  film.cut = false;
  assert.equal(got[2], '没存上 → film.mp4=v1');
});

test('跳转的地址跟过去存：还在配过对的电脑上才带 Cookie，跳到别处不带；一直跳的不跟', { skip }, async () => {
  assert.match((await save(`ours=${base}/redirect`))[0], /=pair=secret$/);
  assert.match((await save(`ours=${base}/redirect?to=other`))[0], /=none$/, '配对 Cookie 不交给别的主机');
  assert.match((await save(`${base}/redirect`))[0], /=none$/);
  assert.equal((await save(`ours=${base}/redirect?to=loop`))[0], '没存上 →');
});

test('视频和图片写入 DATE_TAKEN 并主动通知媒体库与扫描；通用 MIME 按响应头和扩展名兜底进相册', { skip }, async () => {
  const got = await save(
    '--detail',
    `mime=application/octet-stream ${base}/typed/clip`,
    `mime=application/octet-stream ${base}/octet/clip.mp4`,
    `mime= ${base}/octet/photo.webp`,
  );
  assert.deepEqual(got, [
    '存了 clip.mp4 | rel=Movies/CatBox | mime=video/mp4 | taken=true | notified=2 | scanned=1',
    '存了 clip (1).mp4 | rel=Movies/CatBox | mime=video/mp4 | taken=true | notified=2 | scanned=1',
    '存了 photo.webp | rel=Pictures/CatBox | mime=image/webp | taken=true | notified=2 | scanned=1',
  ]);
});

test('已知 Content-Length 时 Progress 回调递增且最终达到 total == want', { skip }, async () => {
  const [line] = await save('--progress', `${base}/progress/known.mp4?gate=0`);
  const [head, raw] = line.split(' | ');
  assert.equal(head, '存了 known.mp4');
  const events = raw.split(',').map(s => s.split('/').map(Number));
  const want = 8 * 128 * 1024;
  assert.ok(events.length >= 3, `期望至少 3 次进度回调，实际 ${events.length}: ${raw}`);
  assert.deepEqual(events[0], [0, want]);
  assert.deepEqual(events.at(-1), [want, want]);
  for (let i = 1; i < events.length; i++) {
    assert.equal(events[i][1], want);
    assert.ok(events[i][0] > events[i - 1][0], `已下载字节应严格递增: ${raw}`);
    const prevPct = Math.floor((events[i - 1][0] * 100) / want);
    const curPct = Math.floor((events[i][0] * 100) / want);
    assert.ok(curPct >= prevPct, `百分比应单调递增: ${raw}`);
  }
});

test('未知 Content-Length 时 Progress 回调 total < 0 且已下载字节递增', { skip }, async () => {
  const [line] = await save('--progress', `${base}/progress/unknown.mp4?gate=250`);
  const [head, raw] = line.split(' | ');
  assert.equal(head, '存了 unknown.mp4');
  const events = raw.split(',').map(s => s.split('/').map(Number));
  const totalBytes = 3 * 64 * 1024;
  assert.ok(events.length >= 3, `期望至少 3 次进度回调，实际 ${events.length}: ${raw}`);
  assert.equal(events[0][0], 0);
  assert.ok(events[0][1] < 0);
  assert.equal(events.at(-1)[0], totalBytes);
  for (let i = 1; i < events.length; i++) {
    assert.ok(events[i][1] < 0, `未知大小时 total 应 < 0: ${raw}`);
    assert.ok(events[i][0] > events[i - 1][0], `已下载字节应严格递增: ${raw}`);
  }
});

test('叫停：还没连、连上了没回话、下到一半都当场停，写了一半的不留；存完了才点的不删', { skip }, async () => {
  const url = `${base}/progress/known.mp4`, all = await Promise.all([['before', url], ['hang', `${base}/hang.mp4`], ['mid', url], ['end', url]].map(a => save('--stop', ...a)));
  assert.deepEqual(all.slice(0, 3).map(x => x[0]), ['停了 →', '停了 →', '停了 →']);
  assert.match(all[3][0], /^存了 known\.mp4 → known\.mp4=/);
});

test('formatProgress 中英文格式化正确', { skip }, async () => {
  const got = await save('--format');
  assert.deepEqual(got, [
    '正在存到手机 42% · 12.4 / 29.6 MB',
    '正在存到手机 50% · 256 / 512 KB',
    '正在存到手机 · 已下 12.4 MB',
    '正在存到手机 · 已下 512 KB',
    'Saving to phone 42% · 12.4 / 29.6 MB',
    'Saving to phone 50% · 256 / 512 KB',
    'Saving to phone · 12.4 MB',
    'Saving to phone · 512 KB',
  ]);
});

test('对话图片和看文件的原文接口在响应头里给出真文件名', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-saver-name-')), home = path.join(top, 'home'), aa = path.join(top, 'aa');
  await mkdir(path.join(aa, '.catbox'), { recursive: true }); await mkdir(home, { recursive: true });
  await writeFile(path.join(aa, '.catbox/chat.json'), JSON.stringify({ id: 'aa', name: 'aa' })); await writeFile(path.join(home, 'roots.json'), JSON.stringify([{ id: 'aa', dir: aa }]));
  const pic = path.join(aa, '小猫 图.png'); await writeFile(pic, 'png');
  const box = createCatbox({ home, selfDir: plat, catboxDir: path.join(top, 'nest'), agentOptions: { models: async () => ({}) } });
  const host = createAgentHost({ runtimeDir: path.join(top, 'run') });
  const imgs = http.createServer((req, res) => void host.handle({ req, res, url: new URL(req.url, 'http://x'), id: 'aa', send: (n, j) => { res.writeHead(n); res.end(JSON.stringify(j)); }, readBody: async () => Buffer.alloc(0) }));
  try {
    await new Promise(ok => imgs.listen(0, '127.0.0.1', ok));
    await new Promise(ok => box.server.listen(0, '127.0.0.1', ok));
    const at = `http://127.0.0.1:${box.server.address().port}`, want = `inline; filename*=UTF-8''${encodeURIComponent('小猫 图.png')}`;
    const r = await fetch(`${at}/api/file/read?raw=1&path=${encodeURIComponent(pic)}`); await r.text();
    assert.equal(r.headers.get('content-disposition'), want);
    const i = await fetch(`http://127.0.0.1:${imgs.address().port}/api/agent/image?id=aa&path=${encodeURIComponent(pic)}`); await i.text();
    assert.equal(i.headers.get('content-disposition'), want);
    // 没变回 304；同名文件被盖成新的就给新的，看文件那页的图片地址也跟着换
    const imgUrl = `http://127.0.0.1:${imgs.address().port}/api/agent/image?id=aa&path=${encodeURIComponent(pic)}`, ask = () => fetch(imgUrl, { headers: { 'If-None-Match': i.headers.get('etag') } });
    const shown = async () => (await (await fetch(`${at}/api/file/read?path=${encodeURIComponent(pic)}`)).json()).rawUrl;
    const was = await shown();
    assert.equal((await ask()).status, 304);
    assert.equal(await shown(), was);
    await writeFile(pic, 'newer png');
    const again = await ask();
    assert.deepEqual([again.status, await again.text()], [200, 'newer png']);
    assert.notEqual(await shown(), was);
    assert.equal(await (await fetch(at + await shown())).text(), 'newer png');
  } finally { imgs.closeAllConnections(); imgs.close(); box.server.closeAllConnections(); box.server.close(); await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); }
});
