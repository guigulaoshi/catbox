// 导出用的只读 git 镜像：编码过的 ../ 穿不出放仓库的目录
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execFile, spawn } from 'node:child_process';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { until } from './_until.mjs';

const script = path.join(path.dirname(path.dirname(path.dirname(fileURLToPath(import.meta.url)))), 'skills', 'catbox-export', 'scripts', 'git-mirror.mjs');
const freePort = () => new Promise(r => { const s = createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });

const serving = get => until(() => get().then(r => r || true, () => false), '镜像服务起来');
// 先等它退出再删目录：Windows 上还开着的删不掉
const stop = async (child, dir) => { if (child.exitCode === null && child.signalCode === null) { const gone = new Promise(r => child.once('exit', r)); child.kill(); await gone; } await rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }); };

test('git 镜像：%2e%2e%2f 解开后带 .. 的请求一律 403', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-mirror-'));
  const root = path.join(top, 'repos'); await mkdir(root);
  const port = await freePort();
  const child = spawn(process.execPath, [script, root, '--port', String(port), '--host', '127.0.0.1'], { stdio: 'ignore' });
  try {
    const r = await serving(() => fetch(`http://127.0.0.1:${port}/%2e%2e%2fother/info/refs?service=git-upload-pack`));
    assert.equal(r.status, 403);
    assert.equal((await fetch(`http://127.0.0.1:${port}/x/..%2f..%2fother/info/refs`)).status, 403);
  } finally {
    await stop(child, top);
  }
});

test('git 镜像：标签多的仓库（请求会压缩）能克隆，也能接着拉', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-mirror-tags-'));
  const src = path.join(top, 'repos', 'r'), dst = path.join(top, 'clone');
  await mkdir(src, { recursive: true });
  const git = (cwd, ...a) => new Promise((resolve, reject) => execFile('git', ['-c', 'user.name=dev', '-c', 'user.email=dev@example.com', ...a], { cwd }, (e, out, err) => (e ? reject(new Error(err)) : resolve(out))));
  const add = async (from, to) => { for (let i = from; i <= to; i++) { await git(src, 'commit', '-q', '--allow-empty', '-m', `c${i}`); await git(src, 'tag', `v0.0.${i}`); } };
  await git(src, 'init', '-q');
  await add(1, 40);
  const port = await freePort();
  const child = spawn(process.execPath, [script, path.join(top, 'repos'), '--port', String(port), '--host', '127.0.0.1'], { stdio: 'ignore' });
  try {
    await serving(() => fetch(`http://127.0.0.1:${port}/`));
    await git(top, 'clone', '-q', `http://127.0.0.1:${port}/r`, dst);
    await add(41, 42);
    await git(dst, 'pull', '-q', '--tags');
    assert.equal((await git(dst, 'tag')).trim().split('\n').length, 42);
  } finally {
    await stop(child, top);
  }
});

test('git 镜像：// 开头、带 NUL 的请求不让服务退出；编码过的 receive-pack 照样不收', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-mirror-bad-'));
  const port = await freePort();
  const child = spawn(process.execPath, [script, top, '--port', String(port), '--host', '127.0.0.1'], { stdio: 'ignore' });
  const get = p => new Promise((resolve, reject) => http.get({ host: '127.0.0.1', port, path: p }, r => { r.resume(); resolve(r.statusCode); }).on('error', reject));
  try {
    await serving(() => get('/'));
    await get('//');
    assert.equal(await get('/a%00'), 400);
    assert.equal(await get('/r/git%2Dreceive%2Dpack'), 403);
    assert.equal(await get('/r/info/refs?service=git%2Dreceive%2Dpack'), 403);
    assert.equal(child.exitCode, null, '服务还活着');
  } finally {
    await stop(child, top);
  }
});
