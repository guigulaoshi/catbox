// 配过对的手机、平板跟电脑权限一样：新建对话能挑电脑上任何目录，读得到里面的文件；没配对的连不进来
import test from 'node:test';
import assert from 'node:assert/strict';
import https from 'node:https';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCatbox } from '../server.mjs';
import { selfTls } from '../lib/tls.mjs';

const plat = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

test('配对设备新建对话：跟本机一样能挑 CatBox 以外的目录，没配对的进不来', async () => {
  const top = await mkdtemp(path.join(tmpdir(), 'catbox-remdir-'));
  const home = path.join(top, 'home'), chats = path.join(top, 'chats'), secret = path.join(top, 'private');
  await mkdir(home, { recursive: true });
  await mkdir(secret, { recursive: true });
  await writeFile(path.join(secret, 'diary.txt'), 'SECRET-LINE');
  const tls = await selfTls(path.join(home, 'tls'));
  const box = createCatbox({ home, selfDir: plat, chatsDir: chats, tls, agentOptions: { models: async () => ({}) } });
  await new Promise(r => box.site.listen(0, '127.0.0.1', r));
  await new Promise(r => box.server.listen(0, '127.0.0.1', r));
  const go = (port, p, { method = 'GET', headers = {}, body, secure = true } = {}) => new Promise((resolve, reject) => {
    const mod = secure ? https : require_http;
    const r = mod.request({ host: '127.0.0.1', port, path: p, method, headers: { ...headers, ...(body ? { 'Content-Type': 'application/json' } : {}) }, rejectUnauthorized: false }, s => { let d = ''; s.on('data', c => { d += c; }); s.on('end', () => resolve({ status: s.statusCode, headers: s.headers, body: d })); });
    r.on('error', reject); if (body) r.write(JSON.stringify(body)); r.end();
  });
  const require_http = (await import('node:http')).default;
  const site = box.site.address().port, local = box.server.address().port;
  try {
    const paired = await go(site, `/p/${box.devices.newCode()}`, { headers: { 'User-Agent': 'Android Chrome/120' } });
    const cookie = String(paired.headers['set-cookie']?.[0] || '').split(';')[0];
    const add = body => go(site, '/api/tree/add', { method: 'POST', headers: { Cookie: cookie, 'X-Catbox': '1' }, body });
    const far = await add({ name: '外面', dir: secret });
    assert.equal(far.status, 200, far.body);
    assert.equal((await go(site, `/raw/${encodeURIComponent(JSON.parse(far.body).id)}/diary.txt`, { headers: { Cookie: cookie } })).body, 'SECRET-LINE', '配过对的手机读得到');
    const stranger = await go(site, '/api/tree/add', { method: 'POST', headers: { 'X-Catbox': '1' }, body: { name: '生人', dir: secret } });
    assert.equal(stranger.status, 403, '没配对的不让建');
    const plain = await add({ name: '普通' });
    assert.equal(plain.status, 200, plain.body);
    const child = await add({ name: '下级外面', parent: JSON.parse(plain.body).id, dir: path.join(top, 'private2') });
    assert.equal(child.status, 200, child.body);
    // 本机照旧能挑任何目录
    const near = await go(local, '/api/tree/add', { method: 'POST', secure: false, headers: { 'X-Catbox': '1' }, body: { name: '本机挑的', dir: path.join(top, 'private3') } });
    assert.equal(near.status, 200, near.body);
  } finally {
    box.server.closeAllConnections?.(); box.site.closeAllConnections?.();
    await new Promise(r => box.site.close(r));
    await new Promise(r => box.server.close(r));
    await rm(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});
